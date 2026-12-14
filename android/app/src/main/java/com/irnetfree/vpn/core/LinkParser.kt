package com.irnetfree.vpn.core

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/**
 * Share-link parser: converts vless:// vmess:// trojan:// ss:// socks:// links
 * into Xray outbound JSON (+ a normalized ServerConfig). Ported from the desktop
 * parser.js so both clients produce identical outbounds. tuic:// and anytls://
 * become Xray-shaped records too, though only sing-box runs them.
 */
object LinkParser {
    // Compiled once, not per call (plan 04 C3).
    private val RX_LINE_BREAK = Regex("\\r?\\n")
    private val RX_PLUGIN_SEP = Regex("(?<!\\\\);")
    private val RX_PLUGIN_UNESC = Regex("\\\\([;=,\\\\])")
    private val RX_PLUGIN_EQ = Regex("(?<!\\\\)=")
    private val RX_PLUGIN_ESC = Regex("[\\\\;=,]")
    private val RX_SPACES = Regex("\\s+")
    private val RX_PORT_LIST = Regex("^\\d+(-\\d+)?(,\\d+(-\\d+)?)*$")
    private val RX_BANDWIDTH = Regex("^(\\d+(?:\\.\\d+)?)\\s*(|b|bps|k|kb|kbps|m|mb|mbps|g|gb|gbps|t|tb|tbps)$")
    private val RX_RANGE = Regex("^\\d+(-\\d+)?$")
    private val RX_DIGITS = Regex("^\\d+$")
    private val RX_DURATION = Regex("^\\d+(\\.\\d+)?(ms|s|m|h)$")
    private val RX_UUID_OR_HEX = Regex("^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$", RegexOption.IGNORE_CASE)
    private val RX_COMMA_OR_SPACE = Regex("[,\\s]+")
    private val RX_LEADING_INT = Regex("^\\s*([+-]?\\d+)")
    private val RX_URL_SAFE = Regex("^[A-Za-z0-9_-]+$")
    private val RX_PIN_SEPARATORS = Regex("[\\s:]")
    private val RX_PIN_HEX = Regex("^[0-9a-f]{64}$")
    private val RX_TRAILING_COMMA = Regex(",(\\s*[}\\]])")
    private val RX_V6_HOST_PORT = Regex("^\\[([^\\]]+)\\](?::\\d{1,5})?$")
    private val RX_V4_HOST_PORT = Regex("^([^:/]+):\\d{1,5}$")
    private val RX_LEADING_DIGITS = Regex("^\\s*(\\d+)")
    private val RX_MBPS_SUFFIX = Regex("\\s*mbps$", RegexOption.IGNORE_CASE)


