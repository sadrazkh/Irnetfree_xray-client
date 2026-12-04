package com.irnetfree.vpn.vpn

import java.util.concurrent.atomic.AtomicLong

/**
 * The tunnel service's generation: moved on by every connect and every
 * disconnect, so a prepare or a start that carries an older value knows it was
 * overtaken. [ifCurrent] checks and acts under the lock every move takes: an
 * unattended start's "Connecting…" can then never land after the disconnect
 * that overtook it (whose Not connected comes after its move) — checked first
 * and set after, it stayed up for good.
 */
class Generation {
    private val value = AtomicLong(0)
    @Volatile private var stopped = -1L

    fun get(): Long = value.get()

    /** A connect. */
    fun next(): Long = synchronized(this) { value.incrementAndGet() }

    /**
     * A connect, with its "Connecting…" put up under the same lock: an older
     * start's check-and-write (ifCurrent) then lands wholly before the move or
     * is refused after it — never between the two, where its Connected (or its
     * error) went up over the newer connect's Connecting.
     */
    fun next(show: () -> Unit): Long = synchronized(this) { value.incrementAndGet().also { show() } }

    /** A disconnect, remembered as one ([stopLatest]). */
    fun stop(): Long = synchronized(this) { value.incrementAndGet().also { stopped = it } }

    /** Run [show] only while [gen] is still the current generation; true when it ran. */
    fun ifCurrent(gen: Long, show: () -> Unit): Boolean = synchronized(this) {
        if (gen != value.get()) false else { show(); true }
    }

    /** Run [show] only while the latest move is a disconnect ([stopLatest], checked under the lock); true when it ran. */
    fun ifStopped(show: () -> Unit): Boolean = synchronized(this) {
        if (value.get() != stopped) false else { show(); true }
    }

    /**
     * Read under the lock every move takes: what a move wrote beside the
     * generation ([next] with a show) is then seen whole or not at all — never
     * the new generation without what came with it.
     */
    fun <T> under(look: () -> T): T = synchronized(this) { look() }

    /** The latest move was a disconnect: no connect is pending, so a "Connecting…" still up is nobody's. */
    val stopLatest: Boolean get() = value.get() == stopped

    companion object {
        /**
         * Does a stop for generation [cmd] reach the tunnel a connect of
         * generation [session] brought up (null = none is up)? Only one from
         * that connect or an older one. The service runs every command in
         * order, but a stop can still be SENT late — a connect that failed on
         * its own thread sends one for whatever an older connect left up, and
         * a newer connect can be up by the time it runs. It must not take that
         * one down: the last thing asked for would lose to an earlier one.
         */
        fun reaches(cmd: Long, session: Long?): Boolean = session == null || session <= cmd
    }
}
