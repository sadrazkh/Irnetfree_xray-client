package com.irnetfree.vpn.core

import android.content.Context
import androidx.compose.runtime.mutableStateOf
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

/**
 * Local JSON store (SharedPreferences) for servers, chains, pool, subscriptions
 * and settings. Also resolves a UI "selection" into a concrete ConnectionPlan.
 *
 * Selection ids:  "<serverId>" | "<groupId>" | "chain:<id>" | "__pool__" | "__advanced__" | "__advanced__:<profileId>"
 *
 * [prefs] is the preferences file "irnetfree" behind Prefs (Prefs.kt): the app
 * opens the real one from a Context ([get]); the JVM tests hand in a map
 * (StoreTest), since a Context cannot be made off a device.
 */
class Store(private val prefs: Prefs) {
    constructor(context: Context) : this(SharedPrefs(context.getSharedPreferences("irnetfree", Context.MODE_PRIVATE)))

    /** Moves with every [saveServers], so an older list written late can tell it was overtaken. Up here: the init block below saves. */
    private val serversWrites = AtomicInteger()

    /** The servers. A RevList (plan 04 C4): [serverById] and the plans look them up in an index rebuilt only when the list changed. */
    val servers: RevList<ServerConfig> = RevList(read("servers") { ServerConfig.fromJson(it) })
    val chains: MutableList<ChainConfig> = read("chains") { ChainConfig.fromJson(it) }
    val pool: MutableList<PoolEntry> = read("pool") { PoolEntry.fromJson(it) }
    val subs: MutableList<Subscription> = read("subs") { Subscription.fromJson(it) }
    /** Groups (Groups.kt): several servers used as one config, under their own `grp-…` ids. */
    val groups: MutableList<GroupConfig> = readGroups()
    var settings: AppSettings = loadSettings()
    /** The routing profiles (RoutingProfiles.kt); never empty once the store is open. */
    val profiles: MutableList<RoutingProfile> = ArrayList()
    var selection: String = prefs.getString("selection", "") ?: ""
    /** The choice before [selection]: where a selection whose server is gone falls back to (Selection.repair). */
    var previousSelection: String = prefs.getString("selectionPrev", "") ?: ""
        private set

    /**
     * The installed extensions (Modules.kt): id → true. A Compose state, so a
     * screen or menu that asked is redrawn the moment one is installed or removed.
     */
    private val modulesState = mutableStateOf<Map<String, Boolean>>(emptyMap())
    val modules: Map<String, Boolean> get() = modulesState.value

    // The selection is checked on every start as well: one saved before ids
    // were stable, or naming a server removed while the app was not running,
    // comes back as the choice before it (or the first server), not as "—".
    // The extensions after the profiles: a store from before is migrated by what it uses.
    init { migrateServers(); migrateProfiles(); repairSelection(); migrateModules(); I18n.setLang(settings.lang) }

    /**
     * The extensions at start: the stored set, or — the first start of this
     * version — the ones the store uses (Modules.migrate), written once and
     * marked, so a later start never migrates again. A fresh install uses
     * nothing and starts with all of them off.
     */
    private fun migrateModules() {
        if (prefs.getBoolean(Modules.MIGRATED_KEY, false)) {
            modulesState.value = Modules.fromJson(prefs.getString(Modules.STORE_KEY, null))
            return
        }
        val m = Modules.migrate(Modules.inUseOf(moduleData()))
        modulesState.value = m
        writeModules(m)
    }
    private fun writeModules(m: Map<String, Boolean>) =
        prefs.edit().putString(Modules.STORE_KEY, Modules.toJson(m)).putBoolean(Modules.MIGRATED_KEY, true).apply()

    /** Is extension [id] installed? */
    fun moduleOn(id: String): Boolean = Modules.isOn(modules, id)

    /** What Modules.inUseOf counts, as the store holds it now. */
    fun moduleData(): Modules.Data = Modules.Data(
        servers = servers.toList(), groups = groups.toList(), chains = chains.toList(), pool = pool.toList(),
        profiles = profiles.toList(), settings = settings, selection = selection, lanShareEnabled = lanShareEnabled
    )

