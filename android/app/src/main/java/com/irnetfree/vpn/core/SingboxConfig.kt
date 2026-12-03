package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * Android counterpart of the desktop `singboxBuilder.js`: translate one server
 * (our Xray-shaped model) into a sing-box config, used only for configs whose
 * per-config engine is 'sing-box'.
 *
 * sing-box runs as a subprocess with the SAME local socks/http inbounds on the
 * SAME ports the Xray core would use, so the VpnService TUN + hev tun2socks +
 * traffic stats keep working unchanged (only the core process differs). uTLS is
 * the realistic ("fake") ClientHello — sing-box's anti-DPI edge.
 *
 * Supports vless/vmess/trojan/shadowsocks/socks/http and hysteria2 over
 * tcp/ws/grpc/http/httpupgrade with tls/reality (and ECH). WireGuard, kcp and
 * xhttp throw so the caller falls back to Xray. TUIC and AnyTLS are sing-box's
 * alone (EngineChoice.isSingboxOnly): what throws for one of them has no core
 * to fall back to, and the caller says so instead.
 */
object SingboxConfig {

    class Unsupported(msg: String) : Exception(msg)

    /**
     * [auth]: the session's credentials for both inbounds (LocalAuth.kt), as ConfigBuilder puts them on Xray's.
     * [lan]: LAN sharing (LanShare) — two more inbounds on every interface. Nothing
     * here routes by inbound, so they take the tunnel's route as they are; the
     * only rules of their own keep them off loopback, as on Xray.
     */
    fun build(server: ServerConfig, s: AppSettings, auth: LocalAuth? = null, lan: LanShare? = null): JSONObject {
        val listen = "127.0.0.1"
        val socks = JSONObject().put("type", "socks").put("tag", "socks-in").put("listen", listen).put("listen_port", s.socksPort)
        val http = JSONObject().put("type", "http").put("tag", "http-in").put("listen", listen).put("listen_port", s.httpPort)
        if (auth != null) {
            socks.put("users", JSONArray().put(JSONObject().put("username", auth.user).put("password", auth.pass)))
            http.put("users", JSONArray().put(JSONObject().put("username", auth.user).put("password", auth.pass)))
        }
        // a latency test asks for SOCKS alone (httpPort 0): the HTTP port is the live connection's
        val inbounds = JSONArray().put(socks)
        if (s.httpPort > 0) inbounds.put(http)
        val lanTags = ArrayList<String>()
        if (lan != null && lan.enabled) {
            val taken = setOf(s.socksPort, s.httpPort)
            fun users(): JSONArray = JSONArray().put(JSONObject().put("username", lan.user).put("password", lan.pass))
            if (lan.socksPort !in taken) {
                val o = JSONObject().put("type", "socks").put("tag", LanShare.SOCKS_TAG).put("listen", LanShare.LISTEN).put("listen_port", lan.socksPort)
                if (lan.auth) o.put("users", users())
                inbounds.put(o); lanTags.add(LanShare.SOCKS_TAG)
            }
            if (lan.httpPort !in taken && lan.httpPort != lan.socksPort) {
                val o = JSONObject().put("type", "http").put("tag", LanShare.HTTP_TAG).put("listen", LanShare.LISTEN).put("listen_port", lan.httpPort)
                if (lan.auth) o.put("users", users())
                inbounds.put(o); lanTags.add(LanShare.HTTP_TAG)
            }
        }

        val outbounds = JSONArray()
            .put(translateOutbound(server))
            .put(JSONObject().put("type", "direct").put("tag", "direct"))

        // Explicit DNS via `direct`. sing-box is a Go binary and on Android can't
        // read the system resolver, so without this the server domain never
        // resolves and nothing connects. (This is the usual "works on Xray, not on
        // sing-box" cause.) Resolving via `direct` also keeps it off the tunnel.
        // The first remote resolver, in sing-box's own shape (singboxBuilder.js
        // buildSingboxConfig): a DoH URL is an `https` server, anything else a
        // `udp` one; no resolver at all is 1.1.1.1. This used to take the first
        // literal address and ask it over plain UDP — with the default list,
        // every sing-box server's name and its ECH lookup in cleartext off the
        // tunnel, and nothing at all on a network that poisons port 53 (KI-068).
        val first = s.dnsRemote.firstOrNull { e: String -> e.isNotBlank() }?.trim() ?: "1.1.1.1"
        val dns = JSONObject()
            .put("servers", JSONArray().put(dnsServer(first)))
            .put("final", "dns-direct")

        // resolve outbound server domains via dns-direct (no resolve→proxy loop)
        val route = JSONObject().put("final", "proxy").put("default_domain_resolver", "dns-direct")
        if (lanTags.isNotEmpty()) route.put("rules", JSONArray()
            .put(JSONObject().put("inbound", JSONArray(lanTags)).put("ip_cidr", JSONArray(ConfigBuilder.LOOPBACK)).put("action", "reject"))
            .put(JSONObject().put("inbound", JSONArray(lanTags)).put("domain_suffix", JSONArray().put("localhost")).put("action", "reject")))
        return JSONObject()
            .put("log", JSONObject().put("level", logLevel(s.logLevel)).put("timestamp", false))
            .put("dns", dns)
            .put("inbounds", inbounds)
            .put("outbounds", outbounds)
            .put("route", route)
    }

