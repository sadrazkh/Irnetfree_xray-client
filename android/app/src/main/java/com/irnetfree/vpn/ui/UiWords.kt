package com.irnetfree.vpn.ui

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.irnetfree.vpn.core.*
// by name too: the extended icons' star import has a `Groups` of its own (Icons.Filled.Groups)
import com.irnetfree.vpn.core.Groups

/* Words and formatters the screens share, no Compose (plan 05, the MainActivity.kt split, step 2). */

/** Store.selectionLabel on screen: the pool's row in the app's language, any other selection by its name. */
internal fun selectionWord(store: Store): String =
    if (store.selection == Store.POOL_ID) "🧩 " + tf("pick.pool", "n" to store.poolEnabledValid().size) else store.selectionLabel()

internal fun fmtLat(ms: Long?): String = when {
    ms == null -> "—"; ms < 0 -> "×"; ms >= 1000 -> String.format("%.1fs", ms / 1000.0); else -> "$ms"
}

/**
 * The card's tags beside the badge: WARP for a server the + WARP sheet made
 * (either kind, `warp` on its record) or a MASQUE WARP account, WARP+ when its
 * account has it; a MASQUE server's HTTP version — derived, never stored.
 */
internal fun protoTags(s: ServerConfig): String {
    val acct = s.warp
    val warp = when {
        acct != null && acct.warpPlus -> " · WARP+"
        acct != null || Masque.isWarp(s) -> " · WARP"
        else -> ""
    }
    if (s.protocol != Masque.PROTOCOL) return warp
    val http = Masque.httpOf(s.outbound.optJSONObject("streamSettings")?.optJSONObject("tlsSettings")).uppercase()
    return "$warp · $http"
}

internal fun subAgentWord(id: String): String = if (id == "xrayclient") t("subs.agentXray") else t("subs.agentV2rayng")

/** A chain hop's name: a group's with its mark. */
internal fun hopName(s: ServerConfig): String = if (Groups.isGroupRecord(s)) "⧉ ${s.name}" else s.name

/** "1 config" / "3 configs". */
internal fun configsWord(n: Int): String = if (n == 1) t("cfg.one") else tf("cfg.many", "n" to n)

/** A group's strategy in words (Groups.strategyLabel, in the app's language). */
internal fun strategyWord(strategy: String): String {
    val key = "grp.st.$strategy"
    return if (I18n.has(key)) t(key) else Groups.strategyLabel(strategy)
}

/** What a strategy does, one line (Groups.strategyHelp, in the app's language). */
internal fun strategyHelpWord(strategy: String): String {
    val key = "grp.stLine.$strategy"
    return if (I18n.has(key)) t(key) else Groups.strategyHelp(strategy)
}

/**
 * Store.targetLabel in the app's language: the fixed words (direct, block, the
 * first server, exit at the base, a missing one) translated, a name as it is.
 * The parameter is not `t`: that is the dictionary.
 */
internal fun targetWord(store: Store, target: String): String = when {
    target.isEmpty() -> t("tgt.first")
    target == "direct" -> t("tgt.direct")
    target == "block" -> t("tgt.block")
    target == "proxy" -> t("tgt.proxy")
    target == RoutingProfiles.TARGET_BASE -> "⚓ " + t("tgt.exitBase")
    else -> {
        val w = store.targetLabel(target)
        when (w) {
            "missing chain" -> t("tgt.missingChain")
            "missing group" -> t("chain.missingGroup")
            "missing server" -> t("chain.missingServer")
            else -> w
        }
    }
}

/** [target] as a target of [p]: "exit at the base" names the base it stands for (Store.targetLabel(t, p)). */
internal fun targetWord(store: Store, target: String, p: RoutingProfile): String {
    if (target != RoutingProfiles.TARGET_BASE) return targetWord(store, target)
    val b = p.base ?: return "⚓ " + tf("tgt.exitBaseOf", "base" to t("tgt.noBase"))
    return "⚓ " + tf("tgt.exitBaseOf", "base" to targetWord(store, b))
}

