package com.irnetfree.vpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.em
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules

/* Extensions: install and remove (plan 05, the MainActivity.kt split, step 5). */

/* ================================ EXTENSIONS ================================ */
/**
 * Extensions (افزونه‌ها, Modules.kt): the advanced features, each a card in its
 * section — its icon, name and one line on what it is, Installed or Install,
 * Remove, how much of the store it holds ("in use: N"), and what it needs.
 * Built in, nothing downloaded: installing one shows its screens and fields,
 * removing one hides them again. A remove of one in use asks first, saying
 * what goes out of sight — nothing is deleted, and what it made keeps
 * working. A remove another installed one needs is refused, by name.
 */
@Composable
internal fun ModulesScreen(store: Store, back: () -> Unit) {
    observeStore()
    // a Compose state (Store.modules): an install or a remove redraws this at once
    val mods = store.modules
    val inUse = store.modulesInUse()
    var confirm by remember { mutableStateOf<String?>(null) }
    fun nameOf(id: String): String = t(Modules.nameKey(id))
    fun change(id: String, on: Boolean) {
        val r = store.setModule(id, on)
        if (r.blockedBy.isNotEmpty()) {
            AppWork.snack(tf("mod.blocked", "name" to nameOf(id), "by" to r.blockedBy.joinToString(t("sep.list")) { b: String -> nameOf(b) }))
            return
        }
        AppWork.touch()
        if (!on) AppWork.snack(tf("mod.removedSnack", "name" to nameOf(id)))
        else if (r.added.isNotEmpty()) AppWork.snack(tf("mod.alsoInstalled", "name" to nameOf(id), "also" to r.added.joinToString(t("sep.list")) { a: String -> nameOf(a) }))
        else AppWork.snack(tf("mod.installedSnack", "name" to nameOf(id)))
    }
    Screen(t("mod.title"), back, {}) {
        Text(t("mod.intro"), color = MUTED, fontSize = 12.sp)
        Modules.CATEGORIES.forEach { cat: String ->
            val list = Modules.MODULES.filter { m: Modules.Module -> m.category == cat }
            if (list.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                Text(t("mod.cat.$cat"), color = MUTED2, fontSize = 9.sp, fontFamily = MONO, letterSpacing = 0.1.em)
                list.forEach { m: Modules.Module ->
                    val used = inUse[m.id] ?: 0
                    ModuleCard(
                        m, on = Modules.isOn(mods, m.id), used = used,
                        needs = Modules.missingRequires(mods, m.id).map { r: String -> nameOf(r) },
                        onInstall = { change(m.id, true) },
                        // one in use asks first, saying what goes out of sight
                        onRemove = { if (used > 0) { confirm = m.id } else { change(m.id, false) } }
                    )
                }
            }
        }
        Spacer(Modifier.height(16.dp))
    }
    val pending = confirm
    if (pending != null) {
        AlertDialog(
            onDismissRequest = { confirm = null },
            containerColor = CARD,
            title = { Text(tf("mod.removeTitle", "name" to nameOf(pending)), color = TXT, fontSize = 16.sp) },
            text = {
                Column {
                    Text(tf("mod.removeAsk", "n" to (inUse[pending] ?: 0)), color = TXT2, fontSize = 13.sp)
                    Spacer(Modifier.height(6.dp))
                    Text("• " + t("mod.$pending.hides"), color = MUTED, fontSize = 13.sp)
                }
            },
            confirmButton = { TextButton(onClick = { confirm = null; change(pending, false) }) { Text(t("mod.remove"), color = BAD) } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(t("btn.cancel"), color = MUTED) } }
        )
    }
}

/** One extension's card: icon, name (and INSTALLED), what it is, "in use: N", "needs …", Install or Remove. */
@Composable private fun ModuleCard(m: Modules.Module, on: Boolean, used: Int, needs: List<String>, onInstall: () -> Unit, onRemove: () -> Unit) {
    Card(
        Modifier.fillMaxWidth().padding(vertical = 5.dp), colors = CardDefaults.cardColors(containerColor = if (on) CARD_SEL else CARD),
        shape = RoundedCornerShape(14.dp), border = BorderStroke(1.dp, if (on) PRIMARY_DIM else STROKE)
    ) {
        Row(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(m.icon, fontSize = 22.sp, modifier = Modifier.clearAndSetSemantics {})
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        t(m.nameKey), color = TXT, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false)
                    )
                    if (on) {
                        Spacer(Modifier.width(7.dp))
                        Text(
                            t("mod.installed"), color = ON_PRIMARY, fontSize = 8.sp, fontFamily = MONO, fontWeight = FontWeight.SemiBold,
                            letterSpacing = 0.1.em, maxLines = 1,
                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(PRIMARY).padding(horizontal = 5.dp, vertical = 3.dp)
                        )
                    }
                }
                Text(t(m.descKey), color = MUTED, fontSize = 11.sp)
                if (used > 0) Text(tf("mod.inUse", "n" to used), color = TXT2, fontSize = 10.sp, fontFamily = MONO, modifier = Modifier.padding(top = 2.dp))
                if (needs.isNotEmpty()) Text(tf("mod.needs", "names" to needs.joinToString(t("sep.list"))), color = AMBER, fontSize = 10.sp, modifier = Modifier.padding(top = 2.dp))
            }
            Spacer(Modifier.width(10.dp))
            if (on) {
                OutlinedButton(
                    onClick = onRemove, shape = RoundedCornerShape(10.dp), border = BorderStroke(1.dp, STROKE),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = TXT2)
                ) { Text(t("mod.remove"), fontSize = 12.sp) }
            } else {
                Button(
                    onClick = onInstall, shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = PRIMARY, contentColor = ON_PRIMARY)
                ) { Text(t("mod.install"), fontSize = 12.sp) }
            }
        }
    }
}
