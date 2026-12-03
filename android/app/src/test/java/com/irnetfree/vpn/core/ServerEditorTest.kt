package com.irnetfree.vpn.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The edit sheet saves every field it shows, every time — so whatever it does
 * not show must come through a save untouched. It used to rebuild the outbound
 * from the form alone: renaming a REALITY + Vision config wrote `flow: ""` and
 * killed it, a TCP + HTTP-header config became plain TCP, h2 lost its host and
 * path. The desktop's applyServerEdits patches a clone; so does this now.
 */
class ServerEditorTest {
    /** What the sheet does: read the fields, let the user change some, save. */
    private fun save(s: ServerConfig, edit: (ServerEditor.Fields) -> Unit = {}): ServerConfig {
        val f = ServerEditor.read(s); edit(f); return ServerEditor.apply(s, f)
    }
    private fun stream(s: ServerConfig) = s.outbound.getJSONObject("streamSettings")

    @Test fun aRefreshWhileTheSheetIsOpenKeepsWhatItChanged() {
        // opened on the old record; a subscription refresh moved its address and SNI; the user renamed it
        val old = LinkParser.parseLink("vless://uuid@old.example:443?security=tls&sni=old.example&type=tcp#n")
        val fresh = LinkParser.parseLink("vless://uuid@new.example:8443?security=tls&sni=new.example&type=tcp#n").copy(id = old.id)
        val opened = ServerEditor.read(old)
        val edited = ServerEditor.read(old).also { it.name = "mine" }
        val out = ServerEditor.apply(fresh, ServerEditor.rebase(opened, edited, ServerEditor.read(fresh)))
        assertEquals("mine", out.name)
        assertEquals("new.example", out.address)
        assertEquals(8443, out.port)
        // ...and a field the user did change wins over the refresh
        val moved = ServerEditor.read(old).also { it.address = "mine.example" }
        assertEquals("mine.example", ServerEditor.apply(fresh, ServerEditor.rebase(opened, moved, ServerEditor.read(fresh))).address)
    }

    @Test fun aPortNoCoreTakesKeepsTheOneTheServerHad() {
        val s = LinkParser.parseLink("vless://uuid@h.example:443?type=tcp#n")
        assertEquals(443, save(s) { it.port = "70000" }.port)
        assertEquals(443, save(s) { it.port = "0" }.port)
        assertEquals(8443, save(s) { it.port = " 8443 " }.port)
    }

