# Audit 04 — Android: the VPN runtime and the `core/` package — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Make Connect, Stop, "test all" and a subscription refresh faster on the phone, remove the store and plan work that grows with the square of the server count, close the races and silent behaviours found on the way, and split `XrayVpnService.kt` (2,511 lines) along seams that are already half there.

**Architecture:** Two packages. `vpn/` (service, core wrappers, tester): fixed sleeps become bounded waits, the two subprocess wrappers become one base class, a connect's inputs travel as an in-process object instead of 16 Intent extras. `core/` (store, parsers, builders): one test seam for `Store`, one walker for "which servers does this plan dial", indexes instead of linear scans.

**Tech stack:** Kotlin 1.9.24, Compose compiler 1.5.14, `org.json`, JUnit 4 JVM tests. **No Kotlin can be compiled on a developer machine here** (D-006): every task ends with a push and a green `android` job in `.github/workflows/test.yml`. Branch `feature/audit-04-android-runtime` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). `S:n` is `android/app/src/main/java/com/irnetfree/vpn/vpn/XrayVpnService.kt` line n; other Kotlin paths are relative to `android/app/src/main/java/com/irnetfree/vpn/`. Tests live under `android/app/src/test/java/com/irnetfree/vpn/`. Nothing ran on a device.

## Global constraints for this plan

- Never write "works" for Kotlin from reading it. Say what CI ran and what a device run is still owed (the release-note convention).
- D-030 stands: a failed rebuild is tried four times with the TUN held; no task changes those numbers. D-007 stands: the app excludes itself from the VPN. D-031 stands: `versionCode` is made of the version.
- KI-008, KI-020, KI-021, KI-036, KI-037, KI-040, KI-042, KI-043, KI-044, KI-049 are known and not repeated here.
- The desktop is the specification for config shape. A task that changes what a config contains belongs in plan 06, not here.
- Lists in `Store` are read and written on the main thread by convention (`onMain` at `S:506`, `S:1198`, `S:2295`); nothing enforces it. Do not add a second writer thread.

Parallel batches: **`vpn/` lane** R1 → R2 → R3 → R6 (same files), then R4, R5, R7 one at a time (connect path). **`core/` lane** C6 first, then C3, C1, C11, C14 in any order (different files), then C4, C2, C7. The two lanes can run side by side. The split steps come last.

---

## `vpn/` — quick wins

### Task R1 (AVPN-1): stopping a subprocess core must not always sleep 300 ms · ★

- **Evidence [V]:** `vpn/SingboxCore.kt:127` and `vpn/XrayPattnCore.kt:133`: `if (p != null && p.isAlive) { Thread.sleep(300); if (p.isAlive) p.destroyForcibly() }`. `isAlive` right after `destroy()` is almost always true, so the full 300 ms is paid.
- **Why [V-audit]:** on every switch or disconnect of a sing-box or PattN session (`S:1681-1682`), and under `coreLock` after every test that ran on a subprocess, which is all tests while a tunnel is up (`vpn/XrayTester.kt:130`): 50 servers is about 15 s.
- **Change:** `p.waitFor(300, TimeUnit.MILLISECONDS)` then `destroyForcibly()` (API 26 is `minSdk`). The test arrives with R6.

### Task R2 (AVPN-2): the in-process test core must wait for its port, not for 600 ms · ★★

- **Evidence [V]:** `vpn/XrayTester.kt:148` `try { Thread.sleep(600) } catch (e: InterruptedException) {}   // let xray bind the inbound`. Tests are serial under `coreLock` (`ui/MainActivity.kt:1202`, `:1351` [V-audit]): "test all" with no tunnel costs 0.6 s per server.
- **Change:** `LocalPort.waitOpen(port, timeoutMs)` in `vpn/TunnelSetup.kt`, the way the tunnel's own start already probes (`S:1016-1032`), capped at the old 600 ms.
- **Test:** `TunnelSetupLanTest.kt` with a loopback `ServerSocket`.

### Task R3 (AVPN-3): ask PattN for its version once · ★

