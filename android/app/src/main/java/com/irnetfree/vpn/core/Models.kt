package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * A single proxy config (mirrors the desktop `server` object): a normalized
 * record plus a ready-to-use Xray outbound (without a tag; the builder adds it).
 * `subId` links it to the subscription it came from (null = added manually).
 */
data class ServerConfig(
    val id: String,
    val name: String,
    val protocol: String,
    val address: String,
    val port: Int,
    val outbound: JSONObject,
    val raw: String = "",
    val subId: String? = null,
    // Per-config core (EngineChoice.kt): null = follow the app-wide default,
    // "xray" the in-process core, "xray-pattn" the bundled patterniha binary,
    // "sing-box" the bundled sing-box binary (single configs only).
    val engine: String? = null,
    // A WireGuard's own resolvers and search domains (`DNS = 10.0.0.53, corp.local`
    // in its .conf, `dns=` in its link): asked THROUGH that tunnel for the names
    // inside it. See DnsPlan.TargetResolver / configBuilder.js wgResolvers.
    val dns: List<String> = emptyList(),
    val dnsDomains: List<String> = emptyList(),
    // Certificate pinned on first use (CertPin.kt): the SHA-256 (hex) of the leaf
    // certificate a TLS server presented, when its link asked for allowInsecure.
    val certPin: String = "",
    val certPinAt: String = "",
    val certPinCheckedAt: Long = 0,
    // The edit-sheet fields the USER has changed on this server (ServerEditor
    // field names, accumulated over every save). A subscription refresh keeps
    // these and nothing else of the old record's connection (SubRefresh.carry):
    // what the user did is recorded when they do it, never inferred afterwards.
    val edited: List<String> = emptyList(),
    // A server imported from a whole Xray JSON config (JsonImport.kt): source
    // "json", the config itself, the helper outbounds its main outbound dials
    // through (with their original tags), and how it runs — "full" inside the
    // app (the default) or "raw", exactly as written. `outbound` is still the
    // main outbound, so ping, chains, routing and mux see an ordinary server.
    // `jsonInfo` is derived from `json` on import and on every save.
    val source: String = "",
    val json: JSONObject? = null,
    val extraOutbounds: List<JSONObject> = emptyList(),
    val jsonMode: String = JsonImport.MODE_FULL,
    val jsonInfo: JsonInfo? = null,
    // Mux for this server (the editor's Advanced tab, the desktop's `mux`):
    // "" the app's setting, "on" muxed untested (when eligible), "off" never;
    // its own concurrency numbers over Mux.MUX's. Never in a link.
    val mux: String = "",
    val muxConcurrency: Int? = null,
    val xudpConcurrency: Int? = null,
    // A WARP server's account, as Cloudflare told it when the + WARP sheet
    // made it (Warp.AccountInfo, the desktop's `server.warp`): its type, how
    // the WARP+ key went, its data figures, its devices — or only that it was
    // imported. Written only when there is one, so other records are unchanged.
    val warp: Warp.AccountInfo? = null
) {
    /** Imported from an Xray JSON config, with the config at hand. */
    val isJson: Boolean get() = source == JsonImport.SOURCE && json != null

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("protocol", protocol)
        put("address", address); put("port", port); put("outbound", outbound)
        put("raw", raw); if (subId != null) put("subId", subId)
        if (engine != null) put("engine", engine)
        if (dns.isNotEmpty()) put("dns", JSONArray(dns))
        if (dnsDomains.isNotEmpty()) put("dnsDomains", JSONArray(dnsDomains))
        if (certPin.isNotEmpty()) { put("certPin", certPin); put("certPinAt", certPinAt); put("certPinCheckedAt", certPinCheckedAt) }
        if (edited.isNotEmpty()) put("edited", JSONArray(edited))
        if (mux.isNotEmpty()) put("mux", mux)
        muxConcurrency?.let { n: Int -> put("muxConcurrency", n) }
        xudpConcurrency?.let { n: Int -> put("xudpConcurrency", n) }
        warp?.let { w: Warp.AccountInfo -> put("warp", w.toJson()) }
        if (source.isNotEmpty()) put("source", source)
        val cfg = json
        if (cfg != null) {
            put("json", cfg)
            put("extraOutbounds", JSONArray().apply { extraOutbounds.forEach { o: JSONObject -> put(o) } })
            put("jsonMode", jsonMode)
            jsonInfo?.let { info: JsonInfo -> put("jsonInfo", info.toJson()) }
        }
    }

    companion object {
        fun fromJson(o: JSONObject): ServerConfig {
            // `dns` may be a list, or (a hand-edited store, an older record) the
            // .conf's own comma-separated line — the desktop's repairWgDnsFields.
            var dns = strList(o.optJSONArray("dns"))
            var domains = strList(o.optJSONArray("dnsDomains"))
            val dnsRaw = o.opt("dns")
            if (dnsRaw is String && dnsRaw.isNotBlank()) {
                val (d, dd) = LinkParser.splitDnsField(dnsRaw)
                dns = d; if (domains.isEmpty()) domains = dd
            }
            return ServerConfig(
                id = o.optString("id", newId("s")),
                name = o.optString("name"),
                protocol = o.optString("protocol"),
                address = o.optString("address"),
                port = o.optInt("port"),
                // nested, whatever form a backup or a newer client's record wrote it in (CoreCompat.nestOutbound):
                // every reader of a record expects vnext / servers; the core's own form is written at connect
                outbound = CoreCompat.nestOutbound(o.optJSONObject("outbound") ?: JSONObject()),
                raw = o.optString("raw"),
                subId = if (o.has("subId") && !o.isNull("subId")) o.optString("subId") else null,
                engine = if (o.has("engine") && !o.isNull("engine")) o.optString("engine") else null,
                dns = dns,
                dnsDomains = domains,
                certPin = CertPin.normalizePin(o.optString("certPin")),
                certPinAt = o.optString("certPinAt"),
                certPinCheckedAt = o.optLong("certPinCheckedAt", 0),
                edited = strList(o.optJSONArray("edited")),
                source = o.optString("source", ""),
                json = o.optJSONObject("json"),
                extraOutbounds = objList(o.optJSONArray("extraOutbounds")).map { h: JSONObject -> CoreCompat.nestOutbound(h) },
                jsonMode = JsonImport.modeOf(o.optString("jsonMode", JsonImport.MODE_FULL)),
                // derived: re-read from the config when an older record lacks it
                jsonInfo = JsonInfo.fromJson(o.optJSONObject("jsonInfo")) ?: o.optJSONObject("json")?.let { c: JSONObject -> JsonImport.jsonInfo(c) },
                mux = o.optString("mux", "").let { v: String -> if (v == "on" || v == "off") v else "" },
                muxConcurrency = if (o.has("muxConcurrency")) o.optInt("muxConcurrency").takeIf { n: Int -> n > 0 } else null,
                xudpConcurrency = if (o.has("xudpConcurrency")) o.optInt("xudpConcurrency").takeIf { n: Int -> n > 0 } else null,
                warp = Warp.AccountInfo.fromJson(o.optJSONObject("warp"))
            )
        }

        fun objList(a: JSONArray?): List<JSONObject> =
            if (a == null) emptyList() else (0 until a.length()).mapNotNull { i: Int -> a.optJSONObject(i) }

        fun strList(a: JSONArray?): List<String> =
            if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.opt(it) as? String }.map { it.trim() }.filter { it.isNotEmpty() }
    }
}

