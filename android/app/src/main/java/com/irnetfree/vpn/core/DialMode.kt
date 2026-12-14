package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * Xray-PattN's `streamSettings.sockopt.dialMode`, read the way the core reads
 * it (patterniha/Xray-core v26.12.15: transport/internet/dialmode.go
 * parseDialMode, transport/internet/decoy/decoy.go Parse) — the desktop's
 * src/renderer/dialMode.js and src/main/dialModeGate.js on the phone. A
 * ";"-separated list of options for the first writes of a dialed TCP
 * connection:
 *
 *   oob[4|6].<v>[,<v>…]   each value 0–255 sent as an urgent (OOB) byte with one
 *                         of the first writes (Xray-PattN 26.10.27 and newer)
 *   ttl[4|6].<v>[,<v>…]   each of the first writes with that IP TTL / hop limit,
 *                         1–255 (26.11.30 and newer)
 *   Decoy222.[strict.][<method>.]<drop>.<name>
 *                         before the TLS ClientHello a decoy hello whose SNI is
 *                         <name> goes out and dies before the server; the
 *                         kernel's retransmission carries the real one
 *                         (26.12.14 and newer; Linux and Android only, no root)
 *
 * `_` in a list leaves that write as it is. `oob` (`ttl`) cannot be combined
 * with `oob4`/`oob6` (`ttl4`/`ttl6`), each at most once; Decoy222 stands alone
 * and at most once. Decoy222's parts: `strict.` closes a connection that cannot
 * send the decoy instead of sending it plain; <method> clienthello (the
 * default), fullhello, hellostart, hostname or hex (then <name> is the decoy's
 * own bytes in hex, 6 bytes or more); <drop> auto, auto-ipopt, ipopt, md5 or a
 * TTL 1–255 written without a sign or a leading zero; <name> a host name —
 * never an IP literal, letters, digits, `-` and `.` only, no empty label.
 *
 * The APK bundles Xray-PattN 26.12.15 (fetch-libs.sh), so every family runs on
 * it; any dialMode moves a connection onto it (EngineChoice.needsPattn). What
 * the core would refuse, or silently not do, is refused here by name instead:
 * in the editor ([draftRefusal], ServerFields.validate), at a connect
 * ([planRefusal], [configRefusal]: ConnectPrepare, TunnelSetup.coreConfig) and
 * at a test (XrayTester.start). Decoy222 (dialModeGate.js):
 *  - not with tcpFastOpen or tcpMptcp (refused at load);
 *  - not with oob or ttl in the same dialMode (refused at load);
 *  - not under a finalmask that splits the ClientHello (`fragment`), nor with
 *    the Fragment or Noise fields (both dial through another outbound,
 *    ConfigBuilder.applyFragments) — the app's own hello cut never touches an
 *    outbound with a dialMode (HelloCut.takesCut);
 *  - only a TLS ClientHello over TCP (TLS or REALITY over tcp, ws, grpc,
 *    httpupgrade, xhttp — not mKCP, not XHTTP over HTTP/3);
 *  - on an outbound with a dialerProxy it does nothing (the core only warns):
 *    the decoy acts on the socket the outbound dials itself — a chain's FIRST
 *    hop, never a later one, nor a target riding a base. Read off the config
 *    that will run ([configRefusal]).
 * Android has no sing-box SNI spoof (a desktop and router extension), so the
 * desktop's "two spoofs on one record" and "not on this platform" never apply.
 *
 * The refusals are thrown in English, their keys' words (plan.dm*), so the
 * screen says them in the app's language (PlanWords).
 */
object DialMode {
    const val DECOY = "Decoy222"
    /** Decoy222's methods (decoy.go methodNames); the first is the default. */
    val METHODS: List<String> = listOf("clienthello", "fullhello", "hellostart", "hostname", "hex")
    /** Decoy222's drops by name (decoy.go dropNames); a TTL 1–255 is the other kind. */
    val DROPS: List<String> = listOf("auto", "auto-ipopt", "ipopt", "md5")

    /** One oob / ttl option: its IP family ("", "4" or "6") and a value per leading write (null: `_`, left as it is). */
    data class Steps(val family: String, val steps: List<Int?>)

