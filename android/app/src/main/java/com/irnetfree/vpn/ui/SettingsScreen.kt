package com.irnetfree.vpn.ui

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.vpn.XrayCore
import com.irnetfree.vpn.vpn.VpnState
import com.irnetfree.vpn.vpn.XrayPattnCore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/* Settings, the cores line and the per-app picker (plan 05, the MainActivity.kt split, step 6). */

/* ================================ SETTINGS ================================ */
@Composable
private fun SettingsPanel(content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(19.dp),
        border = BorderStroke(1.dp, STROKE), colors = CardDefaults.cardColors(containerColor = CARD)) {
        Column(Modifier.fillMaxWidth().padding(15.dp), content = content)
    }
}

@Composable
internal fun SettingsScreen(store: Store, back: () -> Unit, openModules: () -> Unit) {
    val ctx = LocalContext.current
    // read again whenever the store moves (plan 05 A7): never a copy older than what another screen saved
    val rev = observeStore()
    var s by remember(rev) { mutableStateOf(store.settings) }
    // touch(): everything here reads s or a state of its own; the whole-tree rebuild it used to take lost the scroll and the focus
    fun save(n: AppSettings) { store.saveSettings(n); s = store.settings; AppWork.touch() }
    Screen(t("set.title"), back, {}) {
        ApplyBar(store, s)
        SettingsPanel {
            // The app's language: Persian (right to left, the default) or English.
            // Saved with the settings; Store.saveSettings hands it to I18n, whose
            // Compose state redraws every screen at once.
            Text(t("set.lang"), color = TXT, fontWeight = FontWeight.Bold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                listOf(I18n.FA to "فارسی", I18n.EN to "English").forEach { (v, l) ->
                    Row(Modifier.clickable { save(s.copy(lang = v)) }.padding(end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(I18n.norm(s.lang) == v, { save(s.copy(lang = v)) }); Text(l, color = TXT)
                    }
                }
            }
            SwitchRow(t("city.dark"), Appearance.dark) { Appearance.set(ctx, it) }
            Text(t("set.langHint"), color = MUTED, fontSize = 11.sp)
        }
        Spacer(Modifier.height(12.dp))
        SettingsPanel {
            Text(t("set.portsDns"), color = TXT, fontWeight = FontWeight.Bold)
            // saved when editing ends, never half-typed; no empty port: the Xray config opens both listeners on whatever they hold (ConfigBuilder.standardInbounds)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { PortField(t("set.socks"), s.socksPort, Modifier.weight(1f)) { v: Int -> save(s.copy(socksPort = v)) }; PortField(t("set.http"), s.httpPort, Modifier.weight(1f)) { v: Int -> save(s.copy(httpPort = v)) } }
            // The managed resolver plan (DnsPlan.kt, the desktop's dnsBuilder.js).
            // Typed freely, parsed only when the user leaves the field: parsing per
            // keystroke ate the comma (and the focus) after the first server.
            SwitchRow(t("set.dnsManaged"), s.dnsManaged) { save(s.copy(dnsManaged = it)) }
            Text(if (s.dnsManaged) t("set.dnsOn")
                 else t("set.dnsOff"), color = MUTED, fontSize = 11.sp)
            DraftField(s.dnsRemote.joinToString(","), Modifier.fillMaxWidth(), label = { Text(t("set.dnsRemote")) }) { raw ->
                val list = raw.split(",").map { d -> d.trim() }.filter { d -> d.isNotEmpty() }
                save(s.copy(dnsRemote = list.ifEmpty { DnsPlan.DEFAULT_REMOTE }))   // empty field = keep the defaults
            }
            DraftField(s.dnsDirect.joinToString(","), Modifier.fillMaxWidth(), label = { Text(t("set.dnsDirect")) }) { raw ->
                val list = raw.split(",").map { d -> d.trim() }.filter { d -> d.isNotEmpty() }
                save(s.copy(dnsDirect = list.ifEmpty { DnsPlan.DEFAULT_DIRECT_IR }))
            }
            DropPick(t("set.logLevel"), listOf("none", "error", "warning", "info", "debug").map { it to it }, s.logLevel) { save(s.copy(logLevel = it)) }
            SwitchRow("IPv6", s.ipv6) { save(s.copy(ipv6 = it)) }
            SwitchRow(t("set.autoConnect"), s.autoConnect) { save(s.copy(autoConnect = it)) }
            Text(
                if (s.autoConnect) t("set.autoConnectOn")
                else t("set.autoConnectOff"),
                color = MUTED, fontSize = 11.sp
            )
        }
        Spacer(Modifier.height(12.dp))
        SettingsPanel {
            Text(t("set.core"), color = TXT, fontWeight = FontWeight.Bold)
            // The default for configs that do not name a core of their own. A chain,
            // pool or advanced plan has no single owner, so this is what decides it —
            // unless one of its servers asks for PattN, which wins (EngineChoice.kt).
            val pattnHere = remember { XrayPattnCore.available(ctx) }
            DropPick(
                t("set.defaultCore"),
                listOf("xray" to t("set.coreXray"), "xray-pattn" to t("set.corePattn")),
                s.defaultEngine
            ) { save(s.copy(defaultEngine = it)) }
            Text(
                if (!pattnHere) t("set.noPattn")
                else t("set.pattnHint"),
                color = MUTED, fontSize = 11.sp
            )
            // What this APK carries, as the cores themselves say it — off the main
            // thread, since PattN is asked by running it. Android runs no core an
            // app downloads, so these change only with a newer IRNetFree.
            val cores by produceState(coresKnown.ifEmpty { "…" }) {
                if (coresKnown.isEmpty()) coresKnown = withContext(Dispatchers.IO) { coresLine(ctx) }
                value = coresKnown
            }
            Text(tf("set.cores", "list" to cores), color = MUTED, fontSize = 11.sp, fontFamily = MONO, modifier = Modifier.padding(top = 6.dp))
            // Mux (Mux.kt, spec §4). Its own key, like LAN sharing — not in this
            // screen's copy of AppSettings; read by the next connect.
            var mux by remember { mutableStateOf(store.muxMode) }
            // touch(): the bar above names a mode the running connection does not carry (SettingsApply)
            fun pickMux(v: String) { store.muxMode = v; mux = v; AppWork.touch() }
            Text(t("set.mux"), color = TXT, modifier = Modifier.padding(top = 10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                listOf(Mux.AUTO to t("mux.auto"), Mux.ON to t("mux.on"), Mux.OFF to t("mux.off")).forEach { (v, l) ->
                    Row(Modifier.clickable { pickMux(v) }.padding(end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(mux == v, { pickMux(v) }); Text(l, color = TXT)
                    }
                }
            }
            Text(muxHelp(mux), color = MUTED, fontSize = 11.sp)
            // A group's health check (plan 06 O8): the observatory's probeInterval,
            // read by the next connect (SettingsApply names it). Shown while the
            // groups extension is installed, like the desktop's row.
            if (store.moduleOn(Modules.GROUPS)) {
                DropPick(
                    t("set.groupProbe"),
                    ConfigBuilder.GROUP_PROBE_CHOICES.map { n: Int -> n.toString() to tf("gprobe.s", "n" to n) },
                    ConfigBuilder.groupProbeSeconds(s.groupProbeSeconds).toString()
                ) { v: String -> save(s.copy(groupProbeSeconds = v.toIntOrNull() ?: ConfigBuilder.GROUP_PROBE_DEFAULT)) }
                Text(t("gprobe.hint"), color = MUTED, fontSize = 11.sp)
            }
        }
        Spacer(Modifier.height(12.dp))
        SettingsPanel {
            Text(t("set.perApp"), color = TXT, fontWeight = FontWeight.Bold)
            listOf("off" to t("set.perAppOff"), "allow" to t("set.perAppAllow"), "disallow" to t("set.perAppDisallow")).forEach { (v, l) ->
                Row(Modifier.fillMaxWidth().clickable { save(s.copy(perAppMode = v)) }, verticalAlignment = Alignment.CenterVertically) { RadioButton(s.perAppMode == v, { save(s.copy(perAppMode = v)) }); Text(l, color = TXT) }
            }
            if (s.perAppMode != "off") AppPicker(s.perApps) { save(s.copy(perApps = it)) }
            Text(t("set.perAppNote"),
                color = MUTED, fontSize = 11.sp)
            // Android's own services have no launcher entry, so the list never has them: under "only these" they stay out
            if (s.perAppMode == "allow") Text(t("set.perAppSystem"), color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 4.dp))
            val lockdown by VpnState.lockdown.collectAsState()
            if (lockdown && s.perAppMode != "off")
                Text(t("set.lockdown"), color = AMBER, fontSize = 11.sp)
            // LAN sharing is an extension (Modules.kt): not installed, its section is
            // hidden — a share that is on stays on (the extension's card says so)
            if (store.moduleOn(Modules.LAN_SHARE)) LanShareSection(store)
            // the extensions themselves, one line away
        }
        Spacer(Modifier.height(12.dp))
        SettingsPanel {
            val installed = Modules.IDS.count { id: String -> store.moduleOn(id) }
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp)).clickable { openModules() }.padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Extension, null, tint = PRIMARY, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Text(tf("mod.settingsLine", "n" to installed, "total" to Modules.IDS.size), color = TXT2, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Icon(Icons.Filled.ChevronRight, null, tint = MUTED2, modifier = Modifier.mirrorRtl())
            }
        }
        Spacer(Modifier.height(16.dp))
    }
}

