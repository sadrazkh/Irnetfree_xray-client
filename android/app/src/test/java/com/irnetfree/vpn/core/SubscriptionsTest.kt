package com.irnetfree.vpn.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.StringReader
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException

/**
 * Which path a subscription fetch takes, and what it says when both fail.
 *
 * The bug this pins: our own package is excluded from the VPN, so a fetch left
 * over the raw ISP network even while the tunnel was up, and a middlebox
 * answered the panel's TLS handshake. The desktop, whose whole system is inside
 * the TUN, fetched the same URL through the tunnel and worked — so "it works on
 * Windows" was true and told us nothing.
 *
 * The network itself is not testable off a device; the ORDER is, which is why
 * `fetch` takes its single request as a parameter.
 */
class SubscriptionsTest {
    private val ok = Subscriptions.Result(emptyList(), null, emptyList())

    /** Records each (url, socksPort) attempt and fails the ones named. */
    private class Calls(private val failOn: (Int?) -> Exception?) {
        val ports = ArrayList<Int?>()
        val urls = ArrayList<String>()
        fun call(url: String, port: Int?): Subscriptions.Result {
            ports.add(port); urls.add(url)
            failOn(port)?.let { throw it }
            return Subscriptions.Result(emptyList(), null, emptyList())
        }
    }

    @Test fun aBodyPastTheCapFailsInsteadOfFillingTheHeap() {
        assertEquals("abcd", Subscriptions.readCapped(StringReader("abcd"), 4))
        val e = assertThrows(RuntimeException::class.java) { Subscriptions.readCapped(StringReader("abcde"), 4) }
        assertTrue(e.message ?: "", (e.message ?: "").contains("too large"))
    }

    @Test fun withNoTunnelThereIsExactlyOneDirectAttempt() {
        val c = Calls { null }
        Subscriptions.fetch("https://sub.example/x", null, c::call)
        assertEquals(listOf<Int?>(null), c.ports)
        assertEquals(listOf("https://sub.example/x"), c.urls)
        // 0 is "no port", not a port
        val c2 = Calls { null }
        Subscriptions.fetch("https://sub.example/x", 0, c2::call)
        assertEquals(listOf<Int?>(null), c2.ports)
    }

    @Test fun withATunnelItGoesThroughItFirst() {
        val c = Calls { null }
        Subscriptions.fetch("https://sub.example/x", 10808, c::call)
        assertEquals(listOf<Int?>(10808), c.ports)
    }

    @Test fun aTunnelFailureFallsBackToDirect() {
        // A panel that only serves domestic addresses refuses the exit; before
        // the tunnel was ever used this worked, and it must keep working.
        val c = Calls { port -> if (port != null) SSLHandshakeException("handshake") else null }
        Subscriptions.fetch("https://sub.example/x", 10808, c::call)
        assertEquals(listOf<Int?>(10808, null), c.ports)
    }

    @Test fun bothFailingReportsBothAndNamesThePathsApart() {
        val c = Calls { port ->
            if (port != null) SSLHandshakeException("Chain validation failed")
            else UnknownHostException("sub.example")
        }
        val e = runCatching { Subscriptions.fetch("https://sub.example/x", 10808, c::call) }.exceptionOrNull()
        assertEquals(listOf<Int?>(10808, null), c.ports)
        val msg = e?.message ?: ""
        assertTrue("says the handshake failed: $msg", msg.contains("TLS handshake failed"))
        assertTrue("keeps the core's own words: $msg", msg.contains("Chain validation failed"))
        assertTrue("reports the direct attempt too: $msg", msg.contains("Off the tunnel"))
        assertTrue("and what went wrong there: $msg", msg.contains("Could not resolve"))
    }

