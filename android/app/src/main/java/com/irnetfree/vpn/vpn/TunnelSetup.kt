package com.irnetfree.vpn.vpn

import com.irnetfree.vpn.core.AppSettings
import com.irnetfree.vpn.core.ConfigBuilder
import com.irnetfree.vpn.core.ConnectionPlan
import com.irnetfree.vpn.core.CoreCompat
import com.irnetfree.vpn.core.DialMode
import com.irnetfree.vpn.core.EngineChoice
import com.irnetfree.vpn.core.GroupEvict
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.JsonImport
import com.irnetfree.vpn.core.LanShare
import com.irnetfree.vpn.core.LocalAuth
import com.irnetfree.vpn.core.PoolEntry
import com.irnetfree.vpn.core.RouteRule
import com.irnetfree.vpn.core.RoutingProfiles
import com.irnetfree.vpn.core.RuleValues
import com.irnetfree.vpn.core.ServerConfig
import com.irnetfree.vpn.core.SingboxConfig
import org.json.JSONArray
import org.json.JSONObject

/**
 * The pure parts of bringing the tunnel up, kept out of the VpnService so the
 * JVM tests reach them: which apps the TUN takes, and what hev is told.
 */
object TunnelSetup {
    /** What the VpnService.Builder is told. The two lists are never both used (the builder refuses a mix). */
    data class PerApp(val allowed: List<String>, val disallowed: List<String>)

    /**
     * Our own package is never inside the TUN: the core's sockets would loop
     * back into it. "Only these apps" simply leaves it out of the list — and if
     * that leaves nothing, the whole device goes through, minus us.
     */
    fun perApp(mode: String, apps: List<String>, self: String): PerApp {
        val others = apps.filter { it.isNotBlank() && it != self }.distinct()
        return when {
            mode == "allow" && others.isNotEmpty() -> PerApp(others, emptyList())
            mode == "disallow" -> PerApp(emptyList(), others + self)
            else -> PerApp(emptyList(), listOf(self))
        }
    }

    /** What the self-check reads off hev's counters a few seconds after a connect (carry). */
    enum class Carry { UNKNOWN, NOTHING_IN, NOTHING_IN_YET, NOTHING_BACK, CARRYING }

    /**
     * The self-check's reading of hev's counters: [tx] what entered the TUN,
     * [rx] what came back (-1: unreadable). [onlyApps]: "Only these apps" is
     * in force, so the TUN takes the chosen apps alone — and none of them
     * open is no packet at all, which on the whole device means apps are not
     * reaching the tunnel, and here means nothing (NOTHING_IN_YET). It put a
     * red "Apps aren't reaching the tunnel" on Home under a working tunnel.
     */
    fun carry(tx: Long, rx: Long, onlyApps: Boolean): Carry = when {
        tx < 0L || rx < 0L -> Carry.UNKNOWN
        tx == 0L -> if (onlyApps) Carry.NOTHING_IN_YET else Carry.NOTHING_IN
        rx == 0L -> Carry.NOTHING_BACK
        else -> Carry.CARRYING
    }

    /**
     * hev-socks5-tunnel's config: the TUN → the core's local SOCKS inbound, with
     * the session's credentials when the inbound asks for them (LocalAuth.kt).
     * They are single-quoted, so a quote inside is doubled — LocalAuth.random()
     * never makes one, but nothing else here stops a caller that does.
     *
     * The idle limits are hev's two defaults, named: one key for both
     * (read-write-timeout: 60000) cut every TCP connection idle for a minute —
     * a chat or a push channel between its keep-alives — under "Connected".
     */
    fun tun2socksYaml(socksPort: Int, auth: LocalAuth?, mtu: Int, ipv4: String, ipv6: String?): String = buildString {
        fun q(s: String) = s.replace("'", "''")
        append("tunnel:\n  mtu: $mtu\n  ipv4: $ipv4\n")
        if (ipv6 != null) append("  ipv6: '$ipv6'\n")
        append("socks5:\n  port: $socksPort\n  address: 127.0.0.1\n  udp: 'udp'\n")
        if (auth != null) append("  username: '${q(auth.user)}'\n  password: '${q(auth.pass)}'\n")
        append("misc:\n  task-stack-size: 20480\n  connect-timeout: 5000\n  tcp-read-write-timeout: 300000\n  udp-read-write-timeout: 60000\n  log-level: warn\n")
    }

