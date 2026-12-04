package com.irnetfree.vpn.vpn


/* The service's pure rules for a session's restarts, retries and holds, kept out of the VpnService so the JVM tests reach them (plan 04, the XrayVpnService.kt split, step 1). */

/**
 * When a START_STICKY restart (the process was killed under a live tunnel)
 * connects by itself again. At once — unless the previous attempt was under
 * two minutes ago: that is a crash loop (a config that takes the core down as
 * it starts, a native crash IRApp's handler never sees), and connecting at
 * once only repeats it. It then waits 30 s, 60 s, then 120 s each time, and
 * keeps trying: giving up left a phone under lockdown with no internet until
 * somebody opened the app.
 */
object StickyRestart {
    /** A restart this soon after the previous attempt is the same crash again. */
    const val WINDOW_MS = 120_000L

    /** How often a waiting restart looks at the clock, in uptime. */
    const val TICK_MS = 5_000L

    /** [attemptAt]: when this restart connects — what the next one measures from. */
    class Next(val streak: Int, val waitMs: Long, val attemptAt: Long)

    /**
     * The wait is counted in elapsed real time — deep sleep included, which a
     * Handler's uptime is not — and looked at every [TICK_MS]: how long until
     * the next look, 0 = [due] has come.
     */
    fun tick(due: Long, now: Long): Long = if (now >= due) 0L else minOf(due - now, TICK_MS)

    /**
     * [lastAttemptAt]/[streak]: what the previous restart stored (0 = none).
     * A restart before that attempt was even due — killed while it waited —
     * counts as the same loop; one from a clock set far back does not.
     */
    fun next(lastAttemptAt: Long, streak: Int, now: Long): Next {
        val gap = now - lastAttemptAt
        val s = if (lastAttemptAt > 0L && gap >= -WINDOW_MS && gap < WINDOW_MS) (streak + 1).coerceAtMost(100) else 0
        val wait = when {
            s <= 0 -> 0L
            s == 1 -> 30_000L
            s == 2 -> 60_000L
            else -> 120_000L
        }
        return Next(s, wait, now + wait)
    }
}

/**
 * A rebuild of a session that was really running — the network watcher's, the
 * stall watchdog's, a group reload, a core that died — and could not come up.
 * It is tried again [TRIES] times on [StickyRestart]'s waits (30 s, 60 s,
 * 120 s), and through those waits the session's TUN stays held, carrying
 * nothing: closed, every app went out around the VPN for as long as the retry
 * took, under a notification that only said it was trying. Three and a half
 * minutes without internet at the most, then it ends one of two ways:
 *  - always-on VPN is set for this app: the TUN is let go and the retry goes
 *    on every 120 s — Android wants this VPN up, and under "Block connections
 *    without VPN" a service that stopped left the phone with no internet until
 *    somebody opened the app;
 *  - otherwise the retries stop, with the error on screen and in a
 *    notification. Retrying for good, with nothing said, was a phone off the
 *    VPN for hours behind a line nobody reads. The TUN then stays held until
 *    the user connects again or stops ([FailHold], the owner's D3); the
 *    session used to end there, and every app went out directly.
 */
object RebuildRetry {
    /** Tries after the first, each with the TUN held through its wait. */
    const val TRIES = 3

    enum class Step {
        /** Wait and try again; the TUN stays held meanwhile. */
        HOLD,
        /** Always-on: the TUN is let go, the retry goes on. */
        OPEN,
        /** Give up: the error, a notification, the service stops. */
        STOP
    }

    /** [failed]: attempts of this rebuild that failed before this one. [alwaysOn]: Android has this app as its always-on VPN. */
    fun step(failed: Int, alwaysOn: Boolean): Step = when {
        failed < TRIES -> Step.HOLD
        alwaysOn -> Step.OPEN
        else -> Step.STOP
    }
}

/**
 * A connect that could not come up, once nothing will try it again by itself
 * (a rebuild's tries are [RebuildRetry]'s) — what becomes of the phone. The
 * reconnect plan's A-H1, under the owner's D5 and D3 (2026-12-03): a Reconnect
 * by hand that failed, a tap on another server whose connect failed, a
 * rebuild out of tries, a core gone for good — each closed the TUN, and every
 * app went out directly over the ISP, the leak the VPN was on for, behind an
 * error. Now, where the phone was inside a tunnel of ours, it stays there:
 * the TUN held, carrying nothing, the error on screen and in the
 * notification with its Stop, until the user connects again or stops. A
 * connect from nothing still ends as before: the phone was outside the VPN
 * already, and nobody asked for it to be cut off.
 */
