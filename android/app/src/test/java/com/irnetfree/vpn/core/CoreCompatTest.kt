package com.irnetfree.vpn.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** CoreCompat against the desktop's pins (tests/coreCompat.test.js). */
class CoreCompatTest {
    private fun cfg(stream: String, protocol: String = "vless") =
        JSONObject("""{"log":{"loglevel":"warning"},"outbounds":[{"tag":"proxy","protocol":"$protocol","settings":{},"streamSettings":$stream},{"tag":"direct","protocol":"freedom"}]}""")
    private fun ss(c: JSONObject) = c.getJSONArray("outbounds").getJSONObject(0).getJSONObject("streamSettings")
    private val KCP = """{"network":"kcp","security":"none","kcpSettings":{"header":{"type":"srtp"},"seed":"SEED","mtu":1350}}"""

    @Test fun nothingToAdaptIsTheSameObject() {
        val c = cfg("""{"network":"ws","security":"tls","wsSettings":{"path":"/"}}""")
        assertFalse(CoreCompat.needsCoreVersion(c)); assertSame(c, CoreCompat.adaptForCore(c, "26.3.27"))
        assertTrue(CoreCompat.needsCoreVersion(cfg(KCP)))
        val old = cfg(KCP); assertSame(old, CoreCompat.adaptForCore(old, "26.1.23"))
    }

    @Test fun kcpMasksBetween26_1_31And26_6() {
        val out = ss(CoreCompat.adaptForCore(cfg(KCP), "26.3.27"))
        assertTrue(Canon.same("""{"network":"kcp","security":"none","kcpSettings":{"mtu":1350},
            "finalmask":{"udp":[{"type":"mkcp-aes128gcm","settings":{"password":"SEED"}},{"type":"header-srtp"}]}}""", out))
        assertTrue(Canon.same("""{"udp":[{"type":"mkcp-original"},{"type":"header-wechat"}]}""",
            ss(CoreCompat.adaptForCore(cfg("""{"network":"kcp","kcpSettings":{"header":{"type":"wechat-video"},"seed":""}}"""), "26.5.9")).getJSONObject("finalmask")))
    }

    @Test fun kcpLegacyMaskFrom26_6_1AndTheLibv2rayVersionString() {
        for (v in listOf("26.6.1", "26.9.30", "Lib v36, Xray-core v26.7.11", "")) {
            val out = ss(CoreCompat.adaptForCore(cfg(KCP), v))
            assertTrue(v, Canon.same("""{"udp":[{"type":"mkcp-legacy","settings":{"value":"SEED"}},{"type":"mkcp-legacy","settings":{"header":"srtp"}}]}""", out.getJSONObject("finalmask")))
            assertTrue(v, Canon.same("""{"mtu":1350}""", out.getJSONObject("kcpSettings")))
        }
        val back = ss(CoreCompat.adaptForCore(cfg("""{"network":"kcp","kcpSettings":{},"finalmask":{"udp":[{"type":"mkcp-original"},{"type":"header-dns","settings":{"domain":"d.example"}}]}}"""), "26.1.23"))
        assertTrue(Canon.same("""{"header":{"type":"dns","domain":"d.example"}}""", back.getJSONObject("kcpSettings")))
        assertFalse(back.has("finalmask"))
    }

    private val HOP = """{"type":"udphop","settings":{"mode":"intervalLocal,intervalRemote","interval":"30","remotePorts":"20000-30000"}}"""
    private val SAL = """{"type":"salamander","settings":{"password":"OB"}}"""
    private fun hy(fm: String) = cfg("""{"network":"hysteria","security":"tls","tlsSettings":{"serverName":"h.example"},"hysteriaSettings":{"version":2,"auth":"pw"},"finalmask":$fm}""", "hysteria")