    /** How much of the store each extension holds (the Extensions screen's "in use: N"). */
    fun modulesInUse(): Map<String, Int> = Modules.inUseOf(moduleData())

    /**
     * Install or remove extension [id] (Modules.set) and write it. A refused
     * remove (another installed one needs it) writes nothing. Data is never
     * touched: a removed extension's records stay, and work, only hidden.
     */
    fun setModule(id: String, on: Boolean): Modules.SetResult {
        val r = Modules.set(modules, id, on)
        if (r.blockedBy.isEmpty() && r.modules != modules) {
            modulesState.value = r.modules
            writeModules(r.modules)
        }
        return r
    }

    /** Is LAN sharing on (LanShareStore's key, in this same preferences file)? What the lanShare extension counts. */
    val lanShareEnabled: Boolean
        get() = try { LanShare.fromJson(JSONObject(prefs.getString("lanShare", null) ?: "{}")).enabled } catch (_: Exception) { false }

    /**
     * The routing profiles at start (RoutingProfiles.migrate): the first start
     * of this version turns today's settings into `rp-default`; a store whose
     * settings were changed since by an older app takes them back into
     * `rp-default`. Then `rp-default` is mirrored into the settings keys.
     */
    private fun migrateProfiles() {
        val stored: List<RoutingProfile>? = if (!prefs.contains(RoutingProfiles.STORE_KEY)) null
            else read(RoutingProfiles.STORE_KEY) { o: JSONObject -> RoutingProfile.fromJson(o) }
        val m = RoutingProfiles.migrate(stored, settings)
        profiles.clear(); profiles.addAll(m.profiles)
        if (m.changed) writeProfiles()
        val mirrored = RoutingProfiles.mirrorToSettings(profiles, settings)
        if (mirrored != settings) saveSettings(mirrored)
    }

    /**
     * One-time upgrade of the saved servers to the shape the current parser and
     * config builder expect (see LinkParser.migrateStoredServer). Runs once, when
     * the store is created, and writes back — so it costs one pass over the list
     * per launch at most, and every later read sees the migrated records.
     */
    private fun migrateServers() {
        if (servers.isEmpty()) return
        var changed = false
        for (i in servers.indices) {
            val m = LinkParser.migrateStoredServer(servers[i])
            // migrateStoredServer hands back the very same object when there is
            // nothing to do, so this stays false on every launch after the first.
            if (m !== servers[i]) { servers[i] = m; changed = true }
        }
        // Two servers under one id (newId had 16 random bits a millisecond, and a
        // big subscription is parsed many to the millisecond): tapping the second
        // connected the first, a delete took both. The second of a pair gets an id
        // of its own; the first keeps the one chains, rules and the selection name.
        val seen = HashSet<String>()
        for (i in servers.indices) {
            val s = servers[i]
            if (seen.add(s.id)) continue
            var id: String
            do { id = newId(s.id.substringBefore('-').ifEmpty { "s" }) } while (id in seen)
            seen.add(id)
            servers[i] = s.copy(id = id)
            changed = true
        }
        if (changed) saveServers()
    }

