package com.irnetfree.vpn.core

import org.json.JSONObject

/**
 * Port of src/main/engineChoice.js — which core runs a connection plan.
 *
 *  - single:   the server's own choice (edit screen), else the default engine
 *  - chain / pool / advanced: "xray-pattn" if the default is PattN or ANY server
 *    that takes part asks for it — PattN accepts everything the official core
 *    does plus plaintext VLESS/Trojan, so a chain with one plaintext hop must
 *    run on it. Otherwise the official core.
 *  - "sing-box" is a single-config engine only: it has no chain/pool translator,
 *    so a plan that is not a single server never resolves to it — nor does a
 *    group (Groups.kt) selected alone: it has no balancer. A group runs on
 *    PattN when one of its members asks for it, else on the official core.
 *  - TUIC and AnyTLS are the other way round: sing-box or nothing
 *    ([isSingboxOnly]) — a single such server always runs on it, and one
 *    anywhere else is refused by the config path ([singboxOnlyInside]).
 *  - a plan the rules above put on an Xray-format core moves to PattN when
 *    one of its servers carries what only Xray-PattN runs — dialMode's OOB
 *    bytes, the `merge` mask ([needsPattn]) — or what the official core
 *    refuses at load, a plaintext VLESS / Trojan to a public address
 *    ([needsPlaintextCore]): whatever core the record names, as the desktop
 *    does. The desktop decides both at connect time, from the built config
 *    (xrayManager.validateWithFallback: pattnOobNeeds first, then the
 *    official core's own refusal, PLAINTEXT_REJECT); the phone decides here,
 *    from the records, because the in-process core's refusal comes too late
 *    to retry on another (tests/fixtures/engine/cases.json says which cases
 *    the two decide at different moments).
 *  - a literal "proxy" target (Android's own: a rule or a default that names
 *    no server) is the first server, as ConfigBuilder builds it.
 *
 * This is the app's decision, not the device's: whether the chosen core is
 * actually bundled for this ABI is a separate question, asked at connect time
 * (XrayPattnCore.available / SingboxCore.available), which falls back to the
 * in-process core and says so in the log.
 */
object EngineChoice {
    const val XRAY = "xray"
    const val PATTN = "xray-pattn"
    const val SINGBOX = "sing-box"

    /** Every server a plan can dial, duplicates allowed (engineChoice.planServers); a group stands for its members. */
    fun planServers(plan: ConnectionPlan?): List<ServerConfig> = planRecords(plan).flatMap { s: ServerConfig -> Groups.serversOf(s) }

    /**
     * Every record a plan names — a group as its record — duplicates allowed:
     * a single server, a chain's hops, every target of a pool and every target
     * and base of an advanced plan (ConfigBuilder.dialledRecords adds a pool's
     * primary when no entry names it).
     */
    fun planRecords(plan: ConnectionPlan?): List<ServerConfig> = when (plan) {
        null -> emptyList()
        is ConnectionPlan.Single -> listOf(plan.server)
        is ConnectionPlan.Chain -> plan.members
        is ConnectionPlan.Pool -> targetsServers(plan.entries.map { it.target }, plan.serversById, plan.chainsById)
        // the bases a profile's targets ride on are dialled too (spec §2: planServers includes bases)
        is ConnectionPlan.Advanced ->
            targetsServers(plan.rules.map { it.target } + plan.def + RoutingProfiles.basesOf(plan), plan.serversById, plan.chainsById)
    }

    private fun targetsServers(
        targets: List<String?>,
        serversById: Map<String, ServerConfig>,
        chainsById: Map<String, List<ServerConfig>>
    ): List<ServerConfig> {
        val out = ArrayList<ServerConfig>()
        for (tg in targets) {
            if (tg.isNullOrEmpty() || tg == "direct" || tg == "block") continue
            if (tg.startsWith("chain:")) { chainsById[tg.substring(6)]?.let { out.addAll(it) }; continue }
            // A literal "proxy" is the first server with an outbound — the one
            // ConfigBuilder dials for it (Registry.proxyFallback); none: nothing,
            // as the builder then sends it direct. Skipping it here put a TUIC
            // server or a PattN one behind "proxy" past the checks that read this
            // list (owner's decision OQ-29, 2026-12-03: "proxy" stays, and means
            // the same everywhere).
            if (tg == PROXY_TARGET) { firstServer(serversById)?.let { out.add(it) }; continue }
            serversById[tg]?.let { out.add(it) }
        }
        return out
    }