/** The rule's values, short: the first two and how many more. */
internal fun ruleSummary(r: RouteRule): String {
    val vals = r.value.split(Regex("[|,]")).map { v: String -> v.trim() }.filter { v: String -> v.isNotEmpty() }
    if (vals.isEmpty()) return t("rt.noValue")
    // an app rule from a Windows profile: Android never says which app opened a connection (TunnelSetup.routingNotes)
    if (r.type == "process") return tf("rt.appRule", "apps" to vals.take(2).joinToString(", "))
    return vals.take(2).joinToString(", ") + (if (vals.size > 2) " +${vals.size - 2}" else "")
}

internal fun ruleGlyph(type: String): String = when (type) {
    "domain" -> "🌐"
    "ip" -> "#"
    "port" -> ":"
    "process" -> "▣"
    else -> "•"
}

internal fun targetGlyph(t: String): String = when {
    t == "direct" -> flowArrow()
    t == "block" -> "⛔"
    t.startsWith("chain:") -> "⛓"
    Groups.isGroupId(t) -> "⧉"
    else -> "▣"
}

/** Settings → Mux: one line of help, for the choice it is on (Off is the default). */
internal fun muxHelp(mode: String): String = when (mode) {
    Mux.AUTO -> t("mux.helpAuto")
    Mux.ON -> t("mux.helpOn")
    else -> t("mux.helpOff")
}

/**
 * A subscription as the log names it: its name and its host. Never its URL:
 * the path is the panel's secret token, and the log is what people share
 * (Logs → Share, and session-log.txt) — it carried the whole URL. A name
 * that is the start of the URL (a nameless one's, saved before
 * Subscriptions.defaultName) is left out for the host alone (Subscriptions.forLog).
 */
internal fun subForLog(sub: Subscription): String = Subscriptions.forLog(sub.name, sub.url)

/** An error about [sub] for the log, its URL — had the error quoted it — down to the host (subForLog). */
internal fun scrubSubUrl(sub: Subscription, error: String): String =
    if (sub.url.isBlank()) error else error.replace(sub.url, DeepLink.hostOf(sub.url) ?: "…")

internal fun routingModeLabel(mode: String): String = when (mode) {
    "bypass-ir" -> t("mode.bypassIr")
    "bypass-cn" -> t("mode.bypassCn")
    "direct" -> t("mode.direct")
    else -> t("mode.global")
}

/** "1.15.0" — the installed build's versionName; "" when the platform will not say. */
internal fun appVersion(ctx: Context): String = runCatching {
    val pm = ctx.packageManager
    val info = if (Build.VERSION.SDK_INT >= 33) pm.getPackageInfo(ctx.packageName, PackageManager.PackageInfoFlags.of(0))
               else @Suppress("DEPRECATION") pm.getPackageInfo(ctx.packageName, 0)
    info.versionName ?: ""
}.getOrDefault("")

internal fun fmtDuration(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0); return "%02d:%02d:%02d".format(s / 3600, (s % 3600) / 60, s % 60)
}

internal fun badge(p: String) = when (p) { "vless" -> "VLESS"; "vmess" -> "VMESS"; "trojan" -> "TROJAN"; "shadowsocks" -> "SS"; "wireguard" -> "WG"; "hysteria2" -> "HY2"; "tuic" -> "TUIC"; "anytls" -> "ANYTLS"; "masque" -> "MASQUE"; "socks" -> "SOCKS"; "http" -> "HTTP"; else -> p.uppercase() }

internal fun flag(cc: String): String { if (cc.length != 2) return "🏳"; val base = 0x1F1E6; return String(Character.toChars(base + (cc[0].uppercaseChar() - 'A'))) + String(Character.toChars(base + (cc[1].uppercaseChar() - 'A'))) }

// fmtBytes, fmtSpeed and fmtAgo live in Format.kt (the list logic's tests use them).
