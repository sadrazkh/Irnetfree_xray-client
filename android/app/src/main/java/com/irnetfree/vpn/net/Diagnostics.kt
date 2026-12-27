package com.irnetfree.vpn.net

import com.irnetfree.vpn.core.SniffRules
import org.json.JSONObject
import java.io.IOException
import java.io.Reader
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.URL

/**
 * Ping / latency / egress-IP checks. All calls block — run on Dispatchers.IO.
 *
 * IMPORTANT: our own app is excluded from the VPN (so xray's sockets can bypass
 * the tunnel), which means a DIRECT request from us shows the real IP, not the
 * exit. To see the tunnel's exit we must go THROUGH the local SOCKS inbound — so
 * the IP/latency checks take a `socksPort` and dial via 127.0.0.1:socksPort when
 * connected.
 */
object Diagnostics {

    data class IpInfo(val ok: Boolean, val ip: String = "", val country: String = "", val countryCode: String = "", val isp: String = "", val error: String = "", val city: String = "",
                      val lat: Double? = null, val lon: Double? = null)

    /** TCP handshake time to host:port in ms, or -1 on failure. */
    fun tcpPing(host: String, port: Int, timeout: Int = 4000): Long {
        return try {
            val t0 = System.nanoTime()
            Socket().use { it.connect(InetSocketAddress(host, port), timeout) }
            (System.nanoTime() - t0) / 1_000_000
        } catch (e: Exception) { -1 }
    }

    /**
     * Real HTTP round-trip. When `socksPort` is set, it goes through the tunnel.
     * `fresh`: on a connection of its own, closed after it (`Connection: close`)
     * — never one kept alive from the request before. The mux test needs that:
     * its second request has to be a second stream through the core's mux.
     */
    fun httpLatency(socksPort: Int? = null, url: String = "https://cp.cloudflare.com/generate_204", timeout: Int = 9000, fresh: Boolean = false): Long {
        return try {
            val t0 = System.nanoTime()
            val c = open(url, timeout, proxyFor(socksPort)); c.requestMethod = "GET"
            if (fresh) c.setRequestProperty("Connection", "close")
            c.responseCode; c.disconnect()
            (System.nanoTime() - t0) / 1_000_000
        } catch (e: Exception) { -1 }
    }

    /**
     * What a server test uploads: 200 KB (the owner's OQ-24, 2026-12-04, plan 04
     * R17). It was 800 KB — "test all" over 50 servers sent about 40 MB of
     * mobile data.
     */
    const val UPLOAD_BYTES = 200_000

    /**
     * Upload latency: time (ms) to POST `sizeBytes` THROUGH the given SOCKS port,
     * or -1 on failure. Lower = faster upload. Used to compare configs (upload is
     * often the slow/broken side even when download latency looks fine).
     */
    fun uploadTest(socksPort: Int, sizeBytes: Int = UPLOAD_BYTES, timeout: Int = 15000): Long {
        val proxy = proxyFor(socksPort) ?: return -1
        return try {
            val c = open("https://speed.cloudflare.com/__up", timeout, proxy)
            c.requestMethod = "POST"; c.doOutput = true; c.setFixedLengthStreamingMode(sizeBytes)
            c.setRequestProperty("Content-Type", "application/octet-stream")
            val t0 = System.nanoTime()
            val buf = ByteArray(16384)
            c.outputStream.use { os -> var sent = 0; while (sent < sizeBytes) { val n = minOf(buf.size, sizeBytes - sent); os.write(buf, 0, n); sent += n }; os.flush() }
            c.responseCode
            c.disconnect()
            (System.nanoTime() - t0) / 1_000_000
        } catch (e: Exception) { -1 }
    }

    /**
     * A test's upload leg after its download leg [down] (ms; -1 = it failed):
     * null — not run — when the download failed or was not measured, without
     * calling [upload]; otherwise what [upload] measured (-1 when the upload
     * itself failed). A server the round trip could not reach is not sent the
     * upload as well, and its result says so instead of a failure that reads
     * like the server's (the owner's OQ-24, plan 04 R17).
     */
    fun uploadAfter(down: Long?, upload: () -> Long): Long? = if (down == null || down < 0) null else upload()