    /** Android's literal target "proxy": the first server (ConfigBuilder.Registry.proxyFallback). */
    private const val PROXY_TARGET = "proxy"

    /** What a "proxy" target dials: the first server that has an outbound, as ConfigBuilder picks it. */
    private fun firstServer(serversById: Map<String, ServerConfig>): ServerConfig? =
        serversById.values.firstOrNull { s: ServerConfig -> s.outbound.length() > 0 }

    /**
     * A Hysteria2 server that asked for "allow insecure" and names no certificate
     * (engineChoice.js needsInsecureCore): the Xray cores have no way left to
     * accept an unverified certificate (allowInsecure is gone; CertPin's
     * trust-on-first-use is a TCP handshake, and Hysteria is QUIC) — sing-box
     * still has one. A self-signed certificate is how most of them are set up.
     */
    fun needsInsecureCore(server: ServerConfig?): Boolean {
        val st = server?.outbound?.optJSONObject("streamSettings") ?: return false
        val tls = st.optJSONObject("tlsSettings") ?: return false
        return st.optString("network") == "hysteria" && tls.optBoolean("allowInsecure") &&
            tls.optString("pinnedPeerCertSha256").isBlank() && tls.optString("verifyPeerCertByName").isBlank() &&
            server.certPin.isBlank()
    }

    /**
     * A MASQUE server (a JSON one too): only the Xray cores run it — sing-box
     * has no MASQUE and no WARP at all — whatever the record says (engineChoice.js isMasque).
     */
    fun isMasque(server: ServerConfig?): Boolean = Masque.isMasque(server)

    /** The protocols no Xray core speaks: sing-box alone runs them. */
    val SINGBOX_ONLY: Set<String> = setOf("tuic", "anytls")

    /**
     * A TUIC or AnyTLS server: MASQUE turned around — sing-box runs it,
     * whatever the record or Settings → Default core says, and nothing else
     * can (engineChoice.js isSingboxOnly). sing-box runs one server on its
     * own, so such a server inside a chain, a group, a pool or a routing
     * profile cannot run at all: [singboxOnlyInside] names it, and the connect
     * refuses it rather than build an outbound the Xray core rejects.
     */
    fun isSingboxOnly(server: ServerConfig?): Boolean =
        server != null && (server.protocol in SINGBOX_ONLY || server.outbound.optString("protocol") in SINGBOX_ONLY)

    /** The protocol's name as the user knows it: "TUIC" / "AnyTLS" (the record's own protocol otherwise). */
    fun protocolName(server: ServerConfig): String {
        val p = server.outbound.optString("protocol").ifBlank { server.protocol }
        return when (p) {
            "tuic" -> "TUIC"
            "anytls" -> "AnyTLS"
            else -> p
        }
    }

    /**
     * The TUIC / AnyTLS servers [plan] would put where sing-box cannot go —
     * inside a chain, a group (a group selected alone too: it runs on Xray's
     * balancer), a pool or a routing profile — each once. Empty for a plan
     * of one plain server, whatever it is.
     */
    fun singboxOnlyInside(plan: ConnectionPlan?): List<ServerConfig> {
        val single = (plan as? ConnectionPlan.Single)?.server
        if (single != null && !Groups.isGroupRecord(single)) return emptyList()
        return planServers(plan).filter { s: ServerConfig -> isSingboxOnly(s) }.distinctBy { s: ServerConfig -> s.id }
    }

    /** "a TUIC server" / "an AnyTLS server", for a sentence about [server]. */
    fun serverKind(server: ServerConfig): String {
        val p = protocolName(server)
        val vowel = p.isNotEmpty() && p[0].lowercaseChar() in "aeiou"
        return (if (vowel) "an " else "a ") + p + " server"
    }

