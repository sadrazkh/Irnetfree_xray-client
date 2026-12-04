package com.irnetfree.vpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.Dialog
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.material3.Surface
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.core.Modules
import org.json.JSONObject

/* Sharing and importing a routing profile or a chain (plan 05, the MainActivity.kt split, step 7). */

/** A routing link ready to hand over: what it is called, the text, and how many servers it carries. */
internal class SharedText(val title: String, val text: String, val servers: Int)

/** A profile's share link (RouteShare), or null after saying why there is none. */
internal fun profileShare(store: Store, p: RoutingProfile): SharedText? = try {
    val payload = RouteShare.profilePayload(p, store.servers.toList(), store.chains.toList()) { srv: ServerConfig -> LinkParser.buildShareLink(srv) }
    SharedText(tf("share.profile", "name" to p.name), RouteShare.encode(payload), payload.getJSONArray("servers").length())
} catch (e: Exception) {
    AppWork.snack(tf("share.cant", "name" to p.name, "msg" to (e.message ?: t("share.error"))))
    null
}

/** A chain's share link, or null after saying why there is none. */
internal fun chainShare(store: Store, c: ChainConfig): SharedText? = try {
    val payload = RouteShare.chainPayload(c, store.servers.toList()) { srv: ServerConfig -> LinkParser.buildShareLink(srv) }
    SharedText(tf("share.chain", "name" to c.name), RouteShare.encode(payload), payload.getJSONArray("servers").length())
} catch (e: Exception) {
    AppWork.snack(tf("share.cant", "name" to c.name, "msg" to (e.message ?: t("share.error"))))
    null
}

/**
 * Copy (and QR, when it fits — the desktop's 1,700 bytes) a routing link. It
 * says, every time, that the servers' details are inside: whoever has the
 * link can connect to them.
 */
@Composable internal fun RouteShareDialog(st: SharedText, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val fits = RouteShare.fitsQr(st.text)
    val bmp = remember(st.text) { if (fits) qrBitmap(st.text) else null }
    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(16.dp), color = CARD) {
            Column(Modifier.padding(18.dp).widthIn(max = 320.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(st.title, color = TXT, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Spacer(Modifier.height(8.dp))
                Text(
                    tf("share.warn", "n" to st.servers),
                    color = AMBER, fontSize = 12.sp
                )
                Spacer(Modifier.height(12.dp))
                if (bmp != null) Image(
                    bmp.asImageBitmap(), "QR",
                    Modifier.size(248.dp).clip(RoundedCornerShape(10.dp)).background(Color.White).padding(6.dp),
                    filterQuality = FilterQuality.None
                )
                else Text(t("qr.tooLarge"), color = MUTED, fontSize = 12.sp)
                Spacer(Modifier.height(8.dp))
                Text(tf("share.bytes", "n" to st.text.toByteArray(Charsets.UTF_8).size), color = MUTED2, fontSize = 10.sp, fontFamily = MONO)
                Spacer(Modifier.height(12.dp))
                Button(onClick = { copyConfigText(ctx, st.text); onDismiss() }, modifier = Modifier.fillMaxWidth()) { Text(t("btn.copyLink")) }
            }
        }
    }
}

/**
 * The preview of an `irnetfree://routing/` link (pasted, typed or scanned):
 * what it is, its rules and chains, the servers already here and the new ones,
 * anything this app cannot read — then Import. A link that cannot be read says
 * why, and nothing is written.
 */
@Composable internal fun RouteImportDialog(store: Store, text: String, onClose: () -> Unit) {
    val decoded = remember(text) { runCatching { RouteShare.decode(text) } }
    val payload = decoded.getOrNull()
    val summary = remember(text) {
        payload?.let { p: JSONObject ->
            runCatching {
                RouteShare.previewImport(p, store.servers.toList(), store.chains.toList(), store.profiles.toList(),
                    { l: String -> RouteShare.parseServer(l) }, { srv: ServerConfig -> SubRefresh.strictIdentity(srv) })
            }.getOrNull()
        }
    }
    val why = decoded.exceptionOrNull()?.message ?: t("imp.cantRead")
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = CARD,
        title = {
            Text(
                when {
                    summary == null -> t("imp.cantImport")
                    summary.kind == RouteShare.KIND_CHAIN -> tf("imp.chainTitle", "name" to summary.name)
                    else -> tf("imp.profileTitle", "name" to summary.name)
                },
                color = TXT, fontSize = 16.sp
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (summary == null) {
                    Text(why, color = BAD, fontSize = 13.sp)
                } else {
                    if (summary.kind == RouteShare.KIND_PROFILE) Text(tf("imp.rulesNew", "n" to summary.rules), color = TXT, fontSize = 13.sp)
                    Text(tf("imp.chainsN", "n" to summary.chains), color = TXT, fontSize = 13.sp)
                    Text(tf("imp.serversN", "new" to summary.serversNew, "old" to summary.serversExisting), color = TXT, fontSize = 13.sp)
                    if (summary.unreadable.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        Text(t("imp.unreadable"), color = AMBER, fontSize = 12.sp)
                        summary.unreadable.forEach { u: String -> Text("· $u", color = AMBER, fontSize = 11.sp) }
                    }
                    // a desktop's `process` rule and the like: kept, never silently dropped from view (plan 06 I11)
                    if (summary.notRun.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        Text(tf("imp.notRun", "kinds" to summary.notRun.joinToString(", ")), color = AMBER, fontSize = 12.sp)
                    }
                    // a chain's link is the chains extension's, a profile's advanced routing's:
                    // imported either way, seen once that one is installed
                    val owner = if (summary.kind == RouteShare.KIND_CHAIN) Modules.CHAINS else Modules.ADVANCED_ROUTING
                    if (!store.moduleOn(owner)) {
                        Spacer(Modifier.height(6.dp))
                        Text(tf("mod.importHidden", "name" to t(Modules.nameKey(owner))), color = AMBER, fontSize = 12.sp)
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        t("imp.note"),
                        color = MUTED, fontSize = 11.sp
                    )
                }
            }
        },
        confirmButton = {
            if (summary != null && payload != null) {
                TextButton(onClick = { importRouting(store, payload); onClose() }) { Text(t("imp.import"), color = PRIMARY) }
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(if (summary == null) t("btn.close") else t("btn.cancel"), color = MUTED) } }
    )
}

/** Take a decoded routing link into the store (RouteShare.applyImport) and say what came of it. */
private fun importRouting(store: Store, payload: JSONObject) {
    val r = try {
        RouteShare.applyImport(payload, store.servers.toList(), store.chains.toList(), store.profiles.toList(),
            { l: String -> RouteShare.parseServer(l) }, { srv: ServerConfig -> SubRefresh.strictIdentity(srv) }, { prefix: String -> newId(prefix) })
    } catch (e: Exception) {
        AppWork.snack(tf("imp.nothing", "why" to (e.message ?: t("imp.linkUnread"))))
        return
    }
    store.applyImported(r)
    if (store.selection.isEmpty()) r.servers.firstOrNull()?.let { srv: ServerConfig -> store.saveSelection(srv.id) }
    val pid = r.profileId
    if (pid != null) RoutingUi.focus = pid
    val what = if (pid != null) "🧭 ${store.profileById(pid)?.name ?: t("imp.theProfile")}" else t("imp.theChain")
    val hint = if (pid != null && !store.settings.advancedRouting) " — " + t("imp.turnOn") else ""
    AppWork.snack(tf("imp.done", "what" to what, "servers" to r.addedServers, "chains" to r.addedChains) + hint)
    AppWork.touch()
}