    /**
     * A DoH entry as the desktop reads it (singboxBuilder.js singboxDnsServer):
     * `https://` or `https+local://`, any case, then the host, an optional
     * port and an optional path. Read exactly as there, so one remote list
     * gives one DNS server on both.
     */
    private val DOH = Regex("^https(?:\\+local)?://([^/:?#]+)(?::(\\d+))?(/[^?#]*)?", RegexOption.IGNORE_CASE)

    /**
     * One resolver entry → a sing-box 1.12+ DNS server object, tagged
     * `dns-direct` (singboxBuilder.js singboxDnsServer): a DoH URL is an
     * `https` server — its host, its port when it names one, its path — and
     * anything else is handed over as it is, as a plain `udp` server.
     */
    fun dnsServer(entry: String): JSONObject {
        val m = DOH.find(entry)
        if (m != null) {
            val srv = JSONObject().put("type", "https").put("tag", "dns-direct").put("server", m.groupValues[1])
            val port = m.groupValues[2].toIntOrNull()
            if (port != null) srv.put("server_port", port)
            if (m.groupValues[3].isNotEmpty()) srv.put("path", m.groupValues[3])
            return srv
        }
        return JSONObject().put("type", "udp").put("tag", "dns-direct").put("server", entry)
    }

    private fun logLevel(x: String): String {
        val v = x.lowercase()
        if (v == "warning") return "warn"
        return if (v in listOf("trace", "debug", "info", "warn", "error", "fatal", "panic")) v else "warn"
    }