    @Test fun hysteriaHoppingPerVersion() {
        val now = hy("""{"udp":[$SAL,$HOP]}""")
        assertSame(now, CoreCompat.adaptForCore(now, "26.9.9"))
        for (v in listOf("26.3.27", "Lib v35, Xray-core v26.7.11", "26.9.8")) {
            assertTrue(v, Canon.same("""{"udp":[$SAL],"quicParams":{"brutalDown":"100 mbps","udpHop":{"ports":"20000-30000","interval":"30"}}}""",
                ss(CoreCompat.adaptForCore(hy("""{"udp":[$SAL,$HOP],"quicParams":{"brutalDown":"100 mbps"}}"""), v)).getJSONObject("finalmask")))
        }
        val old = ss(CoreCompat.adaptForCore(hy("""{"udp":[$SAL,$HOP],"quicParams":{"brutalUp":"10 mbps","brutalDown":"20 mbps"}}"""), "26.2.6"))
        assertTrue(Canon.same("""{"version":2,"auth":"pw","udphop":{"ports":"20000-30000","interval":"30"},"up":"10 mbps","down":"20 mbps"}""", old.getJSONObject("hysteriaSettings")))
        assertTrue(Canon.same("""{"udp":[$SAL]}""", old.getJSONObject("finalmask")))
        val moved = ss(CoreCompat.adaptForCore(hy("""{"udp":[$SAL],"quicParams":{"brutalUp":"50 mbps","udpHop":{"ports":"1000-2000","interval":"20"}}}"""), "26.9.30"))
        assertTrue(Canon.same("""{"udp":[$SAL,{"type":"udphop","settings":{"mode":"intervalLocal,intervalRemote","interval":"20","remotePorts":"1000-2000"}}],"quicParams":{"brutalUp":"50 mbps"}}""", moved.getJSONObject("finalmask")))
    }

    private val XDNS_OLD = """{"type":"xdns","settings":{"domains":[{"name":"t.example.com","types":[16]}],"resolvers":[{"type":"udp","settings":{"addr":"1.1.1.1:53"}},{"type":"tcp","settings":{"addr":"8.8.8.8:53"}}],"extraPoll":0}}"""
    private val XDNS_NEW = """{"type":"xdns","settings":{"domains":[{"names":["a.example","b.example"],"edns0":1232}],"resolvers":[{"addrs":["1.1.1.1","tcp://8.8.8.8","[2606:4700::1111]:5353","2606:4700::1001"]}]}}"""

    @Test fun xdnsNamesAndAddrsFrom26_10_5() {
        val c = cfg("""{"network":"xhttp","security":"tls","finalmask":{"udp":[$XDNS_OLD]}}""")
        assertTrue(CoreCompat.needsCoreVersion(c))
        for (v in listOf("26.10.10", "Lib v37, Xray-core v26.10.10", "")) {
            assertTrue(v, Canon.same("""{"udp":[{"type":"xdns","settings":{"domains":[{"types":[16],"names":["t.example.com"]}],
                "resolvers":[{"addrs":["udp://1.1.1.1:53"]},{"addrs":["tcp://8.8.8.8:53"]}],"extraPoll":0}}]}""",
                ss(CoreCompat.adaptForCore(c, v)).getJSONObject("finalmask")))
        }
        val fresh = cfg("""{"network":"xhttp","finalmask":{"udp":[$XDNS_NEW]}}""")
        assertSame(fresh, CoreCompat.adaptForCore(fresh, "26.10.10"))
    }

    @Test fun xdnsNameAndTypedResolversUpTo26_10_3() {
        for (v in listOf("26.9.30", "26.10.3")) {
            assertTrue(v, Canon.same("""{"udp":[{"type":"xdns","settings":{
                "domains":[{"name":"a.example","edns0":1232},{"name":"b.example","edns0":1232}],
                "resolvers":[{"type":"udp","settings":{"addr":"1.1.1.1:53"}},{"type":"tcp","settings":{"addr":"8.8.8.8:53"}},
                  {"type":"udp","settings":{"addr":"[2606:4700::1111]:5353"}},{"type":"udp","settings":{"addr":"[2606:4700::1001]:53"}}]}}]}""",
                ss(CoreCompat.adaptForCore(cfg("""{"network":"kcp","finalmask":{"udp":[$XDNS_NEW]}}"""), v)).getJSONObject("finalmask")))
        }
        val old = cfg("""{"network":"kcp","finalmask":{"udp":[$XDNS_OLD]}}""")
        assertSame(old, CoreCompat.adaptForCore(old, "26.9.30"))
    }

