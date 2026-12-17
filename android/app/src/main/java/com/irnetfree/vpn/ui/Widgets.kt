package com.irnetfree.vpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import kotlinx.coroutines.flow.first

/* The small widgets every screen uses (plan 05, the MainActivity.kt split, step 1). */

/** Nothing here yet: what is missing, and the one thing to do about it. */
@Composable internal fun EmptyState(title: String, text: String, action: String, onAction: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, color = TXT, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        Spacer(Modifier.height(4.dp))
        Text(text, color = MUTED, fontSize = 12.sp, textAlign = TextAlign.Center)
        Spacer(Modifier.height(12.dp))
        Button(
            onClick = onAction, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp), shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(containerColor = PRIMARY, contentColor = ON_PRIMARY)
        ) { Text(action, fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }
    }
}

internal fun latColor(ms: Long?): Color = when {
    ms == null -> MUTED; ms < 0 -> BAD; ms < 300 -> PRIMARY; ms < 900 -> AMBER; else -> BAD
}

/** The country flag from the name, or the protocol as a chip when there is none. */
@Composable internal fun Leading(flag: String?, proto: String) {
    if (flag != null) Box(Modifier.size(44.dp).clip(RoundedCornerShape(15.dp)).background(CARD2), contentAlignment = Alignment.Center) { Text(flag, fontSize = 24.sp) }
    else Text(
        badge(proto), color = protoColor(proto), fontSize = 8.sp, fontFamily = MONO, maxLines = 1,
        modifier = Modifier.clip(RoundedCornerShape(5.dp))
            .border(1.dp, protoColor(proto).copy(alpha = 0.35f), RoundedCornerShape(5.dp))
            .padding(horizontal = 5.dp, vertical = 3.dp)
    )
}

/** One colour per protocol, used by the badge and anywhere a config is listed. */
private fun protoColor(proto: String): Color = if (!Appearance.dark) when (proto) {
    "vmess", "wireguard", "tuic" -> GOOD
    "trojan", "masque" -> AMBER
    "socks", "http", "shadowsocks" -> ALT
    else -> PRIMARY
} else when (proto) {
    "vless" -> PRIMARY
    "vmess" -> Color(0xFF84E1BC)
    "trojan" -> AMBER
    "shadowsocks" -> Color(0xFFCDA9FF)
    "wireguard" -> Color(0xFF8FB3AA)
    "hysteria2" -> Color(0xFF7FB4FF)
    "tuic" -> Color(0xFF8AD4E6)
    "anytls" -> Color(0xFFB9C3FF)
    "masque" -> Color(0xFFF6A35C)
    "socks", "http" -> Color(0xFFF19DC8)
    else -> MUTED
}

/* ================================ shared ================================ */
@Composable internal fun TopBar(title: String, back: (() -> Unit)? = null, actions: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = if (back == null) 16.dp else 8.dp, vertical = if (back == null) 12.dp else 8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (back != null) IconButton(onClick = back) { Icon(Icons.Filled.ArrowBack, t("a11y.back"), tint = TXT, modifier = Modifier.mirrorRtl()) }
        Text(title, color = TXT, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); actions()
    }
}

@Composable internal fun Screen(title: String, back: () -> Unit, actions: @Composable RowScope.() -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = back) { Icon(Icons.Filled.ArrowBack, t("a11y.back"), tint = TXT, modifier = Modifier.mirrorRtl()) }
            Text(title, color = TXT, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); actions()
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 16.dp), content = content)
    }
}

/** Left to right whatever the language: addresses, keys, links, JSON, logs and the brand read that way. */
@Composable internal fun LtrBlock(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr, content = content)
}

/** Flips a directional icon (an arrow, a chevron) when the layout runs right to left. */
@Composable internal fun Modifier.mirrorRtl(): Modifier =
    if (LocalLayoutDirection.current == LayoutDirection.Rtl) this.scale(scaleX = -1f, scaleY = 1f) else this

@Composable internal fun SwitchRow(label: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) { Text(label, color = if (enabled) TXT else MUTED, modifier = Modifier.weight(1f)); Switch(checked, onChange, enabled = enabled) }
}

/**
 * A text field that types into a local draft and only reports it when editing
 * ends — focus leaves, or the field is removed from the screen.
 *
 * Committing on each keystroke normalised the text under the user's finger: a
 * half-typed DNS list ("1.1.1.1,") was put back before the second server could
 * be typed.
 *
 * `sent` remembers what was last handed over, so a commit is not repeated on
 * dispose. The draft follows `value`, so what the screen stored comes back into
 * the field; `commits` brings it back as well when a commit left the stored
 * text as it was (a DNS list emptied while on the defaults). A LaunchedEffect
 * and not remember(value), which would make new state objects: the
 * DisposableEffect below holds the first composition's commit, and with it the
 * first ones.
 */
