package com.irnetfree.vpn.ui

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.net.Diagnostics
import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.SubFetch
import com.irnetfree.vpn.vpn.VpnState
import com.irnetfree.vpn.vpn.XrayTester
import com.irnetfree.vpn.vpn.XrayVpnService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/* The work behind the screens: connect, test, fastest, subscriptions, the shared store revision (plan 05, the MainActivity.kt split, step 3). */

/** Survives recomposition; dies with the process. [manual]: a connect, cancel or disconnect was made by hand. */
internal object AutoConnectOnce { @Volatile var done = false; @Volatile var manual = false }

/** Where Download goes when GitHub named no page at all. */
private const val RELEASES_PAGE = "https://github.com/sadrazkh/Irnetfree_xray-client/releases/latest"

/** Open the newer release's APK (else its page) in whatever handles a link. */
internal fun openUpdate(ctx: Context, store: Store) {
    val url = store.updateUrl.ifBlank { RELEASES_PAGE }
    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        .onFailure { AppWork.snack(tf("upd.noOpener", "url" to url)) }
}

/**
 * Connect to the selection — the one place a connect starts, for the screens
 * and the Quick Settings tile alike (plan 05 A11). [viaNext]: Home's "try the
 * next config" — any other connect starts that over. False: the selection
 * could not be built, and the state says why (ERROR). CONNECTING is set by
 * XrayVpnService.connect, under the generation's lock; it was set here first
 * as well, with the same label, a line before.
 */
internal fun doConnect(ctx: Context, store: Store, viaNext: Boolean = false): Boolean {
    if (!viaNext) AppWork.nextTried.value = emptySet()
    AppWork.nextFailed.value = store.selection
    return try { XrayVpnService.connect(ctx, store); true }
    catch (e: Exception) { VpnState.set(ConnState.ERROR, error = e.message ?: "connect failed"); false }
}

/**
 * AppWork.reconnect for the screens in other files of this package (LanShare):
 * one path for a Reconnect, so none skips doConnect's bookkeeping (plan 05 A11).
 */
internal fun uiReconnect(ctx: Context, store: Store) = AppWork.reconnect(ctx, store)

/**
 * Measure the servers and hand back the winner (null = nothing answered), in
 * two stages because the two measurements cost wildly different amounts.
 *
 *  1. THE HANDSHAKE, to all of them, eight at a time. A TCP connect is a socket
 *     and nothing else, so thirteen servers cost about three seconds — and a
 *     server whose port is shut is out of the running here, for free.
 *  2. A REAL ROUND TRIP, through the three that answered quickest. This one
 *     costs a throwaway xray each (XrayTester), which is why it is not run on
 *     everything: it is the measurement that can tell a server that carries
 *     traffic from one that merely accepts connections, and three of them is
 *     about the most a phone can spend while somebody is watching the screen.
 *
 * If none of those three carried anything, the next handshakes in line are
 * tried too, until one does or [Fastest.MAX_TRIES] cores have been spent
 * ([Fastest.walk]) — a round trip measured as failing disqualifies, so ⚡ never
 * connects to a server it has just seen fail.
 *
 * A UDP-only server (WireGuard, Hysteria2, MASQUE over HTTP/3 — [Fastest.udpOnly])
 * has no TCP port to knock on: a handshake failed for every one, so ⚡ could
 * never pick one. Its first stage is a real round trip instead, through a
 * throwaway core one at a time, bounded like the handshake batch
 * ([Fastest.measureUdp]); it is then ranked beside the TCP servers' round trips.
 *
 * `onPhase` runs on the caller's dispatcher (the UI's), so it may write state.
 */
