package com.irnetfree.vpn.ui

import android.content.Context
import android.content.Intent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.em
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
// by name: another star import here also has a Selection, and the star imports tie
import com.irnetfree.vpn.core.Selection
// by name too: the extended icons' star import has a `Groups` of its own (Icons.Filled.Groups)
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.core.GroupConfig
import com.irnetfree.vpn.net.Diagnostics
import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.GeoAssets
import com.irnetfree.vpn.vpn.VpnState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/* Home: the power ring, the exit chip, the figures and the selection sheet (plan 05, the MainActivity.kt split, step 13). */

/* ================================ CONNECT ================================ */
/**
 * Connect, in the shape the Android design doc gives it: one ring, then the
 * numbers, then the facts.
 *
 * The "protection strip" is the desktop Inspector rail folded into a row of
 * chips — but it says what this app can actually see on a phone. The desktop's
 * kill switch and leak guard are Windows adapter work with no Android
 * equivalent (a phone's equivalent is the system's own "Always-on VPN /Block
 * connections without VPN", which is not ours to report), so the chips here are
 * the tunnel's real scope, the real resolver mode, IPv6, and the core that is
 * really running — every one of them read from the store or from the device.
 */
@Composable
internal fun HomeScreen(store: Store) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val rev = observeStore()
    val state by VpnState.state.collectAsState()
    val err by VpnState.lastError.collectAsState()
    // A failure that kept the phone inside the VPN — the TUN held, no internet (XrayVpnService
    // holdAfterFail, a rebuild's wait): Reconnect stays offered, and so does a way out of it
    val held by VpnState.held.collectAsState()
    // What the running tunnel was started on — not whatever is selected now.
    val connectedLabel by VpnState.label.collectAsState()
    var ip by remember { mutableStateOf("—") }
    var latency by remember { mutableStateOf<Long?>(null) }
    var measuring by remember { mutableStateOf("") }
    var pickerOpen by remember { mutableStateOf(false) }
    var homeSheet by remember { mutableStateOf<String?>(null) }
    // "Auto (fastest)": what it is measuring right now, and the line that says
    // what it chose. Both empty until somebody asks for it. They live in
    // AppWork with the run itself, which a tab switch no longer abandons.
    val autoPhase by AppWork.fastestPhase.collectAsState()
    val autoNote by AppWork.fastestNote.collectAsState()
    val haptic = LocalHapticFeedback.current
    val connectedSince by VpnState.connectedSince.collectAsState()
    val health by VpnState.health.collectAsState()
    val settings = store.settings
    val version = remember { appVersion(ctx) }
    // The per-app list's apps this phone has — the tunnel's scope line counts those (installedCount), off the main thread
    val perAppN by produceState(settings.perApps.size, settings.perApps) {
        value = withContext(Dispatchers.IO) { runCatching { installedCount(ctx, settings.perApps) }.getOrDefault(settings.perApps.size) }
    }
    // Something is on its way to a connection — the tunnel coming up, or ⚡
    // measuring before it connects — and can be cancelled from the ring or the
    // button under your thumb.
    val busy = state == ConnState.CONNECTING || autoPhase.isNotEmpty()
    // A cancel or a disconnect asked for and not through yet: the screen says
    // "Cancelling…" / "Disconnecting…" at once instead of a "Connecting…" or
    // "Connected" that looks as if the tap did nothing — the service's worker
    // may be finishing a start first, for seconds. Over with the next change
    // of state (the one the tap brings, or a newer connect's).
    var cancelAsked by remember { mutableStateOf(false) }
    LaunchedEffect(busy) { if (!busy) cancelAsked = false }
    LaunchedEffect(state) { cancelAsked = false }
    var pinging by remember { mutableStateOf(false) }
    // The sparkline's own history: VpnState publishes a rate, not a series, and
    // this is the only screen that wants one. Cleared when the tunnel goes down.
    // Collected here and not read as state: a reading must not recompose all of Home.
    val spark = remember { mutableStateListOf<Pair<Long, Long>>() }
    LaunchedEffect(state) {
        if (state != ConnState.CONNECTED) spark.clear()
        else VpnState.traffic.collect { tr -> spark.add(tr.rxSpeed to tr.txSpeed); while (spark.size > 60) spark.removeAt(0) }
    }

    // What to do once Android has said yes (rememberConsent): "fastest", the
    // "next" config after a failed connect, or a plain connect.
    val withConsent = rememberConsent(store) { then: String ->
        when (then) {
            "fastest" -> AppWork.connectFastest(ctx, store)
            "next" -> doConnect(ctx, store, viaNext = true)
            else -> doConnect(ctx, store)
        }
    }
    // A failed connect on a plain server: the next config to try (NextConfig),
    // on the button under the state line. A chain, a group, a routing profile or
    // the pool has no "next", and nothing is offered while something is on its way.
    val tried by AppWork.nextTried.collectAsState()
    // only while what failed is still the selection: one picked since has not been tried, and must not count as tried
    val failedId by AppWork.nextFailed.collectAsState()
    // derivedStateOf: the pick reads every test, and Home is redrawn only when the pick itself changes
    val selNow = store.selection
    val nextUp: ServerConfig? = remember(state, busy, selNow, failedId, tried, rev) {
        derivedStateOf<ServerConfig?> {
            if (state == ConnState.ERROR && !busy && selNow == failedId) store.serverById(selNow)?.let { cur: ServerConfig ->
                NextConfig.pick(store.servers, cur.id, tried, AppWork.tests.mapValues { e: Map.Entry<String, TestState> -> plainTest(e.value) })
            } else null
        }
    }.value
    /** Remember the one that failed, select the next, connect the way the ring does (Android's consent included). */
    fun tryNext() {
        val cur = store.serverById(store.selection) ?: return
        val next = nextUp ?: return
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        AutoConnectOnce.manual = true
        AppWork.nextTried.value = tried + cur.id
        store.saveSelection(next.id)
        AppWork.touch()   // the exit chip shows it; only redrawn, so the consent launcher mid-ask stays
        VpnState.addLog("Try the next config: ${cur.name} failed; connecting to ${next.name}")
        withConsent("next")
    }
    // A newer IRNetFree, from the once-a-day check ("" = none, or put off with Later).
    val update by AppWork.updateAvailable.collectAsState()
    /**
     * The ring and the button under your thumb. While something is on its way
     * it CANCELS: ⚡ stops measuring (a tunnel already up stays up), and a
     * connect in flight goes down the ordinary disconnect path, which drops a
     * connect still being prepared before its service is ever started.
     */
    fun onPower() {
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        AutoConnectOnce.manual = true
        if (busy) {
            cancelAsked = true
            if (autoPhase.isNotEmpty()) AppWork.cancelFastest()
            if (state == ConnState.CONNECTING) AppWork.disconnect(ctx)
            return
        }
        if (state == ConnState.CONNECTED) { cancelAsked = true; AppWork.disconnect(ctx); return }
        // Nothing to connect to: say how to get something, instead of an error.
        if (!store.selectionResolves()) {
            if (store.servers.isEmpty()) { homeSheet = "import"; AppWork.snack(t("home.addFirst")) }
            else { pickerOpen = true; AppWork.snack(t("home.pickFirst")) }
            return
        }
        withConsent("connect")
    }
    fun selectedServer(): ServerConfig? {
        val sel = store.selection
        val s = store.serverById(sel) ?: store.chainById(sel.removePrefix("chain:"))?.let { store.chainMembers(it).firstOrNull() }
        // a group (or a chain entered through one) has no one address to knock on
        return if (Groups.isGroupRecord(s)) null else s
    }
    /** Is the selection a group, or a chain whose first hop is one? */
    fun selectedViaGroup(): Boolean {
        val sel = store.selection
        if (store.groupById(sel) != null) return true
        val c = store.chainById(sel.removePrefix("chain:")) ?: return false
        return Groups.isGroupRecord(store.chainMembers(c).firstOrNull())
    }
    /** A TCP ping of the selected server, asked for by a tap; the result is kept with the other tests. */
    fun pingSelected() {
        val srv = selectedServer()
        if (srv == null) {
            // a group has no one address to knock on (the desktop's ping:tcp says the same)
            AppWork.snack(if (selectedViaGroup()) t("home.groupNoPing") else t("home.nothingToPing"))
            return
        }
        if (pinging) return
        pinging = true
        val app = ctx.applicationContext
        scope.launch {
            // a UDP-only server (Fastest.udpOnly) has no TCP port to knock on: a real
            // round trip through a throwaway core instead, as ⚡ measures it
            if (Fastest.udpOnly(srv)) {
                val real = realDelayThrough(app, srv, Fastest.UDP_TIMEOUT_MS)
                AppWork.putReal(srv.id, real)
                pinging = false
                if (real < 0) AppWork.snack(tf("home.noAnswerThrough", "name" to srv.name))   // plan 05 A12
                return@launch
            }
            val ms = withContext(Dispatchers.IO) { Diagnostics.tcpPing(srv.address, srv.port) }
            AppWork.putPing(srv.id, ms)
            pinging = false
            if (ms < 0) AppWork.snack(tf("home.noAnswer", "name" to srv.name, "port" to srv.port))
        }
    }
    // The last TCP ping of the selected server (a chain: its first hop), from
    // wherever it was measured — a tap here, a test on Servers, ⚡. Never
    // measured on its own: pinging a server nobody asked about, every time the
    // app opens, is not ours to do. A UDP-only server's is its real round trip.
    val selUdp = selectedServer()?.let { s: ServerConfig -> Fastest.udpOnly(s) } == true
    // The tests map is one state to Compose: read plainly here, every result for any
    // server ran all of Home again during ⚡ or ping all. Only the selected one's moves it.
    val selId: String? = selectedServer()?.id
    val selRaw: TestState? = remember(selId) { derivedStateOf { selId?.let { id: String -> AppWork.tests[id] } } }.value
    val selTest = selRaw?.let { t: TestState -> if (selUdp) t.copy(tcp = t.down) else t }

    /**
     * Choose the server instead of being told which one, then connect to it —
     * the ⚡ row in the Windows picker (renderer/app.js connectAuto).
     *
     * IT SAYS WHICH ONE IT PICKED, three times over: the choice is SAVED, so the
     * exit chip and the connected line now name it like any other selection; a
     * line under the chip says it was chosen automatically, out of how many, and
     * on what measurement; and the same sentence goes to the log, where it is
     * still there tomorrow. An auto-connect you cannot audit is a mystery, not a
     * convenience.
     *
     * Nothing is changed when nothing answers: the selection you had is still
     * the selection you have.
     *
     * Android's permissions are asked for FIRST, so the run itself (AppWork)
     * can connect at its end without a screen to show a dialog from.
     */
    fun connectFastest() {
        if (store.servers.size < 2 || autoPhase.isNotEmpty()) return
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        AutoConnectOnce.manual = true
        withConsent("fastest")
    }

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        /* ---- header: brand (and the version under it), mode, uptime ---- */
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            LtrBlock { Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(18.dp).clip(RoundedCornerShape(5.dp)).background(PRIMARY))
                    Spacer(Modifier.width(8.dp))
                    Text("IR", color = TXT, fontWeight = FontWeight.Bold, fontSize = 14.sp, letterSpacing = 0.06.em)
                    Text("NETFREE", color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 14.sp, letterSpacing = 0.06.em)
                }
                // Which build this is, where a screenshot will show it.
                if (version.isNotEmpty()) Text(
                    "v$version", color = MUTED2, fontSize = 9.sp, fontFamily = MONO,
                    modifier = Modifier.padding(start = 26.dp)
                )
            } }
            Spacer(Modifier.weight(1f))
            Text(
                if (settings.advancedMode) t("mode.advancedBadge") else t("mode.simpleBadge"),
                color = MUTED, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em,
                modifier = Modifier.clip(RoundedCornerShape(50)).border(1.dp, STROKE, RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 4.dp)
            )
            if (connectedSince > 0) { Spacer(Modifier.width(8.dp)); Uptime(connectedSince, MUTED) }
            IconButton(onClick = { homeSheet = "import" }) { Icon(Icons.Filled.AddCircle, t("home.addConfig"), tint = PRIMARY) }
        }
        HorizontalDivider(color = STROKE)

        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 20.dp)) {
            /* ---- a newer IRNetFree: on a phone, the way newer cores arrive ---- */
            if (update.isNotEmpty()) {
                UpdateCard(update, onDownload = { openUpdate(ctx, store) }, onLater = { AppWork.dismissUpdate(store) })
                Spacer(Modifier.height(16.dp))
            }

            /* ---- the ring ---- */
            PowerRing(state, busy, ::onPower)
            Spacer(Modifier.height(14.dp))
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    when {
                        busy && cancelAsked -> t("state.cancelling")
                        state == ConnState.CONNECTED && cancelAsked -> t("state.disconnecting")
                        state == ConnState.CONNECTED -> t("state.connected")
                        state == ConnState.CONNECTING -> t("state.connecting")
                        autoPhase.isNotEmpty() -> t("home.findingFastest")
                        state == ConnState.ERROR -> t("state.notConnected")
                        else -> t("state.notProtected")
                    },
                    color = TXT, fontSize = 19.sp, fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(5.dp))
                Text(
                    when {
                        // ⚡ says what it is measuring, even over a tunnel still up
                        autoPhase.isNotEmpty() -> tf("home.phaseCancel", "phase" to autoPhase)
                        // the server carrying traffic; picking another one only
                        // changes what the NEXT connect uses
                        state == ConnState.CONNECTED -> connectedLabel.ifBlank { selectionWord(store) }
                        state == ConnState.CONNECTING -> t("home.starting")
                        // a refusal in the app's language (PlanWords, plan 05 A12); anything else as the service said it
                        state == ConnState.ERROR -> PlanWords.shown(err, Words.SHOWN).ifBlank { t("home.seeLogs") }
                        else -> t("home.tapToConnect")
                    },
                    color = if (state == ConnState.ERROR && !busy) BAD else MUTED,
                    fontSize = 11.sp, fontFamily = MONO, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis
                )
            }

            /* ---- a failed connect: the next config, one tap away (NextConfig) ---- */
            if (nextUp != null) {
                Spacer(Modifier.height(12.dp))
                OutlinedButton(
                    onClick = { tryNext() },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = PRIMARY), border = BorderStroke(1.dp, PRIMARY_DIM)
                ) { Text(tf("home.tryNext", "name" to nextUp.name), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }

            /* ---- a failure that holds the phone inside the VPN: the Stop the notification also has ---- */
            if (state == ConnState.ERROR && held && !busy) {
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = { AppWork.disconnect(ctx) },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT2), border = BorderStroke(1.dp, STROKE)
                ) { Text(t("home.unblock"), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }

            /* ---- post-connect verdict: does traffic really work ---- */
            health?.let { h ->
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                    .background((if (h.ok) PRIMARY else BAD).copy(alpha = 0.10f)).padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(if (h.ok) "✓" else "✗", color = if (h.ok) PRIMARY else BAD, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(8.dp))
                    Text(h.text, color = if (h.ok) PRIMARY else BAD, fontSize = 12.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }

            /* ---- Android may stop a VPN in the background: said once ---- */
            BatteryCard(store)

            /* ---- let the app choose the exit (Windows: the picker's ⚡ row) ----
                   On the front screen and not only inside the picker, because on
                   a phone this is the shortest honest answer to "which one do I
                   pick?" — one tap, and it tells you what it picked. The exit
                   itself sits at the bottom now, under the thumb. */
            if (store.servers.size >= 2) {
                Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                    val running = autoPhase.isNotEmpty()
                    Box(
                        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(50))
                            .border(1.dp, if (running) AMBER.copy(alpha = 0.5f) else PRIMARY_DIM, RoundedCornerShape(50))
                            // while it runs the same chip stops it
                            .clickable(onClickLabel = if (running) t("power.cancel") else t("home.fastestA11y")) {
                                if (running) { cancelAsked = true; AppWork.cancelFastest() } else connectFastest()
                            }
                            .padding(horizontal = 18.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            if (running) t("home.stopTesting") else t("home.fastest"),
                            color = if (running) AMBER else PRIMARY,
                            fontSize = 13.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
            if (autoNote.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(
                    autoNote, color = MUTED, fontSize = 10.sp, fontFamily = MONO,
                    textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth()
                )
            }

            /* ---- the numbers: advanced mode only (the design's simple mode is
                   one ring and one decision) ---- */
            if (settings.advancedMode) {
            Spacer(Modifier.height(12.dp))
            TrafficMetrics()
            Spacer(Modifier.height(10.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Metric(Modifier.weight(1f), if (selUdp) t("metric.udp") else t("metric.tcp"), if (pinging) "…" else fmtLat(selTest?.tcp), if (selUdp) t("metric.throughTestCore") else t("metric.toServer"), if (pinging) AMBER else latColor(selTest?.tcp))
                Metric(Modifier.weight(1f), t("metric.real"), if (measuring == "delay") "…" else fmtLat(latency), t("metric.throughTunnel"), if (measuring == "delay") AMBER else latColor(latency))
            }

            /* ---- transfer speed ---- */
            Spacer(Modifier.height(10.dp))
            Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
                Column(Modifier.padding(14.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(t("chart.title"), color = TXT, fontSize = 13.sp, modifier = Modifier.weight(1f))
                        Text(t("chart.down"), color = PRIMARY, fontSize = 9.sp, fontFamily = MONO)
                        Spacer(Modifier.width(8.dp))
                        Text(t("chart.up"), color = MUTED, fontSize = 9.sp, fontFamily = MONO)
                    }
                    Spacer(Modifier.height(10.dp))
                    Sparkline(spark, Modifier.fillMaxWidth().height(64.dp))
                    // the chart runs left to right (newest on the right) in either language, and so do its ends
                    LtrBlock {
                        Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                            Text(tf("chart.last", "n" to spark.size), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, modifier = Modifier.weight(1f))
                            Text(t("chart.now"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO)
                        }
                    }
                }
            }

            /* ---- the tunnel's real scope ---- */
            Spacer(Modifier.height(10.dp))
            ApplyBar(store, settings)
            Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(t("home.tunnel"), color = TXT, fontSize = 13.sp)
                        Text(
                            // as the VPN takes it: "only these" with none of them left is the whole device (TunnelSetup.perApp),
                            // and an app no longer on the phone is in nobody's count (XrayVpnService.applyPerApp skips it)
                            when {
                                settings.perAppMode == "allow" && perAppN > 0 -> tf("home.onlyApps", "n" to perAppN)
                                settings.perAppMode == "disallow" && perAppN > 0 -> tf("home.allAppsBut", "n" to perAppN)
                                else -> t("home.wholeSystem")
                            },
                            color = MUTED, fontSize = 11.sp, fontFamily = MONO
                        )
                    }
                    Box(Modifier.size(9.dp).clip(CircleShape).background(if (state == ConnState.CONNECTED) PRIMARY else MUTED2))
                }
            }
            }

            /* ---- protection strip ---- */
            Spacer(Modifier.height(16.dp))
            Text(t("home.protection"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
            Spacer(Modifier.height(8.dp))
            val geo = remember { GeoAssets.available(ctx) }
            // The core a plan would actually run on, asked the same way the service
            // asks it — not just the default setting.
            // rev: an edit of the selected chain, group or profile changes its plan, and with it the core (plan 05 A6)
            val core = remember(rev, settings.defaultEngine, store.selection) {
                EngineChoice.chooseEngine(runCatching { store.buildPlan() }.getOrNull(), settings.defaultEngine)
            }
            FlowChips(listOf(
                Pair(if (settings.dnsManaged) t("chip.dnsManaged") else t("chip.dnsGiven"), settings.dnsManaged),
                Pair(tf("chip.routing", "mode" to routingModeLabel(settings.routingMode)), settings.routingMode != "global"),
                Pair(if (geo) t("chip.geoOn") else t("chip.geoMissing"), geo),
                Pair(if (settings.ipv6) t("chip.ipv6On") else t("chip.ipv6Off"), settings.ipv6),
                Pair(tf("chip.core", "core" to core), true)
            ))

            /* ---- quick actions ---- */
            Spacer(Modifier.height(16.dp))
            if (settings.advancedMode) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = { pingSelected() },
                    modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT2), border = BorderStroke(1.dp, STROKE)
                ) { Text(t("home.pingTest"), fontSize = 12.sp) }
                OutlinedButton(
                    onClick = {
                        // the running tunnel's port, not Settings' — a port changed there waits for Apply, and its
                        // credentials are the session's (LocalProxyAuth): "IP check failed" on a working tunnel otherwise
                        val sp = if (state == ConnState.CONNECTED) (LocalProxyAuth.activePort ?: store.settings.socksPort) else null
                        measuring = "delay"
                        scope.launch {
                            val ms = withContext(Dispatchers.IO) { Diagnostics.httpLatency(sp) }
                            latency = if (ms >= 0) ms else null
                            val r = withContext(Dispatchers.IO) { Diagnostics.ipInfo(sp) }
                            ip = if (r.ok) "${flag(r.countryCode)} ${r.ip}" else t("home.ipFail")
                            measuring = ""
                            if (!r.ok) AppWork.snack(t("home.ipCheckFailed") + if (r.error.isNotBlank()) ": ${r.error}" else "")
                        }
                    },
                    modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT2), border = BorderStroke(1.dp, STROKE)
                ) { Text(t("home.checkIp"), fontSize = 12.sp) }
                // connected — or failed with the TUN held, where a Reconnect is the way back (A-H2)
                val mayReconnect = state == ConnState.CONNECTED || (state == ConnState.ERROR && held)
                OutlinedButton(
                    onClick = { if (mayReconnect) AppWork.reconnect(ctx, store) },
                    enabled = mayReconnect,
                    modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT2), border = BorderStroke(1.dp, STROKE)
                ) { Text(t("home.reconnect"), fontSize = 12.sp) }
            }
            if (ip != "—") {
                Spacer(Modifier.height(8.dp))
                Text(tf("home.egress", "ip" to ip), color = MUTED, fontSize = 11.sp, fontFamily = MONO)
            }
            Spacer(Modifier.height(20.dp))
        }

        /* ---- under the thumb: what you connect to, and the button ----
               The ring sits high on a tall phone; the exit and Connect / Cancel /
               Disconnect are pinned at the bottom, where a thumb already is. */
        HorizontalDivider(color = STROKE)
        Box(Modifier.fillMaxWidth().background(BG2).padding(horizontal = 12.dp, vertical = 10.dp)) {
            if (store.servers.isEmpty()) {
                // Nothing to connect to yet: one thing to do about it.
                EmptyState(
                    t("home.noServer"),
                    t("home.noServerHint"),
                    t("home.addServerOrSub")
                ) { homeSheet = "import" }
            } else Row(verticalAlignment = Alignment.CenterVertically) {
                ExitChip(store, selTest, pinging, Modifier.weight(1f), onPick = { pickerOpen = true }, onPing = { pingSelected() })
                Spacer(Modifier.width(10.dp))
                PowerButton(state, busy, ::onPower)
            }
        }
    }
    if (pickerOpen) SelectionSheet(
        store,
        onAuto = { pickerOpen = false; connectFastest() },
        onDismiss = { pickerOpen = false },
        // touch(): this screen observes the store; the whole-tree rebuild it used to take lost the chart, the scroll and the ring
        onPick = { pickerOpen = false; AppWork.touch() }
    )
    AddConfigSheets(store, homeSheet, { homeSheet = it })
}

