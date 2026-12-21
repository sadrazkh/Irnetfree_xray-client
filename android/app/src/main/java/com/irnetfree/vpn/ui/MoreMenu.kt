package com.irnetfree.vpn.ui

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import com.irnetfree.vpn.vpn.SingboxCore
import com.irnetfree.vpn.vpn.XrayCore
import com.irnetfree.vpn.vpn.VpnState
import com.irnetfree.vpn.vpn.XrayPattnCore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/* The More tab (plan 05, the MainActivity.kt split). */

/**
 * More: the desktop sections a phone cannot put in the tab bar.
 *
 * "Advanced mode" is the design's SIMPLE / ADVANCED badge. Off, the screens
 * that only make sense once several configs are in play — chain, pool, routing,
 * logs — are hidden rather than disabled, so a phone that only ever taps
 * Connect has four rows instead of eight. Nothing is deleted: turning it back
 * on shows the same chains and rules, untouched.
 */
@Composable internal fun MoreMenu(store: Store, open: (String) -> Unit) {
    val rev = observeStore()   // plan 05 A6
    val ctx = LocalContext.current
    var s by remember(rev) { mutableStateOf(store.settings) }   // plan 05 A7
    val connectedSince by VpnState.connectedSince.collectAsState()
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        TopBar(t("more.title")) {}
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            Card(Modifier.fillMaxWidth().padding(bottom = 10.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(19.dp)) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(t("more.advanced"), color = TXT, fontWeight = FontWeight.Medium)
                        Text(t("more.advancedSub"), color = MUTED, fontSize = 11.sp)
                    }
                    Switch(s.advancedMode, { v -> s = store.updateSettings { cur: AppSettings -> cur.copy(advancedMode = v) }; AppWork.touch() },
                        colors = SwitchDefaults.colors(checkedThumbColor = ON_PRIMARY, checkedTrackColor = PRIMARY, uncheckedThumbColor = MUTED, uncheckedTrackColor = CARD2, uncheckedBorderColor = STROKE))
                }
            }
            // chains & groups, the pool and advanced routing are extensions (Modules.kt):
            // a row for each one installed; Extensions itself is always there
            val chainsOn = store.moduleOn(Modules.CHAINS)
            val groupsOn = store.moduleOn(Modules.GROUPS)
            val advOn = store.moduleOn(Modules.ADVANCED_ROUTING) && s.advancedRouting
            val rows = buildList {
                if (s.advancedMode) {
                    if (chainsOn && groupsOn) add(MoreRow("chains", t("chain.screen"), t("more.chainsSub"), "${store.chains.size} · ${store.groups.size}", Icons.Filled.Link))
                    else if (chainsOn) add(MoreRow("chains", t(Modules.nameKey(Modules.CHAINS)), t("mod.chains.desc"), "${store.chains.size}", Icons.Filled.Link))
                    else if (groupsOn) add(MoreRow("chains", t(Modules.nameKey(Modules.GROUPS)), t("mod.groups.desc"), "${store.groups.size}", Icons.Filled.Link))
                    if (store.moduleOn(Modules.POOL)) add(MoreRow("pool", t("pool.title"), t("more.poolSub"), "${store.pool.size}", Icons.Filled.Hub))
                    add(MoreRow("routing", t("rt.title"), if (advOn) t("more.routingAdvanced") else routingModeLabel(s.routingMode), if (advOn) tf("more.profiles", "n" to store.profiles.size) else "", Icons.Filled.CallSplit))
                }
                val installed = Modules.IDS.count { id: String -> store.moduleOn(id) }
                add(MoreRow("modules", t("mod.title"), t("mod.moreSub"), "$installed/${Modules.IDS.size}", Icons.Filled.Extension))
                add(MoreRow("settings", t("set.title"), t("more.settingsSub"), "", Icons.Filled.Settings))
                // in both modes: when the connection misbehaves, the log is what gets sent
                add(MoreRow("logs", t("logs.title"), t("more.logsSub"), "", Icons.Filled.Article))
            }
            for (traffic in listOf(true, false)) {
                val section = rows.filter { (it.key in setOf("chains", "pool", "routing")) == traffic }
                if (section.isEmpty()) continue
                Text(t(if (traffic) "city.traffic" else "city.app"), color = MUTED,
                    fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.padding(vertical = 9.dp))
                Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = CARD),
                    border = BorderStroke(1.dp, STROKE), shape = RoundedCornerShape(19.dp)) {
                    section.forEachIndexed { index, r ->
                        if (index != 0) HorizontalDivider(Modifier.padding(start = 62.dp), color = STROKE)
                        Row(Modifier.fillMaxWidth().clickable { open(r.key) }.padding(horizontal = 14.dp, vertical = 13.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(37.dp).background(PRIMARY_TINT, RoundedCornerShape(13.dp)),
                                contentAlignment = Alignment.Center) {
                                Icon(r.icon, null, tint = PRIMARY, modifier = Modifier.size(20.dp))
                            }
                            Spacer(Modifier.width(11.dp))
                            Column(Modifier.weight(1f)) {
                                Text(r.title, color = TXT, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                if (r.sub.isNotBlank()) Text(r.sub, color = MUTED, fontSize = 11.sp, lineHeight = 17.sp)
                            }
                            if (r.meta.isNotEmpty()) Text(r.meta, color = MUTED, fontSize = 11.sp, fontFamily = MONO)
                            Spacer(Modifier.width(8.dp))
                            CityIcon("next", MUTED, 16, Modifier.mirrorRtl())
                        }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            // Which core is actually installed on this phone, not which one is configured.
            // Off the main thread: PattN is asked by running it. "…" until it has answered, once per process.
            val cores by produceState<List<String>?>(installedCoresKnown) {
                if (installedCoresKnown == null) installedCoresKnown = withContext(Dispatchers.IO) { installedCores(ctx) }
                value = installedCoresKnown
            }
            val coresText: String = cores?.joinToString(" · ")?.ifEmpty { t("more.noCore") } ?: "…"
            Text(coresText, color = MUTED2, fontSize = 10.sp, fontFamily = MONO)
            if (connectedSince > 0) Uptime(connectedSince, MUTED2) { d: String -> tf("more.uptime", "time" to d) }
            Spacer(Modifier.height(16.dp))
        }
    }
}

private class MoreRow(val key: String, val title: String, val sub: String, val meta: String, val icon: ImageVector)

/** More's list of cores once asked (null = not yet): the cores inside an APK do not change while it runs. */
private var installedCoresKnown: List<String>? = null

/** Which cores are actually installed on this phone, with the versions they give. Blocking: PattN is run once. */
private fun installedCores(ctx: Context): List<String> = buildList {
    if (XrayCore.available) add("xray " + XrayCore.version().ifBlank { "core" })
    if (XrayPattnCore.available(ctx)) {
        val v = XrayPattnCore.version(ctx)
        add(if (v.isBlank()) "xray-pattn" else "xray-pattn $v")
    }
    if (SingboxCore.available(ctx)) add("sing-box")
}