    private fun translateOutbound(server: ServerConfig): JSONObject {
        val ob = server.outbound
        val proto = server.protocol
        val ss = ob.optJSONObject("streamSettings") ?: JSONObject()
        val out = JSONObject().put("tag", "proxy").put("server", server.address).put("server_port", server.port)

        when (proto) {
            "vless" -> {
                val u = vnextUser(ob)
                // Xray's VLESS Encryption: sing-box has none — dialled without it the server never answers
                val enc = u.optString("encryption").trim()
                if (enc.isNotEmpty() && enc != "none") throw Unsupported("sing-box: VLESS Encryption is not supported (use Xray)")
                out.put("type", "vless").put("uuid", u.optString("id"))
                val flow = u.optString("flow"); if (flow.isNotBlank()) out.put("flow", flow)
                out.put("packet_encoding", "xudp")
            }
            "vmess" -> {
                val u = vnextUser(ob)
                // an empty security is a missing one, as the desktop's `u.security || 'auto'` reads it
                out.put("type", "vmess").put("uuid", u.optString("id"))
                    .put("security", u.optString("security").ifEmpty { "auto" }).put("alter_id", u.optInt("alterId", 0))
            }
            "trojan" -> out.put("type", "trojan").put("password", serverObj(ob).optString("password"))
            "shadowsocks" -> {
                val srv = serverObj(ob)
                out.put("type", "shadowsocks").put("method", srv.optString("method")).put("password", srv.optString("password"))
                // A plugin's transport (LinkParser.ssStream) goes back to being the
                // plugin: sing-box runs obfs-local and v2ray-plugin itself, and its
                // Shadowsocks takes no transport or TLS of its own.
                val plugin = LinkParser.ssPluginOf(ss)
                if (plugin.isNotEmpty()) {
                    val i = plugin.indexOf(';')
                    out.put("plugin", if (i == -1) plugin else plugin.substring(0, i))
                    if (i != -1) out.put("plugin_opts", plugin.substring(i + 1))
                } else {
                    val n = ss.optString("network", "tcp").lowercase(); val sec = ss.optString("security", "none")
                    if ((n.isNotEmpty() && n != "tcp" && n != "raw") || (sec.isNotEmpty() && sec != "none"))
                        throw Unsupported("sing-box: Shadowsocks over '$n'/$sec is not supported (use Xray)")
                }
                return out
            }
            "hysteria2" -> return translateHysteria2(server)
            "tuic" -> return translateTuic(server)
            "anytls" -> return translateAnytls(server)
            "socks" -> {
                out.put("type", "socks").put("version", "5")
                serverObj(ob).optJSONArray("users")?.optJSONObject(0)?.let {
                    if (it.optString("user").isNotBlank()) out.put("username", it.optString("user")).put("password", it.optString("pass"))
                }
            }
            "http" -> {
                out.put("type", "http")
                serverObj(ob).optJSONArray("users")?.optJSONObject(0)?.let {
                    if (it.optString("user").isNotBlank()) out.put("username", it.optString("user")).put("password", it.optString("pass"))
                }
            }
            else -> throw Unsupported("sing-box: protocol '$proto' not supported (use Xray)")
        }

        translateTls(ss, server.address, server.certPin)?.let {
            // sing-box (1.12+) splits the ClientHello itself: the link's fragment
            // setting asks for exactly that (its sizes and delays are Xray's knobs).
            if (ob.optString("_fragment").isNotBlank()) it.put("fragment", true)
            out.put("tls", it)
        }
        // Reject transports sing-box can't express so the caller falls back to Xray
        // instead of silently dialing plain TCP (which would just fail to connect).
        // An empty network is TCP, as the desktop's `ss.network || 'tcp'` reads it.
        val net = ss.optString("network").ifEmpty { "tcp" }.lowercase()
        if (net !in listOf("tcp", "raw", "ws", "grpc", "http", "h2", "httpupgrade")) {
            throw Unsupported("sing-box: '$net' transport not supported (use Xray)")
        }
        // RAW's HTTP header obfuscation has no sing-box counterpart
        if ((net == "tcp" || net == "raw") && ss.optJSONObject("tcpSettings")?.optJSONObject("header")?.optString("type") == "http") {
            throw Unsupported("sing-box: the TCP HTTP header is not supported (use Xray)")
        }
        translateTransport(ss)?.let { out.put("transport", it) }
        return out
    }

