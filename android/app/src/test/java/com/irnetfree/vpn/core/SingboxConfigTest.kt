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
 * SingboxConfig against the shared fixtures in tests/fixtures/singbox/ — each
 * a server record and the settings it was built with, and what the desktop's
 * singboxBuilder.js made of them: the `dns` block, the outbound's transport,
 * and a few of the outbound's own keys. tests/singboxBuilder.test.js holds the
 * desktop to the same files, so a drift on either side fails a test.
 */
class SingboxConfigTest {
    private val dir = File("../../tests/fixtures/singbox")

    private fun fixtures(): List<JSONObject> {
        if (!dir.isDirectory) fail("missing shared fixtures ../../tests/fixtures/singbox (looked at ${dir.absolutePath}) — the JVM tests run in android/app")
        val files = (dir.listFiles() ?: emptyArray<File>()).filter { f: File -> f.name.endsWith(".json") }.sortedBy { f: File -> f.name }
        if (files.isEmpty()) fail("no fixture in ${dir.absolutePath}")
        return files.map { f: File -> JSONObject(f.readText(Charsets.UTF_8)) }
    }

    private fun strings(a: JSONArray?): List<String> =
        if (a == null) emptyList() else (0 until a.length()).map { i: Int -> a.optString(i) }

    @Test fun theDesktopsDnsBlockAndTransport_forEachSharedFixture() {
        for (f in fixtures()) {
            val name = f.getString("name")
            val server = ServerConfig.fromJson(f.getJSONObject("server"))
            // only the remote list is read from the settings (nothing else the fixtures set)
            val s = AppSettings(dnsRemote = strings(f.getJSONObject("settings").optJSONArray("dnsRemote")))
            val c = SingboxConfig.build(server, s)
            val expect = f.getJSONObject("expect")
            assertEquals("$name: dns", Canon.of(expect.getJSONObject("dns")), Canon.of(c.getJSONObject("dns")))
            val ob = c.getJSONArray("outbounds").getJSONObject(0)
            if (expect.isNull("transport")) assertFalse("$name: no transport", ob.has("transport"))
            else assertEquals("$name: transport", Canon.of(expect.get("transport")), Canon.of(ob.get("transport")))
            val part = expect.optJSONObject("outbound")
            if (part != null) {
                for (k in part.keys()) {
                    // a JSON null in the fixture: the desktop wrote no such key
                    if (part.isNull(k)) assertFalse("$name: outbound.$k", ob.has(k))
                    else assertEquals("$name: outbound.$k", Canon.of(part.get(k)), Canon.of(ob.opt(k)))
                }
            }
        }
    }

    @Test fun oneResolverEntry_asTheDesktopReadsIt() {
        // singboxBuilder.js singboxDnsServer: DoH → https (host, port, path), anything else → udp, as it is
        assertTrue(Canon.same("""{"type":"https","tag":"dns-direct","server":"1.1.1.1","path":"/dns-query"}""", SingboxConfig.dnsServer("https://1.1.1.1/dns-query")))
        assertTrue(Canon.same("""{"type":"https","tag":"dns-direct","server":"192.0.2.10","server_port":8443}""", SingboxConfig.dnsServer("https://192.0.2.10:8443")))
        assertTrue(Canon.same("""{"type":"https","tag":"dns-direct","server":"dns.example.com","path":"/q"}""", SingboxConfig.dnsServer("https+local://dns.example.com/q?x=1")))
        assertTrue(Canon.same("""{"type":"udp","tag":"dns-direct","server":"192.0.2.53"}""", SingboxConfig.dnsServer("192.0.2.53")))
        // the old plain-UDP read is gone: the default list asks over DoH
        val c = SingboxConfig.build(LinkParser.parseLink("trojan://pw@a.example.com:443?sni=a.example.com#t"), AppSettings())
        assertEquals("https", c.getJSONObject("dns").getJSONArray("servers").getJSONObject(0).getString("type"))
    }
}
