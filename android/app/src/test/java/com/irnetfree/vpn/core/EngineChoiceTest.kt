package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * EngineChoice against the desktop's own pins (tests/engineChoice.test.js),
 * assertion for assertion — the two clients must send the same plan to the same
 * core, or a chain the owner built on Windows runs on a different core on the
 * phone and fails where the desktop works.
 */
class EngineChoiceTest {
    private fun s(id: String, engine: String? = null) = ServerConfig(
        id = id, name = id, protocol = "vless", address = "x.example", port = 443,
        outbound = JSONObject().put("protocol", "vless"), engine = engine
    )

    private val a = s("a")
    private val b = s("b")
    private val p = s("p", "xray-pattn")
    private val sb = s("sb", "sing-box")
    private val byId = mapOf("a" to a, "b" to b, "p" to p, "sb" to sb)
    private val chains = mapOf("c1" to listOf(a, p), "c2" to listOf(a, b))

    private fun rule(target: String) = RouteRule("domain", "example.com", target)
    private fun entry(target: String) = PoolEntry("e-$target", target, target, 10810, 10811, true)

    @Test fun singleTakesTheServersOwnEngineElseTheDefault() {
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(p)))
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(sb)))
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Single(a)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(a), "xray-pattn"))
    }

    /** sing-box has no Decoy222 and would dial without it, saying nothing: such a server runs, and is measured, on Xray-PattN. */
    @Test fun aDecoy222NeverRunsOnSingbox() {
        fun dial(dialMode: String, protocol: String = "vless"): ServerConfig = ServerConfig(
            id = "d", name = "d", protocol = protocol, address = "d.example", port = 443, engine = "sing-box",
            outbound = JSONObject().put("protocol", protocol).put("streamSettings", JSONObject().put("network", "ws").put("security", "tls")
                .put("sockopt", JSONObject().put("dialMode", dialMode))))
        val d = dial("Decoy222.auto.www.example.com")
        assertTrue(EngineChoice.carriesDecoy(d))
        assertFalse(EngineChoice.carriesDecoy(sb))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(d)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(d.copy(engine = null)), "sing-box"))
        assertEquals("xray-pattn", EngineChoice.testEngineFor(d))
        // on either Xray-format core's record it is PattN as well, never the official core
        assertEquals("xray-pattn", EngineChoice.testEngineFor(d.copy(engine = "xray")))
        // OOB bytes stay with the core asked for, as on the desktop; TUIC has no other core
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(dial("oob.0"))))
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(dial("Decoy222.auto.www.example.com", "tuic"))))
    }

    @Test fun chainRunsOnPattnIfAnyHopWantsIt() {
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, b))))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, p))))
        // sing-box is a single-config engine: it has no chain translator, so a
        // chain with a sing-box hop still runs on the Xray-format core.
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, sb))))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, b)), "xray-pattn"))
    }

    @Test fun poolAndAdvancedLookThroughTheirTargets() {
        assertEquals("xray", EngineChoice.chooseEngine(
            ConnectionPlan.Pool(listOf(entry("a"), entry("chain:c2")), "a", byId, chains)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(
            ConnectionPlan.Pool(listOf(entry("chain:c1")), "chain:c1", byId, chains)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(
            ConnectionPlan.Advanced(listOf(rule("direct"), rule("a")), "p", byId, chains)))
        assertEquals("xray", EngineChoice.chooseEngine(
            ConnectionPlan.Advanced(listOf(rule("block")), "direct", byId, chains)))
    }

    @Test fun planServersListsEveryServerAPlanCanDial() {
        val ids = EngineChoice.planServers(
            ConnectionPlan.Advanced(listOf(rule("a")), "chain:c1", byId, chains)
        ).map { it.id }
        assertEquals(listOf("a", "a", "p"), ids)
    }

    /** A server whose outbound has [st] for its streamSettings (the phone's own rule: the desktop decides it at connect, xrayManager). */
    private fun withStream(id: String, st: JSONObject, engine: String? = null, protocol: String = "vless") = ServerConfig(
        id = id, name = id, protocol = protocol, address = "x.example", port = 443,
        outbound = JSONObject().put("protocol", protocol).put("streamSettings", st), engine = engine
    )
    private fun dial(v: String): JSONObject = JSONObject().put("network", "ws").put("sockopt", JSONObject().put("dialMode", v).put("tcpFastOpen", true))
    private fun tcpMask(type: String): JSONObject = JSONObject().put("finalmask", JSONObject().put("tcp", JSONArray().put(JSONObject().put("type", "fragment")).put(JSONObject().put("type", type))))

    /**
     * Changed on purpose (O3, KI-070, 2026-12-03). This test was
     * `…_unlessTheServerNamesACoreOfItsOwn` and pinned a record's own core
     * winning over its dialMode / merge mask, and a chain hop's or a MASQUE
     * server's mask staying on the official core — the opposite of the
     * desktop, whose connect runs any such config on Xray-PattN whatever
     * Xray-format core was asked (xrayManager.validateWithFallback,
     * pattnOobNeeds over every outbound): the official core dials without the
     * bytes the server expects, "Connected" and nothing passes. Only a record
     * that names sing-box keeps it, as on the desktop.
     */
    @Test fun dialModeOrTheMergeMask_runOnTheBundledPattn_whateverXrayCoreWasAsked() {
        val oob = withStream("oob", dial("oob.0"))
        val merge = withStream("merge", tcpMask("merge"))
        assertTrue(EngineChoice.needsPattn(oob))
        assertTrue(EngineChoice.needsPattn(merge))
        for (none in listOf(a, withStream("e", dial("")), withStream("b", dial("  ")), withStream("f", tcpMask("fragment")),
            withStream("u", JSONObject().put("finalmask", JSONObject().put("udp", JSONArray().put(JSONObject().put("type", "merge"))))),
            // a dialMode that is not text is none (pattnOobNeeds: `typeof dialMode === 'string'`)
            withStream("n", JSONObject().put("sockopt", JSONObject().put("dialMode", 5))))) {
            assertFalse(none.id, EngineChoice.needsPattn(none))
        }
        assertFalse(EngineChoice.needsPattn(null))
        // alone: PattN, whatever Settings → Default core says
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(oob)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(merge)))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(oob), "xray-pattn"))
        // a record that names the official core: PattN all the same (it used to keep "xray")
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(withStream("o1", dial("oob.0"), "xray"))))
        // sing-box asked for stays sing-box: the desktop moves a config to PattN only from an Xray-format core
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(withStream("o2", dial("oob.0"), "sing-box"))))
        // MASQUE runs on an Xray core, so it moves as well (it used to stay on the official one); TUIC keeps sing-box
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(withStream("m", dial("oob.0"), protocol = "masque"))))
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Single(withStream("m0", JSONObject().put("network", "ws"), protocol = "masque"))))
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(withStream("t", dial("oob.0"), protocol = "tuic"))))
        // anywhere in a plan: a chain's hop, a pool's target or primary exit, a profile's rule
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, oob))))
        assertEquals("a hop that names sing-box: a chain is an Xray config (it used to stay on xray)", "xray-pattn",
            EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, withStream("o3", dial("oob.0"), "sing-box")))))
        val ids = mapOf("a" to a, "oob" to oob, "merge" to merge)
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Pool(listOf(entry("merge")), "a", ids, emptyMap())))
        assertEquals("a pool's primary exit is in its config too", "xray-pattn",
            EngineChoice.chooseEngine(ConnectionPlan.Pool(listOf(entry("a")), "oob", ids, emptyMap())))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Advanced(listOf(rule("oob")), "a", ids, emptyMap())))
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Advanced(listOf(rule("a")), "direct", ids, emptyMap())))
        // a JSON server's helper outbound carrying it: in the config, so counted (the desktop scans every outbound)
        val helper = JSONObject().put("tag", "frag").put("protocol", "freedom").put("settings", JSONObject()).put("streamSettings", tcpMask("merge"))
        val json = a.copy(id = "j", source = JsonImport.SOURCE, json = JSONObject().put("outbounds", JSONArray()), extraOutbounds = listOf(helper))
        assertTrue(EngineChoice.needsPattn(json))
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(json)))
        assertFalse("helpers of a record that is no JSON server never reach a config", EngineChoice.needsPattn(a.copy(id = "k", extraOutbounds = listOf(helper))))
        // and its latency test runs where it would connect
        assertEquals("xray-pattn", EngineChoice.testEngineFor(oob))
    }

    /** A VLESS / Trojan record to [address] in a link's shape (settings.vnext / servers); [security] null: none written. */
    private fun plain(id: String, address: String, protocol: String = "vless", encryption: String = "none", security: String? = "none"): ServerConfig {
        val st = JSONObject().put("network", "tcp")
        if (security != null) st.put("security", security)
        val settings = if (protocol == "vless")
            JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", address).put("port", 8080)
                .put("users", JSONArray().put(JSONObject().put("id", "u").put("encryption", encryption)))))
        else JSONObject().put("servers", JSONArray().put(JSONObject().put("address", address).put("port", 8080).put("password", "pw")))
        return ServerConfig(id, id, protocol, address, 8080, JSONObject().put("protocol", protocol).put("settings", settings).put("streamSettings", st))
    }

    @Test fun plaintextVlessOrTrojanToAPublicAddress_runsOnPattn_theOfficialCoreRefusesIt() {
        // what upstream refuses (infra/conf/xray.go validateOutboundTransportSecurity, v26.11.9) — the desktop
        // learns it from the core's "… without TLS … prohibited …" and retries on PattN (xrayManager.js)
        for (p in listOf(plain("v4", "203.0.113.10"), plain("name", "a.example.com"), plain("tj", "b.example.com", "trojan"),
            plain("cgnat", "100.64.0.10"), plain("v6", "2001:db8::1"), plain("v6b", "[2001:db8::1]"), plain("upper", "A.EXAMPLE.COM"),
            plain("absent", "203.0.113.10", security = null), plain("empty", "203.0.113.10", security = ""),
            plain("mapped", "::ffff:203.0.113.10"))) {
            assertTrue(p.id, EngineChoice.needsPlaintextCore(p))
            assertEquals(p.id, "xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(p)))
        }
        // …and what it takes: TLS or REALITY, VLESS's own encryption, a private / loopback / link-local address, a private name
        for (p in listOf(plain("tls", "203.0.113.10", security = "tls"), plain("reality", "203.0.113.10", security = "reality"),
            plain("enc", "203.0.113.10", encryption = "mlkem768x25519plus.native.0rtt.x"),
            plain("ten", "10.1.2.3"), plain("lan", "192.168.1.10"), plain("t172", "172.16.0.1"), plain("lo", "127.0.0.1"), plain("ll", "169.254.1.1"),
            plain("ula", "fd00::1"), plain("v6lo", "::1"), plain("v6ll", "fe80::1"), plain("mappedLan", "::ffff:192.168.1.10"),
            plain("dotless", "router"), plain("local", "nas.local"), plain("lanName", "VPN.LAN."), plain("ex", "x.example"),
            plain("arpa", "box.home.arpa"), plain("internal", "svc.internal"), plain("tjLocal", "localhost", "trojan"))) {
            assertFalse(p.id, EngineChoice.needsPlaintextCore(p))
            assertEquals(p.id, "xray", EngineChoice.chooseEngine(ConnectionPlan.Single(p)))
        }
        // not VLESS / Trojan, or no address in the outbound: not this rule
        assertFalse(EngineChoice.needsPlaintextCore(ServerConfig("ss", "ss", "shadowsocks", "203.0.113.10", 8388, JSONObject().put("protocol", "shadowsocks"))))
        assertFalse(EngineChoice.needsPlaintextCore(a))
        assertFalse(EngineChoice.needsPlaintextCore(null))
        // VLESS's flat form: settings.address, and its encryption beside it
        fun flat(enc: String) = ServerConfig("flat", "flat", "vless", "203.0.113.10", 443, JSONObject().put("protocol", "vless")
            .put("settings", JSONObject().put("address", "203.0.113.10").put("port", 443).put("id", "u").put("encryption", enc)))
        assertTrue(EngineChoice.needsPlaintextCore(flat("none")))
        assertFalse(EngineChoice.needsPlaintextCore(flat("mlkem768x25519plus.native.0rtt.x")))
        // whatever core the record names but sing-box, which takes it: the desktop retries the official core's refusal only
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Single(plain("x", "203.0.113.10").copy(engine = "xray"))))
        assertEquals("sing-box", EngineChoice.chooseEngine(ConnectionPlan.Single(plain("s", "203.0.113.10").copy(engine = "sing-box"))))
        // anywhere in a plan, and in a JSON server's helper (a hop inside its own config)
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, plain("hop", "203.0.113.10")))))
        assertEquals("xray", EngineChoice.chooseEngine(ConnectionPlan.Chain("c", listOf(a, plain("hop", "192.168.1.10")))))
        val helper = JSONObject(plain("h", "203.0.113.10").outbound.toString()).put("tag", "hop")
        assertTrue(EngineChoice.needsPlaintextCore(b.copy(id = "j", source = JsonImport.SOURCE, json = JSONObject(), extraOutbounds = listOf(helper))))
    }

    /**
     * A literal "proxy" target is the first server with an outbound, as
     * ConfigBuilder builds it (owner's decision OQ-29, 2026-12-03): what reads
     * a plan's servers sees the same one — a TUIC server there is refused as
     * it is by its id, a PattN one moves the plan.
     */
    @Test fun aProxyTarget_isTheFirstServer_asConfigBuilderReadsIt() {
        val t = ServerConfig("t", "T", "tuic", "q.example", 443, JSONObject().put("protocol", "tuic"))
        val v = s("v")
        val byId = mapOf("t" to t, "v" to v)   // in this order: t is the first server
        val byName = ConnectionPlan.Advanced(listOf(rule("t")), "v", byId, emptyMap())
        val byProxy = ConnectionPlan.Advanced(listOf(rule("proxy")), "v", byId, emptyMap())
        assertEquals(listOf("t"), EngineChoice.singboxOnlyInside(byName).map { x: ServerConfig -> x.id })
        assertEquals("refused as by its id", listOf("t"), EngineChoice.singboxOnlyInside(byProxy).map { x: ServerConfig -> x.id })
        assertEquals(EngineChoice.chooseEngine(byName), EngineChoice.chooseEngine(byProxy))
        assertEquals(listOf("t", "v"), EngineChoice.planServers(byProxy).map { x: ServerConfig -> x.id })
        // a default of "proxy", and a pool entry's
        assertEquals(listOf("t"), EngineChoice.singboxOnlyInside(ConnectionPlan.Advanced(listOf(rule("v")), "proxy", byId, emptyMap())).map { x: ServerConfig -> x.id })
        assertEquals(listOf("t"), EngineChoice.singboxOnlyInside(ConnectionPlan.Pool(listOf(entry("proxy")), "v", byId, emptyMap())).map { x: ServerConfig -> x.id })
        // the first server asks for PattN: so does the plan, as by its id
        assertEquals("xray-pattn", EngineChoice.chooseEngine(ConnectionPlan.Advanced(listOf(rule("proxy")), "a", mapOf("p" to p, "a" to a), emptyMap())))
        // a record without an outbound is passed over, as ConfigBuilder passes it; an empty store names nothing
        val bare = ServerConfig("z", "z", "vless", "z.example", 443, JSONObject())
        assertEquals(listOf("t"), EngineChoice.planServers(ConnectionPlan.Advanced(listOf(rule("proxy")), "direct", mapOf("z" to bare, "t" to t), emptyMap())).map { x: ServerConfig -> x.id })
        assertTrue(EngineChoice.planServers(ConnectionPlan.Advanced(listOf(rule("proxy")), "proxy", emptyMap(), emptyMap())).isEmpty())
    }

    /* ---------- shared fixture tests/fixtures/engine/cases.json (tests/engineChoice.test.js reads it too) ---------- */

    private fun engineFixture(): JSONObject {
        val f = File("../../tests/fixtures/engine/cases.json")
        if (!f.isFile) fail("missing shared fixture ../../tests/fixtures/engine/cases.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        return JSONObject(f.readText(Charsets.UTF_8))
    }

    private fun idsOf(a: JSONArray): List<String> = (0 until a.length()).map { i: Int -> a.getString(i) }

    /** A fixture plan (servers named by id) as this side's ConnectionPlan. */
    private fun fixturePlan(fx: JSONObject, plan: JSONObject): ConnectionPlan {
        val srv = fx.getJSONObject("servers")
        val byId = LinkedHashMap<String, ServerConfig>()
        for (k in srv.keys()) byId[k] = ServerConfig.fromJson(srv.getJSONObject(k))
        val ch = fx.getJSONObject("chains")
        val chains = LinkedHashMap<String, List<ServerConfig>>()
        for (k in ch.keys()) chains[k] = idsOf(ch.getJSONArray(k)).map { id: String -> byId.getValue(id) }
        return when (plan.getString("mode")) {
            "single" -> ConnectionPlan.Single(byId.getValue(plan.getString("server")))
            "chain" -> ConnectionPlan.Chain("c", idsOf(plan.getJSONArray("chain")).map { id: String -> byId.getValue(id) })
            "pool" -> ConnectionPlan.Pool(idsOf(plan.getJSONArray("entries")).mapIndexed { i: Int, t: String -> PoolEntry("e$i", "E$i", t, 60001 + i, 0, true) },
                plan.optString("primary"), byId, chains)
            "advanced" -> ConnectionPlan.Advanced(idsOf(plan.getJSONArray("rules")).map { t: String -> rule(t) }, plan.getString("def"), byId, chains)
            else -> throw AssertionError("unknown plan mode " + plan.getString("mode"))
        }
    }

    @Test fun sharedFixture_theCoreEachPlanRunsOn_asTheDesktopChoosesIt() {
        val fx = engineFixture()
        val cases = fx.getJSONArray("cases")
        assertTrue(cases.length() >= 10)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals(c.getString("name"), c.getString("expect"), EngineChoice.chooseEngine(fixturePlan(fx, c.getJSONObject("plan")), c.getString("defaultEngine")))
        }
    }

    @Test fun sharedFixture_whatTheDesktopMovesToPattnAtValidation_thePhoneChoosesUpFront() {
        val fx = engineFixture()
        val moved = fx.getJSONArray("decidedAtValidation")
        assertTrue(moved.length() > 0)
        for (i in 0 until moved.length()) {
            val c = moved.getJSONObject(i)
            assertEquals(c.getString("name"), c.getString("android"), EngineChoice.chooseEngine(fixturePlan(fx, c.getJSONObject("plan")), c.getString("defaultEngine")))
        }
    }

    @Test fun latencyTestsNeverRunOnSingbox() {
        assertEquals("xray", EngineChoice.testEngineFor("sing-box"))
        assertEquals("xray-pattn", EngineChoice.testEngineFor("xray-pattn"))
        assertEquals("xray", EngineChoice.testEngineFor(null))
    }

    @Test fun aLatencyTestRunsOnTheCoreTheServerWouldConnectOn() {
        // Settings → Default core is honoured, as the desktop does with
        // testEngineFor(chooseEngine(plan, defaultEngine)) (main.js).
        assertEquals("xray-pattn", EngineChoice.testEngineFor(a, "xray-pattn"))
        assertEquals("xray", EngineChoice.testEngineFor(a))
        assertEquals("xray-pattn", EngineChoice.testEngineFor(p))
        // a server's own choice beats the default; sing-box tests on Xray
        assertEquals("xray", EngineChoice.testEngineFor(s("x", "xray"), "xray-pattn"))
        assertEquals("xray", EngineChoice.testEngineFor(sb, "xray-pattn"))
    }

    @Test fun connectOnOpenIsOffUntilAskedForAndSurvivesARestart() {
        // A tunnel that starts by itself is the user's decision, so a store that
        // predates the setting must not suddenly begin connecting on launch.
        assertEquals(false, AppSettings.fromJson(JSONObject()).autoConnect)
        assertEquals(false, AppSettings.fromJson(JSONObject().put("socksPort", 10810)).autoConnect)
        val on = AppSettings.fromJson(AppSettings().copy(autoConnect = true).toJson())
        assertEquals(true, on.autoConnect)
        assertEquals(false, AppSettings.fromJson(on.copy(autoConnect = false).toJson()).autoConnect)
    }

    @Test fun theDefaultEngineSettingRoundTrips() {
        val fresh = AppSettings.fromJson(JSONObject())
        assertEquals("xray", fresh.defaultEngine)
        val back = AppSettings.fromJson(fresh.copy(defaultEngine = "xray-pattn").toJson())
        assertEquals("xray-pattn", back.defaultEngine)
        // A store written by an older APK has no such key at all.
        assertEquals("xray", AppSettings.fromJson(JSONObject().put("socksPort", 10810)).defaultEngine)
    }
}
