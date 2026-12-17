package com.irnetfree.vpn.vpn

import android.os.SystemClock
import com.irnetfree.vpn.core.ChainConfig
import com.irnetfree.vpn.core.GroupEvict
import com.irnetfree.vpn.core.RoutingProfile
import com.irnetfree.vpn.core.SettingsApply
import com.irnetfree.vpn.core.ServerConfig
import com.irnetfree.vpn.core.t
import com.irnetfree.vpn.net.Diagnostics
import com.irnetfree.vpn.core.Store
import hev.htproxy.TProxyService
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.asked
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.generation
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.groupEvict
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.onMain
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.onWorker
import com.irnetfree.vpn.vpn.XrayVpnService.Launch
import com.irnetfree.vpn.vpn.XrayVpnService.NetWatcher

/*
 * A session's checks (plan 04, the XrayVpnService.kt split, step 7): the
 * self-check after a connect, the traffic figures, a group's health watch and
 * its reloads, the stall watchdog and its rebuild, and the check of a rebuild.
 * The network watcher (NetWatcher) and the rebuild itself stay in the service.
 * A move: the bodies are unchanged; each is an extension of the service, so it
 * reads the session's state as before (D-046). this@XrayVpnService reads
 * this@<function>, the extension's own receiver.
 */

/**
 * After connecting, say IN THE LOG where a failure actually is — this app is
 * excluded from its own VPN, so it can't test the tunnel directly, but it can
 * split the problem: reach the internet THROUGH the core's SOCKS port, then
 * report whether the tunnel is carrying any packets at all.
 *   core fails      -> the config/server is at fault
 *   core OK, tx = 0 -> nothing is entering the TUN (VPN/route/per-app problem)
 *   core OK, tx > 0 but rx = 0 -> packets enter but nothing comes back
 *
 * About [l] only: switched meanwhile (the check takes seconds, then waits
 * twelve), its verdict — "Server unreachable" from the core being stopped
 * under it — landed on the server switched to.
 *
 * [onlyApps]: "Only these apps" is in force — an empty TUN then only means
 * none of the chosen apps has sent anything yet (TunnelSetup.carry).
 */