    fun saveServers() { serversWrites.incrementAndGet(); writeServers(serversJson(servers)) }
    /**
     * [list] as [saveServers] writes it. Any thread, on a list nobody is changing: for a long one off the main thread ([serversWriteMark]).
     * A record org.json cannot write (JsonSafe — a NaN its parser let in) is left out, and said; the
     * rest are written. Null only if even those cannot be: then nothing is written and the last saved list stays.
     */
    fun serversJson(list: List<ServerConfig>): String? {
        JsonSafe.text(JSONArray(list.map { it.toJson() }))?.let { t: String -> return t }
        val ok = JSONArray()
        for (s in list) {
            val o = s.toJson()
            if (JsonSafe.text(o) != null) ok.put(o)
            else warn("⚠ Server \"${s.name}\" could not be saved: it holds a number JSON cannot carry (NaN or Infinity) — delete it and add it again from a clean link")
        }
        return JsonSafe.text(ok)
    }
    /** Where the writes are now: taken on the main thread before [serversJson] runs elsewhere, and handed to [writeServersJson]. */
    fun serversWriteMark(): Int = serversWrites.get()
    /** Write what [serversJson] made, unless a [saveServers] since [mark] has already written the newer list. */
    fun writeServersJson(json: String?, mark: Int) { if (serversWrites.get() == mark) writeServers(json) }
    /**
     * A write of the list begins elsewhere (the screens' AppWork.saveServers, plan 05 A3): its mark
     * for [writeServersJson]. It moves the count, so a write begun before this one and finished
     * after it is skipped — the older list never lands over the newer — and any save after it wins.
     */
    fun beginServersWrite(): Int = serversWrites.incrementAndGet()

    /**
     * [list] added at the end of the servers and, when nothing is selected, [select] chosen —
     * by default the first of them: the add / select-if-none sequence five screens each
     * copied (plan 05 A14). Not written here: the caller saves the list ([saveServers], or off
     * the main thread). True when the selection was set.
     */
    fun addServers(list: List<ServerConfig>, select: String? = list.firstOrNull()?.id): Boolean {
        servers.addAll(list)
        val pick: String = select ?: return false
        if (selection.isNotEmpty() || pick.isEmpty()) return false
        saveSelection(pick)
        return true
    }
    private fun writeServers(json: String?) {
        if (json == null) { warn("⚠ The server list could not be saved — the last saved copy is kept"); return }
        prefs.edit().putString("servers", json).apply()
    }
    fun saveChains() = putJson("chains", JSONArray(chains.map { it.toJson() }))
    fun savePool() = putJson("pool", JSONArray(pool.map { it.toJson() }))
    fun saveSubs() = putJson("subs", JSONArray(subs.map { it.toJson() }))
    /** Write the groups, each normalized as the desktop's groups:set does (Groups.normalizeGroups). */
    fun saveGroups() {
        val n = Groups.normalizeGroups(groups.toList())
        groups.clear(); groups.addAll(n)
        putJson(Groups.STORE_KEY, JSONArray(groups.map { g: GroupConfig -> g.toJson() }))
    }
    /**
     * [v]'s text under [key] — unless org.json cannot write it (JsonSafe.text: null). Then nothing is
     * written and the last saved text stays: putString(key, null) REMOVES the key, and the whole list was gone.
     */
    private fun putJson(key: String, v: Any) {
        val text = JsonSafe.text(v)
        if (text == null) { warn("⚠ Could not save \"$key\": something in it holds a number JSON cannot carry — the last saved copy is kept"); return }
        prefs.edit().putString(key, text).apply()
    }
    fun saveSelection(sel: String) {
        previousSelection = Selection.previousAfterPick(selection, previousSelection, sel, serverIds(), chainIds(), profileIds(), groupIds())
        selection = sel
        writeSelection()
    }
    /**
     * The settings, with `rp-default` mirrored into routeRules / routeDefault /
     * advancedUseMode whatever copy the caller held: a screen writes back the
     * whole AppSettings it opened with, and an older copy must not put old
     * rules back under the profile's name.
     */
    fun saveSettings(sNew: AppSettings) {
        val s = RoutingProfiles.mirrorToSettings(profiles, sNew)
        settings = s; prefs.edit().putString("settings", s.toJson().toString()).apply()
        I18n.setLang(s.lang)   // the app's language: every screen redraws in it at once
    }

    /**
     * One change to the settings, made to the store's current value and saved (plan 05 A7):
     * a screen's own copy, read when it opened and written back whole, undid what another
     * screen had saved since. [change] is pure: it is handed the settings as they are now.
     * → the settings as saved.
     */
    fun updateSettings(change: (AppSettings) -> AppSettings): AppSettings {
        saveSettings(change(settings))
        return settings
    }

