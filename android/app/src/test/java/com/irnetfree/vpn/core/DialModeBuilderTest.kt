package com.irnetfree.vpn.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The editor's dialMode builder (DialModeBuilder.kt): a value in parts and back,
 * one's own names and values, the ways a finder tries — the desktop's cases
 * (tests/dialModeCard.test.js), so both clients write the same text.
 */
class DialModeBuilderTest {
    private val base = DialModeBuilder.Parts(DialModeBuilder.DECOY, name = "chatgpt.com")

    @Test fun aValueInPartsAndBack() {
        val cases = listOf(
            Triple("", DialModeBuilder.Parts(DialModeBuilder.OFF), ""),
            Triple("  ", DialModeBuilder.Parts(DialModeBuilder.OFF), ""),
            Triple("oob.0,_,8", DialModeBuilder.Parts(DialModeBuilder.OOB, list = "0,_,8"), "oob.0,_,8"),
            Triple("ttl.1,10", DialModeBuilder.Parts(DialModeBuilder.TTL, list = "1,10"), "ttl.1,10"),
            Triple("Decoy222.auto.chatgpt.com", base, "Decoy222.auto.chatgpt.com"),
            Triple("Decoy222.chatgpt.com", base, "Decoy222.auto.chatgpt.com"),
            Triple("Decoy222.strict.transmitfile.cut3.17.chatgpt.com", base.copy(drop = "ttl", ttl = "17", cut = "cut3", strict = true, transmitFile = true),
                "Decoy222.strict.transmitfile.cut3.17.chatgpt.com"),
            Triple("Decoy222.swap.md5.chatgpt.com", base.copy(method = "swap", drop = "md5"), "Decoy222.swap.md5.chatgpt.com"),
            // 26.12.15's words, in 26.12.20's
            Triple("Decoy222.hostname.auto-ipopt.chatgpt.com", base.copy(method = "swap"), "Decoy222.swap.auto.chatgpt.com"),
            Triple("Decoy222.cut4.hex.0x1603010001AB", base.copy(method = "hex", name = "", hex = "1603010001ab", cut = "cut4"), "Decoy222.cut4.hex.auto.1603010001ab"),
            // what the parts cannot say is kept as it is
            Triple("oob4.0", DialModeBuilder.Parts(DialModeBuilder.CUSTOM, text = "oob4.0"), "oob4.0"),
            Triple("oob.0;ttl.1", DialModeBuilder.Parts(DialModeBuilder.CUSTOM, text = "oob.0;ttl.1"), "oob.0;ttl.1"),
            Triple("nope", DialModeBuilder.Parts(DialModeBuilder.CUSTOM, text = "nope"), "nope")
        )
        for ((v, parts, back) in cases) {
            assertEquals(v, parts, DialModeBuilder.model(v))
            assertEquals(v, back, DialModeBuilder.compose(DialModeBuilder.model(v)))
        }
        assertEquals(DialModeBuilder.Parts(DialModeBuilder.OFF), DialModeBuilder.model(null))
    }

    @Test fun whatDoesNotGoTogetherIsLeftOut_whatIsMissingStaysInTheText() {
        assertEquals("a cut goes with hello or hex only", "Decoy222.swap.auto.chatgpt.com", DialModeBuilder.compose(base.copy(method = "swap", cut = "cut3")))
        assertEquals("embed: auto or a TTL", "Decoy222.embed.auto.chatgpt.com", DialModeBuilder.compose(base.copy(method = "embed", drop = "md5")))
        assertEquals("Decoy222.embed.3.chatgpt.com", DialModeBuilder.compose(base.copy(method = "embed", drop = "ttl", ttl = "3")))
        assertEquals("oob.0,_,8", DialModeBuilder.compose(DialModeBuilder.Parts(DialModeBuilder.OOB, list = "0, _, 8")))
        // refused by name, for the core's own reason — not silently off
        for (p in listOf(base.copy(name = ""), base.copy(drop = "ttl", ttl = ""), base.copy(drop = "ttl", ttl = "300"), base.copy(method = "hex", hex = "16"),
            DialModeBuilder.Parts(DialModeBuilder.OOB, list = ""))) {
            val v = DialModeBuilder.compose(p)
            assertNotNull(v, DialMode.parse(v)?.bad)
        }
    }

