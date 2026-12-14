package com.irnetfree.vpn.vpn

import com.irnetfree.vpn.core.AppSettings
import com.irnetfree.vpn.core.Canon
import com.irnetfree.vpn.core.ConnectionPlan
import com.irnetfree.vpn.core.EngineChoice
import com.irnetfree.vpn.core.LocalAuth
import com.irnetfree.vpn.core.PoolEntry
import com.irnetfree.vpn.core.RouteRule
import com.irnetfree.vpn.core.RoutingProfiles
import com.irnetfree.vpn.core.ServerConfig
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The parts of bringing the tunnel up that do not need a device: which apps
 * the TUN takes, what hev is told, whether a throwaway test core may start,
 * whether the port a subprocess core wants is really its own, and the state the
 * screen is left in.
 */
class TunnelSetupTest {
    private val self = "com.irnetfree.vpn"

    @Test fun onlyTheseAppsNeverIncludesUs() {
        // Our own package inside the TUN routes the core's own sockets back
        // into it — a loop that carries nothing.
        assertEquals(TunnelSetup.PerApp(listOf("org.telegram.messenger"), emptyList()),
            TunnelSetup.perApp("allow", listOf("org.telegram.messenger", self), self))
        // Nothing left to allow: the whole device, minus us.
        assertEquals(TunnelSetup.PerApp(emptyList(), listOf(self)), TunnelSetup.perApp("allow", listOf(self), self))
        assertEquals(TunnelSetup.PerApp(emptyList(), listOf(self)), TunnelSetup.perApp("allow", emptyList(), self))
    }

    @Test fun anIdleTunUnderOnlyTheseAppsIsNoFailure() {
        // Twelve seconds without a packet: the whole device not reaching the
        // tunnel — or, under "Only these apps", none of them opened yet. That
        // one put a red "Apps aren't reaching the tunnel" on a working tunnel.
        assertEquals(TunnelSetup.Carry.NOTHING_IN, TunnelSetup.carry(0L, 0L, onlyApps = false))
        assertEquals(TunnelSetup.Carry.NOTHING_IN_YET, TunnelSetup.carry(0L, 0L, onlyApps = true))
        // what does come in is judged the same either way
        assertEquals(TunnelSetup.Carry.NOTHING_BACK, TunnelSetup.carry(500L, 0L, onlyApps = true))
        assertEquals(TunnelSetup.Carry.CARRYING, TunnelSetup.carry(500L, 900L, onlyApps = true))
        assertEquals(TunnelSetup.Carry.UNKNOWN, TunnelSetup.carry(-1L, -1L, onlyApps = false))
    }

    @Test fun allButTheseAndOffKeepUsOutside() {
        assertEquals(TunnelSetup.PerApp(emptyList(), listOf("a.b", self)), TunnelSetup.perApp("disallow", listOf("a.b"), self))
        assertEquals(TunnelSetup.PerApp(emptyList(), listOf(self)), TunnelSetup.perApp("off", listOf("a.b"), self))
    }

    @Test fun hevPresentsTheSessionsCredentials() {
        val y = TunnelSetup.tun2socksYaml(10808, LocalAuth("u1d2", "p9f8e7"), mtu = 1500, ipv4 = "172.19.0.1", ipv6 = null)
        assertTrue(y, y.contains("socks5:\n  port: 10808\n  address: 127.0.0.1\n  udp: 'udp'\n  username: 'u1d2'\n  password: 'p9f8e7'\n"))
        assertTrue(y, y.startsWith("tunnel:\n  mtu: 1500\n  ipv4: 172.19.0.1\n"))
        val v6 = TunnelSetup.tun2socksYaml(10808, null, mtu = 1500, ipv4 = "172.19.0.1", ipv6 = "fdfe:dcba:9876::1")
        assertTrue(v6, v6.contains("  ipv6: 'fdfe:dcba:9876::1'\n"))
        assertFalse(v6, v6.contains("username"))
    }

