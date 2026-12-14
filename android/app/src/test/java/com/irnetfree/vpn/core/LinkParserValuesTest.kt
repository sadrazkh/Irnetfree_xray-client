package com.irnetfree.vpn.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How a link's VALUES are read — the three places the port read them differently
 * from src/main/parser.js, each pinned against what the desktop gives for the
 * very same link (node -e "require('./src/main/parser.js').parseLink(…)").
 */
class LinkParserValuesTest {
    private fun stream(s: ServerConfig) = s.outbound.getJSONObject("streamSettings")
    private fun vnextUser(s: ServerConfig) = s.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getJSONArray("users").getJSONObject(0)
    private fun server0(s: ServerConfig) = s.outbound.getJSONObject("settings").getJSONArray("servers").getJSONObject(0)
    private fun peer0(s: ServerConfig) = s.outbound.getJSONObject("settings").getJSONArray("peers").getJSONObject(0)

    /*
     * A present-but-empty field is a missing one. v2rayN exports every key it
     * knows, empty ones included: `type=` became network "" (which xray refuses
     * outright), `sni=` an empty SNI instead of the Host, `fp=` no uTLS at all.
     * The desktop reads all of them with `||`.
     */
    @Test fun anEmptyFieldIsAMissingOne() {
        val s = LinkParser.parseLink("vless://u@h.example:443?type=&security=tls&sni=&host=cdn.example&fp=&encryption=&flow=&fragment=&noise=#x")
        assertEquals("tcp", stream(s).getString("network"))
        val tls = stream(s).getJSONObject("tlsSettings")
        assertEquals("cdn.example", tls.getString("serverName"))
        assertEquals("chrome", tls.getString("fingerprint"))
        assertEquals("none", vnextUser(s).getString("encryption"))
        assertEquals("", vnextUser(s).getString("flow"))
        assertFalse(s.outbound.has("_fragment")); assertFalse(s.outbound.has("_noise"))

        val r = LinkParser.parseLink("vless://u@h.example:443?security=reality&sni=www.google.com&fp=&pbk=K&sid=&flow=xtls-rprx-vision#r")
        val rs = stream(r).getJSONObject("realitySettings")
        assertEquals("chrome", rs.getString("fingerprint")); assertEquals("", rs.getString("shortId"))
        assertEquals("tcp", stream(r).getString("network"))

        val w = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=&host=&security=none#w")
        val ws = stream(w).getJSONObject("wsSettings")
        assertEquals("/", ws.getString("path")); assertFalse(ws.getJSONObject("headers").has("Host"))

        // trojan's own default (tls) applies to an empty `security=` too
        val t = LinkParser.parseLink("trojan://p@h.example:443?security=&sni=a.com#t")
        assertEquals("tls", stream(t).getString("security"))
        assertEquals("a.com", stream(t).getJSONObject("tlsSettings").getString("serverName"))
    }

    /*
     * `host:port/?…` — the slash before the query is part of the link, and
     * "2053/" is not a number, so every such link fell back to port 443.
     * parseInt("2053/") is 2053 on the desktop.
     */
    @Test fun aPortFollowedByASlashIsStillThePort() {
        val v = LinkParser.parseLink("vless://u@h.example:2053/?type=ws&path=%2Fws&host=a.com&security=tls#x")
        assertEquals("h.example", v.address); assertEquals(2053, v.port)
        assertEquals(2053, v.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getInt("port"))

        val t = LinkParser.parseLink("trojan://p@[2001:db8::1]:8443/?sni=a.com#n")
        assertEquals("2001:db8::1", t.address); assertEquals(8443, t.port)

        val socks = LinkParser.parseLink("socks://user:pass@1.2.3.4:9050/#s")
        assertEquals("1.2.3.4", socks.address); assertEquals(9050, socks.port)

        val wg = LinkParser.parseLink("wireguard://PRIV@vpnhost.example:51821/?publickey=PUB#w")
        assertEquals(51821, wg.port); assertEquals("vpnhost.example:51821", peer0(wg).getString("endpoint"))
    }

