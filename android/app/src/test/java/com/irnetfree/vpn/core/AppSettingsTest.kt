package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * AppSettings' defaults are declared once, in the constructor; fromJson falls
 * back to the same values (plan 04 C9) — an empty store, and a store written
 * before a setting existed, read as the defaults.
 */
class AppSettingsTest {
    @Test fun anEmptyStoreReadsAsTheDefaults() {
        assertEquals(AppSettings(), AppSettings.fromJson(JSONObject()))
    }

    @Test fun theDefaultsSurviveAWriteAndARead() {
        assertEquals(AppSettings(), AppSettings.fromJson(AppSettings().toJson()))
    }

    @Test fun eachMissingSettingFallsBackOnItsOwn() {
        val full = AppSettings().toJson()
        val names = full.keys().asSequence().toList()
        for (n in names) {
            if (n == "portsMoved") continue
            val o = JSONObject(full.toString()); o.remove(n)
            assertEquals(n, AppSettings(), AppSettings.fromJson(o))
        }
    }

    @Test fun setValuesAreKept() {
        val s = AppSettings(routingMode = "bypass-ir", blockAds = false, logLevel = "debug", defaultEngine = EngineChoice.SINGBOX,
            advancedRouting = true, routeDefault = "direct", perAppMode = "allow", perApps = listOf("org.example.app"),
            ipv6 = true, autoConnect = true, autoUpdateSubs = false, autoUpdateInterval = 120, lang = "en", groupProbeSeconds = 10,
            socksPort = 31000, httpPort = 31001, dnsRemote = listOf("https://dns.example/dns-query"),
            customRules = listOf(RouteRule("domain", "example.com", "direct")),
            dialModeNames = listOf("mine.example"), dialModePresets = listOf(DialModePreset("Home", "Decoy222.auto.mine.example")))
        assertEquals(s, AppSettings.fromJson(s.toJson()))
        // through the text the store keeps
        assertEquals(s, AppSettings.fromJson(JSONObject(s.toJson().toString())))
    }

    @Test fun onesOwnDialModesAreReadClean() {
        val o = JSONObject()
            .put("dialModeNames", JSONArray().put("A.Example").put("a.example ").put("chatgpt.com").put("nodot"))
            .put("dialModePresets", JSONArray().put(JSONObject().put("name", " Home ").put("value", " oob.0 ")).put(JSONObject().put("value", "ttl.10"))
                .put(JSONObject().put("name", "x").put("value", "oob.300")).put("oob.0").put(JSONObject.NULL))
        val s = AppSettings.fromJson(o)
        assertEquals(listOf("a.example"), s.dialModeNames)
        assertEquals(listOf(DialModePreset("Home", "oob.0"), DialModePreset("ttl.10", "ttl.10")), s.dialModePresets)
    }

    @Test fun anOldStoresPortsAndDnsStillMove() {
        // a store from before portsMoved, at the old defaults, reads as the new ones
        val o = JSONObject().put("socksPort", 10808).put("httpPort", 10809).put("apiPort", 10085)
            .put("dns", JSONArray().put("1.1.1.1"))
        val s = AppSettings.fromJson(o)
        assertEquals(AppSettings().socksPort, s.socksPort)
        assertEquals(AppSettings().httpPort, s.httpPort)
        assertEquals(AppSettings().apiPort, s.apiPort)
        assertEquals(listOf("https://1.1.1.1/dns-query"), s.dnsRemote)
        assertEquals(AppSettings().dnsDirect, s.dnsDirect)
    }
}