    @Test fun anIdleTcpConnectionIsNotCutAfterAMinute() {
        // One key for both limits cut TCP idle for 60 s under "Connected": hev reads two.
        val y = TunnelSetup.tun2socksYaml(10808, null, mtu = 1500, ipv4 = "172.19.0.1", ipv6 = null)
        assertTrue(y, y.contains("  tcp-read-write-timeout: 300000\n"))
        assertTrue(y, y.contains("  udp-read-write-timeout: 60000\n"))
        assertFalse(y, y.contains("\n  read-write-timeout:"))
    }

    @Test fun hevsYamlQuotesTheCredentials() {
        // A single-quoted YAML scalar ends at the first lone ' — doubled, it is one quote.
        val y = TunnelSetup.tun2socksYaml(10808, LocalAuth("it's", "p'w''"), mtu = 1500, ipv4 = "172.19.0.1", ipv6 = null)
        assertTrue(y, y.contains("  username: 'it''s'\n  password: 'p''w'''''\n"))
    }

    @Test fun aStartADisconnectOvertookShowsNothingAndLeavesNotConnected() {
        val g = Generation()
        val start = g.next()          // an unattended start takes its generation…
        g.stop()                      // …and a disconnect overtakes it before it shows anything
        var shown = false
        assertFalse(g.ifCurrent(start) { shown = true }); assertFalse(shown)
        assertTrue(g.stopLatest)      // nothing pending: a "Connecting…" still up is nobody's
        val connect = g.next()        // a connect asked for after it owns the screen
        assertFalse(g.stopLatest)
        assertTrue(g.ifCurrent(connect) { shown = true }); assertTrue(shown)
    }

    @Test fun aDisconnectCannotSlipBetweenTheCheckAndTheConnecting() {
        val g = Generation()
        val start = g.next()
        val order = Collections.synchronizedList(ArrayList<String>())
        val inside = CountDownLatch(1); val release = CountDownLatch(1)
        val starter = Thread { g.ifCurrent(start) { inside.countDown(); release.await(2, TimeUnit.SECONDS); order.add("connecting") } }
        starter.start()
        assertTrue(inside.await(2, TimeUnit.SECONDS))
        // The disconnect arrives while the start is between its check and its
        // "Connecting…"; the service sets Not connected once stop() returns.
        val stopper = Thread { g.stop(); order.add("stopped") }
        stopper.start()
        stopper.join(300)
        release.countDown()
        starter.join(2000); stopper.join(2000)
        // "Connecting…" never lands after the stop — it would stay up for good.
        assertEquals(listOf("connecting", "stopped"), order.toList())
        assertTrue(g.stopLatest)
    }

    @Test fun aCrashLoopBacksOffAndKeepsTrying() {
        val t0 = 1_000_000_000_000L
        // The first restart after a kill, or one long after the last attempt: at once.
        val first = StickyRestart.next(0L, 0, t0)
        assertEquals(0, first.streak); assertEquals(0L, first.waitMs); assertEquals(t0, first.attemptAt)
        assertEquals(0L, StickyRestart.next(t0 - 10 * 60_000L, 3, t0).waitMs)

        // A config that takes the process down five seconds into every attempt:
        // 30 s, 60 s, then 120 s each time — never a stop, which under lockdown
        // was a phone with no internet until somebody opened the app.
        var at = 0L; var streak = 0; var now = t0
        val waits = ArrayList<Long>()
        repeat(7) {
            val n = StickyRestart.next(at, streak, now)
            waits.add(n.waitMs); at = n.attemptAt; streak = n.streak
            now = n.attemptAt + 5_000L
        }
        assertEquals(listOf(0L, 30_000L, 60_000L, 120_000L, 120_000L, 120_000L, 120_000L), waits)

        // Killed again while it waited (the planned attempt is still ahead): the same loop.
        assertEquals(60_000L, StickyRestart.next(t0 + 30_000L, 1, t0).waitMs)
        // A clock set far back does not make every restart look like a loop.
        assertEquals(0L, StickyRestart.next(t0 + 3_600_000L, 4, t0).waitMs)
    }

