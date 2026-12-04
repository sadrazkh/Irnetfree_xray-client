package com.irnetfree.vpn.core

import okhttp3.ConnectionSpec
import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.io.Reader
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException

/**
 * Fetches a subscription URL and parses it into servers + usage info.
 *
 * WHICH PATH a fetch takes is SubFetch's decision, not this file's (the
 * tunnel, a throwaway core, or the network directly). The TLS itself is
 * Conscrypt's, installed by IRApp so that TLS 1.3 exists on every Android —
 * the owner's panel is behind a Cloudflare zone that accepts nothing older,
 * and the platform TLS on Android 8/9 has nothing newer, which is what every
 * "Handshake failed" here actually was. What is left in this file is the
 * request itself and the three things that make a direct one as survivable
 * as it can be:
 *
 *  - THE RESOLVER (TrustedResolver below). DoH first, the OS second.
 *  - THE RETRY. An SSL failure is tried again with the ClientHello split across
 *    TCP segments (FragmentedSocketFactory), which is the one thing a client
 *    can do about a middlebox matching on the SNI without a tunnel to hide in.
 *  - THE REPORT. A failure names the address reached and the certificate that
 *    came back, because "handshake failed" cannot tell a censored panel from a
 *    broken one. Through a SOCKS route none of it applies: OkHttp leaves the
 *    name unresolved on purpose, so the core resolves and dials it at the far end.
 *
 * TLS stays permissive (MODERN + COMPATIBLE + CLEARTEXT) because many panels
 * are old. A v2rayNG-style User-Agent makes them return the base64 config list
 * AND the Subscription-Userinfo usage header; each subscription can choose
 * another ([USER_AGENTS]).
 */
object Subscriptions {

    data class Usage(val upload: Long, val download: Long, val total: Long, val expire: Long)
    data class Result(val servers: List<ServerConfig>, val usage: Usage?, val errors: List<String>)

    /**
     * The User-Agents a subscription can be fetched with, by id (plan 06 I1,
     * the owner's OQ-27; the desktop's subscription.js USER_AGENTS, both held
     * to tests/fixtures/subscription/http-policy.json). A panel picks its
     * answer by it: to v2rayNG common panels send the links and the usage
     * header [Assumption: not tried against each panel]; to XrayClient — the
     * desktop's agent until now — some send full Xray JSON configs.
     */
    val USER_AGENTS: Map<String, String> = linkedMapOf(
        "v2rayng" to "v2rayNG/1.9.5",
        "xrayclient" to "XrayClient/1.0 (subscription)"
    )

    /** A new subscription's, and a stored one's without the key: what this app always sent. */
    const val DEFAULT_USER_AGENT = "v2rayng"

    /** The header for a subscription's [Subscription.userAgent]: the default for an id this version does not know. */
    fun userAgentOf(id: String): String = USER_AGENTS[id] ?: USER_AGENTS.getValue(DEFAULT_USER_AGENT)

    /**
     * What a subscription added without a name is called: its URL's host, else
     * a fixed word (the desktop's `hostnameOf(url) || 'Subscription'`). It was
     * the URL's first 24 or 30 characters — with a short host, the start of the
     * path, which is the panel's secret token — and the name goes into the log
     * people share ([forLog]).
     */
    fun defaultName(url: String): String = DeepLink.hostOf(url.trim()) ?: t("subs.defaultName")

    /**
     * A subscription as the log names it: its name and its host, never its URL.
     * A name that is the start of its own URL — what a nameless one was called
     * before [defaultName], and still is in a store saved then — is left out:
     * the host alone.
     */
    fun forLog(name: String, url: String): String {
        val host = DeepLink.hostOf(url.trim()) ?: "?"
        val n = name.trim()
        return if (n.isEmpty() || url.trim().startsWith(n)) host else "\"$n\" ($host)"
    }

    /**
     * DoH first, the platform second — the opposite of TrustedDns's own order,
     * and deliberately so.
     *
     * TrustedDns believes the OS unless every answer lands in a range no public
     * server can be in (198.18/15 and friends). That catches a fake-IP gateway.
     * It does not catch what a subscription host actually gets, which is a
     * PUBLIC address belonging to the censor: perfectly routable, not suspect by
     * any test of the number itself, and the TLS handshake then fails because
     * the machine it reaches was never the panel. A subscription URL is exactly
     * the name worth spending one extra round trip on, so it is asked of a DoH
     * resolver over HTTPS — whose own certificate the platform verifies, so the
     * middlebox cannot answer for it either — and the OS is the fallback, not
     * the default.
     */
    internal object TrustedResolver : Dns {
        /** The last address set handed out, per host — for the failure report. */
        val lastSeen = HashMap<String, String>()

