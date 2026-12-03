# Audit 05 — Android UI: Compose cost, state tangles, and the `MainActivity.kt` split — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Keep the Android screens smooth with hundreds of servers, move store writes off the main thread, remove the places where one fact is held in several copies, and split `ui/MainActivity.kt` (5,541 lines) into screen files.

**Architecture:** No new architecture layer. The screens stay Compose functions over `Store` and `VpnState`. Lists that are built in composition become lazy or remembered; the manual refresh counter moves inside `Store`; the four per-screen copies of `AppSettings` become one reducer. The split moves leaf widgets first and the Home screen last, one file per CI run.

**Tech stack:** Kotlin 1.9.24, Compose (BOM 2024.06.00, compiler 1.5.14), Material 3. **No Kotlin can be compiled on a developer machine here** (D-006): every task ends with a push and a green `android` job in `.github/workflows/test.yml`. Branch `feature/audit-05-android-ui` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). `MA:n` is `android/app/src/main/java/com/irnetfree/vpn/ui/MainActivity.kt` line n; other paths are relative to `android/app/src/main/java/com/irnetfree/vpn/`. Nothing was compiled, measured or run on a device.

## What shapes every finding [V-audit]

There is no strong-skipping flag and no `@Immutable` / `@Stable` anywhere in `main`. `ServerConfig` holds a `JSONObject` (`core/Models.kt:12,18`). So a Composable that takes `Store`, `ServerConfig`, `AppSettings` or a `List` is never skipped: whenever its parent recomposes, it runs again. The refresh mechanism (Task A6) depends on exactly that.

## Global constraints for this plan

- Never write "works" for a screen from reading it. Each task says what CI ran and lists the device check it owes (the release-note convention; ROADMAP P0).
- KI-041, KI-044 and KI-049 are known; the tasks below add to them and do not repeat them.
- Every user-visible string through `I18n` in Persian and English (`core/I18nWords.kt`), RTL layout kept (D-029).
- Do **not** turn on strong skipping or move to Kotlin 2.x before Task A6 is done: today's screens redraw only because `Store` parameters are unskippable.
- One file move per change in the split: CI is the only compile gate, and a red job must be fixed before the next move.

Parallel batches: every task edits `MainActivity.kt`, so **one at a time**. Suggested order: A1 → A5 → A4 → A3 → A2 → A6 → A7 → A9 → A10, the small ones in between, the split last. A5 (`ui/LanShare.kt`) can run beside any of them.

---

### Task A1 (AUI-1): a nameless subscription must not be named after its URL · ★★ · KI-063

- **Evidence [V]:** `MA:2291` `Subscription(newId("sub"), name.trim().ifEmpty { url.trim().take(30) }, url.trim())`; `MA:3792` `name.ifBlank { url.take(24) }`. The name goes into the shareable log: `MA:5020` `private fun subForLog(sub: Subscription): String = "\"${sub.name}\" (${DeepLink.hostOf(sub.url) ?: "?"})"`, used at `MA:1459, 1462, 1478, 1502, 1503` [V-audit].
- **Why:** a pasted link never asks for a name, so the name is the first 24 or 30 characters of the URL. With a short host that includes the start of the token path. KI-049(j) assumed subscription URLs no longer reach the log. How much of a token fits depends on the host's length [A].
- **Change:** `Subscriptions.defaultName(url)` returning the host; use it at both sites. In `subForLog`, print the host only when `sub.url.startsWith(sub.name)`, which covers names already stored.
- **Test:** `core/SubscriptionsTest.kt`.

### Task A5 (AUI-5, `ui/LanShare.kt`): no poll with sharing off, no save per keystroke · ★

- **Evidence [V]:** `ui/LanShare.kt:90-96` `LaunchedEffect(Unit) { while (true) { … addrs = withContext(Dispatchers.IO) { LanAddresses.current() }; delay(3000) } }` sits above `:123` `if (!lan.enabled) return`, so it runs with sharing off. `:143` `{ v -> userText = v; commitFields() }` (same at `:128, 133, 150`) saves on every keystroke through `vpn/LanShareNet.kt:30` [V-audit].
- **Change:** `LaunchedEffect(lan.enabled)` and return when off; commit on focus loss, as `DraftField` does (`MA:5460`).

