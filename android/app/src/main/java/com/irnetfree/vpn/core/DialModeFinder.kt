package com.irnetfree.vpn.core

/**
 * "Find a way that works" on the editor's dialMode card (ui/DialModeCard.kt):
 * what is tried and in what order, how a run goes on and ends, and what is said
 * under it — the desktop's dmTries, dmFind and dmSummary (dialModeCard.js).
 * What measures one try is handed in, so the tests run it without a core.
 */
object DialModeFinder {
    /**
     * One try. [key]: the i18n key of its name — or [text], the name itself.
     * [use]: what "Use" writes, "" for the server without a dialMode. [ask]: what
     * is measured: with `strict`, so an answer means the decoy went out.
     */
    data class Try(val key: String, val text: String, val use: String, val ask: String)

    enum class State { WAIT, RUNNING, OK, FAIL, SKIPPED }

    /**
     * What came back for one try: [ms] when it [ok]. [error]: why it was not
     * measured, in words; empty for no answer. [last]: none of the others would
     * say anything else (no Xray-PattN on this device, a form that makes no server).
     */
    data class Answer(val ok: Boolean, val ms: Long = 0L, val error: String = "", val last: Boolean = false)

    /** One line of the run: the try, where it is, what came back. */
    data class Row(val tried: Try, val state: State = State.WAIT, val ms: Long = 0L, val error: String = "")

    /**
     * What a run tries, in order: the server without a dialMode first (is a spoof
     * needed at all?), then the value the card holds and the ways of its name
     * (DialModeBuilder.ways) — or, [names], every name with the way it holds: its
     * own, the person's ([own]), the built-in ones. The person's own `strict` stays
     * in [Try.use]; the one only the test adds does not. A hex decoy has no name:
     * it alone.
     */
    fun tries(m: DialModeBuilder.Parts, own: List<String>, names: Boolean): List<Try> {
        val out = ArrayList<Try>()
        out.add(Try("edit.dm.plain", "", "", ""))
        fun add(value: String, key: String, text: String) {
            val use = if (m.strict) DialModeBuilder.strictly(value) else value
            if (out.none { r: Try -> r.use == use }) out.add(Try(key, text, use, DialModeBuilder.strictly(value)))
        }
        if (m.method == "hex") {
            add(DialModeBuilder.compose(m), "", "hex")
        } else if (names) {
            for (n in listOf(m.name) + own + DialModeBuilder.NAMES) if (n.isNotEmpty()) add(DialModeBuilder.compose(m.copy(name = n)), "", n)
        } else {
            add(DialModeBuilder.compose(m), "edit.dm.now", "")
            for (w in DialModeBuilder.ways(m)) add(w.value, "edit.dm.w." + w.id, "")
        }
        return out
    }

    /**
     * The [tries], one after another: [show] hears the lines each time one of them
     * moves. An [Answer.last] ends the run, the rest skipped. Cancelled from
     * outside, it stops where it is ([stopped] then says so in the lines).
     */
    suspend fun walk(tries: List<Try>, measure: suspend (Try) -> Answer, show: (List<Row>) -> Unit): List<Row> {
        val rows = ArrayList<Row>()
        for (one in tries) rows.add(Row(one))
        for (i in rows.indices) {
            rows[i] = rows[i].copy(state = State.RUNNING)
            show(ArrayList(rows))
            val a: Answer = measure(rows[i].tried)
            rows[i] = rows[i].copy(state = if (a.ok) State.OK else State.FAIL, ms = a.ms, error = a.error)
            show(ArrayList(rows))
            if (a.last) break
        }
        val done = stopped(rows)
        show(done)
        return done
    }

    /** The lines of a run that ended here: what was not finished is skipped. */
    fun stopped(rows: List<Row>): List<Row> =
        rows.map { r: Row -> if (r.state == State.WAIT || r.state == State.RUNNING) r.copy(state = State.SKIPPED) else r }

    /**
     * What a finished run says under its lines: how many of the decoys answered —
     * or why none did: one reason for all of them (no Xray-PattN, a fragment beside
     * it), or that the server works without one, or not at all. "" when none was tried.
     */
    fun summary(rows: List<Row>, words: Words): String {
        val asked = rows.filter { r: Row -> r.state == State.OK || r.state == State.FAIL }
        val decoys = asked.filter { r: Row -> r.tried.use.isNotEmpty() }
        val ok = decoys.count { r: Row -> r.state == State.OK }
        if (ok > 0) return words.of("edit.dm.some", "ok" to ok, "n" to decoys.size)
        // a form that makes no server fails on the first line already, before any decoy
        val plain = asked.firstOrNull { r: Row -> r.tried.use.isEmpty() }
        if (plain != null && plain.error.isNotEmpty()) return plain.error
        if (decoys.isEmpty()) return ""
        val why = decoys.map { r: Row -> r.error }.distinct()
        if (why.size == 1 && why[0].isNotEmpty()) return why[0]
        return words.of(if (plain != null && plain.state == State.OK) "edit.dm.noneButPlain" else "edit.dm.none")
    }
}