    @Test fun neverChangesItsInput() {
        val c = cfg(KCP); val before = c.toString()
        CoreCompat.adaptForCore(c, "26.9.30"); CoreCompat.adaptForCore(c, "26.3.27")
        assertEquals(before, c.toString())
        val n = outs(VLESS_NESTED, MUX); val nb = Canon.of(n)
        CoreCompat.adaptForCore(n, "26.12.15"); CoreCompat.adaptForCore(n, "25.9.1")
        assertEquals(nb, Canon.of(n))
        val f = JSONObject(FLAT_VLESS_MP); val fb = Canon.of(f)
        CoreCompat.nestOutbound(f)
        assertEquals(fb, Canon.of(f))
    }

    /* ------------------- Xray-PattN's Decoy222: each core's own grammar (DialMode.forVersion) ------------------- */

    private fun dial(v: String) = cfg("""{"network":"ws","security":"tls","wsSettings":{"path":"/"},"sockopt":{"dialMode":"$v"}}""")
    private fun dialOf(c: JSONObject): String = ss(c).getJSONObject("sockopt").getString("dialMode")

    @Test fun decoy222IsWrittenInTheGrammarOfTheCoreThatRuns() {
        // any Decoy222 asks the core's version; OOB bytes and TTLs do not
        assertTrue(CoreCompat.needsCoreVersion(dial("Decoy222.www.example.com")))
        assertTrue(CoreCompat.needsCoreVersion(dial("decoy222.anything")))
        assertFalse(CoreCompat.needsCoreVersion(dial("oob.0;ttl.1,10")))
        // 26.12.15's words on 26.12.20 (and on an unread version: the APK's, the newest)
        for (v in listOf("26.12.20", "v26.12.21", "")) {
            assertEquals(v, "Decoy222.swap.auto.www.example.com", dialOf(CoreCompat.adaptForCore(dial("Decoy222.hostname.auto.www.example.com"), v)))
            assertEquals(v, "Decoy222.strict.swap.md5.www.example.com", dialOf(CoreCompat.adaptForCore(dial("Decoy222.strict.hellostart.md5.www.example.com"), v)))
            assertEquals(v, "Decoy222.auto.www.example.com", dialOf(CoreCompat.adaptForCore(dial("Decoy222.auto-ipopt.www.example.com"), v)))
        }
        // 26.12.20's on 26.12.14–15, where they can be said there
        assertEquals("Decoy222.auto.chatgpt.com", dialOf(CoreCompat.adaptForCore(dial("Decoy222.chatgpt.com"), "26.12.15")))
        assertEquals("Decoy222.strict.clienthello.auto.www.example.com",
            dialOf(CoreCompat.adaptForCore(dial("Decoy222.strict.transmitfile.hello.www.example.com"), "26.12.14")))
        assertEquals("Decoy222.hex.auto.160301000102", dialOf(CoreCompat.adaptForCore(dial("Decoy222.hex.0x160301000102"), "26.12.15")))
        // the same object when there is nothing to write: what both read, what has no older form, a core before Decoy222
        for ((v, version) in listOf("Decoy222.auto.www.example.com" to "26.12.15", "Decoy222.chatgpt.com" to "26.12.20",
            "Decoy222.embed.www.example.com" to "26.12.15", "Decoy222.hostname.auto.www.example.com" to "26.12.15",
            "Decoy222.hostname.auto.www.example.com" to "26.11.30", "Decoy222.017.www.example.com" to "26.12.20")) {
            val c = dial(v)
            assertSame("$v on $version", c, CoreCompat.adaptForCore(c, version))
        }
        // never its input; the text form too
        val c = dial("Decoy222.hostname.auto.www.example.com"); val before = c.toString()
        CoreCompat.adaptForCore(c, "26.12.20")
        assertEquals(before, c.toString())
        assertTrue(CoreCompat.adaptForCore(before, "26.12.20").contains("Decoy222.swap.auto.www.example.com"))
        // the log says what was rewritten, and nothing when nothing was
        val notes = CoreCompat.compatNotes(c, "26.12.20")
        assertEquals(notes.toString(), 1, notes.size)
        assertTrue(notes[0], notes[0].startsWith("dialMode of proxy is sent as \"Decoy222.swap.auto.www.example.com\" (saved as \"Decoy222.hostname.auto.www.example.com\")"))
        assertTrue(CoreCompat.compatNotes(dial("Decoy222.chatgpt.com"), "26.12.20").isEmpty())
        // 26.12.25's cut: kept there (and on an unread version: the APK's, the newest), left out before it, and the log says which
        val withCut = dial("Decoy222.cut3.auto.www.example.com")
        for (v in listOf("26.12.25", "v27.1.1", "")) {
            assertSame(v, withCut, CoreCompat.adaptForCore(withCut, v))
            assertTrue(v, CoreCompat.compatNotes(withCut, v).isEmpty())
        }
        for (v in listOf("26.12.20", "26.12.22", "26.12.15")) assertEquals(v, "Decoy222.auto.www.example.com", dialOf(CoreCompat.adaptForCore(withCut, v)))
        assertEquals(listOf("dialMode of proxy is sent as \"Decoy222.auto.www.example.com\" (saved as \"Decoy222.cut3.auto.www.example.com\"): cut3 is Xray-PattN 26.12.25's and newer"),
            CoreCompat.compatNotes(withCut, "26.12.20"))
        val older = CoreCompat.compatNotes(withCut, "26.12.15")
        assertEquals(older.toString(), 1, older.size)
        assertTrue(older[0], older[0].contains("Xray-PattN 26.12.20 changed Decoy222's words"))
        // beside the server's own shape, both are written
        val nested = outs(VLESS_NESTED); first(nested).getJSONObject("streamSettings").put("sockopt", JSONObject().put("dialMode", "Decoy222.hostname.auto.www.example.com"))
        val both = first(CoreCompat.adaptForCore(nested, "26.12.20"))
        assertEquals("a.example", both.getJSONObject("settings").getString("address"))
        assertEquals("Decoy222.swap.auto.www.example.com", both.getJSONObject("streamSettings").getJSONObject("sockopt").getString("dialMode"))
    }

