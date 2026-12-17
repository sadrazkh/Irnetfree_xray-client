package com.irnetfree.vpn.ui

import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/* Adding configs: a link, a QR code, WireGuard, a proxy, what another app sent (plan 05, the MainActivity.kt split, step 11). */

/** Shared add-config flow (paste / QR / manual) usable from Home and Servers. */
@Composable
internal fun AddConfigSheets(store: Store, sheet: String?, setSheet: (String?) -> Unit) {
    val ctx = LocalContext.current
    var importText by remember { mutableStateOf("") }
    // An irnetfree://routing/ link (a profile or a chain, RouteShare) waiting
    // for its preview. (A whole-tree rebuild used to take it away.)
    var routeLink by remember { mutableStateOf<String?>(null) }
    // The fetch runs in AppWork: the rebuild that showed the new subscription
    // used to cancel its own fetch, so a first run imported nothing.
    // [name]: what an irnetfree://import?url=…&name=… link called it; else its URL's host (never the URL's start: the token)
    fun addSubAndFetch(url: String, name: String = "") {
        val sub = Subscription(newId("sub"), name.trim().ifEmpty { Subscriptions.defaultName(url) }, url.trim())
        store.subs.add(sub); store.saveSubs()
        AppWork.snack(t("imp.fetchingSub"))
        AppWork.refreshSub(ctx, store, sub.id, announce = true)
    }
    // Auto-detect: http(s) lines -> subscriptions (fetched); the rest -> config(s).
    // An HTTP proxy link (`http://user@host:port#name`) is a config, not a
    // subscription URL — renderer/app.js isSubUrl.
    fun addParsed(parsed: List<ServerConfig>, errs: List<String>, quiet: Boolean) {
        // nothing selected: the list's first server, as before (an empty list's first is the first added)
        store.addServers(parsed, if (parsed.isEmpty()) null else (store.servers.firstOrNull() ?: parsed.first()).id)
        AppWork.saveServers(store)
        if (quiet) return
        // nothing came of it: say why (a Clash YAML, an unsupported sing-box type…), not "0 added"
        if (parsed.isEmpty() && errs.isNotEmpty()) AppWork.snack(t("imp.nothingAdded") + " — " + errs.first())
        else AppWork.snack(tf("imp.added", "n" to parsed.size) + if (errs.isNotEmpty()) " · " + tf("imp.notRecognised", "n" to errs.size) else "")
    }
    // touch(), from AppWork's side: the sheet that started the parse may be gone, the screens that observe the store are not
    fun parseAndAdd(text: String, quiet: Boolean) {
        AppWork.parseLinks(text) { parsed: List<ServerConfig>, errs: List<String> ->
            addParsed(parsed, errs, quiet)
            AppWork.touch()
        }
    }
    fun smartImport(text: String) {
        // A whole JSON config (one, an array, several) is one text, not lines
        // that might be subscription URLs (LinkParser.parseMany → JsonImport).
        if (JsonImport.looksLikeJson(text)) {
            parseAndAdd(text, quiet = false)
            return
        }
        val lines = text.split(Regex("\\r?\\n")).map { it.trim() }.filter { it.isNotEmpty() }
        val isUrl = { s: String -> LinkParser.isSubUrl(s) }
        val urls = lines.filter(isUrl)
        val rest = lines.filterNot(isUrl).joinToString("\n")
        urls.forEach { addSubAndFetch(it) }
        if (rest.isNotBlank()) {
            parseAndAdd(rest, quiet = urls.isNotEmpty())
            return
        }
        if (urls.isEmpty()) AppWork.snack(t("imp.nothingRecognised"))
        AppWork.touch()
    }
    val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { res ->
        val t = res.contents
        if (!t.isNullOrBlank()) {
            if (RouteShare.looksLikeShare(t)) { routeLink = t.trim(); setSheet(null) }
            else { smartImport(t); setSheet(null) }
        }
    }
    fun launchQr() = qrLauncher.launch(ScanOptions().setOrientationLocked(false).setBeepEnabled(false).setPrompt(t("imp.qrPrompt")))
    fun pasteClip() {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(ctx)?.toString()
        if (!clip.isNullOrBlank()) importText = clip else Toast.makeText(ctx, t("imp.clipEmpty"), Toast.LENGTH_SHORT).show()
    }
    LaunchedEffect(sheet) {
        if (sheet == "scan") { setSheet(null); launchQr() }
    }
    when (sheet) {
        "import" -> AddLinkSheet(importText, { importText = it }, { pasteClip() }, { launchQr() }, { setSheet(null) }) {
            // An empty Add used to close the sheet as if something had been added.
            if (importText.isBlank()) Toast.makeText(ctx, t("imp.pasteFirst"), Toast.LENGTH_SHORT).show()
            else if (RouteShare.looksLikeShare(importText)) { routeLink = importText.trim(); importText = ""; setSheet(null) }
            else { smartImport(importText); importText = ""; setSheet(null) }
        }
        "wg" -> WgSheet(store, { setSheet(null) }) { setSheet(null); AppWork.touch() }
        // the warp extension's (Modules.kt): its menu row is not there either while it is not installed
        "warp" -> { if (store.moduleOn(Modules.WARP)) WarpSheet(store, { setSheet(null) }) { setSheet(null); AppWork.touch() } }
        "proxy" -> ProxySheet(store, { setSheet(null) }) { setSheet(null); AppWork.touch() }
        "manual" -> NewServerSheet(store, { setSheet(null) }) { setSheet(null); AppWork.touch() }
        else -> {}
    }
    // the import itself moves AppWork.storeRev, which the screens observe: no rebuild needed
    routeLink?.let { t: String -> RouteImportDialog(store, t) { routeLink = null } }
    // A link the app was opened with, or a text shared to it (AppWork.external):
    // asked about first — what it is, Add or Cancel — and never connected. A
    // routing link has the preview above, which is its own confirmation. Taken
    // out of AppWork before anything is written, so a recreate does not ask again.
    val external by AppWork.external.collectAsState()
    val ext = external
    if (ext != null) {
        if (ext.isEmpty()) LaunchedEffect(ext) { AppWork.external.value = null; AppWork.snack(t("ext.nothing")) }
        else if (ext.size == 1 && ext[0].kind == DeepLink.ROUTING) LaunchedEffect(ext) { AppWork.external.value = null; routeLink = ext[0].text }
        else ExternalImportDialog(ext, onCancel = { AppWork.external.value = null }) {
            AppWork.external.value = null
            // a subscription the link named keeps that name; the rest goes the way a paste does
            val named = ext.filter { i: DeepLink.Item -> i.kind == DeepLink.SUB && i.name.isNotEmpty() }
            named.forEach { i: DeepLink.Item -> addSubAndFetch(i.text, i.name) }
            val rest = ext.filter { i: DeepLink.Item -> i.name.isEmpty() || i.kind != DeepLink.SUB }
            if (rest.isNotEmpty()) smartImport(rest.joinToString("\n") { i: DeepLink.Item -> i.text }) else AppWork.touch()
        }
    }
}