    /**
     * Why a TUIC / AnyTLS server cannot run, in words for the user — the line
     * a connect, a test or a config build refuses with (engineChoice.js
     * singboxOnlyError, its English):
     *  - [PLAN]:    it was put in a chain, a group, the pool or a routing profile;
     *  - [MISSING]: sing-box is not bundled for this device;
     *  - [PIN]:     its certificate is pinned, which sing-box cannot keep
     *               (SingboxConfig.isPinned) — and there is no Xray to fall back to;
     *  - [ENGINE]:  the connect was handed another core.
     */
    fun singboxOnlyError(server: ServerConfig, why: String): String {
        val name = server.name.ifBlank { protocolName(server) }
        val kind = serverKind(server)
        return when (why) {
            MISSING -> "\"$name\" is $kind: it runs only on the sing-box core, which is not bundled for this device (arm64 only)."
            PIN -> "\"$name\" is $kind with a pinned certificate (pcs, vcn or pinned on first use): sing-box, the only core it runs on, " +
                "could check it only by accepting any certificate — remove the pin in its edit sheet to connect."
            ENGINE -> "\"$name\" is $kind: it runs only on the sing-box core, and this connection is not on it."
            else -> "\"$name\" is $kind: it runs only on its own, on sing-box — not inside a chain, a group, the proxy pool or a routing profile."
        }
    }

    const val PLAN = "plan"
    const val MISSING = "missing"
    const val PIN = "pin"
    const val ENGINE = "engine"

    /**
     * Every outbound [server] brings into an Xray config: its own and, for a
     * JSON server, the helpers it dials through (ConfigBuilder.withHelpers) —
     * the desktop's checks read every outbound of the built config.
     */
    private fun outboundsOf(server: ServerConfig): List<JSONObject> =
        if (server.isJson) listOf(server.outbound) + server.extraOutbounds else listOf(server.outbound)

    /**
     * What only Xray-PattN 26.10.27 and newer runs, in any outbound the server
     * brings — a JSON server's helpers too (the desktop's
     * xrayManager.pattnOobNeeds, at connect time there): a non-empty
     * `streamSettings.sockopt.dialMode` (its OOB bytes "oob.0", its TTLs
     * "ttl.10", its Decoy222 SNI spoof "Decoy222.<name>" — DialMode.kt; the
     * official core has no such key and dials without it, an older PattN refuses
     * it at dial time) or a finalmask with the fork's `merge` TCP mask. The
     * bundled PattN (26.12.25) runs every one of them, Decoy222 in either
     * grammar (CoreCompat writes it in the core's own).
     */
    fun needsPattn(server: ServerConfig?): Boolean =
        server != null && outboundsOf(server).any { o: JSONObject -> carriesPattnDial(o) }

    /** A Decoy222 dialMode in any outbound [server] brings: only Xray-PattN sends the decoy. */
    fun carriesDecoy(server: ServerConfig): Boolean =
        outboundsOf(server).any { o: JSONObject -> DialMode.namesDecoy(DialMode.dialModeOf(o)) }

    private fun carriesPattnDial(o: JSONObject): Boolean {
        val st = o.optJSONObject("streamSettings") ?: return false
        // a string, as pattnOobNeeds asks: `typeof dialMode === 'string'`
        val mode = st.optJSONObject("sockopt")?.opt("dialMode")
        if (mode is String && mode.isNotBlank()) return true
        val tcp = st.optJSONObject("finalmask")?.optJSONArray("tcp") ?: return false
        return (0 until tcp.length()).any { i: Int -> tcp.optJSONObject(i)?.optString("type") == "merge" }
    }

    /**
     * A plaintext VLESS or Trojan outbound the official core refuses at load,
     * in any outbound the server brings (a JSON server's helpers too). The
     * desktop finds out by asking that core and, on its "… without TLS …
     * prohibited …" (xrayManager.PLAINTEXT_REJECT), runs the config on PattN
     * — the fork's one change is that it does not refuse it. The phone's
     * in-process core cannot be asked first, so this is upstream's rule itself
     * (infra/conf/xray.go validateOutboundTransportSecurity, read at v26.11.9;
     * the APK bundles a newer libv2ray), and nothing wider:
     *  - VLESS or Trojan only;
     *  - no transport security: `streamSettings.security` is neither tls nor
     *    reality (none, empty or absent);
     *  - a VLESS with its own encryption (anything but "" / "none") is not
     *    plaintext — Trojan has none to offer;
     *  - and the address is public ([needsTransportSecurity]). The address is
     *    the outbound's own (`settings.address`, else the first vnext /
     *    servers entry), the one the core reads; an outbound naming none is
     *    refused by the core for that before this rule, so it is not counted.
     */
    fun needsPlaintextCore(server: ServerConfig?): Boolean =
        server != null && outboundsOf(server).any { o: JSONObject -> plaintextToPublic(o) }