    /* `[v6]` with no port threw StringIndexOutOfBounds; the desktop gives the default. */
    @Test fun aBracketedAddressWithoutAPortTakesTheDefault() {
        val t = LinkParser.parseLink("trojan://p@[2001:db8::1]?sni=a.com#n")
        assertEquals("2001:db8::1", t.address); assertEquals(443, t.port)
        val w = LinkParser.parseLink("wireguard://PRIV@[2001:db8::2]?publickey=PUB#w")
        assertEquals("2001:db8::2", w.address); assertEquals(51820, w.port)
    }

    /*
     * A `+` is a `+`. URLDecoder (form decoding) turned it into a space, which
     * corrupts every standard-base64 key — Cloudflare WARP's public keys carry
     * '+' — and any trojan password with one. The desktop's decodeURIComponent
     * only decodes %XX.
     */
    @Test fun aPlusInAKeyOrPasswordIsAPlus() {
        val priv = "wCRT5GCO6QRAo7s1SYq2ETD69SF+RSq9E8GArbhOUrY="
        val pub = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo="
        val warp = "wireguard://$priv@engage.cloudflareclient.com:2408?publickey=$pub" +
            "&address=172.16.0.2/32,2606:4700:110:8a36::1/128&reserved=1,2,3&mtu=1280#warp"
        val s = LinkParser.parseLink(warp)
        assertEquals(priv, s.outbound.getJSONObject("settings").getString("secretKey"))
        assertEquals(pub, peer0(s).getString("publicKey"))
        assertEquals("""[1,2,3]""", s.outbound.getJSONObject("settings").getJSONArray("reserved").toString())

        // the same keys escaped (%2B, %2F, %3D) decode to the same thing
        val esc = LinkParser.parseLink("wireguard://wCRT5GCO6QRAo7s1SYq2ETD69SF%2BRSq9E8GArbhOUrY%3D@engage.cloudflareclient.com:2408" +
            "?publickey=bmXOC%2BF1FxEMF9dyiK2H5%2F1SUtzH0JuVo51h2wPfgyo%3D#warp")
        assertEquals(priv, esc.outbound.getJSONObject("settings").getString("secretKey"))
        assertEquals(pub, peer0(esc).getString("publicKey"))

        // ...and they survive the app's own share link
        val again = LinkParser.parseLink(LinkParser.buildShareLink(s))
        assertEquals(priv, again.outbound.getJSONObject("settings").getString("secretKey"))
        assertEquals(pub, peer0(again).getString("publicKey"))

        val t = LinkParser.parseLink("trojan://pa+ss%2Fw@h.example:443?sni=a.com#n")
        assertEquals("pa+ss/w", server0(t).getString("password"))
        assertEquals("pa+ss/w", server0(LinkParser.parseLink(LinkParser.buildShareLink(t))).getString("password"))
    }

    /*
     * vmess goes through android.util.Base64, a stub off a device, so its JSON
     * half is tested on its own: v2rayN writes `"sni": ""`, `"fp": ""`, `"net": ""`.
     */
    @Test fun vmessReadsEmptyFieldsAsMissing() {
        val v = JSONObject("""{"v":"2","ps":"","add":"v.example","port":"2083","id":"U","aid":"0","scy":"","net":"",
            "type":"","host":"cdn.example","path":"","tls":"tls","sni":"","fp":"","alpn":"","fragment":"","noise":""}""")
        val s = LinkParser.vmessFromJson(v, "vmess://x")
        assertEquals("v.example", s.name); assertEquals(2083, s.port); assertEquals("vmess://x", s.raw)
        assertEquals("tcp", stream(s).getString("network"))
        val tls = stream(s).getJSONObject("tlsSettings")
        assertEquals("cdn.example", tls.getString("serverName")); assertEquals("chrome", tls.getString("fingerprint"))
        assertEquals("auto", vnextUser(s).getString("security"))
        assertFalse(s.outbound.has("_fragment")); assertFalse(s.outbound.has("_noise"))
        val ws = LinkParser.vmessFromJson(JSONObject("""{"add":"v.example","port":443,"id":"U","net":"ws","host":"h.example","path":"","tls":"tls","sni":"s.example"}"""), "")
        assertEquals("/", stream(ws).getJSONObject("wsSettings").getString("path"))
        assertEquals("s.example", stream(ws).getJSONObject("tlsSettings").getString("serverName"))
        assertEquals(443, ws.port)
    }

