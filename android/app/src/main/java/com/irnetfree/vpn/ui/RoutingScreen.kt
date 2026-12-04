package com.irnetfree.vpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.em
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.Dialog
import androidx.compose.material3.Surface
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
// by name: another star import here also has a Selection, and the star imports tie
import com.irnetfree.vpn.core.Selection
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.vpn.GeoAssets
import kotlinx.coroutines.flow.first

/* Routing: modes, profiles, rules and the flow view (plan 05, the MainActivity.kt split, step 8). */

/* ================================ ROUTING ================================ */
/**
 * Routing: the simple modes, then advanced routing as PROFILES — several saved
 * rule sets, each with an optional base its targets ride on ("via a base") or
 * leave from ("exit at the base"), and the profile drawn as a vertical flow,
 * rule → base → target, among the app's own rules (RoutingProfiles.kt; spec
 * 2026-10-09 §1–§3, the desktop's routing page in the app's style).
 *
 * Saves recompose through the store (AppWork.touch) instead of rebuilding the
 * screen: a long profile keeps its place while it is edited, and the
 * rule dialog opened from the flow stays open while it is changed. A rule's
 * row is keyed by what it holds, so a deleted rule's draft never shows up in
 * the one that took its place.
 */
@Composable
internal fun RoutingScreen(store: Store, back: () -> Unit, openChains: () -> Unit) {
    val ctx = LocalContext.current
    val rev = observeStore()
    // read again whenever the store moves (plan 05 A7): never a copy older than what another screen saved
    var s by remember(rev) { mutableStateOf(store.settings) }
    // Without geoip.dat/geosite.dat the core drops every geo rule, so the two
    // bypass modes and Block ads would do exactly nothing. Show that instead.
    val geo = remember { GeoAssets.available(ctx) }
    fun save(n: AppSettings) { store.saveSettings(n); s = store.settings; AppWork.touch() }
    // The profile being edited: one just imported, else the one Connect uses, else the first.
    var editId by remember { mutableStateOf(RoutingUi.focus.ifEmpty { store.selectedProfile()?.id ?: "" }) }
    // an import made here (or on Home since) opens the profile it brought
    LaunchedEffect(rev) {
        val f = RoutingUi.focus
        if (f.isNotEmpty()) {
            if (store.profileById(f) != null) editId = f
            RoutingUi.focus = ""
        }
    }
    val prof = store.profileById(editId) ?: store.profiles.firstOrNull()
    var shared by remember { mutableStateOf<SharedText?>(null) }
    var confirmDelete by remember { mutableStateOf<RoutingProfile?>(null) }
    var ruleDialog by remember { mutableIntStateOf(-1) }
    var editServerId by rememberSaveable { mutableStateOf<String?>(null) }   // plan 05 A16
    var sheet by remember { mutableStateOf<String?>(null) }

    /** [f] applied to the profile as the store holds it NOW (a field's late commit must not bring an older copy back). */
    fun update(id: String, f: (RoutingProfile) -> RoutingProfile) {
        val i = store.profiles.indexOfFirst { x: RoutingProfile -> x.id == id }
        if (i < 0) return
        val cur = store.profiles[i]
        val next = RoutingProfiles.normalize(f(cur))
        if (next == cur) return
        store.profiles[i] = next
        store.saveProfiles()
        s = store.settings
        AppWork.touch()
    }
    /** Rule [i] of profile [id] becomes [nr] — only while it is still [old] (it may have been moved or deleted meanwhile). */
    fun setRule(id: String, i: Int, old: RouteRule, nr: RouteRule) = update(id) { cur: RoutingProfile ->
        if (i < cur.rules.size && cur.rules[i] == old) cur.copy(rules = cur.rules.toMutableList().also { m: MutableList<RouteRule> -> m[i] = nr }) else cur
    }
    fun deleteRule(id: String, i: Int, old: RouteRule) = update(id) { cur: RoutingProfile ->
        if (i < cur.rules.size && cur.rules[i] == old) cur.copy(rules = cur.rules.filterIndexed { x: Int, _: RouteRule -> x != i }) else cur
    }
    // a chain or a group opens the chains & groups screen (while its extension is installed), a server
    // its edit sheet; direct/block are nothing to open
    val onNode: (String) -> Unit = { t: String ->
        val chainNode = t.startsWith("chain:") && store.moduleOn(Modules.CHAINS)
        val groupNode = store.groupById(t) != null && store.moduleOn(Modules.GROUPS)
        if (chainNode || groupNode) openChains()
        if (store.serverById(t) != null) editServerId = t
    }

    Screen(t("rt.title"), back, {}) {
        ApplyBar(store, s)
        Text(t("rt.mode"), color = TXT, fontWeight = FontWeight.Bold)
        listOf(Triple("global", t("rt.global"), false), Triple("bypass-ir", t("rt.bypassIr"), true),
            Triple("bypass-cn", t("rt.bypassCn"), true), Triple("direct", t("rt.direct"), false)).forEach { (v, l, needsGeo) ->
            val on = geo || !needsGeo
            Row(Modifier.fillMaxWidth().clickable(enabled = on) { save(s.copy(routingMode = v)) }, verticalAlignment = Alignment.CenterVertically) {
                RadioButton(s.routingMode == v, { save(s.copy(routingMode = v)) }, enabled = on)
                Text(if (on) l else tf("rt.unavailable", "what" to l), color = if (on) TXT else MUTED)
            }
        }
        if (!geo) Text(t("rt.noGeo"), color = MUTED, fontSize = 12.sp)
        SwitchRow(if (geo) t("rt.blockAds") else tf("rt.unavailable", "what" to t("rt.blockAds")), s.blockAds && geo, enabled = geo) { v: Boolean -> save(s.copy(blockAds = v)) }
        SwitchRow(t("rt.sniffing"), s.enableSniffing) { v: Boolean -> save(s.copy(enableSniffing = v)) }
        HorizontalDivider(Modifier.padding(vertical = 10.dp), color = STROKE)
        // Advanced routing — the profiles, their rules, the flow — is an extension (Modules.kt).
        // Not installed, it is hidden, never switched off: a profile in use still connects.
        val advOn = store.moduleOn(Modules.ADVANCED_ROUTING)
        if (!advOn) Text(tf("mod.offHint", "name" to t(Modules.nameKey(Modules.ADVANCED_ROUTING))), color = MUTED, fontSize = 12.sp)
        if (advOn) SwitchRow(t("rt.advanced"), s.advancedRouting) { v: Boolean -> save(s.copy(advancedRouting = v)) }
        if (advOn && s.advancedRouting && prof != null) {
            Text(t("rt.profilesIntro"), color = MUTED, fontSize = 12.sp)
            Spacer(Modifier.height(10.dp))
            Text(t("rt.profiles"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
            Spacer(Modifier.height(4.dp))
            val inUseId = store.selectedProfile()?.id
            store.profiles.toList().forEach { p: RoutingProfile ->
                ProfileRow(
                    store, p, editing = p.id == prof.id, inUse = p.id == inUseId,
                    onEdit = { editId = p.id },
                    onUse = {
                        store.saveSelection(Selection.forProfile(p.id))
                        AppWork.touch()
                        AppWork.snack(tf("rt.useSnack", "name" to p.name))
                    },
                    onShare = { shared = profileShare(store, p) },
                    onDuplicate = {
                        val copy = p.copy(id = RoutingProfiles.newProfileId(), name = RoutingProfiles.uniqueName(p.name, store.profiles.map { x: RoutingProfile -> x.name }))
                        store.profiles.add(copy); store.saveProfiles()
                        editId = copy.id
                        AppWork.touch()
                    },
                    // the last one stays: Connect's plain 🧭 always has a profile to mean
                    onDelete = if (store.profiles.size > 1) ({ confirmDelete = p }) else null
                )
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = {
                    val np = RoutingProfile(
                        RoutingProfiles.newProfileId(),
                        RoutingProfiles.uniqueName(t("rt.defaultName"), store.profiles.map { x: RoutingProfile -> x.name }),
                        def = store.servers.firstOrNull()?.id ?: "direct"
                    )
                    store.profiles.add(np); store.saveProfiles()
                    editId = np.id
                    AppWork.touch()
                }, modifier = Modifier.weight(1f)) { Text(t("rt.newProfile"), fontSize = 13.sp) }
                OutlinedButton(onClick = { sheet = "import" }, modifier = Modifier.weight(1f)) { Text(t("rt.importLink"), fontSize = 13.sp) }
            }

            HorizontalDivider(Modifier.padding(vertical = 10.dp), color = STROKE)
            // edits to the profile the tunnel is running on reach it at the next connect: ApplyBar, at the top, says so
            key(prof.id, prof.name) {
                DraftField(prof.name, Modifier.fillMaxWidth(), label = { Text(t("rt.profileName")) }) { v: String -> update(prof.id) { cur: RoutingProfile -> cur.copy(name = v) } }
            }
            // The simple routing mode UNDER the profile's rules: an explicit corporate
            // rule still wins over a country bypass (configBuilder.js advancedUseMode).
            SwitchRow(if (geo) t("rt.useMode") else tf("rt.needsGeo", "what" to t("rt.useMode")), prof.useMode && geo, enabled = geo) { v: Boolean ->
                update(prof.id) { cur: RoutingProfile -> cur.copy(useMode = v) }
            }
            // the switch adds the mode chosen at the top — with Global there, it adds nothing
            if (prof.useMode && geo && !s.routingMode.startsWith("bypass"))
                Text(tf("rt.useModeNothing", "mode" to routingModeLabel(s.routingMode)), color = AMBER, fontSize = 11.sp)

            Spacer(Modifier.height(6.dp))
            Text(t("rt.base"), color = TXT, fontWeight = FontWeight.Bold)
            Text(t("rt.baseHint"), color = MUTED, fontSize = 11.sp)
            val base = prof.base
            LazyDropPick(if (base == null) t("rt.noBase") else "⚠ ${targetWord(store, base)}", { listOf("" to t("rt.noBase")) + targetOptions(store, base ?: "") }, base ?: "",
                if (base == null) t("rt.noBase") else shownTarget(store, base)) { b: String ->
                update(prof.id) { cur: RoutingProfile -> cur.copy(base = b.ifEmpty { null }) }
            }
            if (base != null && !store.targetExists(base)) Text(t("rt.baseGone"), color = BAD, fontSize = 11.sp)

            Spacer(Modifier.height(6.dp))
            Text(t("rt.rules"), color = TXT, fontWeight = FontWeight.Bold)
            prof.rules.forEachIndexed { i: Int, r: RouteRule ->
                key(prof.id, i, r) {
                    Card(Modifier.fillMaxWidth().padding(vertical = 4.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(12.dp)) {
                        Column(Modifier.padding(10.dp)) {
                            RuleEditor(store, prof, r,
                                onChange = { nr: RouteRule -> setRule(prof.id, i, r, nr) },
                                onDelete = { deleteRule(prof.id, i, r) })
                        }
                    }
                }
            }
            Button(onClick = {
                update(prof.id) { cur: RoutingProfile -> cur.copy(rules = cur.rules + RouteRule("domain", "", store.servers.firstOrNull()?.id ?: "direct")) }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("rt.addRule")) }

            Spacer(Modifier.height(8.dp)); Text(t("rt.restVia"), color = MUTED)
            val defAtBase = prof.def == RoutingProfiles.TARGET_BASE
            LazyDropPick(if (defAtBase) targetWord(store, prof.def, prof) else t("rt.default"), { targetOptionsFor(store, prof, prof.def) }, prof.def, shownTargetFor(store, prof, prof.def)) { t: String -> update(prof.id) { cur: RoutingProfile -> cur.copy(def = t) } }
            when {
                defAtBase && prof.base == null -> Text(t("rt.noBaseDefault"), color = BAD, fontSize = 11.sp)
                !store.targetExists(prof.def, prof) -> Text(t("rt.defaultGone"), color = BAD, fontSize = 11.sp)
            }
            // "exit at the base" IS the base: nothing to ride on
            if (RoutingProfiles.takesVia(prof.def)) {
                LazyDropPick(t("rt.base"), { viaOptions(store, prof, prof.def, prof.defVia) }, prof.defVia, shownVia(store, prof, prof.def, prof.defVia)) { v: String -> update(prof.id) { cur: RoutingProfile -> cur.copy(defVia = v) } }
                val dv = RoutingProfiles.effectiveDefVia(prof)
                if (dv != null && !store.targetExists(dv)) Text(t("rt.itsBaseGone"), color = BAD, fontSize = 11.sp)
            }

            HorizontalDivider(Modifier.padding(vertical = 12.dp), color = STROKE)
            FlowList(store, prof, s, geo, onRule = { i: Int -> ruleDialog = i }, onNode = onNode)
            Spacer(Modifier.height(16.dp))
        }
    }

    // The rule a flow node was tapped for, in its editor row.
    val rd = ruleDialog
    if (prof != null && rd >= 0 && rd < prof.rules.size) {
        val r = prof.rules[rd]
        Dialog(onDismissRequest = { ruleDialog = -1 }) {
            Surface(shape = RoundedCornerShape(16.dp), color = CARD) {
                Column(Modifier.padding(16.dp).widthIn(max = 360.dp)) {
                    Text(tf("rt.ruleN", "n" to rd + 1), color = TXT, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    key(prof.id, rd, r) {
                        RuleEditor(store, prof, r,
                            onChange = { nr: RouteRule -> setRule(prof.id, rd, r, nr) },
                            onDelete = { deleteRule(prof.id, rd, r); ruleDialog = -1 })
                    }
                    TextButton(onClick = { ruleDialog = -1 }, modifier = Modifier.align(Alignment.End)) { Text(t("btn.done"), color = PRIMARY) }
                }
            }
        }
    }
    confirmDelete?.let { victim: RoutingProfile ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            containerColor = CARD,
            title = { Text(t("rt.deleteTitle"), color = TXT, fontSize = 16.sp) },
            text = { Text(victim.name + " · " + tf("rt.rulesN", "n" to victim.rules.size), color = MUTED, fontSize = 13.sp, fontFamily = MONO) },
            confirmButton = {
                TextButton(onClick = {
                    store.profiles.removeAll { x: RoutingProfile -> x.id == victim.id }
                    store.saveProfiles()
                    val moved = store.repairSelection()   // a selection that named it falls back
                    if (editId == victim.id) editId = store.profiles.firstOrNull()?.id ?: ""
                    confirmDelete = null
                    AppWork.touch()
                    AppWork.snack(if (moved && store.selection.isNotEmpty()) tf("srv.deletedNow", "name" to victim.name, "now" to selectionWord(store)) else tf("srv.deleted", "name" to victim.name))
                }) { Text(t("btn.delete"), color = BAD) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(t("btn.cancel"), color = MUTED) } }
        )
    }
    shared?.let { st: SharedText -> RouteShareDialog(st) { shared = null } }
    // a server tapped in the flow, in the same editor as on Servers
    val editing = editServerId?.let { id: String -> store.serverById(id) }
    if (editing != null) {
        val saveEdit: (ServerConfig) -> Unit = { updated: ServerConfig ->
            val idx = store.servers.indexOfFirst { x: ServerConfig -> x.id == updated.id }
            if (idx >= 0) { store.servers[idx] = updated; AppWork.saveServers(store) }
            editServerId = null
            AppWork.touch()
        }
        if (editing.isJson) EditJsonSheet(editing, onDismiss = { editServerId = null }, onSave = saveEdit)
        else EditConfigSheet(editing, store.modules, onDismiss = { editServerId = null }, onSave = saveEdit)
    }
    AddConfigSheets(store, sheet, { v: String? -> sheet = v })
}

/** What Routing remembers across its own rebuilds: the profile an import just brought, to open at. */
internal object RoutingUi { @Volatile var focus = "" }

/** One profile in Routing's list: tap to edit it; use it for Connect, share it, duplicate or delete it. */
@Composable private fun ProfileRow(
    store: Store, p: RoutingProfile, editing: Boolean, inUse: Boolean,
    onEdit: () -> Unit, onUse: () -> Unit, onShare: () -> Unit, onDuplicate: () -> Unit, onDelete: (() -> Unit)?
) {
    observeStore()   // plan 05 A6
    var menu by remember { mutableStateOf(false) }
    val dv = RoutingProfiles.effectiveDefVia(p)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(12.dp))
            .background(if (editing) CARD_SEL else CARD)
            .border(if (editing) 1.5.dp else 1.dp, if (editing) PRIMARY else STROKE, RoundedCornerShape(12.dp))
            .clickable(onClickLabel = t("rt.editProfile")) { onEdit() }
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "🧭 ${p.name}", color = TXT, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false)
                )
                if (inUse) {
                    Spacer(Modifier.width(7.dp))
                    Text(
                        t("srv.inUse"), color = ON_PRIMARY, fontSize = 8.sp, fontFamily = MONO,
                        fontWeight = FontWeight.SemiBold, letterSpacing = 0.1.em, maxLines = 1,
                        modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(PRIMARY).padding(horizontal = 5.dp, vertical = 3.dp)
                    )
                }
            }
            Text(
                tf("rt.rulesN", "n" to p.rules.size) + " · " + tf("rt.rest", "to" to targetWord(store, p.def, p)) + (if (dv != null) " " + tf("exit.via", "name" to targetWord(store, dv)) else ""),
                color = MUTED2, fontSize = 10.sp, fontFamily = MONO, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
        }
        IconButton(onClick = onUse) { Icon(Icons.Filled.CheckCircle, t("rt.useProfile"), tint = if (inUse) PRIMARY else MUTED) }
        IconButton(onClick = onShare) { Icon(Icons.Filled.Share, t("rt.shareProfile"), tint = TXT2) }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, t("a11y.more"), tint = MUTED) }
            DropdownMenu(menu, { menu = false }, modifier = Modifier.background(CARD)) {
                DropdownMenuItem(text = { Text(t("rt.duplicate"), color = TXT) }, onClick = { menu = false; onDuplicate() })
                if (onDelete != null) {
                    DropdownMenuItem(text = { Text(t("btn.delete"), color = BAD) }, onClick = { menu = false; onDelete() })
                }
            }
        }
    }
}