/**
 * Settings' cores line once worked out: the cores inside an APK do not change
 * while it runs, so a later visit shows it at once (no "…" flash).
 */
private var coresKnown = ""

/**
 * "Cores in this app: Xray 26.10.10 · Xray-PattN 26.10.13 · sing-box —" — the
 * in-process core's own answer (Libv2ray.checkVersionX, "Lib v…, Xray-core
 * v26.10.10", trimmed to its number) and PattN's `version`; "—" for a core that
 * is not bundled here or cannot say (sing-box has no version call in this app).
 * Blocking: PattN is run once.
 */
private fun coresLine(ctx: Context): String {
    val num = Regex("""\d+\.\d+\.\d+""")
    val xray = XrayCore.version().let { v -> num.find(v)?.value ?: v.ifBlank { "—" } }
    val pattn = XrayPattnCore.version(ctx).ifBlank { "—" }
    return "Xray $xray · Xray-PattN $pattn · sing-box —"
}

/** The per-app list as last read: shown at once on the next visit while it is read again. */
private var appsKnown: List<Pair<String, String>> = emptyList()

/**
 * The apps with a launcher entry, package to label — never IRNetFree itself.
 * In the order a person reads them (PerAppList.byLabel): a plain sort put
 * every lowercase and every Persian label after all the Latin capitals.
 * One app whose label cannot be read is listed by its package, not the end
 * of the whole list. Blocking.
 */
