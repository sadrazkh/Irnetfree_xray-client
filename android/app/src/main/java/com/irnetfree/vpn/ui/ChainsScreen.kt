package com.irnetfree.vpn.ui

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.em
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
// by name too: the extended icons' star import has a `Groups` of its own (Icons.Filled.Groups)
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.core.GroupConfig
import com.irnetfree.vpn.core.GroupMember
import kotlinx.coroutines.flow.first

/* Chains and groups (plan 05, the MainActivity.kt split, step 9). */

/* ================================ CHAINS & GROUPS ================================ */
/**
 * Chains (several hops, in order) and groups (several configs used as one —
 * Groups.kt): a group is a hop like a server, and the chain's member picker
 * offers them too. A chain's rows come from its ids, so a hop that is gone (a
 * group with no server left, say) is shown — and can be removed — instead of
 * silently missing from the list.
 *
 * Two extensions (Modules.kt): the chains section is the chains one's, the
 * groups section the groups one's; More shows this screen while either is
 * installed, titled after what it holds.
 */
@Composable
internal fun ChainsScreen(store: Store, back: () -> Unit) {
    observeStore()
    // a chain's share link (RouteShare): copy, and a QR when it fits
    var shared by remember { mutableStateOf<SharedText?>(null) }
    // the group open in the editor (null = none), and whether it is a new one
    var editing by remember { mutableStateOf<GroupConfig?>(null) }
    var editingNew by remember { mutableStateOf(false) }
    val chainsOn = store.moduleOn(Modules.CHAINS)
    val groupsOn = store.moduleOn(Modules.GROUPS)
    val title = when {
        chainsOn && !groupsOn -> t(Modules.nameKey(Modules.CHAINS))
        groupsOn && !chainsOn -> t(Modules.nameKey(Modules.GROUPS))
        else -> t("chain.screen")
    }
    Screen(title, back, {
        if (chainsOn) IconButton(onClick = { store.chains.add(ChainConfig(newId("chain"), tf("chain.newName", "n" to store.chains.size + 1), emptyList())); store.saveChains(); AppWork.touch() }) { Icon(Icons.Filled.Add, t("chain.add"), tint = PRIMARY) }
    }) {
        // a hop added to or removed from a chain the connection runs waits for a reconnect
        ApplyBar(store, store.settings)
        if (chainsOn) ChainsSection(store) { c: ChainConfig -> shared = chainShare(store, c) }
        if (groupsOn) {
            if (chainsOn) Spacer(Modifier.height(14.dp))
            Text(t("grp.section"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
            Text(
                t("grp.intro"),
                color = MUTED, fontSize = 12.sp
            )
            OutlinedButton(
                onClick = { editingNew = true; editing = GroupConfig(Groups.newGroupId(), tf("grp.newName", "n" to store.groups.size + 1)) },
                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp)
            ) { Text(t("grp.new")) }
            if (store.groups.isEmpty()) EmptyHint(t("grp.empty"))
            store.groups.toList().forEach { g: GroupConfig ->
                GroupCard(store, g, onEdit = { editingNew = false; editing = g })
            }
        }
        Spacer(Modifier.height(16.dp))
    }
    shared?.let { st: SharedText -> RouteShareDialog(st) { shared = null } }
    editing?.let { g: GroupConfig ->
        GroupEditorSheet(store, g, editingNew, onDismiss = { editing = null }, onSave = { saved: GroupConfig ->
            val i = store.groups.indexOfFirst { x: GroupConfig -> x.id == saved.id }
            if (i >= 0) { store.groups[i] = saved } else { store.groups.add(saved) }
            store.saveGroups()
            editing = null
            AppWork.snack(tf("grp.savedName", "name" to saved.name))
            AppWork.touch()
        })
    }
}

/** [c]'s hops written where the chain is NOW: a row's index goes stale once the list has shrunk. Gone already: nothing. */
private fun setChainMembers(store: Store, c: ChainConfig, members: List<String>) {
    val i = store.chains.indexOfFirst { x: ChainConfig -> x.id == c.id }
    if (i >= 0) { store.chains[i] = c.copy(members = members); store.saveChains() }
}

/** The chains extension's half of the chains & groups screen: every chain, its hops, share, select, delete. */
@Composable private fun ChainsSection(store: Store, onShare: (ChainConfig) -> Unit) {
    observeStore()   // plan 05 A6
    Text(t("chain.section"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
    if (store.chains.isEmpty()) EmptyHint(t("chain.empty"))
    store.chains.toList().forEach { c: ChainConfig ->
        val members = store.chainMembers(c)
        Card(Modifier.fillMaxWidth().padding(vertical = 5.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
            Column(Modifier.padding(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("⛓ ${c.name}", color = TXT, modifier = Modifier.weight(1f))
                    if (members.isNotEmpty()) IconButton(onClick = { onShare(c) }) { Icon(Icons.Filled.Share, t("chain.share"), tint = TXT2) }
                    if (store.chainReady(c)) IconButton(onClick = { store.saveSelection("chain:${c.id}"); AppWork.touch() }) { Icon(Icons.Filled.CheckCircle, null, tint = if (store.selection == "chain:${c.id}") PRIMARY else MUTED) }
                    IconButton(onClick = {
                        val wasSelected = store.selection == "chain:${c.id}"
                        store.deleteChain(c.id)   // a selection that named it falls back
                        if (wasSelected && store.selection.isNotEmpty()) AppWork.snack(tf("srv.deletedNow", "name" to c.name, "now" to selectionWord(store)))
                        AppWork.touch()
                    }) { Icon(Icons.Filled.DeleteOutline, t("chain.delete"), tint = BAD) }
                }
                // the hops in reading order: → in English, ← in Persian (I18n.flow)
                Text(tf("chain.path", "path" to (if (members.isEmpty()) t("chain.pathEmpty") else I18n.flow(members.map { s: ServerConfig -> hopName(s) }))), color = MUTED, fontSize = 12.sp)
                c.members.forEachIndexed { mi: Int, id: String ->
                    val hop = chainHopLabel(store, id)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("${mi + 1}. ${hop.first}", color = if (hop.second) TXT else BAD, fontSize = 13.sp, modifier = Modifier.weight(1f))
                        IconButton(onClick = { setChainMembers(store, c, c.members.filterIndexed { x: Int, _: String -> x != mi }); AppWork.touch() }) { Icon(Icons.Filled.Close, t("chain.removeHop"), tint = BAD) }
                    }
                }
                // no entry has the id "": the button always shows its label
                LazyDropPick(t("chain.addHop"), { chainHopOptions(store, c) }, "", null) { id: String -> if (id.isNotEmpty()) { setChainMembers(store, c, c.members + id); AppWork.touch() } }
            }
        }
    }
}

/**
 * One group on the chains screen: its name, how many configs it has (and how
 * many are gone), its strategy, the last real delay through it — select it
 * for Connect, test it, edit it, delete it.
 */
@Composable private fun GroupCard(store: Store, g: GroupConfig, onEdit: () -> Unit) {
    observeStore()   // plan 05 A6
    val ctx = LocalContext.current
    val rec = store.groupRecord(g.id)
    val size = Groups.sizeOf(rec)
    val gone = g.members.size - size
    val selected = store.selection == g.id
    val test = AppWork.tests[g.id]
    Card(Modifier.fillMaxWidth().padding(vertical = 5.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
        Column(Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("⧉ ${g.name}", color = TXT, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (rec != null) IconButton(onClick = { store.saveSelection(g.id); AppWork.touch() }) {
                    Icon(Icons.Filled.CheckCircle, t("grp.use"), tint = if (selected) PRIMARY else MUTED)
                }
                IconButton(onClick = onEdit) { Icon(Icons.Filled.Edit, t("grp.edit"), tint = TXT2) }
                IconButton(onClick = {
                    store.deleteGroup(g.id)   // a selection that named it falls back; chains lose it as a hop
                    if (selected && store.selection.isNotEmpty()) AppWork.snack(tf("srv.deletedNow", "name" to g.name, "now" to selectionWord(store)))
                    AppWork.touch()
                }) { Icon(Icons.Filled.DeleteOutline, t("grp.delete"), tint = BAD) }
            }
            Text(
                configsWord(size) + " · " + strategyWord(g.strategy) + (if (gone > 0) " · " + tf("grp.missingN", "n" to gone) else ""),
                color = MUTED, fontSize = 12.sp, fontFamily = MONO
            )
            if (rec == null) {
                Text(t("grp.noneLeft"), color = BAD, fontSize = 11.sp)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val down = test?.down
                    Text(
                        when {
                            test != null && test.phase.isNotEmpty() -> t("grp.measuring")
                            down != null && down >= 0 -> tf("grp.realDelay", "ms" to "$down ms")
                            down != null -> t("grp.noAnswer")
                            else -> t("grp.notMeasured")
                        },
                        color = if (down != null && down < 0) BAD else MUTED2, fontSize = 11.sp, fontFamily = MONO, modifier = Modifier.weight(1f)
                    )
                    TextButton(onClick = { AppWork.testGroup(ctx, rec) }) { Text(t("card.test"), color = PRIMARY, fontSize = 12.sp) }
                }
            }
        }
    }
}

/**
 * A group's editor: its name; its strategy — round-robin (the default),
 * fastest, random — one line each on what it does; its members: servers added
 * from a picker, or one server at several addresses ("+ clean IPs": pasted one
 * per line, a bad line flagged by its number); a member whose server is gone
 * shown as missing; any removed. Save hands the group back; nothing is written
 * before it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun GroupEditorSheet(store: Store, initial: GroupConfig, isNew: Boolean, onDismiss: () -> Unit, onSave: (GroupConfig) -> Unit) {
    val ctx = LocalContext.current
    var name by remember(initial.id) { mutableStateOf(initial.name) }
    var strategy by remember(initial.id) { mutableStateOf(initial.strategy) }
    var members by remember(initial.id) { mutableStateOf(initial.members) }
    var cleanOpen by remember(initial.id) { mutableStateOf(false) }
    var cleanServer by remember(initial.id) { mutableStateOf("") }
    var cleanText by remember(initial.id) { mutableStateOf("") }
    var cleanError by remember(initial.id) { mutableStateOf("") }
    val serverOptions = store.servers.map { s: ServerConfig -> s.id to s.name }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Text(if (isNew) t("grp.newTitle") else t("grp.editTitle"), color = TXT, fontWeight = FontWeight.Bold)
            Fld(t("f.name"), name) { v: String -> name = v }

            Text(t("grp.strategy"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
            Groups.STRATEGIES.forEach { st: String ->
                Row(Modifier.fillMaxWidth().clickable { strategy = st }.padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(strategy == st, { strategy = st })
                    Column(Modifier.weight(1f)) {
                        Text(if (st == Groups.DEFAULT_STRATEGY) tf("grp.stDefault", "name" to strategyWord(st)) else strategyWord(st), color = TXT, fontSize = 14.sp)
                        Text(strategyHelpWord(st), color = MUTED, fontSize = 11.sp)
                    }
                }
            }

            Text(t("grp.members"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
            if (members.isEmpty()) Text(t("grp.noMembers"), color = MUTED, fontSize = 12.sp)
            members.forEachIndexed { i: Int, m: GroupMember ->
                val srv = store.serverById(m.id)
                val at = Groups.memberAddress(m)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            "${i + 1}. " + (srv?.name ?: t("chain.missingServer")), color = if (srv == null) BAD else TXT,
                            fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                        if (at.isNotEmpty()) Text(tf("grp.at", "addr" to at), color = MUTED2, fontSize = 10.sp, fontFamily = MONO)
                        if (srv == null) Text(t("grp.memberGone"), color = BAD, fontSize = 10.sp)
                    }
                    IconButton(onClick = { members = members.filterIndexed { x: Int, _: GroupMember -> x != i } }) {
                        Icon(Icons.Filled.Close, t("grp.removeMember"), tint = BAD)
                    }
                }
            }
            DropPick(t("grp.addServer"), serverOptions, "") { id: String -> if (id.isNotEmpty()) { members = members + GroupMember(id) } }
            OutlinedButton(onClick = { cleanOpen = !cleanOpen; cleanError = "" }, modifier = Modifier.fillMaxWidth()) {
                Text(if (cleanOpen) t("grp.closeIps") else t("grp.addIps"))
            }
            if (cleanOpen) {
                Text(
                    t("grp.ipsIntro"),
                    color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp)
                )
                DropPick(t("grp.pickServer"), serverOptions, cleanServer) { id: String -> cleanServer = id; cleanError = "" }
                // addresses read left to right in either language
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    OutlinedTextField(
                        cleanText, { v: String -> cleanText = v; cleanError = "" }, Modifier.fillMaxWidth(),
                        placeholder = { Text("104.16.1.1\n104.17.2.2:2053\n[2606:4700::1]:443", fontSize = 11.sp, fontFamily = MONO) },
                        textStyle = TextStyle(fontFamily = MONO, fontSize = 12.sp, color = TXT),
                        minLines = 4, maxLines = 10, shape = RoundedCornerShape(10.dp), colors = tfColors()
                    )
                }
                if (cleanError.isNotEmpty()) Text(cleanError, color = BAD, fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
                Button(onClick = {
                    val srv = store.serverById(cleanServer)
                    val parsed = Groups.parseCleanIps(cleanText)
                    val why = Groups.cleanIpProblem(srv, parsed)
                    if (why != null || srv == null) {
                        cleanError = why ?: t("grp.pickServerFor")
                    } else {
                        members = members + parsed.targets.map { t: Pair<String, Int?> -> GroupMember(srv.id, t.first, t.second) }
                        cleanText = ""
                        cleanOpen = false
                    }
                }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) { Text(t("grp.ipsAdd")) }
            }

            Spacer(Modifier.height(12.dp))
            Button(onClick = {
                if (members.isEmpty()) {
                    Toast.makeText(ctx, t("grp.needOne"), Toast.LENGTH_SHORT).show()
                } else {
                    onSave(initial.copy(name = name.trim().ifEmpty { t("grp.defaultName") }, strategy = strategy, members = members))
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.save")) }
        }
    }
}