    /** Every way the builder can write is one the newest core reads as it was meant. */
    @Test fun everyWayOfTheBuilderIsReadAsItWasMeant() {
        for (method in DialMode.METHODS) for (drop in DialMode.DROPS + "ttl") for (cut in listOf("") + DialMode.CUTS) for (on in listOf(false, true)) {
            val m = base.copy(method = method, drop = drop, ttl = "9", cut = cut, strict = on, transmitFile = on, name = "cut4.strict.example", hex = "1603010001ab")
            val v = DialModeBuilder.compose(m)
            val d = DialMode.parse(v)?.decoy ?: throw AssertionError("not read: $v")
            assertEquals(v, listOf<Any>(method, on, on, if (method == "hex") m.hex else m.name), listOf<Any>(d.method, d.strict, d.transmitFile, d.name.ifEmpty { d.hex }))
            assertEquals(v, if (method in DialMode.CUT_METHODS) cut else "", d.cut)
            assertEquals(v, if (method == "embed" && drop != "ttl") "auto" else drop, d.drop)
        }
    }

    @Test fun onesOwnNamesAndValuesAreKeptClean() {
        assertEquals(listOf("a.example", "b.example"),
            DialModeBuilder.ownNames(listOf("A.Example", "a.example ", "chatgpt.com", "nodot", "1.2.3.4", "b_c.example", "b.example")))
        assertEquals(emptyList<String>(), DialModeBuilder.ownNames(emptyList()))
        assertEquals(DialModeBuilder.OWN_MAX, DialModeBuilder.ownNames((0 until 90).map { i: Int -> "n$i.example" }).size)
        assertEquals(listOf(DialModePreset("Home", "oob.0"), DialModePreset("ttl.10", "ttl.10")),
            DialModeBuilder.ownPresets(listOf(DialModePreset(" Home ", " oob.0 "), DialModePreset("", "ttl.10"), DialModePreset("x", "oob.300"), DialModePreset("again", "oob.0"), DialModePreset())))
        assertEquals(DialModeBuilder.PRESET_NAME_MAX, DialModeBuilder.ownPresets(listOf(DialModePreset("n".repeat(90), "oob.1")))[0].name.length)
        for (n in DialModeBuilder.NAMES) assertTrue(n, DialMode.validName(n))
        // what "keep it" takes
        assertTrue(DialModeBuilder.keeps("mine.example"))
        for (n in listOf("", "nodot", "1.2.3.4", "chatgpt.com")) assertFalse(n, DialModeBuilder.keeps(n))
    }

