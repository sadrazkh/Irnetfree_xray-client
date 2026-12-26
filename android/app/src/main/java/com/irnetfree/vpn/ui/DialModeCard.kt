package com.irnetfree.vpn.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.vpn.XrayPattnCore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/*
 * The editor's dialMode card (the desktop's src/renderer/dialModeCard.js):
 * Xray-PattN's dialMode chosen part by part instead of typed — off, the Decoy222
 * SNI spoof, OOB bytes, a TTL per write, or a value of one's own — with the text
 * it makes under it, free to edit and read back into the parts
 * (core/DialModeBuilder.kt), and "find a way that works" (core/DialModeFinder.kt).
 */

/**
 * What the card holds while its sheet is open. It lives with the sheet
 * ([rememberDialModeHost]), not with the card: another tab takes the card off the
 * screen, neither its parts nor a run going on. The dialMode itself is the
 * draft's ([draft], "dialMode"); [parts] follow it.
 *
 * [problem]: shows what is wrong with a draft's other fields, true when something
 * is; [record]: the server a draft makes, as Save builds it, stored nowhere.
 */
internal class DialModeHost(
    private val store: Store,
    private val ctx: Context,
    private val scope: CoroutineScope,
    private val draft: SnapshotStateMap<String, String>,
    private val problem: (Map<String, String>) -> Boolean,
    private val record: (Map<String, String>) -> ServerConfig
) {
    /** The draft's dialMode, as it is written. */
    val text: String get() = draft["dialMode"] ?: ""
    var parts: DialModeBuilder.Parts by mutableStateOf(DialModeBuilder.model(draft["dialMode"]))
        private set
    /** Is the fine-tuning open; is a name for a value being asked. */
    var more: Boolean by mutableStateOf(false)
    var naming: Boolean by mutableStateOf(false)
    /** The finder's lines, and whether it is at work. */
    var rows: List<DialModeFinder.Row> by mutableStateOf(emptyList<DialModeFinder.Row>())
        private set
    var busy: Boolean by mutableStateOf(false)
        private set

    /** The text [parts] were last settled for: any other one was written past the card. */
    private var seen: String = draft["dialMode"] ?: ""
    /** What each kind held when another was picked, for when it is picked again. */
    private val kept = HashMap<String, DialModeBuilder.Parts>()
    /** Has the text been typed in since it was last read whole ([leave])? */
    private var typed = false
    private var job: Job? = null

    /** The person's own decoy names and values, as the store has them now. */
    fun ownNames(): List<String> = DialModeBuilder.ownNames(store.settings.dialModeNames)
    fun ownPresets(): List<DialModePreset> = DialModeBuilder.ownPresets(store.settings.dialModePresets)

    private fun put(v: String) { seen = v; draft["dialMode"] = v }

    /** The parts, and the text they make. */
    fun change(p: DialModeBuilder.Parts) { parts = p; put(DialModeBuilder.compose(p)) }

    /** Another kind: with what it held before, or its first value. */
    fun pick(kind: String) {
        val now = parts
        if (kind == now.kind) return
        kept[now.kind] = now
        val was = if (kind == DialModeBuilder.CUSTOM) null else kept[kind]
        change(was ?: DialModeBuilder.start(kind, ownNames(), text))
    }

    /** A whole value: a ready-made one, or the finder's. */
    fun take(value: String) {
        val now = parts
        kept[now.kind] = now
        change(DialModeBuilder.model(value))
    }

    /** The text changed past the card (another protocol, the Simple view and back): the parts are its. */
    fun follow(now: String) {
        if (now == seen) return
        seen = now
        parts = DialModeBuilder.model(now)
    }

    /**
     * Typed in the text itself, which stays as it is typed: the parts follow a
     * value the core takes and wait while it is not one; "custom" stays custom.
     */
    fun type(v: String) {
        typed = true
        put(v)
        val m = DialModeBuilder.model(v)
        if (parts.kind == DialModeBuilder.CUSTOM) parts = DialModeBuilder.Parts(DialModeBuilder.CUSTOM, text = v.trim())
        else if (m.kind != DialModeBuilder.CUSTOM && m.kind != DialModeBuilder.OFF) parts = m
    }

    /** Done typing: an emptied text is off, one the core refuses is custom. */
    fun leave() {
        if (!typed) return
        typed = false
        val m = DialModeBuilder.model(text)
        if (m.kind == DialModeBuilder.OFF) { parts = m; put("") }
        else if (m.kind != parts.kind && parts.kind != DialModeBuilder.CUSTOM) parts = m
    }

    /* what is one's own: settings the editor alone reads, saved into the store's current ones (Store.updateSettings) */

    private fun saveNames(names: List<String>) {
        store.updateSettings { s: AppSettings -> s.copy(dialModeNames = DialModeBuilder.ownNames(names)) }
        AppWork.touch()
    }
    private fun savePresets(presets: List<DialModePreset>) {
        store.updateSettings { s: AppSettings -> s.copy(dialModePresets = DialModeBuilder.ownPresets(presets)) }
        AppWork.touch()
    }
    fun keepName(name: String) = saveNames(listOf(name) + ownNames())
    fun dropName(name: String) = saveNames(ownNames().filter { n: String -> n != name })
    /** The value there is now, kept under [name] (its own text when that is empty). */
    fun keepValue(name: String) {
        val value = text.trim()
        savePresets(listOf(DialModePreset(name, value)) + ownPresets().filter { p: DialModePreset -> p.value != value })
        naming = false
    }
    fun dropValue(value: String) = savePresets(ownPresets().filter { p: DialModePreset -> p.value != value })

    /**
     * "Find a way that works" ([names]: the names, with the way chosen): the draft
     * as it is now, each try measured on a throwaway core of its own, nothing
     * stored. Another field's mistake is shown first, and nothing is tried.
     */
    fun find(names: Boolean) {
        if (busy) return
        val base = HashMap<String, String>(draft)
        base["dialMode"] = ""
        if (problem(base)) return
        val tries = DialModeFinder.tries(parts, ownNames(), names)
        rows = tries.map { one: DialModeFinder.Try -> DialModeFinder.Row(one) }
        busy = true
        job = scope.launch {
            DialModeFinder.walk(
                tries,
                measure = { one: DialModeFinder.Try -> measure(base, one) },
                show = { now: List<DialModeFinder.Row> -> rows = now }
            )
            busy = false
        }
    }

    /**
     * Stop: the lines end here at once. A measurement already on its way finishes
     * behind them, its core stopped and the lock given back (realDelayThrough); a
     * run started meanwhile waits for it.
     */
    fun stop() {
        job?.cancel()
        job = null
        if (busy) {
            rows = DialModeFinder.stopped(rows)
            busy = false
        }
    }

    /**
     * One try. A dialMode is Xray-PattN's alone: without it on this device nothing
     * is measured — the official core would answer though no decoy went out
     * (XrayTester.start refuses it as well) — nor is one the connect refuses.
     */
    private suspend fun measure(base: Map<String, String>, one: DialModeFinder.Try): DialModeFinder.Answer {
        val d = HashMap<String, String>(base)
        d["dialMode"] = one.ask
        val rec: ServerConfig = try { record(d) } catch (e: Exception) {
            return DialModeFinder.Answer(false, error = e.message ?: t("ed.saveFailed"), last = true)
        }
        if (one.ask.isNotEmpty()) {
            val bundled: Boolean = withContext(Dispatchers.IO) { XrayPattnCore.available(ctx) }
            if (!bundled) return DialModeFinder.Answer(false, error = tf("engine.pattnMissing", "name" to rec.name.ifBlank { rec.address }), last = true)
            val why: String? = DialMode.planRefusal(ConnectionPlan.Single(rec), Words.SHOWN)
            if (why != null) return DialModeFinder.Answer(false, error = why)
        }
        val ms: Long = try { realDelayThrough(ctx, rec) } catch (e: CancellationException) { throw e } catch (e: Throwable) { -1L }
        return if (ms >= 0L) DialModeFinder.Answer(true, ms) else DialModeFinder.Answer(false)
    }
}