    /**
     * Hysteria2 (singboxBuilder.js translateHysteria2) — the record keeps it in
     * the Xray core's shape (LinkParser); this is sing-box's: the password, the
     * salamander obfuscation, port hopping as `from:to` ranges, Mbps.
     */
    private fun translateHysteria2(server: ServerConfig): JSONObject {
        val ss = server.outbound.optJSONObject("streamSettings") ?: JSONObject()
        val h = LinkParser.hy2Values(server.outbound)
        val out = JSONObject().put("type", "hysteria2").put("tag", "proxy").put("server", server.address)
            .put("server_port", server.port).put("password", h["auth"] ?: "")
        val ports = (h["mport"] ?: "").split(",").map { it.trim() }.filter { it.isNotEmpty() }
        if (ports.isNotEmpty()) {
            out.remove("server_port")
            out.put("server_ports", JSONArray(ports.map { if (it.contains('-')) it.replace('-', ':') else "$it:$it" }))
            // "10-20" (the core's range): its first number, as the desktop's parseInt reads it
            Regex("^\\d+").find(h["hopInterval"] ?: "")?.value?.toIntOrNull()?.takeIf { it > 0 }?.let { out.put("hop_interval", "${it}s") }
        }
        (h["obfs-password"] ?: "").takeIf { it.isNotEmpty() }?.let { out.put("obfs", JSONObject().put("type", "salamander").put("password", it)) }
        fun mbps(v: String?): Int = Regex("^(\\d+(?:\\.\\d+)?)\\s*m", RegexOption.IGNORE_CASE).find(v ?: "")?.groupValues?.get(1)?.toDouble()?.let { Math.round(it).toInt() } ?: 0
        mbps(h["up"]).takeIf { it > 0 }?.let { out.put("up_mbps", it) }
        mbps(h["down"]).takeIf { it > 0 }?.let { out.put("down_mbps", it) }
        val tls = translateTls(ss, server.address, server.certPin) ?: JSONObject().put("enabled", true).put("server_name", server.address)
        tls.remove("utls")   // QUIC: no uTLS fingerprint
        out.put("tls", tls)
        return out
    }

    /** [ss] as a TLS stream, whatever it says: TUIC and AnyTLS speak nothing else (a copy; the record is untouched). */
    private fun asTls(ss: JSONObject): JSONObject = JSONObject(ss.toString()).put("security", "tls")

    /**
     * TUIC v5 (singboxBuilder.js translateTuic) — sing-box's alone
     * (EngineChoice.isSingboxOnly). The record keeps Xray's shape
     * (LinkParser.buildTuicOutbound): `settings.servers[0]` carries the uuid,
     * the password and TUIC's own knobs, "" / false where sing-box's default
     * applies (cubic, native, no 0-RTT, its 10 s heartbeat) — so only what is
     * set is written. QUIC: no uTLS, and the ALPN is h3 unless the link named
     * one — what a TUIC server expects. A pinned certificate throws, as
     * everywhere here (translateTls), and there is no Xray to run it on
     * instead: TunnelSetup refuses the connect, naming why.
     */
    private fun translateTuic(server: ServerConfig): JSONObject {
        val ss = server.outbound.optJSONObject("streamSettings") ?: JSONObject()
        val srv = serverObj(server.outbound)
        val out = JSONObject().put("type", "tuic").put("tag", "proxy").put("server", server.address).put("server_port", server.port)
            .put("uuid", srv.optString("uuid")).put("password", srv.optString("password"))
        val cc = srv.optString("congestionControl")
        if (cc == "bbr" || cc == "cubic" || cc == "new_reno") out.put("congestion_control", cc)
        val relay = srv.optString("udpRelayMode")
        if (relay == "native" || relay == "quic") out.put("udp_relay_mode", relay)
        if (srv.optBoolean("zeroRtt")) out.put("zero_rtt_handshake", true)
        val hb = srv.optString("heartbeat")
        if (Regex("^\\d+(\\.\\d+)?(ms|s|m|h)$").matches(hb)) out.put("heartbeat", hb)
        val tls = translateTls(asTls(ss), server.address, server.certPin) ?: JSONObject().put("enabled", true).put("server_name", server.address)
        tls.remove("utls")   // QUIC: no uTLS fingerprint
        if (!tls.has("alpn")) tls.put("alpn", JSONArray().put("h3"))
        if (ss.optJSONObject("tlsSettings")?.optBoolean("disableSni") == true) tls.put("disable_sni", true)
        out.put("tls", tls)
        return out
    }