/** One routing rule of a JSON config, in words: what it matches → where it sends it. */
data class JsonRule(val match: String, val to: String)

/**
 * What a JSON server's own config holds that full mode does not use — its
 * routing rules, its DNS, its balancers, its observatory (JsonImport.jsonInfo,
 * the desktop's jsonInfo). The edit sheet lists it; nothing else reads it.
 */
data class JsonInfo(
    val rules: List<JsonRule> = emptyList(),
    val dns: Boolean = false,
    val balancers: Int = 0,
    val observatory: Boolean = false
) {
    fun toJson(): JSONObject = JSONObject()
        .put("rules", JSONArray().apply { rules.forEach { r: JsonRule -> put(JSONObject().put("match", r.match).put("to", r.to)) } })
        .put("dns", dns).put("balancers", balancers).put("observatory", observatory)

    companion object {
        fun fromJson(o: JSONObject?): JsonInfo? {
            if (o == null) return null
            val a = o.optJSONArray("rules") ?: JSONArray()
            val rules = (0 until a.length()).mapNotNull { i: Int -> a.optJSONObject(i) }
                .map { r: JSONObject -> JsonRule(r.optString("match"), r.optString("to")) }
            return JsonInfo(rules, o.optBoolean("dns"), o.optInt("balancers"), o.optBoolean("observatory"))
        }
    }
}