    @Test fun renamingARealityVisionConfigKeepsItsFlow() {
        val s = LinkParser.parseLink("vless://uuid@h.example:443?security=reality&sni=www.google.com&fp=chrome&pbk=PBK&sid=ab12&type=tcp&flow=xtls-rprx-vision&spx=%2F#r")
        val before = Canon.of(s.outbound)
        val out = save(s) { it.name = "renamed" }
        assertEquals("renamed", out.name)
        assertEquals("xtls-rprx-vision", out.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0)
            .getJSONArray("users").getJSONObject(0).getString("flow"))
        assertEquals(before, Canon.of(out.outbound))
        assertEquals("the stored record is never touched", before, Canon.of(s.outbound))
    }

    @Test fun renamingATcpHttpHeaderConfigKeepsTheHeader() {
        val s0 = LinkParser.parseLink("vless://u@h.example:80?type=tcp&headerType=http&host=example.com&path=%2Fx&security=none#h")
        // what a panel's config carries beyond what a link can say
        val ob = JSONObject(s0.outbound.toString())
        val req = ob.getJSONObject("streamSettings").getJSONObject("tcpSettings").getJSONObject("header").getJSONObject("request")
        req.put("method", "GET"); req.getJSONObject("headers").put("User-Agent", org.json.JSONArray().put("Mozilla/5.0"))
        val s = s0.copy(outbound = ob)
        val out = save(s) { it.name = "renamed" }
        assertEquals(Canon.of(s.outbound), Canon.of(out.outbound))
        // editing the path changes the path and nothing else in the header
        val moved = save(s) { it.path = "/y" }
        val h = stream(moved).getJSONObject("tcpSettings").getJSONObject("header")
        assertEquals("http", h.getString("type"))
        assertEquals("""["/y"]""", h.getJSONObject("request").getJSONArray("path").toString())
        assertEquals("GET", h.getJSONObject("request").getString("method"))
        assertEquals("""["example.com"]""", h.getJSONObject("request").getJSONObject("headers").getJSONArray("Host").toString())
    }

    @Test fun renamingAnH2ConfigKeepsHostAndPath() {
        val s = LinkParser.parseLink("trojan://p@h.example:443?type=h2&host=a.com,b.com&path=%2Fp&sni=a.com#h2")
        val out = save(s) { it.name = "renamed" }
        assertEquals(Canon.of(s.outbound), Canon.of(out.outbound))
        val hs = stream(out).getJSONObject("httpSettings")
        assertEquals("/p", hs.getString("path")); assertEquals("""["a.com","b.com"]""", hs.getJSONArray("host").toString())
    }

    @Test fun vmessKeepsItsAlterIdAndCipher() {
        val ob = JSONObject("""{"protocol":"vmess","settings":{"vnext":[{"address":"v.example","port":443,"users":[{"id":"U","alterId":64,"security":"aes-128-gcm"}]}]},
            "streamSettings":{"network":"ws","security":"tls","wsSettings":{"path":"/v","headers":{"Host":"v.example"}},
            "tlsSettings":{"serverName":"v.example","allowInsecure":false,"fingerprint":"chrome"}}}""")
        val s = ServerConfig("s-1", "vm", "vmess", "v.example", 443, ob)
        val out = save(s) { it.name = "renamed" }
        assertEquals(Canon.of(s.outbound), Canon.of(out.outbound))
        val moved = save(s) { it.address = "w.example"; it.port = "8443" }
        val vnext = moved.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0)
        assertEquals("w.example", vnext.getString("address")); assertEquals(8443, vnext.getInt("port"))
        assertEquals(64, vnext.getJSONArray("users").getJSONObject(0).getInt("alterId"))
        assertEquals("w.example", moved.address); assertEquals(8443, moved.port)
    }

    @Test fun editingTheSniChangesOnlyTheSni() {
        val s0 = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=%2Fws&host=cdn.example&security=tls&sni=cdn.example&fp=firefox&alpn=h2,http/1.1#w")
        val ob = JSONObject(s0.outbound.toString())
        ob.getJSONObject("streamSettings").getJSONObject("wsSettings").put("heartbeatPeriod", 30)
        ob.getJSONObject("streamSettings").put("sockopt", JSONObject().put("tcpFastOpen", true))
        val s = s0.copy(outbound = ob)
        val out = save(s) { it.sni = "other.example" }
        val tls = stream(out).getJSONObject("tlsSettings")
        assertEquals("other.example", tls.getString("serverName"))
        assertEquals("firefox", tls.getString("fingerprint"))
        assertEquals("""["h2","http/1.1"]""", tls.getJSONArray("alpn").toString())
        assertEquals(30, stream(out).getJSONObject("wsSettings").getInt("heartbeatPeriod"))
        assertTrue(stream(out).getJSONObject("sockopt").getBoolean("tcpFastOpen"))
    }

    @Test fun changingTheTransportReplacesItsSettings() {
        val s = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=%2Fws&host=cdn.example&security=tls&sni=cdn.example#w")
        val out = save(s) { it.network = "grpc"; it.path = "svc" }
        assertEquals("grpc", stream(out).getString("network"))
        assertFalse(stream(out).has("wsSettings"))
        assertEquals("svc", stream(out).getJSONObject("grpcSettings").getString("serviceName"))
        assertEquals("cdn.example", stream(out).getJSONObject("tlsSettings").getString("serverName"))
    }

    /*
     * Which fields the user changed is RECORDED on the server when they save it
     * (ServerConfig.edited, accumulated), so a subscription refresh can keep
     * exactly those — inferring them later took an old parser's mistakes for edits.
     */
    @Test fun aSaveRecordsTheFieldsItChanged() {
        val s = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=%2Fws&host=cdn.example&security=tls&sni=cdn.example&noise=fakehello#w")
        assertEquals(emptyList<String>(), save(s).edited)                             // saved as it was: nothing
        assertEquals(emptyList<String>(), save(s) { it.noise = "faketls" }.edited)    // the sheet's own spelling
        assertEquals(emptyList<String>(), save(s) { it.name = "  " }.edited)          // an emptied name keeps the old one
        val a = save(s) { it.address = "104.16.1.1" }
        assertEquals(listOf("address"), a.edited)
        val b = save(a) { it.sni = "x.example"; it.fragment = "tlshello,1-3,1-2"; it.port = "8443" }
        assertEquals(setOf("address", "port", "sni", "fragment"), b.edited.toSet())
        assertEquals(b.edited, save(b).edited)                                        // a later untouched save forgets nothing
        assertEquals(b.edited, ServerConfig.fromJson(b.toJson()).edited)             // and the store keeps it
        assertTrue(ServerConfig.fromJson(s.toJson()).edited.isEmpty())
        assertEquals(listOf("engine"), save(s) { it.engine = "sing-box" }.edited)
    }

    /* The record is what the save really changed — not what the form said. */
    @Test fun whatASaveDidNotChangeIsNotRecorded() {
        val s = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=%2Fws&host=cdn.example&security=tls&sni=cdn.example#w")
        val notANumber = save(s) { it.port = "x8443" }        // not a number to apply: the port stays 443
        assertEquals(443, notANumber.port); assertEquals(emptyList<String>(), notANumber.edited)
        val outOfRange = save(s) { it.port = "70000" }        // no core takes it: the port stays 443 (KI-049 i)
        assertEquals(443, outOfRange.port); assertEquals(emptyList<String>(), outOfRange.edited)
        // Spaces around a number are trimmed (ServerEditor.apply, since v1.47.5), as the
        // desktop's parseInt reads them. This test said " 8443" was no number and
        // failed in CI from v1.47.5 on: the code was right, the example was stale.
        val spaced = save(s) { it.port = " 8443 " }
        assertEquals(8443, spaced.port); assertTrue("port" in spaced.edited)
        val wg = LinkParser.parseLink("wireguard://PRIV@vpn.acme.example:51821?publickey=PUB&address=10.66.10.42&mtu=1420#corp")
        val mtu = save(wg) { it.wgMtu = "auto" }              // likewise: the MTU stays 1420
        assertEquals(1420, mtu.outbound.getJSONObject("settings").getInt("mtu")); assertEquals(emptyList<String>(), mtu.edited)
        assertEquals(emptyList<String>(), save(s) { it.sni = " cdn.example " }.edited)   // trimmed to what it was
    }

    /* Saving the value the server's own link gives releases the field: it follows the panel again. */
    @Test fun savingTheLinksOwnValueReleasesTheField() {
        val s = LinkParser.parseLink("vless://u@h.example:443?type=ws&path=%2Fws&host=cdn.example&security=tls&sni=cdn.example#w")
        val a = save(s) { it.sni = "x.example"; it.address = "104.16.1.1" }
        assertEquals(setOf("address", "sni"), a.edited.toSet())
        val b = save(a) { it.sni = "cdn.example" }
        assertEquals(listOf("address"), b.edited)
        assertEquals(emptyList<String>(), save(b) { it.address = "h.example" }.edited)
    }

    @Test fun clearingTheFragmentRemovesIt() {
        val s = LinkParser.parseLink("vless://u@h.example:443?security=tls&sni=a.com&fragment=tlshello%2C100-200%2C10-20#f")
        assertEquals("tlshello,100-200,10-20", s.outbound.getString("_fragment"))
        assertEquals("tlshello,100-200,10-20", save(s) { it.name = "x" }.outbound.getString("_fragment"))
        assertFalse(save(s) { it.fragment = "" }.outbound.has("_fragment"))
    }

    /** The owner's corporate WireGuard: a hostname endpoint, split AllowedIPs, its own DNS. */
    @Test fun aWireGuardEditKeepsWhatTheFormDoesNotShow() {
        val s0 = LinkParser.parseLink("wireguard://PRIV@vpn.acme.example:51821?publickey=PUB&address=10.66.10.42&allowedips=192.168.0.0%2F16%2C10.0.0.0%2F8&mtu=1420&dns=192.168.160.1%2Cacme-corp.example#corp")
        val ob = JSONObject(s0.outbound.toString())
        ob.getJSONObject("settings").put("workers", 2)
        ob.getJSONObject("settings").getJSONArray("peers").getJSONObject(0).put("keepAlive", 25)
        val s = s0.copy(outbound = ob)
        val renamed = save(s) { it.name = "Acme WG" }
        assertEquals(Canon.of(s.outbound), Canon.of(renamed.outbound))
        assertEquals(listOf("192.168.160.1"), renamed.dns); assertEquals(listOf("acme-corp.example"), renamed.dnsDomains)
        val mtu = save(s) { it.wgMtu = "1280" }
        val set = mtu.outbound.getJSONObject("settings")
        assertEquals(1280, set.getInt("mtu")); assertEquals(2, set.getInt("workers"))
        val peer = set.getJSONArray("peers").getJSONObject(0)
        assertEquals(25, peer.getInt("keepAlive")); assertEquals("vpn.acme.example:51821", peer.getString("endpoint"))
        assertEquals("""["192.168.0.0/16","10.0.0.0/8"]""", peer.getJSONArray("allowedIPs").toString())
    }
}
