package com.irnetfree.vpn.ui

import com.irnetfree.vpn.core.Modules

/**
 * What a picker of configs offers — a routing target, a base, a "via", a pool
 * exit — from plain lists (plan 05 A2). The routing screen built every such
 * list, a walk over all servers, chains and groups, three times and twice more
 * per rule on every redraw, while the lists are needed only with a menu open:
 * the screens now build one only then (MainActivity's LazyDropPick), and say
 * what the closed button shows through [offers], which builds nothing.
 */
internal object Pickers {
    /** A chain as a picker sees it: [ready] while it has two hops or more left (Store.chainReady). */
    data class Chain(val id: String, val name: String, val ready: Boolean)

    /** A group as a picker sees it: [size], how many of its servers are left (Store.groupSize). */
    data class Group(val id: String, val name: String, val size: Int)

    /**
     * Every server, every ready chain ("chain:<id>", "⛓ name") and every group
     * with a server left (its bare id, "⧉ name"), in that order. Chains and
     * groups are extensions (Modules.kt): offered while theirs is installed,
     * and [keep] — what the picker holds now — always (Modules.pickerShows).
     */
    fun targets(servers: List<Pair<String, String>>, chains: List<Chain>, groups: List<Group>, modules: Map<String, Boolean>, keep: String): List<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>(servers.size + chains.size + groups.size)
        out.addAll(servers)
        for (c in chains) {
            val id = "chain:" + c.id
            if (c.ready && Modules.pickerShows(modules, Modules.CHAINS, id, keep)) out.add(id to "⛓ " + c.name)
        }
        out.addAll(groupTargets(groups, modules, keep))
        return out
    }

    /** The groups [targets] offers, alone (a chain's hops pick from these and the servers). */
    fun groupTargets(groups: List<Group>, modules: Map<String, Boolean>, keep: String): List<Pair<String, String>> =
        groups.filter { g: Group -> g.size > 0 && Modules.pickerShows(modules, Modules.GROUPS, g.id, keep) }
            .map { g: Group -> g.id to "⧉ " + g.name }

    /**
     * Is [current] an entry of [targets] built with keep = [current] — told from
     * the one record it names, the list not built: [isServer] a server has that
     * id, [chain] the chain "chain:<id>" names, [group] the group of that id
     * (null: none). The one it holds is shown whatever the extensions, so only
     * whether it is ready (a chain) or has a server left (a group) counts.
     */
    fun offers(current: String, isServer: Boolean, chain: Chain?, group: Group?): Boolean = when {
        current.isEmpty() -> false
        isServer -> true
        current.startsWith("chain:") -> chain != null && "chain:" + chain.id == current && chain.ready
        else -> group != null && group.id == current && group.size > 0
    }
}