/** The host of a sheet's draft, one per [key]: a sheet that closes, or another key, ends its run. */
@Composable internal fun rememberDialModeHost(
    key: String, store: Store, draft: SnapshotStateMap<String, String>,
    problem: (Map<String, String>) -> Boolean, record: (Map<String, String>) -> ServerConfig
): DialModeHost {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    // the sheet's words of now, not of when the host was made: the form changes under them
    val latestProblem = rememberUpdatedState(problem)
    val latestRecord = rememberUpdatedState(record)
    val host = remember(key) {
        DialModeHost(store, ctx, scope, draft,
            { d: Map<String, String> -> latestProblem.value.invoke(d) },
            { d: Map<String, String> -> latestRecord.value.invoke(d) })
    }
    DisposableEffect(host) { onDispose { host.stop() } }
    return host
}

/** The whole card for the draft's dialMode; [label]: the field's, [fld]: the table's. */
@Composable internal fun DialModeCard(label: String, fld: SfField, host: DialModeHost) {
    observeStore()   // one's own names and values
    val text = host.text
    LaunchedEffect(text) { host.follow(text) }
    val m = host.parts
    val kind = m.kind
    // the finder and its Stop are Decoy222's: another kind ends a run
    LaunchedEffect(kind) { if (kind != DialModeBuilder.DECOY) host.stop() }
    Column(
        Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(RoundedCornerShape(12.dp)).background(TILE)
            .border(1.dp, STROKE, RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 10.dp)
    ) {
        Text(label, color = TXT, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        DmChoices(DialModeBuilder.KINDS.map { k: String -> Pair(k, t("edit.dm.kind.$k")) }, kind) { k: String -> host.pick(k) }
        DmHint(t("edit.dm.what.$kind"))
        if (kind == DialModeBuilder.DECOY) DmDecoy(host)
        if (kind == DialModeBuilder.OOB || kind == DialModeBuilder.TTL) {
            DmLabel(t("edit.dm.${kind}List") + " · $kind")
            DmField(m.list, if (kind == DialModeBuilder.OOB) "0,0" else "1,10", KeyboardType.Ascii, Modifier.fillMaxWidth()) { v: String -> host.change(host.parts.copy(list = v)) }
            DmHint(t("edit.dm.${kind}List.hint"))
        }
        if (kind != DialModeBuilder.OFF) DmValue(fld, host)
        DmReady(fld, host)
        if (kind == DialModeBuilder.DECOY) DmFinder(host)
    }
}

/* ------------------------------ the card's parts ------------------------------ */

/** A Latin value inside a line of the app's language. */
private fun dmLtr(s: String): String = I18n.ltrIn(I18n.rtl, s)

@Composable private fun DmLabel(text: String) { Text(text, color = MUTED, fontSize = 11.sp, modifier = Modifier.padding(top = 10.dp)) }

@Composable private fun DmHint(text: String) { Text(text, color = MUTED, fontSize = 11.sp) }

/** One of several, as a row of chips that scrolls sideways. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun DmChoices(options: List<Pair<String, String>>, current: String, onPick: (String) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for ((id, word) in options) FilterChip(id == current, { onPick(id) }, { Text(word, fontSize = 12.sp) })
    }
}

/** A name or a value to pick; with [onRemove], a × that takes it off the person's own list. */
@Composable private fun DmChip(word: String, on: Boolean, onPick: () -> Unit, onRemove: (() -> Unit)?) {
    val shape = RoundedCornerShape(8.dp)
    Row(Modifier.clip(shape).background(if (on) PRIMARY_TINT else CARD).border(1.dp, if (on) PRIMARY else STROKE, shape), verticalAlignment = Alignment.CenterVertically) {
        Text(
            dmLtr(word), color = if (on) PRIMARY else TXT2, fontSize = 12.sp, maxLines = 1,
            modifier = Modifier.clickable { onPick() }.padding(start = 12.dp, end = if (onRemove == null) 12.dp else 6.dp, top = 8.dp, bottom = 8.dp)
        )
        if (onRemove != null) {
            val says = tf("edit.dm.remove", "name" to word)
            Text(
                "×", color = MUTED, fontSize = 14.sp,
                modifier = Modifier.clickable { onRemove() }.semantics { contentDescription = says }.padding(start = 8.dp, end = 12.dp, top = 7.dp, bottom = 7.dp)
            )
        }
    }
}

/** A name, a number or a value: left to right in either language. */
@Composable private fun DmField(value: String, placeholder: String, keyboard: KeyboardType, modifier: Modifier, onChange: (String) -> Unit) {
    LtrBlock {
        OutlinedTextField(
            value, onChange, modifier.padding(vertical = 3.dp),
            textStyle = TextStyle(fontFamily = MONO, fontSize = 12.sp, color = TXT),
            placeholder = { Text(placeholder, color = MUTED, fontSize = 12.sp, fontFamily = MONO) },
            keyboardOptions = KeyboardOptions(keyboardType = keyboard), singleLine = true, colors = tfColors()
        )
    }
}

/** Decoy222's parts: the site (or the bytes), the method, and the fine-tuning folded away. */
@Composable private fun DmDecoy(host: DialModeHost) {
    val m = host.parts
    if (m.method == "hex") {
        DmLabel(t("edit.dm.hexBytes") + " · hex")
        DmField(m.hex, "160301…", KeyboardType.Ascii, Modifier.fillMaxWidth()) { v: String ->
            host.change(host.parts.copy(hex = v.filter { c: Char -> !c.isWhitespace() }.removePrefix("0x")))
        }
        DmHint(t("edit.dm.hexBytes.hint"))
    } else {
        val own = host.ownNames()
        val name = m.name.trim().lowercase()
        DmLabel(t("edit.dm.name") + " · SNI")
        DmField(m.name, DialModeBuilder.NAMES[0], KeyboardType.Uri, Modifier.fillMaxWidth()) { v: String -> host.change(host.parts.copy(name = v.trim())) }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (DialModeBuilder.keeps(name) && name !in own) TextButton(onClick = { host.keepName(name) }) { Text(t("edit.dm.keepName"), color = PRIMARY, fontSize = 12.sp) }
            for (n in own) DmChip(n, n == name, { host.change(host.parts.copy(name = n)) }, { host.dropName(n) })
            for (n in DialModeBuilder.NAMES) DmChip(n, n == name, { host.change(host.parts.copy(name = n)) }, null)
        }
        DmHint(t("edit.dm.name.hint"))
    }
    DmLabel(t("edit.dm.method") + " · method")
    DmChoices(DialMode.METHODS.map { x: String -> Pair(x, x) }, m.method) { x: String -> host.change(host.parts.copy(method = x)) }
    DmHint(t("edit.dm.m.${m.method}"))
    DmTune(host)
}

