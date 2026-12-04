package com.irnetfree.vpn.ui

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.vpn.VpnState

/* The log screen (plan 05, the MainActivity.kt split, step 5). */

/* ================================ LOGS / MORE ================================ */
/**
 * The log: what the screen holds (this run, opened by the last lines of the
 * run before when the app stopped — VpnState.attachLog), with Copy and Share,
 * so a drop can be sent as it happened instead of described. Share sends the
 * screen's lines as text (the app's own words; the log never holds a password).
 */
@Composable internal fun LogsScreen(back: () -> Unit) {
    val log by VpnState.log.collectAsState()
    val ctx = LocalContext.current
    val text = { "IRNetFree ${runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: ""} · Android ${android.os.Build.VERSION.RELEASE} (${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL})\n" + log.joinToString("\n") }
    Screen(t("logs.title"), back, {
        IconButton(onClick = {
            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(android.content.ClipData.newPlainText("IRNetFree log", text()))
            Toast.makeText(ctx, t("toast.copied"), Toast.LENGTH_SHORT).show()
        }) { Icon(Icons.Filled.ContentCopy, t("logs.copy"), tint = MUTED) }
        IconButton(onClick = {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, "IRNetFree log").putExtra(Intent.EXTRA_TEXT, text())
            runCatching { ctx.startActivity(Intent.createChooser(send, t("logs.share"))) }
        }) { Icon(Icons.Filled.Share, t("logs.share"), tint = MUTED) }
        IconButton(onClick = { VpnState.clearLog() }) { Icon(Icons.Filled.DeleteSweep, t("logs.clear"), tint = MUTED) }
    }) {
        if (log.isEmpty()) EmptyHint(t("logs.empty"))
        // the log is English and reads left to right in either language
        // Keyed by (line, which copy of it): the window shifts by one per new line, and
        // unkeyed every Text was handed its neighbour's string and measured again.
        LtrBlock { SelectionContainer { Column {
            val nth = HashMap<String, Int>()
            log.forEach { line: String ->
                val n = (nth[line] ?: 0) + 1
                nth[line] = n
                key(line, n) { Text(line, color = Color(0xFFB6C2D4), fontSize = 11.sp) }
            }
        } } }
    }
}