private suspend fun pickFastest(
    ctx: Context,
    servers: List<ServerConfig>,
    onPhase: (String) -> Unit
): FastestResult {
    val (udpServers, tcpServers) = servers.partition { s: ServerConfig -> Fastest.udpOnly(s) }
    val measured = LinkedHashMap<String, Fastest.Measured>()
    var done = 0
    onPhase(tf("fast.testing", "progress" to "0/${servers.size}"))
    for (batch in tcpServers.chunked(8)) {
        val part = withContext(Dispatchers.IO) {
            batch.map { s -> async { Fastest.Measured(s.id, tcp = Diagnostics.tcpPing(s.address, s.port, timeout = 3000)) } }.awaitAll()
        }
        part.forEach { measured[it.id] = it; AppWork.putPing(it.id, it.tcp ?: -1L) }   // the list shows them too
        done += batch.size
        onPhase(tf("fast.testing", "progress" to "$done/${servers.size}"))
    }
    val byId = servers.associateBy { it.id }
    val udp = Fastest.measureUdp(udpServers.map { s: ServerConfig -> s.id }, now = { System.nanoTime() / 1_000_000L }) { i: Int, id: String ->
        val s = byId[id]
        if (s == null) -1L else {
            onPhase(tf("fast.testing", "progress" to "${done + i + 1}/${servers.size} · ${s.name.take(16)} (UDP)"))
            val ms = realDelayThrough(ctx, s, Fastest.UDP_TIMEOUT_MS)
            AppWork.putReal(s.id, ms)   // the list shows it too
            ms
        }
    }
    if (udp.size < udpServers.size)
        VpnState.addLog("Auto (fastest): ${udp.size} of the ${udpServers.size} UDP-only servers measured (a throwaway core each, at most ${Fastest.UDP_MAX} or ${Fastest.UDP_BUDGET_MS / 1000} s) — the rest were not candidates")
    val udpCarried = udp.count { m: Fastest.Measured -> (m.real ?: -1L) >= 0L }
    val answered = Fastest.shortlist(measured.values.toList(), Int.MAX_VALUE).size + udpCarried
    if (answered == 0) return FastestResult(null, 0, udp.size)
    // a UDP-only server already carried traffic: the quickest handshakes are
    // still tried, but no further cores are spent looking for a TCP one that does
    val tried = Fastest.walk(measured.values.toList(), maxTries = if (udpCarried > 0) Fastest.SHORTLIST else Fastest.MAX_TRIES) { i, m ->
        val s = byId[m.id]
        if (s == null) -1L else {
            onPhase(tf("fast.checking", "i" to i + 1, "name" to s.name.take(16)))
            realDelayThrough(ctx, s)
        }
    }
    return FastestResult(Fastest.pick(tried + udp), answered, tried.size + udp.size)
}

/** ⚡'s answer: the winner (null = none), how many answered (a handshake, or a UDP-only server's round trip), how many were really tried. */
private class FastestResult(val best: Fastest.Measured?, val answered: Int, val tried: Int)

/**
 * An HTTP round trip through one server, in ms, or -1 if it could not carry it.
 *
 * Start, measure and stop are ONE blocking unit on IO with a plain
 * try/finally. The stop used to sit in a `withContext` in the finally, which a
 * cancelled coroutine never runs, and the start sat outside the try — a screen
 * that went away mid-test left the throwaway core running. Blocking calls are
 * not interrupted by a cancel, so this stop always runs.
 */
internal suspend fun realDelayThrough(ctx: Context, s: ServerConfig, timeout: Int = 5000): Long {
    return AppWork.coreLock.withLock {
        withContext(Dispatchers.IO) {
            val h = XrayTester.start(ctx, s)
            if (h == null) -1L else try { Diagnostics.httpLatency(h.port, timeout = timeout) } finally { XrayTester.stop(h) }
        }
    }
}

/**
 * Work that must outlive the screen that started it.
 *
 * Every screen used to sit inside a key in App, and a store change rebuilt the
 * whole subtree — which cancelled every rememberCoroutineScope() beneath it,
 * including the work the screen itself had just started. A subscription refresh
 * ended in that rebuild, which cancelled the next one in "refresh all", and the
 * rebuilt screen found the failed subscription still stale and fetched it again,
 * for as long as the tab was open; adding a subscription rebuilt before its own
 * fetch was done, so a first run imported nothing; ⚡ fastest and reconnect were dropped
 * by a tab switch half way, the second after it had already disconnected.
 *
 * What changes the store or the tunnel therefore runs here, on the main thread,
 * for the life of the process, and the screens observe it: [storeRev] tells a
 * screen the lists changed (observeStore), the rest is state to show.
 */
