package com.irnetfree.vpn.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import kotlinx.coroutines.flow.first

/* Subscriptions (plan 05, the MainActivity.kt split, step 10). */

/* ================================ SUBS ================================ */
@Composable
internal fun SubsScreen(store: Store) {
    val ctx = LocalContext.current
    val rev = observeStore()
    // saveable (plan 05 A16): a URL half typed outlives Android ending the process behind another app
    var url by rememberSaveable { mutableStateOf("") }; var name by rememberSaveable { mutableStateOf("") }
    // Fetches run in AppWork, one at a time, and apply even if you leave the
    // tab; this screen only shows them. It used to run them itself and end
    // each one in a whole-tree rebuild, which cancelled the rest of "refresh all"
    // and rebuilt this screen — whose auto-update then fetched the failed one again.
    val busy by AppWork.subsBusy.collectAsState()
    val note by AppWork.subsNote.collectAsState()
    var adding by rememberSaveable { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf<Subscription?>(null) }
    fun refresh(sub: Subscription) = AppWork.refreshSub(ctx, store, sub.id)
    // Auto update. `autoUpdateSubs` and `autoUpdateInterval` were in the settings
    // model from the start and read by nothing at all, so a subscription only ever
    // refreshed when the user pressed the button. Doing it when this screen opens
    // needs no background work and no extra permission: a list you are looking at
    // is the list worth being current. A failed attempt counts too (SubRefresh.due),
    // so a subscription that fails is not fetched again on every visit.
    // read again whenever the store moves (plan 05 A7): never a copy older than what another screen saved
    var settings by remember(rev) { mutableStateOf(store.settings) }
    LaunchedEffect(Unit) {
        if (!settings.autoUpdateSubs) return@LaunchedEffect
        val maxAge = settings.autoUpdateInterval.coerceAtLeast(5) * 60_000L
        val now = System.currentTimeMillis()
        store.subs.toList().forEach { sub -> if (SubRefresh.due(sub, now, maxAge)) refresh(sub) }
    }
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        TopBar(t("city.subscriptions")) {
            IconButton(onClick = { store.subs.toList().forEach { refresh(it) } }, enabled = store.subs.any { it.id !in busy }) {
                Icon(Icons.Filled.Refresh, t("subs.refreshAll"), tint = PRIMARY)
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 16.dp)) {
            Card(Modifier.fillMaxWidth().padding(bottom = 10.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(19.dp)) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(t("subs.auto"), color = TXT, fontSize = 13.sp)
                        Text(tf("subs.autoLine", "n" to settings.autoUpdateInterval), color = MUTED, fontSize = 11.sp, fontFamily = MONO)
                    }
                    Switch(settings.autoUpdateSubs, { v -> settings = store.updateSettings { cur: AppSettings -> cur.copy(autoUpdateSubs = v) }; AppWork.touch() },
                        colors = SwitchDefaults.colors(checkedThumbColor = ON_PRIMARY, checkedTrackColor = PRIMARY, uncheckedThumbColor = MUTED, uncheckedTrackColor = CARD2, uncheckedBorderColor = STROKE))
                }
            }
            if (settings.autoUpdateSubs) DropPick(t("city.refresh"),
                listOf(15, 30, 60, 360, 1440).map { it.toString() to tf("subs.everyMin", "n" to it) },
                settings.autoUpdateInterval.toString()) { minutes ->
                settings = store.updateSettings { it.copy(autoUpdateInterval = minutes.toInt()) }
                AppWork.touch()
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(t("city.mine"), color = MUTED, fontWeight = FontWeight.Bold,
                    fontSize = 13.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { adding = !adding }) {
                    CityIcon(if (adding) "cancel" else "add", PRIMARY, 16)
                    Text(t(if (adding) "btn.cancel" else "btn.add"))
                }
            }
            if (adding) {
                Fld(t("subs.url"), url) { url = it }
                Fld(t("subs.nameOpt"), name) { name = it }
                Button(onClick = {
                    if (url.isBlank()) AppWork.snack(t("subs.pasteFirst"))
                    else {
                        val sub = Subscription(newId("sub"), name.ifBlank { Subscriptions.defaultName(url) }, url.trim())
                        store.subs.add(sub)
                        store.saveSubs()
                        url = ""
                        name = ""
                        adding = false
                        AppWork.refreshSub(ctx, store, sub.id, announce = true)
                    }
                }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(t("subs.addFetch")) }
            }
            if (note.first.isNotEmpty()) Text(note.first, color = if (note.second) BAD else PRIMARY, fontSize = 12.sp)
            Spacer(Modifier.height(8.dp))
            if (store.subs.isEmpty()) EmptyHint(t("subs.empty"))
            store.subs.forEach { sub ->
                Card(Modifier.fillMaxWidth().padding(vertical = 5.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(19.dp)) {
                    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        CityIcon("cloud", PRIMARY, 24); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(sub.name, color = TXT, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(sub.url, color = MUTED2, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                tf("subs.servers", "n" to sub.serverCount) + " · " + if (sub.lastUpdated > 0) tf("subs.updated", "ago" to fmtAgo(System.currentTimeMillis() - sub.lastUpdated)) else t("subs.never"),
                                color = MUTED, fontSize = 11.sp, fontFamily = MONO
                            )
                            // The last attempt failed (its servers were kept): say when and why.
                            if (sub.lastError.isNotEmpty() && sub.lastTried > 0) Text(
                                tf("subs.lastTry", "ago" to fmtAgo(System.currentTimeMillis() - sub.lastTried), "error" to sub.lastError),
                                color = BAD, fontSize = 11.sp, fontFamily = MONO, maxLines = 2, overflow = TextOverflow.Ellipsis
                            )
                            if (sub.total > 0) {
                                val used = sub.upload + sub.download
                                val pct = (used.toDouble() / sub.total * 100).toInt().coerceIn(0, 100)
                                val barColor = if (pct >= 90) BAD else if (pct >= 70) AMBER else PRIMARY
                                Spacer(Modifier.height(4.dp))
                                Text("${fmtBytes(used)} / ${fmtBytes(sub.total)} · $pct%", color = MUTED, fontSize = 11.sp)
                                LinearProgressIndicator(progress = pct / 100f, modifier = Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(3.dp)), color = barColor, trackColor = STROKE)
                            }
                            if (sub.expire > 0) {
                                val daysLeft = (sub.expire * 1000L - System.currentTimeMillis()) / 86_400_000L
                                Text(if (daysLeft >= 0) tf("subs.daysLeft", "n" to daysLeft) else t("subs.expired"), color = if (daysLeft < 0) BAD else if (daysLeft <= 3) AMBER else MUTED, fontSize = 11.sp)
                            }
                            // which User-Agent it is fetched with (plan 06 I1, the owner's OQ-27): from the next refresh
                            SubAgentPick(sub) { id: String ->
                                if (SubRefresh.setUserAgent(store.subs, sub.id, id)) { store.saveSubs(); AppWork.touch(); AppWork.snack(t("subs.agentSaved")) }
                            }
                        }
                        // This subscription's own auto update (subscription.js setAutoUpdate; plan 04 C12):
                        // off, opening this screen never fetches it — the button beside it still does
                        Switch(sub.autoUpdate, { on: Boolean -> if (SubRefresh.setAutoUpdate(store.subs, sub.id, on)) { store.saveSubs(); AppWork.touch() } },
                            modifier = Modifier.semantics { contentDescription = tf("subs.autoOne", "name" to sub.name) },
                            colors = SwitchDefaults.colors(checkedThumbColor = ON_PRIMARY, checkedTrackColor = PRIMARY, uncheckedThumbColor = MUTED, uncheckedTrackColor = CARD2, uncheckedBorderColor = STROKE))
                        IconButton(onClick = { AppWork.refreshSub(ctx, store, sub.id, announce = true) }, enabled = sub.id !in busy) {
                            if (sub.id in busy) CircularProgressIndicator(color = PRIMARY, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                            else Icon(Icons.Filled.Refresh, t("a11y.refresh"), tint = MUTED)
                        }
                        IconButton(onClick = { confirmDelete = sub }) { Icon(Icons.Filled.DeleteOutline, t("a11y.delete"), tint = BAD) }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
    // A subscription takes all of its servers with it, so it asks first — it
    // used to go on one tap of an icon next to Refresh.
    confirmDelete?.let { victim ->
        val count = store.servers.count { it.subId == victim.id }
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            containerColor = CARD,
            title = { Text(t("subs.deleteTitle"), color = TXT, fontSize = 16.sp) },
            text = { Text(tf("subs.deleteBody", "name" to victim.name, "n" to count), color = MUTED, fontSize = 13.sp, fontFamily = MONO) },
            confirmButton = {
                TextButton(onClick = {
                    val wasIn = store.serverById(store.selection)?.subId == victim.id
                    store.deleteSubscription(victim.id)   // a selection among its servers falls back
                    confirmDelete = null
                    AppWork.snack(
                        if (wasIn && store.selection.isNotEmpty()) tf("srv.deletedNow", "name" to victim.name, "now" to selectionWord(store))
                        else tf("srv.deleted", "name" to victim.name)
                    )
                    AppWork.touch()
                }) { Text(t("btn.delete"), color = BAD) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(t("btn.cancel"), color = MUTED) } }
        )
    }
}

/**
 * A subscription's User-Agent (Subscriptions.USER_AGENTS; plan 06 I1): one line
 * on its card that opens a menu of the two. An id this version does not know
 * shows as the default it is fetched with.
 */
@Composable private fun SubAgentPick(sub: Subscription, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val current = if (Subscriptions.USER_AGENTS.containsKey(sub.userAgent)) sub.userAgent else Subscriptions.DEFAULT_USER_AGENT
    Box {
        Text(tf("subs.agent", "agent" to subAgentWord(current)), color = MUTED, fontSize = 11.sp, fontFamily = MONO,
            modifier = Modifier.clickable { open = true }.padding(vertical = 4.dp))
        DropdownMenu(open, { open = false }) {
            Subscriptions.USER_AGENTS.keys.forEach { id: String ->
                DropdownMenuItem(text = { Text(subAgentWord(id)) }, onClick = { open = false; if (id != current) onPick(id) })
            }
        }
    }
}