### Task A4 (AUI-4): the Logs screen must not recompose every line per new line · ★

- **Evidence [V]:** `MA:5246-5251` a non-lazy `Column { … log.forEach { line -> … key(line, n) { Text(line, …) } } }` over `VpnState.log` (300 lines plus up to 152 from the previous run [V-audit]); each new line re-runs the whole column and its `HashMap`.
- **Change:** in the screen, `produceState(VpnState.log.value) { VpnState.log.conflate().collect { value = it; delay(250) } }`. A keyed `LazyColumn` is a later step. The producer side is plan 04 task R10.

### Task A3 (AUI-3): serialise the server list off the main thread · ★★

- **Evidence [V-audit]:** `MA:2300` `store.servers.addAll(parsed); store.saveServers()`; also `MA:2132, 2918, 3079, 3102, 3718, 4442`, and through `Store` at `MA:2114, 3849, 4863`. `core/Store.kt:143` `writeServers(serversJson(servers))` builds a `toJson()` per server and one string for all of them. The off-main path exists with one user (`MA:1518-1520`).
- **Why:** an import parses off-main (`MA:1534`), then its callback serialises everything on the main thread. Related, adding to KI-044: selection (`MA:2082`), fold state, per-app ticks and LAN fields all `apply()` to the same `irnetfree` preferences file.
- **Change:** `AppWork.saveServers(store)` that takes `serversWriteMark()`, runs `serversJson(store.servers.toList())` on `Dispatchers.Default`, then `writeServersJson`. Replace the seven direct calls. Moving `servers` to its own preferences file with a read fallback is a separate ★★★ step that needs a migration test in `StoreTest` (plan 04 task C6).

### Task A2 (AUI-2): build picker lists only when a menu is open · ★★

- **Evidence [V-audit]:** `MA:4518` `DropPick("⚠ …", targetOptionsFor(store, p, r.target), r.target)`; `MA:4527` and `MA:4575` build `targetOptions(store, keep)` per rule; `MA:5514-5519`; `MA:4037` reaches `core/Store.kt:340` `Groups.groupRecord(g, servers.associateBy { … })`.
- **Why:** `targetOptions` runs 3 + 2R times per `RoutingScreen` recomposition (R rules). Each call walks all servers, runs `chainReady` per chain and builds an N-entry map plus a JSON group record per group. Every switch or rule edit recomposes (`MA:4259`). The lists are needed only while a menu is open (`MA:5504`). Same pattern at `MA:3894`, `MA:4007`, `MA:4125`.
- **Change:** a `DropPick` overload taking `options: () -> List<…>`, invoked only while `open`; resolve the closed label with `targetWord` and `store.targetExists`. Move the builders to a pure `ui/Pickers.kt` that takes lists, with a new `ui/PickersTest.kt`.

### Task A6 (AUI-6): the refresh counter must not depend on `Store` being unskippable · ★ then ★★ · KI-064

- **Evidence [V-audit]:** `MA:1249` `fun touch() { storeRev.value = storeRev.value + 1 }` with 40 call sites, two inline bumps (`MA:1510, 1610`) and nine `observeStore()` readers. Composables that read store lists with no observer: `ExitChip` (`MA:909-915`), `ChainsSection`, `GroupCard`, `FlowList` / `FlowLane`, `RuleEditor`, `ProfileRow`, `MoreMenu`. `MA:740` `remember(settings.defaultEngine, store.selection) { …store.buildPlan()… }` omits the revision, so the core chip is stale after an edit.
- **Why:** a forgotten `touch()` is a stale screen today. Under strong skipping (the default from Kotlin 2.x) those children would be skipped on `store === store` and stop redrawing at all.
- **Change:** first (★) call `observeStore()` at the top of every composable that reads store lists and add the revision to the key at `MA:740`. Then (★★) bump the counter inside `Store.save*` and delete the 40 calls.