    /*
     * A panel's base64 wrapped at 76 columns: the padding was counted with the
     * newlines in, and android.util.Base64 refuses the extra '='. (The decoder
     * is a stub here, so the normalisation is checked against java.util.Base64.)
     */
    @Test fun wrappedBase64IsNormalisedBeforeDecoding() {
        val body = "vless://u@a.example:443?security=none#A\nvless://u@b.example:443?security=none#B\n"
        val enc = java.util.Base64.getEncoder().encodeToString(body.toByteArray())
        val wrapped = enc.chunked(76).joinToString("\r\n") + "\n"
        val norm = LinkParser.b64Normalize(wrapped)
        assertEquals(enc, norm)
        assertEquals(body, String(java.util.Base64.getDecoder().decode(norm)))
        // unpadded, URL-safe, wrapped
        val url = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(byteArrayOf(-5, -1, -2, 0x3e, 0x3f))
        assertEquals(0, LinkParser.b64Normalize(url.chunked(3).joinToString("\n")).length % 4)
        assertEquals(listOf(-5, -1, -2, 0x3e, 0x3f), java.util.Base64.getDecoder().decode(LinkParser.b64Normalize(url.chunked(3).joinToString("\n"))).map { it.toInt() })
    }

    @Test fun portOfReadsLeadingDigits() {
        assertEquals(2053, LinkParser.portOf("2053/", 443)); assertEquals(8443, LinkParser.portOf("8443", 443))
        assertEquals(443, LinkParser.portOf("", 443)); assertEquals(443, LinkParser.portOf("x", 443)); assertEquals(443, LinkParser.portOf("0", 443))
        assertEquals(65535, LinkParser.portOf("65535", 443)); assertEquals(80, LinkParser.portOf("0080", 443))
    }

    @Test fun aPortPastWhatACoreTakesRefusesTheLinkNotTheWholeConfig() {
        // written as it was, Xray refused the whole config at load — every member of a group with it
        for (p in listOf("65536", "99999", "123456789012")) {
            try { LinkParser.portOf(p, 443); org.junit.Assert.fail("port $p was taken") } catch (e: IllegalArgumentException) { assertTrue(e.message ?: "", (e.message ?: "").contains("out of range")) }
        }
        val (servers, errors) = LinkParser.parseMany("vless://u@a.example.com:99999?type=tcp#a\nvless://u@b.example.com:443?type=tcp#b")
        assertEquals(listOf("b.example.com"), servers.map { s: ServerConfig -> s.address })
        assertEquals(1, errors.size)
    }

    @Test fun pctDecodeIsDecodeUriComponent() {
        assertEquals("a+b c/é", LinkParser.pctDecode("a+b%20c%2F%C3%A9"))
        assertEquals("%zz", LinkParser.pctDecode("%zz")); assertEquals("%C3", LinkParser.pctDecode("%C3"))
        assertEquals("سرور", LinkParser.pctDecode("سرور"))
        // only ASCII hex digits make an escape: Character.digit also takes Persian ones, and "%۵۰" became "P"
        assertEquals("%۵۰", LinkParser.pctDecode("%۵۰"))
        assertEquals("%٥0", LinkParser.pctDecode("%٥0"))
    }

    /* renderer/app.js isSubUrl: an http proxy link is a server, not a subscription. */
    @Test fun anHttpProxyLinkIsNotASubscriptionUrl() {
        assertTrue(LinkParser.isSubUrl("https://sub.example.com/abc?token=1"))
        assertTrue(LinkParser.isSubUrl("http://sub.example.com/path"))
        assertFalse(LinkParser.isSubUrl("http://user:pass@1.2.3.4:8080#office"))
        assertFalse(LinkParser.isSubUrl("http://1.2.3.4:3128"))
        assertFalse(LinkParser.isSubUrl("vless://u@h:443"))
    }

