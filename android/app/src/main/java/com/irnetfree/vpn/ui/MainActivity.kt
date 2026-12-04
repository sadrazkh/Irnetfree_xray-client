package com.irnetfree.vpn.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshContainer
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.nestedscroll.nestedScroll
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.material3.Surface
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.IRApp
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
import com.irnetfree.vpn.vpn.SingboxCore
import com.irnetfree.vpn.vpn.XrayCore
import com.irnetfree.vpn.vpn.VpnState
import com.irnetfree.vpn.vpn.XrayPattnCore
import com.irnetfree.vpn.vpn.XrayVpnService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/* The palette and the two type families live in Theme.kt. */

class MainActivity : ComponentActivity() {
    private lateinit var store: Store
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        runCatching { enableEdgeToEdge() }
        // The link or shared text this activity was started with — read ONCE: a
        // recreate (the crash screen's button, the system) brings the same intent
        // back with a saved state, and asking twice is not it. Read before the
        // crash check and without the store, so it waits in AppWork while the
        // crash screen shows and is asked about once the app is up.
        // ...and never again when Recents brings the task back: Android hands over
        // the link that first opened it (FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY, no
        // saved state), and an Add tapped twice made the server twice.
        val fromRecents = ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
        if (savedInstanceState == null && !fromRecents) receiveIntent(intent)
        val crash = IRApp.readCrash(application)
        if (crash != null) { setContent { AppTheme { CrashScreen(crash) { IRApp.clearCrash(application); recreate() } } }; return }
        try {
            store = Store.get(this)
            setContent { AppTheme { App(store) } }
        } catch (e: Throwable) {
            setContent { AppTheme { CrashScreen("onCreate failed:\n" + e.stackTraceToString()) { finish() } } }
        }
    }
    // the per-second figures run only while the app is on screen (VpnState.uiVisible)
    // (a stuck tunnel engine restarts itself only once every screen of ours is away — IRApp.onTrimMemory, not this onStop)
    override fun onStart() { super.onStart(); VpnState.setUiVisible(true); XrayVpnService.uiShown() }
    override fun onStop() { VpnState.setUiVisible(false); super.onStop() }
    // singleTask (the manifest): a link or a share while the app is up comes here,
    // to the one copy — nothing of the store is touched, so the crash screen is safe.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receiveIntent(intent)
    }
    // This activity is exported, so what arrives here is another app's: extras that
    // will not unparcel throw on the first read. The class name only, as the link
    // an exception may quote can hold a credential (AppWork.receive).
    private fun receiveIntent(i: Intent?) {
        runCatching { AppWork.receive(i) }
            .onFailure { e: Throwable -> VpnState.addLog("Opened by an intent that could not be read: ${e.javaClass.simpleName}") }
    }
}

@Composable
private fun AppTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = darkColorScheme(primary = PRIMARY, secondary = PRIMARY, background = BG, surface = CARD,
        onPrimary = ON_PRIMARY, onBackground = TXT, onSurface = TXT, surfaceVariant = CARD2, outline = STROKE)) {
        // Persian reads right to left: the whole app is laid out that way, and a
        // language switch (I18n.rtl is a Compose state) turns it at once.
        CompositionLocalProvider(LocalLayoutDirection provides (if (I18n.rtl) LayoutDirection.Rtl else LayoutDirection.Ltr)) {
            Surface(Modifier.fillMaxSize(), color = BG) { content() }
        }
    }
}

@Composable
private fun CrashScreen(text: String, onClear: () -> Unit) {
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(16.dp)) {
        Text(t("crash.title"), color = BAD, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        // a stack trace reads left to right in either language
        LtrBlock { SelectionContainer { Text(text, color = TXT, fontSize = 11.sp, modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())) } }
        Spacer(Modifier.height(8.dp))
        Button(onClick = onClear, modifier = Modifier.fillMaxWidth()) { Text(t("crash.retry")) }
    }
}

/* ---------------- nav ---------------- */
// A phone carries four; the desktop's Chain, Proxy Pool, Routing, Logs and
// Settings live behind More (the design doc: "8 sidebar sections, a phone can
// carry 4").
private enum class Tab(val labelKey: String, val icon: ImageVector) {
    HOME("nav.home", Icons.Filled.PowerSettingsNew),
    SERVERS("nav.servers", Icons.Filled.Dns),
    SUBS("nav.subs", Icons.Filled.CloudDownload),
    MORE("nav.more", Icons.Filled.Menu)
}

