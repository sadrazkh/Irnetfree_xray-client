package com.irnetfree.vpn.vpn

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import com.irnetfree.vpn.core.AppSettings
import com.irnetfree.vpn.core.CertPin
import com.irnetfree.vpn.core.ConfigBuilder
import com.irnetfree.vpn.core.ConnectionPlan
import com.irnetfree.vpn.core.DnsPlan
import com.irnetfree.vpn.core.EngineChoice
import com.irnetfree.vpn.core.GroupEvict
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.HelloCut
import com.irnetfree.vpn.core.LanShare
import com.irnetfree.vpn.core.LocalAuth
import com.irnetfree.vpn.core.Mux
import com.irnetfree.vpn.core.PoolEntry
import com.irnetfree.vpn.core.RoutingProfile
import com.irnetfree.vpn.core.SettingsApply
import com.irnetfree.vpn.core.ServerConfig
import com.irnetfree.vpn.core.TrustedDns
import com.irnetfree.vpn.core.tf
import com.irnetfree.vpn.core.Store
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.generation
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.groupEvict
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.tunnelUp
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.onMain
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.TUN_DNS4
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.ACTION_CONNECT
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_CONFIG
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_ENGINE
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS_USER
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS_PASS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_DNS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_LABEL
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_IPV6
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_PERAPP_MODE
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_PERAPPS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_LAN
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_MUX
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_METRICS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_GROUPS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_GROUP_RELOAD
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_WATCHED

/**
 * A connect's preparation, before the service: the plan's certificate pins and
 * WireGuard endpoints, the engine, mux, the config and what the start carries
 * (plan 04, the XrayVpnService.kt split, step 5). Process-wide like the
 * companion it came from: it reads and writes the service's shared state
 * (generation, groupEvict, tunnelUp) through that companion.
 */
