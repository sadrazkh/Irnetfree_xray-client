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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.Dialog
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.material3.Surface
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*

/* A config as a QR code (plan 05, the MainActivity.kt split, step 7). */

/** QR + copy for a config link that carries ALL settings (incl. patterniha). */
@Composable internal fun QrDialog(s: ServerConfig, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    // A JSON server's QR holds its config, minified — when it fits one (the
    // desktop's 1,700 bytes); Copy gives it pretty-printed either way.
    val cfg = s.json
    // a MASQUE server has no link: it is shared as its one line of Xray JSON (Masque.shareJson)
    val isJson = (s.isJson && cfg != null) || s.protocol == Masque.PROTOCOL
    val link = remember(s.id) { if (s.isJson && cfg != null) JsonText.minify(cfg) else LinkParser.buildShareLink(s) }
    val tooLarge = isJson && link.toByteArray(Charsets.UTF_8).size > QR_MAX_JSON_BYTES
    val bmp = remember(link) { if (tooLarge) null else qrBitmap(link) }
    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(16.dp), color = CARD) {
            Column(Modifier.padding(18.dp).widthIn(max = 320.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(t("qr.title"), color = TXT, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(12.dp))
                // FilterQuality.None: the bitmap is one pixel per module, so nearest
                // neighbour turns each into a crisp square. The default (bilinear) blurs
                // the module edges a scanner has to threshold.
                if (bmp != null) Image(
                    bmp.asImageBitmap(), "QR",
                    Modifier.size(248.dp).clip(RoundedCornerShape(10.dp)).background(Color.White).padding(6.dp),
                    filterQuality = FilterQuality.None
                )
                else Text(if (isJson) t("qr.tooLarge") else t("qr.tooLong"), color = MUTED, fontSize = 12.sp)
                Spacer(Modifier.height(10.dp))
                Text(link, color = MUTED, fontSize = 10.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(12.dp))
                Button(onClick = { copyLink(ctx, s); onDismiss() }, modifier = Modifier.fillMaxWidth()) { Text(if (isJson) t("btn.copyJson") else t("btn.copyLink")) }
            }
        }
    }
}

/**
 * The share QR, one pixel per module — the UI scales it up (FilterQuality.None).
 *
 * Asking ZXing for a fixed 640px bitmap made a module a non-integer number of
 * pixels, so it rounded and some modules came out a pixel wider than their
 * neighbours; it also cost 409,600 setPixel calls on the composition thread, and
 * Compose then resampled the result with its default bilinear filter. Three ways
 * to soften the edges a scanner has to threshold. Width and height 0 make ZXing
 * return the matrix at its own size (renderResult takes max(requested, matrix)),
 * which has no resampling error to inherit.
 *
 * MARGIN is the 4 modules of quiet zone the QR spec requires; it was 1, and a
 * scanner is entitled to refuse that.
 */
internal fun qrBitmap(text: String): android.graphics.Bitmap? = try {
    val hints = mapOf(
        com.google.zxing.EncodeHintType.MARGIN to 4,
        com.google.zxing.EncodeHintType.CHARACTER_SET to "UTF-8"
    )
    val m = com.google.zxing.qrcode.QRCodeWriter().encode(text, com.google.zxing.BarcodeFormat.QR_CODE, 0, 0, hints)
    val w = m.width; val h = m.height
    val px = IntArray(w * h)
    for (y in 0 until h) { val row = y * w; for (x in 0 until w) px[row + x] = if (m.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE }
    android.graphics.Bitmap.createBitmap(px, w, h, android.graphics.Bitmap.Config.RGB_565)
} catch (e: Exception) { null }

/** The most a JSON server's QR holds (the minified config, UTF-8) — the desktop's limit: larger codes do not scan. */
private const val QR_MAX_JSON_BYTES = 1700