@Composable internal fun DraftField(value: String, modifier: Modifier = Modifier, label: @Composable (() -> Unit)? = null,
                                   placeholder: @Composable (() -> Unit)? = null, onCommit: (String) -> Unit) {
    var text by remember { mutableStateOf(value) }
    var sent by remember { mutableStateOf(value) }
    var commits by remember { mutableIntStateOf(0) }
    val commit = { if (text != sent) { sent = text; commits++; onCommit(text) } }
    LaunchedEffect(value, commits) { text = value; sent = value }
    DisposableEffect(Unit) { onDispose { commit() } }
    OutlinedTextField(text, { text = it }, modifier.onFocusChanged { st -> if (!st.isFocused) commit() },
        label = label, placeholder = placeholder, singleLine = true, colors = tfColors())
}

@Composable internal fun Fld(label: String, value: String, onChange: (String) -> Unit) {
    OutlinedTextField(value, onChange, Modifier.fillMaxWidth().padding(vertical = 3.dp), label = { Text(label) }, singleLine = true, colors = tfColors())
}

/**
 * A port typed into a local draft, as DraftField does, and handed over only when
 * editing ends and the number is one: 1–65535, or empty (0) where [allowNone] says
 * no such listener is fine. Anything else puts the stored port back.
 *
 * It used to write the store on each keystroke from a field fed the stored
 * number: where nothing redrew the screen the field snapped back, while the store
 * kept what had been typed after it ("600015").
 */
@Composable internal fun PortField(label: String, value: Int, modifier: Modifier = Modifier, allowNone: Boolean = false, onCommit: (Int) -> Unit) {
    val shown = if (value > 0) value.toString() else ""
    var text by remember { mutableStateOf(shown) }
    var sent by remember { mutableStateOf(shown) }
    var commits by remember { mutableIntStateOf(0) }
    // the dispose below keeps the first composition's lambdas: this one reaches the latest onCommit
    val latest = rememberUpdatedState(onCommit)
    val commit: () -> Unit = {
        if (text != sent) {
            val n = text.toIntOrNull() ?: 0
            if (n in 1..65535 || (n == 0 && allowNone)) {
                text = if (n > 0) n.toString() else ""
                sent = text
                latest.value.invoke(n)
            } else {
                sent = text
                commits++   // not a port: nothing is written, and the LaunchedEffect puts the stored one back
            }
        }
    }
    LaunchedEffect(value, commits) { val v = if (value > 0) value.toString() else ""; text = v; sent = v }
    DisposableEffect(Unit) { onDispose { commit() } }
    OutlinedTextField(text, { v: String -> text = v.filter { c: Char -> c.isDigit() }.take(5) }, modifier.onFocusChanged { st -> if (!st.isFocused) commit() },
        label = { Text(label) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), colors = tfColors())
}

@Composable internal fun DropPick(label: String, options: List<Pair<String, String>>, current: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.padding(vertical = 4.dp)) {
        OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) { Text((options.firstOrNull { it.first == current }?.second ?: label), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis); Icon(Icons.Filled.ArrowDropDown, null) }
        DropdownMenu(open, { open = false }) { options.forEach { (v, l) -> DropdownMenuItem(text = { Text(l) }, onClick = { onPick(v); open = false }) } }
    }
}

/**
 * A DropPick whose list is built only while its menu is open (plan 05 A2): the
 * routing screen built every server, chain and group list 3 + 2R times per
 * redraw for menus nobody had opened. [shown]: the closed button's words for
 * [current] (shownTarget and its kin), null for [label].
 */
@Composable internal fun LazyDropPick(label: String, options: () -> List<Pair<String, String>>, current: String, shown: String?, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.padding(vertical = 4.dp)) {
        OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) { Text(shown ?: label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis); Icon(Icons.Filled.ArrowDropDown, null) }
        DropdownMenu(open, { open = false }) {
            // composed only while the menu is shown: built once per opening, from the store as it is then
            val list = remember { options() }
            list.forEach { (v, l) -> DropdownMenuItem(text = { Text(l) }, onClick = { onPick(v); open = false }) }
        }
    }
}

@Composable internal fun EmptyHint(text: String) { Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { Text(text, color = MUTED) } }

@Composable internal fun tfColors() = OutlinedTextFieldDefaults.colors(focusedBorderColor = PRIMARY, unfocusedBorderColor = STROKE, focusedTextColor = TXT, unfocusedTextColor = TXT, cursorColor = PRIMARY)