    @Test fun everyFailureTellsTheUserWhichNetworkItWasOn() {
        val viaTunnel = Subscriptions.explain(SSLHandshakeException("x"), 10808)
        val direct = Subscriptions.explain(SSLHandshakeException("x"), null)
        assertTrue(viaTunnel.contains("Through the tunnel"))
        assertTrue(direct.contains("Over your normal network"))
        // A timeout and a name failure are different problems and read differently.
        assertTrue(Subscriptions.explain(SocketTimeoutException(), null).contains("Timed out"))
        assertTrue(Subscriptions.explain(UnknownHostException("h"), null).contains("resolve"))
        // Anything we do not recognise still reaches the user unedited.
        assertEquals("HTTP 403", Subscriptions.explain(RuntimeException("HTTP 403"), null))
    }

    /*
     * The resolver order. TrustedDns believes the OS unless every answer is in a
     * range no public server can be in; a censor that answers with a PUBLIC
     * address of its own passes that test, and the handshake then fails against
     * a machine that was never the panel — which is what the owner hit. For a
     * subscription host the DoH answer wins, and the OS is only the fallback.
     */
    @Test fun aLiteralAddressIsNotLookedUpAtAll() {
        val ips = Subscriptions.TrustedResolver.lookup("93.184.216.34")
        assertEquals(listOf("93.184.216.34"), ips.map { it.hostAddress })
    }

    @Test fun theAddressUsedIsRememberedForTheFailureReport() {
        Subscriptions.TrustedResolver.lookup("93.184.216.34")
        val seen = synchronized(Subscriptions.TrustedResolver.lastSeen) {
            Subscriptions.TrustedResolver.lastSeen["93.184.216.34"]
        }
        assertTrue("records what it handed out: $seen", seen != null && seen.contains("93.184.216.34"))
    }

