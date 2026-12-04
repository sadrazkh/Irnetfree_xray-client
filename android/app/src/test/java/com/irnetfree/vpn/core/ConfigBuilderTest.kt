package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ConfigBuilder against the desktop's pins (tests/configBuilder.test.js): rule
 * order, the DNS splice, the advanced exit, the WireGuard fixes, the pin.
 */
class ConfigBuilderTest {
    private fun vless(id: String, host: String, insecure: Boolean = false, pin: String = ""): ServerConfig {
        val tls = JSONObject().put("serverName", host).put("fingerprint", "chrome")
        if (insecure) tls.put("allowInsecure", true)
        val ob = JSONObject().put("protocol", "vless")
            .put("settings", JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", host).put("port", 443)
                .put("users", JSONArray().put(JSONObject().put("id", "u-$id").put("encryption", "none"))))))
            .put("streamSettings", JSONObject().put("network", "ws").put("security", "tls").put("tlsSettings", tls)
                .put("wsSettings", JSONObject().put("path", "/").put("headers", JSONObject().put("Host", host))))
        return ServerConfig(id, id, "vless", host, 443, ob, certPin = pin)
    }
    private fun wg(id: String, endpoint: String, allowed: List<String>, dns: List<String> = emptyList(), domains: List<String> = emptyList()): ServerConfig {
        val ob = JSONObject().put("protocol", "wireguard").put("settings", JSONObject()
            .put("secretKey", "k").put("address", JSONArray().put("10.13.13.2/24")).put("mtu", 1420)
            .put("peers", JSONArray().put(JSONObject().put("publicKey", "p").put("endpoint", endpoint).put("allowedIPs", JSONArray(allowed)))))
            .put("streamSettings", JSONObject().put("sockopt", JSONObject()))
        val hp = endpoint.substringBeforeLast(':')
        return ServerConfig(id, id, "wireguard", hp, 51820, ob, dns = dns, dnsDomains = domains)
    }
    private fun settings(over: (AppSettings) -> AppSettings = { it }) = over(AppSettings(blockAds = false, enableSniffing = false))
    private fun rules(c: JSONObject): List<JSONObject> { val a = c.getJSONObject("routing").getJSONArray("rules"); return (0 until a.length()).map { a.getJSONObject(it) } }
    private fun outs(c: JSONObject): List<JSONObject> { val a = c.getJSONArray("outbounds"); return (0 until a.length()).map { a.getJSONObject(it) } }
    private fun tagged(c: JSONObject, tag: String) = outs(c).first { it.getString("tag") == tag }
    private fun ips(r: JSONObject): List<String> = r.optJSONArray("ip")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
    private fun domains(r: JSONObject): List<String> = r.optJSONArray("domain")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()

    private val a = vless("a", "a.example")
    private val corpWg = wg("wgcorp", "vpnhost.example:51820", listOf("192.168.0.0/16", "10.0.0.0/8"), listOf("192.168.160.1"), listOf("acme-corp.example"))
    private fun advanced(rules: List<RouteRule>, def: String, chains: Map<String, List<ServerConfig>> = mapOf("c1" to listOf(a, corpWg))) =
        ConnectionPlan.Advanced(rules, def, mapOf("a" to a, "wgcorp" to corpWg), chains)

    @Test fun wireguard_destinationNameResolutionIsAlsoTheOutboundsTargetStrategy() {
        // Xray stopped reading settings.domainStrategy in 26.9.30 — the outbound's targetStrategy says it now
        val w = wg("wgds", "wg.example:51820", listOf("0.0.0.0/0"))
        w.outbound.getJSONObject("settings").put("domainStrategy", "ForceIPv4")
        val ob = outs(ConfigBuilder.build(ConnectionPlan.Single(w), settings(), geoAssets = true)).first { o: JSONObject -> o.optString("tag") == "proxy" }
        assertEquals("ForceIPv4", ob.optString("targetStrategy"))
        assertEquals("ForceIPv4", ob.getJSONObject("settings").optString("domainStrategy"))
        assertFalse("the stored record is not touched", w.outbound.has("targetStrategy"))
        val plain = outs(ConfigBuilder.build(ConnectionPlan.Single(wg("wgp", "wg.example:51820", listOf("0.0.0.0/0"))), settings(), geoAssets = true)).first { o: JSONObject -> o.optString("tag") == "proxy" }
        assertFalse("none chosen, none written", plain.has("targetStrategy"))
    }

    @Test fun singleGlobal_dnsRulesFirstThenPrivateThenCatchAll() {
        val c = ConfigBuilder.build(ConnectionPlan.Single(a), settings(), geoAssets = true)
        val r = rules(c)
        assertEquals("proxy", r[0].getString("outboundTag")); assertEquals("dns-internal", r[0].getJSONArray("inboundTag").getString(0))
        assertEquals("dns-out", r[1].getString("outboundTag")); assertEquals("53", r[1].getString("port"))
        assertTrue(ips(r[2]).contains("192.168.0.0/16")); assertEquals("direct", r[2].getString("outboundTag"))
        assertEquals("0-65535", r.last().getString("port")); assertEquals("proxy", r.last().getString("outboundTag"))
        assertEquals("IPOnDemand", c.getJSONObject("routing").getString("domainStrategy"))
        assertEquals("dns-internal", c.getJSONObject("dns").getString("tag"))
        assertEquals("dns-out", tagged(c, "dns-out").getString("tag"))
        assertEquals("UseIPv4", tagged(c, "direct").getJSONObject("settings").getString("domainStrategy"))
        assertFalse(c.getJSONObject("policy").getJSONObject("levels").getJSONObject("0").has("bufferSize"))
    }

    @Test fun accessLog_offUnlessTheUserAsksForAVerboseLevel() {
        fun logOf(level: String): JSONObject = ConfigBuilder.build(ConnectionPlan.Single(a), settings { it.copy(logLevel = level) }, geoAssets = true).getJSONObject("log")
        for (quiet in listOf("none", "error", "warning")) {
            assertEquals(quiet, "none", logOf(quiet).optString("access"))
            assertEquals(quiet, logOf(quiet).getString("loglevel"))
        }
        for (verbose in listOf("info", "debug", "INFO")) {
            assertFalse(verbose, logOf(verbose).has("access"))
            assertEquals(verbose, logOf(verbose).getString("loglevel"))
        }
    }

    @Test fun ipAndPortValuesNoCoreReadsAreLeftOutNotWritten() {
        // google.com in an IP rule (a type changed from domain keeps its value), a /33, a port "abc":
        // written as typed, Xray refused the WHOLE config over one of them
        val c = ConfigBuilder.build(ConnectionPlan.Single(vless("a", "a.example")), settings { it.copy(customRules = listOf(
            RouteRule("ip", "google.com, 1.2.3.0/24, 9.9.9.9/33", "direct"),
            RouteRule("port", "abc, 8000-9000, 70000, 443", "block"),
            RouteRule("ip", "not-an-ip", "direct"),
            RouteRule("port", "80-", "direct")
        )) })
        val all = rules(c)
        val everyIp = all.flatMap { r: JSONObject -> ips(r) }
        assertTrue(all.any { r: JSONObject -> ips(r) == listOf("1.2.3.0/24") && r.optString("outboundTag") == "direct" })
        for (bad in listOf("google.com", "9.9.9.9/33", "not-an-ip")) assertFalse(bad, everyIp.contains(bad))
        assertTrue(all.any { r: JSONObject -> r.optString("port") == "8000-9000,443" && r.optString("outboundTag") == "block" })
        assertFalse(all.any { r: JSONObject -> val p = r.optString("port"); p.contains("abc") || p.contains("70000") || p == "80-" || (r.has("port") && p.isEmpty()) })
    }

    @Test fun bypassIr_customRulesSitBetweenGeoAndCatchAll() {
        val c = ConfigBuilder.build(ConnectionPlan.Single(a), settings { it.copy(routingMode = "bypass-ir", customRules = listOf(RouteRule("domain", "mysite.ir", "proxy"))) }, geoAssets = true)
        val r = rules(c)
        val geo = r.indexOfFirst { domains(it).contains("geosite:category-ir") }
        val custom = r.indexOfFirst { domains(it).contains("domain:mysite.ir") }
        assertTrue(geo > -1 && custom > geo)
        assertEquals("0-65535", r.last().getString("port"))
        // the in-country resolver came along, dialled direct on :53
        assertEquals("178.22.122.100", c.getJSONObject("dns").getJSONArray("servers").getJSONObject(0).getString("address"))
        assertEquals("direct", r[0].getString("outboundTag")); assertEquals("53", r[0].getString("port"))
    }

    @Test fun unmanagedDns_legacyShapeAndIpIfNonMatch() {
        val c = ConfigBuilder.build(ConnectionPlan.Single(a), settings { it.copy(dnsManaged = false) }, geoAssets = true)
        assertFalse(c.getJSONObject("dns").has("tag"))
        assertEquals("IPIfNonMatch", c.getJSONObject("routing").getString("domainStrategy"))
        assertTrue(outs(c).none { it.getString("tag") == "dns-out" })
        assertTrue(ips(rules(c)[0]).contains("192.168.0.0/16"))
    }

    @Test fun advanced_userRulesBeforePrivateBypass_modeUnderThem_catchAllToDefault() {
        val c = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "10.20.0.0/16", "chain:c1")), "a"),
            settings { it.copy(routingMode = "bypass-ir", advancedUseMode = true) }, geoAssets = true)
        val r = rules(c)
        val user = r.indexOfFirst { ips(it).contains("10.20.0.0/16") }
        val priv = r.indexOfFirst { ips(it).contains("192.168.0.0/16") }
        val site = r.indexOfFirst { domains(it).contains("geosite:category-ir") }
        val gip = r.indexOfFirst { ips(it).contains("geoip:ir") }
        assertTrue(user > -1 && priv > -1 && site > -1 && gip > -1)
        assertTrue(user < priv && priv < site && site < gip)
        assertEquals("out-a", r.last().getString("outboundTag"))
        // without advancedUseMode the mode is ignored, as before
        val off = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "10.20.0.0/16", "chain:c1")), "a"), settings { it.copy(routingMode = "bypass-ir") }, geoAssets = true)
        assertFalse(rules(off).any { domains(it).contains("geosite:category-ir") })
    }

    @Test fun advanced_chainToCorporateWireGuardBringsItsResolverThroughTheChain() {
        val c = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "192.168.0.0/16", "chain:c1")), "a"), settings(), geoAssets = true)
        val servers = c.getJSONObject("dns").getJSONArray("servers")
        val corp = servers.getJSONObject(servers.length() - 1)
        assertEquals("192.168.160.1", corp.getString("address"))
        assertEquals("""["domain:acme-corp.example"]""", corp.getJSONArray("domains").toString())
        assertTrue(corp.getBoolean("skipFallback"))
        assertEquals("""["192.168.0.0/16","10.0.0.0/8"]""", corp.getJSONArray("expectedIPs").toString())
        val r = rules(c)
        assertEquals("out-chain-c1", r[0].getString("outboundTag")); assertEquals(listOf("192.168.160.1"), ips(r[0]))
        assertEquals("out-a", r[1].getString("outboundTag"))   // the exit rule
        assertEquals("dns-out", r[2].getString("outboundTag"))
        // the chain's WireGuard dials through the hop and carries everything
        val w = tagged(c, "out-chain-c1")
        assertEquals("out-chain-c1-h0", w.getJSONObject("streamSettings").getJSONObject("sockopt").getString("dialerProxy"))
        assertEquals("""["0.0.0.0/0","::/0"]""", w.getJSONObject("settings").getJSONArray("peers").getJSONObject(0).getJSONArray("allowedIPs").toString())
        assertEquals("""["10.13.13.2/32"]""", w.getJSONObject("settings").getJSONArray("address").toString())
        assertFalse(c.getJSONObject("policy").getJSONObject("levels").getJSONObject("0").has("bufferSize"))
    }

    @Test fun advanced_blockDefaultResolverExitsThroughACarrier_notASplitTunnelWireGuard() {
        val c = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "10.0.0.0/8", "wgcorp"), RouteRule("domain", "a.com", "a")), "block"), settings(), geoAssets = true)
        val exit = rules(c).first { it.has("inboundTag") && !it.has("ip") }
        assertEquals("out-a", exit.getString("outboundTag"))
        assertEquals("block", rules(c).last().getString("outboundTag"))
    }

    @Test fun wgEndpointHosts_andSubstitution() {
        val plan = advanced(listOf(RouteRule("ip", "10.0.0.0/8", "chain:c1")), "a")
        assertEquals(listOf("vpnhost.example"), ConfigBuilder.wgEndpointHosts(plan))
        assertEquals(listOf("192.168.160.1"), ConfigBuilder.wgResolverAddresses(plan))
        val c = ConfigBuilder.build(plan, settings(), geoAssets = true, wgEndpointIps = mapOf("vpnhost.example" to "93.184.216.23"))
        assertEquals("93.184.216.23:51820", tagged(c, "out-chain-c1").getJSONObject("settings").getJSONArray("peers").getJSONObject(0).getString("endpoint"))
        val v6 = ConfigBuilder.build(plan, settings(), geoAssets = true, wgEndpointIps = mapOf("vpnhost.example" to "2001:db8::1"))
        assertEquals("[2001:db8::1]:51820", tagged(v6, "out-chain-c1").getJSONObject("settings").getJSONArray("peers").getJSONObject(0).getString("endpoint"))
        assertTrue(ConfigBuilder.wgEndpointHosts(ConnectionPlan.Single(wg("x", "1.2.3.4:51820", listOf("0.0.0.0/0")))).isEmpty())
    }

    @Test fun allowInsecureIsNeverEmitted_aPinIs() {
        val insecure = vless("i", "i.example", insecure = true)
        val c = ConfigBuilder.build(ConnectionPlan.Single(insecure), settings(), geoAssets = true)
        val tls = tagged(c, "proxy").getJSONObject("streamSettings").getJSONObject("tlsSettings")
        assertFalse(tls.has("allowInsecure"))
        assertFalse(tls.has("pinnedPeerCertSha256"))
        val pinned = vless("p", "p.example", insecure = true, pin = "AB".repeat(32).lowercase())
        val d = ConfigBuilder.build(ConnectionPlan.Single(pinned), settings(), geoAssets = true)
        assertEquals("ab".repeat(32), tagged(d, "proxy").getJSONObject("streamSettings").getJSONObject("tlsSettings").getString("pinnedPeerCertSha256"))
        // the stored record is untouched
        assertTrue(insecure.outbound.getJSONObject("streamSettings").getJSONObject("tlsSettings").getBoolean("allowInsecure"))
    }

    @Test fun pool_privateBypassThenPerInboundThenCatchAll_noInCountryResolver() {
        val plan = ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "a", 60001, 60002, true)), "a", mapOf("a" to a), emptyMap())
        val c = ConfigBuilder.build(plan, settings { it.copy(routingMode = "bypass-ir") }, geoAssets = true)
        val r = rules(c)
        assertEquals("out-a", r[0].getString("outboundTag"))          // the exit rule of the DNS plan
        assertEquals("dns-out", r[1].getString("outboundTag"))
        assertTrue(ips(r[2]).contains("192.168.0.0/16"))
        assertEquals("out-a", r.last().getString("outboundTag"))
        assertTrue(c.getJSONObject("dns").getJSONArray("servers").get(0) is String)   // no in-country resolver for a pool
    }

    @Test fun pool_ipIfNonMatchEvenUnderManagedDns_theOthersStayOnDemand() {
        // configBuilder.js: on demand, every entry's hostname would wait on the
        // PRIMARY's DoH — a dead primary costing the other entries ~8 s per new name.
        val managed = ConfigBuilder.build(pool(), settings(), geoAssets = true)
        assertEquals("dns-internal", managed.getJSONObject("dns").getString("tag"))   // managed DNS really is on
        assertEquals("IPIfNonMatch", managed.getJSONObject("routing").getString("domainStrategy"))
        assertEquals("IPIfNonMatch", ConfigBuilder.build(pool(), settings { it.copy(dnsManaged = false) }, geoAssets = true)
            .getJSONObject("routing").getString("domainStrategy"))
        // a single server and an advanced plan keep asking their resolver on demand
        assertEquals("IPOnDemand", ConfigBuilder.build(ConnectionPlan.Single(a), settings(), geoAssets = true).getJSONObject("routing").getString("domainStrategy"))
        assertEquals("IPOnDemand", ConfigBuilder.build(advanced(listOf(RouteRule("domain", "x.com", "a")), "a"), settings(), geoAssets = true)
            .getJSONObject("routing").getString("domainStrategy"))
    }

    @Test fun pool_aCorporateWireGuardEntryBringsNoResolver() {
        // tests/configBuilder.test.js "pool: a corporate WireGuard entry brings no resolver": the pool's
        // one DNS serves every entry, so the company's resolver would be every name's fallback
        val plan = ConnectionPlan.Pool(listOf(PoolEntry("e1", "E", "wgcorp", 60001, 0, true)), "wgcorp", mapOf("a" to a, "wgcorp" to corpWg), emptyMap())
        val c = ConfigBuilder.build(plan, settings { it.copy(dnsRemote = listOf("https://1.1.1.1/dns-query")) }, geoAssets = true)
        val servers = c.getJSONObject("dns").getJSONArray("servers")
        assertEquals(listOf("https://1.1.1.1/dns-query"), (0 until servers.length()).map { i: Int -> servers.get(i).toString() })
        assertFalse(c.getJSONObject("routing").getJSONArray("rules").toString().contains("192.168.160.1"))
        // the same WireGuard as an advanced rule's target still brings it, through its own outbound
        val adv = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "10.0.0.0/8", "wgcorp")), "a"), settings(), geoAssets = true)
        assertTrue(adv.getJSONObject("dns").getJSONArray("servers").toString().contains("192.168.160.1"))
    }

    @Test fun routingModeDirect_theExitIsOffTheTunnel_soTheCorporateResolverIsNotOffered() {
        // tests/configBuilder.test.js "routingMode direct: the exit is off the tunnel, so the corporate
        // resolver is not offered" (plan 06 O11): asked off its tunnel it simply fails
        val dns = settings { it.copy(dnsRemote = listOf("https://1.1.1.1/dns-query")) }
        for (plan in listOf(ConnectionPlan.Single(corpWg), ConnectionPlan.Chain("C", listOf(a, corpWg), "c1"))) {
            val c = ConfigBuilder.build(plan, settings { it.copy(routingMode = "direct", dnsRemote = listOf("https://1.1.1.1/dns-query")) }, geoAssets = true)
            val servers = c.getJSONObject("dns").getJSONArray("servers")
            assertEquals(listOf("https://1.1.1.1/dns-query"), (0 until servers.length()).map { i: Int -> servers.get(i).toString() })
            assertFalse(c.getJSONObject("routing").getJSONArray("rules").toString().contains("192.168.160.1"))
            assertEquals("direct", rules(c).last().getString("outboundTag"))
            // any other mode: the exit is the tunnel, and the resolver is asked through it, as before
            val global = ConfigBuilder.build(plan, dns, geoAssets = true)
            assertTrue(global.getJSONObject("dns").getJSONArray("servers").toString().contains("192.168.160.1"))
        }
    }

    /** A routing profile whose targets may ride on [base] (ConnectionPlan.Advanced's via fields). */
    private fun viaPlan(rules: List<RouteRule>, def: String, defVia: String = RoutingProfiles.VIA_INHERIT, base: String? = null) =
        ConnectionPlan.Advanced(rules, def, mapOf("a" to a, "wgcorp" to corpWg), emptyMap(), defVia = defVia, base = base)
    private fun dialerOf(c: JSONObject, tag: String): String =
        tagged(c, tag).optJSONObject("streamSettings")?.optJSONObject("sockopt")?.optString("dialerProxy").orEmpty()
    private fun corpResolverRule(c: JSONObject): JSONObject? =
        rules(c).firstOrNull { r: JSONObject -> r.has("inboundTag") && ips(r).contains("192.168.160.1") }

    @Test fun via_aCorporateWireGuardThroughABaseCarriesItsResolverThroughThatOutbound() {
        // tests/configBuilder.test.js "via: a corporate WireGuard through a base carries its resolver through that outbound"
        val c = ConfigBuilder.build(viaPlan(listOf(RouteRule("ip", "192.168.0.0/16", "wgcorp")), "a", defVia = RoutingProfiles.VIA_NONE, base = "a"),
            settings { it.copy(dnsRemote = listOf("https://1.1.1.1/dns-query"), dnsDirect = emptyList()) }, geoAssets = true)
        assertEquals("base-a", dialerOf(c, "out-wgcorp@a"))
        val corp = corpResolverRule(c) ?: throw AssertionError("the corporate resolver is not routed")
        assertEquals("out-wgcorp@a", corp.getString("outboundTag"))
    }

    @Test fun via_theWireGuardThroughABaseBeatsItsOwnDirectDialForItsResolver() {
        // one WireGuard a target twice — dialled by itself for one rule, through the base for another:
        // its resolver is asked through the base, the path the base exists for (configBuilder.js
        // targetResolversFor: a tag with `@` counts as a chain's). It used to keep the direct dial.
        val s = settings { it.copy(dnsRemote = listOf("https://1.1.1.1/dns-query"), dnsDirect = emptyList()) }
        val c = ConfigBuilder.build(viaPlan(listOf(RouteRule("ip", "10.0.0.0/8", "wgcorp"), RouteRule("ip", "192.168.0.0/16", "wgcorp", via = "a")), "a"), s, geoAssets = true)
        assertTrue(outs(c).any { o: JSONObject -> o.optString("tag") == "out-wgcorp" })
        assertEquals("base-a", dialerOf(c, "out-wgcorp@a"))
        assertEquals("out-wgcorp@a", (corpResolverRule(c) ?: throw AssertionError("not routed")).getString("outboundTag"))
        // the other order: the base's dial came first and stays
        val d = ConfigBuilder.build(viaPlan(listOf(RouteRule("ip", "192.168.0.0/16", "wgcorp", via = "a"), RouteRule("ip", "10.0.0.0/8", "wgcorp")), "a"), s, geoAssets = true)
        assertEquals("out-wgcorp@a", (corpResolverRule(d) ?: throw AssertionError("not routed")).getString("outboundTag"))
        // one resolver rule, not two
        assertEquals(1, rules(c).count { r: JSONObject -> r.has("inboundTag") && ips(r).contains("192.168.160.1") })
    }

    @Test fun testConfigCarriesTheResolvedWireGuardEndpoint() {
        // A throwaway core that has to resolve a WireGuard endpoint itself can
        // panic (`close of closed channel`) and take the live tunnel's process
        // with it — the test config gets the address the tester resolved.
        val t = ConfigBuilder.buildTestConfig(corpWg, 39998, mapOf("vpnhost.example" to "93.184.216.23"))
        val peer = t.getJSONArray("outbounds").getJSONObject(0).getJSONObject("settings").getJSONArray("peers").getJSONObject(0)
        assertEquals("93.184.216.23:51820", peer.getString("endpoint"))
        // the stored record keeps its name
        assertEquals("vpnhost.example:51820", corpWg.outbound.getJSONObject("settings").getJSONArray("peers").getJSONObject(0).getString("endpoint"))
    }

    @Test fun testConfigKeepsItsMinimalShape() {
        val t = ConfigBuilder.buildTestConfig(vless("t", "t.example", insecure = true), 39999)
        assertNull(t.opt("dns"))
        assertFalse(t.getJSONArray("outbounds").getJSONObject(0).getJSONObject("streamSettings").getJSONObject("tlsSettings").has("allowInsecure"))
    }

    /* ---------------- mux (Mux.kt, spec §4): only on the servers the connect chose ---------------- */

    private val muxCanon = Canon.of(JSONObject("""{"enabled":true,"concurrency":8,"xudpConcurrency":16,"xudpProxyUDP443":"skip"}"""))
    private fun withoutMux(c: JSONObject): String { for (o in outs(c)) o.remove("mux"); return Canon.of(c) }
    private fun pool() = ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "a", 60001, 60002, true)), "a", mapOf("a" to a), emptyMap())

    @Test fun mux_onlyOnTheOutboundsOfTheGivenServers() {
        val today = ConfigBuilder.build(ConnectionPlan.Single(a), settings(), geoAssets = true)
        val c = ConfigBuilder.build(ConnectionPlan.Single(a), settings(), geoAssets = true, muxIds = setOf("a"))
        assertEquals(muxCanon, Canon.of(tagged(c, "proxy").getJSONObject("mux")))
        assertEquals("nothing but the mux key moved", Canon.of(today), withoutMux(c))
        assertFalse(tagged(ConfigBuilder.build(ConnectionPlan.Single(a), settings(), geoAssets = true, muxIds = setOf("b")), "proxy").has("mux"))
        // a pool's and an advanced plan's server targets — a literal "proxy" (the first server) too
        assertEquals(muxCanon, Canon.of(tagged(ConfigBuilder.build(pool(), settings(), geoAssets = true, muxIds = setOf("a")), "out-a").getJSONObject("mux")))
        val adv = ConfigBuilder.build(advanced(listOf(RouteRule("domain", "x.com", "proxy"), RouteRule("domain", "y.com", "a")), "a"), settings(), geoAssets = true, muxIds = setOf("a"))
        assertTrue(tagged(adv, "out-a").has("mux"))
        assertTrue(tagged(adv, "out-proxy").has("mux"))
    }

    @Test fun mux_neverOnAChainsHops_norOnAnOutboundThatCannotCarryIt() {
        val b = vless("b", "b.example")
        val chain = ConfigBuilder.build(ConnectionPlan.Chain("c", listOf(a, b)), settings(), geoAssets = true, muxIds = setOf("a", "b"))
        assertTrue(outs(chain).none { o: JSONObject -> o.has("mux") })
        val adv = ConfigBuilder.build(advanced(listOf(RouteRule("ip", "10.0.0.0/8", "chain:c1"), RouteRule("domain", "a.com", "a")), "wgcorp"),
            settings(), geoAssets = true, muxIds = setOf("a", "wgcorp"))
        assertTrue(tagged(adv, "out-a").has("mux"))
        assertFalse(tagged(adv, "out-chain-c1-h0").has("mux"))
        assertFalse(tagged(adv, "out-chain-c1").has("mux"))
        assertFalse(tagged(adv, "out-wgcorp").has("mux"))          // WireGuard
        val vision = vless("v", "v.example")
        vision.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getJSONArray("users").getJSONObject(0).put("flow", "xtls-rprx-vision")
        assertFalse(tagged(ConfigBuilder.build(ConnectionPlan.Single(vision), settings(), geoAssets = true, muxIds = setOf("v")), "proxy").has("mux"))
        val grpc = vless("g", "g.example")
        grpc.outbound.getJSONObject("streamSettings").put("network", "grpc").remove("wsSettings")
        assertFalse(tagged(ConfigBuilder.build(ConnectionPlan.Single(grpc), settings(), geoAssets = true, muxIds = setOf("g")), "proxy").has("mux"))
    }

    @Test fun mux_noIdsIsTodaysConfig_everyPlan() {
        val plans = listOf<ConnectionPlan>(
            ConnectionPlan.Single(a),
            ConnectionPlan.Chain("c", listOf(a, corpWg)),
            pool(),
            advanced(listOf(RouteRule("ip", "10.0.0.0/8", "chain:c1"), RouteRule("domain", "x.com", "proxy")), "a"))
        for (p in plans) {
            val today = Canon.of(ConfigBuilder.build(p, settings(), geoAssets = true))
            assertEquals("$p", today, Canon.of(ConfigBuilder.build(p, settings(), geoAssets = true, muxIds = emptySet())))
            assertEquals("$p", today, Canon.of(ConfigBuilder.build(p, settings(), geoAssets = true, muxIds = setOf("not-in-this-plan"))))
        }
    }

    @Test fun mux_theDefaultSettingWritesNoMux_evenForAServerTestedOk() {
        // An install that never set Settings → Mux reads Off (Mux.modeOf(null), the owner's default): the
        // connect path decides nothing, tests nothing, and no config carries mux — even for a server whose
        // kept verdict is a fresh ok.
        assertEquals(Mux.OFF, Mux.modeOf(null))
        val stamp = System.currentTimeMillis()
        val cache = mapOf(Mux.fingerprint(a) to Mux.Probe(true, stamp))
        val plans = listOf<ConnectionPlan>(ConnectionPlan.Single(a), pool(), advanced(listOf(RouteRule("domain", "x.com", "a")), "a"))
        for (p in plans) {
            var tested = false
            val pick = Mux.choose(
                mode = Mux.modeOf(null), connection = p, cache = cache, now = { stamp },
                test = { _: ServerConfig -> tested = true; Mux.OK },
                remember = { _: String, _: Mux.Probe -> },
                log = { _: String -> }
            )
            assertEquals(Mux.Pick.NONE, pick)
            assertFalse(tested)
            val c = ConfigBuilder.build(p, settings(), geoAssets = true, muxIds = pick.ids)
            assertFalse(c.toString(), c.toString().contains("\"mux\""))
        }
    }

    @Test fun mux_theTestConfigCarriesItOnlyWhenAskedTo() {
        val today = ConfigBuilder.buildTestConfig(a, 39990)
        assertFalse(today.getJSONArray("outbounds").getJSONObject(0).has("mux"))
        val m = ConfigBuilder.buildTestConfig(a, 39990, mux = true)
        assertEquals(muxCanon, Canon.of(m.getJSONArray("outbounds").getJSONObject(0).getJSONObject("mux")))
        m.getJSONArray("outbounds").getJSONObject(0).remove("mux")
        assertEquals(Canon.of(today), Canon.of(m))
        // an outbound that cannot carry it is tested as it is
        val wgTest = ConfigBuilder.buildTestConfig(corpWg, 39990, mapOf("vpnhost.example" to "93.184.216.23"), mux = true)
        assertFalse(wgTest.getJSONArray("outbounds").getJSONObject(0).has("mux"))
    }

    /*
     * plan 04 C2 (KI-060): a plan resolves only the WireGuard endpoints it
     * dials. The plans are made fresh for each build, so one build never sees
     * another's substituted addresses.
     */
    private fun c2Plans(): List<Pair<String, ConnectionPlan>> {
        val a = vless("a", "a.example")
        val b = vless("b", "b.example")
        val corp = wg("wgcorp", "vpnhost.example:51820", listOf("192.168.0.0/16", "10.0.0.0/8"), listOf("192.168.160.1"))
        val plain = linkedMapOf(
            "a" to a, "b" to b, "wgcorp" to corp,
            "wgrule" to wg("wgrule", "rule.example:51820", listOf("10.0.0.0/8")),
            "wgdef" to wg("wgdef", "def.example:51820", listOf("0.0.0.0/0")),
            "wgbase" to wg("wgbase", "base.example:51820", listOf("0.0.0.0/0")),
            "wgm" to wg("wgm", "member.example:51820", listOf("0.0.0.0/0")),
            "wgfb" to wg("wgfb", "fallback.example:51820", listOf("0.0.0.0/0")),
            "wgx" to wg("wgx", "unused.example:51820", listOf("0.0.0.0/0")),
            "wgy" to wg("wgy", "unusedhop.example:51820", listOf("0.0.0.0/0")))
        val grp = Groups.groupRecord(GroupConfig("grp-1", "G", members = listOf(GroupMember("wgm"), GroupMember("a")), fallback = "wgfb"), plain)!!
        val byId = LinkedHashMap<String, ServerConfig>(plain).apply { put("grp-1", grp) }
        val chains = mapOf("c1" to listOf(a, corp), "c9" to listOf(b, plain.getValue("wgy")))
        val adv = ConnectionPlan.Advanced(listOf(
            RouteRule("ip", "10.0.0.0/8", "chain:c1"),
            RouteRule("domain", "example.com", "wgrule"),
            RouteRule("domain", "example.org", "grp-1"),
            RouteRule("domain", "example.net", "b", via = "wgbase")), "wgdef", byId, chains)
        val none = ConnectionPlan.Advanced(listOf(RouteRule("domain", "example.com", "b")), "a", byId, chains)
        val pool = ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "a", 40001, 0, true), PoolEntry("p2", "Q", "grp-1", 40002, 0, true),
            PoolEntry("p3", "R", "chain:c1", 40003, 0, true)), "a", byId, chains)
        // the literal "proxy" target is the first server: a WireGuard first is resolved
        val wgFirst = LinkedHashMap<String, ServerConfig>().apply { put("wgx", plain.getValue("wgx")); putAll(byId) }
        val proxy = ConnectionPlan.Advanced(listOf(RouteRule("domain", "example.com", "proxy")), "a", wgFirst, chains)
        return listOf(
            "advanced" to adv, "advanced, no WireGuard dialled" to none, "pool" to pool,
            "pool, its primary in no entry" to pool.copy(primary = "wgdef"), "advanced, proxy" to proxy,
            "single" to ConnectionPlan.Single(corp), "chain" to ConnectionPlan.Chain("C", listOf(b, corp)), "group" to ConnectionPlan.Single(grp))
    }

    @Test fun aPlanResolvesOnlyTheWireGuardEndpointsItDials_andBuildsTheSameConfig_C2() {
        val expect = listOf(
            listOf("vpnhost.example", "rule.example", "member.example", "fallback.example", "def.example", "base.example"),
            emptyList<String>(),
            listOf("member.example", "fallback.example", "vpnhost.example"),
            listOf("member.example", "fallback.example", "vpnhost.example", "def.example"),
            listOf("unused.example"),
            listOf("vpnhost.example"), listOf("vpnhost.example"), listOf("member.example", "fallback.example"))
        val all = listOf("vpnhost.example", "rule.example", "def.example", "base.example", "member.example", "fallback.example", "unused.example", "unusedhop.example")
        val every = all.mapIndexed { i: Int, h: String -> h to "203.0.113.${i + 1}" }.toMap()
        val mine = c2Plans()
        val before = c2Plans()
        for (i in mine.indices) {
            val (name, plan) = mine[i]
            val hosts = ConfigBuilder.wgEndpointHosts(plan)
            assertEquals(name, expect[i], hosts)
            // every endpoint the store has resolved (the old walk) or only these: the same config
            val only = Canon.of(ConfigBuilder.build(plan, settings(), geoAssets = true, wgEndpointIps = hosts.associateWith { h: String -> every.getValue(h) }))
            val old = Canon.of(ConfigBuilder.build(before[i].second, settings(), geoAssets = true, wgEndpointIps = every))
            assertEquals(name, old, only)
            // ...and no endpoint the config dials is left a name
            for (h in all) assertFalse("$name: $h", only.contains("\"$h:51820\""))
        }
    }

    @Test fun theManagedDnsWarningNamesOnlyTheResolversOfWhatThePlanDials_C2() {
        // the desktop's planInfo.routedWgResolvers (plan 01 A12): a profile or a pool carries the whole store
        val a = vless("a", "a.example")
        val corp = wg("wgcorp", "vpnhost.example:51820", listOf("10.0.0.0/8"), listOf("192.168.160.1"))
        val other = wg("wgother", "other.example:51820", listOf("172.16.0.0/12"), listOf("192.168.170.1"))
        val byId = linkedMapOf("a" to a, "wgcorp" to corp, "wgother" to other)
        val chains = mapOf("c1" to listOf(a, corp), "c2" to listOf(a, other))
        val adv = ConnectionPlan.Advanced(listOf(RouteRule("ip", "10.0.0.0/8", "chain:c1")), "a", byId, chains)
        assertEquals(listOf("192.168.160.1", "192.168.170.1"), ConfigBuilder.wgResolverAddresses(adv))
        assertEquals(listOf("192.168.160.1"), ConfigBuilder.routedWgResolvers(adv))
        val pool = ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "wgother", 40001, 0, true)), "wgother", byId, chains)
        assertEquals(listOf("192.168.170.1"), ConfigBuilder.routedWgResolvers(pool))
        assertEquals(emptyList<String>(), ConfigBuilder.routedWgResolvers(ConnectionPlan.Advanced(listOf(RouteRule("domain", "example.com", "a")), "a", byId, chains)))
        // a server, a chain, a group: what they were
        for (plan in listOf(ConnectionPlan.Single(corp), ConnectionPlan.Chain("C", listOf(a, other, corp)),
                ConnectionPlan.Single(Groups.groupRecord(GroupConfig("grp-1", "G", members = listOf(GroupMember("wgcorp"), GroupMember("wgother"))), byId)!!)))
            assertEquals(ConfigBuilder.wgResolverAddresses(plan), ConfigBuilder.routedWgResolvers(plan))
    }
}