internal fun XrayVpnService.selfCheck(l: Launch, onlyApps: Boolean) {
    val socksPort = l.socksPort
    val session = VpnState.exit.value.session
    checkJob?.cancel()
    checkJob = scope.launch {
        val ms = Diagnostics.httpLatency(socksPort)
        if (running !== l) return@launch
        if (ms < 0) {
            VpnState.addLog("✗ Self-check: the core could NOT reach the internet — the server/config is the problem (not the tunnel).")
            VpnState.setHealth(false, t("health.unreachable"))
            markMuxRecheck(l, "the connection carried nothing")
            return@launch
        }
        // Up to two HTTPS fetches for a line on Home: not for a screen nobody
        // is looking at (an automatic rebuild at night). Left out, the line
        // reads as it does when the lookup fails, and the exit is asked the
        // moment the app is seen (below) — never a remembered one, which a
        // panel that moves its exit between fetches would have made wrong.
        val seen = VpnState.uiVisible.value
        val ip = if (seen) runCatching { Diagnostics.ipInfo(socksPort) }.getOrNull() else null
        if (running !== l) return@launch
        val where = ip?.takeIf { it.ok }?.let { " · exit ${it.ip} ${it.country}" } ?: ""
        VpnState.addLog("✓ Self-check: core reaches the internet (${ms}ms)$where")
        VpnState.setHealth(true, t("health.working") + "${if (where.isBlank()) "" else " ·"} ${ip?.takeIf { it.ok }?.let { "${it.country} ${it.ip}" } ?: "${ms}ms"}")
        if (seen) VpnState.setExit(session, ip)
        delay(12_000)
        if (!tunnelRunning || running !== l) return@launch
        val st = runCatching { TProxyService.TProxyGetStats() }.getOrNull()
        val tx = if (st != null && st.size >= 4) st[1] else -1L
        val rx = if (st != null && st.size >= 4) st[3] else -1L
        when (TunnelSetup.carry(tx, rx, onlyApps)) {
            TunnelSetup.Carry.UNKNOWN -> VpnState.addLog("? Tunnel stats unavailable (tun2socks may not be running).")
            TunnelSetup.Carry.NOTHING_IN -> { VpnState.addLog("✗ Tunnel: no packets entered the TUN in 12s — other apps aren't being routed into the VPN."); VpnState.setHealth(false, t("health.noApps")) }
            TunnelSetup.Carry.NOTHING_IN_YET -> VpnState.addLog("Tunnel: no packets in 12s — only the apps under “Only these apps” use the VPN, and none of them has sent anything yet; open one to use it.")
            TunnelSetup.Carry.NOTHING_BACK -> { VpnState.addLog("✗ Tunnel: sent $tx B but received 0 — packets enter the TUN but nothing returns."); VpnState.setHealth(false, t("health.stalled")); markMuxRecheck(l, "the connection stalled") }
            TunnelSetup.Carry.CARRYING -> VpnState.addLog("✓ Tunnel carrying traffic (↑$tx B ↓$rx B).")
        }
        if (seen) return@launch
        VpnState.uiVisible.first { v: Boolean -> v }
        if (running !== l) return@launch
        val later = runCatching { Diagnostics.ipInfo(socksPort) }.getOrNull()
        // not over a verdict that came since: the line then says what is wrong
        if (running !== l || later == null || !later.ok || VpnState.health.value?.ok != true) return@launch
        VpnState.addLog("✓ Self-check: exit ${later.ip} ${later.country}")
        VpnState.setHealth(true, t("health.working") + " · ${later.country} ${later.ip}")
        VpnState.setExit(session, later)
    }
}

internal fun XrayVpnService.startStatsLoop() {
    statsJob?.cancel()
    statsJob = scope.launch {
        var lastTx = 0L; var lastRx = 0L; var lastAt = 0L
        while (isActive && tunnelRunning) {
            // The figures are only drawn: with the app off screen nothing is
            // read at all — no wake-up every second — until it is seen again
            // (VpnState.uiVisible); the totals then catch up in one read.
            if (!VpnState.uiVisible.value) { VpnState.uiVisible.first { v: Boolean -> v }; lastAt = 0L; continue }
            val st = runCatching { TProxyService.TProxyGetStats() }.getOrNull()
            if (st != null && st.size >= 4) {
                val tx = st[1]; val rx = st[3]   // [tx_pkts, tx_bytes, rx_pkts, rx_bytes]
                val now = SystemClock.elapsedRealtime()
                // per second of the time that really passed (the first read after a pause has none)
                val ms = if (lastAt == 0L) 0L else (now - lastAt).coerceAtLeast(1L)
                val txSpeed = if (ms == 0L) 0L else (tx - lastTx).coerceAtLeast(0L) * 1000L / ms
                val rxSpeed = if (ms == 0L) 0L else (rx - lastRx).coerceAtLeast(0L) * 1000L / ms
                lastTx = tx; lastRx = rx; lastAt = now
                VpnState.setTraffic(Traffic(tx, rx, txSpeed, rxSpeed))
            }
            delay(1000)
        }
    }
}

/**
 * A group's member that stays dead, set aside (GroupEvict; the desktop's
 * main.js groupEvictTick). While this session's config runs a group — and
 * only then (battery: one loopback read every GroupEvict.TICK_MS, nothing
 * per second, screen on or off) — the core's own health check is read from
 * its metrics listener and fed to the evictor. The set-aside members whose
 * test is due are asked through a throwaway core, one at a time and at most
 * GroupEvict.TESTS_PER_TICK a tick, and only when no test of the screens
 * holds the one test core (XrayTester.coreLock). A reload the evictor wants
 * is a connect of the stored selection onto this live tunnel (a switch,
 * without a gap), without a mux test, the set-aside members left out by
 * prepare(). Nothing happens while a connect or a disconnect is on its way
 * (the generation); no reload while a setting waits for Apply or another
 * selection was made since — said once. Runs on IO; cancelled with the session.
 */