    /** Decoy222's parts: [drop] one of [DROPS] or "ttl" ([ttl]); [name] the decoy SNI, or [hex] its bytes. */
    data class Decoy(val strict: Boolean, val method: String, val drop: String, val ttl: Int = 0, val name: String = "", val hex: String = "")

    /**
     * A dialMode as the core reads it: its options — or [bad], why the core
     * refuses it: "unknown" (an option it has not got), "list" (a value out of
     * range), "decoy" (Decoy222's parts), "twice" (an option given twice, or
     * oob beside oob4/oob6), "alone" (Decoy222 beside oob or ttl); [part] where.
     */
    data class Parsed(
        val oob: List<Steps> = emptyList(), val ttl: List<Steps> = emptyList(), val decoy: Decoy? = null,
        val bad: String? = null, val part: String = ""
    )

    private val ATOI = Regex("^[+-]?[0-9]+$")
    private val OPTION_HEAD = Regex("(oob|ttl)([46]?)")
    private val DROP_TTL = Regex("^[1-9][0-9]{0,2}$")
    private val HEX = Regex("^([0-9A-Fa-f]{2})+$")
    private val IPV4_PART = Regex("^(0|[1-9][0-9]{0,2})$")
    private val NAME_CHARS = Regex("^[A-Za-z0-9.-]+$")

    /** strings.Cut(s, "."): what is before the first dot and after it ("" when there is none). */
    private fun cut(s: String): Pair<String, String> {
        val i = s.indexOf('.')
        return if (i == -1) Pair(s, "") else Pair(s.substring(0, i), s.substring(i + 1))
    }

    /** strconv.Atoi: an optional sign and ASCII digits; null for anything else (or past an Int). */
    private fun atoi(s: String): Int? = if (ATOI.matches(s)) s.toIntOrNull() else null

    /** Go's net.ParseIP on a dotted quad: four fields 0–255, no leading zero. */
    private fun isIPv4(s: String): Boolean {
        val p = s.split(".")
        return p.size == 4 && p.all { x: String -> IPV4_PART.matches(x) && x.toInt() <= 255 }
    }

    /** decoy.ValidName: what crypto/tls sends as an SNI — no IP, no trailing dot, no empty label. */
    fun validName(name: String): Boolean {
        if (name.isEmpty() || name.length > 253 || isIPv4(name)) return false
        if (name.split(".").any { l: String -> l.isEmpty() || l.length > 63 }) return false
        return NAME_CHARS.matches(name)
    }

    /** A `<v>[,<v>…]` list: a value [min]–255 or `_` per write; null when the core would refuse it. */
    private fun parseList(list: String, min: Int): List<Int?>? {
        if (list.isEmpty()) return null
        val steps = ArrayList<Int?>()
        for (part in list.split(",")) {
            if (part == "_") { steps.add(null); continue }
            val n = atoi(part) ?: return null
            if (n < min || n > 255) return null
            steps.add(n)
        }
        return steps
    }

    /** What follows `Decoy222.` (decoy.Parse), or null when the core refuses it. */
    fun parseDecoy(spec: String): Decoy? {
        var (word, rest) = cut(spec)
        var strict = false
        var method = METHODS[0]
        if (word == "strict") {
            strict = true
            val c = cut(rest); word = c.first; rest = c.second
        }
        if (word in METHODS) {
            method = word
            val c = cut(rest); word = c.first; rest = c.second
        }
        val drop: String
        var ttl = 0
        if (word in DROPS) {
            drop = word
        } else if (DROP_TTL.matches(word) && word.toInt() <= 255) {
            drop = "ttl"; ttl = word.toInt()
        } else {
            return null
        }
        if (method == "hex") {
            // hex.DecodeString, and more than a TLS record header (5 bytes)
            if (!HEX.matches(rest) || rest.length / 2 <= 5) return null
            return Decoy(strict, method, drop, ttl, hex = rest.lowercase())
        }
        if (!validName(rest)) return null
        return Decoy(strict, method, drop, ttl, name = rest.lowercase())
    }