    @Test fun aRebuildThatFailsWaitsThroughTheSameSteps() {
        // XrayVpnService.retryRebuild measures each failure from now: never "at once" (how often it tries: RebuildRetry).
        val now = 5_000_000L
        assertEquals(30_000L, StickyRestart.next(now, 0, now).waitMs)
        assertEquals(60_000L, StickyRestart.next(now, 1, now).waitMs)
        assertEquals(120_000L, StickyRestart.next(now, 2, now).waitMs)
        assertEquals(120_000L, StickyRestart.next(now, 40, now).waitMs)
    }

    @Test fun aRebuildIsTriedAFewTimesWithTheTunHeldAndThenEnds() {
        // The first failure and the two after it: wait and try again, the TUN
        // held meanwhile — always-on or not.
        for (failed in 0 until RebuildRetry.TRIES) {
            assertEquals(RebuildRetry.Step.HOLD, RebuildRetry.step(failed, alwaysOn = false))
            assertEquals(RebuildRetry.Step.HOLD, RebuildRetry.step(failed, alwaysOn = true))
        }
        // Out of tries, the retries stop with the error said: retrying for good
        // was a phone off the VPN for hours behind a line nobody reads (what the
        // service does then — hold the TUN until the user acts — is FailHold's)…
        assertEquals(RebuildRetry.Step.STOP, RebuildRetry.step(RebuildRetry.TRIES, alwaysOn = false))
        assertEquals(RebuildRetry.Step.STOP, RebuildRetry.step(40, alwaysOn = false))
        // …unless Android wants this VPN up: the TUN is let go and the retry goes on.
        assertEquals(RebuildRetry.Step.OPEN, RebuildRetry.step(RebuildRetry.TRIES, alwaysOn = true))
        assertEquals(RebuildRetry.Step.OPEN, RebuildRetry.step(40, alwaysOn = true))
        // With the TUN held the phone has no internet: three and a half minutes of waits in all.
        val now = 5_000_000L
        var streak = 0
        var held = 0L
        while (RebuildRetry.step(streak, alwaysOn = false) == RebuildRetry.Step.HOLD) {
            val n = StickyRestart.next(now, streak, now)
            held += n.waitMs
            streak = n.streak
        }
        assertEquals(210_000L, held)
    }

    @Test fun aFailedConnectKeepsThePhoneInsideTheVpnOnlyWhereItWasInside() {
        // The owner's D5 and D3 (the reconnect plan's A-H1): a Reconnect, a switch, a
        // rebuild out of tries, a core gone for good — the TUN stays held, no internet,
        // until the user connects again or stops. Ending let every app out directly.
        assertEquals(FailHold.Step.HOLD, FailHold.step(inside = true, tunHeld = true, canHold = true))
        // a connect from nothing: the phone was outside the VPN already, nobody asked to cut it off
        assertEquals(FailHold.Step.END, FailHold.step(inside = false, tunHeld = true, canHold = true))
        assertEquals(FailHold.Step.END, FailHold.step(inside = false, tunHeld = false, canHold = true))
        // nothing left to hold it in, or holding means nothing: Android refused the interface, the service is gone
        assertEquals(FailHold.Step.END, FailHold.step(inside = true, tunHeld = false, canHold = true))
        assertEquals(FailHold.Step.END, FailHold.step(inside = true, tunHeld = true, canHold = false))
        // the rebuild's own tries are unchanged (D-030): held through three waits, then the hold above
        assertEquals(RebuildRetry.Step.HOLD, RebuildRetry.step(0, alwaysOn = false))
        assertEquals(RebuildRetry.Step.STOP, RebuildRetry.step(RebuildRetry.TRIES, alwaysOn = false))
    }