    /** Write the routing profiles, and `rp-default` into the settings keys (an older app and an old backup read those). */
    fun saveProfiles() {
        writeProfiles()
        val mirrored = RoutingProfiles.mirrorToSettings(profiles, settings)
        if (mirrored != settings) saveSettings(mirrored)
    }
    private fun writeProfiles() = putJson(RoutingProfiles.STORE_KEY, JSONArray(profiles.map { p: RoutingProfile -> p.toJson() }))

    private fun writeSelection() = prefs.edit().putString("selection", selection).putString("selectionPrev", previousSelection).apply()
    private fun serverIds(): Set<String> = servers.mapTo(HashSet()) { it.id }
    private fun chainIds(): Set<String> = chains.mapTo(HashSet()) { it.id }
    private fun profileIds(): Set<String> = profiles.mapTo(HashSet()) { p: RoutingProfile -> p.id }
    private fun groupIds(): Set<String> = groups.mapTo(HashSet()) { g: GroupConfig -> g.id }

    /** Does the selection name something that exists (a server, a group, a chain, the pool, a routing profile)? */
    fun selectionResolves(): Boolean = Selection.resolves(selection, serverIds(), chainIds(), profileIds(), groupIds())

    /**
     * Point the selection at something that exists — after a server or chain
     * is deleted, a subscription refresh has dropped the selected server, and
     * on every start. A selection that still resolves is left exactly as it is.
     * True when it moved (the caller says so).
     */
    fun repairSelection(prefer: String = ""): Boolean {
        val next = Selection.repair(selection, previousSelection, servers.map { it.id }, chains.map { it.id }, profiles.map { p: RoutingProfile -> p.id }, groups.map { g: GroupConfig -> g.id }, prefer)
        if (next == selection) return false
        selection = next
        previousSelection = ""   // what it fell back from is gone, and what it fell back to is now current
        writeSelection()
        return true
    }

    /** Whether the app has asked for POST_NOTIFICATIONS yet (Android 13+; asked once, before a first connect). */
    var notifAsked: Boolean
        get() = prefs.getBoolean("notifAsked", false)
        set(v) { prefs.edit().putBoolean("notifAsked", v).apply() }

    /** Whether a connect has ever come up from this app (Home's battery card waits for it). */
    var everConnected: Boolean
        get() = prefs.getBoolean("everConnected", false)
        set(v) { prefs.edit().putBoolean("everConnected", v).apply() }

    /** Home's battery card was closed: not shown again. */
    var batteryCardDismissed: Boolean
        get() = prefs.getBoolean("batteryCardDismissed", false)
        set(v) { prefs.edit().putBoolean("batteryCardDismissed", v).apply() }

    /** The Servers screen's folded groups (ServerGroups keys), kept across restarts. */
    var collapsedGroups: Set<String>
        get() = try { ServerConfig.strList(JSONArray(prefs.getString("collapsedGroups", "[]"))).toSet() } catch (_: Exception) { emptySet() }
        set(v) { prefs.edit().putString("collapsedGroups", JSONArray(v.toList()).toString()).apply() }

    /** The Servers screen's order inside a group: by measured speed (NextConfig, ServerGroups) or, the default, as the panel lists them. */
    var sortByPing: Boolean
        get() = prefs.getBoolean("sortByPing", false)
        set(v) { prefs.edit().putBoolean("sortByPing", v).apply() }

    /*
     * The update notice (UpdateCheck): when GitHub last answered (0 = never),
     * the newest release it named ("v1.18.1") and that release's APK (or its
     * page), and the version "Later" was tapped on — not mentioned again.
     */
    var updateCheckedAt: Long
        get() = prefs.getLong("updateCheckedAt", 0L)
        set(v) { prefs.edit().putLong("updateCheckedAt", v).apply() }
    var updateLatest: String
        get() = prefs.getString("updateLatest", "") ?: ""
        set(v) { prefs.edit().putString("updateLatest", v).apply() }
    var updateUrl: String
        get() = prefs.getString("updateUrl", "") ?: ""
        set(v) { prefs.edit().putString("updateUrl", v).apply() }
    var updateDismissed: String
        get() = prefs.getString("updateDismissed", "") ?: ""
        set(v) { prefs.edit().putString("updateDismissed", v).apply() }