    /**
     * A dialMode as the core reads it; null for none (empty or blank). The
     * editor trims what it stores; the core does not, so neither does this.
     */
    fun parse(v: String?): Parsed? {
        val s = v ?: ""
        if (s.isBlank()) return null
        val oob = ArrayList<Steps>()
        val ttl = ArrayList<Steps>()
        var decoy: Decoy? = null
        val seen = LinkedHashSet<String>()
        for (entry in s.split(";")) {
            if (entry.startsWith("$DECOY.")) {
                val d = parseDecoy(entry.substring(DECOY.length + 1)) ?: return Parsed(bad = "decoy", part = entry)
                if (DECOY in seen) return Parsed(bad = "twice", part = DECOY)
                decoy = d
                seen.add(DECOY)
                continue
            }
            val (head, list) = cut(entry)
            val m = if (entry.indexOf('.') == -1) null else OPTION_HEAD.matchEntire(head)
            if (m == null) return Parsed(bad = "unknown", part = entry)
            val name = m.groupValues[1]
            val family = m.groupValues[2]
            if ((name + family) in seen) return Parsed(bad = "twice", part = name + family)
            seen.add(name + family)
            val steps = parseList(list, if (name == "ttl") 1 else 0) ?: return Parsed(bad = "list", part = entry)
            if (name == "oob") oob.add(Steps(family, steps)) else ttl.add(Steps(family, steps))
        }
        for (name in listOf("oob", "ttl")) {
            if (name in seen && ("${name}4" in seen || "${name}6" in seen)) return Parsed(bad = "twice", part = name)
        }
        if (decoy != null && seen.size > 1) return Parsed(bad = "alone", part = DECOY)
        return Parsed(oob, ttl, decoy)
    }

    /** The families a parsed dialMode uses, in this order: "oob", "ttl", "decoy". */
    fun families(p: Parsed?): List<String> {
        if (p == null || p.bad != null) return emptyList()
        val out = ArrayList<String>()
        if (p.oob.isNotEmpty()) out.add("oob")
        if (p.ttl.isNotEmpty()) out.add("ttl")
        if (p.decoy != null) out.add("decoy")
        return out
    }

    /**
     * The i18n key the editor says a refusal with: the desktop table's own
     * `edit.err.dialMode` for an option or a value it has not got, this app's
     * dm.err.* for the rest.
     */
    fun reasonKey(bad: String): String = when (bad) {
        "decoy" -> "dm.err.decoy"
        "alone" -> "dm.err.alone"
        "twice" -> "dm.err.twice"
        else -> "edit.err.dialMode"
    }

    /* ------------------------------ Decoy222's needs ------------------------------ */

    /** The transports a Decoy222 hello rides (the core's names and their aliases). */
    private val DECOY_NETWORKS = setOf("tcp", "raw", "ws", "websocket", "grpc", "gun", "httpupgrade", "xhttp", "splithttp")
    /** The editor's names of those (its NETWORKS). */
    private val EDITOR_NETWORKS = setOf("tcp", "ws", "grpc", "httpupgrade", "xhttp")
    /** The outbounds whose own stream carries the TLS hello; a freedom (a JSON config's direct with one) carries the app's. */
    private val PROXY_PROTOCOLS = setOf("vless", "vmess", "trojan", "shadowsocks")
    private val LIST_SEP = Regex("[,\\s]+")

    /** An outbound's dialMode text ("" for none — not text, or blank). */
    fun dialModeOf(o: JSONObject?): String {
        val v = o?.optJSONObject("streamSettings")?.optJSONObject("sockopt")?.opt("dialMode")
        return if (v is String && v.isNotBlank()) v else ""
    }

    /** Every outbound a record dials with: its own, and a JSON server's helpers. */
    private fun outboundsOf(s: ServerConfig): List<JSONObject> = listOf(s.outbound) + s.extraOutbounds

    /** tcpFastOpen as the core reads it: true, or a number above 0, turns it on. */
    private fun tfoOn(v: Any?): Boolean = v == true || (v is Number && v.toDouble() > 0.0)

    /** A finalmask that splits the ClientHello over TCP (a `fragment` TCP mask). */
    private fun cutsHello(fm: JSONObject?): Boolean {
        val tcp = fm?.optJSONArray("tcp") ?: return false
        return (0 until tcp.length()).any { i: Int -> tcp.optJSONObject(i)?.optString("type")?.lowercase() == "fragment" }
    }

