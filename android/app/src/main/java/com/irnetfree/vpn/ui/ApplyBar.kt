package com.irnetfree.vpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.VpnState

/* The "not applied yet" bar (plan 05, the MainActivity.kt split, step 6). */

/**
 * Connected, and the settings changed since the connect in ways the running
 * tunnel does not carry (SettingsApply — the core has no hot reload): what
 * changed, said by name, and a Reconnect. [now]: the settings as the screen
 * holds them (each screen saves its own copy); the Mux mode, the profile and
 * the chains the connection runs are read from the store as it is now.
 */
@Composable internal fun ApplyBar(store: Store, now: AppSettings) {
    val ctx = LocalContext.current
    observeStore()
    val state by VpnState.state.collectAsState()
    val applied by VpnState.applied.collectAsState()
    if (state != ConnState.CONNECTED) return
    val keys = SettingsApply.pending(applied, now, applied?.profile?.let { p: RoutingProfile -> store.profileById(p.id) }, store.muxMode) { id: String ->
        store.chainById(id)?.let { c: ChainConfig -> SettingsApply.ChainNow(c.name, store.chainMembers(c).map { m: ServerConfig -> m.id }) }
    }
    if (keys.isEmpty()) return
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(CARD2).padding(start = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(tf("apply.pending", "list" to keys.joinToString(t("sep.list")) { k: String -> SettingsApply.shown(k) }), color = AMBER, fontSize = 12.sp, modifier = Modifier.weight(1f))
        TextButton(onClick = { AppWork.reconnect(ctx, store) }) { Text(t("apply.reconnect"), color = PRIMARY) }
    }
}