    /**
     * AnyTLS (sing-box 1.12+; singboxBuilder.js translateAnytls) — TLS over
     * TCP, so uTLS as for any TLS outbound here (the record's fingerprint,
     * chrome by default), and the record's fragment as sing-box's own
     * ClientHello split. Its idle-session knobs stay sing-box's defaults. A
     * pinned certificate throws, as for TUIC.
     */
    private fun translateAnytls(server: ServerConfig): JSONObject {
        val ob = server.outbound
        val ss = ob.optJSONObject("streamSettings") ?: JSONObject()
        val out = JSONObject().put("type", "anytls").put("tag", "proxy").put("server", server.address).put("server_port", server.port)
            .put("password", serverObj(ob).optString("password"))
        val tls = translateTls(asTls(ss), server.address, server.certPin) ?: JSONObject().put("enabled", true).put("server_name", server.address)
        if (ob.optString("_fragment").isNotBlank()) tls.put("fragment", true)
        out.put("tls", tls)
        return out
    }

    /**
     * Does [server] carry a certificate pin sing-box cannot keep — the link's
     * `pcs` or `vcn`, or the one learnt on first use ([pinnedTls])? What a
     * TUIC / AnyTLS connect is refused for, by name (TunnelSetup).
     */
    fun isPinned(server: ServerConfig): Boolean {
        val t = server.outbound.optJSONObject("streamSettings")?.optJSONObject("tlsSettings") ?: JSONObject()
        return pinnedTls(t, server.certPin)
    }

    /**
     * A certificate pin — the link's `pcs` or `vcn`, or the one learnt on first
     * use (ServerConfig.certPin) — is a promise that no other certificate is
     * taken, and sing-box can keep none of them: it pins a public key, not a
     * certificate, and has nothing like `vcn`. Skipping its check instead (as
     * this did until v1.35.1) accepted ANY certificate on a pinned server. So
     * such a server throws here and TunnelSetup runs it on the in-process Xray
     * core, which keeps all three, saying why (singboxBuilder.js pinnedTls).
     * `allowInsecure` alone is not a pin.
     */
    private fun pinnedTls(t: JSONObject, certPin: String): Boolean =
        t.optString("pinnedPeerCertSha256").isNotBlank() || t.optString("verifyPeerCertByName").isNotBlank() || certPin.isNotBlank()

    private fun translateTls(ss: JSONObject, addr: String, certPin: String = ""): JSONObject? {
        val security = ss.optString("security", "none").lowercase()
        if (security != "tls" && security != "reality") return null
        val t = ss.optJSONObject("tlsSettings") ?: ss.optJSONObject("realitySettings") ?: JSONObject()
        if (security == "tls" && pinnedTls(t, certPin)) {
            throw Unsupported("this server's certificate is pinned (pcs, vcn or pinned on first use), and sing-box could only check it by accepting any certificate")
        }
        val tls = JSONObject().put("enabled", true)
        tls.put("server_name", t.optString("serverName").ifBlank { addr })
        if (t.optBoolean("allowInsecure")) tls.put("insecure", true)
        val alpn = normalizeAlpn(t.opt("alpn"))
        if (alpn.length() > 0) tls.put("alpn", alpn)
        // an empty fingerprint is chrome, as a missing one is (the desktop's `t.fingerprint || 'chrome'`)
        tls.put("utls", JSONObject().put("enabled", true).put("fingerprint", t.optString("fingerprint").ifEmpty { "chrome" }))
        if (security == "reality") {
            val r = ss.optJSONObject("realitySettings") ?: JSONObject()
            tls.put("reality", JSONObject().put("enabled", true).put("public_key", r.optString("publicKey")).put("short_id", r.optString("shortId")))
        }
        // PattN's ECH outbound (tlsSettings.echOutbound) has no sing-box counterpart:
        // nothing here copies a key it does not name, so it never reaches this config
        if (security == "tls") ech(t.optString("echConfigList"))?.let { tls.put("ech", it) }
        return tls
    }