/** How the decoy stays away from the server, how the real hello is cut, strict: folded, said in one line. */
@Composable private fun DmTune(host: DialModeHost) {
    val m = host.parts
    Row(Modifier.fillMaxWidth().padding(top = 6.dp).clickable { host.more = !host.more }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(t("edit.dm.more"), color = TXT, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        Text(dmLtr(DialModeBuilder.tuned(m)), color = MUTED, fontSize = 11.sp, fontFamily = MONO, modifier = Modifier.weight(1f).padding(horizontal = 8.dp))
        Icon(if (host.more) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown, null, tint = MUTED, modifier = Modifier.size(20.dp))
    }
    if (!host.more) return
    val drops = DialModeBuilder.dropsOf(m.method)
    val drop = if (m.drop in drops) m.drop else "auto"
    DmLabel(t("edit.dm.drop") + " · drop")
    DmChoices(drops.map { x: String -> Pair(x, if (x == "ttl") "TTL" else x) }, drop) { x: String ->
        val now = host.parts
        host.change(now.copy(drop = x, ttl = if (x == "ttl") now.ttl.ifEmpty { "10" } else now.ttl))
    }
    if (drop == "ttl") DmField(m.ttl, "10", KeyboardType.Number, Modifier.width(120.dp)) { v: String -> host.change(host.parts.copy(ttl = v.trim())) }
    DmHint(t(if (m.method == "embed" && drop == "auto") "edit.dm.drop.auto.embed" else "edit.dm.drop.$drop"))
    if (m.method in DialMode.CUT_METHODS) {
        DmLabel(t("edit.dm.cut") + " · cut")
        DmChoices(listOf(Pair("", t("edit.dm.cut.none"))) + DialMode.CUTS.map { x: String -> Pair(x, x) }, m.cut) { x: String -> host.change(host.parts.copy(cut = x)) }
        DmHint(t("edit.dm.cut.hint"))
    }
    SwitchRow(t("edit.dm.strict") + " · strict", m.strict) { on: Boolean -> host.change(host.parts.copy(strict = on)) }
    DmHint(t("edit.dm.strict.hint"))
    // Windows' own: shown only to take off a value that came with it
    if (m.transmitFile) {
        SwitchRow(t("edit.dm.transmitFile") + " · transmitfile", true) { on: Boolean -> host.change(host.parts.copy(transmitFile = on)) }
        DmHint(t("edit.dm.transmitFile.hint"))
    }
}

/** The text itself: what the parts make, free to edit, with what the core reads of it — and keeping it for later. */
@Composable private fun DmValue(fld: SfField, host: DialModeHost) {
    val ctx = LocalContext.current
    val text = host.text
    var inside by remember { mutableStateOf(false) }
    DmLabel(t("edit.dm.value") + " · " + fld.key)
    DmField(text, fld.placeholder, KeyboardType.Uri, Modifier.fillMaxWidth().onFocusChanged { st ->
        if (st.isFocused) { inside = true } else if (inside) { inside = false; host.leave() }
    }) { v: String -> host.type(v) }
    for (r in DialModeBuilder.readBack(text, Words.SHOWN)) {
        val color: Color = if (r.bad) BAD else if (r.main) PRIMARY else MUTED
        Text(r.text, color = color, fontSize = 11.sp)
    }
    if (host.naming) {
        var name by remember { mutableStateOf("") }
        OutlinedTextField(
            name, { v: String -> name = v.take(DialModeBuilder.PRESET_NAME_MAX) }, Modifier.fillMaxWidth().padding(vertical = 3.dp),
            label = { Text(t("edit.dm.presetName")) }, singleLine = true, colors = tfColors()
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { host.keepValue(name) }) { Text(t("btn.save"), color = PRIMARY, fontSize = 12.sp) }
            TextButton(onClick = { host.naming = false }) { Text(t("btn.cancel"), color = MUTED, fontSize = 12.sp) }
        }
    } else {
        TextButton(onClick = {
            val p = DialMode.parse(host.text.trim())
            val bad: String? = if (p == null) "unknown" else p.bad
            if (bad != null) { Toast.makeText(ctx, t(DialMode.reasonKey(bad)), Toast.LENGTH_LONG).show() } else { host.naming = true }
        }) { Text(t("edit.dm.save"), color = PRIMARY, fontSize = 12.sp) }
    }
}