/**
 * "Add to IRNetFree?" for what a link or a share brought (DeepLink): a
 * subscription by its host — never its path, which is the secret — and configs
 * by their count; and that nothing connects by itself. External input never
 * writes without this.
 */
@Composable private fun ExternalImportDialog(items: List<DeepLink.Item>, onCancel: () -> Unit, onAdd: () -> Unit) {
    val subs = items.filter { i: DeepLink.Item -> i.kind == DeepLink.SUB }
    val configs = items.count { i: DeepLink.Item -> i.kind == DeepLink.CONFIG }
    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = CARD,
        title = { Text(t("ext.title"), color = TXT, fontSize = 16.sp) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                subs.forEach { s: DeepLink.Item ->
                    Text(
                        if (s.name.isEmpty()) tf("ext.sub", "host" to s.host) else tf("ext.subNamed", "host" to s.host, "name" to s.name),
                        color = TXT, fontSize = 13.sp
                    )
                }
                if (configs > 0) Text(tf("ext.configs", "n" to configs), color = TXT, fontSize = 13.sp)
                Spacer(Modifier.height(8.dp))
                Text(t("ext.note"), color = MUTED, fontSize = 11.sp)
            }
        },
        confirmButton = { TextButton(onClick = onAdd) { Text(t("btn.add"), color = PRIMARY) } },
        dismissButton = { TextButton(onClick = onCancel) { Text(t("btn.cancel"), color = MUTED) } }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun AddLinkSheet(value: String, onValue: (String) -> Unit, onPaste: () -> Unit, onScan: () -> Unit, onDismiss: () -> Unit, onSubmit: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().imePadding().padding(16.dp).padding(bottom = 16.dp)) {
            Text(t("imp.title"), color = TXT, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            Text(t("imp.hint"), color = MUTED, fontSize = 11.sp)
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(value, onValue, Modifier.fillMaxWidth(), placeholder = { Text(t("imp.placeholder"), fontSize = 12.sp) }, minLines = 3, maxLines = 8, shape = RoundedCornerShape(14.dp), colors = tfColors())
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onPaste, modifier = Modifier.weight(1f)) { Icon(Icons.Filled.ContentPaste, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t("btn.paste")) }
                OutlinedButton(onClick = onScan, modifier = Modifier.weight(1f)) { Icon(Icons.Filled.QrCodeScanner, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t("btn.scanQr")) }
            }
            Spacer(Modifier.height(10.dp)); Button(onClick = onSubmit, modifier = Modifier.fillMaxWidth()) { Text(t("btn.add")) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun WgSheet(store: Store, onDismiss: () -> Unit, done: () -> Unit) {
    val ctx = LocalContext.current
    var name by remember { mutableStateOf("") }; var ep by remember { mutableStateOf("") }; var priv by remember { mutableStateOf("") }; var pub by remember { mutableStateOf("") }
    var addr by remember { mutableStateOf("") }; var allowed by remember { mutableStateOf("0.0.0.0/0, ::/0") }; var psk by remember { mutableStateOf("") }; var mtu by remember { mutableStateOf("1420") }; var reserved by remember { mutableStateOf("") }
    var dnsLine by remember { mutableStateOf("") }
    val wgSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = wgSheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Text(t("wg.title"), color = TXT, fontWeight = FontWeight.Bold)
            Fld(t("f.name"), name) { name = it }; Fld(t("f.endpoint"), ep) { ep = it }; Fld(t("f.privKey"), priv) { priv = it }; Fld(t("f.peerPub"), pub) { pub = it }
            Fld(t("f.wgAddr"), addr) { addr = it }; Fld(t("f.allowed"), allowed) { allowed = it }; Fld(t("f.pskOpt"), psk) { psk = it }; Fld("MTU", mtu) { mtu = it }; Fld(t("f.reservedOpt"), reserved) { reserved = it }
            Fld(t("wg.dnsLine"), dnsLine) { dnsLine = it }
            Text(t("wg.dnsHint"), color = MUTED, fontSize = 11.sp)
            Spacer(Modifier.height(10.dp))
            Button(onClick = {
                if (ep.isNotBlank() && priv.isNotBlank() && pub.isNotBlank()) { val s = LinkParser.makeWireguardServer(name, ep, priv, pub, addr, allowed, psk, mtu, reserved, dnsLine); AppWork.addServers(store, listOf(s)); done() }
                else Toast.makeText(ctx, t("wg.missing"), Toast.LENGTH_SHORT).show()
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.add")) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun ProxySheet(store: Store, onDismiss: () -> Unit, done: () -> Unit) {
    val ctx = LocalContext.current
    var type by remember { mutableStateOf("socks") }; var name by remember { mutableStateOf("") }; var host by remember { mutableStateOf("") }; var port by remember { mutableStateOf("") }; var user by remember { mutableStateOf("") }; var pass by remember { mutableStateOf("") }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 16.dp)) {
            Text(t("proxy.title"), color = TXT, fontWeight = FontWeight.Bold)
            Row(Modifier.padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) { FilterChip(type == "socks", { type = "socks" }, { Text("SOCKS5") }); FilterChip(type == "http", { type = "http" }, { Text("HTTP") }) }
            Fld(t("f.name"), name) { name = it }; Fld(t("f.host"), host) { host = it }; Fld(t("f.port"), port) { port = it }; Fld(t("f.userOpt"), user) { user = it }; Fld(t("f.passOpt"), pass) { pass = it }
            Spacer(Modifier.height(10.dp))
            Button(onClick = {
                // a mistyped port ("8o80") became 1080 without a word, and 70000 was saved for the core to refuse
                val p = port.trim().toIntOrNull()
                when {
                    host.isBlank() || port.isBlank() -> Toast.makeText(ctx, t("proxy.missing"), Toast.LENGTH_SHORT).show()
                    p == null || p !in 1..65535 -> Toast.makeText(ctx, t("proxy.badPort"), Toast.LENGTH_SHORT).show()
                    else -> { val s = LinkParser.makeProxyServer(type, name, host.trim(), p, user, pass); AppWork.addServers(store, listOf(s)); done() }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.add")) }
        }
    }
}
