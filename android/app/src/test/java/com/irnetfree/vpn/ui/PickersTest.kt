package com.irnetfree.vpn.ui

import com.irnetfree.vpn.core.Modules
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The pickers' lists from plain lists (plan 05 A2): what they offer, in what
 * order, with the extensions on and off — and that [Pickers.offers], which a
 * closed picker asks instead of building its list, answers as the list would.
 */
class PickersTest {
    private val servers = listOf("s1" to "Home", "s2" to "Work")
    private val chains = listOf(Pickers.Chain("c1", "Both", true), Pickers.Chain("c2", "Half", false))
    private val groups = listOf(Pickers.Group("grp-a", "Fast", 2), Pickers.Group("grp-b", "Empty", 0))
    private val allOn = mapOf(Modules.CHAINS to true, Modules.GROUPS to true)

    @Test fun targets_serversThenReadyChainsThenGroupsWithAServerLeft() {
        assertEquals(
            listOf("s1" to "Home", "s2" to "Work", "chain:c1" to "⛓ Both", "grp-a" to "⧉ Fast"),
            Pickers.targets(servers, chains, groups, allOn, "")
        )
    }

    @Test fun targets_theExtensionsOff_onlyTheOneHeldStays() {
        assertEquals(servers, Pickers.targets(servers, chains, groups, emptyMap(), ""))
        assertEquals(servers + ("chain:c1" to "⛓ Both"), Pickers.targets(servers, chains, groups, emptyMap(), "chain:c1"))
        assertEquals(servers + ("grp-a" to "⧉ Fast"), Pickers.targets(servers, chains, groups, emptyMap(), "grp-a"))
        // held, but not ready / no server left: still not offered
        assertEquals(servers, Pickers.targets(servers, chains, groups, emptyMap(), "chain:c2"))
        assertEquals(servers, Pickers.targets(servers, chains, groups, emptyMap(), "grp-b"))
        assertEquals(listOf("grp-a" to "⧉ Fast"), Pickers.groupTargets(groups, allOn, ""))
        assertEquals(emptyList<Pair<String, String>>(), Pickers.groupTargets(groups, emptyMap(), ""))
    }

    @Test fun offers_answersAsTheBuiltListWould_forEveryKindOfEntry() {
        val candidates = listOf("", "s1", "s2", "s9", "chain:c1", "chain:c2", "chain:c9", "grp-a", "grp-b", "grp-z", "direct", "block", "proxy", "base", "inherit")
        for (mods in listOf(allOn, emptyMap())) {
            for (current in candidates) {
                val built = Pickers.targets(servers, chains, groups, mods, current).any { o: Pair<String, String> -> o.first == current }
                val chain = if (current.startsWith("chain:")) chains.firstOrNull { c: Pickers.Chain -> "chain:" + c.id == current } else null
                val group = groups.firstOrNull { g: Pickers.Group -> g.id == current }
                val told = Pickers.offers(current, servers.any { s: Pair<String, String> -> s.first == current }, chain, group)
                assertEquals("$current, extensions $mods", built, told)
            }
        }
    }
}