@Composable
private fun App(store: Store) {
    // Saveable: a recreate (display or font size changed, a language the system set) came back on Home,
    // whatever screen was open — and a consent or a QR result asked for there landed on nobody
    var tab by rememberSaveable { mutableStateOf(Tab.HOME) }
    var more by rememberSaveable { mutableStateOf<String?>(null) }
    // One place every screen and every background job says what happened —
    // above all what went wrong, which used to vanish without a word. (Before
    // AutoConnect: its effect may speak at once, and a message sent before
    // anyone listens is dropped.)
    val snackHost = remember { SnackbarHostState() }
    LaunchedEffect(Unit) {
        AppWork.snacks.collect { s ->
            val r = snackHost.showSnackbar(
                s.text, actionLabel = s.action, withDismissAction = s.action == null,
                duration = if (s.action != null) SnackbarDuration.Long else SnackbarDuration.Short
            )
            if (r == SnackbarResult.ActionPerformed) s.onAction?.invoke()
        }
    }
    AutoConnect(store)
    // Is a newer IRNetFree out? GitHub is asked at most once a day
    // (AppWork.checkForUpdate); Home shows the card.
    val ctx = LocalContext.current
    LaunchedEffect(Unit) { AppWork.checkForUpdate(ctx, store) }
    // A link the app was opened with, or a text shared to it (AppWork.external):
    // Home holds the dialog that asks about it (AddConfigSheets), whatever tab
    // was showing.
    LaunchedEffect(Unit) {
        AppWork.external.collect { items: List<DeepLink.Item>? -> if (items != null) { tab = Tab.HOME; more = null } }
    }
    // Connected: "try the next config" (NextConfig) starts over, and Home's battery card may be shown from now on.
    LaunchedEffect(Unit) {
        VpnState.state.collect { s: ConnState -> if (s == ConnState.CONNECTED) { AppWork.nextTried.value = emptySet(); store.everConnected = true } }
    }

    Scaffold(containerColor = BG, snackbarHost = {
        SnackbarHost(snackHost) { d -> Snackbar(d, containerColor = CARD2, contentColor = TXT, actionColor = PRIMARY) }
    }, bottomBar = {
        Column {
            HorizontalDivider(color = STROKE)
            NavigationBar(containerColor = BG2, tonalElevation = 0.dp) {
                Tab.values().forEach { tb ->
                    NavigationBarItem(selected = tab == tb, onClick = { tab = tb; more = null },
                        icon = { Icon(tb.icon, null, Modifier.size(20.dp)) },
                        label = { Text(t(tb.labelKey), fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em) },
                        colors = NavigationBarItemDefaults.colors(selectedIconColor = PRIMARY, selectedTextColor = PRIMARY,
                            indicatorColor = PRIMARY_TINT, unselectedIconColor = MUTED2, unselectedTextColor = MUTED2))
                }
            }
        }
    }) { pad ->
        Box(Modifier.padding(bottom = pad.calculateBottomPadding()).fillMaxSize()) {
            // No rebuild of the whole tree any more (it took the scroll, the search and the
            // work a screen had started): what writes the store moves AppWork.storeRev, which the screens observe.
            when (tab) {
                Tab.HOME -> HomeScreen(store)
                Tab.SERVERS -> ServersScreen(store)
                Tab.SUBS -> SubsScreen(store)
                Tab.MORE -> when (more) {
                    "chains" -> ChainsScreen(store) { more = null }
                    "pool" -> PoolScreen(store) { more = null }
                    "routing" -> RoutingScreen(store, back = { more = null }, openChains = { more = "chains" })
                    "settings" -> SettingsScreen(store, back = { more = null }, openModules = { more = "modules" })
                    "modules" -> ModulesScreen(store) { more = null }
                    "logs" -> LogsScreen { more = null }
                    else -> MoreMenu(store) { more = it }
                }
            }
        }
    }
}

/**
 * Connect to the selected config when the app is opened, if the user asked
 * for it (Settings → Connect on open). The desktop does the same on launch;
 * this is the same rule with the two things a phone adds.
 *
 * ONCE PER PROCESS, not once per composition: this sits in the shell, and the
 * shell recomposes whenever a tab changes. A flag on the
 * object survives all of that and dies with the process, which is exactly the
 * lifetime "on open" means.
 *
 * AND NEVER A SURPRISE DIALOG. Android asks for VPN consent through a system
 * dialog, and throwing one at somebody who has just opened the app — perhaps
 * only to paste a config — is not auto-connecting, it is ambushing them. When
 * consent has not been given yet the attempt is skipped and the log says so;
 * one manual connect grants it for good, and every launch after that is
 * silent.
 */
@Composable private fun AutoConnect(store: Store) {
    val ctx = LocalContext.current
    LaunchedEffect(Unit) {
        if (AutoConnectOnce.done) return@LaunchedEffect
        AutoConnectOnce.done = true
        if (!store.settings.autoConnect) return@LaunchedEffect
        if (VpnState.isActive) return@LaunchedEffect
        // Stopped unexpectedly and waiting out a crash loop's backoff: the
        // service reconnects by itself, and an attempt from here would only
        // repeat the crash sooner.
        if (XrayVpnService.restartPending) {
            VpnState.addLog("Connect on open: skipped — IRNetFree reconnects by itself shortly (it stopped unexpectedly)")
            return@LaunchedEffect
        }
        // Only a selection that still resolves — buildPlan throws when the
        // config it names has been deleted, or a chain has lost its members.
        val plan = runCatching { store.buildPlan() }
        if (plan.isFailure) {
            val why = plan.exceptionOrNull()?.message ?: "nothing to connect to"
            VpnState.addLog("Connect on open: $why")
            AppWork.snack(tf("auto.skipped", "why" to PlanWords.shown(why, Words.SHOWN)))   // the log keeps the English (plan 05 A12)
            return@LaunchedEffect
        }
        if (VpnService.prepare(ctx) != null) {
            VpnState.addLog("Connect on open: Android has not been given VPN permission yet — connect once by hand and it will be automatic after that.")
            AppWork.snack(t("auto.needsHand"))
            return@LaunchedEffect
        }
        // Let the first frame land before a foreground service and a core
        // start competing with it, as the desktop waits for its window.
        delay(700)
        // A connect or a cancel made by hand in that moment wins (the desktop's
        // connect-on-launch steps aside the same way): tapping Connect and then
        // Cancel must not be followed by a connect nobody asked for.
        if (AutoConnectOnce.manual || VpnState.isActive || XrayVpnService.restartPending) return@LaunchedEffect
        VpnState.addLog("Connect on open: ${store.selectionLabel()}")
        doConnect(ctx, store)
    }
}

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
private fun HomeScreen(store: Store) {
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
@Composable private fun Uptime(connectedSince: Long, color: Color, line: (String) -> String = { d: String -> d }) {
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

/** Android 13+, POST_NOTIFICATIONS not granted, and not asked for before. */
private fun needsNotificationAsk(ctx: Context, store: Store): Boolean =
    Build.VERSION.SDK_INT >= 33 && !store.notifAsked &&
        ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

/**
 * Android's permissions before anything connects, asked by the screen that is
 * about to connect (Home's ring and ⚡, a group's ⚡ on Servers). The returned
 * function takes the word for what follows — "connect", "fastest", a group's
 * key — and [proceed] gets it back once Android has said yes. The word is
 * saveable, because both system dialogs are other activities and the screen
 * can be recreated behind them.
 *
 * Android 13+ shows no notification without POST_NOTIFICATIONS — and the VPN's
 * status notification is where its Disconnect button lives. Asked once, before
 * the first connect; granted or refused, the connect goes on to the VPN consent.
 */
@Composable private fun rememberConsent(store: Store, proceed: (String) -> Unit): (String) -> Unit {
    val ctx = LocalContext.current
    var afterConsent by rememberSaveable { mutableStateOf("connect") }
    val vpnPrepare = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == android.app.Activity.RESULT_OK) proceed(afterConsent)
        else AppWork.snack(t("consent.denied"))
    }
    fun vpnConsentThenProceed() {
        // The consent dialog is a system activity (com.android.vpndialogs) that a
        // debloated or custom ROM can lack or have disabled: launch() then throws
        // ActivityNotFoundException, which ended the app on the first Connect.
        val prep: Intent? = try { VpnService.prepare(ctx) } catch (e: Exception) {
            AppWork.snack(tf("consent.noDialog", "why" to (e.message ?: e.javaClass.simpleName))); return
        }
        if (prep == null) { proceed(afterConsent); return }
        try {
            vpnPrepare.launch(prep)
        } catch (e: Exception) {
            VpnState.addLog("⚠ Android's VPN permission dialog could not be opened: ${e.javaClass.simpleName}${e.message?.let { m: String -> " — $m" } ?: ""}")
            AppWork.snack(tf("consent.noDialog", "why" to e.javaClass.simpleName))
        }
    }
    val notifAsk = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> vpnConsentThenProceed() }
    return { then: String ->
        afterConsent = then
        if (needsNotificationAsk(ctx, store)) { store.notifAsked = true; notifAsk.launch(Manifest.permission.POST_NOTIFICATIONS) }
        else vpnConsentThenProceed()
    }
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

