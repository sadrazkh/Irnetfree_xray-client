package com.irnetfree.vpn.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.irnetfree.vpn.core.*
// by name too: the extended icons' star import has a `Groups` of its own (Icons.Filled.Groups)
import com.irnetfree.vpn.core.Groups
import com.irnetfree.vpn.core.GroupConfig
import kotlinx.coroutines.flow.first

/* What the pickers offer, from the store (plan 05, the MainActivity.kt split, step 4; the pure part is Pickers.kt). */

/** What a chained WireGuard WARP can ride: every server but an HTTP proxy (no UDP), and every chain whose servers are all there and whose last is not one. */
internal fun warpHopOptions(store: Store): List<Pair<String, String>> {
    val out = ArrayList<Pair<String, String>>()
    for (s in store.servers) {
        if (s.protocol != "http") out.add(s.id to s.name)
    }
    for (c in store.chains) {
        val members = store.chainMembers(c)
        val whole = members.isNotEmpty() && members.size == c.members.size && members.last().protocol != "http"
        if (whole) out.add("chain:${c.id}" to "⛓ ${c.name}")
    }
    return out
}

/** The hop the sheet starts on: the selected server (or chain) when WARP can ride it, else the first one there is. */
internal fun defaultWarpHop(store: Store, hops: List<Pair<String, String>>): String {
    val sel = store.selection
    return if (hops.any { p: Pair<String, String> -> p.first == sel }) sel else (hops.firstOrNull()?.first ?: "")
}

/** One hop of a chain by its id, in words, and whether it is there: a server, a group (with a server left), or what is missing. */
internal fun chainHopLabel(store: Store, id: String): Pair<String, Boolean> {
    val s = store.serverById(id)
    if (s != null) return Pair(s.name, true)
    val g = store.groupById(id) ?: return Pair(if (Groups.isGroupId(id)) t("chain.missingGroup") else t("chain.missingServer"), false)
    return if (store.groupSize(id) > 0) Pair("⧉ ${g.name}", true) else Pair("⧉ " + tf("chain.groupEmpty", "name" to g.name), false)
}

/** What can be added to [c]: every server and every group with a server left, not already in it (groups while their extension is installed). */
internal fun chainHopOptions(store: Store, c: ChainConfig): List<Pair<String, String>> = buildList {
    store.servers.filter { s: ServerConfig -> !c.members.contains(s.id) }.forEach { s: ServerConfig -> add(s.id to s.name) }
    groupOptions(store).filter { o: Pair<String, String> -> !c.members.contains(o.first) }.forEach { o: Pair<String, String> -> add(o) }
}

/**
 * Every group that has a server left, as a picker option: its bare id, "⧉ name".
 * Groups are an extension (Modules.kt): without it none — but [keep], the one
 * the picker holds now, stays (Modules.pickerShows).
 */
private fun groupOptions(store: Store, keep: String = ""): List<Pair<String, String>> =
    Pickers.groupTargets(pickerGroups(store), store.modules, keep)

/** The store's chains and groups as the pickers take them (Pickers.kt, plan 05 A2). */
private fun pickerChains(store: Store): List<Pickers.Chain> = store.chains.map { c: ChainConfig -> Pickers.Chain(c.id, c.name, store.chainReady(c)) }

private fun pickerGroups(store: Store): List<Pickers.Group> = store.groups.map { g: GroupConfig -> Pickers.Group(g.id, g.name, store.groupSize(g.id)) }

/** A rule's or the default's targets in [p]: every target, and — while [p] has a base — "exit at the base" (it follows the base). [keep]: the one it holds now. */
internal fun targetOptionsFor(store: Store, p: RoutingProfile, keep: String = ""): List<Pair<String, String>> {
    val all = targetOptionsFull(store, keep)
    val base = p.base ?: return all
    // after Direct and Block: the words, then the servers and chains
    return all.take(3) + (RoutingProfiles.TARGET_BASE to "⚓ " + tf("tgt.exitBaseOf", "base" to targetWord(store, base))) + all.drop(3)
}

/** What a target can ride on: the profile's base, nothing, or any server or chain but itself. [keep]: the one it rides on now. */
internal fun viaOptions(store: Store, p: RoutingProfile, target: String, keep: String = ""): List<Pair<String, String>> = buildList {
    val base = p.base
    add(RoutingProfiles.VIA_INHERIT to (if (base != null) tf("rt.viaInherit", "base" to targetWord(store, base)) else t("rt.viaInheritNone")))
    add(RoutingProfiles.VIA_NONE to t("rt.viaNone"))
    targetOptions(store, keep).filter { o: Pair<String, String> -> o.first != target }.forEach { o: Pair<String, String> -> add(o.first to tf("exit.via", "name" to o.second)) }
}

/**
 * Every server, chain and group a picker offers — a routing target, a base, a pool exit: a group by its bare id, "⧉ name" (Groups.kt).
 * Chains and groups are extensions (Modules.kt): offered while theirs is installed, and [keep] — what the picker holds now — always.
 */
internal fun targetOptions(store: Store, keep: String = ""): List<Pair<String, String>> =
    Pickers.targets(store.servers.map { s: ServerConfig -> s.id to s.name }, pickerChains(store), pickerGroups(store), store.modules, keep)

/**
 * Is [target] an entry of targetOptions(store, keep = target)? Told from the one
 * record it names (Pickers.offers), the list not built — for a closed picker.
 */
private fun targetOffered(store: Store, target: String): Boolean {
    val chain = if (target.startsWith("chain:")) store.chainById(target.substring(6))?.let { c: ChainConfig -> Pickers.Chain(c.id, c.name, store.chainReady(c)) } else null
    val group = store.groupById(target)?.let { g: GroupConfig -> Pickers.Group(g.id, g.name, store.groupSize(g.id)) }
    return Pickers.offers(target, target.isNotEmpty() && store.serverById(target) != null, chain, group)
}

/**
 * What a closed picker shows for what it holds — the word its list gives that
 * entry, the same as targetWord gives it — or null when its list has no such
 * entry (the picker then shows its own label). One per kind of list (plan 05 A2).
 */
internal fun shownTarget(store: Store, current: String): String? =
    if (targetOffered(store, current)) targetWord(store, current) else null

internal fun shownTargetFor(store: Store, p: RoutingProfile, current: String): String? = when (current) {
    "proxy", "direct", "block" -> targetWord(store, current)
    RoutingProfiles.TARGET_BASE -> if (p.base != null) targetWord(store, current, p) else null
    else -> shownTarget(store, current)
}

internal fun shownVia(store: Store, p: RoutingProfile, target: String, current: String): String? = when (current) {
    RoutingProfiles.VIA_INHERIT -> p.base.let { b: String? -> if (b != null) tf("rt.viaInherit", "base" to targetWord(store, b)) else t("rt.viaInheritNone") }
    RoutingProfiles.VIA_NONE -> t("rt.viaNone")
    else -> if (current != target && targetOffered(store, current)) tf("exit.via", "name" to targetWord(store, current)) else null
}

private fun targetOptionsFull(store: Store, keep: String = ""): List<Pair<String, String>> = buildList { add("proxy" to t("tgt.proxy")); add("direct" to t("tgt.direct")); add("block" to t("tgt.block")); addAll(targetOptions(store, keep)) }