    private fun plaintextToPublic(o: JSONObject): Boolean {
        val proto = o.optString("protocol").lowercase()
        if (proto != "vless" && proto != "trojan") return false
        val security = o.optJSONObject("streamSettings")?.optString("security").orEmpty().lowercase()
        if (security == "tls" || security == "reality") return false
        val settings = o.optJSONObject("settings") ?: return false
        // the flat form (settings.address) wins, as the core's Build() reads it; else the first vnext / servers entry
        val flat = settings.optString("address").isNotEmpty()
        val entry: JSONObject? = if (flat) settings else settings.optJSONArray(if (proto == "vless") "vnext" else "servers")?.optJSONObject(0)
        if (entry == null) return false
        if (proto == "vless") {
            val enc = if (flat) settings.optString("encryption") else entry.optJSONArray("users")?.optJSONObject(0)?.optString("encryption").orEmpty()
            if (enc.isNotEmpty() && enc != "none") return false
        }
        val address = entry.optString("address").trim()
        return address.isNotEmpty() && needsTransportSecurity(address)
    }

    /**
     * Upstream's requiresTransportSecurity: an IP that is not private,
     * loopback or link-local (Go's net.IP rules: 10/8, 172.16/12,
     * 192.168/16, fc00::/7; 127/8, ::1; 169.254/16, fe80::/10 — CGNAT
     * 100.64/10 is public to it), or a name that is none of the private ones
     * (geodata's private-domain list: these suffixes, and any single label).
     */
    fun needsTransportSecurity(address: String): Boolean {
        val a = address.trim().removePrefix("[").removeSuffix("]")
        val v4 = v4Octets(a)
        if (v4 != null) return !privateV4(v4)
        val v6 = v6Groups(a)
        if (v6 != null) {
            // an IPv4-mapped address (::ffff:a.b.c.d) is judged as that IPv4, as Go's To4 does
            if ((0 until 5).all { i: Int -> v6[i] == 0 } && v6[5] == 0xffff) {
                return !privateV4(intArrayOf(v6[6] shr 8, v6[6] and 0xff, v6[7] shr 8, v6[7] and 0xff))
            }
            val loopback = (0 until 7).all { i: Int -> v6[i] == 0 } && v6[7] == 1
            return !(loopback || (v6[0] and 0xfe00) == 0xfc00 || (v6[0] and 0xffc0) == 0xfe80)
        }
        val name = a.lowercase().removeSuffix(".")
        if (SINGLE_LABEL.matches(name)) return false
        return PRIVATE_SUFFIXES.none { suffix: String -> name == suffix || name.endsWith(".$suffix") }
    }

    /** Xray's private domains (common/geodata privateDomainMatcher, v26.11.9), each matching itself and every name under it. */
    private val PRIVATE_SUFFIXES = listOf("lan", "localdomain", "example", "invalid", "localhost", "test", "local", "home.arpa", "internal")
    /** …and its dotless names (`regexp:^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`). */
    private val SINGLE_LABEL = Regex("^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$")
    private val HEX_GROUP = Regex("^[0-9a-fA-F]{1,4}$")

    private fun privateV4(p: IntArray): Boolean {
        val a = p[0]; val b = p[1]
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || a == 127 || (a == 169 && b == 254)
    }

    /** The four octets of a dotted IPv4 literal as Go parses one (no leading zeros), else null. */
    private fun v4Octets(s: String): IntArray? {
        val parts = s.split(".")
        if (parts.size != 4) return null
        val out = IntArray(4)
        for (i in 0 until 4) {
            val p = parts[i]
            if (p.isEmpty() || p.length > 3 || !p.all { c: Char -> c in '0'..'9' }) return null
            if (p.length > 1 && p[0] == '0') return null
            val n = p.toInt()
            if (n > 255) return null
            out[i] = n
        }
        return out
    }

