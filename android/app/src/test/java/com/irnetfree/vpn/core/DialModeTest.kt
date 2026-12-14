package com.irnetfree.vpn.core

import com.irnetfree.vpn.vpn.TunnelSetup
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Xray-PattN's dialMode on the phone (DialMode.kt): the core's grammar
 * (patterniha/Xray-core v26.12.15 dialmode.go parseDialMode, decoy.go Parse —
 * the desktop's src/renderer/dialMode.js and tests/dialMode.test.js), what a
 * Decoy222 is refused beside, by name and in the app's language, and PattNG's
 * link keys (dialMode, tut, cp, esr).
 */
class DialModeTest {
    private val uuid = "00000000-0000-4000-8000-000000000001"
    private val decoy = "Decoy222.auto.www.example.com"

    /** A VLESS server over [network] with [security] (TLS settings either way), with [dialMode] in its sockopt when given. */
    private fun vless(id: String, dialMode: String?, network: String = "ws", security: String = "tls"): ServerConfig {
        val ss = JSONObject().put("network", network).put("security", security)
            .put("tlsSettings", JSONObject().put("serverName", "$id.example.com"))
        if (network == "ws") ss.put("wsSettings", JSONObject().put("path", "/ws"))
        if (dialMode != null) ss.put("sockopt", JSONObject().put("dialMode", dialMode))
        val ob = JSONObject().put("protocol", "vless")
            .put("settings", JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", "$id.example.com").put("port", 443)
                .put("users", JSONArray().put(JSONObject().put("id", uuid).put("encryption", "none"))))))
            .put("streamSettings", ss)
        return ServerConfig(id, "Server $id", "vless", "$id.example.com", 443, ob)
    }
    private fun stream(s: ServerConfig): JSONObject = s.outbound.getJSONObject("streamSettings")
    private fun sockopt(s: ServerConfig): JSONObject = stream(s).optJSONObject("sockopt") ?: JSONObject().also { x: JSONObject -> stream(s).put("sockopt", x) }
    private fun refusal(s: ServerConfig): String? = DialMode.planRefusal(ConnectionPlan.Single(s))

    /* ------------------------------ the core's grammar ------------------------------ */

    @Test fun theCoresGrammar_whatItTakes() {
        val p = DialMode.parse("oob.0,_,12;ttl4.1,10;ttl6._,8") ?: throw AssertionError("not read")
        assertNull(p.bad)
        assertEquals(listOf(DialMode.Steps("", listOf(0, null, 12))), p.oob)
        assertEquals(listOf(DialMode.Steps("4", listOf(1, 10)), DialMode.Steps("6", listOf(null, 8))), p.ttl)
        assertNull(p.decoy)
        assertEquals(listOf("oob", "ttl"), DialMode.families(p))
        assertNull(DialMode.parse("")); assertNull(DialMode.parse("   ")); assertNull(DialMode.parse(null))
        // strconv.Atoi takes a sign: "+5" is 5, as the core reads it
        assertEquals(listOf(DialMode.Steps("", listOf(5))), DialMode.parse("oob.+5")?.oob)
        // Decoy222: its default method, the name lower-cased (a filter may compare it byte by byte)
        assertEquals(DialMode.Decoy(false, "clienthello", "auto", 0, name = "www.example.com"), DialMode.parse("Decoy222.auto.WWW.Example.com")?.decoy)
        assertEquals(DialMode.Decoy(true, "fullhello", "ttl", 17, name = "www.example.com"), DialMode.parse("Decoy222.strict.fullhello.17.www.example.com")?.decoy)
        for (drop in DialMode.DROPS) assertEquals(drop, drop, DialMode.parse("Decoy222.$drop.x.example")?.decoy?.drop)
        for (m in DialMode.METHODS.dropLast(1)) assertEquals(m, m, DialMode.parse("Decoy222.$m.auto.x.example")?.decoy?.method)
        assertEquals(255, DialMode.parse("Decoy222.255.x.example")?.decoy?.ttl)
        assertEquals("010203040506", DialMode.parse("Decoy222.hex.auto.010203040506")?.decoy?.hex)
        assertEquals("a1b2c3d4e5f6", DialMode.parse("Decoy222.hex.md5.A1B2C3D4E5F6")?.decoy?.hex)
        // after the drop everything is the name: one label is a name too
        assertEquals("strict", DialMode.parse("Decoy222.auto.strict")?.decoy?.name)
        assertEquals(listOf("decoy"), DialMode.families(DialMode.parse(decoy)))
        // PattNG's presets (the desktop table's, generated into Android's) are all values the core takes
        val presets = ServerFields.field("dialMode")?.presets ?: emptyList()
        assertEquals(4, presets.size)
        for (pr in presets) assertNull(pr.value, DialMode.parse(pr.value)?.bad)
    }

    @Test fun theCoresGrammar_whatItRefuses_andWhy() {
        val cases = linkedMapOf(
            "fake.1" to "unknown", "oob" to "unknown", "oob.0;" to "unknown", "OOB.0" to "unknown", "oob5.1" to "unknown",
            // the core's prefix is case-sensitive: this is no Decoy222 to it
            "decoy222.auto.x.example" to "unknown",
            "oob.256" to "list", "ttl.0" to "list", "oob.-1" to "list", "oob.0,,1" to "list", "oob." to "list", "ttl.0x1" to "list", "oob.0, 32" to "list",
            "oob.0;oob.1" to "twice", "oob.0;oob4.1" to "twice", "ttl6.1;ttl.2" to "twice", "$decoy;$decoy" to "twice",
            "$decoy;ttl.1" to "alone", "oob.0;$decoy" to "alone",
            "Decoy222.auto" to "decoy", "Decoy222.x.example" to "decoy", "Decoy222.0.x.example" to "decoy", "Decoy222.256.x.example" to "decoy",
            "Decoy222.017.x.example" to "decoy", "Decoy222.+5.x.example" to "decoy", "Decoy222.auto.1.2.3.4" to "decoy",
            "Decoy222.auto.a..example" to "decoy", "Decoy222.auto.x.example." to "decoy", "Decoy222.auto.under_score.example" to "decoy",
            "Decoy222.auto.${"a".repeat(64)}.example" to "decoy", "Decoy222.hex.auto.0102030405" to "decoy", "Decoy222.hex.auto.01020304050" to "decoy",
            "Decoy222.hex.auto.0102030405zz" to "decoy", "Decoy222.strict.strict.auto.x.example" to "decoy"
        )
        for ((v, why) in cases) assertEquals(v, why, DialMode.parse(v)?.bad)
        // the editor's words for each (ServerFields.validate): the desktop table's for an option or a value, this app's for the rest
        assertEquals("edit.err.dialMode", DialMode.reasonKey("unknown"))
        assertEquals("edit.err.dialMode", DialMode.reasonKey("list"))
        assertEquals("dm.err.decoy", DialMode.reasonKey("decoy"))
        assertEquals("dm.err.alone", DialMode.reasonKey("alone"))
        assertEquals("dm.err.twice", DialMode.reasonKey("twice"))
        for (k in listOf("dm.err.decoy", "dm.err.alone", "dm.err.twice", "dm.err.tls", "dm.err.tfo", "dm.err.fragment")) {
            assertTrue(k, I18n.has(k))
            assertNotEquals(k, I18n.word(I18n.EN, k), I18n.word(I18n.FA, k))
        }
    }

    /* ------------------------------ Decoy222 at the connect ------------------------------ */

    @Test fun decoy222_onItsOwnTlsHelloOverTcp_runsOnPattn() {
        for (net in listOf("tcp", "ws", "grpc", "httpupgrade", "xhttp")) assertNull(net, refusal(vless("a", decoy, net)))
        assertNull(refusal(vless("a", decoy, security = "reality")))
        // OOB bytes or TTLs ask nothing of the rest
        val ttl = vless("t", "ttl.10"); sockopt(ttl).put("tcpFastOpen", true)
        assertNull(refusal(ttl))
        // and every dialMode runs on Xray-PattN, whatever core the record names but sing-box
        assertEquals(EngineChoice.PATTN, EngineChoice.chooseEngine(ConnectionPlan.Single(vless("a", decoy))))
        assertEquals(EngineChoice.PATTN, EngineChoice.chooseEngine(ConnectionPlan.Single(vless("t", "ttl.10").copy(engine = EngineChoice.XRAY))))
        assertTrue(EngineChoice.needsPattn(vless("a", decoy)))
    }

    @Test fun decoy222_besideWhatItCannotWorkWith_isRefusedByName() {
        val tfo = vless("a", decoy); sockopt(tfo).put("tcpFastOpen", true)
        assertEquals(Words.EN.of("plan.dmTfo", "name" to "Server a"), refusal(tfo))
        val tfoN = vless("a", decoy); sockopt(tfoN).put("tcpFastOpen", 256)
        assertEquals(Words.EN.of("plan.dmTfo", "name" to "Server a"), refusal(tfoN))
        val mptcp = vless("a", decoy); sockopt(mptcp).put("tcpMptcp", true)
        assertEquals(Words.EN.of("plan.dmTfo", "name" to "Server a"), refusal(mptcp))
        val frag = vless("a", decoy); frag.outbound.put("_fragment", "tlshello,100-200,10-20")
        assertEquals(Words.EN.of("plan.dmFragment", "name" to "Server a"), refusal(frag))
        val fm = vless("a", decoy); stream(fm).put("finalmask", JSONObject().put("tcp", JSONArray().put(JSONObject().put("type", "fragment"))))
        assertEquals(Words.EN.of("plan.dmFragment", "name" to "Server a"), refusal(fm))
        val udpOnly = vless("a", decoy); stream(udpOnly).put("finalmask", JSONObject().put("udp", JSONArray().put(JSONObject().put("type", "noise"))))
        assertNull("a UDP mask cuts no hello", refusal(udpOnly))
        val noise = vless("a", decoy); noise.outbound.put("_noise", "rand:50-100:0")
        assertEquals(Words.EN.of("plan.dmNoise", "name" to "Server a"), refusal(noise))
        for (s in listOf(vless("a", decoy, security = "none"), vless("a", decoy, network = "kcp")))
            assertEquals(Words.EN.of("plan.dmTls", "name" to "Server a"), refusal(s))
        val h3 = vless("a", decoy, network = "xhttp"); stream(h3).getJSONObject("tlsSettings").put("alpn", JSONArray().put("h3"))
        assertEquals(Words.EN.of("plan.dmTls", "name" to "Server a"), refusal(h3))
        val h2h3 = vless("a", decoy, network = "xhttp"); stream(h2h3).getJSONObject("tlsSettings").put("alpn", JSONArray().put("h2").put("h3"))
        assertNull(refusal(h2h3))
        // a value the core refuses, whatever it names
        assertEquals(Words.EN.of("plan.dmList", "name" to "Server a", "value" to "oob.300"), refusal(vless("a", "oob.300")))
        assertEquals(Words.EN.of("plan.dmAlone", "name" to "Server a", "value" to "$decoy;oob.0"), refusal(vless("a", "$decoy;oob.0")))
        assertEquals(Words.EN.of("plan.dmUnknown", "name" to "Server a", "value" to "fake.1"), refusal(vless("a", " fake.1 ")))
        // a group's member, by its own name
        val bad = vless("m", decoy); sockopt(bad).put("tcpMptcp", true)
        val byId = mapOf("o" to vless("o", null), "m" to bad)
        val grp = Groups.groupRecord(GroupConfig("grp-1", "G", members = listOf(GroupMember("o"), GroupMember("m"))), byId) ?: throw AssertionError("no group")
        assertEquals(Words.EN.of("plan.dmTfo", "name" to "Server m"), refusal(grp))
        // a JSON server's helper is the record's
        val helper = JSONObject(vless("h", "oob.999").outbound.toString()).put("tag", "hop")
        val json = vless("j", null).copy(source = JsonImport.SOURCE, json = JSONObject(), extraOutbounds = listOf(helper))
        assertEquals(Words.EN.of("plan.dmList", "name" to "Server j", "value" to "oob.999"), refusal(json))
    }

    @Test fun inAChainOnlyTheFirstHopMayCarryIt_readOffTheBuiltConfig() {
        val s = AppSettings(blockAds = false)
        val first = ConnectionPlan.Chain("c", listOf(vless("a", decoy), vless("b", null)))
        assertNull(DialMode.planRefusal(first))
        assertNull(DialMode.configRefusal(ConfigBuilder.build(first, s), TunnelSetup.planTargets(first)))
        val late = ConnectionPlan.Chain("c", listOf(vless("a", null), vless("b", decoy)))
        assertNull("the record alone is fine", DialMode.planRefusal(late))
        val why = DialMode.configRefusal(ConfigBuilder.build(late, s), TunnelSetup.planTargets(late))
        assertNotNull(why)
        assertTrue(why, (why ?: "").startsWith("\"Server b\": Decoy222 works only on the outbound that dials the server itself, and here it dials through another ("))
        // the connect refuses it so, on every Xray-format core
        for (e in listOf(EngineChoice.PATTN, EngineChoice.XRAY)) {
            try {
                TunnelSetup.coreConfig(e, late, s, false, emptyMap(), null, null) { _: String -> }
                fail("built: $e")
            } catch (x: IllegalStateException) { assertEquals(why, x.message) }
        }
        val tfo = vless("a", decoy); sockopt(tfo).put("tcpFastOpen", true)
        try {
            TunnelSetup.coreConfig(EngineChoice.PATTN, ConnectionPlan.Single(tfo), s, false, emptyMap(), null, null) { _: String -> }
            fail("built with TFO")
        } catch (x: IllegalStateException) { assertEquals(Words.EN.of("plan.dmTfo", "name" to "Server a"), x.message) }
        // alone it builds, its dialMode where the core reads it
        val alone = TunnelSetup.coreConfig(EngineChoice.PATTN, ConnectionPlan.Single(vless("a", decoy)), s, false, emptyMap(), null, null) { _: String -> }
        val outs = JSONObject(alone.json).getJSONArray("outbounds")
        val proxy = (0 until outs.length()).map { i: Int -> outs.getJSONObject(i) }.first { o: JSONObject -> o.optString("tag") == "proxy" }
        assertEquals(decoy, proxy.getJSONObject("streamSettings").getJSONObject("sockopt").getString("dialMode"))
        assertFalse(proxy.getJSONObject("streamSettings").getJSONObject("sockopt").has("dialerProxy"))
    }

    @Test fun theAppsOwnHelloCutNeverTouchesADialModeOutbound() {
        val o = vless("a", decoy).outbound
        assertFalse(HelloCut.takesCut(o))
        assertTrue(HelloCut.takesCut(vless("a", null).outbound))
        val c = ConfigBuilder.build(ConnectionPlan.Single(vless("a", decoy)), AppSettings(blockAds = false), cutHello = true)
        val outs = c.getJSONArray("outbounds")
        val proxy = (0 until outs.length()).map { i: Int -> outs.getJSONObject(i) }.first { x: JSONObject -> x.optString("tag") == "proxy" }
        assertFalse("no fragment dialer under a Decoy222", proxy.getJSONObject("streamSettings").getJSONObject("sockopt").has("dialerProxy"))
        assertNull(DialMode.configRefusal(c, listOf(vless("a", decoy))))
    }

    @Test fun theRefusalsAreSaidInTheAppsLanguage() {
        val fa = Words { key: String, pairs: Array<out Pair<String, Any?>> -> I18n.fill(I18n.word(I18n.FA, key), pairs, false) }
        val problems = listOf(DialMode.Problem("tfo"), DialMode.Problem("fragment"), DialMode.Problem("noise"), DialMode.Problem("tls"),
            DialMode.Problem("dialer", "proxy-h0"), DialMode.Problem("syntax", "oob.300", "list"), DialMode.Problem("syntax", "fake.1", "unknown"),
            DialMode.Problem("syntax", "Decoy222.auto", "decoy"), DialMode.Problem("syntax", "ttl.1;ttl4.1", "twice"),
            DialMode.Problem("syntax", "$decoy;oob.0", "alone"))
        for (pr in problems) {
            val en = DialMode.error("My server", pr)
            assertEquals(pr.why, en, PlanWords.shown(en, Words.EN))
            val said = PlanWords.shown(en, fa)
            assertNotEquals(pr.why, en, said)
            assertTrue(said, said.contains("«My server»"))
            assertEquals(pr.why, DialMode.error("My server", pr, fa), said)
        }
    }

    /* ------------------------------ the editor ------------------------------ */

    @Test fun theEditorSaysItBeforeASave() {
        fun draft(vararg kv: Pair<String, String>): MutableMap<String, String> = ServerEditor.newDraft("vless").also { d: MutableMap<String, String> ->
            d["address"] = "a.example.com"; d["uuid"] = uuid; d["network"] = "ws"; d["security"] = "tls"; d["dialMode"] = decoy
            for ((k, v) in kv) d[k] = v
        }
        assertNull(ServerEditor.problem("vless", draft(), true, false))
        assertNull(ServerEditor.problem("vless", draft("security" to "reality"), true, false))
        fun why(vararg kv: Pair<String, String>): String? = ServerEditor.problem("vless", draft(*kv), true, false)?.third
        assertEquals("dm.err.tfo", why("tcpFastOpen" to "true"))
        assertEquals("dm.err.tfo", why("tcpMptcp" to "true"))
        assertEquals("dm.err.tls", why("security" to "none"))
        assertEquals("dm.err.tls", why("network" to "kcp"))
        assertEquals("dm.err.tls", why("network" to "xhttp", "alpn" to "h3"))
        assertNull(why("network" to "xhttp", "alpn" to "h2,h3"))
        assertEquals("dm.err.fragment", why("fragment" to "tlshello,100-200,10-20"))
        assertEquals("dm.err.fragment", why("noise" to "rand:50-100:0"))
        assertEquals("dm.err.fragment", why("finalMask" to """{"tcp":[{"type":"fragment","settings":{"packets":"tlshello"}}]}"""))
        assertNull(why("finalMask" to """{"udp":[{"type":"noise"}]}"""))
        // it names the field and its tab; TTLs and OOB bytes ask none of this
        assertEquals(Triple("dialMode", "advanced", "dm.err.tfo"), ServerEditor.problem("vless", draft("tcpFastOpen" to "true"), true, false))
        assertNull(why("dialMode" to "ttl.10", "tcpFastOpen" to "true"))
        assertEquals("dm.err.alone", why("dialMode" to "$decoy;ttl.1"))
        // TCP user timeout: the core's int32
        val tut = ServerFields.field("tcpUserTimeout") ?: throw AssertionError("no tcpUserTimeout field")
        assertNull(ServerFields.validate(tut, "2147483647"))
        assertEquals("edit.err.number", ServerFields.validate(tut, "2147483648"))
        assertEquals("edit.err.number", ServerFields.validate(tut, "99999999999999999999"))
    }

    /* ------------------------------ PattNG's link keys ------------------------------ */

    @Test fun pattngsLinkKeys_readIntoTheServer_andWrittenBack() {
        val link = "vless://$uuid@d.example.com:443?encryption=none&type=ws&path=%2Fws&host=d.example.com&security=tls&sni=d.example.com&fp=chrome" +
            "&dialMode=Decoy222.auto.www.example.com&tut=10000&cp=X25519MLKEM768%2CX25519&esr=1#D"
        val s = LinkParser.parseLink(link)
        val st = stream(s)
        assertEquals(decoy, st.getJSONObject("sockopt").getString("dialMode"))
        assertEquals(10000, st.getJSONObject("sockopt").getInt("tcpUserTimeout"))
        assertEquals(listOf("X25519MLKEM768", "X25519"), LinkParser.curveList(st.getJSONObject("tlsSettings").opt("curvePreferences")))
        assertTrue(st.getJSONObject("tlsSettings").getJSONArray("curvePreferences").length() == 2)
        assertTrue(st.getJSONObject("tlsSettings").getBoolean("enableSessionResumption"))
        assertTrue(LinkParser.unreadLinkKeys(link).isEmpty())
        // the share link carries them, and reads back the same server
        val back = LinkParser.buildShareLink(s)
        for (k in listOf("dialMode=", "tut=10000", "cp=", "esr=1")) assertTrue("$k in $back", back.contains(k))
        assertEquals(Canon.of(s.outbound), Canon.of(LinkParser.parseLink(back).outbound))
        // a list of options, `;` and `,` escaped in the link and back
        val many = LinkParser.parseLink("trojan://pw@t.example.com:443?security=tls&sni=t.example.com&dialMode=oob.0%3Bttl.1%2C10#T")
        assertEquals("oob.0;ttl.1,10", stream(many).getJSONObject("sockopt").getString("dialMode"))
        assertEquals("oob.0;ttl.1,10", stream(LinkParser.parseLink(LinkParser.buildShareLink(many))).getJSONObject("sockopt").getString("dialMode"))
        // cp as a JSON array; esr=true; a server without them writes none
        val arr = LinkParser.parseLink("vless://$uuid@d.example.com:443?security=tls&sni=d.example.com&cp=%5B%22X25519%22%5D&esr=true#A")
        assertEquals(listOf("X25519"), LinkParser.curveList(stream(arr).getJSONObject("tlsSettings").opt("curvePreferences")))
        assertTrue(stream(arr).getJSONObject("tlsSettings").getBoolean("enableSessionResumption"))
        val plain = LinkParser.buildShareLink(LinkParser.parseLink("vless://$uuid@d.example.com:443?security=tls&sni=d.example.com#P"))
        assertFalse(plain, Regex("[?&](dialMode|tut|cp|esr)=").containsMatchIn(plain))
    }

    @Test fun pattngsLinkKeys_whatIsLeftOut() {
        fun so(link: String): JSONObject? = stream(LinkParser.parseLink(link)).optJSONObject("sockopt")
        // tut: a positive whole number the core's int32 holds, on a TCP transport
        for (bad in listOf("0", "-5", "abc", "2147483648", "99999999999", "1.5", ""))
            assertNull(bad, so("vless://$uuid@d.example.com:443?security=tls&sni=d.example.com&tut=$bad#X")?.opt("tcpUserTimeout"))
        assertEquals(2147483647, so("vless://$uuid@d.example.com:443?security=tls&sni=d.example.com&tut=2147483647#X")?.getInt("tcpUserTimeout"))
        assertNull("mKCP is UDP", so("vless://$uuid@d.example.com:443?type=kcp&security=none&tut=5000#K")?.opt("tcpUserTimeout"))
        // cp / esr only on a TLS stream: REALITY has neither
        val r = stream(LinkParser.parseLink("vless://$uuid@d.example.com:443?security=reality&sni=d.example.com&pbk=k&sid=1&cp=X25519&esr=1&dialMode=ttl.10#R"))
        assertFalse(r.has("tlsSettings"))
        assertEquals("ttl.10", r.getJSONObject("sockopt").getString("dialMode"))
        assertFalse(LinkParser.parseLink("vless://$uuid@d.example.com:443?security=tls&sni=d.example.com&esr=0#E").outbound
            .getJSONObject("streamSettings").getJSONObject("tlsSettings").has("enableSessionResumption"))
    }

    @Test fun pattngsLinkKeys_inVmessJsonAndShadowsocks() {
        val v = JSONObject().put("v", "2").put("ps", "V").put("add", "v.example.com").put("port", "443").put("id", uuid).put("aid", "0")
            .put("scy", "auto").put("net", "ws").put("type", "none").put("host", "v.example.com").put("path", "/v").put("tls", "tls")
            .put("sni", "v.example.com").put("dialMode", "ttl.10").put("tut", 5000).put("cp", JSONArray().put("X25519")).put("esr", true)
        val vm = stream(LinkParser.vmessFromJson(v, "vmess://x"))
        assertEquals("ttl.10", vm.getJSONObject("sockopt").getString("dialMode"))
        assertEquals(5000, vm.getJSONObject("sockopt").getInt("tcpUserTimeout"))
        assertEquals(listOf("X25519"), LinkParser.curveList(vm.getJSONObject("tlsSettings").opt("curvePreferences")))
        assertTrue(vm.getJSONObject("tlsSettings").getBoolean("enableSessionResumption"))
        // Shadowsocks: beside the transport its link asks for
        val ss = stream(LinkParser.parseLink("ss://aes-256-gcm:pw@s.example.com:8388/?dialMode=oob.0&tut=3000#S"))
        assertEquals("oob.0", ss.getJSONObject("sockopt").getString("dialMode"))
        assertEquals(3000, ss.getJSONObject("sockopt").getInt("tcpUserTimeout"))
    }
}