        override fun lookup(hostname: String): List<InetAddress> {
            val doh = dohAddresses(hostname)
            val chosen = if (doh.isNotEmpty()) doh else TrustedDns.resolveHost(hostname, ipv6 = true).ips
            // IPv4 first: OkHttp dials these in order, and a phone with a broken
            // v6 path (or a router VPN carrying only v4) spends the timeout on the
            // v6 addresses before reaching one that works. Both are kept.
            val ips = chosen.mapNotNull { runCatching { InetAddress.getByName(it) }.getOrNull() }
                .sortedBy { it is java.net.Inet6Address }
            val via = if (doh.isNotEmpty()) "doh" else "os"
            // Nothing usable: the platform lookup, so this can only ever add
            // answers and never remove ones that already worked.
            if (ips.isEmpty()) return Dns.SYSTEM.lookup(hostname)
            synchronized(lastSeen) { lastSeen[hostname] = ips.joinToString(", ") { it.hostAddress ?: "?" } + " ($via)" }
            return ips
        }

        private fun dohAddresses(hostname: String): List<String> {
            if (DnsPlan.isIp(hostname)) return listOf(hostname)
            for (url in TrustedDns.DEFAULT_DOH) {
                val out = ArrayList<String>()
                for (type in listOf("A", "AAAA")) {
                    for (ip in TrustedDns.dohQuery(url, hostname, type, 4000)) if (ip !in out) out.add(ip)
                }
                if (out.isNotEmpty()) return out
            }
            return emptyList()
        }
    }

    /**
     * OkHttp follows no redirect itself: [request] does, one hop at a time,
     * through [redirectTarget]. Left to OkHttp (followRedirects +
     * followSslRedirects) an https subscription redirected to plain http was
     * followed, and the next request — the panel's secret URL — went out in
     * the clear; with followSslRedirects off alone, OkHttp hands back the 302
     * and the user reads "HTTP 302", and an http → https upgrade is lost too.
     */
    internal fun clientFor(socksPort: Int?, fragment: Boolean = false): OkHttpClient {
        val b = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .callTimeout(35, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(true)
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.COMPATIBLE_TLS, ConnectionSpec.CLEARTEXT))
        if (socksPort != null && socksPort > 0) {
            // The tunnel's inbound asks for the session's credentials: OkHttp
            // hands a SOCKS proxy to java.net's own Socket(Proxy), whose RFC 1929
            // step gets them from LocalProxyAuth. A throwaway core's port is open.
            b.proxy(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", socksPort)))
        } else {
            b.dns(TrustedResolver)
            // The raw socket under the TLS one: splitting its first write splits
            // the ClientHello, so the SNI is not wholly inside any one segment.
            if (fragment) b.socketFactory(FragmentedSocketFactory())
        }
        return b.build()
    }

    // One client per shape, so connections and the pool are reused across refreshes.
    private val direct: OkHttpClient by lazy { clientFor(null) }
    private val fragmented: OkHttpClient by lazy { clientFor(null, fragment = true) }
    private var tunnelled: Pair<Int, OkHttpClient>? = null
    @Synchronized private fun client(socksPort: Int?): OkHttpClient {
        if (socksPort == null || socksPort <= 0) return direct
        tunnelled?.let { (port, c) -> if (port == socksPort) return c }
        val c = clientFor(socksPort)
        tunnelled = socksPort to c
        return c
    }

    /**
     * Blocking network call — run on Dispatchers.IO.
     *
     * Through the tunnel first when there is one, then directly. Both are worth
     * trying and neither is always right: a censored panel is only reachable
     * through the tunnel, while a panel that only serves domestic addresses is
     * only reachable off it. Whichever answers, answers; the error reported is
     * the one from the attempt that had the better chance.
     *
     * @param socksPort the core's local SOCKS inbound when the tunnel is up;
     *   null fetches directly and is then the only attempt.
     * @param call     the single request, injectable so the order above can be
     *   tested without a network; null = the real one.
     * @param userAgent the header the request sends ([userAgentOf] of the
     *   subscription's own choice).
     */
    fun fetch(url: String, socksPort: Int? = null, call: ((String, Int?) -> Result)? = null,
              userAgent: String = userAgentOf(DEFAULT_USER_AGENT)): Result {
        val one: (String, Int?) -> Result = call ?: { u: String, p: Int? -> attempt(u, p, userAgent) }
        val viaTunnel = socksPort != null && socksPort > 0
        if (!viaTunnel) {
            try { return one(url, null) } catch (plain: Exception) {
                // One retry with the ClientHello split across segments — for a
                // middlebox matching on the SNI. (Not for a server that wants a
                // newer TLS than the device has; Conscrypt in IRApp covers that.)
                if (plain is SSLException) {
                    try { return attemptFragmented(url, userAgent) } catch (frag: Exception) {
                        throw RuntimeException(explain(plain, null) + "  Split ClientHello: " + explain(frag, null) + whoAnswered(url, plain), plain)
                    }
                }
                throw RuntimeException(explain(plain, null) + whoAnswered(url, plain), plain)
            }
        }
        return try {
            one(url, socksPort)
        } catch (tunnelFailure: Exception) {
            try {
                try { one(url, null) } catch (plain: Exception) {
                    if (plain is SSLException) attemptFragmented(url, userAgent) else throw plain
                }
            } catch (directFailure: Exception) {
                // Say both, in the order the user should act on them.
                throw RuntimeException(
                    explain(tunnelFailure, socksPort) + "  Off the tunnel: " + explain(directFailure, null) + whoAnswered(url, directFailure),
                    tunnelFailure
                )
            }
        }
    }