- **Evidence [V]:** `vpn/XrayPattnCore.kt:160-162` `ProcessBuilder(bin.absolutePath, "version")…start()` … `p.waitFor()` — a new process per call, no cache, no timeout. Callers [V-audit]: connect (`S:2384`), every test needing `CoreCompat` (`vpn/XrayTester.kt:133`), and the UI, which keeps two caches of its own (`ui/MainActivity.kt:4999`, `:5335`).
- **Change:** memoise per process inside `version()`, `waitFor(3, SECONDS)`; drop the two UI caches.

### Task R6 (AVPN-6): one subprocess-core base class, one set of port helpers · ★★

- **Evidence [V-audit]:** 79 of `SingboxCore`'s 98 code lines appear identically, in order, in `XrayPattnCore` (`start` 38–108 vs 47–116, `watch`, `stop`, `portOpen`, `binary`). Three wait-for-port loops (`S:1016` 150 ms, the wrappers' 200 ms, the tester's fixed sleep). Three free-port helpers (`S:2427`, `XrayTester.kt:209`, `LocalPort`). Two `onMain` (`S:2044` no timeout, `vpn/SubFetch.kt:96` 5 s). Engine dispatch written twice (`S:807-849`, `XrayTester.kt:103-149`).
- **Change:** `SubprocessCore(name, soName, argv, env)`; `SingboxCore` and `XrayPattnCore` become ~15-line subclasses; `LocalPort.waitOpen` / `free`.
- **Test:** a new JVM test with a fake process factory covering start, early exit, stop (R1), version (R3).

## `vpn/` — connect path (one at a time)

### Task R4 (AVPN-4): an overtaken `prepare()` must not write process-wide state · ★★★ · KI-059

- **Evidence [V-audit]:** each tap starts its own raw thread (`S:2214-2224`) and staleness is checked only after `prepare` returns (`S:2217`). Inside it: `S:2296` `store.saveServers()`, `S:2307` `groupEvict.reset(plan, reload = groupReload)`, `S:2399` `VpnState.setApplied(…)`.
- **What can happen [A, not run]:** tap a slow server A (a CertPin dial of up to 5 s, WireGuard DNS), then B. A's thread can reach 2307 and 2399 after B's: the evictor follows plan A and `applied` describes A while B runs. `pendingApply` gates `rebuildStays` (`S:1287`) and `groupReloadWait` (`S:1203`), so a false "pending settings" can block group reloads.
- **Change:** throw `CancellationException` when `!wanted()` after each blocking step (after `S:2290`, `2292`, `2337`); do the reset and `setApplied` inside `generation.ifCurrent(gen) { … }`.
- **Test:** extend `SwitchRacesTest.kt`.

### Task R5 (AVPN-5): a connect's inputs as one in-process object · ★★★

- **Evidence [V-audit]:** `S:2405` `putExtra(EXTRA_CONFIG, config)` → `S:2219` `startForegroundService(intent)` → `S:548` `getStringExtra(EXTRA_CONFIG)`; defaults repeated at `S:549-555` (`30808`, `"1.1.1.1"`, `"xray"`). Sixteen extras are encoded and decoded 1,850 lines apart.
- **Why:** caller and service share a process, yet the JSON crosses `system_server` as UTF-16. A large group or pool config can exceed the binder buffer (about 1 MB [A]) and fail as a generic "connect failed". The app already guards the clipboard for this (`ui/MainActivity.kt:2690`) but not the Intent.
- **Change:** a `LaunchSpec` data class handed over in-process (`ConcurrentHashMap<gen, LaunchSpec>`); the Intent carries action, generation and label only; the rebuild keeps the spec. New `LaunchSpecTest.kt` for defaults.
- **Order:** before R4's guards (same lines).

### Task R7 (AVPN-7): the hello probe must not hold every connect for 2 s · ★★★

- **Evidence [V-audit]:** `S:2290` `if (!recovery && !tunnelUp) HelloCut.refresh { … }` runs first and serially; `core/HelloCut.kt:159` returns early only on proof or when both dials finish. Then CertPin (≤5 s per server, serial, `S:2292`) and WireGuard DNS (`S:2337`) follow one after another.
- **Change:** (a) the same "short grace after the first answer" as the desktop's plan 02 task W8, in the same release so the twins stay in step; (b) start `HelloCut.refresh` on its own thread at the top of `prepare`, overlap it with `resolveWgEndpoints`, the geo check and `XrayCore.prepareAssets`, and join before `CertPin.learn`. No per-network caching without the owner (KI-030).
- **Test:** `HelloCutTest.kt` for (a); `SwitchRacesTest.kt` style for the join.