    /* ------------------- the outbound's own shape (v1.48.1): flat servers, settings.multiplex ------------------- */

    private val UUID = "00000000-0000-4000-8000-000000000001"
    private val VLESS_NESTED = """{"tag":"proxy","protocol":"vless","settings":{"vnext":[{"address":"a.example","port":443,
        "users":[{"id":"$UUID","encryption":"none","flow":"xtls-rprx-vision","level":0}]}]},"streamSettings":{"network":"tcp","security":"tls"}}"""
    private val MUX = """{"enabled":true,"concurrency":8,"xudpConcurrency":16,"xudpProxyUDP443":"skip"}"""
    private val FLAT_VLESS_MP = """{"tag":"proxy","protocol":"vless","settings":{"address":"a.example","port":443,"id":"$UUID","encryption":"none",
        "multiplex":{"maxInnerConns":4,"xudpMaxInnerConns":2,"xudpProxyUDP443":"allow"}},"streamSettings":{"network":"ws","security":"tls"}}"""

    /** A config whose first outbound is [outbound] (with [mux] beside it, when given), then direct. */
    private fun outs(outbound: String, mux: String? = null): JSONObject {
        val o = JSONObject(outbound)
        if (mux != null) o.put("mux", JSONObject(mux))
        return JSONObject().put("outbounds", org.json.JSONArray().put(o).put(JSONObject().put("tag", "direct").put("protocol", "freedom")))
    }
    private fun first(c: JSONObject): JSONObject = c.getJSONArray("outbounds").getJSONObject(0)

