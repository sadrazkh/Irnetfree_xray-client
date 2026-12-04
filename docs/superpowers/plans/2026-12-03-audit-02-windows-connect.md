# Audit 02 — Windows desktop: connect speed and main-process work — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Cut the time a Windows user waits on Connect, Disconnect and Reconnect, and stop the main process doing work nobody asked for, without changing what ends up on the wire.

**Architecture:** No new subsystem. The connect path today runs its Windows helpers (PowerShell, `netsh`, `reg`) strictly one after another, several of them for nothing. The tasks remove the needless ones, merge neighbours into one invocation, overlap the independent ones, and replace two fixed waits with a readiness check capped at the old wait. Phase B of 2026-09 (`2026-09-09-phase-B-performance.md`, tasks B2–B6) is still in place and is not repeated [V-audit: `ping:realMany` `main.js:3807-3854`, validation cache `xrayManager.js:480-499`, `recheckDue` `main.js:1109`, `setLazy` `store.js:141-155`, `retime` `stats.js:216`].

**Tech stack:** Electron 31 main process, Node core only, `node --test`. Branch `feature/audit-02-windows-connect` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). Paths are under `src/main/` unless written in full. **Nothing was timed.** Every "saves" below is an assumption until Task W0 measures it.

## Status after phase 4 (branch `fix/phase-4-windows`, 2026-12-03)

Done, with tests, nothing timed (KI-086 lists what only Windows can confirm): W1, W2, W4, W5, W6, W7, W8 (and its Android twin, R7a only), W9 (1)–(4), W10, W11, W13, W14, W15, W18, W19. Partly: W12 (timeouts on the read-only queries and the strict reader for the update check; the six exec wrappers are not merged into one `exec.js`). Not done: W3 (KI-085). Where the code differs from the text above: W10 ends the grace on the core's own "started" line, not on a TCP probe of the SOCKS port (another client on the same port — v2rayN's default — would answer the probe while our core fails to bind); a test core's 500 ms does use the port probe (its port was picked free a moment before). W14 lives in `ProcWatcher`, which both hosts share. W19's `UsageMeter.prune` runs at launch, not at a delete the window can still undo.

## The headline, read from the code [V-audit; the lines marked [V] were re-read]

One default Windows connect (sing-box TUN, system proxy on, standard guard, LAN sharing off, kill switch off) runs in series:

| Kind | Count | Where |
|---|---|---|
| PowerShell starts | 7 | default route ×2 (`tunPlatform.js:202`, `:295`), adapter poll (`:221`), proxy snapshot + WinINet refresh (`sysproxy.js:350`, `:74`), guard snapshot + apply (`leakGuard.js:1073`, `:980`) |
| `netsh` | 5 | kill-rule delete (`main.js:666`), LAN rule delete ×2 (`main.js:571`), DNS set ×2–4 (`tunSingbox.js:703-718`) |
| `reg` | 3 | `sysproxy.js:50-52` |
| sync `net session` | 1 | `tunPlatform.js:97` |
| core processes | 3 | `-test`, `run`, sing-box |
| fixed waits | 1200 ms + 400 ms | `xrayManager.js:778`, `tunSingbox.js:52` |
| hello probe | up to 2000 ms | `helloCut.js:122` |

One disconnect: 3 PowerShell, 3 `netsh`, 3–4 `reg`, 2 `taskkill`. One reapply or recovery: 6 PowerShell, 7 `netsh`.

## Global constraints for this plan

- **Measure before and after.** No task may claim a saving it did not measure on a Windows machine with the packaged build. Report the numbers in the release note, with what was and was not run.
- Every `await` on the connect path keeps its `stale()` gate; a step moved earlier or overlapped must still be gated before its result is used.
- A change to `main.js` connect, reload or settings logic needs the matching change in `src/server/service.js` in the same commit (KI-001), unless the task says "Windows only".
- Leak-relevant order is fixed: the guard engages after the TUN is up (`main.js:1895`); the kill switch arms before a live tunnel is replaced (`main.js:1798`). Nothing in this plan reorders those two.
- No real TUN, firewall or route change on a developer machine from a test. Tests inject the exec function and count calls.
- `npm test` stays offline, green and pristine. `npm run validate` stays green after W5 (the config shape does not change, only which ports it carries).

Parallel batches: **{W1, W2, W4, W8, W11}** (different modules) · then **{W6, W7, W10}** (different modules) · then the `connectOnce` lane, one at a time: **W13 → W3 → W5 → W9**. W0 first. W12, W14–W19 any time, one module each.

