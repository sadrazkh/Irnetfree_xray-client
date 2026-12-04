package com.irnetfree.vpn.ui

import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.VpnState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/* + WARP (plan 05, the MainActivity.kt split, step 11). */

/**
 * WARP: a WARP device registered with Cloudflare from the phone — straight
 * out, or through the running tunnel's own SOCKS port — one account or
 * several from a list of WARP+ keys, or an existing account imported; on
 * WireGuard (the default: the exit of a chain over a config of the user's, or
 * dialled from here) or on MASQUE (one server per HTTP version).
 * Warp.addWarpOnce, the desktop's «+ WARP» window (warp-wg/design.md §8).
 * The work runs in AppWork's scope, so a sheet closed mid-way still saves
 * what Cloudflare already made.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun WarpSheet(store: Store, onDismiss: () -> Unit, done: () -> Unit) {
    val ctx = LocalContext.current
    var kind by remember { mutableStateOf(Warp.KIND_WIREGUARD) }
    var mode by remember { mutableStateOf("new") }
    var via by remember { mutableStateOf("direct") }
    var count by remember { mutableStateOf("1") }
    var keysText by remember { mutableStateOf("") }
    var importText by remember { mutableStateOf("") }
    // WireGuard: chained over a config of mine (the default), or dialled from here.
    // The chain it makes is the chains extension's: without it, dialled from here.
    val chainsOn = store.moduleOn(Modules.CHAINS)
    val hops = remember { warpHopOptions(store) }
    var use by remember { mutableStateOf(if (chainsOn) "chain" else "direct") }
    var chainWith by remember { mutableStateOf(defaultWarpHop(store, hops)) }
    var wgEndpoint by remember { mutableStateOf("auto") }
    var wgAddress by remember { mutableStateOf("") }
    var wgAntiDpi by remember { mutableStateOf(true) }
    // MASQUE
    var http by remember { mutableStateOf("both") }
    var endpoint by remember { mutableStateOf("auto") }
    var address by remember { mutableStateOf("") }
    var cover by remember { mutableStateOf("") }
    var antiDpi by remember { mutableStateOf(true) }
    var running by remember { mutableStateOf(false) }
    val progress = remember { mutableStateListOf<String>() }
    var error by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<Warp.AddResult?>(null) }
    val connState by VpnState.state.collectAsState()
    val connected = connState == ConnState.CONNECTED
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Text(t("warp.title"), color = TXT, fontWeight = FontWeight.Bold)
            val res = result
            if (res != null && res.ok) {
                WarpDone(res, kind, done)
            } else {
                Text(
                    if (kind == Warp.KIND_WIREGUARD) t("warp.ledeWg")
                    else t("warp.ledeMasque"),
                    color = MUTED, fontSize = 11.sp
                )
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(kind == Warp.KIND_WIREGUARD, { kind = Warp.KIND_WIREGUARD; error = "" }, { Text(t("warp.kindWg")) })
                    FilterChip(kind == Warp.KIND_MASQUE, { kind = Warp.KIND_MASQUE; error = "" }, { Text("MASQUE") })
                }

                Text(t("warp.step1"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 12.dp, bottom = 2.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(mode == "new", { mode = "new" }, { Text(t("warp.wayNew")) })
                    FilterChip(mode == "import", { mode = "import" }, { Text(t("warp.wayImport")) })
                }
                if (mode == "new") {
                    Text(t("warp.signUp"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(via == "direct", { via = "direct" }, { Text(t("warp.direct")) })
                        FilterChip(via == "proxy", { via = "proxy" }, { Text(t("warp.routeProxy")) })
                    }
                    Text(
                        if (via == "proxy") t("warp.routeProxyHint")
                        else t("warp.routeDirectHint"),
                        color = MUTED, fontSize = 11.sp
                    )
                    if (via == "proxy" && !connected) Text(t("warp.connectFirst"), color = AMBER, fontSize = 11.sp)
                    OutlinedTextField(
                        count, { v: String -> count = v.filter { c: Char -> c.isDigit() }.take(2); error = "" },
                        Modifier.fillMaxWidth().padding(vertical = 3.dp), label = { Text(tf("warp.accounts", "max" to Warp.MAX_ACCOUNTS)) }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), colors = tfColors()
                    )
                    OutlinedTextField(
                        keysText, { v: String -> keysText = v; error = "" }, Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        label = { Text(t("warp.keys")) },
                        placeholder = { Text("xxxxxxxx-xxxxxxxx-xxxxxxxx", fontSize = 12.sp) },
                        textStyle = TextStyle(fontFamily = MONO, fontSize = 12.sp, color = TXT),
                        minLines = 2, maxLines = 10, shape = RoundedCornerShape(10.dp), colors = tfColors()
                    )
                    // read back as it is typed: how many accounts, how many with WARP+ — a bad key named by its number, never shown
                    val readBack = warpReadBack(keysText, count.toIntOrNull() ?: 1)
                    Text(readBack.second, color = if (readBack.first) TXT2 else AMBER, fontSize = 12.sp)
                    Text(t("warp.keysHint"),
                        color = MUTED, fontSize = 11.sp)
                    Text(t("warp.tos"), color = MUTED, fontSize = 11.sp)
                } else {
                    OutlinedTextField(
                        importText, { v: String -> importText = v; error = "" }, Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        placeholder = {
                            Text(if (kind == Warp.KIND_WIREGUARD) t("warp.importWg")
                                 else t("warp.importMasque"), fontSize = 12.sp)
                        },
                        textStyle = TextStyle(fontFamily = MONO, fontSize = 11.sp, color = TXT),
                        minLines = 4, maxLines = 10, shape = RoundedCornerShape(10.dp), colors = tfColors()
                    )
                    OutlinedButton(onClick = {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        val clip = cm.primaryClip?.takeIf { c: android.content.ClipData -> c.itemCount > 0 }?.getItemAt(0)?.coerceToText(ctx)?.toString()
                        if (!clip.isNullOrBlank()) importText = clip else Toast.makeText(ctx, t("imp.clipEmpty"), Toast.LENGTH_SHORT).show()
                    }, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Filled.ContentPaste, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t("btn.paste")) }
                }

                Text(t("warp.step2"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 12.dp, bottom = 2.dp))
                if (kind == Warp.KIND_WIREGUARD) {
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (chainsOn) FilterChip(use == "chain", { use = "chain"; error = "" }, { Text(t("warp.useChain")) })
                        FilterChip(use == "direct", { use = "direct"; error = "" }, { Text(t("warp.direct")) })
                    }
                    if (!chainsOn) Text(tf("mod.warpChain", "name" to t(Modules.nameKey(Modules.CHAINS))), color = MUTED, fontSize = 11.sp)
                    if (use == "chain") {
                        if (hops.isEmpty()) {
                            Text(t("warp.noHop"), color = AMBER, fontSize = 11.sp)
                        } else {
                            DropPick(t("warp.pickHop"), hops, chainWith) { v: String -> chainWith = v; error = "" }
                        }
                        Text(t("warp.chainHint"),
                            color = MUTED, fontSize = 11.sp)
                    } else {
                        Text(t("warp.endpoint"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(wgEndpoint == "auto", { wgEndpoint = "auto" }, { Text(t("warp.epAuto")) })
                            FilterChip(wgEndpoint == "v6", { wgEndpoint = "v6" }, { Text("IPv6") })
                            FilterChip(wgEndpoint == "custom", { wgEndpoint = "custom" }, { Text(t("warp.epCustom")) })
                        }
                        if (wgEndpoint == "custom") Fld(tf("warp.wgIp", "port" to Warp.WG_PORT), wgAddress) { wgAddress = it }
                        SwitchRow(t("warp.antiDpiWg"), wgAntiDpi) { wgAntiDpi = it }
                    }
                } else {
                    Text(t("warp.http"), color = MUTED, fontSize = 11.sp)
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(http == "both", { http = "both" }, { Text(t("warp.httpBoth")) })
                        FilterChip(http == "h3", { http = "h3" }, { Text("HTTP/3") })
                        FilterChip(http == "h2", { http = "h2" }, { Text("HTTP/2") })
                    }
                    Text(t("warp.httpBothHint"), color = MUTED, fontSize = 11.sp)
                    Text(t("warp.endpoint"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(endpoint == "auto", { endpoint = "auto" }, { Text(t("warp.epAuto")) })
                        FilterChip(endpoint == "v6", { endpoint = "v6" }, { Text("IPv6") })
                        FilterChip(endpoint == "custom", { endpoint = "custom" }, { Text(t("warp.epCustom")) })
                    }
                    if (endpoint == "custom") Fld(t("warp.address"), address) { address = it }
                    Fld(t("warp.cover"), cover) { cover = it }
                    Text(t("warp.coverHint"), color = MUTED, fontSize = 11.sp)
                    SwitchRow(t("warp.antiDpi"), antiDpi) { antiDpi = it }
                }

                if (progress.isNotEmpty()) {
                    Spacer(Modifier.height(6.dp))
                    for (line in progress) Text(line, color = MUTED, fontSize = 10.sp, fontFamily = MONO)
                }
                if (error.isNotEmpty()) Text(error, color = BAD, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
                Spacer(Modifier.height(10.dp))
                Button(enabled = !running, onClick = {
                    running = true; error = ""; progress.clear()
                    val keys = keysText.split(Regex("\\r?\\n")).map { l: String -> l.trim() }.filter { l: String -> l.isNotEmpty() }
                    val args = Warp.AddArgs(
                        kind = kind, mode = mode, via = via, importText = importText,
                        count = (count.toIntOrNull() ?: 1).coerceIn(1, Warp.MAX_ACCOUNTS), licenses = keys,
                        options = Warp.Options(http = http, endpoint = endpoint, address = address, cover = cover, antiDpi = antiDpi),
                        wg = Warp.WgOptions(use = use, chainWith = chainWith, endpoint = wgEndpoint, address = wgAddress, antiDpi = wgAntiDpi))
                    // the tunnel's own SOCKS port, the one it really runs on (SubFetch's choice)
                    val port = LocalProxyAuth.activePort ?: store.settings.socksPort
                    // what there is now (names, hops), read here on the main thread
                    val serversNow = store.servers.toList()
                    val chainsNow = store.chains.toList()
                    AppWork.scope.launch {
                        val r = withContext(Dispatchers.IO) {
                            Warp.addWarpOnce(args, Warp.Deps(
                                connected = { VpnState.state.value == ConnState.CONNECTED },
                                socksPort = { port },
                                getServers = { serversNow },
                                getChains = { chainsNow },
                                log = { line: String, _: String ->
                                    VpnState.addLog(line)
                                    AppWork.scope.launch { progress.add(line) }
                                }))
                        }
                        if (r.ok) {
                            store.addServers(r.added, select = null); AppWork.saveServers(store)
                            if (r.addedChains.isNotEmpty()) { store.chains.addAll(r.addedChains); store.saveChains() }
                            // nothing chosen yet: the first chain made (WARP through my config), else the first server
                            val pick: String? = r.addedChains.firstOrNull()?.let { c: ChainConfig -> "chain:" + c.id } ?: r.added.firstOrNull()?.id
                            if (store.selection.isEmpty() && pick != null) store.saveSelection(pick)
                            AppWork.touch()
                            val st = r.stopped
                            val note = if (st != null) " — " + tf("warp.stoppedAfter", "made" to st.made, "wanted" to st.wanted) else ""
                            AppWork.snack(tf("warp.addedSnack", "names" to r.added.joinToString(t("sep.list")) { s: ServerConfig -> s.name }) + note)
                        } else {
                            error = Warp.messageFor(r.code, r.detail, Words.SHOWN)
                        }
                        result = r
                        running = false
                    }
                }, modifier = Modifier.fillMaxWidth()) {
                    if (running) CircularProgressIndicator(color = ON_PRIMARY, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    else Text(if (mode == "import") t("warp.import") else t("warp.create"))
                }
            }
        }
    }
}

/**
 * Warp.licenseReadBack in the app's language: (ok, the line). A bad key keeps
 * Warp.kt's words (it names the key by its number); a good list is counted the
 * same way (one key on every account, several one each, the rest free).
 */