    /** The same request with the ClientHello split across segments. */
    private fun attemptFragmented(url: String, userAgent: String): Result = request(url, fragmented, userAgent)

    private fun attempt(url: String, socksPort: Int?, userAgent: String): Result = request(url, client(socksPort), userAgent)

    /** Redirects one fetch follows at most (the desktop's fetchUrl: 5). */
    internal const val MAX_REDIRECTS = 5

    /**
     * The whole fetch, every redirect included, against one clock: what the
     * client's callTimeout gave when OkHttp followed the redirects inside one
     * call. Each hop is a call of its own now, and gets what is left.
     */
    private const val FETCH_BUDGET_MS = 35_000L

    private fun request(url: String, http: OkHttpClient, userAgent: String): Result {
        var current = url.trim()
        var redirectsLeft = MAX_REDIRECTS
        val deadline = System.currentTimeMillis() + FETCH_BUDGET_MS
        while (true) {
            val req = Request.Builder()
                .url(current)
                .header("User-Agent", userAgent)
                .header("Accept", "*/*")
                .build()
            val left = deadline - System.currentTimeMillis()
            if (left <= 0) throw SocketTimeoutException("timeout")
            val call = http.newCall(req)
            call.timeout().timeout(left, TimeUnit.MILLISECONDS)
            val next: String = call.execute().use { resp ->
                // OkHttp header lookup is case-insensitive.
                val location: String = resp.header("Location") ?: ""
                if (resp.code in 300..399 && location.isNotBlank()) {
                    if (redirectsLeft <= 0) throw RuntimeException("too many redirects")
                    redirectTarget(current, location)
                } else {
                    if (!resp.isSuccessful) throw RuntimeException("HTTP ${resp.code}")
                    // charStream: the charset and BOM handling of string(), without its unlimited read
                    val body = resp.body?.charStream()?.let { r: Reader -> readCapped(r) } ?: ""
                    if (body.isBlank()) throw RuntimeException("empty response")
                    val (servers, errors) = LinkParser.parseMany(body)
                    val usage = parseUserInfo(resp.header("subscription-userinfo"))
                    return Result(servers, usage, errors)
                }
            }
            current = next
            redirectsLeft--
        }
    }

    /**
     * Where a redirect from [from] leads: [location] resolved against it (the
     * desktop's subscription.js redirectTarget). Refused when it would leave
     * https for plain http: whoever answered the TLS request with a 302 — a
     * captive portal, anyone on the path — must not get the next request, the
     * subscription's secret URL, in the clear. A scheme other than http(s) is
     * refused too. https → https, http → http and the upgrade http → https are
     * followed. Pure: the JVM tests pin it without a network.
     */
    internal fun redirectTarget(from: String, location: String): String {
        val base = from.trim().toHttpUrlOrNull() ?: throw RuntimeException("invalid url")
        // null: not a URL, or one OkHttp cannot fetch (ftp:, a javascript: link …)
        val next = base.resolve(location.trim()) ?: throw RuntimeException("refused redirect to " + schemeOf(location))
        if (base.scheme == "https" && next.scheme != "https")
            throw RuntimeException("refused redirect from https to http (the subscription's link would have gone out unencrypted)")
        return next.toString()
    }

    /** The scheme [location] names ("ftp:"), for the refusal; never the rest of it, which may hold a token. */
    private fun schemeOf(location: String): String =
        Regex("^\\s*([A-Za-z][A-Za-z0-9+.-]*):").find(location)?.groupValues?.get(1)?.lowercase()?.let { s: String -> "$s:" }
            ?: "an address that cannot be read"

