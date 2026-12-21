package com.irnetfree.vpn.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.em
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules

/* The server list (plan 05, the MainActivity.kt split, step 12). */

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
internal fun ServersScreen(store: Store) {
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
    val groups = remember(storeRev, q, collapsed, selectedId, sortKey, I18n.lang) { ServerGroups.build(store.servers, store.subs, q, collapsed, selectedId, sortKey) }
    var filter by rememberSaveable { mutableStateOf("") }
    val sources = remember(storeRev, I18n.lang) {
        ServerGroups.build(store.servers, store.subs, "", emptySet(), "").map { it.key to it.title }
    }
    val activeSource = filter.takeIf { f -> sources.any { it.first == f } }.orEmpty()
    val entries = remember(groups, searching, activeSource) {
        val visible = if (activeSource.isEmpty()) groups else groups.filter { it.key == activeSource }
        ServerGroups.entries(visible, searching)
    }
    val now = remember(storeRev) { System.currentTimeMillis() }
    // Open at the server in use — not at the top of a list of hundreds.
    val openAt = remember { ServerGroups.scrollTarget(entries, store.selection).let { i: Int -> if (i > 1) i - 1 else 0 } }
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = openAt)
    var previousSource by remember { mutableStateOf(activeSource) }
    LaunchedEffect(activeSource) {
        if (previousSource != activeSource) listState.scrollToItem(0)
        previousSource = activeSource
    }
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
            Text(t("servers.title"), color = TXT, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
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
                        Modifier.size(37.dp).clip(RoundedCornerShape(50)).background(PRIMARY_TINT),
                        contentAlignment = Alignment.Center
                    ) { Icon(Icons.Filled.Add, t("srv.addA11y"), tint = PRIMARY, modifier = Modifier.size(22.dp)) }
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
            singleLine = true, shape = RoundedCornerShape(19.dp), colors = tfColors()
        )

        if (sources.size > 1) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
                .fillMaxWidth().background(CARD2, RoundedCornerShape(16.dp))
                .horizontalScroll(rememberScrollState()).padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                for ((id, title) in listOf("" to t("city.sources")) + sources) {
                    val active = activeSource == id
                    Text(title, color = if (active) PRIMARY else MUTED, maxLines = 1,
                        fontSize = 13.sp, fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                        modifier = Modifier.clip(RoundedCornerShape(13.dp))
                            .background(if (active) CARD else CARD2)
                            .clickable { filter = id; openId = "" }.padding(horizontal = 15.dp, vertical = 9.dp))
                }
            }
        }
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
            .clip(RoundedCornerShape(19.dp))
            .background(if (selected) CARD_SEL else CARD)
            .border(
                if (selected) 1.5.dp else 1.dp,
                if (selected) PRIMARY else STROKE,
                RoundedCornerShape(19.dp)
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
            if (r?.error == null && r?.phase.isNullOrEmpty()) (r?.tcp ?: r?.down)?.let { ms ->
                CityIcon("bars", latColor(ms), 15)
                Spacer(Modifier.width(5.dp))
            }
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
