package com.irnetfree.vpn.ui

import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.view.WindowCompat
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.material3.Surface
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.IRApp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.VpnState
import com.irnetfree.vpn.vpn.XrayVpnService
import kotlinx.coroutines.delay

/* The palette and the two type families live in Theme.kt. */

class MainActivity : ComponentActivity() {
    private lateinit var store: Store
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Appearance.load(this)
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
    val dark = Appearance.dark
    val view = LocalView.current
    val window = (LocalContext.current as? ComponentActivity)?.window
    SideEffect {
        if (window != null) WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
    val scheme = if (dark) darkColorScheme() else lightColorScheme()
    MaterialTheme(typography = remember(I18n.rtl) { cityType(I18n.rtl) },
        colorScheme = scheme.copy(primary = PRIMARY, secondary = PRIMARY, background = BG, surface = CARD,
            onPrimary = ON_PRIMARY, onSecondary = ON_PRIMARY, onBackground = TXT, onSurface = TXT,
            surfaceVariant = CARD2, onSurfaceVariant = TXT2, error = BAD, outline = MUTED, outlineVariant = STROKE)) {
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
private enum class Tab(val labelKey: String, val icon: String) {
    HOME("nav.home", "home"), SERVERS("nav.servers", "servers"),
    SUBS("city.subscriptions", "cloud"), MORE("nav.more", "menu")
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
            Row(Modifier.fillMaxWidth().background(BG2).navigationBarsPadding()) {
                Tab.values().forEach { tb ->
                    val active = tab == tb
                    val tint = if (active) PRIMARY else MUTED
                    Column(Modifier.weight(1f).selectable(active, role = Role.Tab) { tab = tb; more = null }
                        .padding(bottom = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(Modifier.size(38.dp,3.dp).background(if (active && Appearance.dark) PRIMARY else BG2, CircleShape))
                        Spacer(Modifier.height(6.dp))
                        Box(Modifier.size(54.dp,30.dp).background(if (active && !Appearance.dark) PRIMARY_TINT else BG2, CircleShape),
                            contentAlignment = Alignment.Center) { CityIcon(tb.icon,tint) }
                        Text(t(tb.labelKey), fontSize = 11.sp, lineHeight = 19.sp, color = tint,
                            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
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