/* ================================ SERVERS ================================ */
/**
 * The config list, in the shape of design option 2c: one quiet line per server,
 * and the one you tap opens in place to show what it measured and what you can
 * do with it.
 *
 * The five icon buttons that used to sit on every row are gone. Thirteen
 * servers meant sixty-five tap targets of about nine millimetres, four of them
 * destructive, and the row's actual content — the name and the host — had
 * whatever width was left. Now a row carries the three things you scan for
 * (where it is, what it is, how fast it answered) and nothing you can hit by
 * accident.
 *
 * Tapping a row selects it AND expands it, which is what 2c draws: the open
 * card is the one marked IN USE. Selecting is free — it changes which config
 * the next connect uses, never the tunnel that is already running.
 *
 * Subscriptions are groups that fold away under their header (ServerGroups),
 * each with its usage, expiry and a refresh button of its own, and what is
 * folded is remembered across restarts. A lazy list, because a subscription
 * can hold hundreds; pull it down to refresh every subscription. Adding,
 * renaming and deleting subscriptions stays on the SUBS tab.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ServersScreen(store: Store) {
    // saveable (plan 05 A16): the search and the config being edited outlive Android ending the process behind another app
    var q by rememberSaveable { mutableStateOf("") }
    var sheet by remember { mutableStateOf<String?>(null) }
    var editId by rememberSaveable { mutableStateOf<String?>(null) }
    var qrServer by remember { mutableStateOf<ServerConfig?>(null) }
    var confirmDelete by remember { mutableStateOf<ServerConfig?>(null) }
    var addMenu by remember { mutableStateOf(false) }
    // Mirrors store.selection so picking a config repaints the two rows that
    // changed — it used to rebuild the whole tree, and the list jumped back to
    // the top whenever you chose something near the bottom.
    // Re-read whenever AppWork changed the store: ⚡ fastest or a first import
    // can move the selection while this tab is open, and a plain remember kept
    // the tick on the old row. (Deletes and edits here move storeRev too.)
    val storeRev = observeStore()
    var selectedId by remember(storeRev) { mutableStateOf(store.selection) }
    val ctx = LocalContext.current
    // Test results live in AppWork: a ping measured here is on Connect too,
    // and "ping all" carries on (and can be stopped) if you leave the tab.
    val tests = AppWork.tests
    val testingAll by AppWork.testingAll.collectAsState()
    val busy by AppWork.subsBusy.collectAsState()
    // 📶 and ⚡ on a group's header, acting on the whole group. ⚡ is AppWork's
    // run, as on Home, after Android's permissions (rememberConsent): the group
    // goes through the consent dialogs as its key, and its servers are looked
    // up again once Android has answered. Which header asked is kept here only
    // to put the spinner, and ⚡'s progress, on that header.
    // ⚡'s progress is read by the group headers themselves (plan 05 A10): read here, each
    // tick of it redrew this screen and every visible card
    var fastestKey by remember { mutableStateOf("") }
    var testKey by remember { mutableStateOf("") }
    val haptic = LocalHapticFeedback.current
    val groupFastest = rememberConsent(store) { then: String ->
        val key = then.removePrefix("group:")
        val g = ServerGroups.build(store.servers, store.subs, "", emptySet(), "").firstOrNull { it.key == key }
        if (g == null || g.all.size < 2) AppWork.snack(t("srv.groupTooSmall"))
        else { fastestKey = g.key; AppWork.connectFastest(ctx, store, g.all, g.title) }
    }
    // The row whose actions are showing. Only ever one, and nothing to begin
    // with: arriving at the list should show the list, not a card mid-flight.
    var openId by remember { mutableStateOf("") }
    // Folded groups, kept across restarts; a deleted subscription's is forgotten.
    var collapsed by remember { mutableStateOf(ServerGroups.prune(store.collapsedGroups, store.subs)) }
    val searching = q.isNotBlank()
    // Each group by measured speed (NextConfig's order) or in the panel's order:
    // the user's choice, kept across restarts (Store.sortByPing). The order is
    // taken from the results while nothing is being tested — a "ping all" in
    // flight would move rows under the thumb — and held until the tests are done.
    var sortByPing by remember { mutableStateOf(store.sortByPing) }
    // The map is one state to Compose: a plain read at this level ran all of what
    // follows, and redrew every visible row, on each write of each test. derivedStateOf
    // moves only when the answer does, and the results are read here only while they sort.
    val inFlight by remember { derivedStateOf { tests.values.any { t: TestState -> t.phase.isNotEmpty() } } }
    // The results the order is taken from (plan 05 A9): read while nothing is in flight and
    // held through a run, inside a derivedStateOf — they were read and copied here, at this
    // level, on every redraw (each search keystroke copied the map) and written during
    // composition. Now the screen redraws when they change, and only then. [held]: the last
    // settled read; the sort button refreshes it.
    val held = remember { arrayOf<Map<String, NextConfig.Test>>(emptyMap()) }
    fun settle(): Map<String, NextConfig.Test> {
        val m = HashMap<String, NextConfig.Test>()
        for (e in tests.entries) m[e.key] = plainTest(e.value)
        return m
    }
    val sortKey: Map<String, NextConfig.Test>? by remember {
        derivedStateOf {
            if (!sortByPing) null
            else { if (!inFlight) held[0] = settle(); held[0] }
        }
    }
    // Everything the list is built from: the store's lists move storeRev when they
    // change. (A pin learnt on connect does not; no line of
    // the list shows one, and what dials a server looks it up by id below.)
    val groups = remember(storeRev, q, collapsed, selectedId, sortKey) { ServerGroups.build(store.servers, store.subs, q, collapsed, selectedId, sortKey) }
    val entries = remember(groups, searching) { ServerGroups.entries(groups, searching) }
    val now = remember(storeRev) { System.currentTimeMillis() }
    // Open at the server in use — not at the top of a list of hundreds.
    val openAt = remember { ServerGroups.scrollTarget(entries, store.selection).let { i: Int -> if (i > 1) i - 1 else 0 } }
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = openAt)
    val pull = rememberPullToRefreshState()
    if (pull.isRefreshing) LaunchedEffect(true) {
        refreshAllSubs(ctx, store)
        pull.endRefresh()
    }
    val clearSearch: @Composable (() -> Unit)? = if (q.isEmpty()) null else ({
        IconButton(onClick = { q = "" }) { Icon(Icons.Filled.Close, t("a11y.clearSearch"), tint = MUTED) }
    })

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        /* ---- header: title, ping all, add ---- */
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(t("servers.title"), color = TXT, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            // by ping / the panel's order — lit while it sorts
            if (store.servers.isNotEmpty()) IconButton(onClick = {
                sortByPing = !sortByPing
                // turned on while tests run: sorted by what is known now, not by nothing until the run ends
                // (a click is not a composition: this read subscribes to nothing)
                if (sortByPing) held[0] = settle()
                store.sortByPing = sortByPing
                AppWork.snack(if (sortByPing) t("srv.sortedOn") else t("srv.sortedOff"))
            }) { Icon(Icons.Filled.Sort, t("srv.sortByPing"), tint = if (sortByPing) PRIMARY else MUTED) }
            if (store.servers.isNotEmpty()) Box(
                Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(50))
                    .clickable(onClickLabel = if (testingAll) t("srv.stopTesting") else t("srv.testAll")) {
                        if (testingAll) AppWork.stopTests() else { testKey = ""; AppWork.testAll(ctx, store.servers.toList()) }
                    }
                    .padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    if (testingAll) t("srv.stopTesting") else t("srv.pingAll"),
                    color = if (testingAll) AMBER else PRIMARY, fontSize = 12.sp, fontFamily = MONO,
                    modifier = Modifier.clip(RoundedCornerShape(50))
                        .border(1.dp, if (testingAll) AMBER.copy(alpha = 0.5f) else PRIMARY_DIM, RoundedCornerShape(50))
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }
            Box {
                IconButton(onClick = { addMenu = true }) {
                    Box(
                        Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(PRIMARY),
                        contentAlignment = Alignment.Center
                    ) { Icon(Icons.Filled.Add, t("srv.addA11y"), tint = ON_PRIMARY, modifier = Modifier.size(22.dp)) }
                }
                DropdownMenu(addMenu, { addMenu = false }, modifier = Modifier.background(CARD)) {
                    // + WARP is the warp extension's (Modules.kt)
                    val addRows: List<Pair<String, String>> = listOfNotNull(
                        "import" to t("srv.addLink"),
                        "wg" to "WireGuard",
                        if (store.moduleOn(Modules.WARP)) ("warp" to t("srv.addWarp")) else null,
                        "proxy" to "SOCKS / HTTP",
                        "manual" to t("srv.addManual")
                    )
                    addRows.forEach { (key, label) ->
                        DropdownMenuItem(
                            text = { Text(label, color = TXT, fontSize = 14.sp) },
                            onClick = { addMenu = false; sheet = key }
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = BG2)
        if (store.servers.isNotEmpty()) OutlinedTextField(
            q, { q = it }, Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 4.dp),
            placeholder = { Text(t("srv.search"), fontSize = 13.sp) },
            leadingIcon = { Icon(Icons.Filled.Search, null, Modifier.size(18.dp)) },
            trailingIcon = clearSearch,
            singleLine = true, shape = RoundedCornerShape(14.dp), colors = tfColors()
        )

        Box(Modifier.weight(1f).fillMaxWidth().clipToBounds().nestedScroll(pull.nestedScrollConnection)) {
            LazyColumn(
                Modifier.fillMaxSize().imePadding(), state = listState,
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)
            ) {
                if (store.servers.isEmpty() && store.subs.isEmpty()) item(key = "empty") {
                    Box(Modifier.padding(top = 32.dp)) {
                        EmptyState(
                            t("pick.noServers"),
                            t("srv.emptyHint"),
                            t("home.addServerOrSub")
                        ) { sheet = "import" }
                    }
                }
                if (searching && entries.isEmpty()) item(key = "nomatch") { EmptyHint(tf("srv.noMatch", "q" to q.trim())) }
                items(entries, key = { it.key }, contentType = { it::class }) { e ->
                    when (e) {
                        is ServerGroups.ListEntry.Head -> {
                            val g = e.group
                            val sub = g.sub
                            val refresh: (() -> Unit)? = if (sub == null) null else ({ AppWork.refreshSub(ctx, store, sub.id, announce = true) })
                            GroupHeader(
                                g, now, refreshing = sub != null && sub.id in busy, foldable = !searching,
                                onToggle = { collapsed = ServerGroups.toggle(collapsed, g.key); store.collapsedGroups = collapsed },
                                onRefresh = refresh,
                                onTest = {
                                    testKey = g.key
                                    val live = store.servers.associateBy { x: ServerConfig -> x.id }
                                    AppWork.testAll(ctx, g.all.map { x: ServerConfig -> live[x.id] ?: x })
                                },
                                onFastest = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    AutoConnectOnce.manual = true
                                    groupFastest("group:" + g.key)
                                },
                                testBusy = testingAll, testingHere = testingAll && testKey == g.key,
                                fastestHere = fastestKey == g.key
                            )
                        }
                        is ServerGroups.ListEntry.Item -> {
                            val s = e.server
                            // this row's own result: it redraws when that one changes, not on every test
                            val result by remember(s.id) { derivedStateOf { tests[s.id] } }
                            Box(Modifier.padding(bottom = 8.dp)) {
                                ConfigCard(
                                    s,
                                    selected = selectedId == s.id,
                                    open = openId == s.id,
                                    result = result,
                                    onSelect = { store.saveSelection(s.id); selectedId = s.id },
                                    onToggle = { openId = if (openId == s.id) "" else s.id },
                                    onTest = { AppWork.test(ctx, store.serverById(s.id) ?: s) },
                                    onCopy = { copyLink(ctx, s) },
                                    onQr = { qrServer = s },
                                    onEdit = { editId = s.id },
                                    onDelete = { confirmDelete = s }
                                )
                            }
                        }
                        is ServerGroups.ListEntry.Empty -> Text(
                            if (e.group.sub?.lastError?.isNotEmpty() == true) t("srv.groupFailed")
                            else t("srv.groupEmpty"),
                            color = MUTED, fontSize = 12.sp, modifier = Modifier.padding(start = 30.dp, bottom = 10.dp)
                        )
                    }
                }
            }
            PullToRefreshContainer(state = pull, modifier = Modifier.align(Alignment.TopCenter), containerColor = CARD2, contentColor = PRIMARY)
        }
        qrServer?.let { QrDialog(it) { qrServer = null } }
    }
    // Delete is one tap away inside the card now, so it asks first.
    confirmDelete?.let { victim ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            containerColor = CARD,
            title = { Text(t("srv.deleteTitle"), color = TXT, fontSize = 16.sp) },
            text = { Text(victim.name, color = MUTED, fontSize = 13.sp, fontFamily = MONO) },
            confirmButton = {
                TextButton(onClick = {
                    val wasSelected = store.selection == victim.id
                    store.deleteServer(victim.id)   // a selection that named it falls back (Store.repairSelection)
                    confirmDelete = null
                    AppWork.touch()                 // a redraw, not a rebuild: the list keeps its place
                    AppWork.snack(
                        if (wasSelected && store.selection.isNotEmpty()) tf("srv.deletedNow", "name" to victim.name, "now" to selectionWord(store))
                        else tf("srv.deleted", "name" to victim.name)
                    )
                }) {
                    Text(t("btn.delete"), color = BAD)
                }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(t("btn.cancel"), color = MUTED) } }
        )
    }
    AddConfigSheets(store, sheet, { sheet = it })
    val editing = editId?.let { store.serverById(it) }
    val saveEdit: (ServerConfig) -> Unit = { updated: ServerConfig ->
        val idx = store.servers.indexOfFirst { it.id == updated.id }
        if (idx >= 0) { store.servers[idx] = updated; AppWork.saveServers(store) }
        editId = null
        AppWork.touch()
    }
    if (editing != null) {
        // a JSON server is edited as its config, never through link fields
        if (editing.isJson) EditJsonSheet(editing, onDismiss = { editId = null }, onSave = saveEdit)
        else EditConfigSheet(editing, store.modules, onDismiss = { editId = null }, onSave = saveEdit)
    }
}