/** A named chain: ordered server ids (first hop -> exit). */
data class ChainConfig(val id: String, val name: String, val members: List<String>) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name)
        put("members", JSONArray().apply { members.forEach { put(it) } })
    }
    companion object {
        fun fromJson(o: JSONObject): ChainConfig {
            val arr = o.optJSONArray("members") ?: JSONArray()
            return ChainConfig(o.optString("id"), o.optString("name", "Chain"),
                (0 until arr.length()).map { arr.getString(it) })
        }
    }
}

/**
 * One member of a group (Groups.kt): a saved server's id, dialled as it is or
 * at an address of its own — a clean CDN IP, another port — with its SNI and
 * Host kept on the server's own name (AddressSwap). Written only when set.
 */
data class GroupMember(val id: String, val address: String? = null, val port: Int? = null) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        if (address != null) put("address", address)
        if (port != null) put("port", port)
    }
}

/**
 * A group (Groups.kt, the desktop's groups.js): several servers used as one
 * config — each new connection through one member, the [strategy] deciding
 * which (roundRobin | leastPing | random). Used wherever a server is; its id
 * (`grp-…`) is the target, the selection, the base, the chain hop.
 * [fallback]: a saved server's id the group falls back to when no member
 * answers (the balancer's fallbackTag) — "" for none, the first member then.
 * Written only when set.
 */
data class GroupConfig(
    val id: String,
    val name: String,
    val strategy: String = Groups.DEFAULT_STRATEGY,
    val members: List<GroupMember> = emptyList(),
    val fallback: String = ""
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("strategy", strategy)
        put("members", JSONArray().apply { members.forEach { m: GroupMember -> put(m.toJson()) } })
        if (fallback.isNotEmpty()) put("fallback", fallback)
    }
    companion object {
        /** A stored group read back, normalized as groups.js does (Groups.normalizeGroup); null when [o] is none. */
        fun fromJson(o: JSONObject?): GroupConfig? = Groups.normalizeGroup(o)
    }
}

/** A proxy-pool entry: an exit exposed on its own local SOCKS/HTTP port. */
data class PoolEntry(
    val id: String, val name: String, val target: String,
    val socksPort: Int, val httpPort: Int, val enabled: Boolean
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("target", target)
        put("socksPort", socksPort); put("httpPort", httpPort); put("enabled", enabled)
    }
    companion object {
        fun fromJson(o: JSONObject) = PoolEntry(
            o.optString("id"), o.optString("name", "Proxy"), o.optString("target"),
            o.optInt("socksPort"), o.optInt("httpPort"), o.optBoolean("enabled", true))
    }
}

/**
 * A subscription source + its last-known usage (from Subscription-Userinfo).
 * `lastUpdated` is the last refresh that brought servers; `lastTried` the last
 * attempt of any outcome, so a failing one waits out the auto-update interval
 * like a good one instead of being fetched again on every visit (SubRefresh.due);
 * `lastError` is what that attempt said when it failed ("" = it did not).
 * `userAgent`: which of Subscriptions.USER_AGENTS it is fetched with (plan 06
 * I1, the owner's OQ-27); a record from before has none and is v2rayNG, what
 * this app always sent.
 */
data class Subscription(
    val id: String,
    val name: String,
    val url: String,
    val serverCount: Int = 0,
    val lastUpdated: Long = 0,
    val autoUpdate: Boolean = true,
    val upload: Long = 0, val download: Long = 0, val total: Long = 0, val expire: Long = 0,
    val lastTried: Long = 0,
    val lastError: String = "",
    val userAgent: String = Subscriptions.DEFAULT_USER_AGENT
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("url", url)
        put("serverCount", serverCount); put("lastUpdated", lastUpdated); put("autoUpdate", autoUpdate)
        put("upload", upload); put("download", download); put("total", total); put("expire", expire)
        put("lastTried", lastTried); if (lastError.isNotEmpty()) put("lastError", lastError)
        put("userAgent", userAgent)
    }
    companion object {
        fun fromJson(o: JSONObject) = Subscription(
            o.optString("id"), o.optString("name", "Sub"), o.optString("url"),
            o.optInt("serverCount"), o.optLong("lastUpdated"), o.optBoolean("autoUpdate", true),
            o.optLong("upload"), o.optLong("download"), o.optLong("total"), o.optLong("expire"),
            o.optLong("lastTried"), o.optString("lastError"),
            o.optString("userAgent", Subscriptions.DEFAULT_USER_AGENT).ifEmpty { Subscriptions.DEFAULT_USER_AGENT })
    }
}