/**
 * The power ring. Connected it is a solid mint disc with a ring pulsing out of
 * it; otherwise a dark disc with a hairline. The glyph is the power symbol drawn
 * as an arc with a gap at the top, which is what the design shows.
 *
 * [busy] (connecting, or ⚡ measuring) it spins around a ✕: the ring is also
 * how you cancel, and it should look like it.
 */
@Composable private fun PowerRing(state: ConnState, busy: Boolean, onPower: () -> Unit) {
    val on = state == ConnState.CONNECTED
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Box(Modifier.size(188.dp), contentAlignment = Alignment.Center) {
            if (on) Pulse()
            Box(
                Modifier.size(170.dp).clip(CircleShape)
                    .background(if (on) PRIMARY else Color(0xFF101B19))
                    .border(if (on) 0.dp else 1.dp, if (on) Color.Transparent else Color(0xFF21302D), CircleShape)
                    .clickable(onClickLabel = if (busy) t("power.cancel") else if (on) t("power.disconnect") else t("power.connect")) { onPower() },
                contentAlignment = Alignment.Center
            ) {
                if (busy) Box(contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = if (on) ON_PRIMARY else PRIMARY, strokeWidth = 4.dp, modifier = Modifier.size(64.dp))
                    Icon(Icons.Filled.Close, t("power.cancel"), tint = if (on) ON_PRIMARY else TXT2, modifier = Modifier.size(26.dp))
                } else PowerGlyph(if (on) ON_PRIMARY else Color(0xFF486B63))
            }
        }
    }
}