/**
 * A group's header: tap it to fold or unfold the group. A subscription's shows
 * its usage, expiry and last update, and a refresh button of its own; a folded
 * group holding the server in use says so.
 *
 * A group of two or more also gets 📶 — test every server in it, as "ping all"
 * does — and ⚡ — connect to its fastest, as Home's ⚡ does for every server.
 * Both act on the whole group, whatever a search shows of it. 📶 waits while a
 * test is running ([testBusy]; "stop testing" up top stops it), ⚡ while a ⚡ is
 * (AppWork.fastestPhase); the group whose own run it is ([fastestHere]) shows a
 * spinner instead, and what ⚡ is measuring in it where its summary was. The
 * progress is read here, not by the screen (plan 05 A10): a tick redraws the
 * headers, not every card.
 */
@Composable private fun GroupHeader(
    g: ServerGroups.Group,
    now: Long,
    refreshing: Boolean,
    foldable: Boolean,
    onToggle: () -> Unit,
    onRefresh: (() -> Unit)?,
    onTest: (() -> Unit)?,
    onFastest: (() -> Unit)?,
    testBusy: Boolean,
    testingHere: Boolean,
    fastestHere: Boolean
) {
    val phaseNow by AppWork.fastestPhase.collectAsState()
    val fastestBusy = phaseNow.isNotEmpty()
    val fastestPhase = if (fastestHere) phaseNow else ""
    val summary = g.sub?.let { ServerGroups.summary(it, now) }
    val line = when {
        fastestPhase.isNotEmpty() -> "⚡ $fastestPhase"
        summary != null -> summary.text
        g.key == ServerGroups.MANUAL -> t("srv.byHand")
        else -> t("srv.subDeleted")
    }
    val tint = when {
        fastestPhase.isNotEmpty() -> AMBER
        summary?.level == ServerGroups.LEVEL_BAD -> BAD
        summary?.level == ServerGroups.LEVEL_WARN -> AMBER
        else -> MUTED2
    }
    val actions = g.total >= 2
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 4.dp).heightIn(min = 52.dp).clip(RoundedCornerShape(12.dp))
            .clickable(enabled = foldable, onClickLabel = if (g.open) t("a11y.fold") else t("a11y.unfold")) { onToggle() }
            .padding(start = 2.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            if (g.open) Icons.Filled.KeyboardArrowDown else Icons.Filled.KeyboardArrowRight,
            null, tint = MUTED, modifier = Modifier.size(22.dp).mirrorRtl()
        )
        Spacer(Modifier.width(6.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    g.title.uppercase(), color = TXT2, fontSize = 11.sp, fontFamily = MONO, letterSpacing = 0.08.em,
                    fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    if (g.servers.size == g.total) "${g.total}" else "${g.servers.size}/${g.total}",
                    color = MUTED2, fontSize = 10.sp, fontFamily = MONO,
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(CARD).padding(horizontal = 7.dp, vertical = 2.dp)
                )
                if (!g.open && g.hasSelected) {
                    Spacer(Modifier.width(6.dp))
                    Text(
                        t("srv.inUse"), color = ON_PRIMARY, fontSize = 8.sp, fontFamily = MONO, fontWeight = FontWeight.SemiBold,
                        letterSpacing = 0.1.em, maxLines = 1,
                        modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(PRIMARY).padding(horizontal = 5.dp, vertical = 2.dp)
                    )
                }
            }
            // two lines: with 📶 and ⚡ beside it a phone leaves the line half its width
            Text(line, color = tint, fontSize = 10.sp, fontFamily = MONO, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (actions && onTest != null) GroupAction("📶", tf("srv.groupTest", "group" to g.title), enabled = !testBusy, running = testingHere, onClick = onTest)
        if (actions && onFastest != null) GroupAction("⚡", tf("srv.groupFastest", "group" to g.title), enabled = !fastestBusy, running = fastestPhase.isNotEmpty(), onClick = onFastest)
        if (onRefresh != null) IconButton(onClick = onRefresh, enabled = !refreshing) {
            if (refreshing) CircularProgressIndicator(color = PRIMARY, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
            else Icon(Icons.Filled.Refresh, tf("srv.groupRefresh", "group" to g.title), tint = MUTED)
        }
    }
}