### Smaller `vpn/` tasks

| Task | Finding | Evidence [V-audit unless marked] | Change | Tier |
|---|---|---|---|---|
| R10 | AVPN-10: each log line copies the 300-line list twice | `vpn/VpnState.kt:105` `_log.update { l -> (l + stamped).takeLast(LOG_LINES) }` [V] | `ArrayDeque` under a lock, publish a snapshot at most every ~200 ms. `VpnStateLogTest.kt` covers trimming. The screen side is plan 05 task A4 | ★★ |
| R11 | AVPN-11: main-thread I/O at every process start, sticky restarts included | `IRApp.kt:42` `VpnState.attachLog(filesDir)` renames the log and reads up to 256 KB (`VpnState.kt:144-150`); `IRApp.kt:122-123` calls `SSLContext.getDefault().supportedSSLParameters…` only to build a `Log.i` line | read the previous-run tail on the `irnf-log` thread; drop or background the `SSLContext` line; keep `insertProviderAt` early | ★ |
| R12 | AVPN-12: the "ask twice" probe is written twice; the stall copy holds no wake lock | `S:1475-1496` and `S:1576-1592`; only the network path calls `keepAwake()` (`S:1418`) | one `suspend fun askTwice(port, timeout): Long` beside `NetWatch`; decide the wake lock once | ★★ |
| R13 | AVPN-13: the core-restart policy is inline and untested | `S:877`, `S:910`, `S:1949`; the same class of rule as the pure, tested `RebuildRetry.step` | `CoreExit.step(restartedAt, rebuiltAt, now): RESTART / REBUILD / END` in `TunnelSetup.kt` with a test | ★★ |
| R14 | AVPN-14: dead and stale code in the wrappers | `vpn/XrayCore.kt:82-93` `queryTraffic()` has no caller yet `:55` looks it up reflectively on every start; `XrayCore.kt:14-18` documents a `tunFd` every caller passes as 0; "reached from onStartCommand() (main thread)" comments in `SingboxCore.kt:79-82`, `XrayPattnCore.kt:88-90`, `S:1010-1014` are no longer true; `SDK_INT >= O/N` branches at `S:1907`, `S:1934`, `S:2219` are constant with `minSdk` 26 | delete; fix the comments | ★ |
| R17 | AVPN-17: every "test" uploads 800 KB per server (50 servers ≈ 40 MB of mobile data) | `net/Diagnostics.kt:55` `sizeBytes: Int = 800_000` | **owner decision OQ-24**: 200 KB default, or skip the upload leg when the download leg failed | ★ |
| R18 | AVPN-18: the notification channel and PendingIntents are rebuilt on every post | `S:1907-1913`, `S:1976-1978` | create the channel once in `onCreate`; one builder (split step 3) | ★ |
| R15 | AVPN-15: "is a tunnel up?" has seven spellings | `tunnelRunning` (`S:143`), `tunnelUp` (`S:2020`), `running` (`S:145`), `tun` / `heldTun`, `live()` (`S:1696`), `VpnState.isActive` (`VpnState.kt:213`), `state == CONNECTED` (`SubFetch.kt:55`) | last step of the split, as one `Session` sealed state. No behaviour change before that | ★★★ |

AVPN-8 (one universal APK for three ABIs), AVPN-9 (R8 off, all of `material-icons-extended`) and AVPN-16 (the one-line baseline profile) are in plan 07.

---

## `core/`

### Task C6 (ACORE-6): a test seam for `Store` · ★★ · first in this lane

- **Evidence [V-audit]:** `core/Store.kt:15-16` `class Store(context: Context) { private val prefs = context.getSharedPreferences("irnetfree", Context.MODE_PRIVATE)`. There is no `StoreTest`; `build.gradle.kts:142-143` has junit and `org.json` only. 550 lines are unpinned: `buildPlan` (`:465-508`), `chainMembers`, the duplicate-id repair (`:126-139`), the write-overtaking guard (`:160-162`), the delete paths, `repairSelection`.
- **Change:** a small `Prefs` interface (get/put string, boolean, long; contains), a `SharedPreferences` adapter, a `Store(prefs)` constructor; then `StoreTest.kt` with a map-backed fake. `mutableStateOf` already works in JVM tests (`I18nTest`).
- **Why first:** C4, C5 and C2 change exactly this code.