    /*
     * Mux (Mux.kt, spec §4). Kept under keys of their own, not inside
     * AppSettings: the Settings screen writes AppSettings back whole from the
     * copy it opened with, and the connect path writes verdicts meanwhile.
     */

    /** Settings → Mux: "off" (the default — also for an install that never set it) | "auto" | "on". */
    var muxMode: String
        get() = Mux.modeOf(prefs.getString("muxMode", null))
        set(v) { prefs.edit().putString("muxMode", Mux.modeOf(v)).apply() }

    /**
     * What the mux tests found, by server fingerprint (Mux.fingerprint) →
     * {ok, at, recheck?, retryAfter?} (Mux.Probe); at most 500, the oldest dropped.
     */
    var muxProbes: Map<String, Mux.Probe>
        get() = Mux.probesFromJson(prefs.getString("muxProbes", null))
        set(v) { prefs.edit().putString("muxProbes", Mux.probesToJson(Mux.capped(v))).apply() }

    /** What a test left for a server (Mux.record: ok 7 days, unsupported 1, an unclear one retried in an hour). Any thread. */
    fun rememberMux(fingerprint: String, probe: Mux.Probe) {
        synchronized(MUX_LOCK) { muxProbes = muxProbes + Pair(fingerprint, probe) }
    }

    /**
     * A muxed connection dropped: these servers' ok verdicts are kept and
     * marked for a recheck — the next connect that may test, tests them again
     * (Mux.markRecheck). Any thread.
     */
    fun markMuxRecheck(fingerprints: Collection<String>) {
        if (fingerprints.isEmpty()) return
        synchronized(MUX_LOCK) { muxProbes = Mux.markRecheck(muxProbes, fingerprints) }
    }

    /**
     * A stored list. One element that is not an object, or not a record, is
     * that element lost — not every element after it: the read stopped there,
     * and the next save wrote the cut list over the whole one.
     */
    private fun <T> read(key: String, map: (JSONObject) -> T): MutableList<T> {
        val out = ArrayList<T>()
        val a: JSONArray = try { JSONArray(prefs.getString(key, "[]") ?: "[]") } catch (_: Exception) { return out }
        for (i in 0 until a.length()) {
            val o = a.optJSONObject(i) ?: continue
            try { out.add(map(o)) } catch (_: Exception) {}
        }
        return out
    }
    private fun readGroups(): MutableList<GroupConfig> {
        val out = ArrayList<GroupConfig>()
        try { out.addAll(Groups.normalizeGroups(JSONArray(prefs.getString(Groups.STORE_KEY, "[]")))) } catch (_: Exception) {}
        return out
    }
    private fun loadSettings(): AppSettings =
        try { AppSettings.fromJson(JSONObject(prefs.getString("settings", "{}"))) } catch (_: Exception) { AppSettings() }

    /*
     * The servers by id, as of [ServerIndex.rev] (plan 04 C4): [ServerIndex.first]
     * is what serverById answers — the first server of an id, as the scan it
     * replaces did — and [ServerIndex.last] what `servers.associateBy` gave the
     * group records and the plans: the last of an id, in the list's order. The
     * two differ only if two servers share an id, which the load repairs.
     */
    private class ServerIndex(val rev: Long, val first: Map<String, ServerConfig>, val last: Map<String, ServerConfig>)
    @Volatile private var serverIndex: ServerIndex? = null