internal fun XrayVpnService.watchGroups(l: Launch) {
    groupJob?.cancel(); groupJob = null
    if (l.metricsPort <= 0 || l.groups.isEmpty()) return
    VpnState.addLog("Groups: the core's health check is read every ${GroupEvict.TICK_MS / 1000} s — a member that stays dead ${GroupEvict.EVICT_AFTER_MS / 1000} s while another answers is set aside and tested by the app")
    groupJob = scope.launch {
        var waitSaid = false
        var unread = 0
        while (isActive && running === l) {
            delay(GroupEvict.TICK_MS)
            if (!groupQuiet(l)) continue
            val vars = GroupEvict.readVars(l.metricsPort)
            if (vars == null) {
                unread++
                if (unread == 3) VpnState.addLog("⚠ Groups: the core's health check could not be read (127.0.0.1:${l.metricsPort}) — a member that stops answering is left to the core's own check")
                continue
            }
            unread = 0
            if (!groupQuiet(l)) continue
            for (x in groupEvict.update(GroupEvict.liveOf(l.groups, GroupEvict.healthOf(vars)))) logGroup(x)
            var tested = 0
            for (d in groupEvict.due()) {
                if (tested >= GroupEvict.TESTS_PER_TICK || !groupQuiet(l)) break
                // the one test core is busy (a test or ⚡ on screen): the next tick
                if (!XrayTester.coreLock.tryLock()) break
                val ms: Long = try { XrayTester.realDelay(this@watchGroups, d.record) } finally { XrayTester.coreLock.unlock() }
                tested++
                for (x in groupEvict.tested(d.key, ms >= 0, if (ms >= 0) ms else null)) logGroup(x)
            }
            if (!groupQuiet(l)) continue
            // The desktop takes these out of (and back into) its running core
            // without a restart (groupLive.js, `xray api rmo|ado`); the phone's
            // in-process core has no such way in, so each is a reload here.
            groupEvict.takeChanges()
            if (!groupEvict.wantsReload()) continue
            // a change waiting for Apply would go live with the reload, as would another selection
            val wait = groupReloadWait(l)
            if (wait != null) {
                if (!waitSaid) { waitSaid = true; VpnState.addLog(wait) }
                continue
            }
            waitSaid = false
            if (!groupEvict.takeReload()) continue
            main.post { reloadForGroups(l) }
        }
    }
}

/** This session is the one up, and no connect or disconnect has been asked for since. Any thread. */
internal fun XrayVpnService.groupQuiet(l: Launch): Boolean = running === l && tunnelRunning && l.gen == generation.get()

/** One of the evictor's lines, a warning marked as every warning here. */
internal fun XrayVpnService.logGroup(x: GroupEvict.Line) { VpnState.addLog(if (x.level == "warn") "⚠ ${x.line}" else x.line) }

/**
 * Why a group reload has to wait (said once), or null: it may go now. It
 * is a connect of the stored selection, so it waits while that is no
 * longer this session's (another was picked since), and while a setting
 * waits for Apply (SettingsApply) — the reload would apply it unasked.
 * Blocking: the store is read on the main thread. Never on the main thread.
 */
internal fun XrayVpnService.groupReloadWait(l: Launch): String? = try {
    onMain {
        val store = Store.get(this@groupReloadWait)
        val a = asked
        when {
            a == null || a.gen != l.gen || a.selection != store.selection ->
                "Groups: a member to set aside or bring back waits — another selection was made since this connection; connect it (or reconnect) and the core reloads"
            pendingApply(store).isNotEmpty() ->
                "Groups: a member to set aside or bring back waits for your pending settings — apply them (or reconnect) and the core reloads"
            else -> null
        }
    }
} catch (e: Throwable) {
    "Groups: a member to set aside or bring back waits — ${e.message ?: "the selection could not be read"}"
}