    /** The core a connect really runs, its config, and the groups that config runs (ConfigBuilder.Built; empty: none). */
    class CoreConfig(val engine: String, val json: String, val groups: List<GroupEvict.Group> = emptyList())

    /**
     * A JSON server set to run raw (exactly as written) — which the desktop
     * does in proxy mode only. Android's VPN is always a TUN, so here it runs
     * in its full form; the stored mode is kept, so a backup round-trips.
     */
    fun setToRaw(server: ServerConfig): Boolean = server.isJson && server.jsonMode == JsonImport.MODE_RAW

    /**
     * The servers a plan routes to: a single server, a chain's hops, the
     * targets of a pool's entries or of advanced routing's rules (not every
     * server the store holds, which those plans carry along). A group stands
     * for its members (Groups.serversOf).
     */
    fun planTargets(plan: ConnectionPlan): List<ServerConfig> = planRecords(plan).flatMap { srv: ServerConfig -> Groups.serversOf(srv) }

    private fun planRecords(plan: ConnectionPlan): List<ServerConfig> {
        fun resolve(t: String, byId: Map<String, ServerConfig>, chains: Map<String, List<ServerConfig>>): List<ServerConfig> = when {
            t.startsWith("chain:") -> chains[t.substring(6)] ?: emptyList()
            t == "proxy" -> listOfNotNull(byId.values.firstOrNull { srv: ServerConfig -> srv.outbound.length() > 0 })
            else -> listOfNotNull(byId[t])
        }
        return when (plan) {
            is ConnectionPlan.Single -> listOf(plan.server)
            is ConnectionPlan.Chain -> plan.members
            is ConnectionPlan.Pool -> (plan.entries.map { e: PoolEntry -> e.target } + plan.primary)
                .flatMap { t: String -> resolve(t, plan.serversById, plan.chainsById) }
            // the bases the targets ride on are routed to as well (RoutingProfiles.basesOf)
            is ConnectionPlan.Advanced -> (plan.rules.map { r: RouteRule -> r.target } + plan.def + RoutingProfiles.basesOf(plan))
                .flatMap { t: String -> resolve(t, plan.serversById, plan.chainsById) }
        }
    }

