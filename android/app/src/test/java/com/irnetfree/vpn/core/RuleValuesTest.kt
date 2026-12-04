package com.irnetfree.vpn.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a core reads of an IP or port rule's values (RuleValues). */
class RuleValuesTest {
    @Test fun ipValues() {
        for (v in listOf("1.2.3.4", "10.0.0.0/8", "0.0.0.0/0", "2001:db8::1", "2001:db8::/32", "::/0", "geoip:ir", "GEOIP:private", "ext:geo.dat:ir", " 8.8.8.8 "))
            assertTrue(v, RuleValues.isIp(v))
        for (v in listOf("google.com", "1.2.3.4/33", "2001:db8::/129", "1.2.3", "256.1.1.1", "1.2.3.4/", "1.2.3.4/x", "geoip:", "", "*.ir"))
            assertFalse(v, RuleValues.isIp(v))
    }

    @Test fun portValues() {
        for (v in listOf("443", "0-65535", "1000-2000", " 53 ", "80-80"))
            assertTrue(v, RuleValues.isPort(v))
        for (v in listOf("abc", "70000", "80-", "-80", "2000-1000", "1-2-3", "", "99999999999"))
            assertFalse(v, RuleValues.isPort(v))
    }

    /**
     * The table both sides read (tests/fixtures/routing/rule-values.json, which
     * tests/ruleValues.test.js holds the desktop's ruleValues.js to): a Persian
     * or Arabic-Indic digit is no digit to a core (KI-079), values split on ',' and '|'.
     */
    @Test fun theSharedTable() {
        val f = java.io.File("../../tests/fixtures/routing/rule-values.json")
        if (!f.isFile) org.junit.Assert.fail("missing shared fixture ../../tests/fixtures/routing/rule-values.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        val t = org.json.JSONObject(f.readText(Charsets.UTF_8))
        fun list(a: org.json.JSONArray): List<String> = (0 until a.length()).map { i: Int -> a.getString(i) }
        for (v in list(t.getJSONObject("ip").getJSONArray("ok"))) assertTrue("ip ok: $v", RuleValues.isIp(v))
        for (v in list(t.getJSONObject("ip").getJSONArray("bad"))) assertFalse("ip bad: $v", RuleValues.isIp(v))
        for (v in list(t.getJSONObject("port").getJSONArray("ok"))) assertTrue("port ok: $v", RuleValues.isPort(v))
        for (v in list(t.getJSONObject("port").getJSONArray("bad"))) assertFalse("port bad: $v", RuleValues.isPort(v))
        val cases = t.getJSONArray("usable")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val vals = c.getString("value").split(Regex("[|,]")).map { v: String -> v.trim() }.filter { v: String -> v.isNotEmpty() }
            assertEquals("usable ${c.getString("type")} ${c.getString("value")}", list(c.getJSONArray("usable")), RuleValues.usable(c.getString("type"), vals))
            assertEquals("unusable ${c.getString("type")} ${c.getString("value")}", list(c.getJSONArray("unusable")), RuleValues.unusable(c.getString("type"), vals))
        }
    }

    @Test fun domainValuesAreAnotherOnesToClean() {
        assertEquals(listOf("google.com"), RuleValues.usable("domain", listOf("google.com")))
        assertEquals(emptyList<String>(), RuleValues.unusable("domain", listOf("not a domain")))
        assertEquals(listOf("google.com"), RuleValues.unusable("ip", listOf("1.1.1.1", "google.com")))
    }
}