/**
 * One advanced-routing rule: match a kind/value and send it to a target.
 * `via` (RoutingProfiles): "" or "inherit" = the profile's base, if it has
 * one; "none" = dial the target directly; a server id or `chain:<id>` = ride
 * on that base. Written only when set, so a rule without one stores as before.
 */
data class RouteRule(val type: String, val value: String, val target: String, val via: String = "") {
    fun toJson(): JSONObject = JSONObject().apply {
        put("type", type); put("value", value); put("target", target)
        if (via.isNotEmpty()) put("via", via)
    }
    companion object {
        fun fromJson(o: JSONObject) = RouteRule(
            o.optString("type", "domain"), o.optString("value"), o.optString("target", "proxy"),
            // isNull first: Android's org.json hands back "null" for a JSON null
            if (o.isNull("via")) "" else o.optString("via", "")
        )
    }
}

/**
 * One saved advanced routing (RoutingProfiles.kt, the desktop's
 * routingProfiles.js): its rules, the default for everything else, the
 * default's via, whether the simple routing mode applies under the rules, and
 * an optional base every target inherits ("via a base"). `base` is a server id
 * or `chain:<id>`, null = none.
 */
data class RoutingProfile(
    val id: String,
    val name: String,
    val rules: List<RouteRule> = emptyList(),
    val def: String = "",
    val defVia: String = RoutingProfiles.VIA_INHERIT,
    val useMode: Boolean = false,
    val base: String? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name)
        put("rules", JSONArray().apply { rules.forEach { r: RouteRule -> put(r.toJson()) } })
        put("def", def); put("defVia", defVia); put("useMode", useMode)
        put("base", base ?: JSONObject.NULL)
    }
    companion object {
        fun fromJson(o: JSONObject): RoutingProfile {
            val a = o.optJSONArray("rules") ?: JSONArray()
            val rules = (0 until a.length()).mapNotNull { i: Int -> a.optJSONObject(i) }.map { r: JSONObject -> RouteRule.fromJson(r) }
            return RoutingProfiles.normalize(RoutingProfile(
                id = if (o.isNull("id")) "" else o.optString("id"),
                name = if (o.isNull("name")) "" else o.optString("name"),
                rules = rules,
                def = if (o.isNull("def")) "" else o.optString("def"),
                defVia = if (o.isNull("defVia")) RoutingProfiles.VIA_INHERIT else o.optString("defVia"),
                useMode = o.optBoolean("useMode", false),
                base = if (o.isNull("base")) null else o.optString("base")
            ))
        }
    }
}