    @Test fun aReconnectHandsTheBuilderWhatAConnectDid_singleChainPoolAndAdvancedWithAndWithoutABase() {
        // Android's hard reconnect is connect() again: the same prepare, the same
        // coreConfig. What the reconnect phase adds only reads the plan (StallWatch,
        // FailHold) and feeds nothing back: the config is the one a connect builds —
        // advanced routing and its chains included (the owner's standing rule).
        fun srv(id: String): ServerConfig {
            val ob = JSONObject().put("protocol", "vless")
                .put("settings", JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", "$id.example").put("port", 443)
                    .put("users", JSONArray().put(JSONObject().put("id", "u-$id").put("encryption", "none"))))))
                .put("streamSettings", JSONObject().put("network", "ws").put("security", "tls")
                    .put("tlsSettings", JSONObject().put("serverName", "$id.example"))
                    .put("wsSettings", JSONObject().put("path", "/ws").put("headers", JSONObject().put("Host", "$id.example"))))
            return ServerConfig(id, id, "vless", "$id.example", 443, ob)
        }
        val a = srv("a"); val b = srv("b")
        val byId = mapOf("a" to a, "b" to b)
        val chains = mapOf("c1" to listOf(a, b))
        val rules = listOf(RouteRule("domain", "x.example", "a"), RouteRule("domain", "y.example", "chain:c1"))
        val plans: List<ConnectionPlan> = listOf(
            ConnectionPlan.Single(a),
            ConnectionPlan.Chain("c", listOf(a, b), "c1"),
            ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "b", 60001, 60002, true)), "a", byId, chains),
            ConnectionPlan.Advanced(rules, "b", byId, chains),
            ConnectionPlan.Advanced(rules, "b", byId, chains, defVia = RoutingProfiles.VIA_INHERIT, base = "a")
        )
        for (s in listOf(AppSettings(blockAds = false), AppSettings(blockAds = false, routingMode = "bypass-ir"))) {
            for (plan in plans) {
                val connect = TunnelSetup.coreConfig(EngineChoice.XRAY, plan, s, true, emptyMap(), null, null) { _ -> }
                StallWatch.watches(plan, s.routingMode)
                FailHold.step(inside = true, tunHeld = true, canHold = true)
                val reconnect = TunnelSetup.coreConfig(EngineChoice.XRAY, plan, s, true, emptyMap(), null, null) { _ -> }
                assertEquals(plan.javaClass.simpleName, connect.engine, reconnect.engine)
                assertEquals(plan.javaClass.simpleName, Canon.of(JSONObject(connect.json)), Canon.of(JSONObject(reconnect.json)))
            }
        }
    }

    @Test fun whatAMoveWroteBesideTheGenerationIsReadWhole() {
        // A rebuild's marker goes up inside next() (XrayVpnService.rebuildSession);
        // under() never sees the new generation without it.
        val g = Generation()
        var marker = 0L
        val gen = g.next { marker = g.get() }
        assertEquals(gen, marker)
        assertTrue(g.under { marker == g.get() })
        g.stop()
        assertFalse("overtaken: the marker is an older move's", g.under { marker == g.get() })
    }

    @Test fun aCrashLoopsWaitCountsTheTimeThePhoneSlept() {
        // Handler delays run on uptime, which stops in deep sleep: the wait is
        // measured on the elapsed-realtime clock and looked at every few seconds.
        val due = 10_000_000L
        assertEquals(5_000L, StickyRestart.tick(due, due - 60_000L))
        assertEquals(2_000L, StickyRestart.tick(due, due - 2_000L))
        assertEquals(0L, StickyRestart.tick(due, due))
        // asleep past it: due at the first look after waking, not a whole wait later
        assertEquals(0L, StickyRestart.tick(due, due + 3_600_000L))
    }

    @Test fun aLateDisconnectLeavesTheReconnectsScreenAlone() {
        // Reconnect and ⚡: disconnect(), then a connect ~0.6 s later. The
        // disconnect's teardown may land after that connect has taken its
        // generation; its Not connected goes up only while the disconnect is
        // still the latest move (XrayVpnService.stopAll, fromDisconnect).
        val g = Generation()
        g.next()                      // the session that is up
        g.stop()                      // disconnect()
        assertTrue("nothing asked since: Not connected", g.stopLatest)
        val reconnect = g.next()      // the connect 0.6 s later
        assertFalse("the late teardown leaves the new CONNECTING (or its ERROR) alone", g.stopLatest)
        assertEquals(reconnect, g.get())  // and the reconnect itself was not overtaken
    }

    private fun wg(endpoint: String): ServerConfig {
        val ob = JSONObject().put("protocol", "wireguard").put("settings", JSONObject()
            .put("secretKey", "k").put("address", JSONArray().put("10.13.13.2/32"))
            .put("peers", JSONArray().put(JSONObject().put("publicKey", "p").put("endpoint", endpoint).put("allowedIPs", JSONArray().put("10.0.0.0/8")))))
        return ServerConfig("w", "corp", "wireguard", endpoint.substringBeforeLast(':'), 51821, ob)
    }

    @Test fun aTestOfAWireGuardByNameStartsOnlyWithTheNameResolved() {
        val corp = wg("vpnhost.example:51821")
        assertEquals(mapOf("vpnhost.example" to "93.184.216.23"), XrayTester.testEndpoints(corp) { "93.184.216.23" })
        // Unresolved: the core is not started at all (it would resolve the name
        // itself, and a failure there has panicked the whole process).
        assertNull(XrayTester.testEndpoints(corp) { null })
        // An address, or not WireGuard: nothing to resolve.
        assertEquals(emptyMap<String, String>(), XrayTester.testEndpoints(wg("93.184.216.23:51821")) { fail("asked"); null })
        val vless = ServerConfig("v", "v", "vless", "a.example", 443, JSONObject().put("protocol", "vless"))
        assertEquals(emptyMap<String, String>(), XrayTester.testEndpoints(vless) { fail("asked"); null })
    }

    @Test fun aPortSomeoneElseListensOnIsNotFree() {
        val taken = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        val port = taken.localPort
        try {
            // A subprocess core's "ready" is "the port answers" — which another
            // app, or an orphan of ours, would satisfy as well.
            assertFalse(LocalPort.isFree(port))
            assertFalse(LocalPort.waitFree(port, 300))
        } finally { taken.close() }
        assertTrue(LocalPort.isFree(port))
        assertTrue(LocalPort.waitFree(port, 300))
    }

    @Test fun muxReachesTheXrayFormatConfigs_neverSingBox() {
        // Mux (Mux.kt, spec §4): the ids the connect chose reach the config the
        // in-process core and PattN run; sing-box has no mux of Xray's.
        val ob = JSONObject().put("protocol", "vless")
            .put("settings", JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", "a.example").put("port", 443)
                .put("users", JSONArray().put(JSONObject().put("id", "u-a").put("encryption", "none"))))))
            .put("streamSettings", JSONObject().put("network", "ws").put("security", "tls")
                .put("tlsSettings", JSONObject().put("serverName", "a.example"))
                .put("wsSettings", JSONObject().put("path", "/ws").put("headers", JSONObject().put("Host", "a.example"))))
        val a = ServerConfig("a", "a", "vless", "a.example", 443, ob)
        val s = AppSettings(blockAds = false)
        fun proxy(json: String): JSONObject {
            val outs = JSONObject(json).getJSONArray("outbounds")
            return (0 until outs.length()).map { i: Int -> outs.getJSONObject(i) }.first { o: JSONObject -> o.optString("tag") == "proxy" }
        }
        // each core in its own form (CoreCompat, with the version of the core that runs it):
        // the bundled official core (26.11.9) reads the outbound's mux; PattN 26.12.15 only settings.multiplex
        val versions = mapOf(EngineChoice.XRAY to "Lib v37, Xray-core v26.11.9", EngineChoice.PATTN to "26.12.15")
        for (e in listOf(EngineChoice.XRAY, EngineChoice.PATTN)) {
            val asked = ArrayList<String>()
            val muxed = TunnelSetup.coreConfig(e, ConnectionPlan.Single(a), s, true, emptyMap(), null, null, muxIds = setOf("a"),
                coreVersion = { x: String -> asked.add(x); versions.getValue(x) }) { _ -> }
            assertEquals(e, muxed.engine)
            assertEquals("the version of the core that runs it", listOf(e), asked)
            val p = proxy(muxed.json)
            // flat on both: the official core reads it since 25.10.15, PattN reads nothing else
            assertFalse(p.getJSONObject("settings").has("vnext"))
            assertEquals("a.example", p.getJSONObject("settings").getString("address"))
            if (e == EngineChoice.XRAY) {
                assertEquals(8, p.getJSONObject("mux").getInt("concurrency"))
                assertFalse(p.getJSONObject("settings").has("multiplex"))
            } else {
                assertFalse(p.has("mux"))
                assertEquals(8, p.getJSONObject("settings").getJSONObject("multiplex").getInt("maxInnerConns"))
                assertEquals(8, p.getJSONObject("settings").getJSONObject("multiplex").getInt("concurrency"))
            }
            val today = TunnelSetup.coreConfig(e, ConnectionPlan.Single(a), s, true, emptyMap(), null, null,
                coreVersion = { x: String -> versions.getValue(x) }) { _ -> }
            assertFalse(proxy(today.json).has("mux"))
            assertFalse(proxy(today.json).getJSONObject("settings").has("multiplex"))
        }
        val sb = TunnelSetup.coreConfig(EngineChoice.SINGBOX, ConnectionPlan.Single(a), s, true, emptyMap(), null, null, muxIds = setOf("a")) { _ -> }
        assertEquals(EngineChoice.SINGBOX, sb.engine)
        assertFalse(sb.json, sb.json.contains("\"mux\""))
    }

    @Test fun anErrorOutlivesTheTeardownAndEndsTheSessionClock() {
        VpnState.set(ConnState.CONNECTED, "x")
        VpnState.setTraffic(Traffic(1, 2, 3, 4))
        VpnState.setHealth(true, "Working")
        assertTrue(VpnState.connectedSince.value > 0)
        VpnState.set(ConnState.ERROR, error = "sing-box core stopped")
        assertEquals(ConnState.ERROR, VpnState.state.value)
        assertEquals("sing-box core stopped", VpnState.lastError.value)
        // the tunnel is down: no uptime, no speed, no verdict left from before
        assertEquals(0L, VpnState.connectedSince.value)
        assertEquals(Traffic(), VpnState.traffic.value)
        assertNull(VpnState.health.value)
        VpnState.set(ConnState.DISCONNECTED, "")
    }

    @Test fun aSingboxCoreHasAConfigFileOfItsOwnPort() {
        // The tunnel's sing-box and a latency test's throwaway one (XrayTester)
        // wrote the same singbox.json: the one started second could hand the
        // first its config before that core had read its own.
        assertEquals("singbox-10808.json", SingboxCore.configName(10808))
        assertNotEquals(SingboxCore.configName(10808), SingboxCore.configName(41234))
    }

    @Test fun aSubprocessCoreThatExitsIsRestartedThenRebuiltOnceThenTheSessionEnds_R13() {
        val m = 60_000L
        // the first exit of a session: restarted in place, TUN held
        assertEquals(CoreExit.Step.RESTART, CoreExit.step(0L, 0L, 10 * m))
        // dead again within a minute of that restart: the whole session rebuilt, once
        assertEquals(CoreExit.Step.REBUILD, CoreExit.step(10 * m, 0L, 10 * m + 59_999L))
        // a minute or more later it is a new exit: restarted again
        assertEquals(CoreExit.Step.RESTART, CoreExit.step(10 * m, 0L, 11 * m))
        // gone again within five minutes of that rebuild: the end, said
        assertEquals(CoreExit.Step.END, CoreExit.step(20 * m, 18 * m, 20 * m + 1_000L))
        assertEquals(CoreExit.Step.END, CoreExit.gone(18 * m, 22 * m))
        // five minutes after the rebuild, a rebuild again
        assertEquals(CoreExit.Step.REBUILD, CoreExit.gone(18 * m, 23 * m))
        // a restart that failed is "gone" too: rebuilt unless one was just done
        assertEquals(CoreExit.Step.REBUILD, CoreExit.gone(0L, 1L))
        assertEquals(5 * m, CoreExit.REBUILD_EVERY_MS)
        assertEquals(m, CoreExit.RESTART_WINDOW_MS)
    }
}