/**
 * The ring pulsing out of the connected disc. Only while connected, and its
 * two values are read in the layer block (the draw phase): a frame of it
 * recomposes nothing.
 */
@Composable private fun Pulse() {
    val ring = rememberInfiniteTransition(label = "ring")
    val grow = ring.animateFloat(1f, 1.28f, infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart), label = "scale")
    val fade = ring.animateFloat(0.5f, 0f, infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart), label = "alpha")
    Box(Modifier.size(170.dp).graphicsLayer { scaleX = grow.value; scaleY = grow.value; alpha = fade.value }.clip(CircleShape).border(2.dp, PRIMARY, CircleShape))
}

/**
 * The same decision as the ring, under the thumb: Connect, Cancel while
 * something is on its way, Disconnect once it is up.
 */
@Composable private fun PowerButton(state: ConnState, busy: Boolean, onPower: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    val mod = Modifier.heightIn(min = 52.dp).widthIn(min = 104.dp)
    val pad = PaddingValues(horizontal = 16.dp)
    when {
        busy -> OutlinedButton(
            onClick = onPower, modifier = mod, shape = shape, contentPadding = pad, border = BorderStroke(1.dp, AMBER.copy(alpha = 0.6f)),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = AMBER)
        ) { Text(t("power.cancel"), fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }
        state == ConnState.CONNECTED -> OutlinedButton(
            onClick = onPower, modifier = mod, shape = shape, contentPadding = pad, border = BorderStroke(1.dp, STROKE),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT)
        ) { Text(t("power.disconnect"), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1) }
        else -> Button(
            onClick = onPower, modifier = mod, shape = shape, contentPadding = pad,
            colors = ButtonDefaults.buttonColors(containerColor = PRIMARY, contentColor = ON_PRIMARY)
        ) { Text(t("power.connect"), fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }
    }
}