    /**
     * The config for [engine]: sing-box's own format for a single server, the
     * Xray format for everything else — PattN takes that very JSON, so the
     * in-process core and PattN carry LAN sharing identically. A server
     * sing-box cannot express (WireGuard, an exotic transport) falls back to
     * the Xray format on the in-process core, and says so through [log].
     * (XrayVpnService.prepare has already moved a non-single plan, or a
     * sing-box that is not bundled, onto the in-process core.) A TUIC or
     * AnyTLS server has no such fallback: one this cannot run is thrown
     * (IllegalStateException, a message for the user naming it).
     *
     * [muxIds]: the servers whose outbounds carry Xray's mux (Mux.choose) — in
     * the Xray format only; sing-box's config never has it.
     *
     * [groupSkip], [metricsPort]: the group members set aside, and where a
     * config that runs a group opens its metrics listener (ConfigBuilder.build).
     * [relayPort]: the chain relay's loopback port, locked with [auth]
     * (ConfigBuilder.relayHopDials); 0: none.
     *
     * [cutHello]: the path reads the names in TLS hellos (HelloCut.pathCut), so
     * the Xray config cuts them into records — in the Xray format only; the
     * sing-box format is left as it was (its own cut is not proved on Android).
     */
    fun coreConfig(
        engine: String, plan: ConnectionPlan, s: AppSettings, geo: Boolean, wgIps: Map<String, String>,
        auth: LocalAuth?, lan: LanShare?, muxIds: Set<String> = emptySet(),
        groupSkip: Set<String> = emptySet(), metricsPort: Int = 0, relayPort: Int = 0, cutHello: Boolean = false,
        coreVersion: (String) -> String = { "" }, log: (String) -> Unit
    ): CoreConfig {
        val single = plan as? ConnectionPlan.Single
        // Raw (exactly as written) runs on the desktop in proxy mode; Android's
        // VPN is always a TUN, so a JSON server set to raw runs in its full form
        // here, wherever the plan uses it — said once per connect.
        planTargets(plan).filter { srv: ServerConfig -> setToRaw(srv) }.distinctBy { srv: ServerConfig -> srv.id }
            .forEach { srv: ServerConfig -> log("\"${srv.name}\" is set to run raw — on Android its full form runs, so the app's DNS and tunnel rules apply") }
        // TUIC and AnyTLS: sing-box or nothing (EngineChoice.isSingboxOnly). Inside a
        // chain, a group, a pool or a profile they cannot run, and alone what sing-box
        // cannot express (a pinned certificate) has no Xray to fall back to: refused,
        // naming the server, rather than an outbound the Xray core rejects at load.
        EngineChoice.singboxOnlyInside(plan).firstOrNull()?.let { srv: ServerConfig -> throw IllegalStateException(EngineChoice.singboxOnlyError(srv, EngineChoice.PLAN)) }
        // Xray-PattN's dialMode: a value the core refuses, or a Decoy222 beside what it
        // cannot work with, refused by name (DialMode.planRefusal) — never a config that
        // fails every dial, or a decoy the core silently does not send
        DialMode.planRefusal(plan)?.let { why: String -> throw IllegalStateException(why) }
        val only = single?.server?.takeIf { srv: ServerConfig -> EngineChoice.isSingboxOnly(srv) }
        if (only != null) {
            if (engine != EngineChoice.SINGBOX) throw IllegalStateException(EngineChoice.singboxOnlyError(only, EngineChoice.ENGINE))
            val sb = try { SingboxConfig.build(only, s, auth, lan) } catch (e: Exception) {
                throw IllegalStateException(if (SingboxConfig.isPinned(only)) EngineChoice.singboxOnlyError(only, EngineChoice.PIN)
                    else "\"${only.name}\": ${e.message} — and ${EngineChoice.protocolName(only)} runs on sing-box only, so it cannot connect")
            }
            return CoreConfig(engine, sb.toString())
        }
        if (engine == EngineChoice.SINGBOX && single != null) {
            try {
                return CoreConfig(engine, SingboxConfig.build(single.server, s, auth, lan).toString())
            } catch (t: Throwable) {
                log("sing-box: ${t.message} — using the in-process core")
            }
        }
        val e = if (engine == EngineChoice.SINGBOX) EngineChoice.XRAY else engine
        val built = ConfigBuilder.buildWithGroups(plan, s, geoAssets = geo, wgEndpointIps = wgIps, inboundAuth = auth, lan = lan, muxIds = muxIds,
            groupSkip = groupSkip, metricsPort = metricsPort, relayPort = relayPort, cutHello = cutHello)
        val config = built.config
        // ...and where a Decoy222 sits in the config itself: on an outbound that dials
        // through another (a chain's later hop, a target riding a base) the core ignores it
        DialMode.configRefusal(config, planTargets(plan))?.let { why: String -> throw IllegalStateException(why) }
        // Every outbound in the form THIS core's version takes (CoreCompat): where a
        // server sits (nested or flat), where its Mux is said, mKCP's, Hysteria's
        // and XDNS's settings, Decoy222's grammar — its version is asked only for a
        // config that has any
        if (!CoreCompat.needsCoreVersion(config)) return CoreConfig(e, config.toString(), built.groups)
        val version = coreVersion(e)
        CoreCompat.compatNotes(config, version).forEach { line: String -> log(line) }
        return CoreConfig(e, CoreCompat.adaptForCore(config, version).toString(), built.groups)
    }

    /**
     * The same config without LAN sharing — for a connect whose LAN port turned
     * out to be taken by another app when it came to bind it: bound on every
     * interface, one taken port takes the whole core down with "address in use".
     * Drops the lan-* inbounds and the rules that name only them; in a rule that
     * also names another inbound (the pool's), just their tags. Both formats:
     * Xray's routing.rules[].inboundTag, sing-box's route.rules[].inbound.
     */
    fun withoutLan(config: String): String {
        val c = JSONObject(config)
        val lan = setOf(LanShare.SOCKS_TAG, LanShare.HTTP_TAG)
        c.optJSONArray("inbounds")?.let { a -> c.put("inbounds", keep(a) { o -> o.optString("tag") !in lan }) }
        for ((section, key) in listOf("routing" to "inboundTag", "route" to "inbound")) {
            val rules = c.optJSONObject(section)?.optJSONArray("rules") ?: continue
            val out = JSONArray()
            for (i in 0 until rules.length()) {
                val r = rules.optJSONObject(i) ?: continue
                val tags = r.optJSONArray(key)
                if (tags == null) { out.put(r); continue }
                val rest = (0 until tags.length()).map { j -> tags.optString(j) }.filter { t -> t !in lan }
                if (rest.size == tags.length()) { out.put(r); continue }
                if (rest.isEmpty()) continue
                out.put(r.put(key, JSONArray(rest)))
            }
            // sing-box's route has no rules at all without LAN sharing
            if (out.length() == 0) c.getJSONObject(section).remove("rules") else c.getJSONObject(section).put("rules", out)
        }
        return c.toString()
    }