    /** The index of [servers] as the list is now: the last one built while the list has not changed since. */
    private fun index(): ServerIndex {
        val rev = servers.rev   // read before the list: an index never claims a newer list than it saw
        serverIndex?.let { x: ServerIndex -> if (x.rev == rev) return x }
        val last = LinkedHashMap<String, ServerConfig>(servers.size * 2)
        var shared = false
        for (s in servers) if (last.put(s.id, s) != null) shared = true
        val first: Map<String, ServerConfig> = if (!shared) last else HashMap<String, ServerConfig>(servers.size * 2).also { m: HashMap<String, ServerConfig> ->
            for (s in servers) m.putIfAbsent(s.id, s)
        }
        return ServerIndex(rev, first, last).also { x: ServerIndex -> serverIndex = x }
    }

    /* ------------- helpers ------------- */
    fun serverById(id: String): ServerConfig? = index().first[id]
    fun chainById(id: String) = chains.firstOrNull { it.id == id }
    fun groupById(id: String) = groups.firstOrNull { g: GroupConfig -> g.id == id }
    /** A group as a plan carries it (Groups.groupRecord): null when there is no such group, or none of its servers is left. */
    fun groupRecord(id: String): ServerConfig? {
        val g = groupById(id) ?: return null
        return Groups.groupRecord(g, index().last)
    }
    /** How many servers group [id] dials — Groups.sizeOf(groupRecord(id)), without making the record; 0: no such group, or none left. */
    fun groupSize(id: String): Int {
        val g = groupById(id) ?: return 0
        return Groups.memberCount(g, index().last)
    }
    /** What a server id or a group id names: the server, or the group as its record. */
    fun recordById(id: String): ServerConfig? = serverById(id) ?: groupRecord(id)
    /**
     * A chain's hops: servers, and groups as their records (a group is a hop
     * like a server). One imported with a member this phone could not read
     * (RouteShare's `unreadable-…`) has none: a shorter chain would dial the
     * rest straight from here — and so has one with a group that is gone or has
     * no server left (the hop it stood for would be skipped the same way), and
     * one with a server that is gone: a subscription refresh drops servers
     * without touching the chains that name them, and the chain then connected
     * one hop short — A → B → corp-WG as A → corp-WG, leaving at the wrong
     * exit. The chain editor shows such a hop in red, to remove or replace.
     */
    fun chainMembers(c: ChainConfig): List<ServerConfig> {
        if (c.members.any { m: String -> m.startsWith(RouteShare.UNREADABLE_PREFIX) }) return emptyList()
        val out = ArrayList<ServerConfig>()
        for (m in c.members) {
            val s = serverById(m)
            if (s != null) { out.add(s); continue }
            if (Groups.isGroupId(m)) { out.add(groupRecord(m) ?: return emptyList()); continue }
            return emptyList()
        }
        return out
    }
    fun chainReady(c: ChainConfig) = chainMembers(c).size >= 2

    fun poolTargetValid(t: String): Boolean = when {
        t.isEmpty() -> false
        t.startsWith("chain:") -> chainById(t.substring(6))?.let { chainReady(it) } == true
        else -> recordById(t) != null
    }
    fun poolEnabledValid() = pool.filter { it.enabled && it.socksPort > 0 && poolTargetValid(it.target) }
    /** A profile the home picker offers: advanced routing is on, and it has rules or a default. */
    fun profileReady(p: RoutingProfile) = settings.advancedRouting && (p.rules.isNotEmpty() || p.def.isNotEmpty())
    fun profileById(id: String) = profiles.firstOrNull { p: RoutingProfile -> p.id == id }
    /** The profile the selection connects (`__advanced__` = the first one), or null when it names none. */
    fun selectedProfile(): RoutingProfile? = RoutingProfiles.profileIdOf(selection, profiles)?.let { id: String -> profileById(id) }

    /**
     * Does a routing target still name something the builder can dial — a
     * server, or a chain with at least one server left? direct, block, "" and
     * the legacy 'proxy' always do (ConfigBuilder's Registry.exists).
     */
    fun targetExists(t: String): Boolean = when {
        t.isEmpty() || t == "direct" || t == "block" || t == "proxy" -> true
        t.startsWith("chain:") -> chainById(t.substring(6))?.let { c: ChainConfig -> chainMembers(c).isNotEmpty() } == true
        // a group is there while one of its servers is (Groups.groupRecord)
        else -> recordById(t) != null
    }