/**
 * One of a group header's emoji buttons, the size of the refresh beside it. An
 * emoji keeps its own colours whatever the button's, so a button that has to
 * wait is dimmed by hand; one whose run is going shows a spinner instead.
 */
@Composable private fun GroupAction(glyph: String, label: String, enabled: Boolean, running: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled && !running) {
        Box(Modifier.clearAndSetSemantics { contentDescription = label }, contentAlignment = Alignment.Center) {
            if (running) CircularProgressIndicator(color = PRIMARY, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
            else Text(glyph, fontSize = 16.sp, modifier = Modifier.alpha(if (enabled) 1f else 0.35f))
        }
    }
}

/**
 * One server. Always the same row; selecting only changes its colours, and the
 * actions open underneath it when you ask for them (design 2c).
 *
 * Three things this shape is careful about, each of them a complaint about the
 * first attempt:
 *
 *  - SELECTING DOES NOT MOVE ANYTHING. The row keeps its height and its place;
 *    only the border, the fill and the IN USE badge change. Nor does it rebuild
 *    the screen: the list used to jump back to the top when you picked a config
 *    near the bottom, because selecting rebuilt the whole tree, which threw
 *    away the scroll position with everything else.
 *  - THE PANEL DOES NOT OPEN BY ITSELF. Tapping a row selects it, full stop.
 *    Test, copy, QR, edit and delete arrive only when you open the row — tap it
 *    again, or tap the chevron — so choosing a config never re-flows the list
 *    under your thumb.
 *  - IN USE IS WRITTEN BESIDE THE NAME, closed or open, which is where the
 *    design puts it and the only place it means anything at a glance.
 */