/** The power symbol: a ring open at the top, with a stem through the gap. */
@Composable private fun PowerGlyph(tint: Color) {
    Canvas(Modifier.size(52.dp)) {
        val stroke = 5.dp.toPx()
        val inset = stroke / 2
        drawArc(
            color = tint, startAngle = -60f, sweepAngle = 300f, useCenter = false,
            topLeft = Offset(inset, inset),
            size = Size(size.width - stroke, size.height - stroke),
            style = Stroke(width = stroke, cap = StrokeCap.Round)
        )
        drawLine(
            color = tint,
            start = Offset(size.width / 2, -6.dp.toPx()),
            end = Offset(size.width / 2, size.height * 0.34f),
            strokeWidth = stroke, cap = StrokeCap.Round
        )
    }
}

/**
 * The selected exit: its flag, name, protocol and last ping. Tapping it opens
 * the picker; tapping the ping measures it again (a TCP handshake, nothing more).
 */
@Composable private fun ExitChip(store: Store, result: TestState?, pinging: Boolean, modifier: Modifier, onPick: () -> Unit, onPing: () -> Unit) {
    observeStore()   // reads the store's lists: redrawn when they change, not only when its caller is (plan 05 A6)
    val srv = store.serverById(store.selection)
    val (flag, label) = if (srv != null) ServerLabel.split(srv.name) else null to selectionWord(store)
    // a routing profile whose traffic rides on a base says which (spec §3: the small path's "via <base>")
    val viaBase = if (srv != null) null else store.selectedProfile()?.let { p: RoutingProfile -> RoutingProfiles.effectiveDefVia(p) ?: p.base }
    // a group (Groups.kt) says how many configs it spreads over, and how
    val grp = if (srv != null) null else store.groupById(store.selection)
    Row(
        modifier.heightIn(min = 56.dp).clip(RoundedCornerShape(14.dp)).background(CARD)
            .border(1.dp, STROKE, RoundedCornerShape(14.dp)).clickable(onClickLabel = t("exit.choose")) { onPick() }
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (srv != null) Leading(flag, srv.protocol)
        Spacer(Modifier.width(if (srv != null) 10.dp else 2.dp))
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(label, color = TXT, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                when {
                    srv != null -> badge(srv.protocol) + " · " + t("exit.tapChange")
                    grp != null -> configsWord(store.groupSize(grp.id)) + " · " + strategyWord(grp.strategy).lowercase() + " · " + t("exit.tapChange")
                    viaBase != null -> tf("exit.via", "name" to targetWord(store, viaBase)) + " · " + t("exit.tapChange")
                    else -> t("exit.tapChange")
                },
                color = MUTED2, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
        }
        // The ping: its own 48 dp target, so measuring never opens the picker.
        Box(
            Modifier.heightIn(min = 48.dp).widthIn(min = 52.dp).clickable(onClickLabel = t("exit.ping")) { onPing() }.padding(horizontal = 8.dp),
            contentAlignment = Alignment.Center
        ) {
            val ms = result?.tcp
            when {
                pinging -> Text("…", color = AMBER, fontSize = 13.sp, fontFamily = MONO)
                ms != null -> Text(if (ms >= 0) "$ms ms" else "×", color = latColor(ms), fontSize = 12.sp, fontFamily = MONO, maxLines = 1)
                else -> Text(t("exit.ping"), color = MUTED, fontSize = 11.sp, fontFamily = MONO)
            }
        }
    }
}