    /**
     * The log lines a connect owes about its routing — what it applies, and
     * whatever of the screen's routing it cannot (each said once a connect):
     *  - the simple mode it runs ("Routing: Bypass Iran …"), or the profile's rules;
     *  - a server on sing-box carries none of the app's routing here (SingboxConfig
     *    has no geo rules), so Bypass Iran and custom rules do not apply to it;
     *  - app rules ('process', from a Windows profile): Android never tells a VPN
     *    which app opened a connection, so they are left out;
     *  - Android's Private DNS set to a host ([privateDns]): the phone asks it,
     *    not the core's resolver, so a bypass can miss Iranian sites on foreign CDNs.
     */
    fun routingNotes(plan: ConnectionPlan, s: AppSettings, engine: String, geo: Boolean, privateDns: String?): List<String> {
        val out = ArrayList<String>()
        val adv = plan as? ConnectionPlan.Advanced
        val modeOn = (adv == null || (adv.useMode ?: s.advancedUseMode)) && geo
        val mode = when (s.routingMode) { "bypass-ir" -> "Bypass Iran"; "bypass-cn" -> "Bypass China"; "direct" -> "Direct"; else -> "Global" }
        if (engine == EngineChoice.SINGBOX) {
            if (s.routingMode != "global" || s.customRules.isNotEmpty())
                out.add("⚠ This server runs on sing-box, which carries none of the app's routing here — $mode and the custom rules do not apply to it. Choose Xray as its core in its edit sheet to have them.")
            return out
        }
        if (adv != null) {
            val apps = adv.rules.count { r: RouteRule -> r.type == "process" }
            out.add("Routing: the profile's ${adv.rules.size - apps} rule(s)" + (if (modeOn && s.routingMode.startsWith("bypass")) ", then $mode under them" else "") + ", the rest to its default")
            if (apps > 0) out.add("⚠ ${if (apps == 1) "1 app rule" else "$apps app rules"} of this profile came from Windows and ${if (apps == 1) "is" else "are"} left out: Android does not tell a VPN which app opened a connection. Settings → Per-app routing chooses which apps use the VPN at all.")
        } else {
            out.add("Routing: $mode" + when {
                s.routingMode == "bypass-ir" && geo -> " — Iranian sites go direct, by name (sniffing ${if (s.enableSniffing) "on" else "OFF — names are not seen"}) and by address"
                s.routingMode.startsWith("bypass") && !geo -> " — not applied: no geo data on this device"
                else -> ""
            })
        }
        // an IP or port value no core reads is left out of the config (RuleValues) — said, or the rule just seemed not to work
        val dropped = ((adv?.rules ?: emptyList()) + s.customRules)
            .flatMap { r: RouteRule -> RuleValues.unusable(r.type, r.value.split(RULE_SEPARATORS).map { v: String -> v.trim() }.filter { v: String -> v.isNotEmpty() }) }
            .distinct()
        if (dropped.isNotEmpty())
            out.add("⚠ Routing: ${dropped.size} value(s) in your rules are not an IP or a port a core can read, and are left out: " +
                dropped.take(5).joinToString(", ") + (if (dropped.size > 5) ", …" else "") + " — fix them in the rule editor")
        if (privateDns != null && s.routingMode.startsWith("bypass") && modeOn)
            out.add("⚠ Android's Private DNS is set to $privateDns: the phone asks it (through the tunnel) instead of the app's resolver, so $mode can miss Iranian sites that sit on foreign CDNs. Set Private DNS to Automatic or Off (Android Settings → Network → Private DNS).")
        return out
    }

    /** How a rule's value is split into values — ConfigBuilder's SEPARATORS. */
    private val RULE_SEPARATORS = Regex("[|,]")

    private fun keep(a: JSONArray, pred: (JSONObject) -> Boolean): JSONArray {
        val out = JSONArray()
        for (i in 0 until a.length()) { val o = a.optJSONObject(i) ?: continue; if (pred(o)) out.put(o) }
        return out
    }
}