private fun warpReadBack(keysText: String, count: Int): Pair<Boolean, String> {
    val rb = Warp.licenseReadBack(keysText, count)
    if (!rb.ok) return Pair(false, rb.text)
    val keys = keysText.split(Regex("\\r?\\n")).count { l: String -> l.isNotBlank() }
    val n = minOf(Warp.MAX_ACCOUNTS, maxOf(1, count, keys))
    val plus = if (keys == 1) n else minOf(keys, n)
    val free = n - plus
    val parts = ArrayList<String>()
    if (plus > 0) parts.add(tf("warp.rbPlus", "n" to plus))
    if (free > 0) parts.add(tf("warp.rbFree", "n" to free))
    return Pair(true, tf("warp.rb", "n" to n, "parts" to parts.joinToString(t("sep.list"))))
}

/** The WARP sheet's answer: a batch stopped part-way, one box per account, and what to do next. */
@Composable private fun WarpDone(res: Warp.AddResult, kind: String, done: () -> Unit) {
    Text(t("warp.added"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp, bottom = 4.dp))
    val st = res.stopped
    if (st != null) {
        Text(tf("warp.madeOf", "made" to st.made, "wanted" to st.wanted) + " — " + Warp.messageFor(st.code, st.detail, Words.SHOWN), color = AMBER, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
    }
    val byId = res.added.associateBy { s: ServerConfig -> s.id }
    for (acct in res.accounts) {
        WarpAccountBox(acct.name, acct.info, acct.serverIds.mapNotNull { id: String -> byId[id] }, acct.chainName, acct.warnings)
    }
    val hint = when {
        res.addedChains.isNotEmpty() -> t("warp.doneChain")
        kind == Warp.KIND_WIREGUARD -> t("warp.doneOne")
        else -> t("warp.doneMasque")
    }
    Text(hint, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 8.dp))
    Spacer(Modifier.height(10.dp))
    Button(onClick = done, modifier = Modifier.fillMaxWidth()) { Text(t("warp.see")) }
}