### Task A7 (AUI-7): one copy of `AppSettings`, one save path · ★★

- **Evidence [V-audit]:** `MA:3765, 4226, 4877, 5268` each `var s by remember { mutableStateOf(store.settings) }`. `MA:3785` `settings = settings.copy(autoUpdateSubs = v); store.saveSettings(settings)` neither re-reads nor touches, unlike `MA:4230, 4879, 5279`: a setting saved from one screen can be overwritten by another screen's stale copy. Two features were already moved out of `AppSettings` because of this (`core/Store.kt:277-281` mux, `vpn/LanShareNet.kt:11-15`).
- **Change:** `Store.updateSettings { it.copy(…) }` applied to the store's current value; screens read `store.settings` after `observeStore()`. Keep the reducer pure and test it beside `SettingsApplyTest`.

### Task A9 (AUI-9): sort-by-ping must not mutate state during composition · ★★

- **Evidence [V-audit]:** `MA:1946-1948` `val settled = remember { HashMap<String, NextConfig.Test>() }` / `if (sortByPing && !inFlight) { settled.clear(); for (e in tests.entries) settled[e.key] = plainTest(e.value) }` / `val sortKey … = if (sortByPing) HashMap<…>(settled) else null`.
- **Why:** with sort on, this read subscribes the whole screen to the tests map; each ping triggers a full `ServerGroups.build` re-sort, and the map is copied on every search keystroke.
- **Change:** hold `settled` as state, updated in a `LaunchedEffect(sortByPing, inFlight)` or a debounced `snapshotFlow`. `ui/ServerGroupsTest.kt` already covers the sorted build.

### Task A10 (AUI-10): let server rows skip · ★★ · after A6

- **Evidence [V-audit]:** `ServerConfig` holds a `JSONObject`; `MA:2077-2089` passes seven lambdas capturing `store` / `ctx` / `s`; `MA:1921` collects `AppWork.fastestPhase` at screen level, so each progress tick recomposes `ServersScreen` and every visible card.
- **Change:** pass `fastestPhase` only to the header that owns it; mark `ServerConfig`, `Subscription` and `ServerGroups.Group` stable (by `@Immutable` or a stability configuration file); add Compose compiler reports in CI to confirm.
- **Risk:** `@Immutable` is a promise that `outbound` is never mutated in place. The mutation sites that were read clone first (plan 04, "checked and found fine"), but the whole of `core` was not checked: grep every write to an `outbound` before promising it.

### Task A11 (AUI-11): one place that starts a connect · ★★★

- **Evidence [V-audit]:** `MA:1115` `VpnState.set(ConnState.CONNECTING, store.selectionLabel()); XrayVpnService.connect(ctx, store)`; the service sets it again (`vpn/XrayVpnService.kt:2208`). `ui/LanShare.kt:182` calls `XrayVpnService.connect(ctx, store)` directly, skipping `nextTried` / `nextFailed`. `vpn/ConnectTile.kt:71` is the third.
- **Change:** make `doConnect` internal in `ui/AppWork.kt` and have `LanShare` call `AppWork.reconnect`. Remove the duplicate set only after reading `stopOlder`.

### Task A12 (AUI-12): user-visible strings that bypass `I18n` · ★★

- **Evidence [V-audit]:** `MA:505` `AppWork.snack("${srv.name}: no answer through it")`; `core/Store.kt:477-504` has eight English plan errors shown at `MA:608` and `MA:322`; `MA:1115` uses `selectionLabel()`, so a connected pool shows English at `MA:606`; `vpn/LanShareNet.kt:55-59`. Three bridges translate by matching English text: `MA:4546-4549`, `MA:5395-5421` (`applyName`), `MA:2969-2971`. Refusals from the builders are English-only too (`core/ConfigBuilder.kt:151-153`, `core/EngineChoice.kt:136-146`; plan 06 PAR-OUT-12).
- **Why:** D-010 asks for a refusal by name in both languages; a Persian phone shows English connect errors.
- **Change:** give plan errors codes mapped through `I18n` with an `I18nTest` case; move the bridges to an internal `ui/UiWords.kt`; add a test that every `SettingsApply` name has a key.

