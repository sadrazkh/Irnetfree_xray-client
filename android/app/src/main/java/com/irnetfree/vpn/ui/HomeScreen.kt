package com.irnetfree.vpn.ui

import android.content.Context
import android.content.Intent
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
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

/** Live connection controls, exit illustration and diagnostics. */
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
    var details by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }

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
    val on = state == ConnState.CONNECTED
    val snapshot by VpnState.exit.collectAsState()
    val session = snapshot.session
    var latency by remember(session) { mutableStateOf<Long?>(null) }
    var measuring by remember(session) { mutableStateOf("") }
    // A manual, untunnelled observation belongs to this visible screen only.
    // Never publish it to the VPN exit, session log, snackbar or saved state.
    val visible by VpnState.uiVisible.collectAsState()
    var direct by remember(session, visible) { mutableStateOf<Diagnostics.IpInfo?>(null) }
    var checking by remember(session, visible) { mutableStateOf(false) }
    val exit = when (state) {
        ConnState.CONNECTED -> snapshot.info
        ConnState.DISCONNECTED -> direct
        else -> null
    }
    LaunchedEffect(direct) {
        if (direct != null) {
            delay(60_000)
            direct = null
        }
    }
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
    LaunchedEffect(state, session) {
        spark.clear()
        if (state == ConnState.CONNECTED) VpnState.traffic.collect { tr -> spark.add(tr.rxSpeed to tr.txSpeed); while (spark.size > 60) spark.removeAt(0) }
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

    val core = remember(rev, settings.defaultEngine, store.selection) {
        EngineChoice.chooseEngine(runCatching { store.buildPlan() }.getOrNull(), settings.defaultEngine)
    }
    val empty = store.servers.isEmpty() && !store.selectionResolves() && !busy && !on && !held
    val status = when {
        busy && cancelAsked -> t("state.cancelling")
        on && cancelAsked -> t("state.disconnecting")
        on -> t("state.connected")
        state == ConnState.CONNECTING -> t("state.connecting")
        autoPhase.isNotEmpty() -> t("home.findingFastest")
        state == ConnState.ERROR -> t("state.notConnected")
        else -> t("state.notProtected")
    }

    Column(Modifier.fillMaxSize().statusBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        CityHeader(version = version, add = { homeSheet = "import" }, scan = { homeSheet = "scan" })
        Column(Modifier.weight(1f).widthIn(max = 490.dp).fillMaxWidth()
            .verticalScroll(rememberScrollState()).padding(horizontal = 17.dp)) home@{
            CityHero(exit, connectedSince, status, on, busy, empty, ::onPower) { details = !details }
            Spacer(Modifier.height(12.dp))
            if (state == ConnState.DISCONNECTED && !busy && !held) {
                val country = direct?.let { info ->
                    val code = info.countryCode
                    val name = java.util.Locale.forLanguageTag("und-$code")
                        .getDisplayCountry(java.util.Locale.forLanguageTag(I18n.lang))
                    name.takeUnless { it.isBlank() || it == code } ?: info.country.ifBlank { code }
                }.orEmpty()
                OutlinedButton(
                    enabled = visible && !checking,
                    onClick = {
                        if (!checking && VpnState.canCheckDirect(session)) {
                            checking = true
                            direct = null
                            scope.launch {
                                try {
                                    val result = withContext(Dispatchers.IO) {
                                        Diagnostics.ipInfo { VpnState.canCheckDirect(session) }
                                    }
                                    if (VpnState.canCheckDirect(session)) {
                                        if (result.ok) direct = result
                                        else AppWork.snack(t("home.ipCheckFailed"))
                                    }
                                } finally { checking = false }
                            }
                        }
                    }, modifier = Modifier.fillMaxWidth()
                ) {
                    if (checking) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    else Text(t("home.checkIp"), maxLines = 1)
                    if (country.isNotBlank()) {
                        Spacer(Modifier.width(12.dp))
                        Text(country, color = TXT, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
            if (autoPhase.isNotEmpty() || state == ConnState.ERROR) {
                Text(if (autoPhase.isNotEmpty()) tf("home.phaseCancel", "phase" to autoPhase)
                    else PlanWords.shown(err, Words.SHOWN).ifBlank { t("home.seeLogs") },
                    color = if (busy) MUTED else BAD, fontSize = 12.sp, maxLines = 4,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(bottom = 8.dp))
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
            health?.takeUnless { it.ok }?.let { h ->
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                    .background((if (h.ok) PRIMARY else BAD).copy(alpha = 0.10f)).padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(if (h.ok) "✓" else "✗", color = if (h.ok) PRIMARY else BAD, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(8.dp))
                    Text(h.text, color = if (h.ok) PRIMARY else BAD, fontSize = 12.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }

            if (empty) {
                EmptyState(t("home.noServer"), t("home.noServerHint"), t("home.addServerOrSub")) { homeSheet = "import" }
                if (update.isNotEmpty()) UpdateCard(update, onDownload = { openUpdate(ctx, store) }, onLater = { AppWork.dismissUpdate(store) })
                return@home
            } else {
                ExitChip(store, selTest, pinging, Modifier.fillMaxWidth(), onPick = { pickerOpen = true }, onPing = { pingSelected() })
            }
            CityRates(spark) { details = !details }
            CityActions(autoPhase.isNotEmpty(),
                fastest = when {
                    autoPhase.isNotEmpty() -> ({ cancelAsked = true; AppWork.cancelFastest() })
                    store.servers.size >= 2 && !busy -> ::connectFastest
                    else -> null
                },
                ping = ::pingSelected,
                reconnect = if (!busy && (on || (state == ConnState.ERROR && held))) {
                    { AppWork.reconnect(ctx, store) }
                } else null)
            Row(Modifier.fillMaxWidth().heightIn(min = 49.dp).clickable { details = !details },
                horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                CityIcon("check", MUTED, 16)
                val apps = when {
                    settings.perAppMode == "allow" && perAppN > 0 -> tf("home.onlyApps", "n" to perAppN)
                    settings.perAppMode == "disallow" && perAppN > 0 -> tf("home.allAppsBut", "n" to perAppN)
                    else -> t("city.all")
                }
                Text(apps, color = MUTED, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false))
                Text("·", color = MUTED)
                Text(core, color = MUTED, fontSize = 11.sp)
                Text("·", color = MUTED)
                Text(t("city.details"), color = if (details) PRIMARY else MUTED, fontSize = 11.sp)
            }
            if (settings.advancedMode) ApplyBar(store, settings)
            if (autoNote.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(
                    autoNote, color = MUTED, fontSize = 10.sp, fontFamily = MONO,
                    textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth()
                )
            }

            if (details) {
                Text(if (settings.advancedMode) t("mode.advancedBadge") else t("mode.simpleBadge"), color = MUTED, fontSize = 11.sp)
                if (on && connectedLabel.isNotBlank()) Text(connectedLabel, color = TXT, fontSize = 13.sp)
                if (health?.ok == true) Text(t("health.working"), color = GOOD, fontSize = 12.sp)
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

                /* ---- protection strip ---- */
                Spacer(Modifier.height(16.dp))
                Text(t("home.protection"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
                Spacer(Modifier.height(8.dp))
                val geo = remember { GeoAssets.available(ctx) }
                FlowChips(listOf(
                    Pair(if (settings.dnsManaged) t("chip.dnsManaged") else t("chip.dnsGiven"), settings.dnsManaged),
                    Pair(tf("chip.routing", "mode" to routingModeLabel(settings.routingMode)), settings.routingMode != "global"),
                    Pair(if (geo) t("chip.geoOn") else t("chip.geoMissing"), geo),
                    Pair(if (settings.ipv6) t("chip.ipv6On") else t("chip.ipv6Off"), settings.ipv6),
                    Pair(tf("chip.core", "core" to core), true)
                ))

                if (on) {
                    Spacer(Modifier.height(12.dp))
                    OutlinedButton(
                        enabled = measuring.isEmpty() && !busy,
                        onClick = {
                            val sp = LocalProxyAuth.activePort ?: settings.socksPort
                            if (sp !in 1..65535) {
                                AppWork.snack(t("home.ipCheckFailed"))
                            } else {
                                measuring = "delay"
                                scope.launch {
                                    try {
                                        val ms = withContext(Dispatchers.IO) { Diagnostics.httpLatency(sp) }
                                        val result = withContext(Dispatchers.IO) { Diagnostics.ipInfo(sp) }
                                        if (session != VpnState.exit.value.session ||
                                            VpnState.state.value != ConnState.CONNECTED) return@launch
                                        latency = ms.takeIf { it >= 0 }
                                        VpnState.setExit(session, result)
                                        if (!result.ok) AppWork.snack(t("home.ipCheckFailed"))
                                    } finally { measuring = "" }
                                }
                            }
                        }, modifier = Modifier.fillMaxWidth()
                    ) { Text(if (measuring.isEmpty()) t("home.checkIp") else "…") }
                }
            }
            if (update.isNotEmpty()) {
                UpdateCard(update, onDownload = { openUpdate(ctx, store) }, onLater = { AppWork.dismissUpdate(store) })
            }
            BatteryCard(store)
            Spacer(Modifier.height(8.dp))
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
 * The selected exit: its flag, name, protocol and last ping. Tapping it opens
 * the picker; tapping the ping measures it again (a TCP handshake, nothing more).
 */
@Composable private fun ExitChip(store: Store, result: TestState?, pinging: Boolean, modifier: Modifier, onPick: () -> Unit, onPing: () -> Unit) {
    observeStore()   // reads the store's lists: redrawn when they change, not only when its caller is (plan 05 A6)
    val srv = store.serverById(store.selection)
    val (flag, label) = if (srv != null) ServerLabel.split(srv.name) else null to selectionWord(store)
    val source = srv?.subId?.let { id -> store.subs.firstOrNull { it.id == id }?.name }
    // a routing profile whose traffic rides on a base says which (spec §3: the small path's "via <base>")
    val viaBase = if (srv != null) null else store.selectedProfile()?.let { p: RoutingProfile -> RoutingProfiles.effectiveDefVia(p) ?: p.base }
    // a group (Groups.kt) says how many configs it spreads over, and how
    val grp = if (srv != null) null else store.groupById(store.selection)
    Row(
        modifier.heightIn(min = 73.dp).clip(RoundedCornerShape(19.dp)).background(CARD)
            .border(1.dp, STROKE, RoundedCornerShape(19.dp)).clickable(onClickLabel = t("exit.choose")) { onPick() }
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (srv != null) Leading(flag, srv.protocol)
        Spacer(Modifier.width(if (srv != null) 10.dp else 2.dp))
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(label, color = TXT, fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                when {
                    srv != null -> listOfNotNull(source?.takeIf { it.isNotBlank() }, badge(srv.protocol)).joinToString(" / ")
                    grp != null -> configsWord(store.groupSize(grp.id)) + " · " + strategyWord(grp.strategy).lowercase() + " · " + t("exit.tapChange")
                    viaBase != null -> tf("exit.via", "name" to targetWord(store, viaBase)) + " · " + t("exit.tapChange")
                    else -> t("exit.tapChange")
                },
                color = MUTED2, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
        }
        if (result?.tcp != null) CityIcon("bars", latColor(result.tcp), 15)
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
        CityIcon("next", MUTED, 18, Modifier.padding(end = 11.dp).mirrorRtl())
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
@Composable internal fun Uptime(connectedSince: Long, color: Color, fontSize: Int = 10, line: (String) -> String = { d: String -> d }) {
    var elapsed by remember(connectedSince) { mutableStateOf(if (connectedSince > 0) System.currentTimeMillis() - connectedSince else 0L) }
    LaunchedEffect(connectedSince) {
        while (connectedSince > 0) {
            // off screen: no tick until the app is seen again (VpnState.uiVisible)
            if (!VpnState.uiVisible.value) VpnState.uiVisible.first { v: Boolean -> v }
            elapsed = System.currentTimeMillis() - connectedSince; delay(1000)
        }
        elapsed = 0L
    }
    Text(line(fmtDuration(elapsed)), color = color, fontSize = fontSize.sp, fontFamily = MONO)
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