/** One rule's editor row: type, value, target, and — for a target that can take one — the base it rides on. */
@Composable private fun RuleEditor(store: Store, p: RoutingProfile, r: RouteRule, onChange: (RouteRule) -> Unit, onDelete: () -> Unit) {
    observeStore()   // plan 05 A6
    Row(verticalAlignment = Alignment.CenterVertically) {
        DropPick(t("rt.type"), listOf("domain" to t("rt.typeDomain"), "ip" to "IP", "port" to t("rt.typePort")), r.type) { nt: String -> onChange(r.copy(type = nt)) }
        Spacer(Modifier.weight(1f))
        IconButton(onClick = onDelete) { Icon(Icons.Filled.DeleteOutline, t("rt.deleteRule"), tint = BAD) }
    }
    // Saved when editing ends, not per keystroke (DraftField).
    DraftField(r.value, Modifier.fillMaxWidth(), placeholder = { Text(t("rt.valuePh"), fontSize = 11.sp) }) { nv: String -> onChange(r.copy(value = nv)) }
    // An IP or port value no core reads is left out of the config (RuleValues) — said here, where it can be fixed:
    // a type changed from domain to IP keeps its value, and google.com is no IP
    val unreadable = RuleValues.unusable(r.type, r.value.split(',', '|').map { v: String -> v.trim() }.filter { v: String -> v.isNotEmpty() })
    if (unreadable.isNotEmpty())
        Text(tf(if (r.type == "port") "rt.badPorts" else "rt.badIps", "list" to unreadable.take(3).joinToString(", ")), color = BAD, fontSize = 11.sp)
    LazyDropPick("⚠ ${targetWord(store, r.target, p)}", { targetOptionsFor(store, p, r.target) }, r.target, shownTargetFor(store, p, r.target)) { t: String -> onChange(r.copy(target = t)) }
    when {
        r.target == RoutingProfiles.TARGET_BASE && p.base == null -> Text(t("rt.ruleNoBase"), color = BAD, fontSize = 11.sp)
        // left out, its traffic would follow the default — perhaps direct (RoutingProfiles.planRoutes)
        r.target == RoutingProfiles.TARGET_BASE && !store.targetExists(r.target, p) -> Text(t("rt.ruleBaseGone"), color = BAD, fontSize = 11.sp)
        !store.targetExists(r.target, p) -> Text(t("rt.targetGone"), color = BAD, fontSize = 11.sp)
    }
    // "exit at the base" IS the base: no via picker
    if (RoutingProfiles.takesVia(r.target)) {
        val viaNow = r.via.ifEmpty { RoutingProfiles.VIA_INHERIT }
        LazyDropPick("⚠ " + tf("exit.via", "name" to targetWord(store, r.via)), { viaOptions(store, p, r.target, r.via) }, viaNow, shownVia(store, p, r.target, viaNow)) { v: String -> onChange(r.copy(via = v)) }
        val eff = RoutingProfiles.effectiveVia(r, p)
        if (eff != null && !store.targetExists(eff)) Text(t("rt.itsBaseGone"), color = BAD, fontSize = 11.sp)
    }
}