    /** The eight 16-bit groups of an IPv6 literal (a dotted IPv4 tail counts as two), else null. */
    private fun v6Groups(s: String): IntArray? {
        if (!s.contains(':')) return null
        val halves = s.split("::")
        if (halves.size > 2) return null
        fun groups(part: String, lastHalf: Boolean): List<Int>? {
            if (part.isEmpty()) return emptyList()
            val items = part.split(":")
            val out = ArrayList<Int>()
            for (i in items.indices) {
                val item = items[i]
                if (lastHalf && i == items.size - 1 && item.contains('.')) {
                    val v4 = v4Octets(item) ?: return null
                    out.add((v4[0] shl 8) or v4[1]); out.add((v4[2] shl 8) or v4[3])
                } else {
                    if (!HEX_GROUP.matches(item)) return null
                    out.add(item.toInt(16))
                }
            }
            return out
        }
        val head = groups(halves[0], halves.size == 1) ?: return null
        if (halves.size == 1) return if (head.size == 8) head.toIntArray() else null
        val tail = groups(halves[1], true) ?: return null
        val zeros = 8 - head.size - tail.size
        if (zeros < 1) return null
        return (head + List(zeros) { 0 } + tail).toIntArray()
    }

    /**
     * The core for this plan. `defaultEngine` is the app-wide setting.
     *
     * sing-box keeps what it is given (a record that names it, a Hysteria2
     * that needs it): the desktop's PattN moves only ever leave an Xray-format
     * core. One exception, the desktop's too (singboxBuilder.js refuses such a
     * record, so it runs on Xray-PattN): a Decoy222 ([carriesDecoy]), which
     * sing-box would dial without, saying nothing.
     * Everything else that lands on an Xray-format core goes to PattN
     * when a server in it needs PattN ([needsPattn]) or is refused by the
     * official core ([needsPlaintextCore]) — whatever core its record names
     * ("Xray-PattN runs them, whatever core was asked", xrayManager.js).
     */
    fun chooseEngine(plan: ConnectionPlan?, defaultEngine: String = XRAY): String {
        val def = if (defaultEngine == PATTN) PATTN else XRAY
        // a group (Groups.kt) runs on an Xray core whatever its members ask: sing-box has no balancer
        val single: ServerConfig? = (plan as? ConnectionPlan.Single)?.server?.takeIf { s: ServerConfig -> !Groups.isGroupRecord(s) }
        val chosen: String = if (single == null) {
            if (planServers(plan).any { s: ServerConfig -> s.engine == PATTN }) PATTN else def
        } else if (isMasque(single)) {
            if (single.engine == PATTN) PATTN else def
        } else if (isSingboxOnly(single)) {
            SINGBOX
        } else {
            // a Hysteria2 that needs sing-box keeps it, as on the desktop (its
            // chooseEngine decides it before any PattN move is looked at)
            single.engine?.takeIf { e: String -> e.isNotBlank() } ?: if (needsInsecureCore(single)) SINGBOX else def
        }
        if (chosen == SINGBOX && single != null && !isSingboxOnly(single) && carriesDecoy(single)) return PATTN
        if (chosen == SINGBOX || chosen == PATTN) return chosen
        val servers: List<ServerConfig> = if (single != null) listOf(single) else configServers(plan)
        return if (servers.any { s: ServerConfig -> needsPattn(s) || needsPlaintextCore(s) }) PATTN else chosen
    }

    /**
     * The servers whose outbounds a plan's config carries, for the checks the
     * desktop runs on the config itself: [planServers], and a pool's primary
     * exit beside its entries (the standard ports' target, built into the same
     * config — the desktop's planServers leaves it out, its config does not).
     */
    private fun configServers(plan: ConnectionPlan?): List<ServerConfig> {
        val servers = planServers(plan)
        if (plan !is ConnectionPlan.Pool) return servers
        return servers + targetsServers(listOf(plan.primary), plan.serversById, plan.chainsById).flatMap { s: ServerConfig -> Groups.serversOf(s) }
    }

    /** Throwaway latency tests use an Xray-format core (buildTestConfig is Xray JSON). */
    fun testEngineFor(engineId: String?): String = if (engineId == PATTN) PATTN else XRAY

    /**
     * The Xray-format core a throwaway test of [server] runs on: the one
     * connecting to it would use — its own choice, else Settings → Default
     * core (the desktop's testEngineFor(chooseEngine(plan, defaultEngine)),
     * main.js). A server whose connect runs on sing-box is measured on
     * sing-box itself when it is bundled (XrayTester.start); a TUIC / AnyTLS
     * one only there.
     */
    fun testEngineFor(server: ServerConfig, defaultEngine: String = XRAY): String =
        testEngineFor(chooseEngine(ConnectionPlan.Single(server), defaultEngine))
}
