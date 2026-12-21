package com.irnetfree.vpn.core

/**
 * The refusals a connect can end in, in the app's language on screen (plan 05
 * A12, plan 06 O12; D-010 asks for a refusal by name in both languages): the
 * plan's (Store.buildPlan), the builder's (ConfigBuilder.MISSING_DEFAULT /
 * MISSING_BASE) and a TUIC / AnyTLS server where sing-box cannot go
 * (EngineChoice.singboxOnlyError). They are thrown, logged and handed across
 * the service in English — an exception's message, VpnState.lastError — so the
 * screen finds each by its English ([KEYS], whose English words are exactly
 * what is thrown: PlanWordsTest holds them to it) and says it in [words].
 * A message none of them matches is shown as it is.
 */
object PlanWords {
    /** The refusals, by key; their English words (I18nWords) are the thrown text, {name} and {kind} filled. */
    val KEYS: List<String> = listOf(
        "plan.poolEmpty", "plan.profileGone", "plan.noRules", "plan.chainNotFound", "plan.chainHopGone",
        "plan.chainShort", "plan.groupEmpty", "plan.noSelection", "plan.missingDefault", "plan.missingBase",
        "plan.sbMissing", "plan.sbPin", "plan.sbEngine", "plan.sbPlan",
        // Xray-PattN's dialMode and its Decoy222 (DialMode.error)
        "plan.dmUnknown", "plan.dmList", "plan.dmDecoy", "plan.dmTwice", "plan.dmAlone",
        "plan.dmTfo", "plan.dmFragment", "plan.dmNoise", "plan.dmTls", "plan.dmEmbedTls", "plan.dmEmbedMask", "plan.dmDialer"
    )

    private val PLACEHOLDER = Regex("\\{(\\w+)\\}")

    /** One key's English as a pattern: its text exactly, each {placeholder} a group. */
    private class Shape(val key: String, val regex: Regex, val names: List<String>)

    private val shapes: List<Shape> by lazy {
        KEYS.map { key: String ->
            val en = I18n.word(I18n.EN, key)
            val names = ArrayList<String>()
            val sb = StringBuilder("^")
            var at = 0
            for (m in PLACEHOLDER.findAll(en)) {
                sb.append(Regex.escape(en.substring(at, m.range.first)))
                sb.append("(.+?)")
                names.add(m.groupValues[1])
                at = m.range.last + 1
            }
            sb.append(Regex.escape(en.substring(at))).append("$")
            Shape(key, Regex(sb.toString()), names)
        }
    }

    /**
     * [message] in [words], when it is one of the refusals; else [message]
     * unchanged. {kind} ("a TUIC server", EngineChoice.serverKind) is worded
     * again in [words] from its protocol: plan.kindA / plan.kindAn.
     */
    fun shown(message: String, words: Words): String {
        for (s in shapes) {
            val m = s.regex.matchEntire(message) ?: continue
            val pairs = ArrayList<Pair<String, Any?>>()
            s.names.forEachIndexed { i: Int, n: String ->
                val v = m.groupValues[i + 1]
                val filled: String = if (n == "kind") kindIn(v, words) else v
                pairs.add(Pair(n, filled))
            }
            return words.word(s.key, pairs.toTypedArray())
        }
        return message
    }

    /** "a TUIC server" / "an AnyTLS server" in [words]; anything else as it is. */
    private fun kindIn(kind: String, words: Words): String = when {
        kind.startsWith("an ") && kind.endsWith(" server") -> words.of("plan.kindAn", "proto" to kind.removePrefix("an ").removeSuffix(" server"))
        kind.startsWith("a ") && kind.endsWith(" server") -> words.of("plan.kindA", "proto" to kind.removePrefix("a ").removeSuffix(" server"))
        else -> kind
    }
}