    @Test fun eachKindStartsWithAValueTheCoreTakes() {
        assertEquals("Decoy222.auto.chatgpt.com", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.DECOY, emptyList(), "")))
        assertEquals("one's own name first", "Decoy222.auto.mine.example", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.DECOY, listOf("mine.example"), "")))
        assertEquals("oob.0", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.OOB, emptyList(), "")))
        assertEquals("ttl.10", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.TTL, emptyList(), "")))
        assertEquals("custom starts from what is there", "oob.0", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.CUSTOM, emptyList(), "oob.0")))
        assertEquals("", DialModeBuilder.compose(DialModeBuilder.start(DialModeBuilder.OFF, emptyList(), "oob.0")))
    }

    @Test fun theWaysOfAName_andStrict() {
        val ways = DialModeBuilder.ways(base)
        assertEquals(listOf("hello", "cut3", "swap", "md5", "ipopt", "get", "post", "embed"), ways.map { w: DialModeBuilder.Way -> w.id })
        assertEquals(listOf("Decoy222.auto.chatgpt.com", "Decoy222.cut3.auto.chatgpt.com", "Decoy222.swap.auto.chatgpt.com", "Decoy222.md5.chatgpt.com",
            "Decoy222.ipopt.chatgpt.com", "Decoy222.get.auto.chatgpt.com", "Decoy222.post.auto.chatgpt.com", "Decoy222.embed.auto.chatgpt.com"),
            ways.map { w: DialModeBuilder.Way -> w.value })
        assertEquals(listOf("embed"), DialModeBuilder.ways(base, embedOnly = true).map { w: DialModeBuilder.Way -> w.id })
        assertFalse(DialModeBuilder.ways(base, noMd5 = true).any { w: DialModeBuilder.Way -> w.id == "md5" })
        val tf = DialModeBuilder.ways(base.copy(transmitFile = true))
        assertTrue(tf.none { w: DialModeBuilder.Way -> w.id == "md5" } && tf.all { w: DialModeBuilder.Way -> w.value.startsWith("Decoy222.transmitfile.") })
        assertEquals("Decoy222.strict.cut3.auto.chatgpt.com", DialModeBuilder.strictly("Decoy222.cut3.auto.chatgpt.com"))
        assertEquals("Decoy222.strict.auto.chatgpt.com", DialModeBuilder.strictly("Decoy222.strict.auto.chatgpt.com"))
        for (v in listOf("", "oob.0", "nope")) assertEquals(v, DialModeBuilder.strictly(v))
    }

    @Test fun underTheText_whatXrayPattnReadsOfIt() {
        fun read(v: String): List<DialModeBuilder.Read> = DialModeBuilder.readBack(v, Words.EN)
        fun line(key: String, vararg pairs: Pair<String, Any?>): DialModeBuilder.Read = DialModeBuilder.Read(Words.EN.of(key, *pairs))
        val decoy = DialModeBuilder.Read(Words.EN.of("edit.dm.decoy", "name" to "chatgpt.com"), main = true)
        assertEquals(emptyList<DialModeBuilder.Read>(), read(""))
        assertEquals(listOf(line("edit.dm.oob", "n" to 1), line("edit.dm.ttl", "n" to 2)), read("oob.0;ttl.1,10"))
        assertEquals(listOf(decoy), read("Decoy222.auto.chatgpt.com"))
        assertEquals(listOf(decoy, line("edit.dm.needsNew")), read("Decoy222.embed.chatgpt.com"))
        assertEquals(listOf(decoy, line("edit.dm.oldWords")), read("Decoy222.hostname.auto.chatgpt.com"))
        assertEquals(listOf(decoy, line("edit.dm.cutSince", "cut" to "cut4")), read("Decoy222.cut4.chatgpt.com"))
        assertEquals(listOf(DialModeBuilder.Read("✗ " + Words.EN.of("dm.err.decoy"), bad = true)), read("Decoy222.chatgpt"))
        assertEquals(listOf(DialModeBuilder.Read("✗ " + Words.EN.of("edit.err.dialMode"), bad = true)), read("nope"))
    }

    @Test fun theFineTuningInOneLine() {
        assertEquals("auto", DialModeBuilder.tuned(base))
        assertEquals("TTL 17 · cut3 · strict", DialModeBuilder.tuned(base.copy(drop = "ttl", ttl = "17", cut = "cut3", strict = true)))
        assertEquals("only what is written", "auto", DialModeBuilder.tuned(base.copy(method = "embed", drop = "md5", cut = "cut3")))
        assertEquals("md5 · transmitfile", DialModeBuilder.tuned(base.copy(method = "swap", drop = "md5", cut = "cut4", transmitFile = true)))
    }

    /** Every word the card and its finder ask for is there, in both languages. */
    @Test fun theCardsWordsAreInBothLanguages() {
        val keys = ArrayList<String>()
        for (k in DialModeBuilder.KINDS) { keys.add("kind.$k"); keys.add("what.$k") }
        for (m in DialMode.METHODS) keys.add("m.$m")
        for (d in DialMode.DROPS + "ttl") keys.add("drop.$d")
        for (w in DialModeBuilder.ways(base)) keys.add("w." + w.id)
        keys.addAll(listOf("name", "name.hint", "keepName", "remove", "hexBytes", "hexBytes.hint", "method", "more", "drop", "drop.auto.embed", "cut", "cut.none", "cut.hint", "cutSince",
            "strict", "strict.hint", "transmitFile", "transmitFile.hint", "oobList", "oobList.hint", "ttlList", "ttlList.hint", "value", "save", "presetName", "ready",
            "find", "findNames", "find.hint", "stop", "plain", "now", "running", "noAnswer", "use", "some", "none", "noneButPlain", "noPattn",
            "oob", "ttl", "decoy", "oldWords", "needsNew"))
        for (k in keys) for (lang in listOf(I18n.EN, I18n.FA)) assertTrue("$lang edit.dm.$k", I18n.word(lang, "edit.dm.$k") != "edit.dm.$k")
    }
}
