package com.irnetfree.vpn.ui

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules

/* ---------- the full server editor: the Pro view and a server made by hand (ServerFields) ---------- */

/** The editor's view, remembered while the app runs: the sheet opens in the one used last. */
internal object EditView { var pro: Boolean = false }

/** A field's label: by protocol or transport where it reads differently, its key, "this device only". */
private fun proLabel(protocol: String, d: Map<String, String>, fld: SfField): String {
    val net = d["network"] ?: "tcp"
    val own = listOf("sf.${fld.id}.$protocol", "sf.${fld.id}.$net", "sf.${fld.id}").map { k: String -> t(k) }.firstOrNull { v: String -> !v.startsWith("sf.") } ?: fld.id
    return if (fld.local) "$own · ${fld.key} · ${t("edit.local")}" else "$own · ${fld.key}"
}

/** An option's label: its own string where it has one (the empty one, Mux, the core), else the value. */
private fun proOption(fld: SfField, o: String): String {
    if (fld.optionLabels.isEmpty() || (fld.optionLabels != "all" && o.isNotEmpty())) return o
    val k = "sfo.${fld.id}.${o.ifEmpty { "_" }}"
    val v = t(k)
    return if (v == k) o.ifEmpty { "—" } else v
}

/** Simple | Pro, beside the sheet's title. */
@Composable internal fun ViewSwitch(pro: Boolean, onPick: (Boolean) -> Unit) {
    Row(Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, STROKE, RoundedCornerShape(8.dp))) {
        for (p in listOf(false, true)) {
            val on = p == pro
            Text(
                t(if (p) "edit.view.pro" else "edit.view.simple"),
                color = if (on) ON_PRIMARY else MUTED, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.background(if (on) PRIMARY else Color.Transparent).clickable { onPick(p) }.padding(horizontal = 12.dp, vertical = 6.dp)
            )
        }
    }
}

