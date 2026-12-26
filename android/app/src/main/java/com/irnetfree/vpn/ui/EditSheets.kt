package com.irnetfree.vpn.ui

import android.widget.Toast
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import org.json.JSONObject

/* Editing a config: its JSON, and the editor's simple view (plan 05, the MainActivity.kt split, step 11). */

/**
 * A JSON server's edit sheet (the desktop's JSON edit view): its name, its
 * mode as a note — raw runs on the desktop in proxy mode; Android's VPN is
 * always a TUN, so here the full form runs whatever the mode, which is kept as
 * stored — the config itself as text, checked on Save, which re-derives the
 * main outbound and helpers from it; Copy JSON; and what the config holds that
 * the app does not use. No link fields: the JSON stays the one source.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun EditJsonSheet(server: ServerConfig, onDismiss: () -> Unit, onSave: (ServerConfig) -> Unit) {
    val ctx = LocalContext.current
    var name by remember(server.id) { mutableStateOf(server.name) }
    val mode = server.jsonMode
    // what the sheet opened with: a field left as it was takes the record as it is NOW at Save — a
    // subscription refresh meanwhile replaced the config, and Save wrote the old one back over it
    val openedName = remember(server.id) { server.name }
    val openedText = remember(server.id) { server.json?.let { c: JSONObject -> JsonText.pretty(c) } ?: "" }
    var text by remember(server.id) { mutableStateOf(openedText) }
    var error by remember(server.id) { mutableStateOf("") }
    val info = server.jsonInfo
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Text(tf("json.title", "proto" to badge(server.protocol)), color = TXT, fontWeight = FontWeight.Bold)
            Fld(t("f.name"), name) { name = it }
            // The mode is a note here, not a switch: it is kept as stored, so a backup round-trips.
            Text(if (mode == JsonImport.MODE_RAW) t("json.modeRaw") else t("json.modeFull"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
            Text(t("json.rawNote"), color = MUTED, fontSize = 11.sp)
            Text(t("json.config"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp))
            // JSON reads left to right in either language
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                OutlinedTextField(
                    text, { v: String -> text = v; error = "" }, Modifier.fillMaxWidth(),
                    textStyle = TextStyle(fontFamily = MONO, fontSize = 11.sp, color = TXT),
                    minLines = 8, maxLines = 18, shape = RoundedCornerShape(10.dp), colors = tfColors()
                )
            }
            Spacer(Modifier.height(6.dp))
            OutlinedButton(onClick = { copyConfigText(ctx, text) }, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Filled.ContentCopy, null, Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)); Text(t("btn.copyJson"))
            }
            // the full form is what runs here, raw or not: what it leaves out is always worth saying
            if (info != null) {
                Text(t("json.notUsed"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                Text(tf("json.rules", "n" to info.rules.size), color = TXT2, fontSize = 11.sp)
                // the record's neutral tokens (`*`, `balancer:<tag>`, "") in words
                info.rules.forEach { r: JsonRule ->
                    LtrBlock { Text("   ${JsonImport.matchInWords(r.match)} → ${JsonImport.targetInWords(r.to)}", color = MUTED, fontSize = 11.sp, fontFamily = MONO) }
                }
                if (info.dns) Text(t("json.dns"), color = TXT2, fontSize = 11.sp)
                if (info.balancers > 0) Text(tf("json.balancers", "n" to info.balancers), color = TXT2, fontSize = 11.sp)
                if (info.observatory) Text(t("json.observatory"), color = TXT2, fontSize = 11.sp)
            }
            if (error.isNotEmpty()) Text(error, color = BAD, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
            Spacer(Modifier.height(10.dp))
            Button(onClick = {
                // a config that no longer parses, or has no proxy outbound, is refused with the reason
                try {
                    val nowText = if (text == openedText) (server.json?.let { c: JSONObject -> JsonText.pretty(c) } ?: text) else text
                    val nowName = if (name == openedName) server.name else name
                    onSave(JsonImport.applyEdits(server, nowName, mode, nowText))
                } catch (e: Exception) {
                    error = tf("json.notSaved", "why" to (e.message ?: t("json.invalid")))
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.save")) }
        }
    }
}

/**
 * A server's edit sheet, Simple or Pro. The anti-DPI inputs and the ECH
 * outbound are the installed extensions' (Store.modules, Modules.fieldModule)
 * and are not shown without them; a value the server already has is kept as it
 * is. [store]: those, and the dialMode card's own names and values.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun EditConfigSheet(server: ServerConfig, store: Store, onDismiss: () -> Unit, onSave: (ServerConfig) -> Unit) {
    val mods: Map<String, Boolean> = store.modules
    val antiDpiOn = Modules.isOn(mods, Modules.ANTI_DPI)
    val f = remember(server.id) { ServerEditor.read(server) }
    var name by remember { mutableStateOf(f.name) }; var address by remember { mutableStateOf(f.address) }; var port by remember { mutableStateOf(f.port) }
    var cred by remember { mutableStateOf(f.cred) }; var network by remember { mutableStateOf(f.network) }; var security by remember { mutableStateOf(f.security) }
    var sni by remember { mutableStateOf(f.sni) }; var host by remember { mutableStateOf(f.host) }; var path by remember { mutableStateOf(f.path) }; var fp by remember { mutableStateOf(f.fp) }
    var pbk by remember { mutableStateOf(f.pbk) }; var sid by remember { mutableStateOf(f.sid) }; var allowInsecure by remember { mutableStateOf(f.allowInsecure) }; var method by remember { mutableStateOf(f.method) }
    var pUser by remember { mutableStateOf(f.proxyUser) }; var pPass by remember { mutableStateOf(f.proxyPass) }
    var wgPub by remember { mutableStateOf(f.wgPub) }; var wgAddr by remember { mutableStateOf(f.wgAddr) }; var wgPsk by remember { mutableStateOf(f.wgPsk) }
    var wgMtu by remember { mutableStateOf(f.wgMtu) }; var wgReserved by remember { mutableStateOf(f.wgReserved) }; var wgAllowed by remember { mutableStateOf(f.wgAllowed) }
    var wgDns by remember { mutableStateOf(f.wgDns) }
    var fragment by remember { mutableStateOf(f.fragment) }
    val noisePresetKeys = listOf("random", "faketls", "fakehello")
    var noisePreset by remember { mutableStateOf(when {
        f.noise.isBlank() -> "off"
        f.noise.lowercase() in noisePresetKeys -> if (f.noise.lowercase() == "fakehello") "faketls" else f.noise.lowercase()
        else -> "custom"
    }) }
    var noiseCustom by remember { mutableStateOf(if (noisePreset == "custom") f.noise else "") }
    val effectiveNoise = when (noisePreset) { "off" -> ""; "custom" -> noiseCustom.trim(); else -> noisePreset }
    var cipherSuites by remember { mutableStateOf(f.cipherSuites) }
    var finalMask by remember { mutableStateOf(f.finalMask) }
    var ech by remember { mutableStateOf(f.ech) }; var pcs by remember { mutableStateOf(f.pcs) }
    var vcn by remember { mutableStateOf(f.vcn) }; var pqv by remember { mutableStateOf(f.pqv) }
    // the ECH outbound: the Pro view's field only — the Simple view carries it through untouched
    var echOutbound by remember { mutableStateOf(f.echOutbound) }
    var hy2Obfs by remember { mutableStateOf(f.hy2Obfs) }; var hy2Ports by remember { mutableStateOf(f.hy2Ports) }
    var engine by remember { mutableStateOf(f.engine) }
    var masqueHttp by remember { mutableStateOf(f.masqueHttp) }
    val isStd = server.protocol == "vless" || server.protocol == "vmess" || server.protocol == "trojan"
    val isHy2 = server.protocol == "hysteria2"
    val isMasque = server.protocol == Masque.PROTOCOL
    // TUIC / AnyTLS: sing-box alone runs them (EngineChoice.isSingboxOnly) — no core to pick, no Xray anti-DPI
    val isSbOnly = EngineChoice.isSingboxOnly(server)
    // the full editor (ServerFields): the table's fields this sheet has no input of
    // its own for (flow, Encryption, …), and the Pro view over one draft
    val ctx = LocalContext.current
    val pro = remember(server.id) { mutableStateMapOf<String, String>().apply { putAll(f.pro) } }
    val encOn = remember(server.id) { mutableStateOf((f.pro["encryption"] ?: "none").let { e: String -> e.isNotBlank() && e != "none" }) }
    var proView by remember { mutableStateOf(EditView.pro) }
    // filled when the Pro view opens — here too, when the sheet opens in it (EditView): its fields came up empty before
    val draft = remember(server.id) { mutableStateMapOf<String, String>().apply { if (proView) putAll(ServerEditor.toDraft(server.protocol, f)) } }
    val tab = remember(server.id) { mutableStateOf("protocol") }
    /** The Simple view's inputs, as a save sends them. */
    fun simpleFields(): ServerEditor.Fields = ServerEditor.Fields(
        name = name, address = address, port = port, cred = cred, network = network, security = security,
        sni = sni, host = host, path = path, fp = fp, pbk = pbk, sid = sid, allowInsecure = allowInsecure, alpn = f.alpn,
        method = method, proxyUser = pUser, proxyPass = pPass,
        wgPub = wgPub, wgAddr = wgAddr, wgPsk = wgPsk, wgMtu = wgMtu, wgReserved = wgReserved, wgAllowed = wgAllowed, wgDns = wgDns,
        fragment = fragment, noise = effectiveNoise, cipherSuites = cipherSuites, finalMask = finalMask,
        ech = ech, pcs = pcs, vcn = vcn, pqv = pqv, echOutbound = echOutbound, hy2Obfs = hy2Obfs, hy2Ports = hy2Ports,
        engine = engine, spx = f.spx, xmode = f.xmode, seed = f.seed, headerType = f.headerType, xhttpExtra = f.xhttpExtra,
        tcpHeader = f.tcpHeader, hy2Hop = f.hy2Hop, hy2Up = f.hy2Up, hy2Down = f.hy2Down, plugin = f.plugin,
        masqueHttp = masqueHttp, pro = HashMap(pro))
    /** The Pro view's draft, back into the Simple view's inputs. */
    fun loadSimple(nf: ServerEditor.Fields) {
        name = nf.name; address = nf.address; port = nf.port; cred = nf.cred; network = nf.network; security = nf.security
        sni = nf.sni; host = nf.host; path = nf.path; fp = nf.fp; pbk = nf.pbk; sid = nf.sid; allowInsecure = nf.allowInsecure; method = nf.method
        pUser = nf.proxyUser; pPass = nf.proxyPass; wgPub = nf.wgPub; wgAddr = nf.wgAddr; wgPsk = nf.wgPsk; wgMtu = nf.wgMtu
        wgReserved = nf.wgReserved; wgAllowed = nf.wgAllowed; wgDns = nf.wgDns; fragment = nf.fragment
        cipherSuites = nf.cipherSuites; finalMask = nf.finalMask; ech = nf.ech; pcs = nf.pcs; vcn = nf.vcn; pqv = nf.pqv; echOutbound = nf.echOutbound
        hy2Obfs = nf.hy2Obfs; hy2Ports = nf.hy2Ports; engine = nf.engine; masqueHttp = nf.masqueHttp
        noisePreset = when { nf.noise.isBlank() -> "off"; nf.noise.lowercase() in noisePresetKeys -> if (nf.noise.lowercase() == "fakehello") "faketls" else nf.noise.lowercase(); else -> "custom" }
        noiseCustom = if (noisePreset == "custom") nf.noise else ""
        pro.clear(); pro.putAll(nf.pro)
        f.spx = nf.spx; f.xmode = nf.xmode; f.seed = nf.seed; f.headerType = nf.headerType
        f.tcpHeader = nf.tcpHeader; f.hy2Hop = nf.hy2Hop; f.hy2Up = nf.hy2Up; f.hy2Down = nf.hy2Down; f.plugin = nf.plugin
    }
    /** What a save of the Pro view's [d] cannot send: said, its tab shown. */
    fun shownProblem(d: Map<String, String>): Boolean {
        val p = ServerEditor.problem(server.protocol, d, false, encOn.value) ?: return false
        Toast.makeText(ctx, ServerEditor.problemText(server.protocol, p, Words.SHOWN), Toast.LENGTH_LONG).show()
        if (proView) tab.value = p.second
        return true
    }
    /** The server these inputs make, over the record as it is now: a refresh while the sheet was open keeps what it changed (ServerEditor.rebase). */
    fun made(nf: ServerEditor.Fields): ServerConfig = ServerEditor.apply(server, ServerEditor.rebase(f, nf, ServerEditor.read(server)))
    // the dialMode card's state, and the server its finder measures: what Save would make, stored nowhere
    val dial = rememberDialModeHost(server.id, store, draft,
        problem = { d: Map<String, String> -> shownProblem(d) },
        record = { d: Map<String, String> -> made(ServerEditor.fromDraft(server.protocol, d, simpleFields())) })

    // Open FULLY expanded: a partially-expanded sheet swallows the drag as a sheet
    // gesture instead of scrolling the content, which made everything below the
    // fold (fingerprint, patterniha…) unreachable — it looked like those fields
    // didn't exist. Fill the height so the inner scroll owns the gesture.
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(tf("ed.title", "proto" to badge(server.protocol)), color = TXT, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                ViewSwitch(proView) { toPro: Boolean ->
                    if (toPro && !proView) { draft.clear(); draft.putAll(ServerEditor.toDraft(server.protocol, simpleFields())) }
                    if (!toPro && proView) loadSimple(ServerEditor.fromDraft(server.protocol, draft, simpleFields()))
                    proView = toPro
                    EditView.pro = toPro
                }
            }
            // a WARP server's account as Cloudflare told it when it was made — read-only
            val warpInfo = server.warp
            if (warpInfo != null) WarpAccountBox(t("warp.acctTitle"), warpInfo, emptyList(), null, emptyList())
            if (proView) ProFields(server.protocol, draft, false, {}, tab, encOn, mods, dial) else {
            Fld(t("f.name"), name) { name = it }; Fld(t("ed.address"), address) { address = it }; Fld(t("f.port"), port) { port = it }
            when (server.protocol) {
                "vless", "vmess" -> Fld(t("ed.uuid"), cred) { cred = it }
                "trojan" -> Fld(t("f.password"), cred) { cred = it }
                "shadowsocks" -> {
                    Fld(t("f.password"), cred) { cred = it }
                    val methods = ServerFields.SS_METHODS.map { m: String -> m to tf("ed.methodOpt", "m" to m) } + (if (method.isNotBlank() && method !in ServerFields.SS_METHODS) listOf(method to tf("ed.methodOpt", "m" to method)) else emptyList())
                    DropPick(t("ed.method"), methods, method) { m: String -> method = m }
                }
                "socks", "http" -> { Fld(t("f.userOpt"), pUser) { pUser = it }; Fld(t("f.passOpt"), pPass) { pPass = it } }
                "wireguard" -> Fld(t("f.privKey"), cred) { cred = it }
                "hysteria2" -> Fld(t("ed.passAuth"), cred) { cred = it }
                // TUIC v5: a UUID and a password (ServerEditor keeps the second in proxyPass)
                "tuic" -> { Fld(t("ed.uuid"), cred) { cred = it }; Fld(t("f.password"), pPass) { pPass = it } }
                "anytls" -> Fld(t("f.password"), cred) { cred = it }
                else -> {}
            }
            // what the sheet lacked (the full editor's table): VLESS flow and Encryption, the VMess cipher
            when (server.protocol) {
                "vless" -> {
                    DropPick(t("ed.flow"), listOf("" to t("ed.flowNone"), "xtls-rprx-vision" to "Flow: xtls-rprx-vision", "xtls-rprx-vision-udp443" to "Flow: xtls-rprx-vision-udp443"), pro["flow"] ?: "") { x: String -> pro["flow"] = x }
                    EncryptionField(pro["encryption"] ?: "none", encOn) { x: String -> pro["encryption"] = x }
                }
                "vmess" -> {
                    DropPick(t("ed.cipher"), listOf("auto", "aes-128-gcm", "chacha20-poly1305", "none", "zero").map { c: String -> c to tf("ed.cipherOpt", "c" to c) }, pro["vmessSecurity"] ?: "auto") { x: String -> pro["vmessSecurity"] = x }
                    Fld(t("ed.alterId"), pro["alterId"] ?: "0") { x: String -> pro["alterId"] = x }
                }
                else -> {}
            }
            if (isHy2) {
                Text(t("ed.tlsQuic"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                Fld(t("ed.sniCert"), sni) { sni = it }
                // QUIC: no first-use pin. Allow insecure without a pin runs on sing-box (EngineChoice.needsInsecureCore).
                SwitchRow(t("ed.insecureHy2"), allowInsecure) { allowInsecure = it }
                Text(t("ed.insecureHy2Hint"), color = MUTED, fontSize = 11.sp)
                Fld(t("ed.obfs"), hy2Obfs) { hy2Obfs = it }
                Fld(t("ed.hops"), hy2Ports) { hy2Ports = it }
                TlsExtraFields(ech, { ech = it }, pcs, { pcs = it }, vcn, { vcn = it })
            }
            if (isSbOnly) {
                if (server.protocol == "tuic") {
                    // TUIC's own knobs — the table's path fields (serverFields.js tuic*, Simple there
                    // too), carried in `pro` like VLESS's flow; "" = sing-box's own default
                    DropPick(t("sf.tuicCongestion"), listOf("" to t("sfo.tuicCongestion._"), "bbr" to "bbr", "cubic" to "cubic", "new_reno" to "new_reno"),
                        pro["tuicCongestion"] ?: "") { x: String -> pro["tuicCongestion"] = x }
                    DropPick(t("sf.tuicUdpRelay"), listOf("" to t("sfo.tuicUdpRelay._"), "native" to "native", "quic" to "quic"),
                        pro["tuicUdpRelay"] ?: "") { x: String -> pro["tuicUdpRelay"] = x }
                    SwitchRow(t("sf.tuicZeroRtt"), pro["tuicZeroRtt"] == "true") { on: Boolean -> pro["tuicZeroRtt"] = if (on) "true" else "" }
                }
                // TLS on sing-box: QUIC for TUIC (no fingerprint), TCP for AnyTLS (uTLS)
                Text(t(if (server.protocol == "tuic") "ed.tlsQuic" else "ed.tlsAnytls"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                Fld(t("ed.sniCert"), sni) { sni = it }
                if (server.protocol == "anytls") {
                    // the record's own when the list lacks it (a panel's "qq", say)
                    val fps = listOf("chrome", "firefox", "safari", "ios", "android", "edge", "random", "randomized").let { l: List<String> -> if (fp.isNotBlank() && fp !in l) l + fp else l }
                    DropPick(t("ed.fp"), fps.map { x: String -> x to x }, fp) { x: String -> fp = x }
                    // sing-box splits the ClientHello itself (the anti-DPI extension's); TUIC's QUIC has none to split
                    if (antiDpiOn) SwitchRow(t("ed.hideSni"), fragment.isNotBlank()) { on: Boolean ->
                        fragment = if (on) (if (fragment.isBlank()) "tlshello,100-200,10-20" else fragment) else ""
                    }
                }
                // no first-use pin for these: allow insecure is sing-box's own (CertPin.wantsPin)
                SwitchRow(t("ed.insecureSb"), allowInsecure) { on: Boolean -> allowInsecure = on }
                Text(t("ed.insecureSbHint"), color = MUTED, fontSize = 11.sp)
                Fld(t("ed.ech"), ech) { x: String -> ech = x }
                Text(t("ed.echHint"), color = MUTED, fontSize = 11.sp)
                // a pin sing-box cannot keep: shown only when the record has one, so it can be emptied
                if (pcs.isNotBlank() || vcn.isNotBlank()) {
                    Fld(t("ed.pcs"), pcs) { x: String -> pcs = x }
                    Fld(t("ed.vcn"), vcn) { x: String -> vcn = x }
                    Text(t("ed.sbPinHint"), color = AMBER, fontSize = 11.sp)
                }
            }
            if (isStd) {
                DropPick(t("ed.transport"), listOf("tcp" to "tcp", "ws" to "ws", "grpc" to "grpc", "h2" to "h2", "xhttp" to "xhttp", "httpupgrade" to "httpupgrade", "kcp" to "kcp"), network) { network = it }
                DropPick(t("ed.security"), listOf("none" to "none", "tls" to "tls", "reality" to "reality"), security) { security = it }
                // Context-aware SNI section: it means different things for
                // reality / CDN-fronting / plain-TLS, so say the right thing.
                val frontable = network in listOf("ws", "grpc", "xhttp", "splithttp", "h2", "http", "httpupgrade")
                if (security == "tls" || security == "reality") {
                    val head = if (security == "reality") t("ed.headReality") else t("ed.headTls")
                    val sniLabel = when { security == "reality" -> t("ed.sniReality"); frontable -> t("ed.sniFront"); else -> t("ed.sniCert") }
                    val sniHint = when {
                        security == "reality" -> t("ed.hintReality")
                        frontable -> t("ed.hintFront")
                        else -> t("ed.hintTls")
                    }
                    Text(head, color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                    Fld(sniLabel, sni) { sni = it }
                    if (security == "tls" && frontable) Fld(t("ed.hostSni"), host) { host = it }
                    Text(sniHint, color = MUTED, fontSize = 11.sp)
                    // Working bypass: fragment the ClientHello so DPI can't read the SNI (the anti-DPI extension's).
                    if (antiDpiOn) SwitchRow(t("ed.hideSni"), fragment.isNotBlank()) {
                        fragment = if (it) (if (fragment.isBlank()) "tlshello,100-200,10-20" else fragment) else ""
                    }
                }
                Fld("Path / ServiceName", path) { path = it }
                DropPick(t("ed.fp"), listOf("chrome" to "chrome", "hellochrome_120" to "hellochrome_120", "firefox" to "firefox", "safari" to "safari", "ios" to "ios", "android" to "android", "edge" to "edge", "random" to "random", "randomized" to "randomized", "unsafe" to t("ed.fpUnsafe")), fp) { fp = it }
                if (security == "reality") {
                    Fld("Public Key (pbk)", pbk) { pbk = it }; Fld("Short ID (sid)", sid) { sid = it }
                    Fld(t("ed.pqv"), pqv) { pqv = it }
                }
                if (security == "tls") TlsExtraFields(ech, { ech = it }, pcs, { pcs = it }, vcn, { vcn = it })
                // The core no longer accepts allowInsecure: the switch means "pin the
                // certificate this server presents on first use" (CertPin.kt).
                SwitchRow(t("ed.insecurePin"), allowInsecure) { allowInsecure = it }
                // patterniha custom-TLS (the anti-DPI extension's)
                if (antiDpiOn) {
                    Text(t("ed.pattn"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                    Fld(t("ed.cipherSuites"), cipherSuites) { cipherSuites = it }
                    PresetPick(ServerFields.field("cipherSuites"), cipherSuites) { x: String -> cipherSuites = x }
                    Fld("finalMask (JSON)", finalMask) { finalMask = it }
                    PresetPick(ServerFields.field("finalMask"), finalMask) { x: String -> finalMask = x }
                    Text(t("ed.pattnHint"), color = MUTED, fontSize = 11.sp)
                }
            }
            if (server.protocol == "wireguard") {
                Fld(t("f.peerPub"), wgPub) { wgPub = it }; Fld("Address (/32)", wgAddr) { wgAddr = it }; Fld(t("ed.psk"), wgPsk) { wgPsk = it }
                Fld("MTU", wgMtu) { wgMtu = it }; Fld("Reserved", wgReserved) { wgReserved = it }; Fld(t("f.allowed"), wgAllowed) { wgAllowed = it }
                Fld(t("ed.wgDns"), wgDns) { wgDns = it }
            }
            if (isMasque) {
                // MASQUE: its HTTP version, the SNI, a user and password or the WARP account's
                // summary (its keys live in the Pro view), the certificate knobs; then anti-DPI by
                // HTTP version and the core — Xray or Xray-PattN only
                Text(t("ed.masqueHead"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 10.dp, bottom = 2.dp))
                DropPick(t("sf.masqueHttp"), listOf("h3" to t("sfo.masqueHttp.h3"), "h2" to t("sfo.masqueHttp.h2")), masqueHttp) { x: String -> masqueHttp = x }
                Text(t("sf.masqueHttp.hint"), color = MUTED, fontSize = 11.sp)
                Fld("SNI", sni) { sni = it }
                val warpAddr = pro["warpAddress"] ?: ""
                if ((pro["warpPrivateKey"] ?: "").isNotBlank()) {
                    Text(t("sfg.warp"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp, bottom = 2.dp))
                    Text(tf("ed.warpAddrs", "a" to warpAddr.ifBlank { "—" }), color = TXT2, fontSize = 11.sp, fontFamily = MONO)
                    Text(t("ed.warpKeys"), color = MUTED, fontSize = 11.sp)
                } else {
                    Fld(t("f.userOpt"), pro["masqueUser"] ?: "") { x: String -> pro["masqueUser"] = x }
                    Fld(t("f.passOpt"), pro["masquePass"] ?: "") { x: String -> pro["masquePass"] = x }
                }
                if (masqueHttp == "h2") {
                    val fps = listOf("" to t("ed.fpNone")) + listOf("chrome", "hellochrome_120", "firefox", "safari", "ios", "android", "edge", "random", "randomized").map { x: String -> x to tf("ed.fpOpt", "x" to x) }
                    DropPick(t("sf.fp.masque"), fps, fp) { x: String -> fp = x }
                }
                TlsExtraFields(ech, { ech = it }, pcs, { pcs = it }, vcn, { vcn = it })
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = STROKE)
                // the fragment / noise switch is the anti-DPI extension's; the core picker is everyone's
                Text(if (antiDpiOn) t("ed.antiDpiCore") else t("edit.tab.advanced"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
                if (antiDpiOn && masqueHttp == "h2") {
                    SwitchRow(t("ed.fragH2"), fragment.isNotBlank()) { on: Boolean ->
                        fragment = if (on) (if (fragment.isBlank()) "tlshello,100-200,10-20" else fragment) else ""
                    }
                } else if (antiDpiOn) {
                    SwitchRow(t("ed.noiseH3"), noisePreset != "off") { on: Boolean -> noisePreset = if (on) "random" else "off" }
                }
                DropPick(t("ed.engine"), listOf("xray" to t("ed.xrayDefault"), "xray-pattn" to "Xray-PattN"), if (engine == "xray-pattn") "xray-pattn" else "xray") { x: String -> engine = x }
                Text(t("ed.masqueXrayOnly"), color = MUTED, fontSize = 11.sp)
            }
            if (isSbOnly) {
                // the core is no choice here: say which, and where these cannot go
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = STROKE)
                Text(t("ed.engine"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
                Text(tf("ed.singboxOnly", "proto" to badge(server.protocol)), color = MUTED, fontSize = 11.sp)
            }
            if (!isMasque && !isSbOnly) {
            HorizontalDivider(Modifier.padding(vertical = 8.dp), color = STROKE)
            Text(if (antiDpiOn) t("ed.advanced") else t("edit.tab.advanced"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp))
            DropPick(
                t("ed.engine"),
                listOf(
                    "xray" to t("ed.xrayDefault"),
                    "xray-pattn" to t("ed.pattnOpt"),
                    "sing-box" to t("ed.singboxOpt")
                ),
                engine
            ) { engine = it }
            Text(
                t("ed.engineHint"),
                color = MUTED, fontSize = 11.sp
            )
            // fragment and noise: the anti-DPI extension's
            if (antiDpiOn) {
                Spacer(Modifier.height(8.dp))
                Fld(t("ed.fragment"), fragment) { fragment = it }
                Text(t("ed.fragmentEg"), color = MUTED, fontSize = 11.sp)
                Spacer(Modifier.height(8.dp))
                DropPick(t("ed.noise"), listOf("off" to t("ed.noiseOff"), "random" to t("ed.noiseRandom"), "faketls" to t("ed.noiseFake"), "custom" to t("ed.noiseCustom")), noisePreset) { noisePreset = it }
                if (noisePreset == "custom") {
                    Fld(t("ed.noiseSpec"), noiseCustom) { noiseCustom = it }
                    Text(t("ed.noiseHint"), color = MUTED, fontSize = 11.sp)
                }
            }
            }
            }
            Spacer(Modifier.height(10.dp))
            Button(onClick = {
                // the whole draft from whichever view is open; what it cannot send is said, its tab shown
                val nf = if (proView) ServerEditor.fromDraft(server.protocol, draft, simpleFields()) else simpleFields()
                if (!shownProblem(if (proView) HashMap<String, String>(draft) else ServerEditor.toDraft(server.protocol, nf))) {
                    try { onSave(made(nf)) }
                    catch (e: Exception) { Toast.makeText(ctx, e.message ?: t("ed.saveFailed"), Toast.LENGTH_LONG).show() }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.save")) }
        }
    }
}
