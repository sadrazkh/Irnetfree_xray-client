package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Store off a device (plan 04 task C6): a map stands in for the preferences
 * file (Prefs), so what Store writes, reads back, repairs and plans is pinned.
 * Each case says what the code does TODAY. Some of it a later task changes on
 * purpose — deleting a server shortens the chains that name it (C5, KI-062) —
 * and that task changes the case here with it. (C2, KI-060, kept every
 * server in a pool's serversById: it changed what is read from it.)
 */
class StoreTest {
    /** The preferences file as Store uses it, in a map: puts land together on apply(), a null string removes its key. */
    private class MapPrefs : Prefs {
        val values = HashMap<String, Any>()
        override fun getString(key: String, defValue: String?): String? = (values[key] as? String) ?: defValue
        override fun getBoolean(key: String, defValue: Boolean): Boolean = (values[key] as? Boolean) ?: defValue
        override fun getLong(key: String, defValue: Long): Long = (values[key] as? Long) ?: defValue
        override fun contains(key: String): Boolean = values.containsKey(key)
        override fun edit(): Prefs.Editor = MapEditor(values)
    }

    private class MapEditor(private val target: HashMap<String, Any>) : Prefs.Editor {
        private val puts = LinkedHashMap<String, Any?>()
        override fun putString(key: String, value: String?): Prefs.Editor { puts[key] = value; return this }
        override fun putBoolean(key: String, value: Boolean): Prefs.Editor { puts[key] = value; return this }
        override fun putLong(key: String, value: Long): Prefs.Editor { puts[key] = value; return this }
        override fun apply() {
            for ((k, v) in puts) {
                if (v == null) { target.remove(k) } else { target[k] = v }
            }
        }
    }

    // Store.warn is process-wide (IRApp points it at the log): a case that listens puts it back
    private val warnBefore: (String) -> Unit = Store.warn
    @After fun restoreWarn() { Store.warn = warnBefore }

    /** A VLESS server over WebSocket, the shape SettingsApplyTest uses. */
    private fun srv(id: String, name: String = id, subId: String? = null): ServerConfig {
        val user = JSONObject().put("id", "u-$id").put("encryption", "none")
        val ob = JSONObject().put("protocol", "vless")
            .put("settings", JSONObject().put("vnext", JSONArray().put(JSONObject().put("address", "$id.example").put("port", 443).put("users", JSONArray().put(user)))))
            .put("streamSettings", JSONObject().put("network", "ws").put("security", "tls"))
        return ServerConfig(id, name, "vless", "$id.example", 443, ob, subId = subId)
    }

    private fun group(id: String, vararg members: String): GroupConfig =
        GroupConfig(id, "G", members = members.map { m: String -> GroupMember(m) })

    private fun ids(store: Store): List<String> = store.servers.map { s: ServerConfig -> s.id }

    /** The ids in the list stored under [key], as written (not as the store holds them in memory). */
    private fun storedIds(prefs: MapPrefs, key: String): List<String> {
        val a = JSONArray(prefs.values[key] as String)
        return (0 until a.length()).map { i: Int -> a.getJSONObject(i).getString("id") }
    }

    private fun listOfServers(vararg s: ServerConfig): String {
        val a = JSONArray()
        for (x in s) a.put(x.toJson())
        return a.toString()
    }

    @Test fun aFreshStoreIsEmptyAndWritesOnlyItsOneTimeMigrations() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        assertTrue(store.servers.isEmpty()); assertTrue(store.chains.isEmpty()); assertTrue(store.pool.isEmpty())
        assertTrue(store.subs.isEmpty()); assertTrue(store.groups.isEmpty())
        assertEquals("", store.selection)
        assertEquals("", store.previousSelection)
        // today's settings became rp-default; a fresh install uses no extension
        assertEquals(listOf(RoutingProfiles.DEFAULT_ID), store.profiles.map { p: RoutingProfile -> p.id })
        assertEquals(emptyMap<String, Boolean>(), store.modules)
        // the settings already say what rp-default says: not written
        assertEquals(setOf(RoutingProfiles.STORE_KEY, Modules.STORE_KEY, Modules.MIGRATED_KEY), prefs.values.keys)
        assertEquals("{}", prefs.values[Modules.STORE_KEY])
        assertEquals(true, prefs.values[Modules.MIGRATED_KEY])
    }

    @Test fun whatWasSavedComesBackInTheNextStore() {
        val prefs = MapPrefs()
        val a = Store(prefs)
        a.servers.addAll(listOf(srv("a", "Home"), srv("b", "Work", subId = "sub-1"))); a.saveServers()
        a.chains.add(ChainConfig("c1", "Both", listOf("a", "b"))); a.saveChains()
        a.groups.add(group("grp-1", "a", "b")); a.saveGroups()
        a.subs.add(Subscription("sub-1", "panel", "https://panel.example/sub")); a.saveSubs()
        a.pool.add(PoolEntry("p1", "P", "a", 40001, 0, true)); a.savePool()
        a.saveSelection("a"); a.saveSelection("b")

        val b = Store(prefs)
        assertEquals(listOf("a", "b"), ids(b))
        assertEquals(listOf("Home", "Work"), b.servers.map { s: ServerConfig -> s.name })
        assertEquals(listOf<String?>(null, "sub-1"), b.servers.map { s: ServerConfig -> s.subId })
        assertEquals("b.example", b.servers[1].address)
        assertEquals(443, b.servers[1].port)
        assertEquals("vless", b.servers[1].outbound.getString("protocol"))
        assertEquals(listOf(ChainConfig("c1", "Both", listOf("a", "b"))), b.chains.toList())
        assertEquals(listOf(GroupConfig("grp-1", "G", Groups.ROUND_ROBIN, listOf(GroupMember("a"), GroupMember("b")), "")), b.groups.toList())
        assertEquals(listOf(Subscription("sub-1", "panel", "https://panel.example/sub")), b.subs.toList())
        assertEquals(listOf(PoolEntry("p1", "P", "a", 40001, 0, true)), b.pool.toList())
        assertEquals("b", b.selection)
        assertEquals("a", b.previousSelection)
    }

    @Test fun oneElementThatIsNotARecordLosesOnlyItself() {
        val prefs = MapPrefs()
        prefs.values["servers"] = "[1, " + srv("a").toJson().toString() + ", \"x\"]"
        prefs.values["chains"] = "not json"
        val store = Store(prefs)
        assertEquals(listOf("a"), ids(store))
        assertTrue(store.chains.isEmpty())
    }

    @Test fun twoServersUnderOneIdAreGivenTwoIdsAtLoad() {
        val prefs = MapPrefs()
        prefs.values["servers"] = listOfServers(srv("s-1", "First"), srv("s-1", "Second"), srv("s-2", "Third"))
        val store = Store(prefs)
        val got = ids(store)
        assertEquals(3, got.size)
        // the first of the pair keeps the id chains, rules and the selection name
        assertEquals("s-1", got[0]); assertEquals("First", store.servers[0].name)
        // the second gets one of its own, with the same prefix
        assertEquals("Second", store.servers[1].name)
        assertNotEquals("s-1", got[1])
        assertTrue(got[1], got[1].startsWith("s-"))
        assertEquals("s-2", got[2])
        assertEquals(3, got.toSet().size)
        // written back at once, so the next start reads the same ids
        assertEquals(got, storedIds(prefs, "servers"))
        assertEquals(got, ids(Store(prefs)))
    }

    @Test fun deletingAServerLeavesItsIdInChainsAndGroups_andTheChainRefuses() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c"))); store.saveServers()
        store.chains.add(ChainConfig("c1", "Work", listOf("a", "b", "c")))
        store.chains.add(ChainConfig("c2", "Home", listOf("a", "c")))
        store.saveChains()
        store.groups.add(group("grp-1", "a", "b")); store.saveGroups()
        store.saveSelection("a"); store.saveSelection("b")

        store.deleteServer("b")
        assertEquals(listOf("a", "c"), ids(store))
        assertEquals(listOf("a", "c"), storedIds(prefs, "servers"))
        // A → B → C is never dialled as A → C (OQ-22, D-034): the chain keeps the id,
        // has no hops, and its plan is refused by name; a chain without B is untouched
        assertEquals(listOf("a", "b", "c"), store.chainById("c1")!!.members)
        assertTrue(store.chainMembers(store.chainById("c1")!!).isEmpty())
        assertEquals(listOf("a", "c"), store.chainById("c2")!!.members)
        assertEquals(2, store.chainMembers(store.chainById("c2")!!).size)
        assertEquals(listOf(listOf("a", "b", "c"), listOf("a", "c")), Store(prefs).chains.map { c: ChainConfig -> c.members })
        // a group keeps the id; its record skips the member that is gone
        assertEquals(listOf("a", "b"), store.groupById("grp-1")!!.members.map { m: GroupMember -> m.id })
        assertEquals(1, Groups.sizeOf(store.groupRecord("grp-1")))
        // the selection named it: back to the choice before, which is then current
        assertEquals("a", store.selection)
        assertEquals("", store.previousSelection)
        assertEquals("a", prefs.values["selection"])
    }

    @Test fun deletingASubscriptionTakesItsServers_andLeavesTheChainsAlone() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.addAll(listOf(srv("a", subId = "sub-1"), srv("b", subId = "sub-1"), srv("m"), srv("x", subId = "sub-2")))
        store.saveServers()
        store.subs.addAll(listOf(Subscription("sub-1", "one", "https://one.example/sub"), Subscription("sub-2", "two", "https://two.example/sub")))
        store.saveSubs()
        store.chains.add(ChainConfig("c1", "Work", listOf("m", "a"))); store.saveChains()
        store.saveSelection("a")

        store.deleteSubscription("sub-1")
        assertEquals(listOf("m", "x"), ids(store))
        assertEquals(listOf("m", "x"), storedIds(prefs, "servers"))
        assertEquals(listOf("sub-2"), store.subs.map { s: Subscription -> s.id })
        assertEquals(listOf("sub-2"), storedIds(prefs, "subs"))
        // the chain still names the server that went: it has no hops, and refuses by name, never one hop short
        assertEquals(listOf("m", "a"), store.chainById("c1")!!.members)
        assertTrue(store.chainMembers(store.chainById("c1")!!).isEmpty())
        // the selection was among them and nothing was chosen before it: the first server
        assertEquals("m", store.selection)
    }

    @Test fun deletingAGroupLeavesItsIdInTheChains_andTheChainRefuses() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.addAll(listOf(srv("a"), srv("b"))); store.saveServers()
        store.groups.addAll(listOf(group("grp-1", "a"), group("grp-2", "b"))); store.saveGroups()
        store.chains.add(ChainConfig("c1", "Work", listOf("a", "grp-1", "b"))); store.saveChains()
        store.saveSelection("a"); store.saveSelection("grp-1")

        store.deleteGroup("grp-1")
        assertEquals(listOf("grp-2"), store.groups.map { g: GroupConfig -> g.id })
        assertEquals(listOf("grp-2"), storedIds(prefs, Groups.STORE_KEY))
        assertEquals(listOf("a", "grp-1", "b"), store.chainById("c1")!!.members)
        assertEquals(listOf("a", "grp-1", "b"), Store(prefs).chainById("c1")!!.members)
        assertTrue(store.chainMembers(store.chainById("c1")!!).isEmpty())
        assertEquals("a", store.selection)
    }

    @Test fun deletingAChainMovesASelectionThatNamedIt() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"))); store.saveServers()
        store.chains.add(ChainConfig("c1", "Work", listOf("a", "b"))); store.saveChains()
        store.saveSelection("b"); store.saveSelection("chain:c1")
        store.deleteChain("c1")
        assertTrue(store.chains.isEmpty())
        assertEquals("b", store.selection)
    }

    @Test fun aSelectionThatNamesNothingAtStartFallsBackAndIsWritten() {
        val prefs = MapPrefs()
        prefs.values["servers"] = listOfServers(srv("a"), srv("b"))
        prefs.values["selection"] = "gone"
        prefs.values["selectionPrev"] = "b"
        val store = Store(prefs)
        assertEquals("b", store.selection)
        assertEquals("", store.previousSelection)
        assertEquals("b", prefs.values["selection"])
        assertEquals("", prefs.values["selectionPrev"])
    }

    @Test fun repairSelection_onlyWhenTheSelectionIsGone_thenTheOneTheCallerPrefers() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c"))); store.saveServers()
        store.saveSelection("a"); store.saveSelection("b")
        // still there: left exactly as it is
        assertFalse(store.repairSelection(prefer = "c"))
        assertEquals("b", store.selection)
        assertEquals("a", store.previousSelection)
        // a refresh dropped it (no delete path ran): the server the refresh names goes before the choice before
        store.servers.removeAll { s: ServerConfig -> s.id == "b" }
        assertTrue(store.repairSelection(prefer = "c"))
        assertEquals("c", store.selection)
        assertEquals("", store.previousSelection)
    }

    @Test fun buildPlan_aServerOrAGroupIsASinglePlan() {
        try {
            Store(MapPrefs()).buildPlan()
            fail("an empty store made a plan")
        } catch (e: IllegalStateException) {
            assertEquals("Select a server first", e.message)
        }
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"))); store.saveServers()
        store.groups.add(group("grp-1", "a", "b")); store.saveGroups()
        store.saveSelection("b")
        val p = store.buildPlan()
        assertTrue(p is ConnectionPlan.Single)
        assertEquals("b", (p as ConnectionPlan.Single).server.id)
        // a group is a record like a server's
        store.saveSelection("grp-1")
        val g = store.buildPlan() as ConnectionPlan.Single
        assertEquals("grp-1", g.server.id)
        assertTrue(Groups.isGroupRecord(g.server))
        assertEquals(2, Groups.sizeOf(g.server))
        // ...and refuses by name once none of its servers is left
        store.servers.clear()
        try {
            store.buildPlan()
            fail("a group with no server left made a plan")
        } catch (e: IllegalStateException) {
            assertTrue(e.message!!, e.message!!.contains("has no server left"))
        }
    }

    @Test fun buildPlan_aChainDialsItsHopsInOrder_andRefusesOneWithAHopGone() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c"))); store.saveServers()
        store.groups.add(group("grp-1", "b", "c")); store.saveGroups()
        store.chains.addAll(listOf(
            ChainConfig("c1", "Work", listOf("c", "a")),
            ChainConfig("c2", "Via group", listOf("a", "grp-1")),
            ChainConfig("c3", "Short", listOf("a")),
            ChainConfig("c4", "Broken", listOf("a", "gone")),
            ChainConfig("c5", "Shared", listOf("a", RouteShare.UNREADABLE_PREFIX + "s1"))
        ))
        store.saveChains()

        store.saveSelection("chain:c1")
        val p = store.buildPlan() as ConnectionPlan.Chain
        assertEquals("Work", p.name)
        assertEquals("c1", p.id)
        assertEquals(listOf("c", "a"), p.members.map { s: ServerConfig -> s.id })
        // a group is a hop like a server: its record stands in its place
        store.saveSelection("chain:c2")
        val g = store.buildPlan() as ConnectionPlan.Chain
        assertEquals(listOf("a", "grp-1"), g.members.map { s: ServerConfig -> s.id })
        assertTrue(Groups.isGroupRecord(g.members[1]))
        // one hop is not a chain
        store.saveSelection("chain:c3")
        try {
            store.buildPlan()
            fail("a one-hop chain made a plan")
        } catch (e: IllegalStateException) {
            assertEquals("This chain needs at least 2 servers", e.message)
        }
        // a hop that is gone, or one this phone could not read, refuses the whole chain by name
        for (c in listOf("c4" to "Broken", "c5" to "Shared")) {
            store.saveSelection("chain:" + c.first)
            try {
                store.buildPlan()
                fail("chain ${c.first} connected without one of its hops")
            } catch (e: IllegalStateException) {
                assertTrue(e.message!!, e.message!!.startsWith("Chain \"${c.second}\": one of its hops is gone"))
            }
        }
    }

    @Test fun buildPlan_eachRefusalIsShownInTheAppsLanguage() {
        // plan 05 A12 / plan 06 O12: what buildPlan throws stays English (logs, the service);
        // the screen finds it by its key (PlanWords) and says it in Persian, the name kept
        val fa = Words { key: String, pairs: Array<out Pair<String, Any?>> -> I18n.fill(I18n.word(I18n.FA, key), pairs, false) }
        val store = Store(MapPrefs())
        val refusals = ArrayList<String>()
        fun refusal(sel: String) {
            store.saveSelection(sel)
            try {
                store.buildPlan()
                fail("$sel made a plan")
            } catch (e: IllegalStateException) {
                refusals.add(e.message!!)
            }
        }
        refusal("")
        refusal(Store.POOL_ID)
        refusal(Selection.forProfile("gone"))
        refusal("chain:none")
        store.servers.addAll(listOf(srv("a"), srv("b"))); store.saveServers()
        store.groups.add(GroupConfig("grp-1", "Fast", members = listOf(GroupMember("x")))); store.saveGroups()
        store.chains.addAll(listOf(ChainConfig("c3", "Short", listOf("a")), ChainConfig("c4", "Broken", listOf("a", "gone"))))
        store.saveChains()
        refusal("chain:c3")
        refusal("chain:c4")
        refusal("grp-1")
        assertEquals(7, refusals.size)
        for (m in refusals) {
            assertEquals(m, PlanWords.shown(m, Words.EN))
            assertNotEquals(m, m, PlanWords.shown(m, fa))
        }
        assertTrue(PlanWords.shown(refusals[5], fa).contains("«Broken»"))
        assertTrue(PlanWords.shown(refusals[6], fa).contains("«Fast»"))
    }

    @Test fun buildPlan_thePoolTakesItsValidEnabledEntries() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"))); store.saveServers()
        store.groups.add(group("grp-1", "a")); store.saveGroups()
        store.saveSelection(Store.POOL_ID)
        try {
            store.buildPlan()
            fail("an empty pool made a plan")
        } catch (e: IllegalStateException) {
            assertEquals("Enable at least one valid proxy in the pool", e.message)
        }
        store.pool.addAll(listOf(
            PoolEntry("p1", "Off", "a", 40001, 0, false),
            PoolEntry("p2", "Gone", "gone", 40002, 0, true),
            PoolEntry("p3", "B", "b", 40003, 40004, true)
        ))
        store.savePool()
        val p = store.buildPlan() as ConnectionPlan.Pool
        assertEquals(listOf("p3"), p.entries.map { e: PoolEntry -> e.id })
        assertEquals("b", p.primary)
        // every server and group record is in serversById, used or not: the builder looks targets up
        // there. What a connect resolves and watches is only what the plan dials (C2, KI-060:
        // ConfigBuilder.dialledRecords, ConfigBuilderTest, GroupEvictTest)
        assertEquals(listOf("a", "b", "grp-1"), p.serversById.keys.toList())
    }

    @Test fun anOlderServerListWrittenLateDoesNotOvertakeANewerSave() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.add(srv("a")); store.saveServers()
        // a long list is made text off the main thread: the mark is taken first
        val mark = store.serversWriteMark()
        val old = store.serversJson(store.servers.toList())
        // ...meanwhile the main thread saved a newer list
        store.servers.add(srv("b")); store.saveServers()
        store.writeServersJson(old, mark)
        assertEquals(listOf("a", "b"), storedIds(prefs, "servers"))
        // nothing saved since the mark: written
        val mark2 = store.serversWriteMark()
        store.writeServersJson(store.serversJson(listOf(srv("c"))), mark2)
        assertEquals(listOf("c"), storedIds(prefs, "servers"))
    }

    @Test fun twoWritesBegunOffTheMainThread_theOneBegunLastWins_whicheverEndsFirst_A3() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.add(srv("a"))
        val first = store.beginServersWrite()
        val one = store.serversJson(store.servers.toList())
        store.servers.add(srv("b"))
        val second = store.beginServersWrite()
        val two = store.serversJson(store.servers.toList())
        // the newer ends first, the older after it: the older is skipped
        store.writeServersJson(two, second)
        store.writeServersJson(one, first)
        assertEquals(listOf("a", "b"), storedIds(prefs, "servers"))
        // a save on the main thread after a write began overtakes it too
        store.servers.add(srv("c"))
        val third = store.beginServersWrite()
        val three = store.serversJson(store.servers.toList())
        store.servers.add(srv("d")); store.saveServers()
        store.writeServersJson(three, third)
        assertEquals(listOf("a", "b", "c", "d"), storedIds(prefs, "servers"))
    }

    @Test fun updateSettings_eachChangeLandsOnTheCurrentSettings_noScreensCopyUndoesAnother_A7() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        // two screens opened on the same settings
        val subsCopy = store.settings
        val moreCopy = store.settings
        // the old way: each writes its own copy back whole — the second undoes the first
        store.saveSettings(subsCopy.copy(autoUpdateSubs = false))
        store.saveSettings(moreCopy.copy(advancedMode = false))
        assertEquals(true, store.settings.autoUpdateSubs)
        // the reducer: each change is made to what is there now
        store.updateSettings { cur: AppSettings -> cur.copy(autoUpdateSubs = false) }
        val saved = store.updateSettings { cur: AppSettings -> cur.copy(logLevel = "debug") }
        assertEquals(false, saved.autoUpdateSubs)
        assertEquals("debug", saved.logLevel)
        assertEquals(false, saved.advancedMode)
        assertEquals(saved, store.settings)
        // and written: the next store reads it
        assertEquals(saved, Store(prefs).settings)
    }

    @Test fun addServers_atTheEnd_theFirstSelectedOnlyWhenNothingIs_A14() {
        val store = Store(MapPrefs())
        assertTrue(store.addServers(listOf(srv("a"), srv("b"))))
        assertEquals(listOf("a", "b"), ids(store))
        assertEquals("a", store.selection)
        // something selected: kept
        assertFalse(store.addServers(listOf(srv("c"))))
        assertEquals("a", store.selection)
        assertEquals(listOf("a", "b", "c"), ids(store))
        // nothing selected and a pick of the caller's (WARP's chain, the list's first server)
        val other = Store(MapPrefs())
        assertTrue(other.addServers(listOf(srv("x")), select = "chain:c1"))
        assertEquals("chain:c1", other.selection)
        // no pick, or an empty list: nothing selected
        val none = Store(MapPrefs())
        assertFalse(none.addServers(listOf(srv("y")), select = null))
        assertFalse(none.addServers(emptyList()))
        assertEquals("", none.selection)
        assertEquals(listOf("y"), ids(none))
    }

    @Test fun aServerListThatCannotBeWrittenKeepsTheLastSavedCopy() {
        val said = ArrayList<String>()
        Store.warn = { line: String -> said.add(line) }
        val prefs = MapPrefs()
        val store = Store(prefs)
        store.servers.add(srv("a")); store.saveServers()
        // null is what serversJson hands back when not even the good records can be written
        store.writeServersJson(null, store.serversWriteMark())
        assertEquals(listOf("a"), storedIds(prefs, "servers"))
        assertEquals(1, said.size)
        assertTrue(said[0], said[0].contains("the last saved copy is kept"))
    }

    @Test fun settingsKeepTheDefaultProfilesRoutes_whateverCopyAScreenWritesBack() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        assertEquals("proxy", store.settings.routeDefault)
        // an older copy with another default: rp-default's is kept, the rest is taken
        store.saveSettings(store.settings.copy(routeDefault = "direct", socksPort = 31000))
        assertEquals("proxy", store.settings.routeDefault)
        assertEquals(31000, store.settings.socksPort)
        // the profile changed: mirrored into the settings keys, and written
        store.profiles[0] = store.profiles[0].copy(def = "direct")
        store.saveProfiles()
        assertEquals("direct", store.settings.routeDefault)
        assertEquals("direct", JSONObject(prefs.values["settings"] as String).getString("routeDefault"))
        val again = Store(prefs)
        assertEquals("direct", again.profileById(RoutingProfiles.DEFAULT_ID)!!.def)
        assertEquals("direct", again.settings.routeDefault)
        assertEquals(31000, again.settings.socksPort)
    }

    @Test fun settingsAnOlderAppChangedAreTakenBackIntoTheDefaultProfile() {
        val prefs = MapPrefs()
        prefs.values[RoutingProfiles.STORE_KEY] = JSONArray().put(RoutingProfile(RoutingProfiles.DEFAULT_ID, "Advanced routing", def = "direct").toJson()).toString()
        prefs.values["settings"] = AppSettings(routeDefault = "block").toJson().toString()
        val store = Store(prefs)
        assertEquals("block", store.profileById(RoutingProfiles.DEFAULT_ID)!!.def)
        assertEquals("block", store.settings.routeDefault)
        // written back, so the next start agrees
        assertEquals("block", JSONArray(prefs.values[RoutingProfiles.STORE_KEY] as String).getJSONObject(0).getString("def"))
    }

    @Test fun aStoreFromBeforeExtensionsGetsTheOnesItUses_once() {
        val prefs = MapPrefs()
        prefs.values["servers"] = listOfServers(srv("a"), srv("b"))
        prefs.values["chains"] = JSONArray().put(ChainConfig("c1", "Work", listOf("a", "b")).toJson()).toString()
        val store = Store(prefs)
        assertEquals(mapOf(Modules.CHAINS to true), store.modules)
        assertTrue(store.moduleOn(Modules.CHAINS))
        assertEquals(true, prefs.values[Modules.MIGRATED_KEY])
        // marked: a remove sticks, the next start does not migrate again
        store.setModule(Modules.CHAINS, false)
        assertEquals(emptyMap<String, Boolean>(), Store(prefs).modules)
    }

    @Test fun theSmallKeysReadTheirDefaultsThenWhatWasSet() {
        val prefs = MapPrefs()
        val store = Store(prefs)
        assertFalse(store.notifAsked)
        assertEquals(0L, store.updateCheckedAt)
        assertEquals("", store.updateLatest)
        assertEquals(Mux.OFF, store.muxMode)
        assertEquals(emptySet<String>(), store.collapsedGroups)
        store.notifAsked = true
        store.updateCheckedAt = 1700000000000L
        store.updateLatest = "v1.2.3"
        store.muxMode = "AUTO"
        store.collapsedGroups = setOf("sub-1")
        val again = Store(prefs)
        assertTrue(again.notifAsked)
        assertEquals(1700000000000L, again.updateCheckedAt)
        assertEquals("v1.2.3", again.updateLatest)
        // stored as Mux.modeOf makes it
        assertEquals(Mux.AUTO, again.muxMode)
        assertEquals("auto", prefs.values["muxMode"])
        assertEquals(setOf("sub-1"), again.collapsedGroups)
    }

    /* plan 04 C4: the servers are looked up in an index that follows every change to the list */

    @Test fun theServerIndexFollowsEveryChangeToTheList_C4() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c")))
        store.groups.add(group("grp-1", "a", "b"))
        assertEquals("b", store.serverById("b")?.id)
        assertEquals(2, store.groupSize("grp-1"))
        // set
        store.servers[1] = srv("b", name = "B2")
        assertEquals("B2", store.serverById("b")?.name)
        // add at an index
        store.servers.add(0, srv("d"))
        assertEquals(listOf("d", "a", "b", "c"), ids(store))
        assertEquals("d", store.serverById("d")?.id)
        // removeAll, the way deleteServer removes
        store.deleteServer("a")
        assertNull(store.serverById("a"))
        assertEquals(1, store.groupSize("grp-1"))
        // an iterator's remove
        val iter = store.servers.iterator()
        while (iter.hasNext()) if (iter.next().id == "b") iter.remove()
        assertNull(store.serverById("b"))
        assertEquals(0, store.groupSize("grp-1"))
        assertNull(store.groupRecord("grp-1"))
        // a sort, a clear, an addAll
        store.servers.sortBy { x: ServerConfig -> x.id }
        assertEquals(listOf("c", "d"), ids(store))
        assertEquals("c", store.serverById("c")?.id)
        store.servers.clear()
        assertNull(store.serverById("c"))
        store.servers.addAll(listOf(srv("a"), srv("b")))
        assertEquals("a", store.serverById("a")?.id)
        assertEquals(2, store.groupSize("grp-1"))
        // no such group
        assertEquals(0, store.groupSize("grp-none"))
    }

    @Test fun groupSizeIsTheRecordsCount_withoutMakingIt_C4() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c")))
        store.groups.addAll(listOf(group("grp-1", "a", "b", "gone"), group("grp-2", "gone"), group("grp-3", "c")))
        for (g in store.groups) assertEquals(g.id, Groups.sizeOf(store.groupRecord(g.id)), store.groupSize(g.id))
        assertEquals(listOf(2, 0, 1), store.groups.map { g: GroupConfig -> store.groupSize(g.id) })
    }

    @Test fun twoServersUnderOneIdAfterTheLoad_theLookupsAnswerAsBefore_C4() {
        // the load repairs a shared id; one made later is answered as the scans did:
        // serverById the first (firstOrNull), a group's record and a plan the last (associateBy)
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a", name = "first"), srv("b"), srv("a", name = "second")))
        store.groups.add(group("grp-1", "a"))
        assertEquals("first", store.serverById("a")?.name)
        val rec = store.groupRecord("grp-1")!!
        assertEquals(listOf("second"), Groups.membersOf(rec.outbound.optJSONObject(Groups.MARK)).map { x: ServerConfig -> x.name })
        store.pool.add(PoolEntry("p1", "A", "a", 40001, 0, true))
        store.saveSelection(Store.POOL_ID)
        val plan = store.buildPlan() as ConnectionPlan.Pool
        assertEquals(listOf("a", "b", "grp-1"), plan.serversById.keys.toList())
        assertEquals("second", plan.serversById.getValue("a").name)
    }

    @Test fun everyPlanCarriesTheSameMapsAsBeforeTheIndex_C4() {
        val store = Store(MapPrefs())
        store.servers.addAll(listOf(srv("a"), srv("b"), srv("c")))
        store.groups.addAll(listOf(group("grp-1", "a", "b"), group("grp-2", "gone")))
        store.chains.addAll(listOf(ChainConfig("c1", "Work", listOf("a", "grp-1")), ChainConfig("c2", "Short", listOf("c"))))
        store.pool.addAll(listOf(PoolEntry("p1", "P", "chain:c1", 40001, 0, true), PoolEntry("p2", "Q", "grp-1", 40002, 0, true)))
        // what buildPlan made before C4, all of it up front
        val plain = store.servers.associateBy { x: ServerConfig -> x.id }
        val recs = Groups.groupRecordsById(store.groups, plain)
        val expectServers = LinkedHashMap<String, ServerConfig>(plain)
        for ((k, v) in recs) if (!expectServers.containsKey(k)) expectServers[k] = v
        val expectChains = store.chains.associate { c: ChainConfig -> c.id to store.chainMembers(c) }
        fun text(m: Map<String, ServerConfig>): List<Pair<String, String>> = m.map { e: Map.Entry<String, ServerConfig> -> e.key to e.value.toJson().toString() }
        fun hops(m: Map<String, List<ServerConfig>>): List<Pair<String, List<String>>> =
            m.map { e: Map.Entry<String, List<ServerConfig>> -> e.key to e.value.map { x: ServerConfig -> x.toJson().toString() } }

        store.saveSelection(Store.POOL_ID)
        val pool = store.buildPlan() as ConnectionPlan.Pool
        assertEquals(text(expectServers), text(pool.serversById))
        assertEquals(hops(expectChains), hops(pool.chainsById))

        store.profiles.add(RoutingProfile("rp-x", "X", rules = listOf(
            RouteRule("domain", "example.com", "grp-1"), RouteRule("domain", "example.org", "chain:c1")), def = "b"))
        store.saveSelection(Selection.forProfile("rp-x"))
        val adv = store.buildPlan() as ConnectionPlan.Advanced
        assertEquals(text(expectServers), text(adv.serversById))
        assertEquals(hops(expectChains), hops(adv.chainsById))
        assertEquals(listOf("grp-1", "chain:c1"), adv.rules.map { r: RouteRule -> r.target })
        assertEquals("b", adv.def)

        // a server's, a group's and a chain's plan: what they were
        store.saveSelection("a")
        assertEquals(srv("a").toJson().toString(), (store.buildPlan() as ConnectionPlan.Single).server.toJson().toString())
        store.saveSelection("grp-1")
        assertEquals(recs.getValue("grp-1").toJson().toString(), (store.buildPlan() as ConnectionPlan.Single).server.toJson().toString())
        store.saveSelection("chain:c1")
        assertEquals(expectChains.getValue("c1").map { x: ServerConfig -> x.toJson().toString() },
            (store.buildPlan() as ConnectionPlan.Chain).members.map { x: ServerConfig -> x.toJson().toString() })
    }
}
