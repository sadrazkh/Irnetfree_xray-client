package com.irnetfree.vpn.vpn

import android.content.Context
import android.os.SystemClock
import com.irnetfree.vpn.core.AppSettings
import com.irnetfree.vpn.core.ConfigBuilder
import com.irnetfree.vpn.core.ConnectionPlan
import com.irnetfree.vpn.core.CoreCompat
import com.irnetfree.vpn.core.DialMode
import com.irnetfree.vpn.core.EngineChoice
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.HelloCut
import com.irnetfree.vpn.core.Mux
import com.irnetfree.vpn.core.ServerConfig
import com.irnetfree.vpn.core.SingboxConfig
import com.irnetfree.vpn.core.TrustedDns
import com.irnetfree.vpn.core.Words
import com.irnetfree.vpn.net.Diagnostics
import kotlinx.coroutines.sync.Mutex
import org.json.JSONObject
import java.util.concurrent.Callable
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Per-config testing: spins up a THROWAWAY xray instance (tunFd=0, so just a
 * local SOCKS inbound + the config's outbound) on a free port. The caller then
 * measures download / UPLOAD latency THROUGH that port (via Diagnostics) and
 * calls [stop]. Split into start/stop so the UI can show the current phase
 * ("testing download" vs "testing upload") between measurements.
 *
 * Callers must serialize tests (one throwaway at a time) — see the UI Mutex.
 *
 * The throwaway runs on the core connecting to the config would use
 * (EngineChoice.testEngineFor: its own choice, else Settings → Default core): a
 * plaintext VLESS config meant for PattN is refused at config load by the
 * official core, so testing it in-process would report every such server as
 * dead while connecting to it works. One exception, while a tunnel is up: see
 * the choice of core in [start].
 *
 * A WireGuard endpoint that is a name is resolved here, through TrustedDns, as
 * the service's prepare() does — the in-process core shares the process with the
 * live tunnel, and resolving it itself and failing has panicked Xray's
 * WireGuard handler (`close of closed channel`, desktop v1.7.3). No address, no
 * core.
 */
object XrayTester {
    /**
     * One throwaway core at a time, app-wide: the screens' tests and ⚡
     * (MainActivity's AppWork.coreLock is this one) and the tunnel service's
     * tests of a group's set-aside members (GroupEvict), which only try it.
     */
    val coreLock = Mutex()

    /**
     * One real round trip through a throwaway core for [server] (Diagnostics,
     * the measurement every test here makes), in ms; -1 when the core did not
     * start or the request failed within [timeoutMs]. Start, measure and stop
     * in one blocking unit: the stop always runs. The caller holds [coreLock].
     */
    fun realDelay(ctx: Context, server: ServerConfig, timeoutMs: Int = 5000): Long {
        val h = start(ctx, server) ?: return -1L
        return try { Diagnostics.httpLatency(h.port, timeout = timeoutMs) } finally { h.stop() }
    }

    /**
     * One throwaway core, whichever kind it turned out to be. The in-process
     * one's stop is waited for only so long (EngineReset.bounded): it holds
     * coreLock, and a StopLoop that never returned held every test, ⚡ and
     * subscription fetch after it for good. Quiet: a throwaway's controller
     * is not the tunnel's (AndroidLibXrayLite's mutex is per controller), so
     * its hang says nothing about the tunnel and marks nothing.
     */
    class Handle(val port: Int, private val xray: XrayCore?, private val pattn: XrayPattnCore?, private val singbox: SingboxCore? = null) {
        fun stop() {
            xray?.let { x: XrayCore -> EngineReset.bounded("a test core's stop", EngineReset.CORE_STOP_MS, quiet = true) { x.stop() } }
            runCatching { pattn?.stop() }; runCatching { singbox?.stop() }
        }
    }

    /**
     * Start a throwaway core for [server]; returns a handle, or null on failure.
     * [settings] defaults to the stored ones (Default core, IPv6, the DoH list).
     *
     * [mux]: null for a latency test — the core connecting to the server would
     * use, sing-box included. true / false: the mux test's cores (probeMux) — an
     * Xray-format core, never sing-box (it has no mux of Xray's), whose proxy
     * outbound carries Mux.MUX or not.
     */
    fun start(ctx: Context, server: ServerConfig, settings: AppSettings? = null, mux: Boolean? = null): Handle? {
        // a dialMode Xray-PattN refuses, or a Decoy222 beside what it cannot work with: said, not
        // measured as dead (DialMode.planRefusal, as the connect refuses it)
        DialMode.planRefusal(ConnectionPlan.Single(server))?.let { why: String ->
            VpnState.addLog("Test not started — $why")
            return null
        }
        val s = settings ?: storedSettings(ctx)
        val wgIps = testEndpoints(server) { h -> TrustedDns.resolveHost(h, ipv6 = s.ipv6, doh = s.dnsRemote).ips.firstOrNull() }
        if (wgIps == null) {
            VpnState.addLog("Test of ${server.name}: the WireGuard endpoint could not be resolved — not started (endpoint unresolved)")
            return null
        }
        val port = freePort() ?: return null
        // A server whose connection runs on sing-box — its own choice, or a
        // Hysteria2 with a certificate only sing-box can accept
        // (EngineChoice.needsInsecureCore) — is measured on sing-box when it is
        // bundled: on Xray it would fail while connecting to it works. TUIC and
        // AnyTLS are measured there or not at all: no Xray core takes them.
        val singboxOnly = EngineChoice.isSingboxOnly(server)
        if (mux == null && EngineChoice.chooseEngine(ConnectionPlan.Single(server), s.defaultEngine) == EngineChoice.SINGBOX && SingboxCore.available(ctx)) {
            var why = ""
            val sb = try { SingboxConfig.build(server, s.copy(socksPort = port, httpPort = 0)).toString() } catch (e: Throwable) { why = e.message ?: "error"; null }
            if (sb != null) {
                val core = SingboxCore()
                return if (core.start(ctx, sb, port, onLog = {})) Handle(port, null, null, core) else { core.stop(); null }
            }
            if (singboxOnly) {
                VpnState.addLog("Test not started — " + if (SingboxConfig.isPinned(server)) EngineChoice.singboxOnlyError(server, EngineChoice.PIN)
                    else "\"${server.name}\": $why (${EngineChoice.protocolName(server)} runs on sing-box only)")
                return null
            }
        }
        if (singboxOnly) {
            if (mux == null) VpnState.addLog("Test not started — " + EngineChoice.singboxOnlyError(server, EngineChoice.MISSING))
            return null
        }
        val withMux = mux == true
        // a path that reads names (HelloCut.pathCut, the connect's last answer): the test cuts the hello as the live core does
        val built = try { ConfigBuilder.buildTestConfig(server, port, wgIps, withMux, cutHello = HelloCut.pathCut) } catch (e: Throwable) { return null }
        DialMode.configRefusal(built, Groups.serversOf(server))?.let { why: String ->
            VpnState.addLog("Test not started — $why")
            return null
        }
        // What only Xray-PattN runs — a dialMode, the `merge` mask (EngineChoice.needsPattn) —
        // is measured on it or not at all, as its connect is refused without it (ConnectPrepare):
        // the official core dials without either, and its answer would say nothing about them.
        // A group keeps the fallback below, as its connect does.
        val pattnOnly = !Groups.isGroupRecord(server) && EngineChoice.needsPattn(server)
        if (pattnOnly && !XrayPattnCore.available(ctx)) {
            VpnState.addLog("Test not started — " + Words.EN.of("engine.pattnMissing", "name" to server.name.ifBlank { server.address }))
            return null
        }
        // While a tunnel is up or on its way, on the PattN subprocess whenever it is
        // bundled, whichever core the server asks for, latency and mux tests alike:
        // a throwaway libv2ray shares this process with the live tunnel, and a Go
        // panic in it aborts the process, tunnel included; no Kotlin guard can catch
        // one. The price: PattN accepts plaintext VLESS/Trojan that the official core
        // refuses, so such a server can test alive here and still fail to connect on
        // the official core.
        val onPattn = pattnOnly || ((EngineChoice.testEngineFor(server, s.defaultEngine) == EngineChoice.PATTN || VpnState.isActive) && XrayPattnCore.available(ctx))
        // every outbound in the form the testing core takes (CoreCompat): flat or nested,
        // its Mux in settings.multiplex or beside it, mKCP's, Hysteria's and XDNS's settings
        val config = (if (CoreCompat.needsCoreVersion(built))
            CoreCompat.adaptForCore(built, if (onPattn) XrayPattnCore.version(ctx) else XrayCore.version()) else built).toString()
        if (onPattn) {
            val core = XrayPattnCore()
            // start() already waits for the port, and stops what it launched on failure.
            val ok = core.start(ctx, config, port, onLog = {})
            return if (ok) Handle(port, null, core) else { core.stop(); null }
        }
        if (!XrayCore.available) return null
        val core = XrayCore()
        // The same bounded wait as the tunnel's own start (XrayVpnService.startCore):
        // a StartLoop that never returns must not hold coreLock. Quiet (Handle),
        // and one that returns late is stopped there: nobody holds it.
        val started = AtomicBoolean(false)
        if (!EngineReset.bounded("a test core's start", EngineReset.CORE_START_MS, quiet = true, onLate = { runCatching { core.stop() } }) { started.set(core.start(config)) }) return null
        if (!started.get()) return null
        // Until the inbound answers, [INBOUND_WAIT_MS] at most (plan 04 R2): a
        // fixed 600 ms sleep here was 0.6 s per server of every "test all" with
        // no tunnel up, though the core has usually bound it as it started.
        // Not answering in time is no failure, as the sleep was none: the
        // measurement says what the core can do.
        LocalPort.waitOpen(port, INBOUND_WAIT_MS, stepMs = 50)
        return Handle(port, core, null)
    }

    fun stop(h: Handle) { h.stop() }

    /**
     * Does [server] carry traffic with Xray's mux? The test of spec §4
     * (Mux.probe): a throwaway core with Mux.MUX makes two requests, one after
     * the other, each on a connection of its own — the second a second stream
     * through the same mux connection — and, if they did not both answer, a
     * core without it makes one, the control: "ok" | "unsupported" (mux
     * refused, the control answered) | "unknown" (mux only slow, the control
     * answered) | "unreachable" (the control did not answer either). At most
     * Mux.PROBE_BUDGET_MS: a request is abandoned at the time it was given, and
     * its core stopped. Blocking — the connect thread (XrayVpnService.prepare).
     * [wanted]: false once that connect has been overtaken; nothing more starts.
     */
    fun probeMux(ctx: Context, server: ServerConfig, settings: AppSettings, wanted: () -> Boolean = { true }): String =
        Mux.probe<Handle>(
            start = { m: Boolean -> start(ctx, server, settings, m) },
            request = { h: Handle, ms: Int -> roundTrip(h.port, ms) },
            stop = { h: Handle -> h.stop() },
            now = { SystemClock.elapsedRealtime() },
            wanted = wanted
        )

    /**
     * One real round trip through the throwaway on [port] (Diagnostics, the
     * same measurement as every test here), on a connection of its own; -1 when
     * it failed or has not answered within [ms]. Waited for on this thread, so
     * a request that overruns its timeouts cannot hold the connect up past the
     * budget: the caller stops the core, and the request dies with it.
     *
     * -1 is the same for a refusal and for a timeout. Mux.probe tells them
     * apart by the time this took against [ms]: within Mux.TIMEOUT_SLACK_MS
     * (150 ms) of it is a timeout — Diagnostics' own timeouts and the wait
     * below both end at [ms] or later — and earlier is a refusal.
     */
    private fun roundTrip(port: Int, ms: Int): Long {
        val task = FutureTask(Callable { Diagnostics.httpLatency(port, timeout = ms, fresh = true) })
        Thread(task, "irnf-mux-test").apply { isDaemon = true }.start()
        return try { task.get(ms + 300L, TimeUnit.MILLISECONDS) } catch (e: Exception) { task.cancel(true); -1L }
    }

    /**
     * Every WireGuard endpoint name of [server] with the address [resolve] found
     * for it; null as soon as one has none (the core is then not started).
     */
    internal fun testEndpoints(server: ServerConfig, resolve: (String) -> String?): Map<String, String>? {
        val map = HashMap<String, String>()
        for (h in ConfigBuilder.wgEndpointHosts(ConnectionPlan.Single(server))) map[h] = resolve(h) ?: return null
        return map
    }

    /** The settings as the Store keeps them — only what a test needs, without loading every server. */
    private fun storedSettings(ctx: Context): AppSettings = runCatching {
        val raw = ctx.getSharedPreferences("irnetfree", Context.MODE_PRIVATE).getString("settings", null) ?: "{}"
        AppSettings.fromJson(JSONObject(raw))
    }.getOrDefault(AppSettings())

    private fun freePort(): Int? = LocalPort.free().takeIf { p: Int -> p > 0 }

    /** The longest wait for a throwaway in-process core's inbound: the fixed sleep it replaces. */
    const val INBOUND_WAIT_MS = 600L
}
