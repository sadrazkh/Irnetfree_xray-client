package com.irnetfree.vpn.vpn

import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket

/**
 * Is a loopback port free for a core to bind? A subprocess core's "ready" is
 * "the port answers" — which another app, or an orphan of ours, satisfies just
 * as well — so the port is checked BEFORE the launch, bound exactly as the core
 * will bind it.
 */
object LocalPort {
    /** Every interface — where LAN sharing's inbounds bind (LanShare.LISTEN). */
    const val ANY = "0.0.0.0"

    fun isFree(port: Int, host: String = "127.0.0.1"): Boolean = try {
        ServerSocket().use { it.reuseAddress = true; it.bind(InetSocketAddress(InetAddress.getByName(host), port)) }
        true
    } catch (e: Exception) { false }

    /**
     * Which of [ports] somebody holds on [host] — all asked at once, never
     * waited on: the caller is the tunnel's one worker, and every queued Cancel
     * and connect waits behind it (two waitFree()s were up to four seconds of
     * a "Connecting…" that looked stuck). One second look after [graceMs],
     * for all of them together, covers a core of ours stopped a moment ago
     * that is still letting go. A port free here can still be taken before the
     * core binds it — the caller must survive that too (startTunnel retries
     * without LAN sharing).
     */
    fun takenNow(ports: List<Int>, host: String, graceMs: Long = 150): List<Int> {
        val taken = ports.distinct().filter { p: Int -> !isFree(p, host) }
        if (taken.isEmpty() || graceMs <= 0L) return taken
        try { Thread.sleep(graceMs) } catch (e: InterruptedException) { return taken }
        return taken.filter { p: Int -> !isFree(p, host) }
    }

    /** Wait a moment for a port to come free: the core just stopped may still be letting go of it. */
    fun waitFree(port: Int, timeoutMs: Long = 3000, host: String = "127.0.0.1"): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!isFree(port, host)) {
            if (System.currentTimeMillis() >= deadline) return false
            try { Thread.sleep(100) } catch (e: InterruptedException) { return false }
        }
        return true
    }

    /** Does something accept a connection on [host]:[port] now? Asked within [timeoutMs]. */
    fun answers(port: Int, timeoutMs: Int = 300, host: String = "127.0.0.1"): Boolean = try {
        Socket().use { s: Socket -> s.connect(InetSocketAddress(host, port), timeoutMs.coerceAtLeast(1)); true }
    } catch (e: Exception) { false }

    /**
     * Wait until a core's inbound on [port] accepts a connection: true as soon
     * as it does, false once [timeoutMs] is up or [alive] says the core is gone
     * (the plan 04 R2 and R6 wait, where three loops of their own and one fixed
     * 600 ms sleep were). Looks every [stepMs]. Connects a socket on the
     * calling thread: never the main one (Android refuses any socket there,
     * loopback included, and the wait would always say no).
     */
    fun waitOpen(port: Int, timeoutMs: Long, stepMs: Long = 150, host: String = "127.0.0.1", alive: () -> Boolean = { true }): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            if (!alive()) return false
            val left = deadline - System.currentTimeMillis()
            if (left <= 0L) return false
            if (answers(port, minOf(left, 300L).toInt(), host)) return true
            val nap = minOf(stepMs, deadline - System.currentTimeMillis())
            if (nap > 0L) try { Thread.sleep(nap) } catch (e: InterruptedException) { return false }
        }
    }

    /**
     * A loopback port free right now and none of [avoid]: the system's pick,
     * asked up to three times; 0 when none could be had. One helper where the
     * service and the tester each had their own.
     */
    fun free(avoid: Set<Int> = emptySet()): Int {
        repeat(3) {
            val p = try { ServerSocket(0).use { ss: ServerSocket -> ss.localPort } } catch (e: Exception) { 0 }
            if (p > 0 && p !in avoid) return p
        }
        return 0
    }
}