/** The settings the running tunnel does not carry yet (SettingsApply, the screens' "not applied" bar). Main thread. */
internal fun XrayVpnService.pendingApply(store: Store): List<String> {
    val applied = VpnState.applied.value
    return SettingsApply.pending(applied, store.settings, applied?.profile?.let { p: RoutingProfile -> store.profileById(p.id) }, store.muxMode) { id: String ->
        store.chainById(id)?.let { c: ChainConfig -> SettingsApply.ChainNow(c.name, store.chainMembers(c).map { m: ServerConfig -> m.id }) }
    }
}

/**
 * The reload the evictor took: the stored selection connected onto this
 * live tunnel — a switch, so no app goes around the VPN meanwhile — with
 * the set-aside members left out (prepare) and no mux test. Overtaken by a
 * connect or a disconnect before it got here: asked for again (that
 * connect starts the evictor afresh anyway). Main thread.
 */
internal fun XrayVpnService.reloadForGroups(l: Launch) {
    if (!groupQuiet(l)) { groupEvict.reloadFailed(); return }
    rebuildSession(l, "Groups: a member was set aside or answers again — the core reloads with the members that answer", groupReload = true)
}

/**
 * The stall watchdog under the session [l] now Connected (StallWatch has the
 * why and the judgement). Every StallWatch.TICK_MS hev's TUN counters are read
 * — the ones the stats loop draws; one JNI call, no network — and judged.
 * Suspect for StallWatch.SUSPECT_TICKS ticks (traffic in, little back), the
 * tunnel is asked through its own SOCKS port with the session's credentials
 * (LocalProxyAuth), twice StallWatch.PROBE_GAP_MS apart, exactly as the
 * network watcher asks; neither answered, it is rebuilt (rebuildForStall).
 * Traffic in and nothing at all back for StallWatch.DEAD_TICKS ticks is
 * asked once, and rebuilt when that goes unanswered (StallWatch.Judge.asksFor):
 * rebuilt unasked, a phone whose apps knock over UDP a server drops was
 * rebuilt every few minutes. Every step is one log line.
 *
 * Only a plan with one way out to judge ([Launch.watched], StallWatch.watches
 * — the desktop's deadRouteNotice): the ask goes to a site no rule names,
 * which an advanced default that goes direct or is blocked, a pool or a
 * WireGuard that carries only its own ranges never answers, and such a
 * session was rebuilt in a loop for it. Its counters are still read (the
 * network watcher's ask timeout, the stall rebuilds' reset); nothing is
 * asked or rebuilt.
 *
 * Battery: one counter read a tick, screen on or off (the per-second stats
 * loop waits for the screen; this cannot — the session nobody is looking at
 * is the one that needs healing); no probe while the phone sends nothing;
 * on a tunnel that only uploads (suspect every tick) a probe at most once a
 * minute. Runs on IO; cancelled with the session (teardown), and a tick
 * after a connect or a disconnect has been asked for does nothing.
 *
 * No wake lock for its asks, on purpose (plan 04 R12): a tick runs only
 * while the phone is awake — its delay, like the asks' gap and timeouts,
 * runs on the monotonic clock, which stands still in deep sleep (an
 * Assumption, not seen on a phone), so a sleep between them delays a verdict
 * rather than making a false one — and the lock is one, not counted: an ask's
 * shorter hold would replace the network watcher's longer one (keepAwake).
 * The rebuild it asks for takes the lock itself (attemptRebuild).
 */