/** One step of the flow: a glyph, what it is, and why it is red when it is. */
@Composable private fun FlowNode(glyph: String, label: String, tint: Color, note: String?, indent: Dp, onClick: (() -> Unit)?) {
    val click = if (onClick == null) Modifier else Modifier.clickable { onClick() }
    Row(
        Modifier.fillMaxWidth().padding(start = indent).heightIn(min = 40.dp).clip(RoundedCornerShape(8.dp))
            .then(click).padding(horizontal = 6.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(glyph, color = tint, fontSize = 13.sp, fontFamily = MONO, modifier = Modifier.width(24.dp))
        Column(Modifier.weight(1f)) {
            Text(label, color = if (note != null) BAD else TXT, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (note != null) Text(note, color = BAD, fontSize = 10.sp)
        }
    }
}

@Composable private fun FlowArrow(text: String, indent: Dp) {
    Text(text, color = MUTED2, fontSize = 11.sp, fontFamily = MONO, modifier = Modifier.padding(start = indent + 10.dp))
}

/**
 * The profile as a vertical flow (spec §3, Android), in the order the
 * connection applies it (ConfigBuilder.buildAdvanced): Block ads, the
 * profile's rules, the local network, the routing mode's country bypass, then
 * everything else. A step of the profile's is its rules (consecutive ones to
 * the same place grouped) → the base they go through, when they do — it sits
 * between the phone and the target: the phone dials the base, the base the
 * target → where they go ("leaves here" at the base). The app's own steps are
 * dimmed and read-only. Then each base once, with every target through it. A
 * rule opens its editor; a server its edit sheet; a chain the chains screen.
 * What is gone is red, with what connecting does about it.
 */
@Composable private fun FlowList(store: Store, p: RoutingProfile, s: AppSettings, geo: Boolean, onRule: (Int) -> Unit, onNode: (String) -> Unit) {
    observeStore()   // plan 05 A6
    val lanes = RoutingProfiles.lanes(p) { t: String -> store.targetExists(t) }
    Text(t("rt.flow"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
    Text(t("rt.flowHint"), color = MUTED, fontSize = 11.sp)
    Spacer(Modifier.height(6.dp))
    // without the geo files the config has no geo rule at all (ConfigBuilder's `&& geo`)
    if (s.blockAds && geo) FlowAppRow("🚫", t("rt.ads"), t("tgt.block"), t("rt.tagApp"))
    lanes.filter { l: RoutingProfiles.Lane -> !l.isDefault }.forEach { l: RoutingProfiles.Lane -> FlowLane(store, p, l, onRule, onNode) }
    FlowAppRow("🏠", t("rt.lan"), t("tgt.direct"), t("rt.tagApp"))
    // the simple routing mode under the rules, when the profile applies it (its useMode)
    if (p.useMode && geo && s.routingMode == "bypass-ir") FlowAppRow("🇮🇷", t("rt.iranMode"), t("tgt.direct"), t("rt.tagMode"))
    if (p.useMode && geo && s.routingMode == "bypass-cn") FlowAppRow("🇨🇳", t("rt.chinaMode"), t("tgt.direct"), t("rt.tagMode"))
    lanes.filter { l: RoutingProfiles.Lane -> l.isDefault }.forEach { l: RoutingProfiles.Lane -> FlowLane(store, p, l, onRule, onNode) }
    val bases = RoutingProfiles.lanesByBase(lanes)
    if (bases.isNotEmpty()) {
        Spacer(Modifier.height(8.dp))
        Text(t("rt.bases"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
        bases.forEach { e: Pair<String, List<RoutingProfiles.Lane>> ->
            val base = e.first
            Card(Modifier.fillMaxWidth().padding(vertical = 4.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(12.dp)) {
                Column(Modifier.padding(horizontal = 6.dp, vertical = 6.dp)) {
                    FlowNode("⚓", targetWord(store, base), AMBER, if (store.targetExists(base)) null else t("rt.goneRefused"), 0.dp) { onNode(base) }
                    e.second.forEach { l: RoutingProfiles.Lane ->
                        Text(
                            tf("rt.toTarget", "to" to targetWord(store, l.target)) + (if (l.isDefault) " " + t("rt.everythingElseParen") else ""),
                            color = MUTED, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(start = 34.dp, top = 2.dp, bottom = 2.dp)
                        )
                    }
                }
            }
        }
    }
}

/**
 * One step of the profile's flow: its rules (or "everything else") → the base
 * they go through, when they do → where they go. A step at the base ("exit at
 * the base") reads rules → ⚓ the base → 🌐 leaves here; without a base it is
 * red, with what connecting does about it.
 */
@Composable private fun FlowLane(store: Store, p: RoutingProfile, lane: RoutingProfiles.Lane, onRule: (Int) -> Unit, onNode: (String) -> Unit) {
    observeStore()   // plan 05 A6
    Card(Modifier.fillMaxWidth().padding(vertical = 4.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(12.dp)) {
        Column(Modifier.padding(horizontal = 6.dp, vertical = 6.dp)) {
            if (lane.isDefault) {
                FlowNode("★", t("rt.everythingElse"), TXT2, null, 0.dp, null)
            } else {
                lane.rules.forEach { i: Int ->
                    val r = p.rules[i]
                    FlowNode(ruleGlyph(r.type), ruleSummary(r), TXT2, null, 0.dp) { onRule(i) }
                }
            }
            // what connecting does about a step whose target is not there
            val missing = if (lane.isDefault) t("rt.missingRefused") else t("rt.missingSkipped")
            if (lane.target == RoutingProfiles.TARGET_BASE) {
                val base = p.base
                FlowArrow("↓", 12.dp)
                if (base == null) {
                    FlowNode("⚓", t("tgt.exitBase"), BAD, tf("rt.noBaseLane", "what" to missing), 12.dp, null)
                } else {
                    FlowNode("⚓", targetWord(store, base), AMBER, if (lane.targetMissing) tf("rt.baseGoneLane", "what" to missing) else null, 12.dp) { onNode(base) }
                    FlowArrow("↓", 24.dp)
                    FlowNode("🌐", t("rt.leavesHere"), PRIMARY, null, 24.dp, null)
                }
            } else {
                // the base first: the phone dials it, and it dials the target
                val via = lane.via
                if (via != null) {
                    FlowArrow(t("rt.through"), 12.dp)
                    FlowNode("⚓", targetWord(store, via), AMBER, if (lane.viaMissing) tf("rt.baseGoneLane", "what" to t("rt.missingRefused")) else null, 12.dp) { onNode(via) }
                }
                val indent = if (via != null) 24.dp else 12.dp
                FlowArrow("↓", indent)
                val target = if (lane.target.isEmpty() && lane.isDefault) (store.servers.firstOrNull()?.id ?: "direct") else lane.target
                FlowNode(targetGlyph(target), targetWord(store, target), PRIMARY, if (lane.targetMissing) tf("rt.goneLane", "what" to missing) else null, indent) { onNode(target) }
            }
        }
    }
}

/** One of the app's own rules in the flow: read-only, dimmed, tagged with where it comes from ("app", "mode"). */
@Composable private fun FlowAppRow(glyph: String, what: String, target: String, tag: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp).alpha(0.6f)
            .border(1.dp, STROKE, RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(glyph, fontSize = 13.sp, modifier = Modifier.width(24.dp))
        Text(what + " " + flowArrow() + " " + target, color = TXT2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Text(
            tag.uppercase(), color = MUTED, fontSize = 8.sp, fontFamily = MONO, letterSpacing = 0.1.em, maxLines = 1,
            modifier = Modifier.border(1.dp, STROKE, RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 2.dp)
        )
    }
}