    /** Does this outbound send a TLS ClientHello over TCP on its own socket? */
    private fun tlsOverTcp(o: JSONObject): Boolean {
        val ss = o.optJSONObject("streamSettings") ?: JSONObject()
        val sec = ss.optString("security", "none").ifEmpty { "none" }.lowercase()
        if (sec != "tls" && sec != "reality") return false
        val net = ss.optString("network", "tcp").ifEmpty { "tcp" }.lowercase()
        if (net !in DECOY_NETWORKS) return false
        val alpn = alpnOf(ss.optJSONObject("tlsSettings")?.opt("alpn"))
        return !((net == "xhttp" || net == "splithttp") && alpn.isNotEmpty() && alpn.all { a: String -> a == "h3" })
    }

    /** A tlsSettings.alpn as names, lower-cased: a list, or one text. */
    private fun alpnOf(v: Any?): List<String> = when (v) {
        is JSONArray -> (0 until v.length()).map { i: Int -> v.optString(i).lowercase() }
        is String -> if (v.isEmpty()) emptyList() else listOf(v.lowercase())
        else -> emptyList()
    }

    /** What is wrong with one outbound's dialMode: why (and the detail it names), or null. */
    data class Problem(val why: String, val detail: String = "", val bad: String = "")

    /**
     * What is wrong with one outbound's dialMode, or null: why one of "syntax"
     * (detail: the value; bad: [Parsed.bad]), "tfo", "fragment", "noise",
     * "tls", "dialer" (detail: the outbound it dials through). [structural]:
     * the built config's own outbound, so a dialerProxy counts (a record has
     * none of its own but a JSON server's).
     */
    fun outboundProblem(o: JSONObject, structural: Boolean): Problem? {
        val dm = dialModeOf(o)
        if (dm.isEmpty()) return null
        val p = parse(dm) ?: return null
        val bad = p.bad
        if (bad != null) return Problem("syntax", dm.trim(), bad)
        if (p.decoy == null) return null
        val ss = o.optJSONObject("streamSettings") ?: JSONObject()
        val so = ss.optJSONObject("sockopt") ?: JSONObject()
        if (tfoOn(so.opt("tcpFastOpen")) || so.opt("tcpMptcp") == true) return Problem("tfo")
        if (o.optString("_fragment").isNotEmpty() || cutsHello(ss.optJSONObject("finalmask")) || cutsHello(ss.optJSONObject("finalMask"))) return Problem("fragment")
        if (o.optString("_noise").isNotEmpty()) return Problem("noise")
        if (o.optString("protocol") in PROXY_PROTOCOLS && !tlsOverTcp(o)) return Problem("tls")
        val via = so.opt("dialerProxy")
        if (structural && via is String && via.isNotEmpty()) return Problem("dialer", via)
        return null
    }

    /**
     * Why [plan] cannot run its dialModes, as the English its screen finds
     * (PlanWords), or null — every record it dials (a group's members, a chain's
     * hops, the pool's and the rules' targets), before a core is chosen: a
     * value the core would refuse, or a Decoy222 beside what it cannot work
     * with. Where it sits in the config — a dialerProxy — is [configRefusal]'s.
     */
    fun planRefusal(plan: ConnectionPlan?, words: Words = Words.EN): String? {
        for (s in EngineChoice.planServers(plan)) {
            val outs = outboundsOf(s)
            // a value the core refuses first, whichever outbound of the record carries it
            for (o in outs) {
                val pr = outboundProblem(o, false)
                if (pr != null && pr.why == "syntax") return error(s.name, pr, words)
            }
            for (o in outs) {
                val pr = outboundProblem(o, false) ?: continue
                return error(s.name, pr, words)
            }
        }
        return null
    }

    /**
     * The config that will run, read for what [planRefusal] cannot see: a
     * Decoy222 on an outbound that dials through another (a chain's later hop,
     * a target riding a base, a dialer), where the core ignores it — and a JSON
     * server's own outbounds, whatever they carry. Names the record ([servers]:
     * the plan's, matched by their dialMode and address) or the outbound's tag.
     */
    fun configRefusal(config: JSONObject, servers: List<ServerConfig>, words: Words = Words.EN): String? {
        val outs = config.optJSONArray("outbounds") ?: return null
        for (i in 0 until outs.length()) {
            val o = outs.optJSONObject(i) ?: continue
            if (dialModeOf(o).isEmpty()) continue
            val pr = outboundProblem(o, true) ?: continue
            return error(nameOf(o, servers), pr, words)
        }
        return null
    }