    @Test fun nestedServersAreFlatFrom25_10_15_andUnknown() {
        val c = outs(VLESS_NESTED)
        assertTrue(CoreCompat.needsCoreVersion(c))
        for (v in listOf("25.10.15", "26.11.9", "Lib v37, Xray-core v26.11.9", "26.12.15", "")) {
            val o = first(CoreCompat.adaptForCore(c, v))
            assertTrue(v, Canon.same("""{"address":"a.example","port":443,"id":"$UUID","encryption":"none","flow":"xtls-rprx-vision","level":0}""", o.getJSONObject("settings")))
            assertEquals(v, "tls", o.getJSONObject("streamSettings").getString("security"))
        }
        // older cores: the nested form, as written
        assertSame(c, CoreCompat.adaptForCore(c, "25.10.14"))
        // already flat: nothing to do on a newer core, nested again on an older one
        val flat = outs("""{"protocol":"vless","settings":{"address":"a.example","port":443,"id":"$UUID","encryption":"none"}}""")
        assertSame(flat, CoreCompat.adaptForCore(flat, "26.12.15"))
        assertTrue(Canon.same("""{"vnext":[{"address":"a.example","port":443,"users":[{"id":"$UUID","encryption":"none"}]}]}""",
            first(CoreCompat.adaptForCore(flat, "25.9.1")).getJSONObject("settings")))
    }

    @Test fun everyProtocolHasItsFlatForm() {
        val cases = listOf(
            """{"protocol":"vmess","settings":{"vnext":[{"address":"m.example","port":80,"users":[{"id":"$UUID","alterId":0,"security":"auto"}]}]}}""" to
                """{"address":"m.example","port":80,"id":"$UUID","alterId":0,"security":"auto"}""",
            """{"protocol":"trojan","settings":{"servers":[{"address":"t.example","port":443,"password":"pw","level":1}]}}""" to
                """{"address":"t.example","port":443,"password":"pw","level":1}""",
            """{"protocol":"shadowsocks","settings":{"servers":[{"address":"s.example","port":8388,"method":"aes-256-gcm","password":"pw","uot":true}]}}""" to
                """{"address":"s.example","port":8388,"method":"aes-256-gcm","password":"pw","uot":true}""",
            // SOCKS / HTTP: the server's one user, straight in settings; HTTP's headers stay where they were
            """{"protocol":"socks","settings":{"servers":[{"address":"127.0.0.1","port":1080,"users":[{"user":"u","pass":"p"}]}]}}""" to
                """{"address":"127.0.0.1","port":1080,"user":"u","pass":"p"}""",
            """{"protocol":"socks","settings":{"servers":[{"address":"127.0.0.1","port":1080}]}}""" to
                """{"address":"127.0.0.1","port":1080}""",
            """{"protocol":"http","settings":{"servers":[{"address":"h.example","port":8080,"users":[{"user":"u","pass":"p"}]}],"headers":{"X-A":"1"}}}""" to
                """{"address":"h.example","port":8080,"user":"u","pass":"p","headers":{"X-A":"1"}}"""
        )
        for ((nested, flat) in cases) {
            val c = outs(nested)
            assertTrue(nested, Canon.same(flat, first(CoreCompat.adaptForCore(c, "26.12.15")).getJSONObject("settings")))
            // and back: the record's nested form, as it was
            assertTrue(nested, Canon.same(nested, CoreCompat.nestOutbound(JSONObject(nested).put("settings", JSONObject(flat)))))
        }
        // WireGuard, freedom, Hysteria (flat already), MASQUE: not one of the six — never touched
        val wg = outs("""{"protocol":"wireguard","settings":{"secretKey":"k","peers":[{"publicKey":"p","endpoint":"203.0.113.1:51820"}]}}""")
        assertFalse(CoreCompat.needsCoreVersion(wg)); assertSame(wg, CoreCompat.adaptForCore(wg, "26.12.15"))
    }

