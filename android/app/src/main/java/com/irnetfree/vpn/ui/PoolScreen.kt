package com.irnetfree.vpn.ui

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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*

/* The proxy pool (plan 05, the MainActivity.kt split, step 9). */

/* ================================ POOL ================================ */
/** Change one pool entry where it is NOW: a row's index goes stale once the list has shrunk. Gone already: nothing. */
private fun editPool(store: Store, id: String, change: (PoolEntry) -> PoolEntry) {
    val i = store.pool.indexOfFirst { p: PoolEntry -> p.id == id }
    if (i >= 0) { store.pool[i] = change(store.pool[i]); store.savePool() }
}

@Composable
internal fun PoolScreen(store: Store, back: () -> Unit) {
    observeStore()
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        TopBar(t("pool.title"), back) {
            IconButton(onClick = { val used = usedPorts(store); var sp = 60001; while (used.contains(sp)) sp++; var hp = sp + 1; while (used.contains(hp)) hp++
                store.pool.add(PoolEntry(newId("px"), tf("pool.newName", "n" to store.pool.size + 1), store.servers.firstOrNull()?.id ?: "", sp, hp, true)); store.savePool(); AppWork.touch() }) { Icon(Icons.Filled.Add, t("a11y.add"), tint = PRIMARY) }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 16.dp)) {
            Text(t("pool.intro"), color = MUTED, fontSize = 12.sp)
            Button(onClick = { store.saveSelection(Store.POOL_ID); AppWork.touch() }, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) { Text(t("pool.select")) }
            if (store.pool.isEmpty()) EmptyHint(t("pool.empty"))
            // keyed by entry: a port being typed stays with its own entry when one above it is deleted
            store.pool.toList().forEach { e: PoolEntry -> key(e.id) {
                Card(Modifier.fillMaxWidth().padding(vertical = 5.dp), colors = CardDefaults.cardColors(containerColor = CARD), shape = RoundedCornerShape(14.dp)) {
                    Column(Modifier.padding(14.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(e.name, color = TXT, modifier = Modifier.weight(1f)); Switch(e.enabled, { on: Boolean -> editPool(store, e.id) { p: PoolEntry -> p.copy(enabled = on) }; AppWork.touch() })
                            IconButton(onClick = {
                                val i = store.pool.indexOfFirst { p: PoolEntry -> p.id == e.id }
                                if (i >= 0) { store.pool.removeAt(i); store.savePool() }
                                AppWork.touch()
                            }) { Icon(Icons.Filled.DeleteOutline, null, tint = BAD) }
                        }
                        LazyDropPick(t("pool.exit"), { targetOptions(store, e.target) }, e.target, shownTarget(store, e.target)) { v: String -> editPool(store, e.id) { p: PoolEntry -> p.copy(target = v) }; AppWork.touch() }
                        // SOCKS is what makes an entry (Store.poolEnabledValid); an empty HTTP port is "no HTTP listener" (ConfigBuilder.buildPool)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            PortField(t("set.socks"), e.socksPort, Modifier.weight(1f)) { v: Int -> editPool(store, e.id) { p: PoolEntry -> p.copy(socksPort = v) }; AppWork.touch() }
                            PortField(t("set.http"), e.httpPort, Modifier.weight(1f), allowNone = true) { v: Int -> editPool(store, e.id) { p: PoolEntry -> p.copy(httpPort = v) }; AppWork.touch() }
                        }
                        if (!store.poolTargetValid(e.target)) Text(t("pool.invalid"), color = AMBER, fontSize = 12.sp)
                    }
                }
            } }
            Spacer(Modifier.height(16.dp))
        }
    }
}

// apiPort belongs here too: it is the core's own metrics/API listener, and a
// pool entry handed that port makes the config fail to build.
private fun usedPorts(store: Store): Set<Int> { val s = HashSet<Int>(); s.add(store.settings.socksPort); s.add(store.settings.httpPort); s.add(store.settings.apiPort); store.pool.forEach { if (it.socksPort > 0) s.add(it.socksPort); if (it.httpPort > 0) s.add(it.httpPort) }; return s }