internal fun XrayVpnService.watchStall(l: Launch) {
    stallJob?.cancel()
    tickIn = 0L
    if (!l.watched) VpnState.addLog("Watchdog: this connection has no one way out to ask about (its default goes direct or is blocked, a pool, or a WireGuard that carries only its own ranges) — a stall is not judged on it")
    stallJob = scope.launch {
        val judge = StallWatch.Judge()
        var offlineSaid = false
        while (isActive && running === l && tunnelRunning) {
            delay(StallWatch.TICK_MS)
            if (!groupQuiet(l)) continue
            val st = runCatching { TProxyService.TProxyGetStats() }.getOrNull()
            val tx = if (st != null && st.size >= 4) st[1] else -1L
            val rx = if (st != null && st.size >= 4) st[3] else -1L
            val v = judge.tick(tx, rx, SystemClock.elapsedRealtime())
            tickIn = judge.inBytes
            // The phone has no network at all (what the network watcher knows):
            // a tunnel that carries nothing is then no news, two asks would only
            // wait out their timeouts with the radio on, and the rebuild is
            // refused anyway (rebuildForStall). Said once per time without one.
            val offline = netWatcher?.let { w: NetWatcher -> w.track.id == null } ?: false
            if (!offline) offlineSaid = false
            val asks = if (l.watched) judge.asksFor(v, SystemClock.elapsedRealtime()) else 0
            if (v == StallWatch.Verdict.FINE) {
                if (stallRebuilds != 0) main.post { stallRebuilds = 0 }
            } else if (asks <= 0) {
                // nothing to ask about — or a DEAD within a minute of an answer, which stands
            } else if (offline) {
                if (!offlineSaid) {
                    offlineSaid = true
                    VpnState.addLog("Watchdog: the tunnel carries nothing, and the phone has no network at the moment — not asked until one comes (the network watcher checks it then)")
                }
            } else {
                val dead = v == StallWatch.Verdict.DEAD
                VpnState.addLog(
                    if (dead) "Watchdog: ${StallWatch.size(judge.inBytes)} went into the tunnel in the last ${StallWatch.TICK_MS / 1000} s and nothing at all came back, for ${StallWatch.DEAD_TICKS * StallWatch.TICK_MS / 1000} s now — asking the tunnel once whether it still carries"
                    else "Watchdog: ${StallWatch.size(judge.inBytes)} went into the tunnel in ${StallWatch.TICK_MS / 1000} s and ${StallWatch.size(judge.outBytes)} came back — asking the tunnel whether it still carries")
                val timeout = NetWatch.probeTimeout(judge.inBytes)
                val a: NetWatch.Answer = NetWatch.askTwice(timeout, second = asks >= 2, still = { isActive && groupQuiet(l) },
                    onFirstMiss = { VpnState.addLog("Watchdog: the tunnel did not answer — asked once more in ${StallWatch.PROBE_GAP_MS / 1000} s") }
                ) { url: String, t: Int -> Diagnostics.httpLatency(l.socksPort, url = url, timeout = t, fresh = true) }
                if (!isActive || !groupQuiet(l)) continue
                if (a.ok) {
                    judge.answered(SystemClock.elapsedRealtime())
                    VpnState.addLog(if (a.second) "✓ Watchdog: the tunnel answered the second time (${a.ms}ms) — kept as it is"
                        else "✓ Watchdog: the tunnel answers (${a.ms}ms) — kept as it is; not asked again for a minute")
                } else {
                    val why = if (dead) "nothing at all came back for ${StallWatch.DEAD_TICKS * StallWatch.TICK_MS / 1000} s and the tunnel did not answer"
                        else "the tunnel stopped carrying and did not answer twice"
                    main.post { rebuildForStall(l, why) }
                }
            }
        }
    }
}

/**
 * The stall watchdog's rebuild (watchStall): a connect onto this live
 * tunnel — a switch, so no app goes around the VPN meanwhile — without a
 * mux test, as the network watcher rebuilds (rebuildSession, NetWatcher.rebuild)
 * and on the same budget: at most one rebuild a minute between the two
 * (netRebuiltAt). A stall that comes straight back after each rebuild waits
 * twice as long each time (StallWatch.rebuildWait, stallRebuilds — reset by
 * the first tick that carries both ways): a stall no rebuild cures — a
 * server that answers the probe and drops the rest, a phone whose own
 * uplink is gone — must not cost a tunnel every minute. The health line
 * says stalled meanwhile, and a muxed session's verdicts are marked for a
 * recheck, as the self-check marks them. Main thread.
 */