    @Test fun onlyOneServerWithAtMostOneUserIsFlattened() {
        // no flat form for these: left as written, for the core to speak about
        for (s in listOf(
            """{"vnext":[{"address":"a.example","port":443,"users":[{"id":"$UUID"}]},{"address":"b.example","port":443,"users":[{"id":"$UUID"}]}]}""",
            """{"vnext":[{"address":"a.example","port":443,"users":[{"id":"$UUID"},{"id":"$UUID"}]}]}""",
            """{"vnext":[]}""")) {
            val c = outs("""{"protocol":"vless","settings":$s}""")
            assertSame(s, c, CoreCompat.adaptForCore(c, "26.12.15"))
        }
    }

    @Test fun muxIsSettingsMultiplexFrom26_11_24_bothNameSets() {
        for (v in listOf("26.11.24", "26.12.15", "")) {
            val o = first(CoreCompat.adaptForCore(outs(VLESS_NESTED, MUX), v))
            assertFalse(v, o.has("mux"))
            assertTrue(v, Canon.same("""{"concurrency":8,"maxInnerConns":8,"xudpConcurrency":16,"xudpMaxInnerConns":16,"xudpProxyUDP443":"skip"}""",
                o.getJSONObject("settings").getJSONObject("multiplex")))
            assertEquals(v, UUID, o.getJSONObject("settings").getString("id"))
        }
        // the official core up to 26.11.23 (the APK's until v1.51.0 was 26.11.9) still reads the outbound's mux
        for (v in listOf("26.11.23", "Lib v37, Xray-core v26.11.9")) {
            val o = first(CoreCompat.adaptForCore(outs(VLESS_NESTED, MUX), v))
            assertTrue(v, Canon.same(MUX, o.getJSONObject("mux")))
            assertFalse(v, o.getJSONObject("settings").has("multiplex"))
        }
        // an enabled mux that names nothing: the core's default 8; a negative xudp (UDP not through mux) is no XUDP pool
        assertTrue(Canon.same("""{"concurrency":8,"maxInnerConns":8}""",
            first(CoreCompat.adaptForCore(outs(VLESS_NESTED, """{"enabled":true}"""), "26.12.15")).getJSONObject("settings").getJSONObject("multiplex")))
        assertTrue(Canon.same("""{"concurrency":4,"maxInnerConns":4,"xudpConcurrency":0,"xudpMaxInnerConns":0}""",
            first(CoreCompat.adaptForCore(outs(VLESS_NESTED, """{"enabled":true,"concurrency":4,"xudpConcurrency":-1}"""), "26.12.15")).getJSONObject("settings").getJSONObject("multiplex")))
        // off (disabled, or TCP turned off): no multiplex, and the mux is gone all the same
        for (m in listOf("""{"enabled":false,"concurrency":-1}""", """{"enabled":true,"concurrency":-1}""")) {
            val o = first(CoreCompat.adaptForCore(outs(VLESS_NESTED, m), "26.12.15"))
            assertFalse(m, o.has("mux")); assertFalse(m, o.getJSONObject("settings").has("multiplex"))
        }
        // UDP alone through the mux stays a mux: TCP 0, the new core's "outside the mux" (it refuses a negative)
        assertTrue(Canon.same("""{"concurrency":0,"maxInnerConns":0,"xudpConcurrency":16,"xudpMaxInnerConns":16}""",
            first(CoreCompat.adaptForCore(outs(VLESS_NESTED, """{"enabled":true,"concurrency":-1,"xudpConcurrency":16}"""), "26.12.15")).getJSONObject("settings").getJSONObject("multiplex")))
    }