---

### Task W0: a timing log for the connect path · ★ · do first

**Why:** every other task needs a before and after. Today nothing records how long a step took.

- [ ] Add a small `stepTimer(label)` helper (pure, `Date.now()` injected) and wrap the awaited steps of `connectOnce` listed in the "Connect sequence" section below, plus `doDisconnect`. Emit one `debug`-level log line per connect: `connect timings: hello 812ms, pins 0ms, …, total 6.4s`. Off unless the log level is `debug`, so the default log is unchanged.
- [ ] Mirror in `service.js`.
- [ ] Test: `tests/connectPath.test.js` — with the fakes, the line lists every step once and the total equals the sum of a fake clock.
- [ ] On a Windows machine, packaged build: record three connects, three disconnects and one reconnect in TUN mode and in system-proxy mode. Paste the lines into the release note as the baseline.

### Task W1 (WIN-1): cache `isElevated()`; do not ask before the window exists · ★

- **Evidence [V]:** `tunPlatform.js:97` `execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true });` — synchronous, no timeout, no cache. It runs at launch, before `createWindow()`: `main.js:4416` `new TunManager({…}).recoverRoutesWindows()` → `tunManager.js:254` `recoverRoutesWindows(this.userData, this.onLog, this.isElevated())`. Again in `app:init` (`main.js:3252`) and on every TUN start (`tunSingbox.js:665`) [V-audit].
- **Why:** the main thread blocks on `net.exe` → `net1.exe` at every launch. The packaged build is always elevated (`package.json:63` `requireAdministrator`), so the answer cannot change inside one process.
- **Change:** memoise per process in `tunPlatform.isElevated` (win32 branch only). In `tunManager.js:254` pass a thunk, evaluated only when the journal lists routes to recover. Add a timeout to the `execFileSync`.
- **Test:** `tests/tunPlatform.test.js` — inject the exec, call twice, assert one spawn. Shared module: the service gets it for free.
- **Note [A]:** `net session` fails when the Server service is stopped, which would report an administrator as not elevated and refuse TUN. Not in scope; log it as a known limit if confirmed.

### Task W2 (WIN-2): one connection enumeration for all routed apps · ★

- **Evidence [V]:** `procRouter.js:269-271` `for (const name of names) { … live = await resolveProcessIps(name);` and `resolveProcessIps` (`:248-251`) calls `await connections()` — a full `Get-NetTCPConnection | ForEach { Get-Process … }` PowerShell run (`:155`) — once **per name**.
- **Why:** N routed apps is N serial PowerShell runs on every connect (`main.js:850`), every reload (`main.js:2341`) and every 20 s while connected (`main.js:2518`).
- **Change:** call `connections()` once in `collectProcessIps` and filter per name. Keep `resolveProcessIps(name)` for the picker.
- **Test:** `tests/procRouter.test.js` — inject the connection source, three names, assert one enumeration and the same result as before. `service.js:1456` uses the same function.

### Task W4 (WIN-4): one PowerShell for the default route and its adapter name · ★★

- **Evidence [V]:** the first script already returns the alias: `tunPlatform.js:142` `… ifIndex = [int]$r.ifIndex; alias = [string]$r.InterfaceAlias;`. `pickDefaultRouteWin` drops it: `:173` `return best ? { nextHop: String(best.nextHop), ifIndex: String(best.ifIndex) } : …`. Then `:294-295` runs a second PowerShell: `(Get-NetAdapter -InterfaceIndex ${idx} -ErrorAction SilentlyContinue).Name`.
- **Change:** return `alias` from `pickDefaultRouteWin`; in `physicalInterface` use it, and fall back to the second query only when it is empty.
- **Test:** `tests/tunPlatform.test.js` already pins `pickDefaultRouteWin` rows; add the alias and a "no second spawn" case.
- **Risk [A]:** `InterfaceAlias` equals `Get-NetAdapter .Name` for visible adapters; for a hidden adapter the new code returns a name where today it returns none. Check what the callers do with a name they did not get before (`main.js:1546`).

### Task W8 (WIN-8): the hello probe must not wait its full 2 s when one sample has answered · ★★