### Smaller tasks

| Task | Finding | Evidence [V-audit] | Change | Tier |
|---|---|---|---|---|
| A8 | AUI-8: file, binder and JSON work on the main thread before the first frame | `IRApp.kt:42`, `:84-95`, `:122-123`; `MA:151` `Store.get(this)` runs `core/Store.kt:16-45` (preferences XML, JSON for every server, a `migrateServers` pass, the I18n tables); first composition adds `MA:385, 737, 741, 1062, 1660` | call `getSharedPreferences("irnetfree", MODE_PRIVATE)` first in `IRApp.onCreate` so the async load starts early (★); the rest is plan 04 tasks R11 and C3 | ★ |
| A13 | AUI-13: `EditConfigSheet` maps its fields three times | about 44 `remember` vars at `MA:3187-3212`, `simpleFields()` `MA:3227-3236`, `loadSimple()` `MA:3238-3250`; the noise rule duplicated (`MA:3197-3201`, `3245`); `"tlshello,100-200,10-20"` three times; three different fingerprint lists (`MA:3326, 3369, 3411`) | hold one `ServerEditor.Fields` in a single state and update it with `copy` (needs `val` fields: `MA:3248` mutates). `core/ServerEditorTest.kt` covers it | ★★ |
| A14 | AUI-14: hand-copied sequences | add / save / select-if-none / touch five times (`MA:2300-2301, 2918-2923, 3079, 3102, 3718-3719`); subscription status written twice with different words (`ui/ServerGroups.kt:137-164`, `MA:3805-3823`); clipboard code five times, one guarded; `ui/LanShare.kt:209-218` re-declares `SwitchRow` / `tfColors` because the originals are file-private | `Store.addServers(list)`, an internal `ui/Widgets.kt`, reuse `ServerGroups.summary` | ★ |
| A15 | AUI-15: exit picker and app picker lists | `MA:1828, 1837` `items(g.servers)` with no `key` / `contentType`; `MA:1840` reads the whole tests map per row; `MA:1790-1801` calls `groupRecord` per group; `MA:5081` `PerAppList.view(…)` unremembered | keys, per-row `derivedStateOf` as at `MA:2075`, `remember(apps, selected, q, more, loaded)` | ★ |
| A16 | AUI-16: typed input does not survive process death | only `MA:216-217` and `MA:1742` are saveable; `MA:1898` `editId`, `MA:2283` `importText`, `MA:3750` and all editor fields are plain `remember` | `rememberSaveable` for the String states | ★ |
| A17 | AUI-17: dead code and doc drift | `MA:5539` `msLabel`; `MA:4247` a collector never read; `vpn/VpnState.kt:161` `previousLogFile` (its doc says Share sends it; `MA:5237` does not); KI-003 says 5,185 lines, the file has 5,541 | delete after re-grepping; correct KI-003 | ★ |

---

## Splitting `MainActivity.kt` (last)

Almost every declaration is file-private, so each move must change the shared names to `internal`. Every new file that star-imports `material.icons.filled.*` and `core.*` needs the explicit imports at `MA:92-98` [V-audit].