internal object AppWork {
    // What goes wrong in here is logged and goes no further: an error nobody catches
    // would end the process, and the tunnel with it. A cancel never reaches a handler.
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + CoroutineExceptionHandler { _, e ->
        // runCatching: a throw from a handler (out of memory again) takes the process down after all
        runCatching { VpnState.addLog("⚠ Internal error in background work: ${e.javaClass.simpleName}${e.message?.let { m: String -> ": $m" } ?: ""}") }
    })

    /** One throwaway core at a time (XrayTester's rule), whoever asks: a test, ⚡, a subscription fetch — and the tunnel service's group tests. */
    val coreLock = XrayTester.coreLock

    /** Subscription fetches, one at a time. */
    private val subLock = Mutex()

    /** Subscriptions being fetched or waiting their turn. */
    val subsBusy = MutableStateFlow<Set<String>>(emptySet())

    /** The last refresh's outcome in one line, and whether it failed. */
    val subsNote = MutableStateFlow("" to false)

    /** Moves whenever work here wrote the store. */
    val storeRev = MutableStateFlow(0)
    /** A screen wrote the store: the screens that observe it are redrawn, and their scroll, search and open row stay. */
    fun touch() { storeRev.value = storeRev.value + 1 }

    /**
     * The server list written off the main thread (plan 05 A3): a JSON object per
     * server and one string for them all used to be built on it after every add or
     * edit. The list is copied here, its JSON made on Dispatchers.Default, and
     * written unless a save began since (Store.beginServersWrite / writeServersJson).
     */
    fun saveServers(store: Store) {
        val list = store.servers.toList()
        val mark = store.beginServersWrite()
        scope.launch {
            val json = withContext(Dispatchers.Default) { store.serversJson(list) }
            store.writeServersJson(json, mark)
        }
    }

    /** [list] added (Store.addServers — selected when nothing is), written off the main thread, the screens redrawn. */
    fun addServers(store: Store, list: List<ServerConfig>, select: String? = list.firstOrNull()?.id) {
        store.addServers(list, select)
        saveServers(store)
        touch()
    }

    /** ⚡ fastest: what it is measuring now ("" = not running), and what it chose. */
    val fastestPhase = MutableStateFlow("")
    val fastestNote = MutableStateFlow("")
    /** The ⚡ run in flight, and its number: a cancelled run's last words are not shown. */
    private var fastestJob: Job? = null
    private var fastestRun = 0

    /** What the app's snackbar is to say; App collects it. */
    class Snack(val text: String, val action: String? = null, val onAction: (() -> Unit)? = null)
    val snacks = MutableSharedFlow<Snack>(extraBufferCapacity = 8)
    fun snack(text: String, action: String? = null, onAction: (() -> Unit)? = null) { snacks.tryEmit(Snack(text, action, onAction)) }

    /**
     * Every server's last measurements, by id — the Servers list, the exit on
     * Connect and ⚡ all write and read the same map, so a ping measured on one
     * screen is still there on the other, and after a tab switch.
     */
    val tests = mutableStateMapOf<String, TestState>()
    /** "ping all" is running (it can be stopped). */
    val testingAll = MutableStateFlow(false)
    private var testAllJob: Job? = null

    /** The servers Home's "try the next config" has tried since the last connect that was made another way or came up (NextConfig). */
    val nextTried = MutableStateFlow<Set<String>>(emptySet())
    /** What the last connect from this screen was for: the button under a failure offers the next after that, and only while it is still selected. */
    val nextFailed = MutableStateFlow("")

    /**
     * What a link the app was opened with, or a text shared to it, asks for
     * (DeepLink), waiting for the user's word on Home: null = nothing waiting,
     * empty = nothing in it was recognised (Home says so). Never applied from
     * here — external input does not write on its own, and never connects.
     */
    val external = MutableStateFlow<List<DeepLink.Item>?>(null)

    /** Read an ACTION_VIEW link or an ACTION_SEND text into [external]; any other intent is left alone. */
    fun receive(intent: Intent?) {
        if (intent == null) return
        val action = intent.action ?: return
        val items: List<DeepLink.Item>? = when (action) {
            Intent.ACTION_VIEW -> intent.dataString?.let { l: String -> DeepLink.parse(l) }?.let { i: DeepLink.Item -> listOf(i) }
            // a CharSequence too: a notes app or a messenger shares styled text, which getStringExtra reads as null
            Intent.ACTION_SEND -> DeepLink.fromShared(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: "")
            else -> return
        }
        // the kinds only: a subscription URL's path is the secret, and a link holds a credential
        VpnState.addLog(if (items == null) "Opened with $action: nothing recognised" else "Opened with $action: ${items.joinToString { i: DeepLink.Item -> i.kind }} — asking first")
        external.value = items ?: emptyList()
    }

    /** A handshake time for [id] (-1 = no answer), unless a full test of it is running. */
    fun putPing(id: String, ms: Long) {
        val t = tests[id]
        if (t == null || t.phase.isEmpty()) tests[id] = (t ?: TestState()).copy(tcp = ms, error = null)
    }

    /**
     * ⚡'s real round trip through a UDP-only server (-1 = it carried nothing),
     * unless a full test of it is running. No TCP figure beside it: the server
     * has no TCP port a handshake could time (Fastest.udpOnly).
     */
    fun putReal(id: String, ms: Long) {
        val t = tests[id]
        if (t == null || t.phase.isEmpty()) tests[id] = (t ?: TestState()).copy(tcp = null, down = ms, error = null)
    }

    /**
     * A group's real delay (Groups.kt): one round trip through a throwaway
     * core carrying its members and balancer (ConfigBuilder.buildTestConfig),
     * one core at a time like every test here; kept under the group's id. A
     * group has no one address, so there is no handshake to time.
     */
    fun testGroup(ctx: Context, rec: ServerConfig) {
        val id = rec.id
        if (tests[id]?.phase?.isNotEmpty() == true) return
        tests[id] = TestState(phase = "down")
        scope.launch {
            // Throwable: an Error here would leave the row at "…", and refuse the next test, for good
            val ms: Long = try { realDelayThrough(ctx, rec) } catch (e: CancellationException) { throw e } catch (e: Throwable) { -1L }
            tests[id] = TestState(down = ms)
        }
    }

    /**
     * One full test — handshake, a real round trip and an upload through a
     * throwaway core — one core at a time, app-wide (coreLock).
     *
     * Start, measure, stop: one blocking unit on IO with a plain try/finally.
     * The stop used to be a `withContext` in the finally, which a cancelled
     * coroutine never runs, and the start sat outside the try: the core kept
     * running. A blocking call is not interrupted by a cancel, so this stop
     * always runs. Stopped half way, the row is left without its "…".
     *
     * A UDP-only server (Fastest.udpOnly) has no TCP port a handshake could
     * time: no TCP figure for it (the row shows its real round trip, × only
     * when that failed), as ⚡ measures it.
     */
    private suspend fun testOne(ctx: Context, s: ServerConfig) {
        val udp = Fastest.udpOnly(s)
        try {
            coreLock.withLock {
                tests[s.id] = TestState(phase = if (udp) "down" else "tcp")
                val result = withContext(Dispatchers.IO) {
                    val h = XrayTester.start(ctx, s)
                    if (h == null) TestState(error = t("test.coreError")) else try {
                        val ping: Long? = if (udp) null else Diagnostics.tcpPing(s.address, s.port)
                        tests[s.id] = TestState(tcp = ping, phase = "down")
                        val down = Diagnostics.httpLatency(h.port)
                        tests[s.id] = TestState(tcp = ping, down = down, phase = "up")
                        // Only after a round trip that answered (Diagnostics.uploadAfter, the
                        // owner's OQ-24): the row then says the upload was not run, not ×
                        val up: Long? = Diagnostics.uploadAfter(down) { Diagnostics.uploadTest(h.port) }
                        TestState(tcp = ping, down = down, up = up, upNotRun = up == null)
                    } finally { XrayTester.stop(h) }
                }
                tests[s.id] = result
            }
        } finally {
            val t = tests[s.id]
            if (t != null && t.phase.isNotEmpty()) tests[s.id] = t.copy(phase = "")
        }
    }

    /** Test one server; it carries on if the screen goes away. */
    fun test(ctx: Context, s: ServerConfig) {
        val app = ctx.applicationContext
        scope.launch { testOne(app, s) }
    }

    /** "ping all": every server in turn, until done or [stopTests]. */
    fun testAll(ctx: Context, list: List<ServerConfig>) {
        if (testAllJob?.isActive == true) return
        val app = ctx.applicationContext
        testingAll.value = true
        testAllJob = scope.launch {
            try { for (s in list) testOne(app, s) } finally { testingAll.value = false }
        }
    }

    fun stopTests() { testAllJob?.cancel(); testAllJob = null; testingAll.value = false }

    /**
     * The user's Disconnect — and Cancel, while a connect is on its way (a
     * Reconnect's too). The service's own path (generation moved on at once,
     * so a connect still being prepared is dropped before its service starts),
     * and connect-on-open steps aside.
     */
    fun disconnect(ctx: Context) {
        AutoConnectOnce.manual = true
        runCatching { XrayVpnService.disconnect(ctx.applicationContext) }
            // the engine does not answer: what is wrong, and that the next tap restarts it (EngineReset)
            .onSuccess { said: String? -> if (said != null) snack(said) }
            .onFailure { e -> snack(tf("err.disconnect", "msg" to (e.message ?: e.javaClass.simpleName))) }
    }

    /** Stop ⚡ where it is. A tunnel already up stays up; the selection is whatever it was when stopped. */
    fun cancelFastest() {
        if (fastestJob == null && fastestPhase.value.isEmpty()) return
        fastestJob?.cancel(); fastestJob = null
        fastestRun++
        fastestPhase.value = ""
        fastestNote.value = t("fast.stopped")
        VpnState.addLog("Auto (fastest): stopped by hand")
    }

    /**
     * Fetch one subscription and apply it (SubRefresh), queued behind any fetch
     * already running; one already waiting is not queued twice. `announce` puts
     * the outcome in the snackbar too — where the user just asked for it.
     */
    fun refreshSub(ctx: Context, store: Store, subId: String, announce: Boolean = false) {
        if (subId in subsBusy.value) return
        subsBusy.value = subsBusy.value + subId
        val app = ctx.applicationContext
        scope.launch {
            try {
                subLock.withLock { refreshNow(app, store, subId, announce) }
            } catch (e: Throwable) {
                // the handler logs it; "fetching…" must not stay on the Subs tab meanwhile
                if (e !is CancellationException) subsNote.value = "" to false
                throw e
            } finally {
                subsBusy.value = subsBusy.value - subId
            }
        }
    }

    private suspend fun refreshNow(ctx: Context, store: Store, subId: String, announce: Boolean) {
        val rec = store.subs.firstOrNull { it.id == subId } ?: return   // deleted while it waited
        val url = rec.url
        // the User-Agent its card chose (plan 06 I1): panels answer by it
        val agent = Subscriptions.userAgentOf(rec.userAgent)
        subsNote.value = t("subs.fetching") to false
        var error = ""
        val fetched = try {
            coreLock.withLock { withContext(Dispatchers.IO) { SubFetch.fetch(ctx, store, url, agent) { s -> VpnState.addLog(s) } } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message ?: e.javaClass.simpleName
            null
        }
        // Deleted while it was being fetched: the result has nowhere to go (and "fetching…" must not stay).
        val idx = store.subs.indexOfFirst { it.id == subId }
        if (idx < 0) { subsNote.value = "" to false; return }
        val sub = store.subs[idx]
        val now = System.currentTimeMillis()
        val note: String
        var bad = true
        var toWrite: List<ServerConfig>? = null
        if (fetched == null) {
            store.subs[idx] = SubRefresh.failed(sub, error, now)
            note = "${sub.name}: $error"
            VpnState.addLog("Subscription ${subForLog(sub)}: ${scrubSubUrl(sub, error)}")
        } else {
            val r = fetched.result
            VpnState.addLog("Subscription ${subForLog(sub)}: ${r.servers.size} servers via ${fetched.via}")
            val unread = LinkParser.unreadText(LinkParser.unreadOf(r.servers))
            if (unread.isNotEmpty()) VpnState.addLog("Subscription ${subForLog(sub)}: its links carry parameters this app does not read — $unread; those settings are not applied")
            // Off the main thread, on this copy of the list: the merge re-reads every old
            // link and makes nine passes over them, and the screen stood still for it.
            val seen = store.servers.toList()
            var applied = withContext(Dispatchers.Default) { SubRefresh.applyFetch(seen, sub, r.servers, r.usage, r.errors, now) }
            // Deleted while it merged: nowhere to go, as above. (idx is from before the wait.)
            val at = store.subs.indexOfFirst { it.id == subId }
            if (at < 0) { subsNote.value = "" to false; return }
            // One of this subscription's own servers edited, deleted or pinned meanwhile:
            // the merge started from the old record, and a refresh must not lose an edit.
            // Merged again from what is there now, here; rare, and it costs what every refresh used to.
            if (!sameRecords(store.servers, seen, sub.id)) applied = SubRefresh.applyFetch(store.servers.toList(), sub, r.servers, r.usage, r.errors, now)
            // ...and its switch and its User-Agent as they are now: changed while this merged, they stay changed (C12, I1)
            store.subs[at] = applied.sub.copy(autoUpdate = store.subs[at].autoUpdate, userAgent = store.subs[at].userAgent)
            val m = applied.merged
            if (applied.servers == null || m == null) {
                note = tf("subs.keptServers", "name" to sub.name, "error" to applied.sub.lastError, "n" to sub.serverCount)
                VpnState.addLog("Subscription ${subForLog(sub)}: ${scrubSubUrl(sub, applied.sub.lastError)}; the ${sub.serverCount} servers it had are kept")
            } else {
                val wasHere = store.serverById(store.selection)?.subId == sub.id
                // A server the panel moved to another address or port under the same
                // id (ids survive a refresh — SubRefresh.merge): its test measured the
                // address it had, so the list and ⚡ must not go by it.
                val before = store.servers.associateBy { s: ServerConfig -> s.id }
                for (s in m.servers) {
                    val o = before[s.id] ?: continue
                    if (o.address != s.address || o.port != s.port) tests.remove(s.id)
                }
                // Built here, from the list as it is now: what was added or changed
                // elsewhere while this one merged stays. Written at the end of this function.
                val list = SubRefresh.replace(store.servers.toList(), sub.id, m.servers)
                store.servers.clear(); store.servers.addAll(list); toWrite = list
                // Ids are kept across a refresh (SubRefresh.merge), so a selected
                // server is still selected. One the panel dropped falls back to
                // another of this subscription, and that is said, not discovered later.
                var moved = ""
                if (store.selection.isEmpty()) m.servers.firstOrNull()?.let { store.saveSelection(it.id) }
                else if (store.repairSelection(if (wasHere) m.servers.first().id else "")) moved = " · " + tf("subs.selMoved", "name" to selectionWord(store))
                val change = if (m.added == 0 && m.dropped == 0) "" else " · " + tf("subs.change", "added" to m.added, "dropped" to m.dropped)
                note = tf("subs.countNote", "name" to sub.name, "n" to m.servers.size) + change + moved
                bad = false
                VpnState.addLog("Subscription ${subForLog(sub)}: ${m.kept} kept (same ids), ${m.added} new, ${m.dropped} gone")
                if (moved.isNotEmpty()) VpnState.addLog("Selection: the selected server left ${sub.name}; now ${store.selectionLabel()}")
            }
        }
        // Nothing new to write: the record is saved now. Else after the servers (below): a
        // process killed between them must not leave "refreshed, N servers" beside the old list.
        if (toWrite == null) store.saveSubs()
        subsNote.value = note to bad
        storeRev.value = storeRev.value + 1
        if (announce) {
            if (bad) snack(note, t("btn.retry")) { refreshSub(ctx, store, subId, announce = true) } else snack(note)
        }
        // The whole list to JSON, off the main thread too, once everything above is in
        // place. A save made during this wait holds this list and more: it wins (Store.writeServersJson).
        val written = toWrite
        if (written != null) {
            val mark = store.serversWriteMark()
            val json = withContext(Dispatchers.Default) { store.serversJson(written) }
            store.writeServersJson(json, mark)
            store.saveSubs()
        }
    }

    /**
     * Pasted links read off the main thread — hundreds of them held the screen
     * until the last was parsed — and [onParsed] on it. Here, like the fetches: the
     * import sheet has closed by then, and a screen's own scope may be gone with it.
     * A parse or an add that throws is said: the sheet and its text are gone already.
     */
    fun parseLinks(text: String, onParsed: (List<ServerConfig>, List<String>) -> Unit) {
        scope.launch {
            try {
                val (parsed, errs) = withContext(Dispatchers.Default) { LinkParser.parseMany(text) }
                // keys the links carry that nothing reads: named, never their values (main.js sayUnread, plan 06 I6)
                val unread = LinkParser.unreadText(LinkParser.unreadOf(parsed))
                if (unread.isNotEmpty()) VpnState.addLog("These links: their links carry parameters this app does not read — $unread; those settings are not applied")
                onParsed(parsed, errs)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                snack(t("imp.nothingAdded") + " — " + (e.message ?: e.javaClass.simpleName))
                // the class name only in the log, which is shared: the message may quote a link and its credential
                VpnState.addLog("Import: the pasted text could not be read (${e.javaClass.simpleName})")
            }
        }
    }

    /** Are [subId]'s servers in [now] the very records they are in [then], in the same order? */
    private fun sameRecords(now: List<ServerConfig>, then: List<ServerConfig>, subId: String): Boolean {
        val a = now.filter { s: ServerConfig -> s.subId == subId }
        val b = then.filter { s: ServerConfig -> s.subId == subId }
        return a.size == b.size && a.indices.all { i: Int -> a[i] === b[i] }
    }

    /**
     * ⚡: measure, choose, save the choice, connect to it. Android's permissions
     * were asked for by the screen before this started, so the end of the run
     * needs no screen at all.
     *
     * [scope]: only these servers — a group's ⚡ on its header — named
     * [scopeName] wherever the run speaks; null = every server (Home's ⚡).
     */
    fun connectFastest(ctx: Context, store: Store, scope: List<ServerConfig>? = null, scopeName: String? = null) {
        val list = (scope ?: store.servers).toList()
        if (list.size < 2 || fastestPhase.value.isNotEmpty()) return
        val inScope = if (scope != null && !scopeName.isNullOrBlank()) " in $scopeName" else ""
        val app = ctx.applicationContext
        val run = ++fastestRun
        // Only this run's words reach the screen: one cancelled a moment ago
        // may still be unwinding (a handshake is not interrupted mid-way).
        val phase: (String) -> Unit = { p -> if (run == fastestRun) fastestPhase.value = p }
        phase(tf("fast.testing", "progress" to "0/${list.size}"))
        fastestNote.value = ""
        // A connect or a disconnect asked for while ⚡ measures (it takes seconds)
        // is the user's newer word: ⚡ then applies nothing at its end.
        val ticket = XrayVpnService.moves
        // this.scope: AppWork's coroutines — `scope` alone is the servers parameter
        fastestJob = this.scope.launch {
            try {
                val out = pickFastest(app, list, phase)
                if (XrayVpnService.moves != ticket) {
                    fastestNote.value = t("fast.overtaken")
                    VpnState.addLog("Auto (fastest): a connect or disconnect was asked for meanwhile — result not applied")
                    return@launch
                }
                val best = out.best
                val srv = best?.let { store.serverById(it.id) }
                if (best == null || srv == null) {
                    // The winner may have been deleted (or dropped by a refresh) while
                    // it was measured — say that, not that nothing carried traffic.
                    val gone = best?.let { b -> list.firstOrNull { it.id == b.id }?.name ?: "the winner" }
                    val why = when {
                        gone != null -> "$gone won but was removed during the test"
                        out.answered == 0 -> "no server$inScope answered"
                        else -> "none of the ${out.tried} quickest$inScope carried traffic"
                    }
                    // the same, in the app's language (the log above stays English)
                    val group = scopeName ?: ""
                    val whyUi = when {
                        gone != null -> tf("fast.goneWinner", "name" to (best?.let { b -> list.firstOrNull { it.id == b.id }?.name } ?: t("fast.theWinner")))
                        out.answered == 0 -> if (inScope.isEmpty()) t("fast.noneAnswered") else tf("fast.noneAnsweredIn", "group" to group)
                        else -> if (inScope.isEmpty()) tf("fast.noneCarried", "n" to out.tried) else tf("fast.noneCarriedIn", "n" to out.tried, "group" to group)
                    }
                    fastestNote.value = tf("fast.leftAlone", "why" to whyUi)
                    VpnState.addLog("Auto (fastest): $why; kept ${store.selectionLabel()}")
                    snack(whyUi.replaceFirstChar { it.uppercase() })
                    return@launch
                }
                val real = best.real ?: -1L
                val how = if (real >= 0) "$real ms through it" else "${best.tcp ?: -1L} ms handshake"
                store.saveSelection(best.id)
                storeRev.value = storeRev.value + 1
                val howUi = if (real >= 0) tf("fast.howReal", "ms" to "$real ms") else tf("fast.howTcp", "ms" to "${best.tcp ?: -1L} ms")
                fastestNote.value = if (inScope.isEmpty()) tf("fast.picked", "n" to list.size, "name" to srv.name, "how" to howUi)
                    else tf("fast.pickedIn", "n" to list.size, "group" to (scopeName ?: ""), "name" to srv.name, "how" to howUi)
                VpnState.addLog("Auto (fastest): ${srv.name} — $how, out of ${list.size} servers$inScope")
                snack(if (inScope.isEmpty()) tf("fast.snack", "name" to srv.name, "how" to howUi)
                    else tf("fast.snackIn", "group" to (scopeName ?: ""), "name" to srv.name, "how" to howUi))
                // Already up on something else: the service switches a live tunnel
                // onto the new choice itself (one tunnel, no gap without the VPN),
                // so there is no disconnect first any more.
                if (VpnService.prepare(app) != null) {
                    VpnState.addLog("Auto (fastest): Android has not given VPN permission — tap the ring to connect")
                    snack(t("fast.noPermission"))
                    return@launch
                }
                phase("")
                doConnect(app, store)
            } finally {
                phase("")
                if (run == fastestRun) fastestJob = null
            }
        }
    }

    /**
     * Up again on the current selection: one connect onto the live tunnel,
     * which the service makes as a switch (XrayVpnService.connect) — the new
     * tunnel replaces the old one in place. It used to be a disconnect, 0.6 s,
     * then a connect: for that pause and the new core's start the phone had no
     * VPN, every app straight out over the ISP. A Cancel meanwhile is the
     * user's Disconnect (disconnect below): its move overtakes this connect
     * wherever it is — in prepare(), queued for the service, or starting.
     */
    fun reconnect(ctx: Context, store: Store) {
        doConnect(ctx.applicationContext, store)
    }

    /** A newer IRNetFree than this one, for the card on Home ("" = none, or put off with Later). */
    val updateAvailable = MutableStateFlow("")
    private var updateJob: Job? = null

    /**
     * "A newer IRNetFree is out": GitHub's latest release, asked for at most
     * once a day (UpdateCheck) — directly, the app being outside its own tunnel.
     * Android runs no core an app downloads, so a newer core reaches a phone
     * only inside a newer APK, and this is how the phone hears of one. What the
     * last answer said is shown at once; only a 200 counts as an answer, a
     * failure is one log line and nothing on screen, and the next start asks again.
     */
    fun checkForUpdate(ctx: Context, store: Store) {
        val current = appVersion(ctx)
        publishUpdate(store, current)
        if (updateJob?.isActive == true || !UpdateCheck.due(store.updateCheckedAt, System.currentTimeMillis())) return
        updateJob = scope.launch {
            try {
                val (tag, url) = withContext(Dispatchers.IO) { latestRelease() }
                store.updateLatest = tag
                store.updateUrl = url
                store.updateCheckedAt = System.currentTimeMillis()
                publishUpdate(store, current)
                if (UpdateCheck.newer(tag, current)) VpnState.addLog("Update check: IRNetFree $tag is out (this is $current) — $url")
                else VpnState.addLog("Update check: the latest release is $tag — this build ($current) is not older")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                VpnState.addLog("Update check: GitHub could not be asked — ${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    /** "Later" on the card: this version is not mentioned again; a newer one will be. */
    fun dismissUpdate(store: Store) {
        val v = updateAvailable.value
        if (v.isEmpty()) return
        store.updateDismissed = v
        updateAvailable.value = ""
    }

    /** The newest release GitHub named, when it is newer than this build and was not put off. */
    private fun publishUpdate(store: Store, current: String) {
        val latest = store.updateLatest
        val show = latest.isNotEmpty() && latest != store.updateDismissed && UpdateCheck.newer(latest, current)
        updateAvailable.value = if (show) latest else ""
    }

    /** GitHub's latest release: its tag, and its APK (else its page). Blocking — IO only. */
    private fun latestRelease(): Pair<String, String> {
        val c = URL(UpdateCheck.LATEST_URL).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 10_000
            c.readTimeout = 10_000
            c.setRequestProperty("User-Agent", "IRNetFree-Android")
            c.setRequestProperty("Accept", "application/vnd.github+json")
            val code = c.responseCode
            if (code != 200) throw IllegalStateException("HTTP $code")
            val release = JSONObject(c.inputStream.bufferedReader().use { r -> r.readText() })
            val tag = release.optString("tag_name")
            if (tag.isEmpty()) throw IllegalStateException("the latest release names no version")
            return Pair(tag, UpdateCheck.downloadUrl(release, Build.SUPPORTED_ABIS.toList()))
        } finally {
            c.disconnect()
        }
    }
}

/**
 * Recompose the caller whenever AppWork has changed the store. The lists are
 * plain lists, not Compose state, so a screen showing them reads this to be
 * told — instead of the whole-tree rebuild that used to cancel the work.
 * (Not Unit-returning, so the read counts for the caller's own scope.)
 */
@Composable internal fun observeStore(): Int = AppWork.storeRev.collectAsState().value

/**
 * Pull to refresh: every subscription, one after another (AppWork queues them),
 * then one line on how it went. The fetches are AppWork's, so leaving the screen
 * stops only the spinner, never a fetch.
 */
internal suspend fun refreshAllSubs(ctx: Context, store: Store) {
    val subs = store.subs.toList()
    if (subs.isEmpty()) { AppWork.snack(t("subs.noneToRefresh")); return }
    val started = System.currentTimeMillis()
    subs.forEach { AppWork.refreshSub(ctx, store, it.id) }
    AppWork.subsBusy.first { it.isEmpty() }
    val ids = subs.mapTo(HashSet()) { it.id }
    val failed = store.subs.count { it.id in ids && it.lastError.isNotEmpty() && it.lastTried >= started }
    AppWork.snack(
        when {
            subs.size == 1 -> AppWork.subsNote.value.first
            failed == 0 -> tf("subs.refreshedN", "n" to subs.size)
            else -> tf("subs.failedN", "failed" to failed, "n" to subs.size)
        }
    )
}

/** One test's measurements. `phase` = the metric currently measuring. */
/** [upNotRun]: the upload leg was skipped because the round trip failed (Diagnostics.uploadAfter) — said, not shown as a failure. */
data class TestState(val tcp: Long? = null, val down: Long? = null, val up: Long? = null, val phase: String = "", val error: String? = null, val upNotRun: Boolean = false)

/** A TestState as NextConfig's order reads it. A core that would not start measured nothing but failed: it sorts with the failures. */
internal fun plainTest(t: TestState): NextConfig.Test =
    NextConfig.Test(if (t.tcp == null && t.down == null && t.error != null) -1L else t.tcp, t.down)

/** Its share link — a JSON server's config, pretty-printed (LinkParser.buildShareLink). */
internal fun copyLink(ctx: android.content.Context, s: ServerConfig) {
    copyConfigText(ctx, LinkParser.buildShareLink(s))
}

internal fun copyConfigText(ctx: android.content.Context, text: String) {
    val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
    // a very large JSON config can be more than a binder call carries (TransactionTooLargeException)
    if (runCatching { cm.setPrimaryClip(android.content.ClipData.newPlainText("config", text)) }.isFailure) {
        AppWork.snack(t("toast.copyFailed"))
        return
    }
    android.widget.Toast.makeText(ctx, t("toast.copied"), android.widget.Toast.LENGTH_SHORT).show()
}
