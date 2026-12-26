package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject

/** One ready-made dialMode of the person's own (AppSettings.dialModePresets): what it is called, and its value. */
data class DialModePreset(val name: String = "", val value: String = "") {
    fun toJson(): JSONObject = JSONObject().put("name", name).put("value", value)

    companion object {
        /** The entries of a stored list that are objects, as they are (DialModeBuilder.ownPresets cleans them). */
        fun listFrom(a: JSONArray?): List<DialModePreset> {
            val out = ArrayList<DialModePreset>()
            if (a == null) return out
            for (i in 0 until a.length()) {
                val o = a.optJSONObject(i) ?: continue
                out.add(DialModePreset(o.opt("name") as? String ?: "", o.opt("value") as? String ?: ""))
            }
            return out
        }
    }
}

/**
 * The editor's dialMode builder: a value in parts, and back — the desktop's
 * src/renderer/dialMode.js (model, compose, ownNames, ownPresets, ways,
 * strictly), held to the same cases (DialModeBuilderTest,
 * tests/dialModeCard.test.js). The grammar is DialMode's; the card that draws
 * the parts is ui/DialModeCard.kt, what its finder tries is DialModeFinder.kt.
 */
object DialModeBuilder {
    /** The decoy names offered beside one's own: big sites; one that opens without a VPN on the person's network is the one to pick. */
    val NAMES: List<String> = listOf("chatgpt.com", "www.google.com", "www.microsoft.com", "www.cloudflare.com", "www.speedtest.net")
    /** The most names and presets of one's own that are kept. */
    const val OWN_MAX = 40
    /** The longest name a preset is kept under. */
    const val PRESET_NAME_MAX = 40

    const val OFF = "off"
    const val DECOY = "decoy"
    const val OOB = "oob"
    const val TTL = "ttl"
    const val CUSTOM = "custom"
    /** What a dialMode can be, in the order the card offers them. */
    val KINDS: List<String> = listOf(OFF, DECOY, OOB, TTL, CUSTOM)

    private val SPACES = Regex("\\s+")

    /**
     * A dialMode in the parts the card shows. [kind]: one of [KINDS].
     *  - decoy: [method], [drop] ("ttl": the TTL in [ttl]), [name] — or [hex] for
     *    the hex method —, [cut] ("" the default), [strict], [transmitFile];
     *    26.12.15's gone words in 26.12.20's (hostname → swap, auto-ipopt → auto);
     *  - oob, ttl: one option for both families, its [list] as typed ("0,_,8");
     *  - custom: any other [text] — several options, oob4 / ttl6, a value the core refuses.
     */
    data class Parts(
        val kind: String = OFF,
        val method: String = "hello", val drop: String = "auto", val ttl: String = "",
        val name: String = "", val hex: String = "", val cut: String = "",
        val strict: Boolean = false, val transmitFile: Boolean = false,
        val list: String = "", val text: String = ""
    )

    /** The parts of [v]. */
    fun model(v: String?): Parts {
        val s = (v ?: "").trim()
        val p = DialMode.parse(s) ?: return Parts(OFF)
        if (p.bad != null) return Parts(CUSTOM, text = s)
        val d = p.decoy
        if (d != null) {
            return Parts(
                DECOY, method = DialMode.GONE_METHODS[d.method] ?: d.method, drop = DialMode.GONE_DROPS[d.drop] ?: d.drop,
                ttl = if (d.drop == "ttl") d.ttl.toString() else "", name = d.name, hex = d.hex, cut = d.cut,
                strict = d.strict, transmitFile = d.transmitFile
            )
        }
        val only: DialMode.Steps? = if (p.oob.size + p.ttl.size == 1) (p.oob.firstOrNull() ?: p.ttl.firstOrNull()) else null
        if (only != null && only.family.isEmpty()) {
            val list = only.steps.joinToString(",") { n: Int? -> if (n == null) "_" else n.toString() }
            return Parts(if (p.oob.isNotEmpty()) OOB else TTL, list = list)
        }
        return Parts(CUSTOM, text = s)
    }

    /**
     * The parts, as a dialMode: what [model] reads back. The drop is always said,
     * so every Xray-PattN reads the name as a name; the default method and cut are
     * not. A part left empty or out of range stays in the text as it is
     * ("Decoy222.auto."), for the core's own reason (DialMode.parse). What does not
     * go together is left out: a cut with a method that takes none, embed with md5
     * or ipopt (auto is written).
     */
    fun compose(m: Parts): String {
        if (m.kind == OOB || m.kind == TTL) return m.kind + "." + m.list.replace(SPACES, "")
        if (m.kind == CUSTOM) return m.text.trim()
        if (m.kind != DECOY) return ""
        val method = if (m.method in DialMode.METHODS) m.method else "hello"
        val drop = when {
            m.drop == "ttl" -> m.ttl.trim().ifEmpty { "0" }
            method == "embed" -> "auto"
            m.drop in DialMode.DROPS -> m.drop
            else -> "auto"
        }
        val head = listOf(
            DialMode.DECOY, if (m.strict) "strict" else "", if (m.transmitFile) "transmitfile" else "",
            if (m.cut in DialMode.CUTS && method in DialMode.CUT_METHODS) m.cut else "", if (method == "hello") "" else method, drop
        ).filter { x: String -> x.isNotEmpty() }
        return head.joinToString(".") + "." + (if (method == "hex") m.hex else m.name).trim()
    }

    /** May [name] (trimmed, lower-cased) be kept: a host name the core takes, with a dot in it, and none of [NAMES]? */
    fun keeps(name: String): Boolean = DialMode.validName(name) && name.contains('.') && name !in NAMES