### Task C1 (ACORE-1): `SubRefresh.merge` — stop when everything matched, index instead of scanning · ★★

- **Evidence [V]:** `core/SubRefresh.kt:172-173` builds `linked` and `basis` for every old server up front; pass 1 at `:178` is `old.indices.firstOrNull { !claimed[it] && old[it].raw == raw }` (a linear scan per fresh server); every later pass computes `val oldKeys = basis.map { … pass.key(s) }` (`:196`) for all old servers, claimed or not, and `:201` filters all of `old.indices` per fresh server.
- **Why [V-audit]:** keys call `ServerEditor.read` (`:47, :61, :107, :141, :277`), which builds the whole edit form over a 109-entry field table (`core/ServerEditor.kt:53-145`). For an unchanged 2,000-server subscription everything matches in pass 1, yet about 16,000 full form reads still run. On a rotating panel each pass is fresh × old string compares: 9 × 2,000 × 2,000 = 36M. It runs on `Dispatchers.Default` (`ui/MainActivity.kt:1466`), but the "changed meanwhile" re-merge at `:1473` is called inline.
- **Change:** (1) stop the passes when `match` has no `-1`; (2) compute keys only for unclaimed old servers; (3) index old keys in a `HashMap<String, ArrayDeque<Int>>` per pass, and by `raw` for pass 1, keeping today's "first free index" order; (4) memoise `ServerEditor.read` per server for one merge; (5) build `linked` / `basis` lazily.
- **Test:** `SubRefreshTest.kt` has no scale case: add "2,000 unchanged servers keep their ids" and an order-preservation case. The result must be identical to today's for every existing test.

### Task C3 (ACORE-3): hoist the regexes compiled per call · ★

- **Evidence [V]:** `core/CertPin.kt:38-39` `val hex = (s ?: "").replace(Regex("[\\s:]"), "").lowercase()` / `return if (Regex("^[0-9a-f]{64}$").matches(hex)) hex else ""` — two `Pattern` compiles per call, and `core/Models.kt:112` calls it for every record at store load [V-audit]: 4,000 compiles on the main thread at cold start for 2,000 servers, almost all for an empty pin.
- **Other per-call sites [V-audit]:** `core/Groups.kt:70-71`, `core/LinkParser.kt:1126, 419-420, 542-543, 548, 694`, `core/DnsPlan.kt:54-55`, `core/ConfigBuilder.kt:727-728`, `core/TrustedDns.kt:65`, `core/ServerFields.kt:187, 199-200, 219, 265-266` (about 60 inline against 43 hoisted).
- **Change:** early return in `normalizePin` for an empty string; hoist the rest to `private val`. No behaviour change; existing `CertPinTest`, `LinkParser*Test`, `GroupsTest` cover it.

### Task C4 (ACORE-4): index the store · ★★ · after C6

- **Evidence [V-audit]:** `core/Store.kt:334` `fun serverById(id: String) = servers.firstOrNull { it.id == id }`; `:340` `Groups.groupRecord(g, servers.associateBy { … })` builds an N-entry map per call; `core/Groups.kt:147` round-trips every member through JSON. Composition calls `groupRecord` at `ui/MainActivity.kt:929` and `:1799` only to count members. `plan0.withRecords { id -> store.serverById(id) }` (`S:2297`) is N × O(N) for a pool or advanced plan: about 2M id compares at 2,000 servers. `buildPlan` builds two maps, every group record and every chain before its `when`, even for a single-server selection.
- **Change:** wrap `servers` in a small list that bumps a revision on mutation and cache `byId` and the group records per revision; add `groupSize(id)` for the two count-only callers; make the maps in `buildPlan` lazy per branch.

### Task C2 (ACORE-2): a plan must resolve only its own WireGuard endpoints · ★★★ · KI-060