    /** A routing target in words: a server's name, "⧉ group", "⛓ chain", Direct, Block, "⚓ Exit at the base", or what is missing. */
    fun targetLabel(t: String): String = when {
        t.isEmpty() -> "first server"
        t == "direct" -> "Direct"
        t == "block" -> "Block"
        t == "proxy" -> "Proxy (first server)"
        t == RoutingProfiles.TARGET_BASE -> "⚓ Exit at the base"
        t.startsWith("chain:") -> chainById(t.substring(6))?.let { c: ChainConfig -> "⛓ ${c.name}" } ?: "missing chain"
        Groups.isGroupId(t) && serverById(t) == null -> groupById(t)?.let { g: GroupConfig -> "⧉ ${g.name}" } ?: "missing group"
        else -> serverById(t)?.name ?: "missing server"
    }

    /** [t] as a target of [p]: "exit at the base" is there while [p]'s base is (no base: it is not). */
    fun targetExists(t: String, p: RoutingProfile): Boolean =
        if (t == RoutingProfiles.TARGET_BASE) p.base?.let { b: String -> targetExists(b) } == true else targetExists(t)

    /** [t] as a target of [p] in words: "exit at the base" names the base it stands for. */
    fun targetLabel(t: String, p: RoutingProfile): String {
        if (t != RoutingProfiles.TARGET_BASE) return targetLabel(t)
        val b = p.base ?: return "⚓ Exit at the base (no base)"
        return "⚓ Exit at the base (${targetLabel(b)})"
    }

    /** Replace the lists with what an import made of them (RouteShare.applyImport), and write them. */
    fun applyImported(r: RouteShare.Imported) {
        servers.clear(); servers.addAll(r.servers); saveServers()
        chains.clear(); chains.addAll(r.chains); saveChains()
        profiles.clear(); profiles.addAll(r.profiles); saveProfiles()
    }

    /**
     * Delete a server; a selection that named it falls back (repairSelection).
     * Chains and groups keep its id. A group's record skips a member that is
     * gone, and the editor shows it as missing (groups.js). A chain with a hop
     * gone does not connect and says which chain to fix ([chainMembers]), as
     * after a subscription refresh or [deleteSubscription].
     *
     * Until v1.48.0 this removed the id from every chain, so A → B → C with B
     * deleted by hand connected as A → C without a word, leaving at an exit the
     * user never chose, while the same B dropped by a refresh made the chain
     * refuse. The owner chose refusal for both (2026-12-03, OQ-22; D-034). The
     * desktop's servers:delete never pruned chains either.
     */
    fun deleteServer(id: String) {
        servers.removeAll { it.id == id }; saveServers()
        repairSelection()
    }

    /** Delete a subscription with the servers it brought; a selection among them falls back. */
    fun deleteSubscription(id: String) {
        servers.removeAll { it.subId == id }; saveServers()
        subs.removeAll { it.id == id }; saveSubs()
        repairSelection()
    }

    /** Delete a chain; a selection that named it falls back. */
    fun deleteChain(id: String) {
        chains.removeAll { it.id == id }; saveChains()
        repairSelection()
    }

    /**
     * Delete a group; a selection that named it falls back. Chains keep its id
     * and refuse until the hop is replaced or removed, as for a server
     * ([deleteServer]; D-034).
     */
    fun deleteGroup(id: String) {
        groups.removeAll { g: GroupConfig -> g.id == id }; saveGroups()
        repairSelection()
    }

    fun selectionLabel(): String = when {
        selection == POOL_ID -> "🧩 Proxy Pool (${poolEnabledValid().size})"
        Selection.isAdvanced(selection) -> "🧭 " + (selectedProfile()?.name ?: "—")
        selection.startsWith("chain:") -> "⛓ " + (chainById(selection.substring(6))?.name ?: "—")
        else -> serverById(selection)?.name ?: groupById(selection)?.let { g: GroupConfig -> "⧉ ${g.name}" } ?: "—"
    }