@Composable private fun ConfigCard(
    s: ServerConfig,
    selected: Boolean,
    open: Boolean,
    result: TestState?,
    onSelect: () -> Unit,
    onToggle: () -> Unit,
    onTest: () -> Unit,
    onCopy: () -> Unit,
    onQr: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    val (flag, label) = ServerLabel.split(s.name)
    val where = "${badge(s.protocol)}${protoTags(s)} · ${s.address}" + if (s.port > 0) ":${s.port}" else ""

    Column(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(if (open) 16.dp else 14.dp))
            .background(if (selected) CARD_SEL else CARD)
            .border(
                if (selected) 1.5.dp else 1.dp,
                if (selected) PRIMARY else STROKE,
                RoundedCornerShape(if (open) 16.dp else 14.dp)
            )
    ) {
        /* ---- the row itself: identical whether or not it is open ---- */
        Row(
            Modifier.fillMaxWidth()
                // Tap to use it. Tapping the one already in use opens it, so the
                // actions are one deliberate tap away and never a surprise.
                .clickable { if (selected) onToggle() else onSelect() }
                .padding(start = 14.dp, end = 0.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Leading(flag, s.protocol)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        label, color = TXT, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false)
                    )
                    // imported from a whole JSON config (JsonImport); on Android it always runs in full
                    if (s.isJson) {
                        Spacer(Modifier.width(6.dp))
                        Text(
                            "JSON", color = AMBER, fontSize = 8.sp, fontFamily = MONO,
                            fontWeight = FontWeight.SemiBold, letterSpacing = 0.1.em, maxLines = 1,
                            modifier = Modifier.clip(RoundedCornerShape(4.dp))
                                .border(1.dp, AMBER.copy(alpha = 0.5f), RoundedCornerShape(4.dp))
                                .padding(horizontal = 5.dp, vertical = 2.dp)
                        )
                    }
                    if (selected) {
                        Spacer(Modifier.width(7.dp))
                        Text(
                            t("srv.inUse"), color = ON_PRIMARY, fontSize = 8.sp, fontFamily = MONO,
                            fontWeight = FontWeight.SemiBold, letterSpacing = 0.1.em, maxLines = 1,
                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(PRIMARY)
                                .padding(horizontal = 5.dp, vertical = 3.dp)
                        )
                    }
                }
                Spacer(Modifier.height(5.dp))
                Text(where, color = if (selected) MUTED else SUBTLE, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(8.dp))
            val r = result
            when {
                r?.phase?.isNotEmpty() == true -> Text("…", color = AMBER, fontSize = 12.sp, fontFamily = MONO)
                r?.error != null -> Text("×", color = BAD, fontSize = 12.sp, fontFamily = MONO)
                r?.tcp != null -> Text(fmtLat(r.tcp) + (if (r.tcp in 0L..999L) " ms" else ""), color = latColor(r.tcp), fontSize = 12.sp, fontFamily = MONO, maxLines = 1)
                // a UDP-only server ⚡ measured: its real round trip (no handshake to time)
                r?.down != null -> Text(fmtLat(r.down) + (if (r.down in 0L..999L) " ms" else ""), color = latColor(r.down), fontSize = 12.sp, fontFamily = MONO, maxLines = 1)
                else -> Text("—", color = SUBTLE, fontSize = 12.sp, fontFamily = MONO)
            }
            // The one affordance that says there is more in here, and opens it
            // without changing which config is in use. A full 48 dp target.
            IconButton(onClick = onToggle, modifier = Modifier.size(48.dp)) {
                Icon(
                    if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                    if (open) t("a11y.close") else t("a11y.actions"),
                    tint = if (selected) PRIMARY else MUTED2,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        if (!open) return@Column

        /* ---- what it measured ---- */
        // USED is not among them: this client keeps no per-config byte count, and
        // a tile that can only ever say "—" is worth less than the upload figure,
        // which is the side that actually goes bad.
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Tile(Modifier.weight(1f), t("tile.tcp"), result?.tcp, result?.phase == "tcp", latColor(result?.tcp))
            Tile(Modifier.weight(1f), t("tile.real"), result?.down, result?.phase == "down", latColor(result?.down))
            Tile(Modifier.weight(1f), t("tile.up"), result?.up, result?.phase == "up", latColor(result?.up),
                note = if (result != null && result.upNotRun && result.phase.isEmpty()) t("tile.notRun") else null)
        }
        result?.error?.let {
            Text(it, color = BAD, fontSize = 10.sp, fontFamily = MONO, modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp))
        }

        /* ---- and what you can do with it ---- */
        HorizontalDivider(color = if (selected) STROKE_SEL else STROKE)
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            val rule = if (selected) STROKE_SEL else STROKE
            CardAction(t("card.test"), PRIMARY, Modifier.weight(1f), onTest)
            ActionRule(rule)
            CardAction(t("card.copy"), TXT2, Modifier.weight(1f), onCopy)
            ActionRule(rule)
            CardAction(t("card.qr"), TXT2, Modifier.weight(1f), onQr)
            ActionRule(rule)
            CardAction(t("card.edit"), TXT2, Modifier.weight(1f), onEdit)
            ActionRule(rule)
            CardAction(t("card.del"), BAD, Modifier.weight(1f), onDelete)
        }
    }
}