    /** A URI scheme at the start of a line; at the start of ANY line; the ones this app imports (parser.js). */
    private val SCHEME = Regex("^([a-z][a-z0-9+.-]*)://", RegexOption.IGNORE_CASE)
    private val SCHEME_LINE = Regex("^[a-z][a-z0-9+.-]*://", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))
    private val SUPPORTED = Regex("^(vless|vmess|trojan|ss|socks|socks5|wireguard|wg|hysteria2|hy2|tuic|anytls)://", RegexOption.IGNORE_CASE)

    /**
     * v2rayN shares an HTTP proxy exactly like a SOCKS one —
     * `http://[b64(user:pass)@]host:port#name` — which is also the shape of a plain
     * subscription URL's origin. A proxy link therefore has NO path and NO query.
     * The userinfo is either a standard-alphabet base64 blob (which may contain '/')
     * or a plain `user:pass`; the host never contains a '/', so a subscription URL
     * with an '@' in its path still fails to match.
     * (Kept byte-identical to HTTP_PROXY_LINK in src/main/parser.js.)
     */
    private val HTTP_PROXY_LINK = Regex(
        "^http://(?:(?:[A-Za-z0-9+/=]+|[^/?#\\s@]+)@)?[^/?#\\s@]+:\\d{1,5}(?:#\\S*)?\$",
        RegexOption.IGNORE_CASE)

    fun isHttpProxyLink(s: String?): Boolean = HTTP_PROXY_LINK.matches((s ?: "").trim())

    /**
     * A line smart import fetches as a subscription: an http(s) URL that is not
     * an HTTP proxy link (renderer/app.js isSubUrl). `http://user@host:port#name`
     * is a proxy to import, not a panel to download.
     */
    fun isSubUrl(s: String): Boolean {
        val t = s.trim()
        return (t.startsWith("http://", true) || t.startsWith("https://", true)) && !isHttpProxyLink(t)
    }

    fun parseMany(text: String): Pair<List<ServerConfig>, List<String>> {
        // A whole JSON config (Xray or sing-box; one, an array, or base64 of
        // either) or a Clash YAML is JsonImport's. Anything else is not JSON at
        // all (null) and is read as links, exactly as before.
        val read = JsonImport.read(text)
        val json = read.result
        if (json != null) return json.servers to json.errors.map { p: JsonImport.Problem -> p.text() }
        val trimmed = text.trim()
        // A pasted .conf is ONE config spanning many lines — read before the
        // per-line loop, which would see [Interface] and skip everything.
        if (isWireguardConf(trimmed)) {
            return try {
                listOf(parseWireguardConf(trimmed)) to emptyList<String>()
            } catch (e: Exception) {
                emptyList<ServerConfig>() to listOf("[Interface]… : " + (e.message ?: "error"))
            }
        }
        // A base64 body JsonImport already decoded (and found no JSON in) is not
        // decoded again (plan 04 C14) — when it decoded this very text: a body
        // behind a byte-order mark is decoded here as before.
        val body = linkText(trimmed) { s: String -> decodedOnce(read.body, s) ?: b64(s) }
        val out = ArrayList<ServerConfig>()
        val errors = ArrayList<String>()
        for (raw in body.split(RX_LINE_BREAK)) {
            val line = raw.trim()
            if (line.isEmpty()) continue
            if (SUPPORTED.containsMatchIn(line) || isHttpProxyLink(line)) {
                try {
                    out.add(parseLink(line))
                } catch (e: Exception) {
                    errors.add(line.take(24) + "… : " + (e.message ?: "error"))
                } catch (e: StackOverflowError) {
                    // one line nested past every depth check: that line fails, not the whole subscription
                    errors.add(line.take(24) + "… : " + JsonImport.TOO_DEEP)
                }
                continue
            }
            // hysteria (v1) / ssh / … are proxy links this app cannot import: said,
            // rather than a subscription that seems to have fewer servers. http(s)
            // lines (a channel or subscription URL) and comments (no scheme) stay skipped.
            val scheme = SCHEME.find(line)?.groupValues?.get(1)?.lowercase() ?: continue
            if (scheme != "http" && scheme != "https") errors.add(line.take(24) + "… : unsupported protocol: " + scheme)
        }
        return out to errors
    }

    /**
     * The text whose lines are read as links: [body] itself when a link starts
     * any of its lines, else what [decode] makes of it when that has one (a base64
     * subscription) — links of any scheme, so a subscription of nothing this app
     * imports is still read far enough to say so. A decoded body may open with
     * a `#profile-title:` line or a blank one: only its FIRST character was
     * looked at, and such a subscription imported nothing (parser.js SCHEME_LINE).
     */
    internal fun linkText(body: String, decode: (String) -> String): String {
        if (SCHEME_LINE.containsMatchIn(body)) return body
        val decoded = decode(body)
        return if (SCHEME_LINE.containsMatchIn(decoded)) decoded else body
    }

    /**
     * What JsonImport decoded of [s], when it decoded exactly [s]: the same bytes
     * [b64] would give. Its decoder refuses any '=' but the padding at the end,
     * so whenever it decoded, cutting at the first '=' (b64Data) changes nothing.
     */
    internal fun decodedOnce(body: JsonImport.Body, s: String): String? =
        if (body.decoded != null && body.from == s) body.decoded else null

    fun parseLink(link: String): ServerConfig {
        val l = link.trim()
        return when {
            l.startsWith("vless://", true) -> parseVless(l)
            l.startsWith("vmess://", true) -> parseVmess(l)
            l.startsWith("trojan://", true) -> parseTrojan(l)
            l.startsWith("ss://", true) -> parseShadowsocks(l)
            l.startsWith("socks://", true) || l.startsWith("socks5://", true) -> parseProxyLink(l, "socks")
            l.startsWith("wireguard://", true) || l.startsWith("wg://", true) -> parseWireguard(l)
            l.startsWith("hysteria2://", true) || l.startsWith("hy2://", true) -> parseHysteria2(l)
            l.startsWith("tuic://", true) -> parseTuic(l)
            l.startsWith("anytls://", true) -> parseAnytls(l)
            // case-insensitive to match HTTP_PROXY_LINK (and parseMany's line filter),
            // so an uppercase scheme imports instead of being reported as an error
            l.startsWith("http://", true) && isHttpProxyLink(l) -> parseProxyLink(l, "http")
            else -> throw IllegalArgumentException("Unsupported link")
        }
    }

    /** Build a SOCKS/HTTP proxy outbound (mirrors parser.js buildProxyOutbound). */
    fun proxyOutbound(proto: String, address: String, port: Int, user: String, pass: String): JSONObject {
        val server = JSONObject().put("address", address).put("port", port)
        if (user.isNotEmpty() || pass.isNotEmpty()) {
            server.put("users", JSONArray().put(JSONObject().put("user", user).put("pass", pass)))
        }
        return JSONObject()
            .put("protocol", if (proto == "http") "http" else "socks")
            .put("settings", JSONObject().put("servers", JSONArray().put(server)))
            .put("streamSettings", JSONObject().put("network", "tcp"))
    }

    fun makeProxyServer(type: String, name: String, address: String, port: Int, user: String, pass: String): ServerConfig {
        val t = if (type == "http") "http" else "socks"
        val ob = proxyOutbound(t, address, port, user, pass)
        return ServerConfig(newId("px"), name.ifBlank { address }, t, address, port, ob)
    }

    /* ------------------------- protocol parsers ------------------------- */

    private fun parseVless(link: String): ServerConfig {
        val body = link.substring("vless://".length)
        val (main, name) = splitHash(body)
        val (beforeQ, q) = splitQuery(main)
        val at = beforeQ.lastIndexOf('@')
        if (at == -1) throw IllegalArgumentException("VLESS: the user id is missing (uuid@host:port)")
        val uuid = beforeQ.substring(0, at)
        val (address, portStr) = splitHostPort(beforeQ.substring(at + 1))
        val port = portOf(portStr, 443)
        val users = JSONObject()
            .put("id", uuid)
            .put("encryption", q.given("encryption") ?: "none")
            .put("flow", q.given("flow") ?: "")
        val ob = JSONObject()
            .put("protocol", "vless")
            .put("settings", JSONObject().put("vnext", JSONArray().put(
                JSONObject().put("address", address).put("port", port)
                    .put("users", JSONArray().put(users)))))
            .put("streamSettings", buildStream(q))
        q.given("fragment")?.let { ob.put("_fragment", it) }   // TLS fragmentation from the link
        q.given("noise")?.let { ob.put("_noise", it) }         // anti-DPI / fake ClientHello injection
        return ServerConfig(newId("s"), name.ifBlank { address }, "vless", address, port, ob, link,
            engine = q["engine"]?.takeIf { it.isNotBlank() && it != "xray" })
    }

    private fun parseVmess(link: String): ServerConfig {
        val text = try { b64(vmessData(link)) } catch (e: Exception) { throw IllegalArgumentException("VMess: invalid base64/JSON") }
        // JsonSafe: nested past MAX_DEPTH (a StackOverflowError in org.json's parser), or a NaN the store could not write
        val v = JsonSafe.objectOf(text) ?: throw IllegalArgumentException("VMess: invalid base64/JSON")
        return vmessFromJson(v, link)
    }

    /**
     * The base64 of a vmess:// link as the desktop's decoder (Node's Buffer)
     * reads it: a `#name` after it is no part of it, and nothing after its
     * padding is read — `vmess://<b64>==#name` imports there and failed here.
     */
    internal fun vmessData(link: String): String = b64Data(link.substring("vmess://".length).substringBefore('#'))

    /**
     * The vmess JSON, already out of its base64, as a server. Every field is read
     * the desktop's way, `v.x || default`: v2rayN writes `"sni": ""` and `"fp": ""`,
     * and an empty value is a missing one — not an empty SNI and no uTLS.
     */
    internal fun vmessFromJson(v: JSONObject, link: String): ServerConfig {
        val address = v.optString("add")
        val port = portOf(v.optString("port"), 443)
        val net = v.optString("net").ifBlank { "tcp" }.lowercase()
        val tls = v.optString("tls").lowercase()
        // VMess JSON puts a transport's second value in `type` and `host`, as
        // v2rayN writes them: the mode of grpc and xhttp, the :authority of
        // grpc; mKCP carries its seed in `path` (parser.js parseVmess).
        val isKcp = net == "kcp" || net == "mkcp"
        val isXhttp = net == "xhttp" || net == "splithttp"
        val type = v.optString("type").trim()
        val q = hashMapOf(
            "type" to net,
            "security" to if (tls == "tls") "tls" else "none",
            "path" to v.optString("path").ifBlank { "/" },
            "host" to v.optString("host"),
            "sni" to v.optString("sni").ifBlank { v.optString("host") },
            "fp" to v.optString("fp").ifBlank { "chrome" },
            "alpn" to v.optString("alpn"),
            "serviceName" to v.optString("path"),
            "headerType" to if (net == "grpc" || isXhttp) "none" else type.ifBlank { "none" },
            "mode" to v.optString("mode").ifBlank { if ((net == "grpc" || isXhttp) && type.isNotEmpty() && type != "none") type else "" },
            "authority" to if (net == "grpc") v.optString("authority").ifBlank { v.optString("host") } else "",
            "seed" to if (isKcp) v.optString("seed").ifBlank { v.optString("path").takeIf { it.isNotBlank() && it != "/" } ?: "" } else "",
            "extra" to if (isXhttp) (v.opt("extra")?.toString() ?: "") else "",
            // `"allowInsecure": false` beside `"insecure": "1"` is insecure, as `||` reads it
            "allowInsecure" to jsOr(v, "allowInsecure", "insecure"),
            "ech" to v.optString("ech"),
            "pcs" to v.optString("pcs"),
            // `pcn`: one panel's name for vcn (parser.js tlsExtras)
            "vcn" to v.optString("vcn").ifBlank { v.optString("pcn") },
            // PattN's ECH outbound: one line of JSON in a string (an object as it is)
            "echOutbound" to jsOr(v, "echOutbound"),
            // `cs` / `fm` are the standard short keys; the long ones are the form we used to emit
            "cipherSuites" to v.optString("cs").ifBlank { v.optString("cipherSuites") },
            "finalMask" to v.optString("fm").ifBlank { v.optString("finalMask").ifBlank { v.optString("finalmask") } },
            // PattNG's (linkSocketKeys), under the same names in the JSON
            "dialMode" to jsOr(v, "dialMode"), "tut" to jsOr(v, "tut"), "cp" to jsOr(v, "cp"), "esr" to jsOr(v, "esr")
        )
        val user = JSONObject()
            .put("id", v.optString("id"))
            .put("alterId", v.optString("aid").toIntOrNull() ?: 0)
            .put("security", v.optString("scy").ifBlank { "auto" })
        val ob = JSONObject()
            .put("protocol", "vmess")
            .put("settings", JSONObject().put("vnext", JSONArray().put(
                JSONObject().put("address", address).put("port", port)
                    .put("users", JSONArray().put(user)))))
            .put("streamSettings", buildStream(q))
        v.optString("fragment").takeIf { it.isNotBlank() }?.let { ob.put("_fragment", it) }
        v.optString("noise").takeIf { it.isNotBlank() }?.let { ob.put("_noise", it) }
        return ServerConfig(newId("s"), v.optString("ps").ifBlank { address }, "vmess", address, port, ob, link,
            engine = v.optString("engine").takeIf { it.isNotBlank() && it != "xray" })
    }

    /**
     * The first of [keys] JavaScript's `||` takes, as text: false, 0, "" and null
     * are no value there, where optString gives "false" and "0".
     */
    private fun jsOr(v: JSONObject, vararg keys: String): String {
        for (k in keys) {
            val x: Any? = v.opt(k)
            val none = x == null || x == JSONObject.NULL || x == false || (x is Number && (x.toDouble() == 0.0 || x.toDouble().isNaN())) || (x is String && x.isEmpty())
            if (!none) return x.toString()
        }
        return ""
    }

    private fun parseTrojan(link: String): ServerConfig {
        val body = link.substring("trojan://".length)
        val (main, name) = splitHash(body)
        val (beforeQ, q0) = splitQuery(main)
        val q = HashMap(q0)
        if (q.given("security") == null) q["security"] = "tls"   // trojan defaults to tls — an empty value too
        val at = beforeQ.lastIndexOf('@')
        if (at == -1) throw IllegalArgumentException("Trojan: the password is missing (password@host:port)")
        val password = dec(beforeQ.substring(0, at))
        val (address, portStr) = splitHostPort(beforeQ.substring(at + 1))
        val port = portOf(portStr, 443)
        val ob = JSONObject()
            .put("protocol", "trojan")
            .put("settings", JSONObject().put("servers", JSONArray().put(
                JSONObject().put("address", address).put("port", port).put("password", password))))
            .put("streamSettings", buildStream(q))
        q.given("fragment")?.let { ob.put("_fragment", it) }
        q.given("noise")?.let { ob.put("_noise", it) }
        return ServerConfig(newId("s"), name.ifBlank { address }, "trojan", address, port, ob, link,
            engine = q["engine"]?.takeIf { it.isNotBlank() && it != "xray" })
    }

    private const val SS_NO_CREDS = "Shadowsocks: cannot read method:password from the link"

    private fun parseShadowsocks(link: String): ServerConfig {
        val body = link.substring("ss://".length)
        val (mainWithHash, name) = splitHash(body)
        var main = mainWithHash
        // SIP002 puts a plugin in the query (`/?plugin=…`)
        val qi = main.indexOf('?')
        val q = if (qi == -1) emptyMap() else parseQuery(main.substring(qi + 1))
        if (qi != -1) main = main.substring(0, qi)
        main = main.trimEnd('/')

        val method: String; val password: String; val address: String; var portStr: String
        if (main.contains("@")) {
            val at = main.lastIndexOf('@')
            val userInfo = main.substring(0, at)
            // Plain `method:password` (percent-encoded; the only form SS-2022 allows)
            // or base64 of it. Plain is recognised first — base64 decoding is lenient
            // enough to turn plain text into a garbage cipher — and base64 is of the
            // percent-DECODED text: a `%3D` padding decoded raw leaves stray bytes.
            val plain = dec(userInfo)
            val decoded = if (plain.contains(':')) plain else b64(plain)
            val ci = decoded.indexOf(':')
            if (ci == -1) throw IllegalArgumentException(SS_NO_CREDS)
            method = decoded.substring(0, ci); password = decoded.substring(ci + 1)
            val hp = splitHostPort(main.substring(at + 1)); address = hp.first; portStr = hp.second
        } else {
            val decoded = b64(main)
            val at = decoded.lastIndexOf('@')
            val userInfo = if (at == -1) "" else decoded.substring(0, at)
            val ci = userInfo.indexOf(':')
            if (at == -1 || ci == -1) throw IllegalArgumentException(SS_NO_CREDS)
            method = userInfo.substring(0, ci); password = userInfo.substring(ci + 1)
            val hp = splitHostPort(decoded.substring(at + 1)); address = hp.first; portStr = hp.second
        }
        val port = portOf(portStr, 443)
        val ob = JSONObject()
            .put("protocol", "shadowsocks")
            .put("settings", JSONObject().put("servers", JSONArray().put(
                JSONObject().put("address", address).put("port", port)
                    .put("method", method).put("password", password).put("uot", true))))
            // PattNG's dialMode / tut (and cp / esr on a TLS stream) beside the plugin (linkSocketKeys)
            .put("streamSettings", linkSocketKeys(ssStream(q, address), q))
        return ServerConfig(newId("s"), name.ifBlank { address }, "shadowsocks", address, port, ob, link)
    }

    /**
     * The transport a Shadowsocks link asks for (parser.js ssStream). A SIP002
     * `plugin` the core can stand in for becomes its transport, as v2rayN does
     * it: obfs-local's `obfs=http` is RAW with an HTTP header, v2ray-plugin's
     * websocket (with or without `tls`) is WebSocket. Any other plugin is refused
     * BY NAME — imported, the server would never connect, the plugin missing.
     * Without a plugin: what an Xray panel's `type`/`security` say, else TCP.
     */
    internal fun ssStream(q: Map<String, String>, address: String): JSONObject {
        val plugin = (q["plugin"] ?: "").trim()
        if (plugin.isNotEmpty()) {
            // `;` separates options; `\;`, `\=`, `\,` and `\\` are escapes inside a value
            val parts = plugin.split(RX_PLUGIN_SEP).map { it.trim() }.filter { it.isNotEmpty() }
            fun unesc(x: String) = x.replace(RX_PLUGIN_UNESC, "$1")
            val opt = HashMap<String, String>(); val flags = HashSet<String>()
            for (p in parts.drop(1)) {
                val eq = RX_PLUGIN_EQ.find(p)?.range?.first ?: -1
                if (eq == -1) flags.add(unesc(p).lowercase()) else opt[unesc(p.substring(0, eq)).lowercase()] = unesc(p.substring(eq + 1))
            }
            // `plugin=;` names nothing: said, not an index out of bounds
            val first = parts.firstOrNull() ?: throw IllegalArgumentException("Shadowsocks: the plugin option names no plugin")
            val name = first.lowercase()
            if (name == "obfs-local" || name == "simple-obfs") {
                val mode = (opt["obfs"] ?: "http").lowercase()
                if (mode != "http") throw IllegalArgumentException("Shadowsocks: the $name plugin with obfs=$mode is not supported (obfs=http is)")
                return buildStream(mapOf("type" to "tcp", "headerType" to "http", "host" to (opt["obfs-host"]?.takeIf { it.isNotBlank() } ?: address), "path" to (opt["obfs-uri"]?.takeIf { it.isNotBlank() } ?: "/")))
            }
            if (name == "v2ray-plugin") {
                val mode = (opt["mode"] ?: "websocket").lowercase()
                if (mode != "websocket") throw IllegalArgumentException("Shadowsocks: v2ray-plugin mode=$mode is not supported (websocket is)")
                if ((opt["mux"]?.toIntOrNull() ?: 0) > 0) throw IllegalArgumentException("Shadowsocks: v2ray-plugin with mux is not supported — ask for a link with mux=0")
                val host = opt["host"] ?: ""
                val tls = "tls" in flags || isTrue(opt["tls"])
                return buildStream(mapOf("type" to "ws", "host" to host, "path" to (opt["path"]?.takeIf { it.isNotBlank() } ?: "/"), "security" to if (tls) "tls" else "none", "sni" to host))
            }
            throw IllegalArgumentException("Shadowsocks: plugin $first is not supported")
        }
        val net = (q.given("type") ?: q["network"] ?: "").lowercase()
        val sec = (q["security"] ?: "").lowercase()
        if ((net.isNotEmpty() && net != "tcp" && net != "raw") || (sec.isNotEmpty() && sec != "none") || q["headerType"] == "http") return buildStream(q)
        return JSONObject().put("network", "tcp")
    }

    /** The SIP002 plugin a Shadowsocks stream stands for (ssStream's inverse); "" for plain TCP. */
    fun ssPluginOf(st: JSONObject?): String {
        if (st == null) return ""
        fun esc(x: String) = x.replace(RX_PLUGIN_ESC) { "\\" + it.value }
        val net = st.optString("network")
        if (net == "ws" && st.has("wsSettings")) {
            val w = st.optJSONObject("wsSettings") ?: JSONObject()
            val host = w.optJSONObject("headers")?.let { it.optString("Host").ifBlank { it.optString("host") } } ?: ""
            val parts = arrayListOf("v2ray-plugin", "mode=websocket")
            if (st.optString("security") == "tls") parts.add("tls")
            if (host.isNotBlank()) parts.add("host=" + esc(host))
            parts.add("path=" + esc(w.optString("path").ifBlank { "/" })); parts.add("mux=0")
            return parts.joinToString(";")
        }
        val h = st.optJSONObject("tcpSettings")?.optJSONObject("header")
        if ((net.isEmpty() || net == "tcp" || net == "raw") && h != null && h.optString("type") == "http") {
            val rq = h.optJSONObject("request")
            val host = rq?.optJSONObject("headers")?.optJSONArray("Host")?.optString(0) ?: ""
            val uri = rq?.optJSONArray("path")?.optString(0)?.ifBlank { "/" } ?: "/"
            return "obfs-local;obfs=http" + (if (host.isNotBlank()) ";obfs-host=" + esc(host) else "") + (if (uri != "/") ";obfs-uri=" + esc(uri) else "")
        }
        return ""
    }

    /* ------------------------- Hysteria2 ------------------------- */

    private const val HOP_INTERVAL = "30"

    /**
     * hysteria2://auth@host:port/?sni=…&insecure=1&obfs=salamander&obfs-password=…&pinSHA256=…&mport=…#name
     * (or hy2://) — parser.js parseHysteria2. Both cores speak it natively since
     * 26.1: outbound `hysteria` (version 2) over the `hysteria` transport, the
     * obfuscation and the port hopping as finalmask, stored here in the newest
     * core's form (CoreCompat writes an older core's). A port list or range in
     * the host part ("443,8443-8500") is port hopping: the first port is dialled.
     */
    private fun parseHysteria2(link: String): ServerConfig {
        val scheme = if (link.startsWith("hy2://", true)) "hy2://" else "hysteria2://"
        val (main, name) = splitHash(link.substring(scheme.length))
        val (beforeQ0, q) = splitQuery(main)
        val beforeQ = beforeQ0.trimEnd('/')
        val at = beforeQ.lastIndexOf('@')
        val auth = if (at == -1) (q["auth"] ?: "") else dec(beforeQ.substring(0, at))
        val hostPart = if (at == -1) beforeQ else beforeQ.substring(at + 1)
        // the port's text is kept whole: "443,8443-8500" is a hopping list
        val (address, spec) = splitHostPort(hostPart)
        val port = portOf(spec, 443)
        val hop = hopPorts(q.given("mport") ?: q.given("ports") ?: if (spec.contains(',') || spec.contains('-')) spec else "")
        val f = HashMap<String, String>(q); f["address"] = address; f["port"] = port.toString(); f["auth"] = auth; f["mport"] = hop
        return ServerConfig(newId("s"), name.ifBlank { address }, "hysteria2", address, port, buildHysteria2Outbound(f), link,
            engine = q["engine"]?.takeIf { it.isNotBlank() && it != "xray" })
    }

    /** A port-hopping list as the core takes it ("20000-30000,443"); "" when it names no port. */
    internal fun hopPorts(v: String?): String {
        val s = (v ?: "").replace(RX_SPACES, "").replace(':', '-')
        return if (s.isNotEmpty() && RX_PORT_LIST.matches(s)) s else ""
    }

    /**
     * A bandwidth for the core ("100 mbps"); a bare number is Mbps, as hysteria's
     * links mean it. The core counts bits per second in powers of 1024 and refuses
     * the whole config below 65536 bytes a second (0.5 mbps): under that, or in a
     * unit it does not know, "" (parser.js bandwidth).
     */
    private fun bandwidth(v: String?): String {
        val s = (v ?: "").trim().lowercase()
        val m = RX_BANDWIDTH.find(s) ?: return ""
        val unit = m.groupValues[2].ifEmpty { "mbps" }
        val mul = Math.pow(1024.0, " kmgt".indexOf(if (unit[0] == 'b') ' ' else unit[0]).toDouble())
        if ((m.groupValues[1].toDoubleOrNull() ?: 0.0) * mul < 524288.0) return ""
        return if (m.groupValues[2].isNotEmpty()) s else "$s mbps"
    }

    /**
     * The hysteria outbound from a link's (or the edit sheet's) values: `address`,
     * `port`, `auth`, `sni`, `insecure`, `alpn`, `ech`, `echOutbound`,
     * `pcs`/`pinSHA256`, `vcn`, `obfs` + `obfs-password`, `mport` (+
     * `hopInterval`), `up`/`down`.
     */
    fun buildHysteria2Outbound(f: Map<String, String?>): JSONObject {
        val address = (f["address"] ?: "").trim()
        val tls = JSONObject()
            .put("serverName", (f.given("sni") ?: f["peer"] ?: "").trim().ifBlank { if (DnsPlan.isIp(address)) "" else address })
            .put("allowInsecure", isTrue(f["insecure"]) || isTrue(f["allowInsecure"]) || isTrue(f["allow_insecure"]))
        f["alpn"]?.takeIf { it.isNotBlank() }?.let { a -> tls.put("alpn", JSONArray(a.split(",").map { it.trim() }.filter { it.isNotEmpty() })) }
        tlsExtras(tls, f)
        val stream = JSONObject().put("network", "hysteria").put("security", "tls").put("tlsSettings", tls)
            .put("hysteriaSettings", JSONObject().put("version", 2).put("auth", f["auth"] ?: ""))
        val udp = JSONArray()
        val obfs = (f["obfs"] ?: "").trim().lowercase()
        val obfsPassword = f.given("obfs-password") ?: f["obfsPassword"] ?: ""
        if ((obfs == "salamander" || (obfs.isEmpty() && obfsPassword.isNotEmpty())) && obfsPassword.isNotEmpty()) {
            udp.put(JSONObject().put("type", "salamander").put("settings", JSONObject().put("password", obfsPassword)))
        }
        val hop = hopPorts(f["mport"])
        if (hop.isNotEmpty()) {
            val iv = (f.given("hopInterval") ?: f["hop_interval"] ?: "").trim().removeSuffix("s").removeSuffix("S").trim()
            udp.put(JSONObject().put("type", "udphop").put("settings", JSONObject()
                .put("mode", "intervalLocal,intervalRemote")
                .put("interval", if (RX_RANGE.matches(iv)) iv else HOP_INTERVAL)
                .put("remotePorts", hop)))
        }
        val fm = JSONObject()
        if (udp.length() > 0) fm.put("udp", udp)
        // an empty value falls through to the next spelling, as `||` does (the link's `up=` beside `upmbps=50`)
        val up = bandwidth(f.given("up") ?: f["upmbps"]); val down = bandwidth(f.given("down") ?: f["downmbps"])
        if (up.isNotEmpty() || down.isNotEmpty()) {
            val qp = JSONObject()
            if (up.isNotEmpty()) qp.put("brutalUp", up)
            if (down.isNotEmpty()) qp.put("brutalDown", down)
            fm.put("quicParams", qp)
        }
        if (fm.length() > 0) stream.put("finalmask", fm)
        return JSONObject().put("protocol", "hysteria")
            .put("settings", JSONObject().put("version", 2).put("address", address).put("port", portOf(f["port"] ?: "", 443)))
            .put("streamSettings", stream)
    }

    /**
     * A hysteria outbound's values in buildHysteria2Outbound's terms (parser.js
     * hy2Values) — so an edit rebuilds it from everything it had.
     */
    fun hy2Values(ob: JSONObject): HashMap<String, String> {
        val st = ob.optJSONObject("streamSettings") ?: JSONObject()
        val tls = st.optJSONObject("tlsSettings") ?: JSONObject()
        val set = ob.optJSONObject("settings") ?: JSONObject()
        val fm = st.optJSONObject("finalmask") ?: JSONObject()
        val masks = fm.optJSONArray("udp") ?: JSONArray()
        var sal: JSONObject? = null; var hop: JSONObject? = null
        for (i in 0 until masks.length()) {
            val m = masks.optJSONObject(i) ?: continue
            if (sal == null && m.optString("type") == "salamander") sal = m
            if (hop == null && m.optString("type") == "udphop") hop = m
        }
        val qp = fm.optJSONObject("quicParams") ?: JSONObject()
        return hashMapOf(
            "address" to set.optString("address"), "port" to set.optInt("port", 443).toString(),
            "auth" to (st.optJSONObject("hysteriaSettings")?.optString("auth") ?: ""),
            "sni" to tls.optString("serverName"), "insecure" to if (tls.optBoolean("allowInsecure")) "1" else "",
            "alpn" to jarr(tls.optJSONArray("alpn")).joinToString(","),
            "ech" to tls.optString("echConfigList"), "pcs" to tls.optString("pinnedPeerCertSha256"), "vcn" to tls.optString("verifyPeerCertByName"),
            "echOutbound" to echOutboundText(tls.optJSONObject("echOutbound")),
            "obfs" to if (sal != null) "salamander" else "",
            "obfs-password" to (sal?.optJSONObject("settings")?.optString("password") ?: ""),
            "mport" to (hop?.optJSONObject("settings")?.opt("remotePorts")?.toString() ?: ""),
            "hopInterval" to (hop?.optJSONObject("settings")?.opt("interval")?.toString() ?: ""),
            "up" to qp.optString("brutalUp"), "down" to qp.optString("brutalDown")
        )
    }

    /* ------------------------- TUIC / AnyTLS (sing-box only) ------------------------- */

    /** TUIC's congestion controls, in sing-box's names. */
    private val TUIC_CC = setOf("bbr", "cubic", "new_reno")

    /** A TUIC congestion control as sing-box names it; "" (its default, cubic) for anything else (parser.js tuicCongestion). */
    internal fun tuicCongestion(v: String?): String {
        val s = (v ?: "").trim().lowercase().replace('-', '_')
        val name = if (s == "newreno" || s == "reno") "new_reno" else s
        return if (name in TUIC_CC) name else ""
    }

    /** TUIC's UDP relay mode: native or quic; "" (sing-box's default, native) for anything else (parser.js tuicUdpMode). */
    internal fun tuicUdpMode(v: String?): String {
        val s = (v ?: "").trim().lowercase()
        return if (s == "native" || s == "quic") s else ""
    }

    /**
     * A TUIC heartbeat as sing-box reads a duration ("10s", "500ms", "1m"); a
     * bare number is seconds. "" for none (a bare 0 too), null for what is no
     * duration at all — sing-box would refuse the whole config over it
     * (parser.js tuicHeartbeat).
     */
    internal fun tuicHeartbeat(v: String?): String? {
        val s = (v ?: "").trim().lowercase()
        if (s.isEmpty()) return ""
        if (RX_DIGITS.matches(s)) return if (s.trimStart('0').isNotEmpty()) s + "s" else ""
        return if (RX_DURATION.matches(s)) s else null
    }

    /** A UUID as sing-box parses one — dashed, or 32 hex digits; anything else it refuses at start (parser.js isUuid). */
    internal fun isUuid(v: String?): Boolean =
        RX_UUID_OR_HEX.matches((v ?: "").trim())

    /**
     * tuic://<uuid>:<password>@host:port?sni=…&alpn=h3&congestion_control=bbr&udp_relay_mode=native&allow_insecure=1&reduce_rtt=1#name
     * — parser.js parseTuic. TUIC v5 rides QUIC, and no Xray core speaks it:
     * sing-box alone runs it (EngineChoice.isSingboxOnly). The record is still
     * the Xray-SHAPED outbound every other kind has — `settings.servers[0]`
     * and a TLS stream on network "udp" — so lists, chains and the editor read
     * it as they read any server; only SingboxConfig ever translates it. The
     * userinfo splits at its FIRST ':', each part decoded — a UUID holds none,
     * a password may; a userinfo encoded whole (`uuid%3Apassword`) is decoded
     * once, then split. The UUID must be one: sing-box refuses anything else.
     */
    private fun parseTuic(link: String): ServerConfig {
        val (main, name) = splitHash(link.substring("tuic://".length))
        val (beforeQ, q) = splitQuery(main)
        val at = beforeQ.lastIndexOf('@')
        val (address, portStr) = splitHostPort(if (at == -1) beforeQ else beforeQ.substring(at + 1))
        if (address.isBlank()) throw IllegalArgumentException("tuic: no server address in the link")
        val userinfo = if (at == -1) "" else beforeQ.substring(0, at)
        val whole = !userinfo.contains(':')
        val raw = if (whole) dec(userinfo) else userinfo
        val ci = raw.indexOf(':')
        fun part(x: String): String = if (whole) x else dec(x)
        val uuid = part(if (ci == -1) raw else raw.substring(0, ci)).trim()
        val password = if (ci == -1) "" else part(raw.substring(ci + 1))
        if (uuid.isEmpty()) throw IllegalArgumentException("TUIC: no uuid in the link")
        if (!isUuid(uuid)) throw IllegalArgumentException("TUIC: the uuid in the link is not a UUID")
        val port = portOf(portStr, 443)
        val f = HashMap<String, String>(q); f["address"] = address; f["port"] = port.toString(); f["uuid"] = uuid; f["password"] = password
        return ServerConfig(newId("s"), name.ifBlank { address }, "tuic", address, port, buildTuicOutbound(f), link)
    }

    /**
     * The TUIC record's outbound from a link's (or the editor's) values
     * (parser.js buildTuicOutbound): `address`, `port`, `uuid`, `password`,
     * `congestion_control`, `udp_relay_mode`, `zero_rtt_handshake` /
     * `reduce_rtt`, `heartbeat`, and the TLS ([singboxOnlyTls]). Every server
     * key is written — "" / false where sing-box's own default applies — so
     * the record has one shape.
     */
    fun buildTuicOutbound(f: Map<String, String?>): JSONObject {
        val server = JSONObject()
            .put("address", (f["address"] ?: "").trim()).put("port", portOf(f["port"] ?: "", 443))
            .put("uuid", (f["uuid"] ?: "").trim()).put("password", f["password"] ?: "")
            .put("congestionControl", tuicCongestion(f["congestion_control"]))
            .put("udpRelayMode", tuicUdpMode(f["udp_relay_mode"]))
            .put("zeroRtt", isTrue(f["zero_rtt_handshake"]) || isTrue(f["reduce_rtt"]) || isTrue(f["zeroRtt"]))
            .put("heartbeat", tuicHeartbeat(f["heartbeat"]) ?: "")
        return JSONObject().put("protocol", "tuic")
            .put("settings", JSONObject().put("servers", JSONArray().put(server)))
            .put("streamSettings", JSONObject().put("network", "udp").put("security", "tls").put("tlsSettings", singboxOnlyTls(f, "tuic")))
    }

    /**
     * anytls://<password>@host:port?sni=…&fp=chrome&alpn=…&insecure=1#name —
     * parser.js parseAnytls. AnyTLS (sing-box 1.12+) is TLS over TCP with
     * padding of its own; as with TUIC, sing-box alone runs it. Its userinfo
     * is the password whole.
     */
    private fun parseAnytls(link: String): ServerConfig {
        val (main, name) = splitHash(link.substring("anytls://".length))
        val (beforeQ, q) = splitQuery(main)
        val at = beforeQ.lastIndexOf('@')
        val (address, portStr) = splitHostPort(if (at == -1) beforeQ else beforeQ.substring(at + 1))
        if (address.isBlank()) throw IllegalArgumentException("anytls: no server address in the link")
        val password = if (at == -1) "" else dec(beforeQ.substring(0, at))
        val port = portOf(portStr, 443)
        val f = HashMap<String, String>(q); f["address"] = address; f["port"] = port.toString(); f["password"] = password
        return ServerConfig(newId("s"), name.ifBlank { address }, "anytls", address, port, buildAnytlsOutbound(f), link)
    }

    /** The AnyTLS record's outbound (parser.js buildAnytlsOutbound): `address`, `port`, `password` and the TLS ([singboxOnlyTls]). */
    fun buildAnytlsOutbound(f: Map<String, String?>): JSONObject {
        val server = JSONObject()
            .put("address", (f["address"] ?: "").trim()).put("port", portOf(f["port"] ?: "", 443))
            .put("password", f["password"] ?: "")
        return JSONObject().put("protocol", "anytls")
            .put("settings", JSONObject().put("servers", JSONArray().put(server)))
            .put("streamSettings", JSONObject().put("network", "tcp").put("security", "tls").put("tlsSettings", singboxOnlyTls(f, "anytls")))
    }

    /**
     * The TLS of a TUIC or AnyTLS record (parser.js singboxOnlyTls): the SNI
     * (the address when none is named, unless that is an IP), "allow insecure"
     * in any of its spellings — sing-box's own insecure for these, as no pin is
     * learnt for them (CertPin.wantsPin) — the ALPN; AnyTLS' uTLS fingerprint
     * (chrome by default; TUIC is QUIC, Go's own TLS, and has none), TUIC's
     * `disable_sni`; then ECH and the pins ([tlsExtras], which SingboxConfig
     * refuses to weaken). PattN's ECH outbound is an Xray outbound, nothing
     * sing-box can dial through: dropped.
     */
    private fun singboxOnlyTls(f: Map<String, String?>, protocol: String): JSONObject {
        val address = (f["address"] ?: "").trim()
        val tls = JSONObject()
            .put("serverName", (f.given("sni") ?: f.given("serverName") ?: "").trim().ifEmpty { if (DnsPlan.isIp(address)) "" else address })
            .put("allowInsecure", isTrue(f["insecure"]) || isTrue(f["allowInsecure"]) || isTrue(f["allow_insecure"]))
        val alpn = (f["alpn"] ?: "").split(",").map { a: String -> a.trim() }.filter { a: String -> a.isNotEmpty() }
        if (alpn.isNotEmpty()) tls.put("alpn", JSONArray(alpn))
        if (protocol == "anytls") tls.put("fingerprint", (f.given("fp") ?: f.given("fingerprint") ?: "").trim().ifEmpty { "chrome" })
        if (protocol == "tuic" && isTrue(f["disable_sni"])) tls.put("disableSni", true)
        tlsExtras(tls, f)
        tls.remove("echOutbound")
        return tls
    }

    /**
     * A socks:// / socks5:// / http:// proxy link (mirrors parser.js parseProxyLink).
     * Tolerant of `host:port`, `user:pass@host:port`, `base64(user:pass)@host:port`
     * and a fully base64 `base64(user:pass@host:port)` body.
     */
    private fun parseProxyLink(link: String, proto: String): ServerConfig {
        val body = link.substring(link.indexOf("://") + 3)
        val (mainWithHash, name) = splitHash(body)
        var main = mainWithHash
        val qi = main.indexOf('?'); if (qi != -1) main = main.substring(0, qi)

        var user = ""; var pass = ""; val address: String; var portStr: String
        fun creds(raw: String) {
            val ci = raw.indexOf(':')
            if (ci == -1) user = raw else { user = raw.substring(0, ci); pass = raw.substring(ci + 1) }
        }
        if (main.contains("@")) {
            val at = main.lastIndexOf('@')
            val userInfo = main.substring(0, at)
            val decoded = if (userInfo.contains(":")) userInfo else b64(userInfo).ifEmpty { userInfo }
            creds(decoded)
            val hp = splitHostPort(main.substring(at + 1)); address = hp.first; portStr = hp.second
        } else {
            val decoded = b64(main)
            if (decoded.contains("@")) {
                val at = decoded.lastIndexOf('@')
                creds(decoded.substring(0, at))
                val hp = splitHostPort(decoded.substring(at + 1)); address = hp.first; portStr = hp.second
            } else {
                val hp = splitHostPort(main); address = hp.first; portStr = hp.second
            }
        }
        val port = portOf(portStr, if (proto == "http") 8080 else 1080)
        val ob = proxyOutbound(proto, address, port, dec(user), dec(pass))
        return ServerConfig(newId("s"), name.ifBlank { address }, proto, address, port, ob, link)
    }

    /* ------------------------- WireGuard ------------------------- */

    internal fun splitCommas(v: String?): List<String> =
        (v ?: "").split(RX_COMMA_OR_SPACE).map { it.trim() }.filter { it.isNotEmpty() }

    /** Xray requires the interface address to be /32 (IPv4) or /128 (IPv6). */
    internal fun normalizeWgAddresses(list: List<String>): List<String> = list
        .map { it.trim() }.filter { it.isNotEmpty() }
        .map { a ->
            val v6 = a.contains(":")
            val host = if (a.indexOf('/') == -1) a else a.substring(0, a.indexOf('/'))
            host + (if (v6) "/128" else "/32")
        }

    /**
     * `reserved` as its numbers, each read as `parseInt(n) || 0` (parser.js):
     * "1,2,x" is [1,2,0] — a dropped entry shifted the bytes after it.
     */
    internal fun wgReserved(v: String?): List<Int> =
        splitCommas(v).map { n: String -> RX_LEADING_INT.find(n)?.groupValues?.get(1)?.toIntOrNull() ?: 0 }

    fun buildWireguardOutbound(
        privateKey: String, publicKey: String, endpoint: String,
        address: String, presharedKey: String, mtu: String?, reserved: String?, allowedIPs: String?
    ): JSONObject {
        var localAddrs = normalizeWgAddresses(splitCommas(address))
        if (localAddrs.isEmpty()) localAddrs = listOf("10.0.0.2/32")
        val allowed = splitCommas(allowedIPs).ifEmpty { listOf("0.0.0.0/0", "::/0") }
        val peer = JSONObject()
            .put("publicKey", publicKey.trim())
            .put("endpoint", endpoint.trim())
            .put("allowedIPs", JSONArray(allowed))
        if (presharedKey.isNotBlank()) peer.put("preSharedKey", presharedKey.trim())
        val settings = JSONObject()
            .put("secretKey", privateKey.trim())
            .put("address", JSONArray(localAddrs))
            .put("peers", JSONArray().put(peer))
            .put("mtu", portOf(mtu ?: "", 1420))   // parseInt(mtu) || 1420
        val res = wgReserved(reserved)
        if (res.isNotEmpty()) settings.put("reserved", JSONArray(res))
        return JSONObject().put("protocol", "wireguard").put("settings", settings)
            .put("streamSettings", JSONObject().put("sockopt", JSONObject()))
    }

    private fun parseWireguard(link: String): ServerConfig {
        val scheme = if (link.startsWith("wireguard://", true)) "wireguard://" else "wg://"
        val body = link.substring(scheme.length)
        val (main, name) = splitHash(body)
        val (beforeQ, q) = splitQuery(main)
        val at = beforeQ.lastIndexOf('@')
        val privateKey = dec(if (at == -1) "" else beforeQ.substring(0, at))
        val (address, portStr) = splitHostPort(if (at == -1) beforeQ else beforeQ.substring(at + 1))
        val port = portOf(portStr, 51820)
        val ob = buildWireguardOutbound(
            privateKey = privateKey,
            publicKey = q.given("publickey") ?: q.given("publicKey") ?: q.given("peer") ?: "",
            endpoint = joinHostPort(address, port),
            address = q.given("address") ?: q.given("ip") ?: "",
            presharedKey = q.given("presharedkey") ?: q.given("presharedKey") ?: q.given("psk") ?: "",
            mtu = q["mtu"], reserved = q["reserved"], allowedIPs = q.given("allowedips") ?: q.given("allowedIPs")
        )
        val (dns, dnsDomains) = splitDnsField(q["dns"])
        return ServerConfig(newId("s"), name.ifBlank { address }, "wireguard", address, port, ob, link, dns = dns, dnsDomains = dnsDomains)
    }

    /** Manual WireGuard from a form. `endpoint` is host:port of the public server. */
    fun makeWireguardServer(
        name: String, endpoint: String, privateKey: String, publicKey: String,
        address: String, allowedIPs: String, presharedKey: String, mtu: String?, reserved: String?,
        dnsField: String? = null
    ): ServerConfig {
        val (host, portStr) = splitHostPort(endpoint.trim())
        val port = portOf(portStr, 51820)
        // rebuilt from its parts, so an IPv6 host is bracketed however it was typed (parser.js)
        val ep = if (host.isNotEmpty()) joinHostPort(host, port) else endpoint.ifBlank { ":$port" }
        val ob = buildWireguardOutbound(privateKey, publicKey, ep, address, presharedKey, mtu, reserved, allowedIPs)
        val (dns, dnsDomains) = splitDnsField(dnsField)
        return ServerConfig(newId("s"), name.ifBlank { host.ifBlank { "WireGuard" } }, "wireguard", host, port, ob, "wireguard://" + joinHostPort(host, port), dns = dns, dnsDomains = dnsDomains)
    }

    private val WG_CONF_INTERFACE = Regex("^\\s*\\[interface\\]", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))
    private val WG_CONF_PEER = Regex("^\\s*\\[peer\\]", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))
    private val WG_CONF_SECTION = Regex("^\\[(\\w+)\\]$")
    private val WG_CONF_COMMENT = Regex("[#;].*$")

    /**
     * The text form of a WireGuard config (what every provider hands out and
     * what a `.conf` file holds). Both sections are required — an [Interface]
     * alone is a server's config, nothing to dial. parser.js isWireguardConf.
     */
    fun isWireguardConf(text: String?): Boolean {
        val t = text ?: ""
        return WG_CONF_INTERFACE.containsMatchIn(t) && WG_CONF_PEER.containsMatchIn(t)
    }

    /**
     * A WireGuard `.conf` as a server, as + WireGuard makes one
     * ([makeWireguardServer]; parser.js parseWireguardConf). Keys are
     * case-insensitive; `#` / `;` comments and CRLF are tolerated. Only the
     * FIRST [Peer] is used — a multi-peer config is a router's, not a client's.
     * Throws IllegalArgumentException naming the missing field.
     */
    fun parseWireguardConf(text: String): ServerConfig {
        var section = ""
        val iface = HashMap<String, String>()
        val peer = HashMap<String, String>()
        for (raw in text.split(RX_LINE_BREAK)) {
            val line = raw.replace(WG_CONF_COMMENT, "").trim()
            if (line.isEmpty()) continue
            val sec = WG_CONF_SECTION.find(line)
            if (sec != null) {
                section = sec.groupValues[1].lowercase()
                continue
            }
            val eq = line.indexOf('=')
            if (eq == -1) continue
            val key = line.substring(0, eq).trim().lowercase()
            val value = line.substring(eq + 1).trim()
            // the first of each key wins, and the first peer's
            val into: HashMap<String, String>? = when (section) {
                "interface" -> iface
                "peer" -> peer
                else -> null
            }
            if (into != null && !into.containsKey(key)) into[key] = value
        }
        val privateKey = iface["privatekey"] ?: ""
        val publicKey = peer["publickey"] ?: ""
        val endpoint = peer["endpoint"] ?: ""
        require(privateKey.isNotEmpty()) { "WireGuard config: PrivateKey is missing" }
        require(publicKey.isNotEmpty()) { "WireGuard config: PublicKey is missing" }
        require(endpoint.isNotEmpty()) { "WireGuard config: Endpoint is missing" }
        val host = splitHostPort(endpoint).first
        // an absent AllowedIPs stays "" so buildWireguardOutbound applies its own default (0.0.0.0/0, ::/0)
        return makeWireguardServer(
            name = host.ifBlank { "WireGuard" }, endpoint = endpoint, privateKey = privateKey, publicKey = publicKey,
            address = iface["address"] ?: "", allowedIPs = peer["allowedips"] ?: "", presharedKey = peer["presharedkey"] ?: "",
            mtu = iface["mtu"] ?: "", reserved = iface["reserved"] ?: "", dnsField = iface["dns"] ?: "")
    }

    /* ------------------------- shared stream builder ------------------------- */

    /**
     * `pqv` — an ML-DSA-65 public key: 1952 bytes as unpadded base64url, the only
     * form the core reads (a malformed one makes it refuse the WHOLE config).
     * The standard alphabet and padding are mapped to it; anything else is "".
     * parser.js mldsaKey.
     */
    internal fun mldsaKey(v: String?): String {
        val s = (v ?: "").trim().replace('+', '-').replace('/', '_').trimEnd('=')
        if (s.length != 2603 || !RX_URL_SAFE.matches(s)) return ""
        return try { if (java.util.Base64.getUrlDecoder().decode(s).size == 1952) s else "" } catch (e: Exception) { "" }
    }

    /** A link's boolean flag: `1` / `true`, any case. */
    internal fun isTrue(v: String?): Boolean { val s = (v ?: "").trim().lowercase(); return s == "1" || s == "true" }

    /**
     * `pcs` — the certificate hash(es) to accept, comma separated: SHA-256 of the
     * certificate's DER as hex, colons allowed. The core refuses the WHOLE config
     * over one malformed entry, so only well-formed ones are kept, in one form.
     */
    internal fun pinList(v: String?): String {
        val out = ArrayList<String>()
        for (part in (v ?: "").split(",")) {
            val hex = part.replace(RX_PIN_SEPARATORS, "").lowercase()
            if (RX_PIN_HEX.matches(hex) && hex !in out) out.add(hex)
        }
        return out.joinToString(",")
    }

    /**
     * What newer links carry for TLS (v2rayN's names; the core's in brackets):
     * `ech` (echConfigList) — a base64 ECHConfigList or where to fetch one,
     * `cloudflare-ech.com+udp://1.1.1.1`, kept verbatim (the `+` is no space);
     * `pcs` (pinnedPeerCertSha256) — the certificate to accept; `vcn`
     * (verifyPeerCertByName) — the name(s) to check it against. parser.js tlsExtras.
     * `echOutbound` (PattN's, not a core key): the outbound the ECH query is
     * dialled through — kept in tlsSettings as an object, taken out and wired
     * up as `echSockopt.dialerProxy` by ConfigBuilder.applyEchOutbounds.
     */
    internal fun tlsExtras(tls: JSONObject, q: Map<String, String?>): JSONObject {
        val ech = (q["ech"]?.takeIf { it.isNotBlank() } ?: q["echConfigList"] ?: "").trim()
        if (ech.isNotEmpty()) tls.put("echConfigList", ech)
        echOutboundOf(q["echOutbound"])?.let { eo: JSONObject -> tls.put("echOutbound", eo) }
        val pcs = pinList(q["pcs"]?.takeIf { it.isNotBlank() } ?: q["pinnedPeerCertSha256"]?.takeIf { it.isNotBlank() } ?: q["pinSHA256"])
        if (pcs.isNotEmpty()) tls.put("pinnedPeerCertSha256", pcs)
        // `pcn`: one panel's name for vcn — Fastly-fronted links carry sni=firefox.com&pcn=default.ssl.fastly.net
        val vcn = (q["vcn"]?.takeIf { it.isNotBlank() } ?: q["verifyPeerCertByName"]?.takeIf { it.isNotBlank() } ?: q["pcn"] ?: "").split(",").map { it.trim() }.filter { it.isNotEmpty() }.joinToString(",")
        if (vcn.isNotEmpty()) tls.put("verifyPeerCertByName", vcn)
        return tls
    }

    /**
     * An ECH outbound (PattN's `echOutbound`): an Xray outbound object, from the
     * link's one-line JSON or the editor's text — PattN writes it with comments
     * and trailing commas allowed, so those are read too ([looseJson]). null for
     * anything that is not an object naming a protocol; a deep copy otherwise.
     * Its `tag` is the builder's to give. parser.js echOutboundOf.
     */
    fun echOutboundOf(raw: Any?): JSONObject? {
        val o: JSONObject = when (raw) {
            null -> return null
            is JSONObject -> raw
            else -> {
                val s = raw.toString().trim()
                if (s.isEmpty()) return null
                jsonObjectOf(s) ?: jsonObjectOf(looseJson(s)) ?: return null
            }
        }
        val p = o.opt("protocol")
        if (p !is String || p.isBlank()) return null
        // the deep copy goes through text, which org.json cannot write for a NaN inside (JsonSafe.text: null)
        return JsonSafe.text(o)?.let { s: String -> jsonObjectOf(s) }
    }

    private fun jsonObjectOf(s: String): JSONObject? = JsonSafe.objectOf(s)

    /** JSON with line (`//`) and block comments and trailing commas, as plain JSON (strings left alone). parser.js looseJson. */
    internal fun looseJson(s: String): String {
        val out = StringBuilder(s.length)
        var i = 0
        var inStr = false
        while (i < s.length) {
            val c = s[i]
            if (inStr) {
                out.append(c)
                if (c == '\\') { if (i + 1 < s.length) out.append(s[i + 1]); i += 2; continue }
                if (c == '"') inStr = false
                i++
                continue
            }
            if (c == '"') { inStr = true; out.append(c); i++; continue }
            if (c == '/' && i + 1 < s.length && s[i + 1] == '/') { while (i < s.length && s[i] != '\n') i++; continue }
            if (c == '/' && i + 1 < s.length && s[i + 1] == '*') { val end = s.indexOf("*/", i + 2); i = if (end == -1) s.length else end + 2; continue }
            out.append(c)
            i++
        }
        return out.toString().replace(RX_TRAILING_COMMA, "$1")
    }

    /** An ECH outbound as a share link carries it: one line, with a tag — PattN refuses one without (an existing tag wins). parser.js echOutboundShare. */
    fun echOutboundShare(o: JSONObject): String {
        val out = JSONObject().put("tag", if (o.has("tag")) o.get("tag") else "ech-out")
        for (k in o.keys().asSequence().toList()) if (k != "tag") out.put(k, o.get(k))
        return JsonText.minify(out)
    }

    /** An ECH outbound as the edit form shows it: indented JSON, "" for none. parser.js echOutboundText. */
    fun echOutboundText(o: JSONObject?): String = if (o == null) "" else JsonText.pretty(o)

    /** The xhttp `extra` query value as an object; null when absent or not one. */
    fun parseXhttpExtra(raw: String?): JSONObject? {
        val s = raw?.trim() ?: return null
        if (s.isEmpty()) return null
        return JsonSafe.objectOf(s)
    }

    /** An IP, "ip:port" or "[v6]:port" — the forms DnsPlan takes as a resolver (parser.js isResolverEntry). */
    fun isResolverEntry(v: String): Boolean {
        if (DnsPlan.isIp(v)) return true
        RX_V6_HOST_PORT.find(v)?.let { return DnsPlan.isIpv6(it.groupValues[1]) }
        RX_V4_HOST_PORT.find(v)?.let { return DnsPlan.isIpv4(it.groupValues[1]) }
        return false
    }

    /**
     * `DNS = 10.0.0.53, corp.local` → resolvers and search domains. Mirrors
     * parser.js splitDnsField: every entry that is not an address is a search
     * domain, lower-cased, without a leading dot.
     */
    fun splitDnsField(value: String?): Pair<List<String>, List<String>> {
        val dns = ArrayList<String>(); val domains = ArrayList<String>()
        for (v in splitCommas(value)) { if (isResolverEntry(v)) dns.add(v) else domains.add(v.trimStart('.').lowercase()) }
        return dns to domains
    }

    /**
     * A link value, or null when it is absent OR empty — the desktop's `q.x || …`.
     * v2rayN exports every key it knows, empty ones included: `type=` read as a
     * value became network "" (which xray refuses), `sni=` an empty SNI.
     */
    private fun Map<String, String?>.given(k: String): String? = this[k]?.takeIf { it.isNotBlank() }

    internal fun buildStream(q: Map<String, String?>): JSONObject {
        val net = (q.given("type") ?: q.given("network") ?: "tcp").lowercase()
        val security = (q.given("security") ?: "none").lowercase()
        val stream = JSONObject().put("network", net).put("security", security)

        when (net) {
            "ws" -> stream.put("wsSettings", JSONObject()
                .put("path", q.given("path") ?: "/")
                .put("headers", JSONObject().apply { q.given("host")?.let { put("Host", it) } }))
            "grpc" -> stream.put("grpcSettings", JSONObject()
                .put("serviceName", q.given("serviceName") ?: q.given("path") ?: "")
                .put("multiMode", q["mode"] == "multi")
                // the :authority the gRPC stream announces — what a CDN routes by
                .apply { q.given("authority")?.let { put("authority", it.trim()) } })
            "h2", "http" -> {
                stream.put("network", "h2")
                stream.put("httpSettings", JSONObject()
                    .put("path", q.given("path") ?: "/")
                    .put("host", JSONArray().apply { q.given("host")?.split(",")?.forEach { put(it) } }))
            }
            // Without its own settings the core dials `/` with Host = the address —
            // a 404 from every CDN-fronted httpupgrade server (parser.js).
            "httpupgrade" -> stream.put("httpupgradeSettings", JSONObject()
                .put("path", q.given("path") ?: "/").put("host", q.given("host") ?: ""))
            "xhttp", "splithttp" -> {
                stream.put("network", "xhttp")
                val xs = JSONObject().put("path", q.given("path") ?: "/").put("host", q.given("host") ?: "").put("mode", q.given("mode") ?: "auto")
                // `extra`: the link's JSON of everything else xhttp takes — xmux,
                // padding, scMaxEachPostBytes, the uplink method — as v2rayN and the
                // panels emit it. The core reads it leniently (unknown keys ignored)
                // and its own host / path / mode win over anything inside it.
                parseXhttpExtra(q["extra"])?.let { xs.put("extra", it) }
                stream.put("xhttpSettings", xs)
            }
            "kcp", "mkcp" -> {
                stream.put("network", "kcp")
                // Stored in the link's own terms; CoreCompat writes the masks the
                // running core takes (the 2026 cores refuse header/seed here).
                stream.put("kcpSettings", JSONObject()
                    .put("header", JSONObject().put("type", q.given("headerType") ?: "none")).put("seed", q.given("seed") ?: "")
                    .apply { q["mtu"]?.trim()?.toIntOrNull()?.takeIf { it > 0 }?.let { put("mtu", it) } })
            }
            // `raw` is the core's newer name for tcp; every core knows `tcp`
            "tcp", "raw" -> {
                stream.put("network", "tcp")
                if (q["headerType"] == "http") {
                    stream.put("tcpSettings", JSONObject().put("header", JSONObject()
                        .put("type", "http")
                        .put("request", JSONObject()
                            .put("path", JSONArray().put(q.given("path") ?: "/"))
                            .put("headers", JSONObject().apply {
                                q.given("host")?.let { put("Host", JSONArray().put(it)) }
                            }))))
                }
            }
        }

        if (security == "tls") {
            val tls = JSONObject()
                // `serverName` / `fingerprint`: the core's own key names, which some generators put in the link
                .put("serverName", q.given("sni") ?: q.given("serverName") ?: q.given("host") ?: "")
                // `insecure` / `allow_insecure`: hysteria2's, anytls' and tuic's spelling
                .put("allowInsecure", isTrue(q["allowInsecure"]) || isTrue(q["insecure"]) || isTrue(q["allow_insecure"]))
                .put("fingerprint", q.given("fp") ?: q.given("fingerprint") ?: "chrome")
            q["alpn"]?.takeIf { it.isNotEmpty() }?.let { tls.put("alpn", JSONArray().apply { it.split(",").forEach { a -> put(a) } }) }
            // patterniha custom TLS: `unsafe` fingerprint + pinned cipherSuites.
            // `cs` is the standard share-link name, `cipherSuites` the long legacy one.
            val cs = q["cs"]?.takeIf { it.isNotBlank() } ?: q["cipherSuites"]
            cs?.takeIf { it.isNotBlank() }?.let { tls.put("cipherSuites", it.trim()) }
            tlsExtras(tls, q)
            stream.put("tlsSettings", tls)
        } else if (security == "reality") {
            stream.put("realitySettings", JSONObject()
                .put("serverName", q.given("sni") ?: q.given("serverName") ?: "")
                .put("fingerprint", q.given("fp") ?: q.given("fingerprint") ?: "chrome")
                .put("publicKey", q.given("pbk") ?: "")
                .put("shortId", q.given("sid") ?: "")
                .put("spiderX", q.given("spx") ?: "")
                // `pqv`: the server's ML-DSA-65 public key — REALITY's post-quantum check
                .apply { mldsaKey(q.given("pqv") ?: q.given("mldsa65Verify")).takeIf { it.isNotEmpty() }?.let { put("mldsa65Verify", it) } })
        }
        // finalMask (transport-level masking: fragment, noise, header-custom, …).
        // Stored VERBATIM: the core takes the plural `lengths`/`delays` arrays, and an
        // earlier version of this code rewrote them into the singular form, which the
        // current core rejects. `fm` is the standard share-link name; `finalMask` is
        // the long form we used to emit.
        val fmRaw = q["fm"]?.takeIf { it.isNotBlank() } ?: q["finalMask"]
        fmRaw?.takeIf { it.isNotBlank() }?.let { raw -> parseFinalMask(raw)?.let { fm -> stream.put("finalmask", fm) } }
        return linkSocketKeys(stream, q)
    }

    private val RX_TUT = Regex("^[0-9]{1,10}$")

    /**
     * What PattNG's links carry for the socket and the handshake beside the
     * transport (patterniha's Android client; the core's names in brackets) —
     * parser.js linkSocketKeys:
     *  - `dialMode` (sockopt.dialMode): Xray-PattN's OOB bytes, TTLs or Decoy222
     *    SNI spoof (DialMode.kt). Kept as the link says it, trimmed: a value the
     *    core would refuse is refused by name at the connect and in the editor.
     *  - `tut` (sockopt.tcpUserTimeout): milliseconds sent data may stay
     *    unacknowledged; a positive whole number the core's int32 holds, on a TCP
     *    transport only (mKCP is UDP) — anything else is left out.
     *  - `cp` (tlsSettings.curvePreferences, a string list): comma separated, or
     *    a JSON array of names.
     *  - `esr=1` (tlsSettings.enableSessionResumption: true).
     * TLS ones only on a TLS stream (REALITY has neither). [stream] is changed and returned.
     */
    internal fun linkSocketKeys(stream: JSONObject, q: Map<String, String?>): JSONObject {
        val so = JSONObject()
        val dm = (q["dialMode"] ?: "").trim()
        if (dm.isNotEmpty()) so.put("dialMode", dm)
        val tut = (q["tut"] ?: "").trim()
        val n: Long? = if (RX_TUT.matches(tut)) tut.toLongOrNull() else null
        if (n != null && n > 0L && n <= Int.MAX_VALUE.toLong() && stream.optString("network") != "kcp") so.put("tcpUserTimeout", n.toInt())
        if (so.length() > 0) {
            val cur = stream.optJSONObject("sockopt") ?: JSONObject().also { x: JSONObject -> stream.put("sockopt", x) }
            for (k in so.keys().asSequence().toList()) cur.put(k, so.opt(k))
        }
        val tls = stream.optJSONObject("tlsSettings")
        if (tls != null) {
            val cp = curveList(q["cp"])
            if (cp.isNotEmpty()) tls.put("curvePreferences", JSONArray(cp))
            if (isTrue(q["esr"])) tls.put("enableSessionResumption", true)
        }
        return stream
    }

    /** A `cp` value — or a stored curvePreferences — as the core's string list: "X25519MLKEM768,X25519" or a JSON array; empty for none. */
    internal fun curveList(v: Any?): List<String> {
        if (v == null || v == JSONObject.NULL) return emptyList()
        if (v is JSONArray) return (0 until v.length()).map { i: Int -> v.opt(i)?.toString()?.trim() ?: "" }.filter { x: String -> x.isNotEmpty() }
        val s = v.toString().trim()
        if (s.isEmpty()) return emptyList()
        if (s[0] == '[') {
            // a flat list of names, nothing nested (org.json recurses on nesting)
            if (JsonImport.nestingDepth(s, 2) > 1) return emptyList()
            val a = try { JSONArray(s) } catch (e: Exception) { return emptyList() }
            return curveList(a)
        }
        return s.split(",").map { x: String -> x.trim() }.filter { x: String -> x.isNotEmpty() }
    }

    /** Parse a finalMask JSON string, untouched. Returns null when it is unusable (JsonSafe: not an object, too deep, or a NaN). */
    fun parseFinalMask(raw: String): JSONObject? = JsonSafe.objectOf(raw)

    /* ------------------ what a link carries that is not read ------------------ */

    // The query keys each kind of link is read for — the desktop's parser.js LINK_KEYS,
    // pinned on both sides by tests/fixtures/links/link-keys.json (plan 06 I6). Anything
    // else in a link is dropped without a word, so an import names it in the log: `pcn`,
    // one panel's name for vcn, sat in links for months while nothing read it.
    private val TLS_LINK_KEYS = listOf("sni", "serverName", "fp", "fingerprint", "alpn", "allowInsecure", "insecure", "allow_insecure",
        "ech", "echConfigList", "echOutbound", "pcs", "pinnedPeerCertSha256", "pinSHA256", "vcn", "verifyPeerCertByName", "pcn")
    private val STREAM_LINK_KEYS = TLS_LINK_KEYS + listOf("type", "network", "security", "path", "host", "serviceName", "mode", "authority",
        "headerType", "seed", "mtu", "extra", "cs", "cipherSuites", "pbk", "sid", "spx", "pqv", "mldsa65Verify", "fm", "finalMask",
        "fragment", "noise", "engine",
        // PattNG's (linkSocketKeys): read since v1.49.0, named by the unread-keys log line before
        "dialMode", "tut", "cp", "esr")

    /** By scheme (hy2 is hysteria2): the query keys this app reads. A kind not listed is not checked. */
    val LINK_KEYS: Map<String, Set<String>> = mapOf(
        "vless" to (STREAM_LINK_KEYS + listOf("encryption", "flow")).toSet(),
        "trojan" to STREAM_LINK_KEYS.toSet(),
        "hysteria2" to (TLS_LINK_KEYS + listOf("auth", "peer", "obfs", "obfs-password", "obfsPassword", "mport", "ports",
            "hopInterval", "hop_interval", "up", "down", "upmbps", "downmbps", "engine")).toSet(),
        "tuic" to (TLS_LINK_KEYS + listOf("congestion_control", "udp_relay_mode", "reduce_rtt", "zero_rtt_handshake", "heartbeat",
            "disable_sni", "engine")).toSet(),
        "anytls" to (TLS_LINK_KEYS + listOf("engine")).toSet()
    )

    /** Written by other clients, needed by none: VLESS's UDP is xudp anyway; a remark is the name after `#`. */
    val HARMLESS_LINK_KEYS: Set<String> = setOf("packetEncoding", "remarks", "remark")

    /** [link]'s query keys this app does not read, in the order written — empty for a kind not listed, or no query. */
    fun unreadLinkKeys(link: String): List<String> {
        val l = link.trim()
        val m = SCHEME.find(l) ?: return emptyList()
        val scheme = m.groupValues[1].lowercase().let { s: String -> if (s == "hy2") "hysteria2" else s }
        val known = LINK_KEYS[scheme] ?: return emptyList()
        val body = l.substring(m.value.length)
        val hash = body.indexOf('#')
        val main = if (hash == -1) body else body.substring(0, hash)
        val qi = main.indexOf('?')
        if (qi == -1) return emptyList()
        return parseQuery(main.substring(qi + 1)).keys.filter { k: String -> k.isNotEmpty() && k !in known && k !in HARMLESS_LINK_KEYS }
    }

    /** For [servers] just read: each key their links ([ServerConfig.raw]) carry that is not read, with in how many. */
    fun unreadOf(servers: List<ServerConfig>): Map<String, Int> {
        val out = LinkedHashMap<String, Int>()
        for (s in servers) for (k in unreadLinkKeys(s.raw)) out[k] = (out[k] ?: 0) + 1
        return out
    }

    /** [unread] as one line for the log: "pcn ×12, foo ×1" (the most first); "" for none. */
    fun unreadText(unread: Map<String, Int>): String =
        unread.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { e -> e.value }.thenBy { e -> e.key })
            .joinToString(", ") { e: Map.Entry<String, Int> -> "${e.key} ×${e.value}" }

    /* ------------------------- helpers ------------------------- */

    private fun splitHash(body: String): Pair<String, String> {
        val h = body.indexOf('#')
        return if (h == -1) body to "" else body.substring(0, h) to dec(body.substring(h + 1))
    }

    private fun splitQuery(main: String): Pair<String, Map<String, String>> {
        val qi = main.indexOf('?')
        if (qi == -1) return main to emptyMap()
        return main.substring(0, qi) to parseQuery(main.substring(qi + 1))
    }

    private fun parseQuery(qs: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()   // in the order written (unreadLinkKeys says them so)
        for (pair in qs.split("&")) {
            if (pair.isEmpty()) continue
            val i = pair.indexOf('=')
            val k = if (i == -1) pair else pair.substring(0, i)
            val v = if (i == -1) "" else pair.substring(i + 1)
            out[dec(k)] = dec(v)
        }
        return out
    }

    /**
     * `host:port`, `[v6]:port` or `[v6]` → the host and the port's text ("" =
     * none, the caller's default). A `/` ends the authority: `host:2053/?type=ws`
     * leaves "host:2053/" in front of the query, and the slash is no part of the
     * port. `[v6]` without a port used to throw.
     */
    private fun splitHostPort(hp0: String): Pair<String, String> {
        val hp = hp0.substringBefore('/')
        if (hp.startsWith("[")) {
            val close = hp.indexOf(']')
            if (close == -1) return hp.substring(1) to ""
            val rest = hp.substring(close + 1)
            return hp.substring(1, close) to (if (rest.startsWith(":")) rest.substring(1) else "")
        }
        val i = hp.lastIndexOf(':')
        return if (i == -1) hp to "" else hp.substring(0, i) to hp.substring(i + 1)
    }

    /**
     * The inverse: host and port joined for a link or an endpoint, an IPv6
     * address in brackets (parser.js joinHostPort). `2606:…:c001:2408` is no
     * endpoint the core — or any client reading the share link — can split.
     */
    fun joinHostPort(host: String, port: Int): String = (if (Masque.ipFamily(host) == 6) "[$host]" else host) + ":" + port

    /**
     * The port a link names — its leading digits, as parseInt reads "2053/" — else [def].
     * Past 65535 (or too long to be a number) the link is refused, naming the port: written
     * as it was, the core refused the whole config at load — every server of a group, a
     * pool or a profile with it — over one line of a subscription.
     */
    internal fun portOf(s: String, def: Int): Int {
        val digits = RX_LEADING_DIGITS.find(s)?.groupValues?.get(1) ?: return def
        val n = digits.trimStart('0').ifEmpty { "0" }
        if (n.length > 5 || n.toInt() > 65535) throw IllegalArgumentException("port $digits is out of range (1–65535)")
        return n.toInt().takeIf { it > 0 } ?: def
    }

    private fun dec(s: String): String = pctDecode(s)

    /**
     * `%XX` → the byte it names, read as UTF-8, and nothing else: a `+` stays a
     * `+`. URLDecoder is FORM decoding and made it a space, which broke every
     * standard-base64 key (WARP's public keys carry '+') and any password with
     * one in it. This is decodeURIComponent, which the desktop uses — and as the
     * desktop's safeDecodeURIComponent does, a malformed escape gives the text
     * back as it was.
     */
    internal fun pctDecode(s: String): String {
        if (s.indexOf('%') < 0) return s
        val bytes = ByteArrayOutputStream(s.length)
        var i = 0
        while (i < s.length) {
            if (s[i] == '%') {
                if (i + 2 >= s.length) return s
                val hi = hexDigit(s[i + 1])
                val lo = hexDigit(s[i + 2])
                if (hi < 0 || lo < 0) return s
                bytes.write(hi * 16 + lo)
                i += 3
            } else {
                val cp = s.codePointAt(i)
                val b = String(Character.toChars(cp)).toByteArray(Charsets.UTF_8)
                bytes.write(b, 0, b.size)
                i += Character.charCount(cp)
            }
        }
        return try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes.toByteArray())).toString()
        } catch (e: CharacterCodingException) { s }
    }

    /**
     * An ASCII hex digit's value, else -1. Not Character.digit, which also takes
     * every other script's digits — "%۵۰" (Persian five, zero) decoded to "P".
     */
    internal fun hexDigit(c: Char): Int = when (c) {
        in '0'..'9' -> c - '0'
        in 'a'..'f' -> c - 'a' + 10
        in 'A'..'F' -> c - 'A' + 10
        else -> -1
    }

    private fun b64(s: String?): String {
        if (s.isNullOrBlank()) return ""
        return try { String(Base64.decode(b64Normalize(b64Data(s)), Base64.DEFAULT), Charsets.UTF_8) } catch (e: Exception) { "" }
    }

    /**
     * What the desktop's decoder (Node's Buffer) reads of a base64 text: the
     * first '=' ends it, and whatever follows the padding is ignored.
     * android.util.Base64 refused the whole text over it.
     */
    internal fun b64Data(s: String): String {
        val pad = s.indexOf('=')
        return if (pad == -1) s else s.substring(0, pad)
    }

    /**
     * Base64 text the way the decoder takes it: no whitespace anywhere, the
     * URL-safe alphabet mapped back, padded to a multiple of four. A panel's
     * subscription body is often wrapped at 76 columns, and the padding used to
     * be counted with the newlines in — android.util.Base64 refuses the extra
     * '=' that made, so the whole subscription decoded to nothing. (Node's
     * Buffer ignores both, which is why the desktop never saw it.)
     */
    internal fun b64Normalize(s: String): String {
        val t = StringBuilder(s.length + 3)
        for (c in s) {
            if (c.isWhitespace()) continue
            t.append(if (c == '-') '+' else if (c == '_') '/' else c)
        }
        while (t.length % 4 != 0) t.append('=')
        return t.toString()
    }

    /* ------------------- build share link (carries ALL settings) ------------------- */
    // encodeURIComponent's space, %20: URLEncoder writes '+', which a reader that
    // keeps '+' as '+' (the desktop, and this parser now) hands back as a '+'.
    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")
    private fun jarr(a: JSONArray?): List<String> = if (a == null) emptyList() else (0 until a.length()).map { a.optString(it) }
    private fun b64e(s: String) = Base64.encodeToString(s.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
    private fun qstr(m: Map<String, String>) = m.filterValues { it.isNotBlank() }.entries.joinToString("&") { "${it.key}=${enc(it.value)}" }
    /** [qstr] behind its `?`, or nothing at all when every value is empty. */
    private fun query(m: Map<String, String>): String { val x = qstr(m); return if (x.isEmpty()) "" else "?$x" }

    /** ECH and the pins of a TUIC / AnyTLS record, under the names [tlsExtras] reads. */
    private fun tlsExtrasToQuery(tls: JSONObject, q: MutableMap<String, String>) {
        q["ech"] = tls.optString("echConfigList")
        q["pcs"] = tls.optString("pinnedPeerCertSha256")
        q["vcn"] = tls.optString("verifyPeerCertByName")
    }

    /** streamSettings -> flat query params (inverse of buildStream). */
    private fun streamToQuery(st: JSONObject, q: MutableMap<String, String>) {
        val net = st.optString("network", "tcp"); q["type"] = net; q["security"] = st.optString("security", "none")
        when (net) {
            "ws" -> st.optJSONObject("wsSettings")?.let { q["path"] = it.optString("path"); it.optJSONObject("headers")?.optString("Host")?.takeIf { h -> h.isNotBlank() }?.let { h -> q["host"] = h } }
            "grpc" -> st.optJSONObject("grpcSettings")?.let { q["serviceName"] = it.optString("serviceName"); if (it.optBoolean("multiMode")) q["mode"] = "multi"; it.optString("authority").takeIf { a -> a.isNotBlank() }?.let { a -> q["authority"] = a } }
            "h2", "http" -> st.optJSONObject("httpSettings")?.let { q["path"] = it.optString("path"); q["host"] = jarr(it.optJSONArray("host")).joinToString(",") }
            "httpupgrade" -> st.optJSONObject("httpupgradeSettings")?.let { q["path"] = it.optString("path"); it.optString("host").takeIf { h -> h.isNotBlank() }?.let { h -> q["host"] = h } }
            "xhttp" -> st.optJSONObject("xhttpSettings")?.let { q["path"] = it.optString("path"); q["host"] = it.optString("host"); it.optString("mode").takeIf { m -> m.isNotBlank() }?.let { m -> q["mode"] = m }; it.optJSONObject("extra")?.takeIf { x -> x.length() > 0 }?.let { x -> q["extra"] = x.toString() } }
            "kcp" -> st.optJSONObject("kcpSettings")?.let { q["headerType"] = it.optJSONObject("header")?.optString("type") ?: "none"; it.optString("seed").takeIf { sd -> sd.isNotBlank() }?.let { sd -> q["seed"] = sd }; it.optInt("mtu", 0).takeIf { m -> m > 0 }?.let { m -> q["mtu"] = m.toString() } }
            "tcp", "raw" -> st.optJSONObject("tcpSettings")?.optJSONObject("header")?.takeIf { it.optString("type") == "http" }?.let { h -> q["headerType"] = "http"; val rq = h.optJSONObject("request"); q["path"] = rq?.optJSONArray("path")?.optString(0) ?: ""; q["host"] = rq?.optJSONObject("headers")?.optJSONArray("Host")?.optString(0) ?: "" }
        }
        st.optJSONObject("tlsSettings")?.let {
            q["sni"] = it.optString("serverName"); q["fp"] = it.optString("fingerprint"); if (it.optBoolean("allowInsecure")) q["allowInsecure"] = "1"
            jarr(it.optJSONArray("alpn")).joinToString(",").takeIf { a -> a.isNotBlank() }?.let { a -> q["alpn"] = a }
            it.optString("cipherSuites").takeIf { c -> c.isNotBlank() }?.let { c -> q["cs"] = c }
            it.optString("echConfigList").takeIf { x -> x.isNotBlank() }?.let { x -> q["ech"] = x }
            it.optJSONObject("echOutbound")?.let { x: JSONObject -> q["echOutbound"] = echOutboundShare(x) }
            it.optString("pinnedPeerCertSha256").takeIf { x -> x.isNotBlank() }?.let { x -> q["pcs"] = x }
            it.optString("verifyPeerCertByName").takeIf { x -> x.isNotBlank() }?.let { x -> q["vcn"] = x }
            // PattNG's (linkSocketKeys' inverse)
            if (it.opt("enableSessionResumption") == true) q["esr"] = "1"
            curveList(it.opt("curvePreferences")).takeIf { c: List<String> -> c.isNotEmpty() }?.let { c: List<String> -> q["cp"] = c.joinToString(",") }
        }
        st.optJSONObject("realitySettings")?.let {
            q["sni"] = it.optString("serverName"); q["fp"] = it.optString("fingerprint"); q["pbk"] = it.optString("publicKey"); q["sid"] = it.optString("shortId")
            it.optString("spiderX").takeIf { x -> x.isNotBlank() }?.let { x -> q["spx"] = x }
            it.optString("mldsa65Verify").takeIf { x -> x.isNotBlank() }?.let { x -> q["pqv"] = x }
        }
        st.optJSONObject("finalmask")?.let { q["fm"] = it.toString() }
        socketQuery(st, q)
    }

    /** A stream's dialMode and TCP user timeout as PattNG's link keys (`dialMode`, `tut`) — parser.js socketQuery. */
    private fun socketQuery(st: JSONObject, q: MutableMap<String, String>) {
        val so = st.optJSONObject("sockopt") ?: return
        val dm = so.opt("dialMode")
        if (dm is String && dm.isNotBlank()) q["dialMode"] = dm.trim()
        val tut: Long = when (val t = so.opt("tcpUserTimeout")) {
            is Int -> t.toLong()
            is Long -> t
            else -> 0L
        }
        if (tut > 0L) q["tut"] = tut.toString()
    }

    /** PattNG's keys a share link carries beside a transport of its own (vmess's JSON, Shadowsocks' plugin). */
    private val SOCKET_LINK_KEYS = listOf("dialMode", "tut", "cp", "esr")

    private fun srv0(ob: JSONObject) = ob.optJSONObject("settings")?.optJSONArray("servers")?.optJSONObject(0) ?: JSONObject()
    private fun user0(ob: JSONObject) = ob.optJSONObject("settings")?.optJSONArray("vnext")?.optJSONObject(0)?.optJSONArray("users")?.optJSONObject(0) ?: JSONObject()

    /**
     * Serialize a server (with ALL its settings) back into a shareable link. A
     * JSON server shares its config itself, pretty-printed (parser.js buildShareLink).
     * MASQUE has no link anywhere: it is shared as the one line of Xray JSON it
     * is (Masque.shareJson), which JsonImport reads back as this very server.
     */
    fun buildShareLink(s: ServerConfig): String {
        val cfg = s.json
        if (s.isJson && cfg != null) return JsonText.pretty(cfg)
        if (s.protocol == Masque.PROTOCOL) return Masque.shareJson(s)
        val ob = s.outbound
        val name = if (s.name.isNotBlank()) "#" + enc(s.name) else ""
        val st = ob.optJSONObject("streamSettings") ?: JSONObject()
        val extras = LinkedHashMap<String, String>()
        ob.optString("_fragment").takeIf { it.isNotBlank() }?.let { extras["fragment"] = it }
        ob.optString("_noise").takeIf { it.isNotBlank() }?.let { extras["noise"] = it }
        s.engine?.takeIf { it.isNotBlank() && it != "xray" }?.let { extras["engine"] = it }
        return when (s.protocol) {
            "vless" -> {
                val u = user0(ob); val q = LinkedHashMap<String, String>()
                q["encryption"] = u.optString("encryption", "none"); u.optString("flow").takeIf { it.isNotBlank() }?.let { q["flow"] = it }
                streamToQuery(st, q); q.putAll(extras)
                "vless://${u.optString("id")}@${joinHostPort(s.address, s.port)}?${qstr(q)}$name"
            }
            "trojan" -> {
                val srv = srv0(ob); val q = LinkedHashMap<String, String>(); streamToQuery(st, q); q.putAll(extras)
                "trojan://${enc(srv.optString("password"))}@${joinHostPort(s.address, s.port)}?${qstr(q)}$name"
            }
            "vmess" -> {
                val u = user0(ob); val p = LinkedHashMap<String, String>(); streamToQuery(st, p)
                val v = JSONObject().put("v", "2").put("ps", s.name).put("add", s.address).put("port", s.port.toString())
                    .put("id", u.optString("id")).put("aid", u.optInt("alterId", 0).toString()).put("scy", u.optString("security", "auto"))
                    .put("net", p["type"] ?: "tcp").put("type", p["headerType"] ?: "none").put("host", p["host"] ?: "")
                    .put("path", p["path"] ?: (p["serviceName"] ?: "")).put("tls", if (p["security"] == "tls") "tls" else "")
                    .put("sni", p["sni"] ?: "").put("fp", p["fp"] ?: "").put("alpn", p["alpn"] ?: "")
                // the second value of a transport, where vmessFromJson reads it back (v2rayN's places)
                when (p["type"]) {
                    "grpc" -> { v.put("host", p["authority"] ?: ""); p["mode"]?.let { v.put("type", it) } }
                    "xhttp" -> { p["mode"]?.let { v.put("type", it) }; p["extra"]?.let { v.put("extra", it) } }
                    "kcp" -> p["seed"]?.let { v.put("path", it) }
                }
                if (p["allowInsecure"] == "1") v.put("insecure", "1")
                p["ech"]?.let { v.put("ech", it) }; p["echOutbound"]?.let { v.put("echOutbound", it) }
                p["pcs"]?.let { v.put("pcs", it) }; p["vcn"]?.let { v.put("vcn", it) }
                p["cs"]?.let { v.put("cs", it) }; p["fm"]?.let { v.put("fm", it) }
                // PattNG's, under the link's names (parser.js the same)
                for (k in SOCKET_LINK_KEYS) p[k]?.takeIf { x: String -> x.isNotBlank() }?.let { x: String -> v.put(k, x) }
                extras["fragment"]?.let { v.put("fragment", it) }; extras["noise"]?.let { v.put("noise", it) }
                extras["engine"]?.let { v.put("engine", it) }
                "vmess://" + b64e(v.toString())
            }
            "shadowsocks" -> {
                val srv = srv0(ob)
                val plugin = ssPluginOf(st)
                // the plugin, and PattNG's keys beside it (the TLS ones only where the stream has TLS: streamToQuery)
                val p = LinkedHashMap<String, String>(); streamToQuery(st, p)
                val sq = LinkedHashMap<String, String>()
                if (plugin.isNotEmpty()) sq["plugin"] = plugin
                for (k in SOCKET_LINK_KEYS) p[k]?.takeIf { x: String -> x.isNotBlank() }?.let { x: String -> sq[k] = x }
                val query = if (sq.isEmpty()) "" else "/?" + qstr(sq)
                "ss://${b64e("${srv.optString("method")}:${srv.optString("password")}")}@${joinHostPort(s.address, s.port)}$query$name"
            }
            "hysteria2" -> {
                val h = hy2Values(ob)
                val q = LinkedHashMap<String, String>()
                q["sni"] = h["sni"] ?: ""; q["insecure"] = h["insecure"] ?: ""; q["alpn"] = h["alpn"] ?: ""
                q["pinSHA256"] = h["pcs"] ?: ""; q["ech"] = h["ech"] ?: ""; q["vcn"] = h["vcn"] ?: ""
                q["echOutbound"] = st.optJSONObject("tlsSettings")?.optJSONObject("echOutbound")?.let { x: JSONObject -> echOutboundShare(x) } ?: ""
                q["obfs"] = h["obfs"] ?: ""; q["obfs-password"] = h["obfs-password"] ?: ""; q["mport"] = h["mport"] ?: ""
                q["hopInterval"] = (h["hopInterval"] ?: "").takeIf { it.isNotEmpty() && (h["mport"] ?: "").isNotEmpty() && it != HOP_INTERVAL } ?: ""
                q["up"] = (h["up"] ?: "").replace(RX_MBPS_SUFFIX, "")
                q["down"] = (h["down"] ?: "").replace(RX_MBPS_SUFFIX, "")
                extras["engine"]?.let { q["engine"] = it }
                "hysteria2://${enc(h["auth"] ?: "")}@${joinHostPort(s.address, s.port)}/?${qstr(q)}$name"
            }
            // sing-box only, in the spellings parseTuic / parseAnytls read (NekoBox's for
            // TUIC's own keys), as parser.js writes them; no `engine=` — they have one core
            "tuic" -> {
                val srv = srv0(ob); val tls = st.optJSONObject("tlsSettings") ?: JSONObject()
                val q = LinkedHashMap<String, String>()
                q["sni"] = tls.optString("serverName"); q["alpn"] = jarr(tls.optJSONArray("alpn")).joinToString(",")
                q["congestion_control"] = srv.optString("congestionControl"); q["udp_relay_mode"] = srv.optString("udpRelayMode")
                q["reduce_rtt"] = if (srv.optBoolean("zeroRtt")) "1" else ""
                q["heartbeat"] = srv.optString("heartbeat")
                q["allow_insecure"] = if (tls.optBoolean("allowInsecure")) "1" else ""
                q["disable_sni"] = if (tls.optBoolean("disableSni")) "1" else ""
                tlsExtrasToQuery(tls, q)
                val pw = srv.optString("password")
                "tuic://${enc(srv.optString("uuid"))}${if (pw.isNotEmpty()) ":" + enc(pw) else ""}@${joinHostPort(s.address, s.port)}${query(q)}$name"
            }
            "anytls" -> {
                val srv = srv0(ob); val tls = st.optJSONObject("tlsSettings") ?: JSONObject()
                val q = LinkedHashMap<String, String>()
                q["sni"] = tls.optString("serverName"); q["fp"] = tls.optString("fingerprint")
                q["alpn"] = jarr(tls.optJSONArray("alpn")).joinToString(",")
                q["insecure"] = if (tls.optBoolean("allowInsecure")) "1" else ""
                tlsExtrasToQuery(tls, q)
                "anytls://${enc(srv.optString("password"))}@${joinHostPort(s.address, s.port)}${query(q)}$name"
            }
            "socks", "http" -> {
                val srv = srv0(ob); val c = srv.optJSONArray("users")?.optJSONObject(0)
                val auth = if (c != null) b64e("${c.optString("user")}:${c.optString("pass")}") + "@" else ""
                "${s.protocol}://$auth${joinHostPort(s.address, s.port)}$name"
            }
            "wireguard" -> {
                val set = ob.optJSONObject("settings") ?: JSONObject()
                val peer = set.optJSONArray("peers")?.optJSONObject(0) ?: JSONObject()
                val q = LinkedHashMap<String, String>()
                q["publickey"] = peer.optString("publicKey")
                q["address"] = jarr(set.optJSONArray("address")).joinToString(",")
                q["allowedips"] = jarr(peer.optJSONArray("allowedIPs")).joinToString(",")
                q["presharedkey"] = peer.optString("preSharedKey")
                q["mtu"] = if (set.has("mtu")) set.optInt("mtu").toString() else ""
                q["reserved"] = jarr(set.optJSONArray("reserved")).joinToString(",")
                q["dns"] = (s.dns + s.dnsDomains).joinToString(",")
                "wireguard://${enc(set.optString("secretKey"))}@${joinHostPort(s.address, s.port)}?${qstr(q)}$name"
            }
            else -> s.raw   // unknown -> imported link
        }
    }

    /* ================ migrating servers from an older store ================ */

    /**
     * A singular finalmask value as the single element of its plural array.
     * Anything we never wrote (an object, a boolean, an empty string) gives null,
     * so the caller leaves that entry alone rather than inventing one.
     */
    private fun pluralValue(v: Any?): String? = when (v) {
        is String -> if (v.isEmpty()) null else v
        is Number -> v.toString()
        else -> null
    }

    /**
     * Rewrite the singular `length`/`delay` keys of a finalmask into the plural
     * `lengths`/`delays` arrays the current core wants, IN PLACE — the caller owns
     * `fm`. Returns true when anything actually changed. A `lengths` array that is
     * already there means the entry was never collapsed, so it is left whole; a
     * mask carrying both forms (never written by either parser) keeps the plural.
     */
    private fun pluralizeFinalMask(fm: JSONObject): Boolean {
        var changed = false
        for (key in listOf("tcp", "udp")) {
            val list = fm.optJSONArray(key) ?: continue
            for (i in 0 until list.length()) {
                val s = list.optJSONObject(i)?.optJSONObject("settings") ?: continue
                if (s.optJSONArray("lengths") == null) {
                    val lv = pluralValue(s.opt("length"))
                    if (lv != null) { s.put("lengths", JSONArray().put(lv)); s.remove("length"); changed = true }
                }
                if (s.optJSONArray("delays") == null) {
                    val dv = pluralValue(s.opt("delay"))
                    if (dv != null) { s.put("delays", JSONArray().put(dv)); s.remove("delay"); changed = true }
                }
            }
        }
        return changed
    }

    /**
     * Bring a server saved by an older version up to the shape the current code
     * expects. Pure: the input is never mutated, and when there is nothing to do
     * the very same object comes back, so a caller can skip the store write.
     *
     * Two shapes the previous parser wrote are still sitting in users' stores:
     *  - `outbound._fakesni`, the fake-ClientHello decoy marker. It was built out of
     *    the freedom outbound's `noises`, which are UDP-only, so it never did
     *    anything on a TLS/TCP connection — it is dead weight in config.json now.
     *  - a finalmask fragment collapsed to the SINGULAR `length`/`delay` form. The
     *    current core takes only the plural arrays. (Only the collapse direction is
     *    reversible — `length: "3-8"` becomes `lengths: ["3-8"]`, one fragment
     *    covering the whole range.)
     *
     * The store is a plain file a user can hand-edit, so every step is shape-checked
     * and nothing throws.
     */
    fun migrateStoredServer(s: ServerConfig): ServerConfig {
        // A JSON server's outbound is derived from its config, which is the
        // user's own text: neither is rewritten behind their back.
        if (s.isJson) return s
        val dropFakeSni = s.outbound.has("_fakesni")
        val hasMask = s.outbound.optJSONObject("streamSettings")?.optJSONObject("finalmask") != null
        if (!dropFakeSni && !hasMask) return s
        // work on a deep copy, so the stored outbound is never touched
        val outbound = try { JSONObject(s.outbound.toString()) } catch (e: Exception) { return s }
        var changed = dropFakeSni
        if (dropFakeSni) outbound.remove("_fakesni")
        val fm = outbound.optJSONObject("streamSettings")?.optJSONObject("finalmask")
        if (fm != null && pluralizeFinalMask(fm)) changed = true
        return if (changed) s.copy(outbound = outbound) else s
    }
}