    @Test fun multiplexSurvivesARoundTripThroughAnOldCore_reuseLimitsIncluded() {
        val flat = JSONObject("""{"outbounds":[{"tag":"proxy","protocol":"vless","settings":{"address":"a.example","port":443,
            "id":"00000000-0000-0000-0000-000000000000","multiplex":{"maxInnerConns":0,"xudpMaxInnerConns":12,"maxReuseTimes":64}}}]}""")
        val old = first(CoreCompat.adaptForCore(flat, "26.11.9"))
        assertTrue(Canon.same("""{"enabled":true,"concurrency":-1,"xudpConcurrency":12,"maxReuseTimes":64}""", old.getJSONObject("mux")))
        val back = first(CoreCompat.adaptForCore(JSONObject().put("outbounds", org.json.JSONArray().put(old)), "26.12.15"))
        assertTrue(Canon.same("""{"concurrency":0,"maxInnerConns":0,"xudpConcurrency":12,"xudpMaxInnerConns":12,"maxReuseTimes":64}""",
            back.getJSONObject("settings").getJSONObject("multiplex")))
    }

    @Test fun trojanAndShadowsocksLoseMux_andTheLogSaysSo() {
        val c = outs("""{"tag":"proxy","protocol":"trojan","settings":{"servers":[{"address":"t.example","port":443,"password":"pw"}]}}""", MUX)
        val o = first(CoreCompat.adaptForCore(c, "26.12.15"))
        assertFalse(o.has("mux")); assertFalse(o.getJSONObject("settings").has("multiplex"))
        assertEquals(listOf("Mux is left off for proxy (trojan): this core 26.12.15 has Mux for VLESS and VMess only (Xray 26.11.24 and later)"),
            CoreCompat.compatNotes(c, "26.12.15"))
        assertTrue(CoreCompat.compatNotes(c, "Lib v37, Xray-core v26.11.9").isEmpty())
        assertTrue(Canon.same(MUX, first(CoreCompat.adaptForCore(c, "26.11.9")).getJSONObject("mux")))
        // VLESS keeps it (in settings): nothing to say; a mux that is off is no loss either
        assertTrue(CoreCompat.compatNotes(outs(VLESS_NESTED, MUX), "26.12.15").isEmpty())
        assertTrue(CoreCompat.compatNotes(outs("""{"protocol":"shadowsocks","settings":{}}""", """{"enabled":false}"""), "26.12.15").isEmpty())
    }

    @Test fun aMultiplexTheConfigSaysWins_andGetsBothNames_orIsTheOlderCoresMux() {
        // written by a newer client: kept, its other generation of names added; a mux beside it is dropped
        val c = outs(FLAT_VLESS_MP, MUX)
        val o = first(CoreCompat.adaptForCore(c, "26.12.15"))
        assertFalse(o.has("mux"))
        assertTrue(Canon.same("""{"maxInnerConns":4,"xudpMaxInnerConns":2,"concurrency":4,"xudpConcurrency":2,"xudpProxyUDP443":"allow"}""",
            o.getJSONObject("settings").getJSONObject("multiplex")))
        // on the official 26.11.9: its mux beside it stays; without one, the multiplex becomes the mux
        val old = first(CoreCompat.adaptForCore(outs(FLAT_VLESS_MP), "26.11.9"))
        assertFalse(old.getJSONObject("settings").has("multiplex"))
        assertTrue(Canon.same("""{"enabled":true,"concurrency":4,"xudpConcurrency":2,"xudpProxyUDP443":"allow"}""", old.getJSONObject("mux")))
        assertTrue(Canon.same(MUX, first(CoreCompat.adaptForCore(c, "26.11.9")).getJSONObject("mux")))
    }