    /** Far past any real subscription; a body beyond it is a broken or hostile server. */
    internal const val MAX_BODY_CHARS = 16 * 1024 * 1024

    /**
     * [r] to its end, at most [max] characters. A body without limit was an
     * OutOfMemoryError, which nothing on the fetch's path catches. Past the
     * limit this fails like any other bad answer ("HTTP 500", "empty response").
     */
    internal fun readCapped(r: Reader, max: Int = MAX_BODY_CHARS): String {
        val out = StringBuilder()
        val buf = CharArray(8192)
        while (true) {
            val n = r.read(buf)
            if (n < 0) break
            if (out.length + n > max) throw RuntimeException("The subscription is too large (over ${MAX_BODY_CHARS / (1024 * 1024)} MB)")
            out.append(buf, 0, n)
        }
        return out.toString()
    }

    /**
     * Turn a transport failure into the sentence that tells the user what to do.
     * "Handshake failed" on its own is what sent this bug round in circles: it
     * reads like a broken panel when it is the network in front of it.
     */
    internal fun explain(e: Exception, socksPort: Int?): String {
        val tunnelled = socksPort != null && socksPort > 0
        val hint = if (tunnelled) "Through the tunnel — try another server, or open the link in a browser to check the panel itself."
                   else "Over your normal network — connect first, or the panel may be blocked by your ISP."
        return when (e) {
            is SSLHandshakeException, is SSLException ->
                "TLS handshake failed. $hint (${causeChain(e)}; ${tlsHere()})"
            is UnknownHostException ->
                "Could not resolve the subscription host. $hint"
            is SocketTimeoutException ->
                "Timed out reaching the subscription. $hint"
            is IOException ->
                "${e.message ?: "network error"} — $hint"
            else -> e.message ?: e.toString()
        }
    }

    /**
     * After a TLS failure, dial the host again with verification off and report
     * the certificate that came back. "Handshake failed" cannot distinguish a
     * censored panel from a broken one; the name on the certificate can. Also
     * reports the address we resolved to, since a poisoned answer is the other
     * half of the same story.
     */
    private fun whoAnswered(url: String, e: Exception): String {
        if (e !is SSLException) return ""
        val u = runCatching { java.net.URI(url.trim()) }.getOrNull() ?: return ""
        val host = u.host ?: return ""
        val port = if (u.port > 0) u.port else if (u.scheme.equals("http", true)) 80 else 443
        val resolved = synchronized(TrustedResolver.lastSeen) { TrustedResolver.lastSeen[host] }
        val cert = CertPin.describeLeaf(host, port, host)
        return "  [$host" + (if (resolved != null) " -> $resolved" else "") + "; $cert]"
    }

    /**
     * Every message down the cause chain. The platform's SSLHandshakeException
     * says "Handshake failed" and keeps the reason — a TLS alert number, an
     * OpenSSL error string — one level down, which is where five releases of
     * guessing could have ended.
     */
    internal fun causeChain(e: Throwable): String {
        val parts = ArrayList<String>()
        var t: Throwable? = e
        var n = 0
        while (t != null && n++ < 5) {
            val m = (t.message ?: t.javaClass.simpleName).replace(Regex("\\s+"), " ").trim()
            if (m.isNotEmpty() && parts.none { it == m }) parts.add(m)
            t = t.cause
        }
        return parts.joinToString(" <- ")
    }

    /** What this device can speak, so a server that wants more is visible as such. */
    internal fun tlsHere(): String = try {
        val p = javax.net.ssl.SSLContext.getDefault().supportedSSLParameters.protocols
            .filter { it.startsWith("TLS") }.joinToString("/") { it.removePrefix("TLSv") }
        val provider = java.security.Security.getProviders().firstOrNull()?.name ?: "?"
        "this device: TLS $p via $provider, Android API ${android.os.Build.VERSION.SDK_INT}"
    } catch (t: Throwable) { "this device: TLS ?" }

    // "upload=1234; download=5678; total=100000; expire=1699999999"
    private fun parseUserInfo(h: String?): Usage? {
        if (h.isNullOrBlank()) return null
        val m = HashMap<String, Long>()
        for (part in h.split(";")) {
            val kv = part.split("=")
            if (kv.size == 2) kv[0].trim().lowercase().let { k -> kv[1].trim().toLongOrNull()?.let { m[k] = it } }
        }
        if (m.isEmpty()) return null
        return Usage(m["upload"] ?: 0, m["download"] ?: 0, m["total"] ?: 0, m["expire"] ?: 0)
    }
}