- **Evidence [V]:** `helloCut.js:122` `const timer = setTimeout(() => finish(kept ? false : null), timeoutMs);` and `:130-131` `if (v === false) kept = true; if (--left === 0) finish(kept ? false : null);` — a `false` from one sample does not end the wait; only both answering, a `true`, or the timeout does. Awaited on every user connect at `main.js:1486` [V-audit].
- **Why:** on a network that blackholes one of the two sample addresses, every connect waits 2000 ms before pins and name lookups start.
- **Change:** after the first `false`, give the other sample a short grace (about 300 ms) and finish. Evidence is still required, so D-018 holds. Do **not** cache the answer per network without the owner: that changes KI-030 behaviour.
- **Test:** `tests/helloCut.test.js` with fake sockets and a fake clock. The Kotlin twin has the same shape (`core/HelloCut.kt:159`): change it in the same release, see plan 04 task R7.

### Task W11 (WIN-11): unzip without freezing the app, and quote the paths · ★★

- **Evidence [V]:** `downloader.js:259-261` `execFileSync('powershell', […, `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`], { windowsHide: true });` — synchronous, no timeout, paths not quoted. Callers `:195, :429, :457, :707, :725` [V-audit].
- **Why:** the whole app freezes for the extraction (manual install and the weekly auto-update). A temp path containing `'` (it holds the Windows user name) breaks the command.
- **Change:** async `execFile` with a timeout; quote with the existing `psQuote` (`leakGuard.js:160`), moved to a shared helper.
- **Test:** `tests/downloader.test.js` — a path with an apostrophe yields a valid command; the call is async.

### Task W6 (WIN-6): sing-box TUN start — cheaper adapter wait, DNS families in parallel · ★★★

- **Evidence [V-audit]:** `tunPlatform.js:220-224` polls `(Get-NetAdapter -Name '…').Status` with one PowerShell per poll and `await delay(400)` between; `tunSingbox.js:703-719` awaits two to four `netsh … set/add dnsservers` in series.
- **Change:** for the sing-box backend only, poll `os.networkInterfaces()` for the adapter name every ~100 ms with the PowerShell check as the fallback; run the IPv4 and IPv6 `netsh` pairs with `Promise.all`. Not for tun2socks (its address is assigned later).
- **Test:** `tests/tunSingbox.test.js` (already stubs `isElevated` and `run`).
- **Assumption to confirm on Windows:** Node lists the adapter as soon as sing-box brings it up, and listing it means it is ready for `netsh`.

### Task W7 (WIN-7): system proxy — fewer spawns to enable and restore · ★★★

- **Evidence [V-audit]:** enable is three `await exec('reg', …)` (`sysproxy.js:50-53`) then a PowerShell that compiles C# with `Add-Type` to call `InternetSetOption` (`:69-74`); the snapshot is another PowerShell (`:350`); restore `:507-510`; one more at every launch (`:601`). All queue through `serial()`, so the launch snapshot delays an auto-connect's proxy step.
- **Change:** do the three registry writes inside the refresh PowerShell (`Set-ItemProperty` ×3, then `InternetSetOption`). Keep the snapshot a separate step so the journal is still written before the first change. Replace the launch-time legacy check with one `reg query`.
- **Tests:** `tests/sysproxy.test.js` and `tests/sysproxyJournal.test.js` pin the exec sequence and must be updated in the same commit; the journal-before-change order is the thing to keep pinned.

### Task W10 (WIN-10): end the core-start grace when the core is listening · ★★★

- **Evidence [V]:** `xrayManager.js:778` `const timer = setTimeout(() => { earlyExit = null; resolve(null); }, 1200);` — every start waits 1200 ms for an early exit. Also `:850` `delay(500)` per test core [V-audit].
- **Why:** 1.2 s on every connect, and on every in-place reload (`main.js:2383`) it is a traffic gap.
- **Change:** resolve early once the SOCKS inbound accepts a TCP connection on loopback; keep 1200 ms as the cap and keep the early-exit report.
- **Test:** `tests/xrayManager.test.js` with a fake child and a fake port probe. Shared with `service.js`.

### The `connectOnce` lane (one at a time, in this order)

**Task W13 (WIN-13): one store write, not two · ★**
- **Evidence [V]:** `main.js:1728` `store.set('activeServerId', serverId);` and `:1731` `store.set('lastServerId', serverId);` — each is `JSON.stringify(this.data, null, 2)` + `fsync` + rename of the whole store (`store.js:165-175`), synchronous.
- **Change:** `store.assign({ activeServerId: serverId, lastServerId: serverId })`. `tests/store.test.js` covers `assign`. Same in `service.js`.