    /* A name with a space goes out as %20 — a '+' would now come back as a '+'. */
    @Test fun aNameWithASpaceRoundTrips() {
        val named = LinkParser.parseLink("vless://u@h.example:443?security=none#My%20Server")
        assertEquals("My Server", named.name)
        assertEquals("My Server", LinkParser.parseLink(LinkParser.buildShareLink(named)).name)
        // the desktop keeps a literal '+' in a name, so this port does too
        assertEquals("My+Server", LinkParser.parseLink("vless://u@h.example:443?security=none#My+Server").name)
        // a malformed escape leaves the text as it was, as decodeURIComponent's caller does
        assertEquals("100%", LinkParser.parseLink("vless://u@h.example:443?security=none#100%").name)
        assertEquals(Canon.of(JSONObject("""{"network":"tcp","security":"none"}""")), Canon.of(stream(named)))
    }

    /**
     * The keys a link carries that nothing reads are named (parser.js unreadLinkKeys,
     * plan 06 I6), against the list both parsers share: tests/fixtures/links/link-keys.json,
     * which tests/parser.test.js holds the desktop's LINK_KEYS to.
     */
    @Test fun aLinksUnreadKeysAreNamed_againstTheSharedList() {
        val f = java.io.File("../../tests/fixtures/links/link-keys.json")
        if (!f.isFile) org.junit.Assert.fail("missing shared fixture ../../tests/fixtures/links/link-keys.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        val fx = JSONObject(f.readText(Charsets.UTF_8))
        val keys = fx.getJSONObject("keys")
        val want = keys.keys().asSequence().associateWith { k: String -> keys.getJSONArray(k).let { a -> (0 until a.length()).map { i: Int -> a.getString(i) } } }
        assertEquals(want, LinkParser.LINK_KEYS.mapValues { e: Map.Entry<String, Set<String>> -> e.value.sorted() })
        val harmless = fx.getJSONArray("harmless")
        assertEquals((0 until harmless.length()).map { i: Int -> harmless.getString(i) }, LinkParser.HARMLESS_LINK_KEYS.sorted())
        // the desktop's own cases (tests/parser.test.js)
        assertEquals(listOf("foo", "zz"), LinkParser.unreadLinkKeys("vless://u@a.example.com:443?security=tls&foo=1&packetEncoding=xudp&remarks=x&zz=2"))
        assertEquals(listOf("fastopen"), LinkParser.unreadLinkKeys("hy2://pw@h.example.com:443/?sni=s&obfs=salamander&obfs-password=x&fastopen=1"))
        assertEquals(emptyList<String>(), LinkParser.unreadLinkKeys("trojan://pw@a.example.com:443"))
        assertEquals(emptyList<String>(), LinkParser.unreadLinkKeys("ss://abc@a.example.com:443?plugin=x&foo=1"))
        assertEquals(emptyList<String>(), LinkParser.unreadLinkKeys("vless://u@a.example.com:443?security=tls&sni=a.example.com&pcn=b.example.net#x?bogus=1"))
        // PattNG's socket keys are read since v1.49.0 (linkSocketKeys); its others are still named
        assertEquals(listOf("tti", "quicSecurity", "key"),
            LinkParser.unreadLinkKeys("vless://u@a.example.com:443?security=tls&dialMode=ttl.10&tut=5000&cp=X25519&esr=1&tti=1&quicSecurity=none&key=k"))
        assertEquals(emptyList<String>(), LinkParser.unreadLinkKeys("trojan://pw@a.example.com:443?dialMode=oob.0&tut=1&cp=X25519&esr=1"))
        val (parsed, _) = LinkParser.parseMany("trojan://pw@a.example.com:443?bogus=1\nvless://u@b.example.com:443?bogus=2&other=1")
        assertEquals(mapOf("bogus" to 2, "other" to 1), LinkParser.unreadOf(parsed))
        assertEquals("bogus ×2, other ×1", LinkParser.unreadText(LinkParser.unreadOf(parsed)))
        assertEquals("", LinkParser.unreadText(emptyMap()))
    }
}