/** App settings (superset the Android client needs). */
data class AppSettings(
    // the 30000s, away from the 10808/10809/10085 every other Xray client takes
    // (v2rayNG, NekoBox…); a store from before moves on read (fromJson)
    val socksPort: Int = 30808,
    val httpPort: Int = 30809,
    val apiPort: Int = 30085,
    // Name resolution (see DnsPlan.kt / desktop dnsBuilder.js): remote over DoH
    // through the tunnel, an in-country resolver for bypass modes, every
    // port-53 packet answered by the core. `dnsManaged:false` restores the old
    // "use these servers" behaviour.
    val dnsManaged: Boolean = true,
    val dnsRemote: List<String> = DnsPlan.DEFAULT_REMOTE,
    val dnsDirect: List<String> = DnsPlan.DEFAULT_DIRECT_IR,
    val routingMode: String = "global",   // global | bypass-ir | bypass-cn | direct
    val blockAds: Boolean = true,
    val enableSniffing: Boolean = true,
    val logLevel: String = "warning",
    val advancedRouting: Boolean = false,
    // apply routingMode (bypass Iran/China…) UNDER the advanced rules as well
    val advancedUseMode: Boolean = false,
    // The core a config runs on when it does not name one of its own.
    // "xray" = libv2ray in-process; "xray-pattn" = the bundled patterniha
    // fork as a subprocess (EngineChoice.kt, the desktop's engineChoice.js).
    val defaultEngine: String = EngineChoice.XRAY,
    // Simple or advanced, the badge in the header. Advanced shows the chain,
    // pool, routing and log screens behind More; simple hides them and leaves
    // Connect one decision. Default true so an upgrade never hides work the
    // owner already set up.
    val advancedMode: Boolean = true,
    val routeRules: List<RouteRule> = emptyList(),
    val routeDefault: String = "proxy",
    val customRules: List<RouteRule> = emptyList(),
    // per-app routing: mode 'off' | 'allow' (only these apps) | 'disallow' (all but these)
    val perAppMode: String = "off",
    val perApps: List<String> = emptyList(),
    val ipv6: Boolean = false,
    // Connect to the selected config when the app is opened. Off by default:
    // like the desktop (main.js autoConnect), starting a tunnel by itself is a
    // thing the user turns on deliberately.
    val autoConnect: Boolean = false,
    val autoUpdateSubs: Boolean = true,
    val autoUpdateInterval: Int = 60,
    val lang: String = "fa",
    // How often a group's health check asks each member, in seconds
    // (ConfigBuilder.GROUP_PROBE_CHOICES: 10, 30 or 60; plan 06 O8, the
    // owner's OQ-28). 30 here — the desktop's is 10 — so the phone's battery
    // pays a third of the probes. Read by the next connect (SettingsApply).
    val groupProbeSeconds: Int = ConfigBuilder.GROUP_PROBE_DEFAULT,
    // The person's own decoy names and ready-made values on the editor's dialMode
    // card (DialModeBuilder.ownNames / ownPresets clean them): offered there,
    // never part of a connection.
    val dialModeNames: List<String> = emptyList(),
    val dialModePresets: List<DialModePreset> = emptyList()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("socksPort", socksPort); put("httpPort", httpPort); put("apiPort", apiPort); put("portsMoved", true)
        put("dnsManaged", dnsManaged); put("dnsRemote", JSONArray(dnsRemote)); put("dnsDirect", JSONArray(dnsDirect))
        put("routingMode", routingMode)
        put("blockAds", blockAds); put("enableSniffing", enableSniffing); put("logLevel", logLevel)
        put("advancedRouting", advancedRouting); put("advancedUseMode", advancedUseMode)
        put("defaultEngine", defaultEngine)
        put("advancedMode", advancedMode)
        put("routeRules", JSONArray(routeRules.map { it.toJson() }))
        put("routeDefault", routeDefault)
        put("customRules", JSONArray(customRules.map { it.toJson() }))
        put("perAppMode", perAppMode); put("perApps", JSONArray(perApps))
        put("ipv6", ipv6); put("autoConnect", autoConnect); put("autoUpdateSubs", autoUpdateSubs); put("autoUpdateInterval", autoUpdateInterval)
        put("lang", lang)
        put("groupProbeSeconds", groupProbeSeconds)
        put("dialModeNames", JSONArray(dialModeNames)); put("dialModePresets", JSONArray(dialModePresets.map { p: DialModePreset -> p.toJson() }))
    }
    companion object {
        /** The DoH endpoint of a public resolver the old store may have listed as a plain address. */
        private val DOH_FOR = mapOf(
            "1.1.1.1" to "https://1.1.1.1/dns-query", "1.0.0.1" to "https://1.0.0.1/dns-query",
            "8.8.8.8" to "https://8.8.8.8/dns-query", "8.8.4.4" to "https://8.8.4.4/dns-query",
            "9.9.9.9" to "https://9.9.9.9/dns-query", "149.112.112.112" to "https://149.112.112.112/dns-query",
            "94.140.14.14" to "https://94.140.14.14/dns-query", "94.140.15.15" to "https://94.140.15.15/dns-query",
            "208.67.222.222" to "https://208.67.222.222/dns-query", "208.67.220.220" to "https://208.67.220.220/dns-query"
        )
        /** Resolvers that only make sense as the in-country (direct) server. */
        private val IRANIAN = setOf(
            "178.22.122.100", "185.51.200.2",      // Shecan
            "78.157.42.100", "78.157.42.101",      // Electro
            "10.202.10.202", "10.202.10.102",      // Begzar
            "10.202.10.10", "10.202.10.11"         // 403.online
        )

        /**
         * The local ports moved to the 30000s. A store from before (no `portsMoved`)
         * still holding an old default reads as the new one — the desktop's
         * settingsMigrate.js; a port the user chose is kept. These are the phone's
         * own loopback ports, never another device's, so every old default moves
         * (LAN sharing's are stored apart and kept).
         */
        internal fun movedPort(o: JSONObject, key: String, old: Int, now: Int): Int {
            val v = o.optInt(key, now)
            return if (v == old && !o.optBoolean("portsMoved", false)) now else v
        }

        fun fromJson(o: JSONObject): AppSettings {
            fun strList(a: JSONArray?): List<String> = ServerConfig.strList(a)
            // one entry that is not an object is skipped: getJSONObject threw, and every setting fell back to its default
            fun ruleList(a: JSONArray?): List<RouteRule> = if (a == null) emptyList() else (0 until a.length()).mapNotNull { i: Int -> a.optJSONObject(i)?.let { o: JSONObject -> RouteRule.fromJson(o) } }
            // A store from before the managed plan held one `dns` list of plain
            // resolvers. Its known public ones become their DoH endpoints, the
            // Iranian ones the in-country list, anything else is kept as is —
            // the desktop's settingsMigrate.js, applied on read.
            var remote = strList(o.optJSONArray("dnsRemote"))
            var direct = strList(o.optJSONArray("dnsDirect"))
            if (remote.isEmpty() && o.has("dns")) {
                val old = strList(o.optJSONArray("dns"))
                val r = ArrayList<String>(); val d = ArrayList<String>()
                for (ip in old) { if (ip in IRANIAN) d.add(ip) else r.add(DOH_FOR[ip] ?: ip) }
                remote = r
                if (direct.isEmpty() && d.isNotEmpty()) direct = d
            }
            // Every fallback is the constructor's own default: declared once,
            // above (plan 04 C9; AppSettingsTest reads an empty store).
            val d = AppSettings()
            return AppSettings(
                socksPort = movedPort(o, "socksPort", 10808, d.socksPort),
                httpPort = movedPort(o, "httpPort", 10809, d.httpPort),
                apiPort = movedPort(o, "apiPort", 10085, d.apiPort),
                dnsManaged = o.optBoolean("dnsManaged", d.dnsManaged),
                dnsRemote = remote.ifEmpty { d.dnsRemote },
                dnsDirect = direct.ifEmpty { d.dnsDirect },
                routingMode = o.optString("routingMode", d.routingMode),
                blockAds = o.optBoolean("blockAds", d.blockAds),
                enableSniffing = o.optBoolean("enableSniffing", d.enableSniffing),
                logLevel = o.optString("logLevel", d.logLevel),
                advancedRouting = o.optBoolean("advancedRouting", d.advancedRouting),
                advancedUseMode = o.optBoolean("advancedUseMode", d.advancedUseMode),
                defaultEngine = o.optString("defaultEngine", d.defaultEngine).ifBlank { d.defaultEngine },
                advancedMode = o.optBoolean("advancedMode", d.advancedMode),
                routeRules = ruleList(o.optJSONArray("routeRules")),
                routeDefault = o.optString("routeDefault", d.routeDefault),
                customRules = ruleList(o.optJSONArray("customRules")),
                perAppMode = o.optString("perAppMode", d.perAppMode),
                perApps = strList(o.optJSONArray("perApps")),
                ipv6 = o.optBoolean("ipv6", d.ipv6),
                autoConnect = o.optBoolean("autoConnect", d.autoConnect),
                autoUpdateSubs = o.optBoolean("autoUpdateSubs", d.autoUpdateSubs),
                autoUpdateInterval = o.optInt("autoUpdateInterval", d.autoUpdateInterval),
                lang = o.optString("lang", d.lang),
                groupProbeSeconds = o.optInt("groupProbeSeconds", d.groupProbeSeconds),
                dialModeNames = DialModeBuilder.ownNames(strList(o.optJSONArray("dialModeNames"))),
                dialModePresets = DialModeBuilder.ownPresets(DialModePreset.listFrom(o.optJSONArray("dialModePresets")))
            )
        }
    }
}