/** The ready-made values: the person's own, then PattNG's (the table's `presets`). */
@Composable private fun DmReady(fld: SfField, host: DialModeHost) {
    val now = host.text.trim()
    DmLabel(t("edit.dm.ready"))
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        for (p in host.ownPresets()) DmChip(p.name, p.value == now, { host.take(p.value) }, { host.dropValue(p.value) })
        for (p in fld.presets) DmChip(p.name, p.value == now, { host.take(p.value) }, null)
    }
}

/** "Find a way that works": the ways of the name chosen, or the names of the way chosen, one after another. */
@Composable private fun DmFinder(host: DialModeHost) {
    val busy = host.busy
    val rows = host.rows
    HorizontalDivider(Modifier.padding(top = 8.dp, bottom = 4.dp), color = STROKE)
    if (busy) {
        OutlinedButton(onClick = { host.stop() }, modifier = Modifier.fillMaxWidth()) { Text(t("edit.dm.stop"), fontSize = 13.sp) }
    } else {
        OutlinedButton(onClick = { host.find(false) }, modifier = Modifier.fillMaxWidth()) { Text(t("edit.dm.find"), fontSize = 13.sp) }
        if (host.parts.method != "hex") TextButton(onClick = { host.find(true) }) { Text(t("edit.dm.findNames"), color = PRIMARY, fontSize = 12.sp) }
    }
    DmHint(t("edit.dm.find.hint"))
    val summary = if (busy) "" else DialModeFinder.summary(rows, Words.SHOWN)
    for (r in rows) DmResult(r, summary) { host.take(r.tried.use) }
    if (summary.isNotEmpty()) Text(summary, color = TXT2, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
}

/** One line of the finder: what was tried, what came back, and "Use" where it answered; [summary] is not said twice. */
@Composable private fun DmResult(r: DialModeFinder.Row, summary: String, onUse: () -> Unit) {
    val said: String = when (r.state) {
        DialModeFinder.State.OK -> dmLtr("${r.ms} ms")
        DialModeFinder.State.RUNNING -> t("edit.dm.running")
        DialModeFinder.State.FAIL -> if (r.error.isNotEmpty()) "✗" else t("edit.dm.noAnswer")
        DialModeFinder.State.SKIPPED -> "—"
        DialModeFinder.State.WAIT -> "…"
    }
    val color: Color = when (r.state) {
        DialModeFinder.State.OK -> latColor(r.ms)
        DialModeFinder.State.FAIL -> BAD
        DialModeFinder.State.RUNNING -> AMBER
        else -> MUTED
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(if (r.tried.key.isNotEmpty()) t(r.tried.key) else dmLtr(r.tried.text), color = TXT, fontSize = 12.sp)
            if (r.tried.use.isNotEmpty()) Text(dmLtr(r.tried.use), color = MUTED, fontSize = 10.sp, fontFamily = MONO)
            if (r.error.isNotEmpty() && r.error != summary) Text(r.error, color = MUTED, fontSize = 10.sp)
        }
        Text(said, color = color, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 8.dp))
        if (r.state == DialModeFinder.State.OK) TextButton(onClick = onUse) { Text(t("edit.dm.use"), color = PRIMARY, fontSize = 12.sp) }
    }
}