**Task W3 (WIN-3): do not run `netsh … delete` for rules that were never added · ★★★★ · Fable implements**
- **Evidence [V]:** `main.js:1464` `await disarmKillSwitch();` always spawns `netsh advfirewall firewall delete rule name=…` (`:666`); `main.js:1998` `await removeLanFirewall();` loops two more (`:568-572`). Disconnect `:2958-2959` and reapply `:2276` repeat them [V-audit].
- **Why:** with defaults, 3 `netsh` per connect, 3 per disconnect and 5 of the 7 on a reapply delete nothing.
- **Change:** two in-memory "may be present" flags. Both start **true** at launch, so leftovers of a crashed session are still cleared once. Set true before every add attempt, false only after a successful delete. Skip the spawn when false. Keep `armKillSwitch`'s `killRulePresent()` check as it is.
- **Test:** a `netsh` counter in `tests/desktopLifecycle.test.js` or `tests/cancelConnect.test.js`: first connect deletes, second does not, a connect after an arm does.
- **Why ★★★★:** a wrong "not present" leaves a block rule behind or fails to lift one. Windows only; no service change.

**Task W5 (WIN-5): keep the relay ports stable so the `-test` cache can hit · ★★★**
- **Evidence [V]:** `main.js:1561` `const [apiCtlPort, chainRelayPort] = await getFreePorts(2);` — two new random ports each connect, written into the config (`configBuilder.js:1595`, `:1694` [V-audit]). The cache key is the config's hash: `xrayManager.js:462` `crypto.createHash('sha256').update(JSON.stringify(config))`. The code's own comment prices a miss: `xrayManager.js:476-477` "`-test` costs 1-6 s of the connect each time".
- **Why:** every reconnect or recovery of a chain, group or advanced-with-hop plan builds new bytes, so the cache B3 added never hits for them. Single servers are unaffected.
- **Change:** remember the last two ports and reuse them when still free; pick new ones otherwise.
- **Test:** `tests/chainRelay.test.js` / `tests/xrayManager.test.js` — two builds of the same plan give the same cache key. `service.js:2123` needs the same.

**Task W9 (WIN-9): overlap the independent steps · ★★★**
- **Evidence [V-audit]:** the awaited order in `connectOnce` is `1464` (netsh) → `1468` (process IPs) → `1486` (hello) → `1495` (pins) → `1509` (lookups) → `1516` (mux) → `1546` (`physicalInterface`) → … → `1743` (system proxy) → `1871` (TUN start).
- **Change, smallest first, one commit each:** (1) start the `physicalInterface()` promise at the top and await it where it is used; (2) run the hello probe alongside the process-IP step; (3) run name lookups alongside the hello probe (they do not use its answer); (4) later, `Promise.all` of the system proxy and the TUN start, which touch different things.
- **Each keeps its `stale()` gate.** Tests: `tests/cancelConnect.test.js`, `tests/connectPath.test.js`. `service.js` mirror.

### Smaller tasks (any time, one module each)

| Task | Finding | Evidence | Change | Tier |
|---|---|---|---|---|
| W12 | WIN-12: six exec wrappers with four timeout policies, two with none; `sleep`/`delay` ×5; PowerShell quoting ×2; three GitHub JSON getters, one with no timeout or size cap | `tunPlatform.js:48` `timeout: options.timeout \|\| 0`; `main.js:561`; vs `sysproxy.js:26` (20 s), `procRouter.js:41` (6 s), `relaunch.js:49` (120 s); `main.js:4119-4136` and `:3937` [V-audit] | first give the read-only queries a timeout (`physicalInterface`, `waitForAdapter`, `killRulePresent`); switch `app:checkUpdate` to the strict `fetchJSON`; then one `exec.js`. Do **not** add a timeout to the guard's restore script without thought: a kill mid-restore is worse than a wait | ★★ |
| W14 | WIN-14: the process-IP cache rewrites all of `store.json` every 20 s | `procRouter.js:330-331` `const { grew } = await collectProcessIps(names, cache); this.saveCache(cache);` unconditional [V] | save only when `grew`, when a prune removed something, or when the stamp is over an hour old. `service.js:1446` same | ★★ |
| W15 | WIN-15: the traffic-by-site timer ticks every second for the life of the app, and its table shares `usage.json` | `main.js:3721` `siteUsage.start()`; `siteUsage.js:467`; `main.js:4337` [V-audit] | idle delay of ~10 s when not recording; give the table its own file with a one-time read of the old key | ★★ |
| W18 | WIN-18: per core log line, `getSettings()` merges ~60 keys and one IPC message is sent | `main.js:4272-4274` [V-audit] | pass the language lazily; optionally batch log lines for 50 ms | ★ |
| W19 | WIN-19: dead or unused | `stats.js:149` `setBin` is a documented no-op with 5 call sites; `UsageMeter.prune` (`usage.js:364`) is never called, so totals of deleted servers are kept and sent whole every 5 s (`main.js:4336`); a list of exports with no reader (see the audit note below) [V-audit by script] | delete after re-grepping each name; wire `prune` into server delete | ★ |