object FailHold {
    enum class Step {
        /** The TUN stays held — no internet — with the error and a Stop, until the user acts. */
        HOLD,
        /** The TUN closed, the error said, the service stops — as before. */
        END
    }

    /**
     * [inside]: the phone was inside a tunnel of ours when this connect began
     * (a session up, or a TUN held by an earlier failure, and not let go since).
     * [tunHeld]: a TUN of ours holds the phone now. [canHold]: holding means
     * something — not once Android refused the VPN interface (the permission
     * gone, another VPN app in) or the service was destroyed.
     */
    fun step(inside: Boolean, tunHeld: Boolean, canHold: Boolean): Step =
        if (inside && tunHeld && canHold) Step.HOLD else Step.END
}

/**
 * What becomes of a session whose subprocess core (sing-box, Xray-PattN)
 * exited by itself under a live tunnel (plan 04 R13; it was written inline in
 * XrayVpnService.onCoreExit and coreGone). The TUN stays held through all of it.
 *  - RESTART: the core again, same port, same config — unless it was
 *    restarted under [RESTART_WINDOW_MS] ago;
 *  - REBUILD: the whole connection built again, once (a died-again or a
 *    restart that failed) — unless that was done under [REBUILD_EVERY_MS] ago;
 *  - END: the session ends, with the error on screen and in a notification.
 * The clock is elapsed real time; 0 is "never" for both stamps.
 */
object CoreExit {
    /** A core restarted this recently that dies again is gone for good. */
    const val RESTART_WINDOW_MS = 60_000L
    /** A session rebuilt for a core gone this recently ends when it is gone again. */
    const val REBUILD_EVERY_MS = 5 * 60_000L

    enum class Step { RESTART, REBUILD, END }

    /** The core exited: [restartedAt] its last restart in place, [rebuiltAt] the session's last rebuild for a core gone. */
    fun step(restartedAt: Long, rebuiltAt: Long, now: Long): Step =
        if (restartedAt == 0L || now - restartedAt >= RESTART_WINDOW_MS) Step.RESTART else gone(rebuiltAt, now)

    /** The core is gone for good — it died again soon after its restart, or would not start again: rebuilt once, or the end. */
    fun gone(rebuiltAt: Long, now: Long): Step =
        if (rebuiltAt != 0L && now - rebuiltAt < REBUILD_EVERY_MS) Step.END else Step.REBUILD
}

/**
 * How far apart a group's reloads are on the phone (GroupEvict.Evictor's
 * reloadGap; the reconnect plan's A-H5). The desktop takes a set-aside member
 * out of its running core, or puts it back, live (groupLive.js), so a minute
 * there costs nothing. Here each reload is the whole session rebuilt — every
 * connection the apps held is cut — and a group whose members come and go
 * cut them once a minute. Five minutes: whatever changed meanwhile goes in the
 * one reload. The first after a connect still goes at once; a member left in
 * the running config a few minutes more is only knocked on by the core's own
 * check (GroupEvict has why that matters, and over hours, not minutes).
 */
object GroupReload {
    const val GAP_MS = 5 * 60_000L
}

/**
 * Android starts the service for always-on VPN at boot, but also whenever
 * always-on is switched on — or asks again — while this app is already
 * connected or connecting. That start used to rebuild the tunnel regardless:
 * seconds of a tunnel torn down and built again for the very same selection,
 * and a connect still being prepared was overtaken and started over.
 */
object AlwaysOnStart {
    /**
     * Leave the tunnel alone: the latest move is a connect ([askedIsLatest])
     * made for [asked], the selection always-on would connect ([stored]) — and
     * that connect is up ([state] CONNECTED with the tunnel really up,
     * [tunnelUp]) or still on its way (CONNECTING). Anything else — a
     * disconnect last, a failed connect (ERROR), a tunnel for another
     * selection — is connected exactly as before.
     */
    fun leaveAlone(state: ConnState, tunnelUp: Boolean, askedIsLatest: Boolean, asked: String?, stored: String?): Boolean {
        if (!askedIsLatest || asked.isNullOrEmpty() || asked != stored) return false
        return when (state) {
            ConnState.CONNECTED -> tunnelUp
            ConnState.CONNECTING -> true
            else -> false
        }
    }
}