/** Down and up, live. Collected here so that a reading redraws these two tiles and nothing else of Home. */
@Composable private fun TrafficMetrics() {
    val traffic by VpnState.traffic.collectAsState()
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Metric(Modifier.weight(1f), t("metric.down"), fmtSpeed(traffic.rxSpeed), tf("metric.total", "v" to fmtBytes(traffic.rxBytes)), PRIMARY)
        Metric(Modifier.weight(1f), t("metric.up"), fmtSpeed(traffic.txSpeed), tf("metric.total", "v" to fmtBytes(traffic.txBytes)), TXT)
    }
}

/** How long the tunnel has been up, ticking on its own: each second redraws this text and not the screen around it. [line]: the words around the time. */
@Composable internal fun Uptime(connectedSince: Long, color: Color, line: (String) -> String = { d: String -> d }) {
    var elapsed by remember { mutableStateOf(0L) }
    LaunchedEffect(connectedSince) {
        while (connectedSince > 0) {
            // off screen: no tick until the app is seen again (VpnState.uiVisible)
            if (!VpnState.uiVisible.value) VpnState.uiVisible.first { v: Boolean -> v }
            elapsed = System.currentTimeMillis() - connectedSince; delay(1000)
        }
        elapsed = 0L
    }
    Text(line(fmtDuration(elapsed)), color = color, fontSize = 10.sp, fontFamily = MONO)
}