/** [note]: a word in place of the figure — the upload that was not run (R17). */
@Composable private fun Tile(modifier: Modifier, label: String, ms: Long?, measuring: Boolean, tint: Color, note: String? = null) {
    Column(modifier.clip(RoundedCornerShape(10.dp)).background(TILE).padding(9.dp)) {
        Text(label, color = MUTED2, fontSize = 8.sp, fontFamily = MONO, letterSpacing = 0.08.em)
        Spacer(Modifier.height(6.dp))
        Text(
            if (measuring) "…" else note ?: fmtLat(ms),
            color = if (measuring) AMBER else if (note != null) MUTED else tint,
            fontSize = 13.sp, fontFamily = MONO, fontWeight = FontWeight.Bold, maxLines = 1
        )
    }
}

@Composable private fun CardAction(label: String, tint: Color, modifier: Modifier, onClick: () -> Unit) {
    Box(modifier.heightIn(min = 48.dp).clickable { onClick() }, contentAlignment = Alignment.Center) {
        Text(label, color = tint, fontSize = 12.sp, fontFamily = MONO, textAlign = TextAlign.Center, maxLines = 1)
    }
}

@Composable private fun ActionRule(color: Color) {
    Box(Modifier.width(1.dp).fillMaxHeight().background(color))
}

