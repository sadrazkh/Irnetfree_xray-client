package com.irnetfree.vpn.vpn

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.irnetfree.vpn.core.t
import com.irnetfree.vpn.vpn.EngineRestart.KEY_ENGINE_AT
import com.irnetfree.vpn.vpn.EngineRestart.KEY_ENGINE_RESTART
import com.irnetfree.vpn.vpn.EngineRestart.KEY_ENGINE_WHY
import com.irnetfree.vpn.vpn.EngineRestart.restartProcess
import com.irnetfree.vpn.vpn.EngineRestart.uiAway
import com.irnetfree.vpn.vpn.VpnNotifications.notifyError
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.alive
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.generation

/*
 * A stuck engine's way out (plan 04, the XrayVpnService.kt split, step 8;
 * EngineReset holds the rules): the flag a restart leaves for the start after
 * it, what the wedge tick does, and the process restart itself. The tick
 * (wedgeWatch) and the worker it watches stay in the service. The service's
 * calls are unchanged: the instance's functions are extensions of it here,
 * the companion's are this object's, imported by name.
 */

/**
 * The flag restartProcess() wrote for the start after its kill
 * (EngineReset.restartFlag), taken once; null when there is none, or it is
 * stale. The same prefs, on the main thread, as stickyRestartWait reads.
 */
internal fun XrayVpnService.takeEngineRestartFlag(): Pair<String, String>? {
    val p = getSharedPreferences("irnf-service", Context.MODE_PRIVATE)
    val flag = p.getString(KEY_ENGINE_RESTART, null) ?: return null
    val why = p.getString(KEY_ENGINE_WHY, null)
    val at = p.getLong(KEY_ENGINE_AT, 0L)
    p.edit().remove(KEY_ENGINE_RESTART).remove(KEY_ENGINE_WHY).remove(KEY_ENGINE_AT).commit()
    return EngineReset.restartFlag(flag, why, at, System.currentTimeMillis())
}

/**
 * The worker is wedged and nobody has asked for anything (the tick): the
 * process restarts itself as soon as every screen of ours is away —
 * connecting again by itself, unless the latest move was a disconnect,
 * which it then honours (STAY) — and says what to do while one is on it.
 * Main thread.
 */
internal fun XrayVpnService.wedgedUnasked(w: String) {
    EngineReset.markStuck(w)
    if (uiAway()) {
        restartProcess(this, if (generation.stopLatest) EngineReset.STAY else EngineReset.RECONNECT, w)
        return
    }
    sayWedged(w)
}

/**
 * Once: the worker is wedged and the next Disconnect restarts the process
 * — in the log, on Home's health line (the ring's verdict) and in the
 * notification, whose Disconnect is that next tap. Main thread.
 */
internal fun XrayVpnService.sayWedged(w: String) {
    if (EngineReset.said) return
    EngineReset.said = true
    VpnState.addLog("⚠ $w — tap Disconnect again and IRNetFree restarts its engine (the app closes; open it again)")
    VpnState.setHealth(false, t("engine.tapAgain"))
    val s = shown
    goForeground(t("engine.tapAgain"), action = "Disconnect", connected = s.connected)
}

internal object EngineRestart {
    /** What restartProcess() leaves for the start after its kill (prefs "irnf-service"): EngineReset.RECONNECT or STAY, why, and when. */
    const val KEY_ENGINE_RESTART = "engineRestart"
    const val KEY_ENGINE_WHY = "engineRestartWhy"
    const val KEY_ENGINE_AT = "engineRestartAt"
    /** When the process restarted itself to connect again (EngineReset.reconnectsNoted): the ceiling on doing so. */
    const val KEY_ENGINE_RESTARTS = "engineReconnects"

    /** Every screen of ours is away: the app's UI gone (EngineReset.uiGone) and MainActivity stopped. */
    fun uiAway(): Boolean = EngineReset.uiGone && !VpnState.uiVisible.value