    /** One's own decoy names as they are kept: lower-cased, none twice, [OWN_MAX] at most, each one [keeps] takes. */
    fun ownNames(list: List<String>): List<String> {
        val out = ArrayList<String>()
        for (v in list) {
            val n = v.trim().lowercase()
            if (keeps(n) && n !in out && out.size < OWN_MAX) out.add(n)
        }
        return out
    }

    /** One's own dialModes as they are kept: each a value the core takes, none twice; a nameless one is named by its value. */
    fun ownPresets(list: List<DialModePreset>): List<DialModePreset> {
        val out = ArrayList<DialModePreset>()
        for (v in list) {
            val value = v.value.trim()
            val p = DialMode.parse(value)
            if (p == null || p.bad != null || out.size >= OWN_MAX || out.any { x: DialModePreset -> x.value == value }) continue
            out.add(DialModePreset(v.name.trim().take(PRESET_NAME_MAX).ifEmpty { value }, value))
        }
        return out
    }

    /** The parts a kind starts with when it is picked for the first time; [own]: one's own names, [text]: the value there is now. */
    fun start(kind: String, own: List<String>, text: String): Parts = when (kind) {
        DECOY -> Parts(DECOY, name = own.firstOrNull() ?: NAMES[0])
        OOB -> Parts(OOB, list = "0")
        TTL -> Parts(TTL, list = "10")
        CUSTOM -> Parts(CUSTOM, text = text)
        else -> Parts(OFF)
    }

    /** One Decoy222 the finder tries: [id] names it (`edit.dm.w.<id>`). */
    data class Way(val id: String, val value: String)

    /**
     * The Decoy222s "find a way that works" tries for one decoy name, in this
     * order, each with the rest of [m] (transmitfile). [noMd5] and [embedOnly] are
     * the desktop's: no Windows driver for md5, and macOS, which runs embed alone.
     */
    fun ways(m: Parts, noMd5: Boolean = false, embedOnly: Boolean = false): List<Way> {
        val base = Parts(DECOY, name = m.name, transmitFile = m.transmitFile)
        val all = listOf(
            Pair("hello", base), Pair("cut3", base.copy(cut = "cut3")), Pair("swap", base.copy(method = "swap")),
            Pair("md5", base.copy(drop = "md5")), Pair("ipopt", base.copy(drop = "ipopt")),
            Pair("get", base.copy(method = "get")), Pair("post", base.copy(method = "post")), Pair("embed", base.copy(method = "embed"))
        )
        val out = ArrayList<Way>()
        for ((id, parts) in all) {
            if (embedOnly && id != "embed") continue
            if (id == "md5" && (noMd5 || base.transmitFile)) continue
            out.add(Way(id, compose(parts)))
        }
        return out
    }

    /**
     * The same Decoy222 with `strict`: a connection its decoy cannot go ahead of is
     * closed, never sent plain — what a test of it asks. Anything else as it is.
     */
    fun strictly(v: String): String {
        val m = model(v)
        return if (m.kind == DECOY) compose(m.copy(strict = true)) else v
    }

    /** One line of what the core reads of a value: [bad] why it would refuse it, [main] the decoy itself. */
    data class Read(val text: String, val bad: Boolean = false, val main: Boolean = false)

    /**
     * What Xray-PattN reads of [v], under the text as it is typed (the desktop's
     * dialModeChips): its OOB bytes, its TTLs, the decoy's name, 26.12.15's words
     * and what needs a newer core — or why the core would refuse it. Empty for none.
     */
    fun readBack(v: String?, words: Words): List<Read> {
        val p = DialMode.parse((v ?: "").trim()) ?: return emptyList()
        val bad = p.bad
        if (bad != null) return listOf(Read("✗ " + words.of(DialMode.reasonKey(bad)), bad = true))
        val out = ArrayList<Read>()
        if (p.oob.isNotEmpty()) out.add(Read(words.of("edit.dm.oob", "n" to writes(p.oob))))
        if (p.ttl.isNotEmpty()) out.add(Read(words.of("edit.dm.ttl", "n" to writes(p.ttl))))
        val d = p.decoy ?: return out
        out.add(Read(words.of("edit.dm.decoy", "name" to d.name.ifEmpty { "hex" }), main = true))
        if (d.grammar == "old") out.add(Read(words.of("edit.dm.oldWords")))
        if (d.cut.isNotEmpty()) out.add(Read(words.of("edit.dm.cutSince", "cut" to d.cut)))
        if (d.method in DialMode.NEW_ONLY) out.add(Read(words.of("edit.dm.needsNew")))
        return out
    }

    /** The most writes any of these options reaches. */
    private fun writes(list: List<DialMode.Steps>): Int = list.map { s: DialMode.Steps -> s.steps.size }.maxOrNull() ?: 0

    /** The drops [method] takes, "ttl" the TTL of one's own: embed has no md5 and no ipopt. */
    fun dropsOf(method: String): List<String> = if (method == "embed") listOf("auto", "ttl") else listOf("auto", "md5", "ipopt", "ttl")

    /** The fine-tuning said in one line: the drop, the cut and what is switched on. */
    fun tuned(m: Parts): String {
        val out = ArrayList<String>()
        val drop = if (m.drop in dropsOf(m.method)) m.drop else "auto"
        out.add(if (drop == "ttl") "TTL " + m.ttl.ifEmpty { "?" } else drop)
        if (m.cut.isNotEmpty() && m.method in DialMode.CUT_METHODS) out.add(m.cut)
        if (m.strict) out.add("strict")
        if (m.transmitFile) out.add("transmitfile")
        return out.joinToString(" · ")
    }
}