/**
 * LAN sharing: while connected, the other devices on the phone's Wi-Fi or on
 * its hotspot use the phone as a proxy — a SOCKS5 and an HTTP inbound of their
 * own, on every interface, routed exactly like the tunnel's traffic (the same
 * rules, the same DNS plan) on whichever core runs (ConfigBuilder,
 * SingboxConfig). The tunnel's own socks-in/http-in stay on 127.0.0.1 with
 * their per-session credentials (LocalAuth.kt); these are separate inbounds.
 *
 * Off by default. Password on by default, with a generated username and
 * password the user can read, copy and change; off, anyone on the network can
 * use the connection. Stored under a key of its own (LanShareStore), not inside
 * AppSettings: the Settings screen writes AppSettings back whole from the copy
 * it opened with, and a change made in this section meanwhile was lost with it.
 */
data class LanShare(
    val enabled: Boolean = false,
    val socksPort: Int = DEFAULT_SOCKS,
    val httpPort: Int = DEFAULT_HTTP,
    val auth: Boolean = true,
    val user: String = "",
    val pass: String = ""
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("enabled", enabled); put("socksPort", socksPort); put("httpPort", httpPort)
        put("auth", auth); put("user", user); put("pass", pass)
    }

    /**
     * Why this share cannot open beside [s]'s own inbounds and the pool's, in
     * words for the user; null = it can. Checked by the Settings section as it
     * is typed and again at connect, where a share that no longer fits (the
     * tunnel's port was changed onto it since) is left out of that connection.
     */
    fun problem(s: AppSettings, pool: List<PoolEntry>): String? {
        for ((name, p) in listOf("SOCKS" to socksPort, "HTTP" to httpPort)) {
            if (p < MIN_PORT || p > MAX_PORT) return "The LAN $name port must be between $MIN_PORT and $MAX_PORT"
        }
        if (socksPort == httpPort) return "The LAN SOCKS and HTTP ports must differ"
        for (p in listOf(socksPort, httpPort)) {
            if (p == s.socksPort) return "Port $p is the tunnel's own SOCKS port"
            if (p == s.httpPort) return "Port $p is the tunnel's own HTTP port"
            if (p == s.apiPort) return "Port $p is reserved for the core's API port"
            val e = pool.firstOrNull { it.socksPort == p || it.httpPort == p }
            if (e != null) return "Port $p belongs to the proxy pool (${e.name})"
        }
        if (auth) credentialProblem(user, pass)?.let { m -> return m }
        return null
    }

    /** Blank credentials filled in with generated ones; set ones are kept. */
    fun withCredentials(): LanShare =
        if (user.isNotEmpty() && pass.isNotEmpty()) this
        else copy(user = user.ifEmpty { newUser() }, pass = pass.ifEmpty { newPass() })

    companion object {
        const val DEFAULT_SOCKS = 30810
        const val DEFAULT_HTTP = 30811
        const val MIN_PORT = 1024
        const val MAX_PORT = 65535
        /** The inbound tags, in both config formats: TunnelSetup.withoutLan finds them by these. */
        const val SOCKS_TAG = "lan-socks"
        const val HTTP_TAG = "lan-http"
        /** Every interface: the phone's Wi-Fi address and its hotspot's alike. */
        const val LISTEN = "0.0.0.0"

        // No 0/O, 1/l/i: these get typed on a TV or a laptop by hand.
        private const val ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
        private val rng = java.security.SecureRandom()
        private fun pick(n: Int): String = buildString { repeat(n) { append(ALPHABET[rng.nextInt(ALPHABET.length)]) } }
        fun newUser(): String = "irnf-" + pick(4)
        fun newPass(): String = pick(12)

        fun fromJson(o: JSONObject): LanShare = LanShare(
            enabled = o.optBoolean("enabled", false),
            socksPort = o.optInt("socksPort", DEFAULT_SOCKS),
            httpPort = o.optInt("httpPort", DEFAULT_HTTP),
            auth = o.optBoolean("auth", true),
            user = o.optString("user", ""),
            pass = o.optString("pass", "")
        )

        /**
         * Printable ASCII only (no spaces): SOCKS5 sends them as bytes, and a
         * person types them on another device. The username carries no ":" —
         * HTTP's Basic auth splits the pair on the first one.
         */
        fun credentialProblem(user: String, pass: String): String? {
            fun bad(v: String) = v.any { c -> c.code < 33 || c.code > 126 }
            return when {
                user.isEmpty() -> "Enter a username, or turn the password off"
                pass.isEmpty() -> "Enter a password, or turn the password off"
                user.length > 64 || pass.length > 64 -> "The username and the password take at most 64 characters each"
                bad(user) || bad(pass) -> "Letters, digits and plain symbols only — no spaces"
                user.contains(':') -> "The username cannot contain \":\""
                else -> null
            }
        }

        /**
         * Do [a] and [b] open the same share — the same ports and, with a
         * password, the same credentials? Off (or null) on both sides is the
         * same too. What the running tunnel opened (VpnState.lanShared) against
         * what Settings holds now: different means "applies on the next connect".
         */
        fun same(a: LanShare?, b: LanShare?): Boolean {
            val x = a?.takeIf { it.enabled }
            val y = b?.takeIf { it.enabled }
            if (x == null || y == null) return x == null && y == null
            return x.socksPort == y.socksPort && x.httpPort == y.httpPort && x.auth == y.auth &&
                (!x.auth || (x.user == y.user && x.pass == y.pass))
        }
    }
}