    fun buildPlan(): ConnectionPlan {
        val sel = selection
        // What a plan carries beside its own servers, worked out only by the
        // kinds that carry it (plan 04 C4): a server's or a chain's plan made
        // every group record and every chain's hops first, and threw them away.
        // The same maps as before, in the same order, when a kind does use them.
        val plainById: Map<String, ServerConfig> by lazy(LazyThreadSafetyMode.NONE) { index().last }
        // a group is a record beside the servers (Groups.groupRecord), so its id is a
        // target, a base, a pool entry and a selection like a server's (main.js buildPlan)
        val groupRecs: Map<String, ServerConfig> by lazy(LazyThreadSafetyMode.NONE) { Groups.groupRecordsById(groups, plainById) }
        val serversById: Map<String, ServerConfig> by lazy(LazyThreadSafetyMode.NONE) {
            val m = LinkedHashMap<String, ServerConfig>(plainById)
            for ((k, v) in groupRecs) { if (!m.containsKey(k)) m[k] = v }
            m
        }
        val chainsById: Map<String, List<ServerConfig>> by lazy(LazyThreadSafetyMode.NONE) { chains.associate { it.id to chainMembers(it) } }
        return when {
            sel == POOL_ID -> {
                val entries = poolEnabledValid()
                if (entries.isEmpty()) throw IllegalStateException("Enable at least one valid proxy in the pool")
                ConnectionPlan.Pool(entries, entries.first().target, serversById, chainsById)
            }
            Selection.isAdvanced(sel) -> {
                val p = selectedProfile() ?: throw IllegalStateException("This routing profile no longer exists — pick another one")
                if (p.rules.isEmpty() && p.def.isBlank()) throw IllegalStateException("Add at least one routing rule")
                // "exit at the base" is the base itself from here on; a default there without a base,
                // or anything there when the base is gone, refuses
                val r = RoutingProfiles.planRoutes(p, servers.firstOrNull()?.id ?: "direct") { t: String -> targetExists(t) }
                ConnectionPlan.Advanced(r.rules, r.def, serversById, chainsById,
                    defVia = r.defVia, base = p.base, useMode = p.useMode, profileId = p.id)
            }
            sel.startsWith("chain:") -> {
                val c = chainById(sel.substring(6)) ?: throw IllegalStateException("Chain not found")
                val members = chainMembers(c)
                if (members.isEmpty() && c.members.isNotEmpty())
                    throw IllegalStateException("Chain \"${c.name}\": one of its hops is gone (a server a subscription no longer has, or an empty group) — remove or replace it under Chains & groups")
                if (members.size < 2) throw IllegalStateException("This chain needs at least 2 servers")
                ConnectionPlan.Chain(c.name, members, c.id)
            }
            else -> {
                val server = serverById(sel)
                val group = if (server == null) groupById(sel) else null
                when {
                    server != null -> ConnectionPlan.Single(server)
                    group != null -> ConnectionPlan.Single(groupRecs[group.id]
                        ?: throw IllegalStateException("The group “${group.name}” has no server left — add servers to it under Chains & groups"))
                    else -> throw IllegalStateException("Select a server first")
                }
            }
        }
    }

    companion object {
        const val POOL_ID = Selection.POOL

        /** The mux verdicts' read-modify-write: the connect thread remembers, the service forgets. */
        private val MUX_LOCK = Any()

        @Volatile private var shared: Store? = null

        /** Where the store says what it could not save — the session log (IRApp sets it; core does not see VpnState). */
        @Volatile var warn: (String) -> Unit = {}

        /**
         * The process's one store, for the UI. Work that outlives a screen — a
         * subscription fetch, ⚡ fastest — writes into the lists it started
         * with; an activity recreated meanwhile must be showing those same
         * lists, not a second copy read from disk that the next save of either
         * would overwrite.
         */
        fun get(ctx: Context): Store =
            shared ?: synchronized(this) { shared ?: Store(ctx.applicationContext).also { shared = it } }
    }
}