private fun installedApps(ctx: Context): List<Pair<String, String>> {
    val pm = ctx.packageManager
    val apps = pm.getInstalledApplications(0)
        .filter { it.packageName != ctx.packageName && runCatching { pm.getLaunchIntentForPackage(it.packageName) }.getOrNull() != null }
        .map { it.packageName to (runCatching { pm.getApplicationLabel(it).toString() }.getOrNull()?.takeIf { l: String -> l.isNotBlank() } ?: it.packageName) }
    return PerAppList.byLabel(apps)
}

/**
 * How many of [pkgs] this phone has (as this app can see them) — what
 * per-app routing really applies (XrayVpnService.applyPerApp skips the rest).
 * Blocking: one package-manager question per app on the list.
 */
internal fun installedCount(ctx: Context, pkgs: List<String>): Int {
    val pm = ctx.packageManager
    return pkgs.filter { p: String -> p.isNotBlank() && p != ctx.packageName }.distinct()
        .count { p: String -> runCatching { pm.getApplicationInfo(p, 0) }.isSuccess }
}

/**
 * The per-app list. Never IRNetFree itself: the app is excluded from its own
 * tunnel so the core's sockets can leave the device, and "only these apps"
 * with it on the list would route the core's own traffic back into the core.
 *
 * The ticked apps come first, whatever their label — so every tick can be
 * taken off, one for an app no longer on the phone too (it used to vanish
 * from the list and stay counted on Home). The rest are shown a page at a
 * time with "show more" under them: the list used to stop at 150 without a
 * word, and the apps past it — every Persian label among them — could only
 * be found by searching.
 */
@Composable private fun AppPicker(selected: List<String>, onChange: (List<String>) -> Unit) {
    val ctx = LocalContext.current
    // Off the main thread (a query and a label per app): the last list at once, the phone's own a moment later.
    var loaded by remember { mutableStateOf(false) }
    val apps by produceState<List<Pair<String, String>>>(appsKnown) {
        val fresh = withContext(Dispatchers.IO) { runCatching { installedApps(ctx) }.getOrNull() }
        if (fresh != null) { appsKnown = fresh; value = fresh }
        loaded = fresh != null
    }
    // ...and a list saved before it was hidden here loses it, since it can no longer be unticked
    LaunchedEffect(Unit) { if (ctx.packageName in selected) onChange(selected.filter { p: String -> p != ctx.packageName }) }
    var q by remember { mutableStateOf("") }
    var more by remember { mutableStateOf(0) }
    OutlinedTextField(q, { q = it }, Modifier.fillMaxWidth(), placeholder = { Text(t("set.searchApps")) }, singleLine = true, colors = tfColors())
    // built again only when what it reads changes, not on every redraw (plan 05 A15)
    val view = remember(apps, selected, q, more, loaded) { PerAppList.view(apps, selected, q, pages = more + 1, known = loaded) }
    Column {
        if (apps.isEmpty() && !loaded) Text(t("set.appsLoading"), color = MUTED, fontSize = 12.sp, modifier = Modifier.padding(vertical = 6.dp))
        view.ticked.forEach { r: PerAppList.Row ->
            AppRow(r.label, if (r.missing) t("set.appMissing") else null, true) { onChange(selected.filter { p: String -> p != r.pkg }) }
        }
        view.rest.forEach { r: PerAppList.Row ->
            AppRow(r.label, null, false) { if (r.pkg !in selected) onChange(selected + r.pkg) }
        }
        if (view.hidden > 0)
            TextButton(onClick = { more++ }) { Text(tf("set.appsShowMore", "n" to view.hidden), color = PRIMARY, fontSize = 13.sp) }
    }
}

/** One app in the per-app list: its tick, its label, and a line under it ([note]) when there is one to say. */
@Composable private fun AppRow(label: String, note: String?, checked: Boolean, toggle: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { toggle() }, verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, { _ -> toggle() })
        Column(Modifier.weight(1f)) {
            Text(label, color = TXT, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note != null) Text(note, color = AMBER, fontSize = 10.sp)
        }
    }
}