/**
 * More: the desktop sections a phone cannot put in the tab bar.
 *
 * "Advanced mode" is the design's SIMPLE / ADVANCED badge. Off, the screens
 * that only make sense once several configs are in play — chain, pool, routing,
 * logs — are hidden rather than disabled, so a phone that only ever taps
 * Connect has four rows instead of eight. Nothing is deleted: turning it back
 * on shows the same chains and rules, untouched.
 */
@Composable private fun MoreMenu(store: Store, open: (String) -> Unit) {
    val rev = observeStore()   // plan 05 A6
    val ctx = LocalContext.current
    var s by remember(rev) { mutableStateOf(store.settings) }   // plan 05 A7
    val connectedSince by VpnState.connectedSince.collectAsState()
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        TopBar(t("more.title")) {}
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Card(Modifier.fillMaxWidth().padding(bottom = 10.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(t("more.advanced"), color = TXT, fontWeight = FontWeight.Medium)
                        Text(t("more.advancedSub"), color = MUTED, fontSize = 11.sp)
                    }
                    Switch(s.advancedMode, { v -> s = store.updateSettings { cur: AppSettings -> cur.copy(advancedMode = v) }; AppWork.touch() },
                        colors = SwitchDefaults.colors(checkedThumbColor = ON_PRIMARY, checkedTrackColor = PRIMARY, uncheckedThumbColor = MUTED, uncheckedTrackColor = CARD2, uncheckedBorderColor = STROKE))
                }
            }
            // chains & groups, the pool and advanced routing are extensions (Modules.kt):
            // a row for each one installed; Extensions itself is always there
            val chainsOn = store.moduleOn(Modules.CHAINS)
            val groupsOn = store.moduleOn(Modules.GROUPS)
            val advOn = store.moduleOn(Modules.ADVANCED_ROUTING) && s.advancedRouting
            val rows = buildList {
                if (s.advancedMode) {
                    if (chainsOn && groupsOn) add(MoreRow("chains", t("chain.screen"), t("more.chainsSub"), "${store.chains.size} · ${store.groups.size}", Icons.Filled.Link))
                    else if (chainsOn) add(MoreRow("chains", t(Modules.nameKey(Modules.CHAINS)), t("mod.chains.desc"), "${store.chains.size}", Icons.Filled.Link))
                    else if (groupsOn) add(MoreRow("chains", t(Modules.nameKey(Modules.GROUPS)), t("mod.groups.desc"), "${store.groups.size}", Icons.Filled.Link))
                    if (store.moduleOn(Modules.POOL)) add(MoreRow("pool", t("pool.title"), t("more.poolSub"), "${store.pool.size}", Icons.Filled.Hub))
                    add(MoreRow("routing", t("rt.title"), if (advOn) t("more.routingAdvanced") else routingModeLabel(s.routingMode), if (advOn) tf("more.profiles", "n" to store.profiles.size) else "", Icons.Filled.CallSplit))
                }
                val installed = Modules.IDS.count { id: String -> store.moduleOn(id) }
                add(MoreRow("modules", t("mod.title"), t("mod.moreSub"), "$installed/${Modules.IDS.size}", Icons.Filled.Extension))
                add(MoreRow("settings", t("set.title"), t("more.settingsSub"), "", Icons.Filled.Settings))
                // in both modes: when the connection misbehaves, the log is what gets sent
                add(MoreRow("logs", t("logs.title"), t("more.logsSub"), "", Icons.Filled.Article))
            }
            rows.forEach { r ->
                Card(Modifier.fillMaxWidth().padding(vertical = 4.dp).clickable { open(r.key) }, colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(r.icon, null, tint = PRIMARY, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(r.title, color = TXT)
                            Text(r.sub, color = MUTED, fontSize = 11.sp)
                        }
                        if (r.meta.isNotEmpty()) Text(r.meta, color = MUTED, fontSize = 11.sp, fontFamily = MONO)
                        Spacer(Modifier.width(8.dp))
                        Icon(Icons.Filled.ChevronRight, null, tint = MUTED2, modifier = Modifier.mirrorRtl())
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            // Which core is actually installed on this phone, not which one is configured.
            // Off the main thread: PattN is asked by running it. "…" until it has answered, once per process.
            val cores by produceState<List<String>?>(installedCoresKnown) {
                if (installedCoresKnown == null) installedCoresKnown = withContext(Dispatchers.IO) { installedCores(ctx) }
                value = installedCoresKnown
            }
            val coresText: String = cores?.joinToString(" · ")?.ifEmpty { t("more.noCore") } ?: "…"
            Text(coresText, color = MUTED2, fontSize = 10.sp, fontFamily = MONO)
            if (connectedSince > 0) Uptime(connectedSince, MUTED2) { d: String -> tf("more.uptime", "time" to d) }
            Spacer(Modifier.height(16.dp))
        }
    }
}

private class MoreRow(val key: String, val title: String, val sub: String, val meta: String, val icon: ImageVector)

/** More's list of cores once asked (null = not yet): the cores inside an APK do not change while it runs. */
private var installedCoresKnown: List<String>? = null

/** Which cores are actually installed on this phone, with the versions they give. Blocking: PattN is run once. */
private fun installedCores(ctx: Context): List<String> = buildList {
    if (XrayCore.available) add("xray " + XrayCore.version().ifBlank { "core" })
    if (XrayPattnCore.available(ctx)) {
        val v = XrayPattnCore.version(ctx)
        add(if (v.isBlank()) "xray-pattn" else "xray-pattn $v")
    }
    if (SingboxCore.available(ctx)) add("sing-box")
}

// fmtBytes, fmtSpeed and fmtAgo live in Format.kt (the list logic's tests use them).