/** One metric tile: a mono label, the value, and what it is measuring. */
@Composable private fun Metric(modifier: Modifier, label: String, value: String, sub: String, tint: Color) {
    Card(modifier, colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
        Column(Modifier.padding(13.dp)) {
            Text(label, color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
            Spacer(Modifier.height(5.dp))
            Text(value, color = tint, fontSize = 17.sp, fontFamily = MONO, fontWeight = FontWeight.Bold, maxLines = 1)
            Text(sub, color = MUTED2, fontSize = 9.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Download solid, upload dashed, both scaled to the largest value on screen. */
@Composable private fun Sparkline(points: List<Pair<Long, Long>>, modifier: Modifier) {
    Canvas(modifier) {
        if (points.size < 2) return@Canvas
        val peak = points.maxOf { maxOf(it.first, it.second) }.coerceAtLeast(1L).toFloat()
        val dx = size.width / (points.size - 1).toFloat()
        fun path(pick: (Pair<Long, Long>) -> Long): Path = Path().apply {
            points.forEachIndexed { i, p ->
                val x = i * dx
                val y = size.height - (pick(p) / peak) * size.height
                if (i == 0) moveTo(x, y) else lineTo(x, y)
            }
        }
        drawPath(path { it.first }, PRIMARY, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
        drawPath(
            path { it.second }, MUTED,
            style = Stroke(width = 1.5.dp.toPx(), cap = StrokeCap.Round, pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f)))
        )
    }
}

/** The protection chips, wrapped onto as many lines as they need. */
@Composable private fun FlowChips(items: List<Pair<String, Boolean>>) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        items.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                row.forEach { (text, good) ->
                    Text(
                        text, color = if (good) TXT2 else MUTED, fontSize = 10.sp, fontFamily = MONO,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(if (good) PRIMARY_TINT else CARD)
                            .border(1.dp, if (good) PRIMARY_DIM else STROKE, RoundedCornerShape(50))
                            .padding(horizontal = 9.dp, vertical = 5.dp)
                    )
                }
            }
        }
    }
}

