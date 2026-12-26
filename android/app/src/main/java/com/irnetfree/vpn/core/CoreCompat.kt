package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * Port of src/main/coreCompat.js — one config, written for the core that runs it.
 *
 * The 2026 cores moved two transports' settings around, release by release:
 *  - mKCP: up to 26.1.23 `kcpSettings.header` / `.seed`; from 26.1.31 those keys
 *    are REFUSED and taken as finalmask udp masks `header-<type>` plus
 *    `mkcp-original` / `mkcp-aes128gcm`; from 26.6.1 one type, `mkcp-legacy`.
 *  - Hysteria's port hopping: `hysteriaSettings.udphop` up to 26.3.x,
 *    `finalmask.quicParams.udpHop` from 26.3.23, a `udphop` udp mask from 26.9.9.
 *  - XDNS (an `xdns` udp mask): up to 26.10.3 a domain is `{ name }` and a resolver
 *    `{ type, settings: { addr } }`; from 26.10.5 (XTLS/Xray-core#7090) `{ names }`
 *    and `{ addrs: ["1.1.1.1", "tcp://8.8.8.8:53"] }` — each core ignores the
 *    other's keys, and every dial fails "empty domains".
 *
 *
 * And at the end of 2026 the outbounds themselves (v1.48.1, the desktop's twin):
 *  - Where a proxy outbound keeps its server. The nested form — `settings.vnext[0]`
 *    + `users[0]` (vless, vmess), `settings.servers[0]` (trojan, shadowsocks,
 *    socks, http) — is a load error from Xray-PattN 26.11.30 and in the official
 *    core after 26.11.9: only the flat form is read, `settings: { address, port,
 *    id, … }`. Every core reads the flat form since 25.10.15 (VLESS since 25.9.10),
 *    so that is what one from 25.10.15 on gets, and an older one the nested form.
 *  - Mux. The outbound's own `mux` is IGNORED from 26.11.24 (a warning, Mux off):
 *    it is `settings.multiplex` there, of VLESS and VMess only (Trojan and
 *    Shadowsocks have none any more), and its fields were renamed once more in
 *    Xray-PattN 26.12.14 (`concurrency` / `xudpConcurrency` → `maxInnerConns` /
 *    `xudpMaxInnerConns`). The core ignores a field it does not know, so both
 *    names are written. [compatNotes] says what Mux a Trojan / Shadowsocks loses.
 * The app's records stay nested, with an outbound `mux` ([nestOutbound] puts one
 * that arrives flat back so); only the finished config is reshaped, here.
 *
 * And Xray-PattN's Decoy222 (`sockopt.dialMode`), whose grammar changed in
 * 26.12.20 (DialMode.kt): a value written for the other grammar is written in
 * this core's ([DialMode.forVersion]) — hellostart / hostname / auto-ipopt are
 * refused from 26.12.20, hello / swap / a left-out drop are not read before it,
 * and cut3 / cut4 are left out before 26.12.25, which reads the word as a name.
 * The record keeps what the user wrote.
 *
 * The record keeps a link's own terms (kcp) or the newest core's form (hysteria);
 * this writes the form of the core about to run — the in-process libv2ray
 * (Libv2ray.checkVersionX: "Lib v…, Xray-core v26.7.11") or the bundled
 * Xray-PattN binary, whose numbers follow upstream's. Pure: the input is never
 * changed. An unknown version ("") is taken as the newest.
 */
object CoreCompat {
    const val KCP_MASKS_SINCE = "26.1.31"
    const val KCP_LEGACY_MASK_SINCE = "26.6.1"
    const val QUIC_PARAMS_SINCE = "26.3.23"
    const val UDPHOP_MASK_SINCE = "26.9.9"
    const val XDNS_NAMES_SINCE = "26.10.5"
    const val FLAT_OUTBOUND_SINCE = "25.10.15"
    const val MULTIPLEX_SINCE = "26.11.24"

    private fun parse(v: String?): List<Int>? =
        Regex("(\\d+)\\.(\\d+)\\.(\\d+)").find(v ?: "")?.groupValues?.drop(1)?.map { it.toInt() }

    /** "26.3.27" below "26.6.1", as numbers. No x.y.z in it (unknown) is never below anything. */
    fun below(v: String?, min: String): Boolean {
        val a = parse(v) ?: return false
        val b = parse(min) ?: return false
        for (i in 0 until 3) if (a[i] != b[i]) return a[i] < b[i]
        return false
    }

    private val KCP_HEADERS = mapOf("srtp" to "srtp", "utp" to "utp", "wechat-video" to "wechat", "wechat" to "wechat",
        "dtls" to "dtls", "wireguard" to "wireguard", "dns" to "dns")
    fun kcpHeaderName(t: String?): String = KCP_HEADERS[(t ?: "").trim().lowercase()] ?: ""

    /** An mKCP mask in neutral terms; null for any other mask. */
    private class KcpMask(val crypto: String? = null, val password: String = "", val header: String? = null, val value: String = "")

    private fun readKcpMask(m: JSONObject?): KcpMask? {
        if (m == null) return null
        val s = m.optJSONObject("settings") ?: JSONObject()
        when (m.optString("type")) {
            "mkcp-original" -> return KcpMask(crypto = "original")
            "mkcp-aes128gcm" -> return KcpMask(crypto = "aes", password = s.optString("password"))
            "mkcp-legacy" -> {
                val h = s.optString("header")
                if (h.isNotEmpty()) return KcpMask(header = kcpHeaderName(h).ifEmpty { h.lowercase() }, value = s.optString("value"))
                val v = s.optString("value")
                return if (v.isNotEmpty()) KcpMask(crypto = "aes", password = v) else KcpMask(crypto = "original")
            }
        }
        val h = Regex("^header-(dns|dtls|srtp|utp|wechat|wireguard)$").find(m.optString("type"))?.groupValues?.get(1) ?: return null
        return KcpMask(header = h, value = if (h == "dns") s.optString("domain") else "")
    }

    private fun writeKcpMask(k: KcpMask, version: String?): JSONObject {
        if (!below(version, KCP_LEGACY_MASK_SINCE)) {
            return when (k.crypto) {
                "original" -> JSONObject().put("type", "mkcp-legacy")
                "aes" -> JSONObject().put("type", "mkcp-legacy").put("settings", JSONObject().put("value", k.password))
                else -> JSONObject().put("type", "mkcp-legacy").put("settings", JSONObject().put("header", k.header)
                    .apply { if (k.header == "dns" && k.value.isNotEmpty()) put("value", k.value) })
            }
        }
        return when (k.crypto) {
            "original" -> JSONObject().put("type", "mkcp-original")
            "aes" -> JSONObject().put("type", "mkcp-aes128gcm").put("settings", JSONObject().put("password", k.password))
            else -> if (k.header == "dns" && k.value.isNotEmpty()) JSONObject().put("type", "header-dns").put("settings", JSONObject().put("domain", k.value))
                    else JSONObject().put("type", "header-" + k.header)
        }
    }

    private fun objects(a: JSONArray?): List<JSONObject?> = if (a == null) emptyList() else (0 until a.length()).map { a.optJSONObject(it) }

    /** mKCP in the form this core takes. Mutates [ss]; true when it changed. */
    private fun adaptKcp(ss: JSONObject, version: String?): Boolean {
        val ks = ss.optJSONObject("kcpSettings")
        val fm = ss.optJSONObject("finalmask")
        val udpRaw = fm?.optJSONArray("udp")
        val udp = objects(udpRaw)
        val hasLegacyKeys = ks != null && (ks.has("header") || ks.has("seed"))
        val masks = udp.map { readKcpMask(it) }
        if (!hasLegacyKeys && masks.all { it == null }) return false

        if (below(version, KCP_MASKS_SINCE)) {
            if (masks.all { it == null }) return false
            val k = ks ?: JSONObject().also { ss.put("kcpSettings", it) }
            for (m in masks) {
                if (m == null) continue
                if (m.crypto == "aes") k.put("seed", m.password)
                else if (m.header != null) k.put("header", if (m.header == "dns" && m.value.isNotEmpty()) JSONObject().put("type", "dns").put("domain", m.value)
                    else JSONObject().put("type", if (m.header == "wechat") "wechat-video" else m.header))
            }
            val rest = JSONArray(); udp.forEachIndexed { i, o -> if (masks[i] == null && o != null) rest.put(o) }
            if (rest.length() > 0) fm!!.put("udp", rest)
            else if (fm != null) { fm.remove("udp"); if (fm.length() == 0) ss.remove("finalmask") }
            return true
        }

        var list: List<JSONObject> = udp.filterNotNull()
        if (hasLegacyKeys) {
            val hdr = ks!!.opt("header")
            val header = kcpHeaderName(if (hdr is JSONObject) hdr.optString("type") else hdr?.toString())
            val domain = (hdr as? JSONObject)?.optString("domain") ?: ""
            val seed = if (ks.isNull("seed")) "" else ks.optString("seed")
            ks.remove("header"); ks.remove("seed")
            if (masks.all { it == null }) {
                // applied first to what is sent: the encryption, then the header
                val synth = ArrayList<JSONObject>()
                synth.add(if (seed.isNotEmpty()) JSONObject().put("type", "mkcp-aes128gcm").put("settings", JSONObject().put("password", seed)) else JSONObject().put("type", "mkcp-original"))
                if (header.isNotEmpty()) synth.add(if (header == "dns" && domain.isNotEmpty()) JSONObject().put("type", "header-dns").put("settings", JSONObject().put("domain", domain)) else JSONObject().put("type", "header-$header"))
                list = synth + list
            }
        }
        val out = JSONArray()
        for (m in list) { val k = readKcpMask(m); out.put(if (k != null) writeKcpMask(k, version) else m) }
        (fm ?: JSONObject().also { ss.put("finalmask", it) }).put("udp", out)
        return true
    }

    /** Hysteria's port hopping (and bandwidth) where this core reads them. Mutates [ss]; true when it changed. */
    private fun adaptHysteria(ss: JSONObject, version: String?): Boolean {
        val fm = ss.optJSONObject("finalmask") ?: return false
        val udp = objects(fm.optJSONArray("udp"))
        val qp = fm.optJSONObject("quicParams")
        val hopIdx = udp.indexOfFirst { it?.optString("type") == "udphop" }
        val hopMask = if (hopIdx == -1) null else udp[hopIdx]
        val oldHop = qp?.optJSONObject("udpHop")
        var ports: Any? = null; var interval: Any? = null
        if (hopMask != null) { val s = hopMask.optJSONObject("settings") ?: JSONObject(); ports = s.opt("remotePorts"); interval = s.opt("interval") }
        else if (oldHop != null) { ports = oldHop.opt("ports"); interval = oldHop.opt("interval") }

        if (!below(version, UDPHOP_MASK_SINCE)) {
            if (oldHop == null) return false
            qp.remove("udpHop"); if (qp.length() == 0) fm.remove("quicParams")
            if (hopMask == null && ports != null && ports.toString().isNotEmpty()) {
                val a = fm.optJSONArray("udp") ?: JSONArray().also { fm.put("udp", it) }
                a.put(JSONObject().put("type", "udphop").put("settings", JSONObject()
                    .put("mode", "intervalLocal,intervalRemote").put("interval", interval?.toString() ?: "30").put("remotePorts", ports)))
            }
            return true
        }

        if (hopMask == null) return false
        val rest = JSONArray(); udp.forEachIndexed { i, o -> if (i != hopIdx && o != null) rest.put(o) }
        if (rest.length() > 0) fm.put("udp", rest) else fm.remove("udp")
        val legacy = JSONObject().put("ports", ports)
        if (interval != null && interval.toString().isNotEmpty()) legacy.put("interval", interval)
        if (!below(version, QUIC_PARAMS_SINCE)) {
            (qp ?: JSONObject().also { fm.put("quicParams", it) }).put("udpHop", legacy)
        } else {
            val hs = ss.optJSONObject("hysteriaSettings") ?: JSONObject().also { ss.put("hysteriaSettings", it) }
            hs.put("udphop", legacy)
            if (qp != null) {
                qp.optString("brutalUp").takeIf { it.isNotEmpty() }?.let { hs.put("up", it) }
                qp.optString("brutalDown").takeIf { it.isNotEmpty() }?.let { hs.put("down", it) }
                qp.optString("congestion").takeIf { it.isNotEmpty() }?.let { hs.put("congestion", it) }
                fm.remove("quicParams")
            }
        }
        if (fm.length() == 0) ss.remove("finalmask")
        return true
    }

    /** Does this stream carry an XDNS mask? */
    private fun hasXdns(ss: JSONObject): Boolean =
        objects(ss.optJSONObject("finalmask")?.optJSONArray("udp")).any { it?.optString("type") == "xdns" }

    /** A resolver of the newer form ("1.1.1.1", "tcp://8.8.8.8", "[2606:4700::1111]:53") → the older type and host:port. */
    private fun olderResolver(a: String): Pair<String, String> {
        val text = a.trim()
        val m = Regex("""^([a-zA-Z]+)://(.*)$""").find(text)
        val type = m?.groupValues?.get(1)?.lowercase() ?: "udp"
        val hp = (m?.groupValues?.get(2) ?: text).replace(Regex("/.*$"), "")
        if (Regex("""^\[[^\]]*\]:\d+$""").matches(hp) || Regex("""^[^:]+:\d+$""").matches(hp)) return Pair(type, hp)
        if (Regex("""^\[[^\]]*\]$""").matches(hp)) return Pair(type, "$hp:53")
        return Pair(type, if (hp.contains(':')) "[$hp]:53" else "$hp:53")
    }

    /** XDNS: its domains and resolvers in the form this core reads. Mutates [ss]; true when it changed. */
    private fun adaptXdns(ss: JSONObject, version: String?): Boolean {
        val udp = ss.optJSONObject("finalmask")?.optJSONArray("udp") ?: return false
        val plural = !below(version, XDNS_NAMES_SINCE)
        var changed = false
        for (i in 0 until udp.length()) {
            val m = udp.optJSONObject(i) ?: continue
            if (m.optString("type") != "xdns") continue
            val st = m.optJSONObject("settings") ?: continue
            val domains = objects(st.optJSONArray("domains"))
            val resolvers = objects(st.optJSONArray("resolvers"))
            if (plural) {
                val oldDomain = { d: JSONObject? -> d != null && d.has("name") && !d.has("names") }
                val oldResolver = { r: JSONObject? -> r != null && !r.has("addrs") && (r.has("type") || r.optJSONObject("settings") != null) }
                if (domains.none(oldDomain) && resolvers.none(oldResolver)) continue
                val nd = JSONArray()
                for (d in domains) {
                    if (d == null || !oldDomain(d)) { nd.put(d ?: JSONObject.NULL); continue }
                    val o = JSONObject(d.toString())
                    o.put("names", JSONArray().put(d.optString("name"))); o.remove("name")
                    nd.put(o)
                }
                val nr = JSONArray()
                for (r in resolvers) {
                    if (r == null || !oldResolver(r)) { nr.put(r ?: JSONObject.NULL); continue }
                    val addr = r.optJSONObject("settings")?.optString("addr").orEmpty()
                    val list = JSONArray()
                    if (addr.isNotEmpty()) list.put(r.optString("type", "udp").ifEmpty { "udp" }.lowercase() + "://" + addr)
                    nr.put(JSONObject().put("addrs", list))
                }
                if (st.has("domains")) st.put("domains", nd)
                if (st.has("resolvers")) st.put("resolvers", nr)
            } else {
                val newDomain = { d: JSONObject? -> d != null && d.optJSONArray("names") != null }
                val newResolver = { r: JSONObject? -> r != null && r.optJSONArray("addrs") != null }
                if (domains.none(newDomain) && resolvers.none(newResolver)) continue
                val nd = JSONArray()
                for (d in domains) {
                    if (d == null || !newDomain(d)) { nd.put(d ?: JSONObject.NULL); continue }
                    val names = d.getJSONArray("names")
                    for (j in 0 until names.length()) {
                        val o = JSONObject(d.toString())
                        o.remove("names"); o.put("name", names.optString(j))
                        nd.put(o)
                    }
                }
                val nr = JSONArray()
                for (r in resolvers) {
                    if (r == null || !newResolver(r)) { nr.put(r ?: JSONObject.NULL); continue }
                    val addrs = r.getJSONArray("addrs")
                    for (j in 0 until addrs.length()) {
                        val (type, addr) = olderResolver(addrs.optString(j))
                        nr.put(JSONObject().put("type", type).put("settings", JSONObject().put("addr", addr)))
                    }
                }
                if (st.has("domains")) st.put("domains", nd)
                if (st.has("resolvers")) st.put("resolvers", nr)
            }
            changed = true
        }
        return changed
    }

    /* ------------------------- the outbound's own shape ------------------------- */

    /** The protocols whose server sits in `vnext` (with a user), and those whose server sits in `servers`. */
    private val VNEXT = setOf("vless", "vmess")
    private val SERVERS = setOf("trojan", "shadowsocks", "socks", "http")
    /** socks and http keep the account in `servers[0].users[0]`; trojan and shadowsocks in the server itself. */
    private val SERVER_USERS = setOf("socks", "http")
    /** The only outbounds with Mux from [MULTIPLEX_SINCE] on. */
    private val MULTIPLEX = VNEXT
    /** What the core takes for an enabled mux that names no concurrency (its own default). */
    private const val MUX_DEFAULT = 8

    /** The reuse limits of the newest multiplex (26.12.14): carried both ways, so a round trip through `mux` keeps them. */
    private val REUSE = listOf("maxReuseTimes", "xudpMaxReuseTimes")
    /** A flat SOCKS / HTTP server's account. */
    private val ACCOUNT = arrayOf("user", "pass", "level", "email")

    private fun protocolOf(o: JSONObject): String = o.optString("protocol").trim().lowercase()

    /** The one object of a list of exactly one object; null otherwise. */
    private fun only(l: Any?): JSONObject? = if (l is JSONArray && l.length() == 1) l.optJSONObject(0) else null

    /** A shallow copy of [o] without [keys] (the values are shared). */
    private fun without(o: JSONObject, vararg keys: String): JSONObject {
        val c = JSONObject()
        for (k in o.keys().asSequence().toList()) if (k !in keys) c.put(k, o.opt(k))
        return c
    }

    /** [into], with every key of [from] put over it. */
    private fun assign(into: JSONObject, from: JSONObject): JSONObject {
        for (k in from.keys().asSequence().toList()) into.put(k, from.opt(k))
        return into
    }

    /** A value as JavaScript reads it in an `if`: absent, null, false, 0 and "" are false. */
    private fun truthy(v: Any?): Boolean = when {
        v == null || v == JSONObject.NULL -> false
        v is Boolean -> v
        v is String -> v.isNotEmpty()
        v is Number -> v.toDouble() != 0.0
        else -> true
    }

    /** A number, or one written as text; null for none (absent, null, "", not a finite number). */
    private fun num(v: Any?): Int? = when {
        v == null || v == JSONObject.NULL -> null
        v is Number -> if (v.toDouble().isFinite()) v.toInt() else null
        v is String -> v.trim().takeIf { t: String -> t.isNotEmpty() }?.toDoubleOrNull()?.takeIf { d: Double -> d.isFinite() }?.toInt()
        else -> null
    }

    /** `users` absent, null, or a list of at most one: a shape with a flat form. */
    private fun usersOk(peer: JSONObject): Boolean {
        if (peer.isNull("users")) return true
        val u = peer.opt("users")
        return u is JSONArray && u.length() <= 1
    }

    private fun userOf(peer: JSONObject): JSONObject = (peer.opt("users") as? JSONArray)?.optJSONObject(0) ?: JSONObject()

    /**
     * The flat settings of a nested outbound; null when it is not nested, or not
     * in the one shape that has a flat form: exactly one server, at most one user
     * (the app never writes more — a config that does is left for the core to
     * speak about). Shares values with [o].
     */
    private fun flatSettings(o: JSONObject): JSONObject? {
        val st = o.optJSONObject("settings") ?: return null
        val p = protocolOf(o)
        if (p in VNEXT) {
            if (!st.has("vnext")) return null
            val peer = only(st.opt("vnext")) ?: return null
            if (!usersOk(peer)) return null
            return assign(assign(without(st, "vnext"), without(peer, "users")), userOf(peer))
        }
        if (p in SERVERS) {
            if (!st.has("servers")) return null
            val peer = only(st.opt("servers")) ?: return null
            if (p !in SERVER_USERS) return assign(without(st, "servers"), peer)
            if (!usersOk(peer)) return null
            return assign(assign(without(st, "servers"), without(peer, "users")), userOf(peer))
        }
        return null
    }

    /** The nested settings of a flat outbound; null when it is not flat (or not one of the six protocols). Shares values with [o]. */
    private fun nestedSettings(o: JSONObject): JSONObject? {
        val st = o.optJSONObject("settings") ?: return null
        if (st.isNull("address") || st.has("vnext") || st.has("servers")) return null
        val p = protocolOf(o)
        val peer = JSONObject().put("address", st.opt("address")).put("port", st.opt("port"))
        if (p in VNEXT) {
            // everything else is the user's (id, flow, encryption, security, level, email, …) — but the Mux, which stays the outbound's
            val user = without(st, "address", "port", "multiplex")
            val out = JSONObject().put("vnext", JSONArray().put(peer.put("users", JSONArray().put(user))))
            if (st.has("multiplex")) out.put("multiplex", st.opt("multiplex"))
            return out
        }
        if (p !in SERVERS) return null
        if (p !in SERVER_USERS) return JSONObject().put("servers", JSONArray().put(without(st)))
        // socks, http: the account is user / pass (+ level, email); what else the settings hold (http's headers) stays theirs
        val rest = without(st, "address", "port", *ACCOUNT)
        val u = st.opt("user")
        if (u != null && u != JSONObject.NULL && u.toString() != "") {
            val user = JSONObject()
            for (k in ACCOUNT) if (st.has(k)) user.put(k, st.opt(k))
            peer.put("users", JSONArray().put(user))
        }
        return rest.put("servers", JSONArray().put(peer))
    }

    /**
     * An outbound in the NESTED form — `vnext` / `servers` — whatever form it came
     * in: the form every stored record has and every reader of one expects (the
     * editor's paths, the share links, the sing-box builder, a refresh). A flat
     * `settings.multiplex` comes back as the outbound's `mux`. The same object
     * when there is nothing to do; never changes its input, never throws.
     */
    fun nestOutbound(o: JSONObject): JSONObject {
        return try {
            val st = nestedSettings(o)
            val s0 = o.optJSONObject("settings")
            val mp = if (protocolOf(o) in MULTIPLEX) s0?.optJSONObject("multiplex") else null
            if (st == null && mp == null) return o
            val out = without(o)
            out.put("settings", without(st ?: s0 ?: JSONObject(), "multiplex"))
            val mux = if (mp != null && !o.has("mux")) muxOf(mp) else null
            if (mux != null) out.put("mux", mux)
            JSONObject(out.toString())
        } catch (e: Exception) {
            o
        }
    }

    /** `settings.multiplex` (either generation of names) → the outbound `mux` of the cores before it; null when it muxes nothing. */
    internal fun muxOf(mp: JSONObject): JSONObject? {
        val c = num(if (!mp.isNull("maxInnerConns")) mp.opt("maxInnerConns") else mp.opt("concurrency"))
        val x = num(if (!mp.isNull("xudpMaxInnerConns")) mp.opt("xudpMaxInnerConns") else mp.opt("xudpConcurrency"))
        val tcpOn = c != null && c > 0
        if (!tcpOn && !(x != null && x > 0)) return null
        // the old `mux`: a negative concurrency keeps TCP out of the mux (and a negative xudpConcurrency, UDP)
        val mux = JSONObject().put("enabled", true).put("concurrency", if (c != null && c > 0) c else -1)
        if (x != null) mux.put("xudpConcurrency", if (x > 0) x else -1)
        val udp443 = mp.optString("xudpProxyUDP443", "")
        if (udp443.isNotEmpty()) mux.put("xudpProxyUDP443", udp443)
        for (k in REUSE) { val r = num(mp.opt(k)); if (r != null) mux.put(k, r) }
        return mux
    }

    /**
     * An outbound `mux` → `settings.multiplex` under both generations of names;
     * null for one that is off. The new core takes 0 for "this kind of traffic
     * outside the mux" and REFUSES a negative, which the old `mux` used for the
     * same: a negative becomes 0, and an enabled mux with no concurrency is the
     * old core's default, 8. A mux with only UDP in it stays one.
     */
    internal fun multiplexOf(mux: JSONObject?): JSONObject? {
        if (mux == null || !truthy(mux.opt("enabled"))) return null
        val c = num(mux.opt("concurrency"))
        val conns = when {
            c == null || c == 0 -> MUX_DEFAULT
            c < 0 -> 0
            else -> c
        }
        val x = num(mux.opt("xudpConcurrency"))
        val xudp: Int? = if (x == null) null else if (x < 0) 0 else x
        if (conns <= 0 && !(xudp != null && xudp > 0)) return null
        val mp = JSONObject().put("concurrency", conns).put("maxInnerConns", conns)
        if (xudp != null) mp.put("xudpConcurrency", xudp).put("xudpMaxInnerConns", xudp)
        val udp443 = mux.optString("xudpProxyUDP443", "")
        if (udp443.isNotEmpty()) mp.put("xudpProxyUDP443", udp443)
        for (k in REUSE) { val r = num(mux.opt(k)); if (r != null && r >= 0) mp.put(k, r) }
        return mp
    }

    /** A `settings.multiplex` someone else wrote, under both generations of names. The same object when it has both. */
    private fun bothNames(mp: JSONObject): JSONObject {
        val out = without(mp)
        for ((a, b) in listOf("concurrency" to "maxInnerConns", "xudpConcurrency" to "xudpMaxInnerConns")) {
            if (!out.isNull(a) && out.isNull(b)) out.put(b, out.opt(a))
            else if (!out.isNull(b) && out.isNull(a)) out.put(a, out.opt(b))
        }
        return if (out.length() == mp.length()) mp else out
    }

    /** An outbound whose mux is on (enabled, TCP not turned off). */
    /** A mux that puts something through it: TCP (concurrency not negative) or UDP (a positive xudpConcurrency). */
    private fun muxOn(o: JSONObject): Boolean {
        val m = o.optJSONObject("mux") ?: return false
        val c = num(m.opt("concurrency"))
        val x = num(m.opt("xudpConcurrency"))
        return truthy(m.opt("enabled")) && (!(c != null && c < 0) || (x != null && x > 0))
    }

    /** Where the server sits, and where the Mux is said, for this core. Mutates [o]; true when it changed. */
    private fun adaptShape(o: JSONObject, version: String?): Boolean {
        var changed = false
        val p = protocolOf(o)
        val st = if (!below(version, FLAT_OUTBOUND_SINCE)) flatSettings(o) else nestedSettings(o)
        if (st != null) { o.put("settings", st); changed = true }

        if (!below(version, MULTIPLEX_SINCE)) {
            if (o.has("mux")) {
                val mp = if (p in MULTIPLEX) multiplexOf(o.optJSONObject("mux")) else null
                o.remove("mux")
                // a multiplex the config itself says wins over the mux beside it
                if (mp != null && o.optJSONObject("settings")?.optJSONObject("multiplex") == null) {
                    val into = o.optJSONObject("settings") ?: JSONObject().also { n: JSONObject -> o.put("settings", n) }
                    into.put("multiplex", mp)
                }
                changed = true
            }
            val s = o.optJSONObject("settings")
            val m = s?.optJSONObject("multiplex")
            if (p in MULTIPLEX && s != null && m != null) {
                val both = bothNames(m)
                if (both !== m) { s.put("multiplex", both); changed = true }
            }
        } else {
            val s = o.optJSONObject("settings")
            val m = s?.optJSONObject("multiplex")
            if (p in MULTIPLEX && s != null && m != null) {
                val mux = if (o.has("mux")) null else muxOf(m)
                o.put("settings", without(s, "multiplex"))
                if (mux != null) o.put("mux", mux)
                changed = true
            }
        }
        return changed
    }

    /** Does this outbound's shape depend on the core? One of the six protocols naming a server (or a multiplex), or anything carrying a `mux`. */
    private fun shaped(o: JSONObject?): Boolean {
        if (o == null) return false
        if (o.has("mux")) return true
        val st = o.optJSONObject("settings") ?: return false
        val p = protocolOf(o)
        if (p !in VNEXT && p !in SERVERS) return false
        return st.has("vnext") || st.has("servers") || !st.isNull("address") || st.has("multiplex")
    }

    /** Does this outbound's stream hold anything [adaptForCore] may rewrite (mKCP, Hysteria, XDNS)? */
    private fun touches(o: JSONObject?): Boolean {
        val ss = o?.optJSONObject("streamSettings") ?: return false
        val net = ss.optString("network").lowercase()
        return net == "kcp" || net == "mkcp" || net == "hysteria" || hasXdns(ss)
    }

    /* ------------------------- Xray-PattN's Decoy222 ------------------------- */

    /** Does this outbound's dialMode name Decoy222 (whose grammar depends on the core)? */
    private fun decoyDial(o: JSONObject?): Boolean = DialMode.namesDecoy(DialMode.dialModeOf(o))

    /**
     * The version [DialMode.forVersion] is given: the core's, or — unknown —
     * the newest grammar's first core, as everything else here takes an
     * unknown version for the newest (the APK bundles that core).
     */
    private fun decoyVersion(version: String?): String = if (parse(version) != null) version ?: "" else DialMode.SINCE_CUT

    /** Decoy222 in this core's grammar. Mutates [o]; true when it changed. */
    private fun adaptDialMode(o: JSONObject, version: String?): Boolean {
        val so = o.optJSONObject("streamSettings")?.optJSONObject("sockopt") ?: return false
        val v = so.opt("dialMode") as? String ?: return false
        val w = DialMode.forVersion(v, decoyVersion(version))
        if (w == v) return false
        so.put("dialMode", w)
        return true
    }

    /** Does this config hold anything [adaptForCore] may rewrite? (The core's version is asked only then.) */
    fun needsCoreVersion(config: JSONObject): Boolean =
        objects(config.optJSONArray("outbounds")).any { o: JSONObject? -> shaped(o) || touches(o) || decoyDial(o) }

    /** The config in the form the core of [version] takes; the same object when there is nothing to do. */
    fun adaptForCore(config: JSONObject, version: String?): JSONObject {
        if (!needsCoreVersion(config)) return config
        val out = JSONObject(config.toString())
        var changed = false
        val obs = out.optJSONArray("outbounds") ?: return config
        for (i in 0 until obs.length()) {
            val o = obs.optJSONObject(i) ?: continue
            if (shaped(o)) changed = adaptShape(o, version) || changed
            if (decoyDial(o)) changed = adaptDialMode(o, version) || changed
            if (!touches(o)) continue
            val ss = o.getJSONObject("streamSettings")
            val net = ss.optString("network").lowercase()
            if (net == "hysteria") changed = adaptHysteria(ss, version) || changed
            else if (net == "kcp" || net == "mkcp") changed = adaptKcp(ss, version) || changed
            if (hasXdns(ss)) changed = adaptXdns(ss, version) || changed
        }
        return if (changed) out else config
    }

    /**
     * What [adaptForCore] takes away or rewords that the user would otherwise
     * miss, as lines for the log: a Mux on an outbound the core of [version] has
     * none for (Trojan, Shadowsocks — from [MULTIPLEX_SINCE] on); a Decoy222
     * written in this core's grammar instead of the one it was saved in. Empty
     * when there is nothing.
     */
    fun compatNotes(config: JSONObject, version: String?): List<String> {
        val out = ArrayList<String>()
        val v = if (parse(version) != null) " $version" else ""
        val obs = objects(config.optJSONArray("outbounds")).filterNotNull()
        if (!below(version, MULTIPLEX_SINCE)) {
            val lost = obs.filter { o: JSONObject -> muxOn(o) && protocolOf(o) !in MULTIPLEX }
            if (lost.isNotEmpty()) {
                val names = lost.map { o: JSONObject -> "${o.optString("tag").ifEmpty { "?" }} (${o.optString("protocol")})" }.distinct()
                out.add("Mux is left off for ${names.joinToString(", ")}: this core$v has Mux for VLESS and VMess only (Xray $MULTIPLEX_SINCE and later)")
            }
        }
        for (o in obs) {
            if (!decoyDial(o)) continue
            val dm = DialMode.dialModeOf(o)
            val w = DialMode.forVersion(dm, decoyVersion(version))
            if (w == dm) continue
            val cut: String = DialMode.parse(dm)?.decoy?.cut ?: ""
            val why: String = if (cut.isNotEmpty() && !below(decoyVersion(version), DialMode.SINCE_DECOY2)) "$cut is Xray-PattN ${DialMode.SINCE_CUT}'s and newer"
                else "Xray-PattN ${DialMode.SINCE_DECOY2} changed Decoy222's words, and this core$v reads these"
            out.add("dialMode of ${o.optString("tag").ifEmpty { "?" }} is sent as \"$w\" (saved as \"$dm\"): $why")
        }
        return out
    }

    /** The same for a config as text (TunnelSetup / XrayTester hand the cores strings). */
    fun adaptForCore(config: String, version: String?): String {
        val o = try { JSONObject(config) } catch (e: Exception) { return config }
        if (!needsCoreVersion(o)) return config
        val a = adaptForCore(o, version)
        return if (a === o) config else a.toString()
    }
}