    /** The address an outbound dials (vnext / servers / a flat settings), lower-cased; "" for none. */
    private fun addressOf(o: JSONObject): String {
        val st = o.optJSONObject("settings") ?: return ""
        val first = st.optJSONArray("vnext")?.optJSONObject(0) ?: st.optJSONArray("servers")?.optJSONObject(0) ?: st
        return first.optString("address").lowercase()
    }

    /** The record a config outbound came from — the same dialMode, at the same address where one is known — or its tag. */
    private fun nameOf(o: JSONObject, servers: List<ServerConfig>): String {
        val dm = dialModeOf(o).trim()
        val same = servers.filter { s: ServerConfig -> outboundsOf(s).any { x: JSONObject -> dialModeOf(x).trim() == dm } }
        val at = addressOf(o)
        val hit = same.firstOrNull { s: ServerConfig -> outboundsOf(s).any { x: JSONObject -> addressOf(x).isNotEmpty() && addressOf(x) == at } } ?: same.firstOrNull()
        return hit?.name?.takeIf { n: String -> n.isNotEmpty() } ?: o.optString("tag").ifEmpty { "config" }
    }

    /** One problem in [words] (English: the text thrown, PlanWords' key). */
    fun error(name: String, pr: Problem, words: Words = Words.EN): String {
        val n = name.ifEmpty { "config" }
        return when (pr.why) {
            "syntax" -> words.of(when (pr.bad) {
                "decoy" -> "plan.dmDecoy"
                "alone" -> "plan.dmAlone"
                "twice" -> "plan.dmTwice"
                "list" -> "plan.dmList"
                else -> "plan.dmUnknown"
            }, "name" to n, "value" to pr.detail)
            "tfo" -> words.of("plan.dmTfo", "name" to n)
            "fragment" -> words.of("plan.dmFragment", "name" to n)
            "noise" -> words.of("plan.dmNoise", "name" to n)
            "tls" -> words.of("plan.dmTls", "name" to n)
            else -> words.of("plan.dmDialer", "name" to n, "via" to pr.detail.ifEmpty { "a dialer" })
        }
    }

    /**
     * Why a draft with a Decoy222 dialMode cannot be saved as it is (an i18n
     * key), or null — serverFields.js dialModeRefusal: the decoy replaces a TLS
     * ClientHello sent over TCP (TLS or REALITY; not mKCP, not XHTTP over
     * HTTP/3); not with TCP Fast Open or Multipath TCP; not with a fragment that
     * cuts the hello (the Fragment field, a finalmask fragment) or the Noise
     * field. [d]: the form's values (ServerEditor.toDraft).
     */
    fun draftRefusal(protocol: String, d: Map<String, String>): String? {
        val r = parse((d["dialMode"] ?: "").trim()) ?: return null
        if (r.bad != null || r.decoy == null) return null
        val sec = (d["security"] ?: "none").ifEmpty { "none" }
        val net = (d["network"] ?: "tcp").ifEmpty { "tcp" }
        val alpn = (d["alpn"] ?: "").split(LIST_SEP).filter { a: String -> a.isNotEmpty() }
        val quic = net == "xhttp" && alpn.isNotEmpty() && alpn.all { a: String -> a == "h3" }
        if (!ServerFields.hasTransport(protocol) || (sec != "tls" && sec != "reality") || net !in EDITOR_NETWORKS || quic) return "dm.err.tls"
        if (d["tcpFastOpen"] == "true" || d["tcpMptcp"] == "true") return "dm.err.tfo"
        val fmText = (d["finalMask"] ?: "").trim()
        val cuts = fmText.isNotEmpty() && cutsHello(LinkParser.parseFinalMask(fmText))
        if ((d["fragment"] ?: "").isNotBlank() || (d["noise"] ?: "").isNotBlank() || cuts) return "dm.err.fragment"
        return null
    }
}