    /*
     * Redirects, as the desktop decides them (subscription.js redirectTarget),
     * from the fixture its test reads too. OkHttp followed every one itself,
     * an https subscription sent to plain http included: whoever answered with
     * that 302 — a captive portal, anyone on the path — got the next request,
     * the panel's secret URL, in the clear (KI-077).
     */
    @Test fun redirects_theDesktopsDecisions_sharedFixture() {
        val f = File("../../tests/fixtures/subscription/redirects.json")
        if (!f.isFile) fail("missing shared fixture ../../tests/fixtures/subscription/redirects.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        val fx = JSONObject(f.readText(Charsets.UTF_8))
        assertEquals(fx.getInt("maxRedirects"), Subscriptions.MAX_REDIRECTS)
        val follow = fx.getJSONArray("follow")
        assertTrue(follow.length() > 0)
        for (i in 0 until follow.length()) {
            val c = follow.getJSONObject(i)
            val from = c.getString("from"); val location = c.getString("location")
            assertEquals("$from → $location", c.getString("to"), Subscriptions.redirectTarget(from, location))
        }
        val refuse = fx.getJSONArray("refuse")
        assertTrue(refuse.length() > 0)
        for (i in 0 until refuse.length()) {
            val c = refuse.getJSONObject(i)
            val from = c.getString("from"); val location = c.getString("location")
            val e = assertThrows(RuntimeException::class.java) { Subscriptions.redirectTarget(from, location) }
            val msg = e.message ?: ""
            assertTrue("$from → $location: $msg", msg.contains(c.getString("error")))
        }
    }

    /*
     * The User-Agent (plan 06 I1, the owner's OQ-27): each subscription picks
     * one; the desktop's subscription.js holds the same ids and headers to the
     * same fixture. A record without one — every record stored before — is
     * v2rayNG, what this app always sent, so no phone's list changes by itself.
     */
    private fun policy(): JSONObject {
        val f = File("../../tests/fixtures/subscription/http-policy.json")
        if (!f.isFile) fail("missing shared fixture ../../tests/fixtures/subscription/http-policy.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        return JSONObject(f.readText(Charsets.UTF_8))
    }

    @Test fun userAgents_theSharedFixtures_I1() {
        val fx = policy()
        val agents = fx.getJSONObject("userAgents")
        assertEquals(agents.keys().asSequence().toSet(), Subscriptions.USER_AGENTS.keys)
        for (id in agents.keys()) assertEquals(id, agents.getString(id), Subscriptions.userAgentOf(id))
        assertEquals(fx.getString("defaultUserAgent"), Subscriptions.DEFAULT_USER_AGENT)
        val unknown = fx.getJSONObject("unknownUserAgent")
        assertEquals(unknown.getString("header"), Subscriptions.userAgentOf(unknown.getString("id")))
        assertEquals(fx.getBoolean("autoUpdateMissing"), Subscription.fromJson(JSONObject().put("id", "s").put("url", "u")).autoUpdate)
    }

    @Test fun aStoredSubscriptionWithoutAnAgentIsV2rayNG_andAChosenOneRoundTrips_I1() {
        val old = Subscription.fromJson(JSONObject().put("id", "s").put("name", "S").put("url", "https://a.example/s"))
        assertEquals(Subscriptions.DEFAULT_USER_AGENT, old.userAgent)
        assertEquals("v2rayNG/1.9.5", Subscriptions.userAgentOf(old.userAgent))
        val chosen = old.copy(userAgent = "xrayclient")
        assertEquals("xrayclient", Subscription.fromJson(chosen.toJson()).userAgent)
        assertEquals(old, Subscription.fromJson(old.toJson()))
    }

    @Test fun aRefusedRedirectNamesNoUrl_andReachesTheUserAsItIs() {
        for (to in listOf("http://portal.example/login?t=0123456789abcdef", " http://portal.example/login ")) {
            val e = assertThrows(RuntimeException::class.java) { Subscriptions.redirectTarget("https://a.example/sub/0123456789abcdef", to) }
            val msg = e.message ?: ""
            assertTrue("$to: $msg", msg.contains("refused redirect from https to http"))
            assertFalse("the refusal names no URL: $msg", msg.contains("portal.example") || msg.contains("0123"))
            assertEquals(msg, Subscriptions.explain(e, null))
        }
    }

    @Test fun okHttpFollowsNoRedirectItself_theFetchAsksRedirectTargetAtEachHop() {
        // Left on, OkHttp would have followed the hop to http before anything here was asked.
        for (c in listOf(Subscriptions.clientFor(null), Subscriptions.clientFor(null, fragment = true), Subscriptions.clientFor(10808))) {
            assertFalse(c.followRedirects)
            assertFalse(c.followSslRedirects)
        }
    }

    /*
     * A subscription added without a name (a pasted link never asks for one)
     * was named after its URL's first 24 or 30 characters — with a short host,
     * the start of the token path — and the name goes into the log people
     * share. The desktop names it after its host.
     */
    @Test fun aNamelessSubscriptionIsNamedAfterItsHost_neverItsUrl() {
        assertEquals("sub.example", Subscriptions.defaultName("https://sub.example/s/0123456789abcdef"))
        assertEquals("sub.example", Subscriptions.defaultName("  https://user@SUB.example:8443/s/0123456789abcdef?x=1  "))
        assertEquals("[2001:db8::1]", Subscriptions.defaultName("https://[2001:db8::1]:2096/s/abc"))
        // no host to name it after: a fixed word, never the text itself
        I18n.setLang("en")
        try {
            assertEquals("Subscription", Subscriptions.defaultName("not a url/0123456789abcdef"))
        } finally {
            I18n.setLang("fa")
        }
        assertFalse(Subscriptions.defaultName("not a url/0123456789abcdef").contains("0123"))
    }

    @Test fun theLogNamesASubscriptionByItsNameAndHost_aNameThatIsTheUrlsStartByItsHostAlone() {
        val url = "https://s.example/sub/0123456789abcdef0123456789"
        assertEquals("\"My panel\" (s.example)", Subscriptions.forLog("My panel", url))
        // what the two add sheets named a nameless one before defaultName — still in stores saved then
        assertEquals("s.example", Subscriptions.forLog(url.take(30), url))
        assertEquals("s.example", Subscriptions.forLog(url.take(24), url))
        assertFalse(Subscriptions.forLog(url.take(30), url).contains("0123"))
        // the new default name reads as it is
        assertEquals("\"s.example\" (s.example)", Subscriptions.forLog(Subscriptions.defaultName(url), url))
        assertEquals("s.example", Subscriptions.forLog("", url))
        assertEquals("\"x\" (?)", Subscriptions.forLog("x", "not a url"))
    }
}