/** VLESS Encryption: none, or the panel's value — read back (auth, mode, RTT) or why it is not one. */
@Composable internal fun EncryptionField(value: String, encOn: MutableState<Boolean>, onChange: (String) -> Unit) {
    Text("${t("sf.encryption")} · encryption", color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
    DropPick(
        t("sf.encryption"),
        listOf("none" to t("sfo.encMode.none"), "mlkem" to t("sfo.encMode.mlkem")),
        if (encOn.value) "mlkem" else "none"
    ) { m: String ->
        encOn.value = m == "mlkem"
        onChange(if (m == "mlkem") (if (value == "none") "" else value) else "none")
    }
    if (encOn.value) {
        OutlinedTextField(
            if (value == "none") "" else value, { x: String -> onChange(x.trim()) },
            Modifier.fillMaxWidth().padding(vertical = 3.dp), label = { Text(t("sf.encryptionValue")) }, colors = tfColors()
        )
        val r = ServerFields.readEncryption(value)
        if (r != null) {
            val bad = r.bad
            if (bad != null) Text("✗ " + t(bad), color = BAD, fontSize = 11.sp)
            else {
                val auth = t("edit.enc.auth").replace("{v}", r.auth + if (r.auth == "ML-KEM-768") " — " + t("edit.enc.pq") else "")
                val mode = t("edit.enc.mode").replace("{v}", r.mode)
                Text("$auth · $mode · ${if (r.rtt == "0rtt") "0-RTT" else "1-RTT"}", color = PRIMARY, fontSize = 11.sp)
            }
        }
        Text(t("sf.encryption.hint"), color = MUTED, fontSize = 11.sp)
    }
}

/** One field of the draft, by its kind; every input writes straight back to [d]. [dial]: the dialMode card's own state. */
@Composable private fun ProField(protocol: String, fld: SfField, d: SnapshotStateMap<String, String>, encOn: MutableState<Boolean>, dial: DialModeHost) {
    val label = proLabel(protocol, d, fld)
    val v = d[fld.id] ?: ""
    // Xray-PattN's dialMode: a card of its own (DialModeCard.kt), its presets inside it
    val isDial = fld.id == "dialMode"
    if (isDial) DialModeCard(label, fld, dial)
    else when (fld.kind) {
        "switch" -> SwitchRow(label, v == "true") { on: Boolean -> d[fld.id] = if (on) "true" else "" }
        "select", "seg" -> {
            Text(label, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            // MASQUE: no sing-box core (it has no MASQUE), and no fingerprint at all is a choice (HTTP/3 has none)
            // AnyTLS runs on sing-box, whose uTLS has no hellochrome_120 (an Xray core's)
            val options = when {
                fld.id == "engine" -> ServerEditor.engineOptions(protocol)
                fld.id == "fp" && protocol == Masque.PROTOCOL -> listOf("") + fld.options
                fld.id == "fp" && protocol == "anytls" -> fld.options.filter { o: String -> o != "hellochrome_120" }
                else -> fld.options
            }
            val opts = options.map { o: String -> o to (if (o.isEmpty() && fld.id == "fp") "—" else proOption(fld, o)) } +
                (if (v.isNotEmpty() && v !in options) listOf(v to v) else emptyList())
            DropPick(label, opts, v) { x: String -> d[fld.id] = x }
        }
        "network" -> {
            Text(label, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            val opts = ServerFields.NETWORKS.map { n: String -> n to t("sfo.network.$n") } + (if (v.isNotEmpty() && v !in ServerFields.NETWORKS) listOf(v to v) else emptyList())
            DropPick(label, opts, v) { x: String -> d[fld.id] = x }
        }
        "security" -> {
            Text(label, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            DropPick(label, ServerFields.securitiesOf(protocol).map { s: String -> s to t("sfo.security.$s") }, v) { x: String -> d[fld.id] = x }
        }
        "encryption" -> EncryptionField(v.ifEmpty { "none" }, encOn) { x: String -> d[fld.id] = x }
        "uuid" -> {
            Fld(label, v) { x: String -> d[fld.id] = x }
            TextButton(onClick = { d[fld.id] = java.util.UUID.randomUUID().toString() }) { Text(t("edit.genUuid"), color = PRIMARY, fontSize = 12.sp) }
        }
        "json" -> if (fld.id == "echOutbound") EchOutboundField(label, fld.placeholder, d) else Fld(label, v) { x: String -> d[fld.id] = x }
        else -> Fld(label, v) { x: String -> d[fld.id] = x }
    }
    // PattNG's presets (finalmask, cipherSuites) under the field: a pick fills it, still editable
    if (!isDial && fld.presets.isNotEmpty()) PresetPick(fld, v) { x: String -> d[fld.id] = x }
    // a protocol's own hint where the table has one (`sf.<id>.hint.<protocol>`: TUIC's and
    // AnyTLS' pin, core and insecure), else the field's
    val ownHint = t("sf.${fld.id}.hint.$protocol").takeIf { x: String -> !x.startsWith("sf.") }
    val hint = ownHint ?: (if (fld.hint) t("sf.${fld.id}.hint") else null)
    if (hint != null) Text(hint, color = MUTED, fontSize = 11.sp)
}

/**
 * A field's presets (the table's `presets`, PattNG's: finalmask, cipherSuites)
 * as a small picker under it: a pick hands [onPick] the preset's value — the
 * field stays free to edit — and the picker names the preset the value equals
 * (ServerFields.presetOf), "Presets…" for a value of one's own. Nothing for a
 * field with none (or no field at all). dialMode's are chips on its own card.
 */
@Composable internal fun PresetPick(fld: SfField?, value: String, onPick: (String) -> Unit) {
    if (fld != null && fld.presets.isNotEmpty()) {
        val presets: List<SfPreset> = fld.presets
        DropPick(t("sf.presets"), presets.map { p: SfPreset -> p.name to p.name }, ServerFields.presetOf(fld, value)) { name: String ->
            presets.firstOrNull { p: SfPreset -> p.name == name }?.let { p: SfPreset -> onPick(p.value) }
        }
    }
}

/**
 * The ECH outbound (PattN's echOutbound): its JSON over several lines, left to
 * right in either language, and the Example button under it — patterniha's
 * fronted DoH query and the ECH value it goes with
 * (ServerEditor.echOutboundExample), both written into the draft.
 */
@Composable private fun EchOutboundField(label: String, placeholder: String, d: SnapshotStateMap<String, String>) {
    Text(label, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        OutlinedTextField(
            d["echOutbound"] ?: "", { x: String -> d["echOutbound"] = x }, Modifier.fillMaxWidth().padding(vertical = 3.dp),
            textStyle = TextStyle(fontFamily = MONO, fontSize = 11.sp, color = TXT),
            placeholder = { Text(placeholder, fontSize = 11.sp, fontFamily = MONO) },
            minLines = 3, maxLines = 14, colors = tfColors()
        )
    }
    TextButton(onClick = {
        val ex = ServerEditor.echOutboundExample(d["ech"])
        d["ech"] = ex.ech
        d["echOutbound"] = ex.echOutbound
    }) { Text(t("sf.echOutbound.example"), color = PRIMARY, fontSize = 12.sp) }
}

/**
 * The Pro view: the five tabs and the open tab's fields, from the table
 * (ServerFields). [isNew]: a server made by hand — its protocol is picked on
 * Basics; an edited server keeps the one it has. [mods]: the installed
 * extensions — a field of one that is not installed is not drawn (by its id,
 * Modules.fieldModule: the generated table carries no module), and MASQUE is
 * the warp extension's protocol; what the draft holds for them is kept.
 * [dial]: the dialMode card's state, the sheet's own ([rememberDialModeHost]).
 */
@Composable internal fun ProFields(protocol: String, d: SnapshotStateMap<String, String>, isNew: Boolean, onProtocol: (String) -> Unit, tab: MutableState<String>, encOn: MutableState<Boolean>, mods: Map<String, Boolean>, dial: DialModeHost) {
    val noTransport = !ServerFields.hasTransport(protocol)
    val noSecurity = ServerFields.securitiesOf(protocol).isEmpty()
    // a tab this protocol has none of shows the Protocol tab (never written to the state while composing)
    val cur = if ((tab.value == "transport" && noTransport) || (tab.value == "security" && noSecurity)) "protocol" else tab.value
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        for (tb in ServerFields.TABS) {
            val off = (tb == "transport" && noTransport) || (tb == "security" && noSecurity)
            val on = tb == cur
            Text(
                t("edit.tab.$tb"),
                color = when { off -> STROKE; on -> PRIMARY; else -> MUTED }, fontSize = 13.sp,
                fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                modifier = Modifier.clickable(enabled = !off) { tab.value = tb }.padding(horizontal = 10.dp, vertical = 8.dp)
            )
        }
    }
    HorizontalDivider(color = STROKE)
    if (cur == "basics") {
        if (isNew) {
            Text(t("sf.protocol"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            val protocols = ServerFields.PROTOCOLS.filter { p: String -> p != Masque.PROTOCOL || p == protocol || Modules.isOn(mods, Modules.WARP) }
            DropPick(t("sf.protocol"), protocols.map { p: String -> p to "${badge(p)} — ${t("sfp.$p")}" }, protocol) { p: String -> onProtocol(p) }
            Text(t("edit.protoPick"), color = MUTED, fontSize = 11.sp)
        } else Text(t("edit.protoFixed"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
    }
    val name = badge(protocol)
    when {
        cur == "transport" && noTransport -> Text(t("edit.noTransport").replace("{proto}", name), color = MUTED, fontSize = 12.sp, modifier = Modifier.padding(vertical = 16.dp))
        cur == "security" && noSecurity -> Text(t("edit.noSecurity").replace("{proto}", name), color = MUTED, fontSize = 12.sp, modifier = Modifier.padding(vertical = 16.dp))
        else -> {
            var group: String? = null
            for (fld in ServerFields.FIELDS) {
                if (fld.tab != cur || fld.kind == "protocol" || !ServerEditor.shown(protocol, d, fld) || !Modules.fieldShown(mods, fld.id)) continue
                val g = fld.group
                if (g != null && g != group) Text(t("sfg.$g"), color = PRIMARY, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.padding(top = 12.dp, bottom = 2.dp))
                group = g
                ProField(protocol, fld, d, encOn, dial)
            }
        }
    }
    if (cur == "security" && !noSecurity && (d["security"] ?: "none") == "none") Text(t("edit.noTls"), color = AMBER, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
    Text(t("edit.localNote"), color = MUTED, fontSize = 10.sp, modifier = Modifier.padding(top = 10.dp))
}

/** A server made by hand: the Pro view on Basics, its protocol picked first (ServerEditor.create). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun NewServerSheet(store: Store, onDismiss: () -> Unit, done: () -> Unit) {
    val ctx = LocalContext.current
    var protocol by remember { mutableStateOf("vless") }
    val draft = remember { mutableStateMapOf<String, String>().apply { putAll(ServerEditor.newDraft("vless")) } }
    val tab = remember { mutableStateOf("basics") }
    val encOn = remember { mutableStateOf(false) }
    /** What a save of [d] cannot send: said, its tab shown. */
    fun shownProblem(d: Map<String, String>): Boolean {
        val p = ServerEditor.problem(protocol, d, true, encOn.value) ?: return false
        Toast.makeText(ctx, ServerEditor.problemText(protocol, p, Words.SHOWN), Toast.LENGTH_LONG).show()
        tab.value = p.second
        return true
    }
    // one per protocol: another one starts the form, and with it the card, over
    val dial = rememberDialModeHost(protocol, store, draft,
        problem = { d: Map<String, String> -> shownProblem(d) },
        record = { d: Map<String, String> -> ServerEditor.create(protocol, ServerEditor.fromDraft(protocol, d, ServerEditor.Fields())) })
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, containerColor = CARD) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).verticalScroll(rememberScrollState()).imePadding().padding(16.dp).padding(bottom = 24.dp)) {
            Text(t("edit.newTitle") + " · " + badge(protocol), color = TXT, fontWeight = FontWeight.Bold)
            ProFields(protocol, draft, true, { p: String ->
                val keep = HashMap<String, String>(draft)
                draft.clear(); draft.putAll(ServerEditor.newDraft(p, keep))
                encOn.value = false
                protocol = p
            }, tab, encOn, store.modules, dial)
            Spacer(Modifier.height(10.dp))
            Button(onClick = {
                if (!shownProblem(draft)) {
                    try {
                        val s = ServerEditor.create(protocol, ServerEditor.fromDraft(protocol, draft, ServerEditor.Fields()))
                        AppWork.addServers(store, listOf(s))
                        Toast.makeText(ctx, t("t.serverCreated").replace("{name}", s.name), Toast.LENGTH_SHORT).show()
                        done()
                    } catch (e: Exception) {
                        Toast.makeText(ctx, e.message ?: t("ed.addFailed"), Toast.LENGTH_LONG).show()
                    }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.add")) }
        }
    }
}

/**
 * The newer TLS knobs (LinkParser.tlsExtras): Encrypted Client Hello, a
 * certificate pin and the name to verify the certificate against.
 */
@Composable internal fun TlsExtraFields(
    ech: String, onEch: (String) -> Unit, pcs: String, onPcs: (String) -> Unit, vcn: String, onVcn: (String) -> Unit
) {
    Fld(t("ed.ech"), ech, onEch)
    Text(t("ed.echHint"), color = MUTED, fontSize = 11.sp)
    Fld(t("ed.pcs"), pcs, onPcs)
    Fld(t("ed.vcn"), vcn, onVcn)
    Text(t("ed.pcsHint"), color = MUTED, fontSize = 11.sp)
}
