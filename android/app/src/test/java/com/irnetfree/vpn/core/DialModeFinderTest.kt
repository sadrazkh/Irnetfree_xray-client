package com.irnetfree.vpn.core

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * "Find a way that works" (DialModeFinder.kt): what is tried, how a run goes on
 * and ends, what is said under it — the desktop's cases (tests/dialModeCard.test.js).
 * No core runs here: the answers are given.
 */
class DialModeFinderTest {
    private fun tries(v: String, names: Boolean = false, own: List<String> = emptyList()): List<DialModeFinder.Try> =
        DialModeFinder.tries(DialModeBuilder.model(v), own, names)
    private fun asked(list: List<DialModeFinder.Try>): List<String> = list.map { x: DialModeFinder.Try -> x.ask }

    /** A run over [list], each try answered by [answer]: the lines at its end. */
    private fun runOf(list: List<DialModeFinder.Try>, answer: (DialModeFinder.Try) -> DialModeFinder.Answer): List<DialModeFinder.Row> =
        runBlocking { DialModeFinder.walk(list, { x: DialModeFinder.Try -> answer(x) }, { _: List<DialModeFinder.Row> -> }) }

    @Test fun thePlainServerFirst_thenTheOneChosen_thenEachWay_withStrictAsked() {
        val list = tries("Decoy222.swap.auto.chatgpt.com")
        assertEquals("the one chosen now, not twice", listOf("", "Decoy222.strict.swap.auto.chatgpt.com", "Decoy222.strict.auto.chatgpt.com", "Decoy222.strict.cut3.auto.chatgpt.com",
            "Decoy222.strict.md5.chatgpt.com", "Decoy222.strict.ipopt.chatgpt.com", "Decoy222.strict.get.auto.chatgpt.com", "Decoy222.strict.post.auto.chatgpt.com",
            "Decoy222.strict.embed.auto.chatgpt.com"), asked(list))
        assertEquals(listOf("edit.dm.plain", "edit.dm.now", "edit.dm.w.hello"), list.take(3).map { x: DialModeFinder.Try -> x.key })
        // "Use" writes it as the person would have it: without the strict only the test added
        assertEquals("", list[0].use)
        assertEquals("Decoy222.md5.chatgpt.com", list[4].use)
        // a strict of their own stays
        for (x in tries("Decoy222.strict.auto.chatgpt.com").drop(1)) assertEquals(x.ask, x.use)
        // TransmitFile has no md5
        val tf = tries("Decoy222.transmitfile.auto.chatgpt.com")
        assertTrue(asked(tf).toString(), asked(tf).none { v: String -> v.contains("md5") } && asked(tf).drop(1).all { v: String -> v.startsWith("Decoy222.strict.transmitfile.") })
        // a decoy of one's own bytes has no name to try: it alone
        assertEquals(listOf("", "Decoy222.strict.hex.auto.160301000102"), asked(tries("Decoy222.hex.160301000102")))
        assertEquals(2, tries("Decoy222.hex.160301000102", names = true).size)
    }

    @Test fun theNames_withTheWayChosen() {
        val list = tries("Decoy222.strict.17.first.example", names = true, own = listOf("mine.example"))
        assertEquals(listOf("", "Decoy222.strict.17.first.example", "Decoy222.strict.17.mine.example", "Decoy222.strict.17.chatgpt.com"), asked(list).take(4))
        assertEquals(3 + DialModeBuilder.NAMES.size, list.size)
        assertEquals(listOf("first.example", "mine.example", "chatgpt.com"), list.drop(1).take(3).map { x: DialModeFinder.Try -> x.text })
        // a name of the list that is the one chosen is not tried twice
        assertEquals(1 + DialModeBuilder.NAMES.size, tries("Decoy222.auto.chatgpt.com", names = true).size)
    }

    @Test fun oneAfterAnother_eachMoveShown() {
        val list = tries("Decoy222.auto.chatgpt.com").take(3)
        val order = ArrayList<String>()
        val shown = ArrayList<List<DialModeFinder.State>>()
        val end: List<DialModeFinder.Row> = runBlocking {
            DialModeFinder.walk(list,
                { x: DialModeFinder.Try -> order.add(x.ask); if (x.ask.isEmpty()) DialModeFinder.Answer(false) else DialModeFinder.Answer(true, 91L) },
                { now: List<DialModeFinder.Row> -> shown.add(now.map { r: DialModeFinder.Row -> r.state }) })
        }
        assertEquals(asked(list), order)
        assertEquals(listOf(DialModeFinder.State.RUNNING, DialModeFinder.State.WAIT, DialModeFinder.State.WAIT), shown[0])
        assertEquals(listOf(DialModeFinder.State.FAIL, DialModeFinder.State.RUNNING, DialModeFinder.State.WAIT), shown[2])
        assertEquals(listOf(DialModeFinder.State.FAIL, DialModeFinder.State.OK, DialModeFinder.State.OK), end.map { r: DialModeFinder.Row -> r.state })
        assertEquals(91L, end[1].ms)
        assertEquals(Words.EN.of("edit.dm.some", "ok" to 2, "n" to 2), DialModeFinder.summary(end, Words.EN))
    }

    @Test fun whatWouldAnswerForAllOfThemEndsTheRun_saidOnce() {
        var measured = 0
        val none = runOf(tries("Decoy222.auto.chatgpt.com")) { x: DialModeFinder.Try ->
            measured += 1
            if (x.ask.isEmpty()) DialModeFinder.Answer(false) else DialModeFinder.Answer(false, error = "no core", last = true)
        }
        assertEquals("none of the others would say anything else", 2, measured)
        assertEquals("no core", DialModeFinder.summary(none, Words.EN))
        assertTrue(none.drop(2).all { r: DialModeFinder.Row -> r.state == DialModeFinder.State.SKIPPED })
        // a form that makes no server says so on its first line
        val form = runOf(tries("Decoy222.auto.chatgpt.com")) { _: DialModeFinder.Try -> DialModeFinder.Answer(false, error = "no address", last = true) }
        assertEquals("no address", DialModeFinder.summary(form, Words.EN))
    }

    @Test fun whatIsSaidWhenNoDecoyAnswered() {
        val list = tries("Decoy222.auto.chatgpt.com")
        val plainOk = runOf(list) { x: DialModeFinder.Try -> if (x.ask.isEmpty()) DialModeFinder.Answer(true, 80L) else DialModeFinder.Answer(false) }
        assertEquals(Words.EN.of("edit.dm.noneButPlain"), DialModeFinder.summary(plainOk, Words.EN))
        val nothing = runOf(list) { _: DialModeFinder.Try -> DialModeFinder.Answer(false) }
        assertEquals(Words.EN.of("edit.dm.none"), DialModeFinder.summary(nothing, Words.EN))
        assertEquals("", DialModeFinder.summary(emptyList(), Words.EN))
    }

    @Test fun stopped_whatWasNotFinishedIsSkipped() {
        val list = tries("Decoy222.auto.chatgpt.com").take(3)
        val rows = listOf(DialModeFinder.Row(list[0], DialModeFinder.State.OK, 50L), DialModeFinder.Row(list[1], DialModeFinder.State.RUNNING), DialModeFinder.Row(list[2]))
        val end = DialModeFinder.stopped(rows)
        assertEquals(listOf(DialModeFinder.State.OK, DialModeFinder.State.SKIPPED, DialModeFinder.State.SKIPPED), end.map { r: DialModeFinder.Row -> r.state })
        assertEquals("no decoy was measured: nothing is said", "", DialModeFinder.summary(end, Words.EN))
    }
}