internal fun XrayVpnService.rebuildForStall(l: Launch, why: String) {
    if (!groupQuiet(l)) return                  // going anyway: a connect or a disconnect is on its way
    // No network at all: nothing to rebuild onto, and the budget is kept for
    // when one comes (the network watcher asks the tunnel then). Only with a
    // watcher to say so: where none could be registered, no network is known.
    val watcher = netWatcher
    if (watcher != null && watcher.track.id == null) {
        VpnState.addLog("Watchdog: $why — but the phone has no network at the moment; the tunnel is checked when one comes")
        return
    }
    val now = SystemClock.elapsedRealtime()
    val wait = StallWatch.rebuildWait(netRebuiltAt, stallRebuilds, now)
    if (wait > 0L) {
        VpnState.addLog("✗ Watchdog: $why — but the tunnel was rebuilt ${(now - netRebuiltAt) / 1000} s ago; rebuilt again in ${(wait + 999) / 1000} s at the earliest if it still carries nothing")
        return
    }
    netRebuiltAt = now
    stallRebuilds++
    VpnState.setHealth(false, t("health.stalled"))
    markMuxRecheck(l, "the connection stalled")
    VpnState.addLog("✗ Watchdog: $why — rebuilding the tunnel" + (if (stallRebuilds > 1) " (stall rebuild $stallRebuilds in a row — the next waits longer)" else ""))
    rebuildSession(l, "the tunnel stopped carrying")
}

/**
 * A rebuild [l] is up — the network watcher's, the stall watchdog's, a
 * group reload, a core gone for good — and it is not over until its tunnel
 * answers (the reconnect plan's A-H4): asked through its own SOCKS port,
 * twice, as the watchers ask (NetWatch.askTwice). An answer ends the
 * rebuild; none is one of its failed attempts (fail → retryRebuild): tried
 * again on RebuildRetry's waits with the TUN held, then held until the user
 * acts (FailHold). It used to end at "Connected", and a rebuild onto a
 * server that had gone carried nothing until the stall watchdog's next
 * minutes — or for good, on a phone nobody used meanwhile. Only a plan with
 * one way out to judge (startTunnel asks [Launch.watched]): an ask the plan
 * can never answer would fail every rebuild of it. The wake lock the
 * rebuild took stays through the check. Runs on IO; the verdict on the worker.
 */
internal fun XrayVpnService.verifyRebuild(l: Launch) {
    verifyJob?.cancel()
    verifyJob = scope.launch {
        val a: NetWatch.Answer = NetWatch.askTwice(NetWatch.probeTimeout(0L), still = { isActive && running === l && l.gen == generation.get() },
            onFirstMiss = { VpnState.addLog("Rebuild: the new tunnel did not answer — asked once more in ${NetWatch.PROBE_GAP_MS / 1000} s") }
        ) { url: String, t: Int -> Diagnostics.httpLatency(l.socksPort, url = url, timeout = t, fresh = true) }
        if (!isActive) return@launch
        onWorker("rebuild check") {
            // overtaken (a connect, a disconnect, another rebuild), or the session went: theirs now
            if (running !== l || rebuilding?.gen != l.gen || l.gen != generation.get()) return@onWorker
            if (a.ok) {
                VpnState.addLog("✓ Rebuild: the new tunnel answers (${a.ms}ms)")
                endRebuild(l.gen)
                // the rebuild's lock — not while the network watcher deals with a change of its own under it
                main.post { val w: NetWatcher? = netWatcher; if (w == null || w.idle()) letSleep() }
            } else {
                markMuxRecheck(l, "the rebuilt connection carried nothing")
                fail(l.gen, l.startId, "The rebuilt tunnel did not answer twice", notify = true)
            }
        }
    }
}