internal object ConnectPrepare {
    /**
     * The hostname Android's Private DNS is set to on the phone's own network
     * (strict mode), else null — Android 9+. Read from the networks that are
     * not a VPN: with the tunnel up, the active network is the tunnel itself.
     */
    private fun privateDnsName(ctx: Context): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        return runCatching {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            @Suppress("DEPRECATION")
            val nets: Array<Network> = cm.allNetworks
            nets.firstNotNullOfOrNull { n: Network ->
                val caps = cm.getNetworkCapabilities(n)
                if (caps == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) null
                else cm.getLinkProperties(n)?.privateDnsServerName
            }
        }.getOrNull()
    }

    /** What prepare() reads from the store in one go, on the main thread. */
    private class Fresh(val plan: ConnectionPlan, val settings: AppSettings, val pool: List<PoolEntry>, val profile: RoutingProfile?)

    /**
     * Everything before the service: pins, endpoints, mux, the config. Blocks; never on the main thread.
     * [gen]: this connect's generation. Once a disconnect or a newer connect has moved it on, the
     * connect is no longer wanted: the mux test starts nothing more, and prepare stops after its
     * next blocking step with a CancellationException — which its two callers take for
     * "superseded", as they did a prepare that ran to its end overtaken. Every write of
     * process-wide state here (the pins saved, the group evictor's plan, the settings it is
     * "applied" from) happens only while it is still wanted: each tap runs its own prepare
     * on its own thread, and a slow one overtaken (a pin dial of seconds, a WireGuard name)
     * used to write after the newer one — the evictor followed the old plan and the screens
     * read the old connect's settings as the running ones (KI-059).
     * [recovery]: a reconnect of the service's own after a drop (not the user's Connect, nor
     * connect-on-open, nor always-on) — it never runs a mux test, it uses what is kept (Mux.choose).
     * [groupReload]: the reload a group's set-aside asked for (watchGroups) — the gap between such
     * reloads keeps counting (GroupEvict.Evictor.reset).
     */
    fun prepare(ctx: Context, store: Store, plan0: ConnectionPlan, label: String, gen: Long, recovery: Boolean = false, groupReload: Boolean = false): Intent {
        val wanted: () -> Boolean = { gen == generation.get() }
        // Overtaken: no more of this connect — said by an exception, as a timeout is (the callers' catch)
        fun superseded(): Nothing = throw java.util.concurrent.CancellationException("Connect superseded")
        // Certificate pinning on first use (CertPin.kt): a server whose link
        // asked for allowInsecure is dialled once, its leaf certificate hashed
        // and stored; the config then pins it. The core refuses allowInsecure
        // itself, so without this such a server never connected at all.
        //
        // The dials run here; the store takes the result on the main thread,
        // by id (CertPin.applyPins). This thread used to write the list by an
        // index it had looked up earlier, while a subscription refresh could
        // be replacing that very list on the main thread (clear + addAll).
        // The plan holds copies of the records, so its records are taken
        // from the store again afterwards, by id, and the pins learnt just
        // now reach the config. By id, not by the selection: a server picked
        // in the list while the pins were learnt used to be what this
        // connect built — under the label of the one it was asked for.
        //
        // First: does the way out read the names in TLS hellos (HelloCut,
        // the desktop's pathReadsHello)? Two dials, 2 s at most, on a
        // thread of their own — never the main one. Not through a tunnel of
        // ours (a switch in place keeps the last answer), and a recovery has
        // no time for it. On a path that reads names a certificate is the
        // real site's, not the server's: nothing is learned or dropped from
        // it, so the pins wait for the answer.
        //
        // Meanwhile this thread resolves the plan's WireGuard endpoint names
        // (TrustedDns, seconds each when the network lies): the two used to
        // run one after the other (plan 04 R7(b)). The plan taken from the
        // store below may name another endpoint — a server edited meanwhile —
        // which is resolved there; nothing is resolved twice. A plan that
        // could never be built is refused before any of it (below, again,
        // for the plan as taken from the store).
        EngineChoice.singboxOnlyInside(plan0).firstOrNull()?.let { srv: ServerConfig -> throw IllegalStateException(EngineChoice.singboxOnlyError(srv, EngineChoice.PLAN)) }
        val hello: Beside? = if (!recovery && !tunnelUp) Beside.start("irnf-hellocut") { HelloCut.refresh { line -> VpnState.addLog(line) } } else null
        val s0: AppSettings = onMain { store.settings }
        val wgTried: List<String> = ConfigBuilder.wgEndpointHosts(plan0)
        val wgEarly: Map<String, String> = resolveWgEndpoints(wgTried, s0)
        hello?.join()
        if (!wanted()) superseded()
        val cutHello = HelloCut.pathCut
        val pins: List<CertPin.PinUpdate> = if (cutHello) emptyList() else CertPin.learn(plan0, System.currentTimeMillis(),
            fetch = { srv -> CertPin.fetchLeafPin(srv.address, srv.port, CertPin.sniOf(srv)) },
            log = { line -> VpnState.addLog(line) })
        if (!wanted()) superseded()
        val fresh = onMain {
            // Overtaken meanwhile: the pins stay unsaved; the next connect to these servers learns them again
            if (wanted() && CertPin.applyPins(store.servers, pins)) store.saveServers()
            Fresh(plan0.withRecords { id: String -> store.serverById(id) }, store.settings, store.pool.toList(),
                (plan0 as? ConnectionPlan.Advanced)?.let { a: ConnectionPlan.Advanced -> store.profileById(a.profileId) })
        }
        val plan = fresh.plan
        val s = fresh.settings

        // A group member set aside lately for not answering stays out
        // (GroupEvict: kept across a reconnect of the same plan): the evictor
        // follows this plan from here — what it no longer holds is forgotten
        // first, so nothing is left out that nobody tests any more. Under the
        // generation's lock, and only while this connect is the latest move:
        // an overtaken one reset it to its own plan after the newer one had.
        var groupSkip: Set<String> = emptySet()
        if (!generation.ifCurrent(gen) {
                groupEvict.reset(plan, reload = groupReload)
                groupSkip = groupEvict.skip().toSet()
            }) superseded()

        // Which core, exactly as the desktop decides it (EngineChoice.kt):
        // a single server takes its own choice, and a chain/pool/advanced plan
        // runs on PattN as soon as ANY server in it asks for PattN. Whether
        // that core is bundled for this ABI is asked separately below.
        var engine = EngineChoice.chooseEngine(plan, s.defaultEngine)
        val single = plan as? ConnectionPlan.Single
        // A TUIC / AnyTLS server where sing-box cannot go (a chain, a group, a pool, a
        // profile) is refused now, before a mux test or a DNS lookup for a config that
        // could never be built (TunnelSetup.coreConfig refuses it as well)
        EngineChoice.singboxOnlyInside(plan).firstOrNull()?.let { srv: ServerConfig -> throw IllegalStateException(EngineChoice.singboxOnlyError(srv, EngineChoice.PLAN)) }

        // Geo rules only work when the core can read geoip.dat/geosite.dat.
        // Ask reality instead of hardcoding a flag, so the day those files
        // ship the bypass/block-ads rules start working on their own.
        val geo = GeoAssets.available(ctx)
        if (!geo && (s.routingMode == "bypass-ir" || s.routingMode == "bypass-cn" || s.blockAds))
            VpnState.addLog("No geoip.dat/geosite.dat on this device — geo routing rules are skipped.")

        // Managed DNS off drops every resolver a routing target brings — a
        // corporate WireGuard's own DNS above all. Say so, or nothing does.
        if (!s.dnsManaged) {
            val corp = ConfigBuilder.routedWgResolvers(plan)   // of what it dials, not of the whole store (C2)
            if (corp.isNotEmpty()) VpnState.addLog("⚠ Managed DNS is off, so the resolver of your WireGuard (${corp.joinToString(", ")}) is not in this config and names inside that network will not resolve — turn Settings → DNS managed by the app back on.")
        }

        // Every WireGuard endpoint that is a name gets an address, through a
        // resolver that does not believe a fake-IP network (TrustedDns.kt):
        // most of them already have, beside the hello check above. The
        // config takes the same map as when they were all resolved here —
        // a name the plan no longer dials is in no outbound, so it changes
        // nothing (ConfigBuilderTest …_C2) — unless the resolver settings
        // changed meanwhile: then they are all resolved again.
        val sameResolver = s.ipv6 == s0.ipv6 && s.dnsRemote == s0.dnsRemote
        val wgNow: List<String> = ConfigBuilder.wgEndpointHosts(plan)
        val wgIps: Map<String, String> =
            if (sameResolver) wgEarly + resolveWgEndpoints(wgNow.filter { h: String -> h !in wgTried }, s)
            else resolveWgEndpoints(wgNow, s)
        if (!wanted()) superseded()

        // sing-box has its own config format and only ever runs a single
        // server; PattN takes the very same JSON as the in-process core, so
        // it needs nothing here beyond being present.
        if (engine == EngineChoice.SINGBOX && (single == null || !SingboxCore.available(ctx))) {
            // TUIC / AnyTLS have no other core: said, not handed to one that refuses them
            if (single != null && EngineChoice.isSingboxOnly(single.server))
                throw IllegalStateException(EngineChoice.singboxOnlyError(single.server, EngineChoice.MISSING))
            if (single != null) VpnState.addLog("sing-box is not bundled for this device — using the in-process core.")
            else VpnState.addLog("sing-box cannot run a chain, pool or advanced plan — using the in-process core.")
            engine = EngineChoice.XRAY
        }
        if (engine == EngineChoice.PATTN && !XrayPattnCore.available(ctx)) {
            // A server alone that carries dialMode's OOB bytes or the `merge` mask
            // (EngineChoice.needsPattn): the official core has neither, dials without
            // them, and comes up "Connected" with nothing passing — refused by name
            // instead, as the desktop refuses without PattN (xrayManager.validateWithFallback).
            // A plan of several servers — a chain, a group, the pool, a routing profile —
            // keeps the fallback below as it was: advanced routing and chains must not
            // change (the owner's rule, 2026-12-03), and the rest of such a plan may well
            // run. Plaintext VLESS/Trojan falls back too: the official core refuses it in
            // words of its own.
            val alone: ServerConfig? = single?.server?.takeIf { srv: ServerConfig -> !Groups.isGroupRecord(srv) }
            if (alone != null && EngineChoice.needsPattn(alone))
                throw IllegalStateException(tf("engine.pattnMissing", "name" to alone.name.ifBlank { alone.address }))
            VpnState.addLog("Xray-PattN is not bundled for this device (arm64 only) — using the in-process core. A config that needs plaintext VLESS/Trojan will be refused by it.")
            engine = EngineChoice.XRAY
        }
        // Mux (Mux.kt, spec §4): which of the plan's servers carry it —
        // Settings → Mux, and in auto the selected server's own test, run
        // here (a throwaway core, at most 8 s) when it has no fresh verdict,
        // its verdict is past its age, or a drop marked it for a recheck —
        // never before a retry is due, never on a reconnect of the
        // service's own. sing-box and a chain's hops never get it; off,
        // the config is the one of before.
        val mux = if (engine == EngineChoice.SINGBOX) Mux.Pick.NONE else Mux.choose(
            mode = store.muxMode, connection = plan, cache = store.muxProbes,
            now = { System.currentTimeMillis() },
            test = { srv: ServerConfig -> XrayTester.probeMux(ctx, srv, s, wanted) },
            remember = { fp: String, p: Mux.Probe -> store.rememberMux(fp, p) },
            log = { line: String -> VpnState.addLog(line) },
            wanted = wanted,
            recovery = recovery
        )
        if (!wanted()) superseded()
        // This session's credentials for the tunnel's own inbounds (LocalAuth.kt):
        // hev and the app's clients present them, no other app has them.
        val auth = LocalAuth.random()
        // LAN sharing, when on and when it fits beside this connection's own
        // ports (the tunnel's may have been moved onto it since it was set).
        val lan = lanShareFor(ctx, s, fresh.pool)
        // A config that runs a group opens the core's metrics listener on a
        // loopback port picked free now: the session reads its groups' health
        // check there (watchGroups). Without a group the config opens none.
        val metricsPort = if (engine == EngineChoice.SINGBOX) 0 else freeLocalPort(setOf(s.socksPort, s.httpPort))
        // ...and every TCP dial through a hop rides a loopback socket on another (ConfigBuilder.relayHopDials)
        val relayPort = if (engine == EngineChoice.SINGBOX) 0 else freeLocalPort(setOf(s.socksPort, s.httpPort, metricsPort))
        val built = TunnelSetup.coreConfig(engine, plan, s, geo, wgIps, auth, lan, muxIds = mux.ids,
            groupSkip = groupSkip, metricsPort = metricsPort, relayPort = relayPort, cutHello = cutHello,
            coreVersion = { e -> if (e == EngineChoice.PATTN) XrayPattnCore.version(ctx) else XrayCore.version() }) { line -> VpnState.addLog(line) }
        engine = built.engine
        val config = built.json
        val watched = built.groups.isNotEmpty() && metricsPort > 0 && engine != EngineChoice.SINGBOX
        if (watched && groupSkip.isNotEmpty() && !groupReload)
            VpnState.addLog("Groups: ${groupSkip.size} member(s) set aside lately for not answering stay out of this connection — the app tests them and brings each back when it answers")

        // What the OS resolves at: the tunnel peer under managed DNS (every
        // query enters the TUN and dns-out answers it), the user's own public
        // resolvers otherwise. A sing-box-format config carries no hijack.
        val hijacks = engine != EngineChoice.SINGBOX
        val adapterDns = DnsPlan.adapterDnsServers(s, if (hijacks) TUN_DNS4 else null)

        // What this connect is built from: the screens name every change made
        // after it that the running tunnel does not carry (SettingsApply).
        // Only while it is the latest move, under the generation's lock: an
        // overtaken connect's settings over the newer one's were a false
        // "pending settings", and that holds back group reloads (pendingApply).
        val applied = SettingsApply.Applied(s, fresh.profile, SettingsApply.muxRead(store.muxMode, plan, engine), SettingsApply.chainsOf(plan))
        if (!generation.ifCurrent(gen) { VpnState.setApplied(applied) }) superseded()
        // ...and what of the routing would not do what the screen says
        TunnelSetup.routingNotes(plan, s, engine, geo, privateDnsName(ctx)).forEach { line: String -> VpnState.addLog(line) }

        return Intent(ctx, XrayVpnService::class.java).apply {
            action = ACTION_CONNECT
            putExtra(EXTRA_CONFIG, config)
            putExtra(EXTRA_ENGINE, engine)
            putExtra(EXTRA_SOCKS, s.socksPort)
            putExtra(EXTRA_SOCKS_USER, auth.user)
            putExtra(EXTRA_SOCKS_PASS, auth.pass)
            putStringArrayListExtra(EXTRA_DNS, ArrayList(adapterDns))
            putExtra(EXTRA_LABEL, label)
            putExtra(EXTRA_IPV6, s.ipv6)
            putExtra(EXTRA_PERAPP_MODE, s.perAppMode)
            putStringArrayListExtra(EXTRA_PERAPPS, ArrayList(s.perApps))
            if (lan != null) putExtra(EXTRA_LAN, lan.toJson().toString())
            if (mux.onDrop.isNotEmpty() && built.engine != EngineChoice.SINGBOX) putStringArrayListExtra(EXTRA_MUX, ArrayList(mux.onDrop))
            if (watched) { putExtra(EXTRA_METRICS, metricsPort); putExtra(EXTRA_GROUPS, GroupEvict.mapToJson(built.groups)) }
            if (groupReload) putExtra(EXTRA_GROUP_RELOAD, true)
            // read off the plan as built, never fed back into it (the desktop's deadRouteNotice)
            putExtra(EXTRA_WATCHED, StallWatch.watches(plan, s.routingMode))
        }
    }

    /**
     * A loopback port free right now, none of [avoid] (the tunnel's own
     * inbounds); 0 when none could be had — the config then opens no
     * metrics listener and no group is watched.
     */
    private fun freeLocalPort(avoid: Set<Int>): Int = LocalPort.free(avoid)

    /** The LAN share this connection opens: null when it is off, or when it no longer fits (said in the log). */
    private fun lanShareFor(ctx: Context, s: AppSettings, pool: List<PoolEntry>): LanShare? {
        val lan = LanShareStore.load(ctx)
        if (!lan.enabled) return null
        val problem = lan.problem(s, pool)
        if (problem != null) {
            VpnState.addLog("⚠ LAN sharing is off for this connection: $problem — fix it under Settings → LAN sharing")
            return null
        }
        return lan
    }

    /** WireGuard endpoint names ([ConfigBuilder.wgEndpointHosts]) resolved through TrustedDns; logged as the desktop does. */
    private fun resolveWgEndpoints(hosts: List<String>, s: AppSettings): Map<String, String> {
        val map = HashMap<String, String>()
        for (h in hosts) {
            val r = TrustedDns.resolveHost(h, ipv6 = s.ipv6, doh = s.dnsRemote)
            if (r.ips.isEmpty()) { VpnState.addLog("Could not resolve the WireGuard endpoint $h — leaving it to the core"); continue }
            map[h] = r.ips[0]
            when (r.source) {
                "doh" -> VpnState.addLog("WireGuard endpoint: this network answered $h with ${r.suspect.joinToString(", ")}; using ${r.ips[0]} from DoH instead")
                "os-suspect" -> VpnState.addLog("WireGuard endpoint: $h resolves to ${r.ips[0]}, which no public server can be — if the endpoint is not on this LAN, the network is answering for it")
            }
        }
        if (map.isNotEmpty()) VpnState.addLog("WireGuard endpoint: " + map.entries.joinToString(", ") { "${it.key} → ${it.value}" })
        return map
    }
}