/**
 * "IRNetFree vX is out" (AppWork.checkForUpdate). Android runs no core an app
 * downloads, so on a phone the newer cores come inside the newer APK — the
 * card says so. Download opens the release's APK (the browser takes it from
 * there); Later puts this version off for good, and a newer one is said again.
 */
@Composable private fun UpdateCard(version: String, onDownload: () -> Unit, onLater: () -> Unit) {
    val v = if (version.startsWith("v")) version else "v$version"
    Card(
        Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = CARD), border = BorderStroke(1.dp, PRIMARY_DIM)
    ) {
        Column(Modifier.padding(start = 14.dp, end = 6.dp, top = 12.dp)) {
            Text(tf("upd.out", "v" to v), color = TXT, fontSize = 13.sp, modifier = Modifier.padding(end = 8.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onLater) { Text(t("btn.later"), color = MUTED, fontSize = 13.sp) }
                TextButton(onClick = onDownload) { Text(t("btn.download"), color = PRIMARY, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

/**
 * Android may stop a VPN to save battery: said once, in the update card's
 * style, to somebody who has connected at least once and whose phone has not
 * exempted the app. The button opens the system's own list of exemptions, which
 * needs no permission; closing the card is for good.
 */
@Composable private fun BatteryCard(store: Store) {
    val ctx = LocalContext.current
    val state by VpnState.state.collectAsState()
    val seen by VpnState.uiVisible.collectAsState()
    var dismissed by remember { mutableStateOf(store.batteryCardDismissed) }
    // asked again each time the app comes back: the exemption is given in the system's screen.
    // Started from the last answer (the first one per process asked here, one cheap binder
    // call): from false, the card was inserted a frame after Home, pushing all below it down.
    val first = BatteryCache.limited ?: batteryLimited(ctx).also { v: Boolean -> BatteryCache.limited = v }
    val limited by produceState(first, seen) {
        if (seen) {
            val v = withContext(Dispatchers.IO) { batteryLimited(ctx) }
            BatteryCache.limited = v
            value = v
        }
    }
    if (dismissed || !limited || !(state == ConnState.CONNECTED || store.everConnected)) return
    Spacer(Modifier.height(14.dp))
    Card(
        Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = CARD), border = BorderStroke(1.dp, PRIMARY_DIM)
    ) {
        Column(Modifier.padding(start = 14.dp, end = 6.dp, top = 12.dp)) {
            Text(t("battery.note"), color = TXT, fontSize = 13.sp, modifier = Modifier.padding(end = 8.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { dismissed = true; store.batteryCardDismissed = true }) { Text(t("btn.close"), color = MUTED, fontSize = 13.sp) }
                TextButton(onClick = { openBatterySettings(ctx) }) { Text(t("battery.open"), color = PRIMARY, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

/** Is the app still under Android's battery optimisation? False when the platform will not say: no card. */
private fun batteryLimited(ctx: Context): Boolean = runCatching {
    // `.not()`, never a line that opens with `!`: after `as Type` the parser reads it as the type's own mark
    val pm = ctx.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
    pm.isIgnoringBatteryOptimizations(ctx.packageName).not()
}.getOrDefault(false)

/** batteryLimited's last answer in this process (null = not asked yet): BatteryCard starts from it. */
private object BatteryCache { @Volatile var limited: Boolean? = null }

private fun openBatterySettings(ctx: Context) {
    runCatching { ctx.startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
        .onFailure { AppWork.snack(t("battery.noScreen")) }
}

/**
 * The exit picker. Every row here is a SELECTION except the first one: "Auto
 * (fastest)" is an action — it measures, then connects — which is exactly how
 * the same row behaves in the Windows picker, and why it sits above the divider
 * rather than in the list with a tick beside it.
 *
 * A lazy list, with the servers under their subscription's name as on Servers:
 * a subscription can hold hundreds, and one flat list of them was a long scroll
 * with nothing to find your own by.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun SelectionSheet(store: Store, onAuto: () -> Unit, onDismiss: () -> Unit, onPick: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = CARD) {
        val rev = observeStore()
        // an old plain "__advanced__" selection is the first profile's row
        val selKey = store.selectedProfile()?.let { p: RoutingProfile -> Selection.forProfile(p.id) } ?: store.selection
        // an extension that is not installed has no rows here — but the selected one
        // keeps its row whatever its extension (Modules.pickerShows)
        val mods = store.modules
        val modes = buildList {
            if (store.poolEnabledValid().isNotEmpty() && Modules.pickerShows(mods, Modules.POOL, Store.POOL_ID, selKey)) add(Store.POOL_ID to "🧩 " + tf("pick.pool", "n" to store.poolEnabledValid().size))
            // one row per routing profile that has rules or a default (spec §1)
            store.profiles.filter { p: RoutingProfile -> store.profileReady(p) && Modules.pickerShows(mods, Modules.ADVANCED_ROUTING, Selection.forProfile(p.id), selKey) }
                .forEach { p: RoutingProfile -> add(Selection.forProfile(p.id) to "🧭 ${p.name}") }
            store.chains.filter { c: ChainConfig -> store.chainReady(c) && Modules.pickerShows(mods, Modules.CHAINS, "chain:${c.id}", selKey) }
                .forEach { c: ChainConfig -> add("chain:${c.id}" to "⛓ ${c.name}") }
            // a group (Groups.kt) is selected by its bare id, like a server
            store.groups.forEach { g: GroupConfig ->
                val n = store.groupSize(g.id)
                if (n > 0 && Modules.pickerShows(mods, Modules.GROUPS, g.id, selKey)) add(g.id to "⧉ ${g.name} · ${configsWord(n)}")
            }
        }
        // the store's lists change only with storeRev (a subscription refreshed while this is open)
        val groups = remember(rev, store.selection) { ServerGroups.build(store.servers, store.subs, "", emptySet(), store.selection) }
        val pick: (String) -> Unit = { id -> store.saveSelection(id); onPick() }
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 560.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
            item { Text(t("pick.title"), color = TXT, fontWeight = FontWeight.Bold, modifier = Modifier.padding(16.dp)) }
            if (store.servers.size >= 2) item {
                Column {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable { onAuto() }.padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("⚡", fontSize = 15.sp)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(t("pick.auto"), color = PRIMARY, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                t("pick.autoHint"),
                                color = MUTED, fontSize = 10.sp, fontFamily = MONO, maxLines = 2, overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    HorizontalDivider(color = STROKE)
                }
            }
            if (modes.isEmpty() && store.servers.isEmpty()) item { Text(t("pick.noServers"), color = MUTED, modifier = Modifier.padding(16.dp)) }
            // contentType, not keys (plan 05 A15): a chain's or a server's id is not promised unique here, and a key used twice ends the app
            items(modes, contentType = { "mode" }) { (id, lbl) -> PickRow(lbl, null, null, null, selKey == id, null) { pick(id) } }
            for (g in groups) {
                if (g.servers.isEmpty()) continue
                item {
                    Text(
                        g.title.uppercase(), color = MUTED2, fontSize = 10.sp, fontFamily = MONO, letterSpacing = 0.08.em, maxLines = 1,
                        overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 4.dp)
                    )
                }
                items(g.servers, contentType = { "server" }) { s ->
                    val (flag, label) = ServerLabel.split(s.name)
                    // this row's own result: it redraws when that one changes, not on every test (plan 05 A15)
                    val result by remember(s.id) { derivedStateOf { AppWork.tests[s.id] } }
                    // a UDP-only server ⚡ measured shows its real round trip (no handshake to time)
                    PickRow(label, flag, s.protocol, s.address, store.selection == s.id, result?.let { t: TestState -> t.tcp ?: t.down }) { pick(s.id) }
                }
            }
        }
    }
}

/** One row of the picker: 56 dp, the flag or protocol, the name, the last ping, a tick when it is the one. */
@Composable private fun PickRow(label: String, flag: String?, proto: String?, address: String?, selected: Boolean, ping: Long?, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).background(if (selected) CARD_SEL else Color.Transparent)
            .clickable { onClick() }.padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (proto != null) { Leading(flag, proto); Spacer(Modifier.width(10.dp)) }
        Column(Modifier.weight(1f)) {
            Text(
                label, color = TXT, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
            )
            if (proto != null) Text(
                badge(proto) + (if (address.isNullOrBlank()) "" else " · $address"),
                color = MUTED2, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
        }
        if (ping != null) { Spacer(Modifier.width(8.dp)); Text(fmtLat(ping), color = latColor(ping), fontSize = 12.sp, fontFamily = MONO) }
        if (selected) { Spacer(Modifier.width(10.dp)); Icon(Icons.Filled.CheckCircle, t("a11y.selected"), tint = PRIMARY) }
    }
}