/**
 * What to connect through. single / chain / pool / advanced. A group
 * (Groups.groupRecord) is a record like a server's: a Single's server, a
 * Chain's hop, an entry of serversById under its `grp-…` id.
 */
sealed class ConnectionPlan {
    data class Single(val server: ServerConfig) : ConnectionPlan()
    /** [id]: the stored chain's (Store.buildPlan) — what SettingsApply follows it by; "" for one built elsewhere. */
    data class Chain(val name: String, val members: List<ServerConfig>, val id: String = "") : ConnectionPlan()
    data class Pool(
        val entries: List<PoolEntry>, val primary: String,
        val serversById: Map<String, ServerConfig>, val chainsById: Map<String, List<ServerConfig>>
    ) : ConnectionPlan()
    /**
     * A routing profile's plan. [defVia] and [base] are the profile's ("via a
     * base", RoutingProfiles.effectiveVia); without them nothing goes through a
     * base and the config is the one of before. [useMode] is the profile's
     * "apply the routing mode under these rules" — null = the settings' own.
     */
    data class Advanced(
        val rules: List<RouteRule>, val def: String,
        val serversById: Map<String, ServerConfig>, val chainsById: Map<String, List<ServerConfig>>,
        val defVia: String = RoutingProfiles.VIA_INHERIT, val base: String? = null,
        val useMode: Boolean? = null, val profileId: String = ""
    ) : ConnectionPlan()