    /** Egress IP + geo. Pass the SOCKS port when connected to see the exit IP. */
    fun ipInfo(socksPort: Int? = null, stillCurrent: () -> Boolean = { true }): IpInfo {
        if (socksPort != null && socksPort !in 1..65535) return IpInfo(false, error = "invalid SOCKS port")
        val p = proxyFor(socksPort)
        // A manual direct check may have been superseded while waiting for a provider.
        for (provider in listOf(::ipwhois, ::ipapiCo)) {
            if (!stillCurrent()) return IpInfo(false, error = "session changed")
            provider(p)?.let { if (it.ok) return it }
        }
        return IpInfo(false, error = "all IP providers failed")
    }

    // Provider data crosses into the UI and connection log. Only accept a single
    // literal address, and never let a missing field become the string "null".
    internal fun parseExit(o: JSONObject, fallback: Boolean): IpInfo? {
        fun clean(from: JSONObject?, key: String) = (from?.opt(key) as? String).orEmpty().take(96)
            .filter { !it.isISOControl() && Character.getType(it) != Character.FORMAT.toInt() }
            .trim().takeUnless { it.equals("null", true) }.orEmpty()
        fun field(key: String) = clean(o, key)
        fun degrees(key: String) = (o.opt(key) as? Number)?.toDouble()?.takeIf { it in -180.0..180.0 }
        if (o.optBoolean("error") || !o.optBoolean("success", true)) return null
        val ip = (o.opt("ip") as? String)?.trim() ?: return null
        if (ip.length !in 2..45 || '/' in ip || !SniffRules.isIpLiteral(ip)) return null
        val code = field("country_code").uppercase(java.util.Locale.ROOT)
            .takeIf { it.length == 2 && it.all { c -> c in 'A'..'Z' } }.orEmpty()
        return IpInfo(true, ip, field(if (fallback) "country_name" else "country"), code,
            if (fallback) field("org") else clean(o.optJSONObject("connection"), "isp"),
            city = field("city"), lat = degrees("latitude"), lon = degrees("longitude"))
    }

    private fun ipwhois(proxy: Proxy?): IpInfo? = try {
        parseExit(JSONObject(httpGet("https://ipwho.is/", proxy = proxy)), fallback = false)
    } catch (e: Exception) { null }

    private fun ipapiCo(proxy: Proxy?): IpInfo? = try {
        parseExit(JSONObject(httpGet("https://ipapi.co/json/", proxy = proxy)), fallback = true)
    } catch (e: Exception) { null }

    private fun proxyFor(socksPort: Int?): Proxy? =
        socksPort?.takeIf { it > 0 }?.let { Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", it)) }

    private fun open(url: String, timeout: Int, proxy: Proxy?): HttpURLConnection {
        val u = URL(url)
        val c = (if (proxy != null) u.openConnection(proxy) else u.openConnection()) as HttpURLConnection
        c.connectTimeout = timeout; c.readTimeout = timeout; c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", "IRNetFree/Android"); c.setRequestProperty("Accept", "application/json")
        return c
    }

    private fun httpGet(url: String, timeout: Int = 9000, proxy: Proxy? = null): String {
        val c = open(url, timeout, proxy)
        c.useCaches = false
        c.setRequestProperty("Cache-Control", "no-cache, no-store")
        c.setRequestProperty("Connection", "close")
        try { return c.inputStream.bufferedReader().use { readCapped(it) } } finally { c.disconnect() }
    }

    /**
     * The whole answer, at most [MAX_ANSWER_CHARS]: an IP-info reply is a few KB,
     * and one without an end must not fill the heap. Past the limit this throws,
     * and the caller's catch counts that provider as failed.
     */
    private fun readCapped(r: Reader): String {
        val out = StringBuilder()
        val buf = CharArray(8192)
        while (true) {
            val n = r.read(buf)
            if (n < 0) break
            if (out.length + n > MAX_ANSWER_CHARS) throw IOException("the answer is too large")
            out.append(buf, 0, n)
        }
        return out.toString()
    }

    private const val MAX_ANSWER_CHARS = 1024 * 1024
}