- **Evidence [V-audit]:** `core/Store.kt:467-472` puts every server into `serversById`; `core/ConfigBuilder.kt:698-699` `is ConnectionPlan.Pool -> { plan.serversById.values.forEach { visit(it) }; …` (same at `:718-719` and `core/GroupEvict.kt:143-150`); `S:2450-2451` then resolves each name sequentially through `TrustedDns.resolveHost` (DoH fallback up to 2 URLs × A/AAAA × 2.5 s, `core/TrustedDns.kt:26, :71, :99-106`).
- **Why:** every connect of a profile or pool resolves every named WireGuard endpoint in the store. Names of unrelated servers go to the local resolver before the tunnel is up.
- **The desktop does the same [V-audit]:** `wgEndpointHosts` walks `plan.serversById` and `plan.chainsById` (`src/main/configBuilder.js:339-340`), then `pinnedEntryIps` (`:351-368`) limits what reaches the tunnel bypass. So this is a both-sides change: do the JS side in the same release, with a `tests/configBuilder.test.js` case.
- **Change:** iterate the plan's targets (rule targets, default, bases, pool entries, chain hops, group members and fallback, JSON helpers) through the single walker of C7.
- **Tests:** `ConfigBuilderTest` "an advanced plan names only its targets' WG endpoints"; one in `GroupEvictTest`.

### Task C7 (ACORE-7): one walker for "which servers does this plan dial" · ★★★ · KI-061

- **Evidence [V-audit]:** written about eight times with different answers: `core/EngineChoice.kt:35-60`, `vpn/TunnelSetup.kt:101-118`, `core/CertPin.kt:120-136` and `:144-163`, `core/Mux.kt:368-391`, `core/ConfigBuilder.kt:628-641`, `:678-702`, `:709-722`, `core/GroupEvict.kt:136-153`, `core/SettingsApply.kt:82-100`.
- **One divergence already:** the literal `proxy` target is the first server in `ConfigBuilder.kt:513-520`, `Mux.kt:377`, `TunnelSetup.kt:106`, but is skipped by `EngineChoice.kt:54-58` and `CertPin.kt:124-126, 148-150`. `proxy` is the default target of a stored rule on Android (`core/Models.kt:360` `val routeDefault: String = "proxy"` [V]). A profile using it dials the first server without the engine choice, the sing-box-only refusal or pin learning seeing that server [A for the run-time effect].
- **The desktop has no `proxy` target at all [V-audit]:** `makeRegistry.tagFor` treats it as an unknown id (`src/main/configBuilder.js:887-902, 928-935`) and the desktop default is `routeDefault: ''` (`src/main/main.js:268` [V]). Whether Android keeps `proxy` is plan 06 task S1.
- **Change:** one `core/PlanTargets.kt` (`records`, `servers`, `direct`) with a table test. Start with a failing case for `proxy`, then move one caller per commit.

### Task C5 (ACORE-5): deleting a server must not silently shorten a chain · ★★★★ · **owner decision OQ-22** · KI-062

- **Evidence [V]:** `core/Store.kt:431` (server delete) and `:453` (group delete): `for (i in chains.indices) if (chains[i].members.contains(id)) { chains[i] = chains[i].copy(members = chains[i].members.filter { it != id }); changed = true }`. `deleteSubscription` (`:437-441`) removes servers and leaves chains alone.
- **What the user sees [A, not run]:** a chain A → B → C with B deleted by hand connects as A → C with no message. The same B dropped by a refresh or by deleting its subscription makes the chain refuse by name (KI-049g, D-010). The desktop's `servers:delete` does not prune (`src/main/main.js:3465-3470` [V-audit]). The comment at `Store.kt:424` also says pool entries are pruned; the code does not.
- **Proposed [R]:** remove the two pruning loops so every path leaves the id and the editor shows the hop as missing. This changes which path traffic leaves by, so it needs the owner's yes.
- **Test:** in the new `StoreTest` (C6).

### Smaller `core/` tasks