/**
 * One WARP account as Cloudflare told it (Warp.accountLines — the desktop's
 * account box): its name, its servers, its type, how the WARP+ key went,
 * premium_data / quota / usage under Cloudflare's own names, the devices on
 * it, its chain and its warnings. In the sheet's answer and in the editor.
 */
@Composable internal fun WarpAccountBox(name: String, info: Warp.AccountInfo, servers: List<ServerConfig>, chainName: String?, warnings: List<Warp.Warning>) {
    Column(Modifier.fillMaxWidth().padding(top = 8.dp).border(1.dp, STROKE, RoundedCornerShape(10.dp)).padding(10.dp)) {
        if (name.isNotEmpty()) Text(name, color = TXT, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        for (s in servers) Text("• ${s.name} — ${s.address}:${s.port}", color = TXT2, fontSize = 12.sp, fontFamily = MONO)
        for (line in Warp.accountLines(info, words = Words.SHOWN)) Text(line, color = MUTED, fontSize = 11.sp)
        if (!info.imported && info.checkedAt.isNotEmpty()) {
            Text(tf("warp.asOf", "when" to info.checkedAt.replace('T', ' ').take(16) + " UTC"), color = MUTED, fontSize = 10.sp)
        }
        if (chainName != null) Text("⛓ $chainName", color = PRIMARY, fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
        for (w in warnings) Text("⚠ " + Warp.warningText(w, Words.SHOWN), color = AMBER, fontSize = 11.sp, modifier = Modifier.padding(top = 2.dp))
    }
}
