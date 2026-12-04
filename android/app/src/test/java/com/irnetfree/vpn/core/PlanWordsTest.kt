package com.irnetfree.vpn.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The refusals a connect can end in, said in the app's language (plan 05 A12,
 * plan 06 O12): each key's English is exactly what the code throws, so the
 * screen finds it; in English it reads as thrown, in Persian it is Persian
 * with the name kept. (The plan's own refusals: StoreTest.)
 */
class PlanWordsTest {
    private val fa = Words { key: String, pairs: Array<out Pair<String, Any?>> -> I18n.fill(I18n.word(I18n.FA, key), pairs, false) }

    private fun server(id: String, name: String, protocol: String): ServerConfig =
        ServerConfig(id, name, protocol, "$id.example.com", 443, JSONObject().put("protocol", protocol))

    @Test fun everyRefusalIsAKeyInBothLanguages() {
        for (k in PlanWords.KEYS) {
            assertTrue(k, I18n.has(k))
            assertNotEquals(k, I18n.word(I18n.EN, k), I18n.word(I18n.FA, k))
        }
    }

    @Test fun theBuildersRefusalsAreTheirKeysEnglish() {
        assertEquals(ConfigBuilder.MISSING_DEFAULT, Words.EN.of("plan.missingDefault"))
        assertEquals(ConfigBuilder.MISSING_BASE, Words.EN.of("plan.missingBase"))
        for (m in listOf(ConfigBuilder.MISSING_DEFAULT, ConfigBuilder.MISSING_BASE)) {
            assertEquals(m, PlanWords.shown(m, Words.EN))
            assertTrue(PlanWords.shown(m, fa).startsWith("روتینگ ویژه"))
        }
    }

    @Test fun aSingboxOnlyServerIsNamedAndItsKindWordedAgain() {
        val tuic = server("t1", "My TUIC", "tuic")
        val any = server("a1", "Edge", "anytls")
        for (why in listOf(EngineChoice.PLAN, EngineChoice.MISSING, EngineChoice.PIN, EngineChoice.ENGINE)) {
            for (s in listOf(tuic, any)) {
                val msg = EngineChoice.singboxOnlyError(s, why)
                assertEquals("$why ${s.protocol}", msg, PlanWords.shown(msg, Words.EN))
                val said = PlanWords.shown(msg, fa)
                assertNotEquals(msg, said)
                assertTrue(said, said.contains("«${s.name}»"))
                assertTrue(said, said.contains("سرور " + EngineChoice.protocolName(s)))
            }
        }
    }

    @Test fun anythingElseIsShownAsItIs() {
        for (m in listOf("", "connect failed", "Select a server first, please", "Chain not found.")) {
            assertEquals(m, PlanWords.shown(m, fa))
        }
    }
}