| Task | Finding | Evidence [V-audit unless marked] | Change | Tier |
|---|---|---|---|---|
| C11 | ACORE-11: two id generators still use the 16-bit scheme KI-049(h) replaced | `core/Groups.kt:51-55` (`ByteArray(2)`) and `core/Warp.kt:1202-1203` [V]; `newId` has 32 random bits and a counter (`core/Models.kt:637-639` [V]) | call `newId("grp")` and `newId("chain")`; check `GroupsTest` and `WarpTest` do not pin the old shape; the `grp-` regex at `Groups.kt:44` still matches | ★ |
| C14 | ACORE-14: a base64 subscription body is scanned and decoded twice | `core/LinkParser.kt:53` and `:65`; `core/JsonImport.kt:87-98` | let `importJson` hand back the decoded text it rejected | ★ |
| C8 | ACORE-8: tests pin English message builders production never calls; the shipped localised copies are untested | no caller in `main` for `Warp.messageFor` (`core/Warp.kt:137`), `Warp.accountLines` (`:1234`), `ServerEditor.problemText` (`core/ServerEditor.kt:680`); the shipped copies are `warpMessage` (`ui/MainActivity.kt:2967`), `warpAccountLines` (`:3002`), `problemTextUi` (`:3485`) | give the core functions a word-lookup parameter (default: the English table), have the UI pass `t` / `tf`, delete the three UI copies and `Warp.MESSAGES` | ★★ |
| C9 | ACORE-9: `AppSettings` defaults are declared twice | `core/Models.kt:333-372` (constructor) against `:436-459` (`fromJson`), 24 fields; "pending apply" names live in `core/SettingsApply.kt:51-62` and again in `ui/MainActivity.kt:5396-5409` | take `fromJson` fallbacks from one `AppSettings()` instance; test `AppSettings.fromJson(JSONObject()) == AppSettings()`; then key `KEYS` by i18n key | ★ then ★★ |
| C10 | ACORE-10: small helpers duplicated with different behaviour | host:port split ×6 (`DnsPlan.kt:53`, `ConfigBuilder.kt:725`, `JsonImport.kt:422`, `AddressSwap.kt:94`, `LinkParser.kt:1100`, `Warp.kt:922`): two accept `[v6]` without a port, two do not. host:port join ×4 with two bracket rules (`LinkParser.kt:1117`, `Masque.kt:79`). Null-safe `str` ×7; JSONArray-to-list ×5; `pctDecode` ×2; `readCapped` ×2; deep copy by `JSONObject(x.toString())` at 32 sites | `core/Hosts.kt` and `core/Json.kt`, one family per commit, each with a table test of the inputs every old variant took. Start with the join | ★★ |
| C12 | ACORE-12: model fields nothing reads or nothing writes | `Subscription.autoUpdate` (`core/Models.kt:250, 257, 264`) is stored and never read; `AppSettings.autoUpdateInterval` is read (`ui/MainActivity.kt:3768, 3783`) but no screen writes it, so it is always 60 | **owner decision OQ-23**: drop `autoUpdate` or wire it into `SubRefresh.due`; decide whether the interval gets a control | ★ |
| C13 | ACORE-13: public members with no caller | `DnsPlan.isDohUrl` (`core/DnsPlan.kt:50`), top-level `ltr` (`core/I18n.kt:131`), `ServerFields.masqueHttpOf` (`core/ServerFields.kt:56`), `Store.advancedReady` (`:376`), `Store.ADV_ID` (`:530`), `Store.entryAddresses` / `entriesOf` / `entryAddr` (`:511-526`); test-only `Modules.moduleOfSelection` | delete after checking the JS twin for names kept for parity | ★ |
| C15 | ACORE-15: thin tests on files that change behaviour | `SingboxConfig.kt` (360 lines) has no test file of its own; `AddressSwap.kt` (263 lines) is reached only through other suites | `SingboxConfigTest` with one golden per transport and security: use the shared fixtures of plan 06 | ★★ |

---

## Splitting `XrayVpnService.kt` (last; each step a file move or a narrow seam, shippable alone)

Responsibility map [V-audit]: fields and small types 127–258 · `onCreate`, `onStartCommand` 260–375 · sticky wait, engine-restart flag 377–432 · wedge watch 434–476 · always-on, `autoStart` 478–526 · `startTunnel` 528–727 · `refuseStuck`, `failOrStuck` 729–777 · `startCore` 801–851 · core exit, `coreGone`, rebuild markers 853–977 · per-app, hev config, `waitForPort` 979–1032 · self-check, stats loop 1034–1119 · group watch and reload 1121–1230 · rebuild orchestration 1232–1292 · network watch, wake lock 1294–1353 · `NetWatcher` 1355–1523 · stall watchdog 1525–1644 · `teardown`, `live` 1646–1696 · stop, `fail`, `retryRebuild`, `finish` 1698–1858 · `onRevoke`, `onDestroy` 1860–1888 · notification 1890–1936 · companion 1938–2481 (constants, `notifyError`, shared state, worker, engine restart, `connect`, `prepare` 2238–2461, `disconnect`) · `GeoAssets` 2484–2511.