| Step | Lines (≈ size) | Content | Target |
|---|---|---|---|
| 1 | 5355-5369, 5425-5508, 2265-2276 (130) | `TopBar`, `Screen`, `LtrBlock`, `mirrorRtl`, `SwitchRow`, `DraftField`, `Fld`, `PortField`, `DropPick`, `EmptyHint`, `tfColors`, `EmptyState`; also `Leading` 2588-2596, `latColor`, `protoColor` | `ui/Widgets.kt`, then delete `ui/LanShare.kt:209-218` |
| 2 | 5529-5541, 2440-2442, 2719-2729, 4042-4054, 4538-4560, 4599-4621, 4989-4993, 5020-5024, 5347-5352, 5395-5422, 2967-3021, 3485-3507, 343-344, 4014 | words and formatters, no Compose | `ui/UiWords.kt` |
| 3 | 1111-1208, 1226-1713, 2433-2437, 347, 1721, 2148-2163, 2684-2696, 1096-1109, 4453, 4855-4871 (≈700) | `doConnect`, `pickFastest`, `realDelayThrough`, `AppWork`, `TestState`, `AutoConnectOnce`, `observeStore`, `refreshAllSubs`, copy helpers, `importRouting` | `ui/AppWork.kt` |
| 4 | 5514-5524, 4025-4039, 4017-4022, 4563-4576, 2943-2960 | option builders | `ui/Pickers.kt` (Task A2 lands here) |
| 5 | 5106-5217; 5226-5255 | `ModulesScreen`, `ModuleCard`; `LogsScreen` | `ui/ModulesScreen.kt`, `ui/LogsScreen.kt` |
| 6 | 4873-4986, 4995-5013, 5026-5104; 5377-5392 (≈230) | `SettingsScreen`, cores line, `installedApps` / `installedCount`, `AppPicker`, `AppRow`; `ApplyBar` | `ui/SettingsScreen.kt`, `ui/ApplyBar.kt` |
| 7 | 2620-2681; 4731-4852 | `QrDialog`, `qrBitmap`; share and import dialogs | `ui/Qr.kt`, `ui/RouteShareUi.kt` |
| 8 | 4208-4450, 4455-4531, 4578-4729 (≈520) | `RoutingScreen`, `ProfileRow`, `RuleEditor`, Flow* | `ui/RoutingScreen.kt` |
| 9 | 3863-3907; 3909-4011, 4056-4206 | `PoolScreen`; Chains, `GroupCard`, `GroupEditorSheet` | `ui/PoolScreen.kt`, `ui/ChainsScreen.kt` |
| 10 | 3745-3861 | `SubsScreen` | `ui/SubsScreen.kt` |
| 11 | 3109-3480; 3491-3743; 2731-2940, 3023-3061; 2279-2430, 3063-3107 (≈1,150) | JSON and config edit sheets; Pro editor and `NewServerSheet`; `WarpSheet`; add, WireGuard and proxy sheets | `ui/EditSheets.kt`, `ui/ProEditor.kt`, `ui/WarpSheet.kt`, `ui/AddSheets.kt` |
| 12 | 1870-2141, 2165-2262, 2447-2618 (≈540) | `ServersScreen`, `GroupHeader`, `ConfigCard`, tiles | `ui/ServersScreen.kt` |
| 13 | 1724-1768; 1771-1868; 349-1094 (≈900) | `rememberConsent`; `SelectionSheet`, `PickRow`; `HomeScreen` and its parts | `ui/Consent.kt`, `ui/HomeScreen.kt` |
| — | 133-340 | Activity, `AppTheme`, `CrashScreen`, `Tab`, `App`, `AutoConnect` | stays (≈220 lines) |

Per step: `- [ ]` move the range unchanged, private → internal for the names others use → `- [ ]` push → `- [ ]` green `android` job (compile and unit tests) → `- [ ]` next step. No behaviour change inside a move commit.

## Checked and found fine [V-audit]

The uptime clock ticks once a second and waits on `uiVisible` (`MA:961-972`); the service stats loop and the LAN poll do the same. The servers list has `key` and `contentType` (`MA:2048`), a per-row derived result and a duplicate-id key guard. Off-main already: subscription fetch, merge and JSON; link parsing; the app list; core versions; every `Diagnostics` call. Throwaway cores are stopped in `finally`. The KI-041 draft fields are present. Rotation and `uiMode` changes are handled (`AndroidManifest.xml:46`).

## Not covered by the audit

`I18nWords.kt` contents beyond key parity; `Models.kt` beyond class shapes; `ConnectTile.kt` beyond line 71; whether anything mutates `ServerConfig.outbound` in place; any measurement, Compose compiler report or device run.