WIN-19 export list to re-grep before deleting: `leakGuard.FW_GROUP/psQuote`, `netWatcher.isHostVirtualInterface`, `usage.tagForTarget`, `siteUsage.ipServiceOf/DESKTOP_LIMITS`, `procRouter.resolveProcessIps`, `tunAppTargets.TAG_PREFIX/freePortsFor`, `assetUpdater.CORES`, `netLinks.DOWN_BYTES/UP_BYTES/UP_PART/SPEED_TIMEOUT_MS/linksFromWin/HttpConn`, `geoCheck.GEO_TOKEN/MISSING_CODE`, `sysproxy.parseWinProxy/parseMacProxy`. (`psQuote` gains a reader in W11.)

WIN-16 (what the installer bundles) is in plan 07. WIN-17 (the `main.js` responsibility map) is the input of plan 01 Part B.

---

## Connect sequence, for W0 and W9 [V-audit, `main.js` lines]

Common: 1. `1464` kill-rule delete (W3) · 2. `1468` process IPs (W2) · 3. `1479` release a stranded guard (proxy mode) · 4. `1486` hello probe ≤2 s, skipped on recovery or a live tunnel (W8) · 5. `1495` certificate pins (TLS dials ≤5 s when due, every 6 h) · 6. `1509` WireGuard and entry-host lookups (already parallel with each other) · 7. `1516` mux probes (auto mode only) · 8. `1561` free ports (W5), `1573` build · 9. `1601` core `-test` (cached for an unchanged single-server config) · 10. `1681` core start: stop of the old core ≤2.5 s + 1200 ms grace (W10) · 11. `1728/1731` store writes (W13).

System-proxy mode continues: 12. `1743` proxy (W7) · 13. `1957` optional UDP block (2 PowerShell) · 14. `1998` LAN rule delete (W3).

TUN mode adds: `1546` `physicalInterface` after step 7 (W4, W9) · step 12 · `1871` TUN start: `net session` (W1) → sing-box + 400 ms → adapter poll → DNS `netsh` (W6) · `1895` guard engage · step 14. On a server switch with a live tunnel: `1798` kill-switch arm, `1816` hold, `1824` TUN stop first.

## Timers in the main process [V-audit]

| What | Where | Interval | Cost per tick | Stops when disconnected |
|---|---|---|---|---|
| Stats poll | `stats.js:205` | 1 s, 5 s hidden | HTTP `/debug/vars`, 1 IPC | yes |
| Usage save | `main.js:4337` | 30 s | sync write of `usage.json` | yes |
| Network watcher | `netWatcher.js:150` | 3 s | `os.networkInterfaces()` | yes |
| Route watch | `routeWatch.js:68` | 8 s, then 120 s | one HTTP through SOCKS | yes |
| DNS guard watch | `dnsGuardWatch.js:29` | 30 s | **2 `netsh`; PowerShell every 10th** | yes (safety: leave) |
| Process watcher | `procRouter.js:315` | 20 s | **N PowerShell** + store rewrite (W2, W14) | yes |
| Traffic by site | `siteUsage.js:467` | 1 s | idle check or HTTP | **never** (W15) |
| Asset updater | `assetUpdater.js:171-173` | 30 s once, then 6 h | weekly network check | runs always |
| Subscription refresh | `subscription.js:646` | ≥5 min | HTTP per subscription | runs always |

## Checked and found fine [V-audit]

No unused imports or unreferenced top-level functions in `main.js`. Buffers are bounded (`xray.recent` and `tun.recent` 4000 chars, validation cache 64, pin sessions 64). Every connect-path `await` has a `stale()` gate; watchers stop on disconnect; timers are `unref`'d. The window uses default `backgroundThrottling`, no GPU flags, and update checks are off the startup path. `preload.js` is a plain bridge.

## Not covered by the audit

`leakGuard.js` lines 1–900 (script generators), `warp.js`, `multiWan*.js`, `backup.js`, `autostart.js` internals, `latencyTest.js`, `geoCheck.js`, `src/modules/lanUsers`, the tun2socks Windows path beyond its spawn list, the IPC handlers `main.js:3269-3430`.