Already pure and tested: `TunnelSetup` helpers, `Generation`, `StickyRestart`, `RebuildRetry`, `AlwaysOnStart`, `LocalPort`, `StallWatch.Judge`, `NetWatch.Tracker`, `EngineReset`, `TileLook`, the `VpnState` log. Not extracted and untested: `startTunnel` and `teardown` sequencing, `fail` / `retryRebuild`, the core restart policy, `prepare`, the notification, all three core wrappers, `XrayTester.start`.

| Step | What | Tier |
|---|---|---|
| 1 | Move `GeoAssets` to `vpn/GeoAssets.kt`; move `Generation`, `StickyRestart`, `RebuildRetry`, `AlwaysOnStart`, `LocalPort` out of `TunnelSetup.kt` (same package, tests untouched) | ★ |
| 2 | R14 deletions | ★ |
| 3 | `VpnNotifications.kt` (1890–1936 + 1972–1988), channel created once (R18) | ★ |
| 4 | `SubprocessCore` base + `LocalPort.waitOpen` (R1, R2, R6) | ★★ |
| 5 | `ConnectPrepare.kt`: `prepare` and helpers (2238–2461), companion-only, mechanical | ★★ |
| 6 | `LaunchSpec` (R5), then the R4 guards | ★★★ |
| 7 | `NetWatcher.kt` + `SessionChecks.kt` (self-check, stats, stall, groups) behind a small host interface; `askTwice` (R12) | ★★ |
| 8 | `EngineRestart.kt` (434–476, 2089–2176); `CoreExit.step` (R13) | ★★ |
| 9 | What remains (about 900 lines): lifecycle and the start / teardown / fail state machine; then R15 | ★★★ |

## Timers and wake locks [V-audit]

| What | Where | Interval | Stops when the screen is off or the tunnel idle? |
|---|---|---|---|
| Wedge watch | `S:263`, `440-446` | 30 s (uptime Handler) | runs for the service's life; two volatile reads, no wake |
| Stats loop | `S:1096-1119` | 1 s | yes: suspends on `uiVisible` (`S:1104`) |
| Stall watchdog | `S:1544-1596`; `StallWatch.kt:55` | 15 s | no, by design; a coroutine delay does not wake a sleeping CPU |
| Group watch | `S:1136-1181`; `core/GroupEvict.kt:53` | 30 s | only with a group config; not screen-gated |
| Network watcher | `S:1317` | event-driven | no polling |
| Wake lock `irnetfree:network` | `S:187-194`, `1331` | every acquire timed (45 s, or wait + 45 s) | released in teardown |

The notification is posted on state changes only, never per second. No AlarmManager, WorkManager, JobScheduler or BroadcastReceiver in `src/main`.

## Checked and found fine [V-audit]

`startForeground` is called on every `onStartCommand` path that owes it. No lock is held across blocking I/O. Every wake-lock acquire has a timeout. Per-second work is gated on `uiVisible`. The file log has one writer thread and bounded trim. Teardown closes both TUN descriptors, unregisters the network callback and cancels its jobs. All store writes are `apply()`, never `commit()`. `I18n`: 731 keys in each language with identical key sets. `ConfigBuilder`: one build per connect; outbounds registered only for referenced targets. `Warp`: blocking by design and documented, one sign-up at a time, answers capped at 512 KB. Every mutation of a shared `outbound` object that was read clones first.

## Not covered by the audit

`lastStartId` / `newestStartId` correctness under late stops; stall-probe behaviour across doze; `core/RouteShare.kt`, `HelloCut.kt` body, `CoreCompat.kt`, `DeepLink.kt`, `Modules.kt`, `RoutingProfiles.kt`, `NextConfig.kt`, `UpdateCheck.kt`, `FragmentedSocketFactory.kt`; `Masque.kt` beyond its helpers; the per-protocol parsers in `LinkParser.kt`; the evictor state machine in `GroupEvict.kt`; `libv2ray.aar` contents; anything on a device.