    /**
     * Encrypted Client Hello in sing-box's terms (singboxBuilder.js singboxEch):
     * a base64 ECHConfigList as the PEM block sing-box reads; the DNS form
     * (`name+udp://1.1.1.1`) has sing-box look the record up itself — of `name`,
     * through this config's own resolver (it cannot name one per outbound).
     */
    private fun ech(list: String?): JSONObject? {
        val s = (list ?: "").trim()
        if (s.isEmpty()) return null
        val sep = s.indexOf("://")
        if (sep == -1) return JSONObject().put("enabled", true).put("config", JSONArray().put("-----BEGIN ECH CONFIGS-----").put(s).put("-----END ECH CONFIGS-----"))
        val plus = s.indexOf('+')
        val o = JSONObject().put("enabled", true)
        if (plus in 1 until sep) o.put("query_server_name", s.substring(0, plus))
        return o
    }

    private fun translateTransport(ss: JSONObject): JSONObject? {
        return when (ss.optString("network").ifEmpty { "tcp" }.lowercase()) {
            "ws" -> {
                val w = ss.optJSONObject("wsSettings") ?: JSONObject()
                val tr = JSONObject().put("type", "ws")
                // `/path?ed=2048` is Xray's early data: sing-box wants it spelt out
                var p = w.optString("path")
                Regex("[?&]ed=(\\d+)").find(p)?.let { m ->
                    p = p.replace(Regex("([?&])ed=\\d+&?"), "$1").replace(Regex("[?&]$"), "")
                    tr.put("max_early_data", m.groupValues[1].toInt()).put("early_data_header_name", "Sec-WebSocket-Protocol")
                }
                if (p.isNotBlank()) tr.put("path", p)
                // the Host a CDN routes by: `host`, else the headers' `Host` — or `host`,
                // as a hand-written JSON config spells it (singboxBuilder.js)
                val hdr = w.optJSONObject("headers")
                val host = w.optString("host").ifBlank { hdr?.optString("Host").orEmpty().ifBlank { hdr?.optString("host").orEmpty() } }
                if (host.isNotBlank()) tr.put("headers", JSONObject().put("Host", host))
                tr
            }
            "httpupgrade" -> {
                val h = ss.optJSONObject("httpupgradeSettings") ?: JSONObject()
                val tr = JSONObject().put("type", "httpupgrade")
                if (h.optString("host").isNotBlank()) tr.put("host", h.optString("host"))
                if (h.optString("path").isNotBlank()) tr.put("path", h.optString("path"))
                tr
            }
            "grpc" -> JSONObject().put("type", "grpc").put("service_name", (ss.optJSONObject("grpcSettings") ?: JSONObject()).optString("serviceName"))
            "http", "h2" -> {
                val h = ss.optJSONObject("httpSettings") ?: JSONObject()
                val tr = JSONObject().put("type", "http")
                if (h.optString("path").isNotBlank()) tr.put("path", h.optString("path"))
                // The Host list (singboxBuilder.js translateTransport): without it an h2
                // server behind a CDN is asked for the wrong name and never answers. The
                // record keeps a list (a link without a host keeps an empty one, written
                // as the desktop writes it); a lone name is a list of one.
                val host = h.opt("host")
                if (host is JSONArray) tr.put("host", JSONArray(host.toString()))
                else if (host is String && host.isNotEmpty()) tr.put("host", JSONArray().put(host))
                tr
            }
            else -> null
        }
    }

    private fun vnextUser(ob: JSONObject): JSONObject =
        ob.optJSONObject("settings")?.optJSONArray("vnext")?.optJSONObject(0)?.optJSONArray("users")?.optJSONObject(0) ?: JSONObject()
    private fun serverObj(ob: JSONObject): JSONObject =
        ob.optJSONObject("settings")?.optJSONArray("servers")?.optJSONObject(0) ?: JSONObject()
    private fun normalizeAlpn(v: Any?): JSONArray {
        val out = JSONArray()
        when (v) {
            is JSONArray -> for (i in 0 until v.length()) v.optString(i).trim().takeIf { it.isNotEmpty() }?.let { out.put(it) }
            is String -> v.split(",").map { it.trim() }.filter { it.isNotEmpty() }.forEach { out.put(it) }
        }
        return out
    }
}