    /** For the background restart's look (engineRestart): the application context, from whoever scheduled it. */
    @Volatile private var appCtx: Context? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    /** The look a grace after the service's end or the screens' going (scheduleEngineRestart). */
    private val engineRestart = Runnable {
        val ctx = appCtx ?: return@Runnable
        val why = EngineReset.stuck ?: return@Runnable
        if (EngineReset.mayRestartInBackground(true, alive, VpnState.state.value, uiAway())) restartProcess(ctx, EngineReset.STAY, why)
    }

    /**
     * A stuck process restarts itself when nothing is lost: the service
     * gone, every screen of ours away, nothing on its way
     * (EngineReset.mayRestartInBackground) — looked at [graceMs] after the
     * service's end (onDestroy: GRACE_MS, by which time the destroy
     * teardown has run and the framework has drained the store's writes)
     * and after the app's UI went away (uiHidden: UI_GONE_GRACE_MS — a
     * share sheet over the app is back within that, and a screen that is
     * back by then is seen). Nothing to do while the engine is fine.
     */
    fun scheduleEngineRestart(ctx: Context, graceMs: Long) {
        if (EngineReset.stuck == null) return
        appCtx = ctx.applicationContext
        mainHandler.removeCallbacks(engineRestart)
        mainHandler.postDelayed(engineRestart, graceMs)
    }

    /**
     * End this process on purpose, for a fresh one with a clean engine
     * (EngineReset) — what a Force Stop did by hand, done by the app at a
     * moment of its choosing. The flag for the start that follows is
     * stored first, with commit(): the kill is a second away. A RECONNECT
     * is counted (EngineReset.mayReconnect): past the ceiling it becomes a
     * STAY and a notification says the engine keeps getting stuck — a
     * config that hangs the start every time would otherwise kill and
     * reconnect for ever, no internet under lockdown and the battery going;
     * and it is the crash-loop logic's attempt too (stickyRestartAt), so a
     * real crash right after counts as one. Then, off the main thread: the
     * log's queue written out (the lines that say why must reach the
     * file), a moment for the store's apply() writes (the framework drains
     * them at the end of a service's stop and a screen's going, both before
     * this is reached), and the kill. Once per process.
     */
    fun restartProcess(ctx: Context, flag0: String, why: String) {
        if (!EngineReset.beginRestart()) return
        val now = System.currentTimeMillis()
        var flag = flag0
        runCatching {
            val p = ctx.getSharedPreferences("irnf-service", Context.MODE_PRIVATE)
            val e = p.edit()
            if (flag0 == EngineReset.RECONNECT) {
                val before = EngineReset.parseTimes(p.getString(KEY_ENGINE_RESTARTS, null))
                if (EngineReset.mayReconnect(before, now)) {
                    e.putString(KEY_ENGINE_RESTARTS, EngineReset.joinTimes(EngineReset.reconnectsNoted(before, now))).putLong("stickyRestartAt", now)
                } else {
                    flag = EngineReset.STAY
                    VpnState.addLog("⚠ The engine got stuck ${EngineReset.RECONNECT_MAX} times within ${EngineReset.RECONNECT_WINDOW_MS / 60_000} minutes — not connecting again by itself this time; tap Connect when you want it back")
                    notifyError(ctx, t("engine.keepsStuck"))
                }
            }
            e.putString(KEY_ENGINE_RESTART, flag).putString(KEY_ENGINE_WHY, why).putLong(KEY_ENGINE_AT, now).commit()
        }
        VpnState.addLog("Restarting IRNetFree's engine ($why): the process ends now and " +
            if (flag == EngineReset.RECONNECT) "connects again by itself" else "stays disconnected; the next open starts fresh")
        Thread({
            VpnState.awaitLogFlushed(1500)
            try { Thread.sleep(300) } catch (e: InterruptedException) { }
            android.os.Process.killProcess(android.os.Process.myPid())
        }, "irnf-engine-restart").apply { isDaemon = true }.start()
    }
}