    @Test fun aFlatServerIsKeptNested_withItsMultiplexAsTheMux() {
        val n = CoreCompat.nestOutbound(JSONObject(FLAT_VLESS_MP))
        assertTrue(Canon.same("""{"tag":"proxy","protocol":"vless","settings":{"vnext":[{"address":"a.example","port":443,"users":[{"id":"$UUID","encryption":"none"}]}]},
            "mux":{"enabled":true,"concurrency":4,"xudpConcurrency":2,"xudpProxyUDP443":"allow"},"streamSettings":{"network":"ws","security":"tls"}}""", n))
        // a nested record is the same object
        val nested = JSONObject(VLESS_NESTED)
        assertSame(nested, CoreCompat.nestOutbound(nested))
        // a multiplex that muxes nothing is dropped, no mux made of it
        val off = CoreCompat.nestOutbound(JSONObject("""{"protocol":"vmess","settings":{"address":"m.example","port":80,"id":"$UUID","multiplex":{"maxInnerConns":0}}}"""))
        assertFalse(off.has("mux")); assertFalse(off.getJSONObject("settings").has("multiplex"))
        // SOCKS without a user: no users list; anything that is no proxy server: as it is
        assertTrue(Canon.same("""{"protocol":"socks","settings":{"servers":[{"address":"127.0.0.1","port":1080}]}}""",
            CoreCompat.nestOutbound(JSONObject("""{"protocol":"socks","settings":{"address":"127.0.0.1","port":1080}}"""))))
        val masque = JSONObject("""{"protocol":"masque","settings":{"address":"m.example","port":443}}""")
        assertSame(masque, CoreCompat.nestOutbound(masque))
        // what the record keeps runs as the newer client wrote it: on PattN 26.12.15 the same flat server and multiplex (both names)
        val back = first(CoreCompat.adaptForCore(outs(n.toString()), "26.12.15"))
        assertTrue(Canon.same("""{"address":"a.example","port":443,"id":"$UUID","encryption":"none",
            "multiplex":{"concurrency":4,"maxInnerConns":4,"xudpConcurrency":2,"xudpMaxInnerConns":2,"xudpProxyUDP443":"allow"}}""", back.getJSONObject("settings")))
    }

    @Test fun aRecordOrAJsonConfigFromANewerClientIsReadNested() {
        // the store / a backup (ServerConfig.fromJson): outbound and a JSON server's helpers
        val rec = JSONObject().put("id", "s1").put("name", "n").put("protocol", "vless").put("address", "a.example").put("port", 443)
            .put("outbound", JSONObject(FLAT_VLESS_MP).apply { remove("tag") })
            .put("extraOutbounds", org.json.JSONArray().put(JSONObject("""{"tag":"hop","protocol":"trojan","settings":{"address":"t.example","port":443,"password":"pw"}}""")))
        val s = ServerConfig.fromJson(rec)
        assertEquals("a.example", s.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getString("address"))
        assertEquals(4, s.outbound.getJSONObject("mux").getInt("concurrency"))
        assertEquals("pw", s.extraOutbounds[0].getJSONObject("settings").getJSONArray("servers").getJSONObject(0).getString("password"))
        // a whole Xray JSON config whose proxy is flat (JsonImport)
        val cfg = """{"remarks":"flat","outbounds":[$FLAT_VLESS_MP,{"tag":"direct","protocol":"freedom"}]}"""
        val imported = JsonImport.importJson(cfg)?.servers?.single() ?: throw AssertionError("not imported")
        assertEquals("a.example", imported.address); assertEquals(443, imported.port)
        assertEquals(UUID, imported.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0)
            .getJSONArray("users").getJSONObject(0).getString("id"))
        assertTrue(imported.outbound.getJSONObject("mux").getBoolean("enabled"))
        // readers of the record see it: the share link (as a link, not the JSON a JSON server shares), the editor
        val asLink = imported.copy(source = "", json = null, extraOutbounds = emptyList())
        assertTrue(LinkParser.buildShareLink(asLink).startsWith("vless://$UUID@a.example:443?encryption=none"))
        assertEquals(UUID, ServerEditor.read(imported).cred)
    }
}
