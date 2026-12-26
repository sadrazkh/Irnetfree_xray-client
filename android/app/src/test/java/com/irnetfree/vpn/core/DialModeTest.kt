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
 * (patterniha/Xray-core dialmode.go parseDialMode, decoy.go Parse, as 26.12.15,
 * 26.12.20 and 26.12.25 have them — the desktop's src/renderer/dialMode.js, held
 * to the same cases as tests/dialMode.test.js), what a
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
        // Decoy222: its default method, the name lower-cased (a filter may compare it byte by byte), the words as written
        assertEquals(DialMode.Decoy(false, "hello", "auto", 0, name = "www.example.com", grammar = "both", said = DialMode.Said("", "auto", "WWW.Example.com")),
            DialMode.parse("Decoy222.auto.WWW.Example.com")?.decoy)
        assertEquals(DialMode.Decoy(true, "swap", "ttl", 17, name = "www.example.com", grammar = "both", said = DialMode.Said("fullhello", "17", "www.example.com")),
            DialMode.parse("Decoy222.strict.fullhello.17.www.example.com")?.decoy)
        for (drop in DialMode.DROPS + DialMode.OLD_DROPS) assertEquals(drop, drop, DialMode.parse("Decoy222.$drop.x.example")?.decoy?.drop)
        // every method of either grammar, in 26.12.20's words where it has one
        for (m in DialMode.METHODS - "hex") assertEquals(m, m, DialMode.parse("Decoy222.$m.auto.x.example")?.decoy?.method)
        for ((m, said) in listOf("clienthello" to "hello", "fullhello" to "swap", "hellostart" to "hellostart", "hostname" to "hostname"))
            assertEquals(m, said, DialMode.parse("Decoy222.$m.auto.x.example")?.decoy?.method)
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
            // (Decoy222.x.example and Decoy222.strict.strict.auto.x.example were refused by 26.12.15 alone:
            // 26.12.20 reads both, so they are values now — theTwoGrammars_eachAsItsCoreReadsIt)
            "Decoy222.auto" to "decoy", "Decoy222.example" to "decoy", "Decoy222.0.x.example" to "decoy", "Decoy222.256.x.example" to "decoy",
            "Decoy222.017.x.example" to "decoy", "Decoy222.+5.x.example" to "decoy", "Decoy222.-1.x.example" to "decoy", "Decoy222.auto.1.2.3.4" to "decoy",
            "Decoy222.auto.a..example" to "decoy", "Decoy222.auto.x.example." to "decoy", "Decoy222.auto.under_score.example" to "decoy",
            "Decoy222.auto.${"a".repeat(64)}.example" to "decoy", "Decoy222.hex.auto.0102030405" to "decoy", "Decoy222.hex.auto.01020304050" to "decoy",
            "Decoy222.hex.auto.0102030405zz" to "decoy", "Decoy222.hex" to "decoy", "Decoy222.hex.0x0102030405" to "decoy",
            "Decoy222.embed.md5.x.example" to "decoy", "Decoy222.embed.ipopt.x.example" to "decoy", "Decoy222.transmitfile" to "decoy",
            // 26.12.15's words 26.12.20 refuses, said where 26.12.15 does not read them either
            "Decoy222.hostname.x.example" to "decoy", "Decoy222.hellostart.x.example" to "decoy", "Decoy222.auto-ipopt.1.2.3.4" to "decoy"
        )
        for ((v, why) in cases) assertEquals(v, why, DialMode.parse(v)?.bad)
        // the editor's words for each (ServerFields.validate): the desktop table's for an option or a value, this app's for the rest
        assertEquals("edit.err.dialMode", DialMode.reasonKey("unknown"))
        assertEquals("edit.err.dialMode", DialMode.reasonKey("list"))
        assertEquals("dm.err.decoy", DialMode.reasonKey("decoy"))
        assertEquals("dm.err.alone", DialMode.reasonKey("alone"))
        assertEquals("dm.err.twice", DialMode.reasonKey("twice"))
        for (k in listOf("dm.err.decoy", "dm.err.alone", "dm.err.twice", "dm.err.tls", "dm.err.tfo", "dm.err.fragment", "dm.err.embedTls", "dm.err.embedMask")) {
            assertTrue(k, I18n.has(k))
            assertNotEquals(k, I18n.word(I18n.EN, k), I18n.word(I18n.FA, k))
        }
    }

    /* ------------------------------ Decoy222's two grammars ------------------------------ */

    private fun decoyOf(spec: String): DialMode.Decoy = DialMode.parseDecoy(spec) ?: throw AssertionError("not read: $spec")

    /** 26.12.20's decoy.Parse step for step, and 26.12.15's where 26.12.20 has no reading (the desktop's dialMode.js gives the same). */
    @Test fun theTwoGrammars_eachAsItsCoreReadsIt() {
        // the drop left out: the name holds a dot, and a word that is a method or a drop elsewhere is the name's
        for ((spec, name) in listOf("chatgpt.com" to "chatgpt.com", "hostname.com" to "hostname.com", "transmitfile.com" to "transmitfile.com",
            "hellostart.com" to "hellostart.com", "swap.localhost" to "swap.localhost", "hello.x" to "hello.x", "x.example" to "x.example",
            "strict.strict.auto.x.example" to "strict.auto.x.example", "constructor.x.com" to "constructor.x.com",
            // past int64 Go's Atoi is no number: the word is the name's
            "99999999999999999999.x.com" to "99999999999999999999.x.com")) {
            val d = decoyOf(spec)
            assertEquals(spec, "new", d.grammar)
            assertEquals(spec, "hello", d.method); assertEquals(spec, "auto", d.drop); assertEquals(spec, name, d.name)
            assertFalse(spec, d.transmitFile)
        }
        assertTrue(decoyOf("strict.strict.auto.x.example").strict)
        // transmitfile only before another word with a dot after it
        val tf = decoyOf("strict.transmitfile.swap.x.com")
        assertEquals(listOf(true, true, "swap", "auto", "x.com"), listOf(tf.strict, tf.transmitFile, tf.method, tf.drop, tf.name))
        // the new methods; embed with auto or a TTL
        assertEquals(listOf("get", "auto"), decoyOf("get.x.com").let { d: DialMode.Decoy -> listOf(d.method, d.drop) })
        assertEquals(listOf("post", "md5"), decoyOf("post.md5.x.com").let { d: DialMode.Decoy -> listOf(d.method, d.drop) })
        assertEquals(listOf("embed", "ttl", 17), decoyOf("embed.17.x.com").let { d: DialMode.Decoy -> listOf(d.method, d.drop, d.ttl) })
        for (s in listOf("get.x.com", "post.md5.x.com", "embed.x.com", "swap.x.com", "hello.x.com", "transmitfile.swap.x.com")) assertEquals(s, "new", decoyOf(s).grammar)
        // a hex decoy may start with 0x, its drop left out
        val hex = decoyOf("hex.0x160301000102")
        assertEquals(listOf("hex", "auto", "160301000102", "new"), listOf(hex.method, hex.drop, hex.hex, hex.grammar))
        assertEquals("both", decoyOf("hex.auto.160301000102").grammar)
        // 26.12.15's alone: hellostart, hostname, auto-ipopt — and a one-label name after auto-ipopt
        for ((spec, m) in listOf("hellostart.auto.x.com" to "hellostart", "hostname.md5.x.com" to "hostname", "auto-ipopt.x.com" to "hello",
            "clienthello.auto-ipopt.x.com" to "hello", "auto-ipopt.localhost" to "hello")) {
            assertEquals(spec, "old", decoyOf(spec).grammar); assertEquals(spec, m, decoyOf(spec).method)
        }
        assertEquals("auto-ipopt", decoyOf("auto-ipopt.x.com").drop)
        // both: a said drop, the old names of hello and swap
        for (s in listOf("auto.x.com", "md5.localhost", "fullhello.auto.x.com", "clienthello.17.x.com", "5.x.com", "auto.strict")) assertEquals(s, "both", decoyOf(s).grammar)
        // what neither takes
        for (s in listOf("017.x.com", "+5.x.com", "embed.md5.x.com", "embed.ipopt.x.com", "hostname.auto.1.2.3.4", "x", "auto-ipopt.1.2.3.4"))
            assertNull(s, DialMode.parseDecoy(s))
        // what each needs
        assertEquals("26.12.20", DialMode.SINCE["decoy2"])
        for (s in listOf("get.x.com", "post.x.com", "embed.x.com", "embed.9.x.com")) assertEquals(s, DialMode.SINCE_DECOY2, DialMode.decoyNeed(decoyOf(s)))
        for (s in listOf("x.com", "swap.x.com", "hex.160301000102", "hostname.auto.x.com", "auto-ipopt.x.com")) assertEquals(s, DialMode.SINCE_DECOY, DialMode.decoyNeed(decoyOf(s)))
        assertEquals(DialMode.SINCE_DECOY, DialMode.decoyNeed(null))
        // the core's own test before it parses: case aside
        assertTrue(DialMode.namesDecoy("decoy222.x")); assertFalse(DialMode.namesDecoy("oob.0")); assertFalse(DialMode.namesDecoy(null))
    }

    @Test fun forVersion_writesTheGrammarOfTheCoreThatRuns() {
        val cases = listOf(
            // a 26.12.15 value on 26.12.20: its gone words replaced
            Triple("Decoy222.hostname.auto.x.com", "26.12.20", "Decoy222.swap.auto.x.com"),
            Triple("Decoy222.hellostart.md5.x.com", "26.12.20", "Decoy222.swap.md5.x.com"),
            Triple("Decoy222.auto-ipopt.x.com", "26.12.20", "Decoy222.auto.x.com"),
            Triple("Decoy222.hostname.auto.X.Com", "26.12.20", "Decoy222.swap.auto.X.Com"),
            Triple("Decoy222.hostname.auto.x.com", "v26.12.21", "Decoy222.swap.auto.x.com"),
            // a 26.12.20 value on 26.12.14–15: its default drop said, hello / swap by their old names, transmitfile and 0x left out
            Triple("Decoy222.strict.transmitfile.hello.x.com", "26.12.14", "Decoy222.strict.clienthello.auto.x.com"),
            Triple("Decoy222.hex.0x160301000102", "26.12.15", "Decoy222.hex.auto.160301000102"),
            Triple("Decoy222.chatgpt.com", "26.12.15", "Decoy222.auto.chatgpt.com"),
            Triple("Decoy222.swap.17.x.com", "26.12.15", "Decoy222.fullhello.17.x.com"),
            Triple("Decoy222.transmitfile.x.com", "26.12.15", "Decoy222.auto.x.com"),
            Triple("Decoy222.hello.x", "26.12.15", "Decoy222.auto.hello.x"),
            // as it is: what both read, what has no form there, an unread or older version, anything not one Decoy222
            Triple("Decoy222.chatgpt.com", "26.12.20", "Decoy222.chatgpt.com"),
            Triple("Decoy222.auto.www.example.com", "26.12.15", "Decoy222.auto.www.example.com"),
            Triple("Decoy222.embed.x.com", "26.12.15", "Decoy222.embed.x.com"),
            Triple("Decoy222.get.x.com", "26.12.14", "Decoy222.get.x.com"),
            Triple("Decoy222.hostname.auto.x.com", "26.12.15", "Decoy222.hostname.auto.x.com"),
            Triple("Decoy222.hostname.auto.x.com", "", "Decoy222.hostname.auto.x.com"),
            Triple("Decoy222.hostname.auto.x.com", "26.12.13", "Decoy222.hostname.auto.x.com"),
            Triple("Decoy222.hostname.auto.x.com;oob.1", "26.12.20", "Decoy222.hostname.auto.x.com;oob.1"),
            Triple("Decoy222.017.x.com", "26.12.20", "Decoy222.017.x.com"),
            Triple("oob.0", "26.12.20", "oob.0"),
            Triple("", "26.12.20", "")
        )
        for ((v, version, want) in cases) assertEquals("$v on $version", want, DialMode.forVersion(v, version))
        assertEquals("", DialMode.forVersion(null, "26.12.20"))
        // what is written reads back in the target grammar, and means the same decoy
        for ((v, version, want) in cases) {
            if (want == v || !want.startsWith("Decoy222.")) continue
            val spec = want.substring("Decoy222.".length)
            val back = if (version.contains("26.12.1")) DialMode.parseOld(spec) else DialMode.parseNew(spec)
            assertNotNull("$want on $version", back)
            val was = decoyOf(v.substring("Decoy222.".length))
            assertEquals(want, listOf(was.strict, was.name, was.hex, was.drop.replace("auto-ipopt", "auto"), was.ttl),
                listOf(back?.strict, back?.name, back?.hex, back?.drop, back?.ttl))
        }
    }

    /** 26.12.25's cut3 / cut4: before the method, with hello or hex only; left out for an older core, which reads the word as a name. */
    @Test fun theCut_isRead_andLeftOutForAnOlderCore() {
        assertEquals(mapOf("oob" to "26.10.27", "ttl" to "26.11.30", "decoy" to "26.12.14", "decoy2" to "26.12.20", "cut" to "26.12.25"), DialMode.SINCE)
        val c4 = decoyOf("cut4.chatgpt.com")
        assertEquals(listOf<Any>(false, false, "cut4", "hello", "auto", "chatgpt.com", "new"),
            listOf<Any>(c4.strict, c4.transmitFile, c4.cut, c4.method, c4.drop, c4.name, c4.grammar))
        val c3 = decoyOf("strict.transmitfile.cut3.hex.17.160301000102")
        assertEquals(listOf<Any>(true, true, "cut3", "hex", "ttl", 17, "160301000102", "new"),
            listOf<Any>(c3.strict, c3.transmitFile, c3.cut, c3.method, c3.drop, c3.ttl, c3.hex, c3.grammar))
        val alias = decoyOf("cut3.clienthello.md5.a.example")
        assertEquals("the old names still name them", listOf("cut3", "hello", "md5"), listOf(alias.cut, alias.method, alias.drop))
        // a word needs a dot after it, only the first is the cut, and only before the method
        for ((spec, cut, name) in listOf(
            Triple("cut4.com", "", "cut4.com"), Triple("cut3.cut4.a.example", "cut3", "cut4.a.example"),
            Triple("hello.cut4.a.example", "", "cut4.a.example"), Triple("auto.cut1.a.example", "", "cut1.a.example"))) {
            val d = decoyOf(spec)
            assertEquals(spec, cut, d.cut); assertEquals(spec, name, d.name); assertEquals(spec, "hello", d.method)
        }
        for (bad in listOf("Decoy222.cut1.a.example", "Decoy222.strict.cut2.auto.a.example", "Decoy222.cut3.cut1.a.example", "Decoy222.cut4.swap.a.example",
            "Decoy222.cut4.get.a.example", "Decoy222.cut3.post.auto.a.example", "Decoy222.cut4.embed.a.example", "Decoy222.cut3.hostname.auto.a.example"))
            assertEquals(bad, "decoy", DialMode.parse(bad)?.bad)
        // the core that has it, and a version not read or before Decoy222: as it is
        for (ver in listOf("26.12.25", "26.12.26", "27.1.1", "", "26.12.13")) assertEquals(ver, "Decoy222.cut4.chatgpt.com", DialMode.forVersion("Decoy222.cut4.chatgpt.com", ver))
        // an older one: the same without the cut, in its own words
        for (ver in listOf("26.12.20", "v26.12.22", "26.12.24")) {
            assertEquals(ver, "Decoy222.chatgpt.com", DialMode.forVersion("Decoy222.cut4.chatgpt.com", ver))
            assertEquals(ver, "Decoy222.strict.transmitfile.hex.17.0x160301000102", DialMode.forVersion("Decoy222.strict.transmitfile.cut3.hex.17.0x160301000102", ver))
            // without the cut the next word would be read as strict, or as transmitfile: the method and the drop are said
            assertEquals(ver, "Decoy222.hello.auto.strict.a.example", DialMode.forVersion("Decoy222.cut4.strict.a.example", ver))
            val tf = decoyOf(DialMode.forVersion("Decoy222.cut3.transmitfile.a.example", ver).substring("Decoy222.".length))
            assertEquals(ver, "transmitfile.a.example", tf.name); assertFalse(ver, tf.transmitFile)
        }
        assertEquals("Decoy222.auto.chatgpt.com", DialMode.forVersion("Decoy222.cut4.chatgpt.com", "26.12.15"))
        assertEquals("Decoy222.hex.auto.160301000102", DialMode.forVersion("Decoy222.cut3.hex.0x160301000102", "26.12.14"))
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
        // a value in either grammar runs: 26.12.20's, and 26.12.15's alone (CoreCompat writes it in the core's own)
        for (v in listOf("Decoy222.chatgpt.com", "Decoy222.swap.17.www.example.com", "Decoy222.get.www.example.com", "Decoy222.hostname.auto.www.example.com",
            "Decoy222.auto-ipopt.www.example.com", "Decoy222.strict.transmitfile.post.md5.www.example.com")) assertNull(v, refusal(vless("a", v)))
    }

    /**
     * embed: Xray-PattN loads it anywhere and only warns where it sends no
     * decoy (transport_internet.go) — not on a hello uTLS does not make, not
     * under any TCP finalmask. Said by name instead, at the connect and in the editor.
     */
    @Test fun decoy222Embed_onlyOnAUtlsHello_andUnderNoTcpMask() {
        val embed = "Decoy222.embed.www.example.com"
        assertNull("no fingerprint is Chrome's", refusal(vless("a", embed)))
        for (fp in listOf("chrome", "firefox", "random", "randomized", "hellochrome_120", "ios")) {
            val s = vless("a", embed); stream(s).getJSONObject("tlsSettings").put("fingerprint", fp)
            assertNull(fp, refusal(s))
        }
        for (fp in listOf("hellogolang", "HelloGolang", "unsafe")) {
            val s = vless("a", embed); stream(s).getJSONObject("tlsSettings").put("fingerprint", fp)
            assertEquals(fp, Words.EN.of("plan.dmEmbedTls", "name" to "Server a"), refusal(s))
            // another method minds no fingerprint
            val swap = vless("a", "Decoy222.swap.www.example.com"); stream(swap).getJSONObject("tlsSettings").put("fingerprint", fp)
            assertNull(fp, refusal(swap))
        }
        val reality = vless("a", embed, security = "reality"); stream(reality).getJSONObject("tlsSettings").put("fingerprint", "hellogolang")
        assertNull("REALITY is uTLS whatever the TLS fingerprint says", refusal(reality))
        // any TCP finalmask, either key's spelling; a UDP one or an empty list is none
        for ((key, list) in listOf("tcp4" to "tcp4", "tcp6" to "tcp6", "tcp" to "tcp")) {
            for (fmKey in listOf("finalmask", "finalMask")) {
                val s = vless("a", embed)
                stream(s).put(fmKey, JSONObject().put(list, JSONArray().put(JSONObject().put("type", "merge"))))
                assertEquals("$fmKey.$key", Words.EN.of("plan.dmEmbedMask", "name" to "Server a"), refusal(s))
                val swap = vless("a", "Decoy222.swap.www.example.com"); stream(swap).put(fmKey, JSONObject().put(list, JSONArray().put(JSONObject().put("type", "merge"))))
                assertNull("$fmKey.$key, not embed", refusal(swap))
            }
        }
        val empty = vless("a", embed); stream(empty).put("finalmask", JSONObject().put("tcp", JSONArray()).put("udp", JSONArray().put(JSONObject().put("type", "noise"))))
        assertNull(refusal(empty))
        // a TCP fragment is said as the fragment it is
        val frag = vless("a", embed); stream(frag).put("finalmask", JSONObject().put("tcp", JSONArray().put(JSONObject().put("type", "fragment"))))
        assertEquals(Words.EN.of("plan.dmFragment", "name" to "Server a"), refusal(frag))
        // the built config's own outbound (a JSON server's freedom carries no uTLS hello of the core's)
        val fr = JSONObject().put("outbounds", JSONArray().put(JSONObject().put("tag", "direct").put("protocol", "freedom")
            .put("streamSettings", JSONObject().put("sockopt", JSONObject().put("dialMode", embed)))))
        assertEquals(Words.EN.of("plan.dmEmbedTls", "name" to "direct"), DialMode.configRefusal(fr, emptyList()))
    }

    /** The connect hands Xray-PattN its own grammar (CoreCompat, by the version of the core that runs it), and the log says so. */
    @Test fun theConnectWritesDecoy222InTheRunningCoresGrammar() {
        val s = AppSettings(blockAds = false)
        fun built(v: String, version: String, log: MutableList<String>): String {
            val c = TunnelSetup.coreConfig(EngineChoice.PATTN, ConnectionPlan.Single(vless("a", v)), s, false, emptyMap(), null, null,
                coreVersion = { _: String -> version }) { line: String -> log.add(line) }
            val outs = JSONObject(c.json).getJSONArray("outbounds")
            val proxy = (0 until outs.length()).map { i: Int -> outs.getJSONObject(i) }.first { o: JSONObject -> o.optString("tag") == "proxy" }
            return proxy.getJSONObject("streamSettings").getJSONObject("sockopt").getString("dialMode")
        }
        val log = ArrayList<String>()
        assertEquals("Decoy222.swap.auto.www.example.com", built("Decoy222.hostname.auto.www.example.com", "26.12.20", log))
        assertTrue(log.toString(), log.any { l: String -> l.contains("\"Decoy222.swap.auto.www.example.com\"") && l.contains("\"Decoy222.hostname.auto.www.example.com\"") })
        // an unread version is the bundled, newest one
        assertEquals("Decoy222.auto.www.example.com", built("Decoy222.auto-ipopt.www.example.com", "", ArrayList()))
        assertEquals("Decoy222.auto.www.example.com", built("Decoy222.www.example.com", "26.12.15", ArrayList()))
        val cut = ArrayList<String>()
        assertEquals("Decoy222.auto.www.example.com", built("Decoy222.cut3.auto.www.example.com", "26.12.22", cut))
        assertTrue(cut.toString(), cut.any { l: String -> l.contains("cut3 is Xray-PattN 26.12.25's and newer") })
        assertEquals("Decoy222.cut3.auto.www.example.com", built("Decoy222.cut3.auto.www.example.com", "26.12.25", ArrayList()))
        val quiet = ArrayList<String>()
        assertEquals("Decoy222.www.example.com", built("Decoy222.www.example.com", "26.12.20", quiet))
        assertTrue(quiet.toString(), quiet.none { l: String -> l.contains("Decoy222") })
        // the record keeps what was written
        val rec = vless("a", "Decoy222.hostname.auto.www.example.com")
        TunnelSetup.coreConfig(EngineChoice.PATTN, ConnectionPlan.Single(rec), s, false, emptyMap(), null, null, coreVersion = { _: String -> "26.12.20" }) { _: String -> }
        assertEquals("Decoy222.hostname.auto.www.example.com", sockopt(rec).getString("dialMode"))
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
            DialMode.Problem("embedTls"), DialMode.Problem("embedMask"),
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
        // either grammar is saved as written
        for (v in listOf("Decoy222.chatgpt.com", "Decoy222.hostname.auto.www.example.com", "Decoy222.transmitfile.embed.9.www.example.com", "Decoy222.cut3.md5.www.example.com"))
            assertNull(v, why("dialMode" to v))
        assertEquals("dm.err.decoy", why("dialMode" to "Decoy222.cut3.swap.www.example.com"))
        assertEquals("dm.err.decoy", why("dialMode" to "Decoy222.embed.md5.www.example.com"))
        // embed: a uTLS hello (REALITY, or a TLS fingerprint that is not Go's own or none), and no TCP finalmask
        val embed = "Decoy222.embed.www.example.com"
        assertNull(why("dialMode" to embed))
        assertNull(why("dialMode" to embed, "fp" to ""))
        for (fp in listOf("hellogolang", "unsafe", " HelloGolang ")) assertEquals(fp, "dm.err.embedTls", why("dialMode" to embed, "fp" to fp))
        assertNull(why("dialMode" to embed, "fp" to "hellogolang", "security" to "reality"))
        assertNull(why("dialMode" to "Decoy222.swap.www.example.com", "fp" to "hellogolang"))
        for (k in listOf("tcp", "tcp4", "tcp6"))
            assertEquals(k, "dm.err.embedMask", why("dialMode" to embed, "finalMask" to """{"$k":[{"type":"merge","settings":{"maxBytes":16384}}]}"""))
        assertNull(why("dialMode" to embed, "finalMask" to """{"udp":[{"type":"noise"}]}"""))
        assertNull(why("dialMode" to "Decoy222.swap.www.example.com", "finalMask" to """{"tcp4":[{"type":"merge"}]}"""))
        assertEquals("dm.err.fragment", why("dialMode" to embed, "finalMask" to """{"tcp":[{"type":"fragment"}]}"""))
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