    /**
     * The same plan — the same servers, chain, pool or rules — with each
     * record replaced by [fresh]'s record of that id (one [fresh] no longer
     * has is kept as it was). How a connect picks up the certificate pins it
     * has just learnt: rebuilding the plan from the store's CURRENT selection
     * instead connected whatever had been selected meanwhile, under the label
     * and notification of the server that was asked for.
     */
    fun withRecords(fresh: (String) -> ServerConfig?): ConnectionPlan {
        fun f(s: ServerConfig): ServerConfig = fresh(s.id) ?: s
        fun servers(m: Map<String, ServerConfig>): Map<String, ServerConfig> = m.mapValues { e: Map.Entry<String, ServerConfig> -> f(e.value) }
        fun chains(m: Map<String, List<ServerConfig>>): Map<String, List<ServerConfig>> =
            m.mapValues { e: Map.Entry<String, List<ServerConfig>> -> e.value.map { s: ServerConfig -> f(s) } }
        val p: ConnectionPlan = this
        return when (p) {
            is Single -> Single(f(p.server))
            is Chain -> p.copy(members = p.members.map { s: ServerConfig -> f(s) })
            is Pool -> p.copy(serversById = servers(p.serversById), chainsById = chains(p.chainsById))
            is Advanced -> p.copy(serversById = servers(p.serversById), chainsById = chains(p.chainsById))
        }
    }
}

/** Ids handed out by this process: the counter that keeps two made in one millisecond apart (newId). */
private val idSeq = java.util.concurrent.atomic.AtomicInteger(0)

/**
 * A new record's id: the time, 32 random bits and this process's counter.
 * It had 16 random bits and nothing else, and a subscription of a couple of
 * thousand links — parsed many to the millisecond — came out with two servers
 * under one id about one time in four (Store.migrateServers repairs those).
 */
fun newId(prefix: String): String =
    prefix + "-" + System.currentTimeMillis().toString(36) + UUID.randomUUID().toString().replace("-", "").take(8) +
        (idSeq.incrementAndGet() and 0xFFFF).toString(36)
