# Audit 01 — two hosts, one logic: drift fixes, then one shared host — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Close the places where `src/main/main.js` (desktop) and `src/server/service.js` (headless service, router) have drifted apart in behaviour, then move the duplicated logic into shared modules so it cannot drift again (KI-001, D-005, OQ-3).

**Architecture:** Part A is fourteen small reconciliations: for each, one host already has the right behaviour, and the other takes it, test first. Part B is an eleven-step extraction into `src/main/host/*.js` with injected platform hooks, ordered from pure helpers to `connectOnce`. Part B must not start a step until the Part A items named as its precondition are merged.

**Tech stack:** Node (CommonJS, `'use strict'`, no runtime dependency), `node --test`, fakes in `tests/gatewayFakes.js`. Branch `feature/audit-01-two-hosts` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5) on 2026-12-03. `M:n` is `src/main/main.js` line n, `S:n` is `src/server/service.js` line n. Lines move: find the function by name before editing.

## Size of the problem [V-audit]

| | main.js | service.js |
|---|---|---|
| Named functions | 138 | 168 |
| Same name in both | 68 | 68 |

| Class of same-name pair | Pairs | Code lines (main / service) |
|---|---|---|
| Identical after stripping comments and whitespace | 32 | 249 / 237 |
| Cosmetic (wrapping, a renamed local, an injected name) | 13 | 275 / 265 |
| Platform-only difference | 13 | 126 / 142 |
| Behavioural difference | 10 | 683 / 694 |

About 1,050 code lines per side are verbatim duplicates. Of 89 shared IPC/handler channels, 40 handlers are identical and 23 differ only in signature. `DEFAULT_SETTINGS` differs in exactly two keys: `systemProxy` (`true` desktop, `false` service, intentional, comment at `S:136`) and `lang` (absent on desktop, `'fa'` at `S:223`, same behaviour today).

## Global constraints for this plan

- Every Part A change lands with a test that fails before it. Service-side tests follow `tests/serviceGateway.test.js`; desktop-side tests follow `tests/desktopLifecycle.test.js` and `tests/cancelConnect.test.js`.
- Those desktop tests cut functions out of `main.js` as text (`slice('function teardownSync(', '\n}')`, `tests/desktopLifecycle.test.js:21-27`) and paste them into `new Function` bodies. A renamed or moved function breaks them. Part B step 0 removes that coupling; until it lands, keep function names and positions.
- Every `await` in a connect, reload or recovery path keeps its staleness gate (`stale()`, `giveWay()`, `overtaken()`).
- A config built with a feature off stays byte-identical (`tests/configBuilder.test.js` golden guards).
- Nothing here may run a real TUN, firewall or route change on a developer machine.
- Docs, Mode B, in the same change: KI-001 status in `docs/KNOWN_ISSUES_AND_TECH_DEBT.md`; the new KI rows named per task; `docs/ARCHITECTURE.md` section 2 and the "Before changing behaviour" table of `docs/AI_WORKING_GUIDELINES.md` once Part B moves code.

Parallel batches: Part A tasks touch the same two files, so run them **one at a time**, in the order below. Part B is strictly sequential.

---

## Part A — drift

Each task: `- [ ]` write the failing test → `- [ ]` make the change on the wrong side → `- [ ]` `npm test` green and pristine → `- [ ]` docs → `- [ ]` commit.

### Task A1 (TWIN-1): desktop — a Connect by hand must end a pending recovery retry · ★★★ · KI-050

- **Evidence [V]:** `M:3519` `ipcMain.handle('connect', (e, id) => { bootCancelled = true; drops.reset(); return doConnect(id); });` — no timer is cleared. The retry is armed at `M:2677` (`recoverTimer = setTimeout(() => recoverFromNetworkChange(reason, attempt + 1), delay)`). The service clears it: `S:3999` `endPendingRecovery();   // a drop's pending retry would rebuild the connection this makes (review I5)`, defined at `S:2972-2976`.
- **Same gap [V-audit]:** tray connect `M:751`, `vpn:reconnect` `M:4070-4075`, `settings:apply` `M:3577`.
- **What the user sees [A, not run]:** after a failed recovery attempt the window shows an error; Connect pressed inside the 2/5/15 s backoff connects, then the timer fires and tears that connection down to rebuild it.
- **Right side:** service.
- **Change:** add `endPendingRecovery()` to `main.js` (clear `recoverTimer`, null it, clear any queued recovery) and call it from the four entry points before `doConnect` / `reapplyConnection`.
- **Test:** `tests/desktopLifecycle.test.js`: arm a retry, call the `connect` handler, advance the fake clock past the delay, assert `recoverFromNetworkChange` did not run.

### Task A2 (TWIN-2): service — refuse "connected" when the core died while the tunnel was being built · ★★★ · KI-051

- **Evidence [V]:** `M:2021` `if (!xray.running) throw new Error(… 'The core exited while the connection was being set up' …)`. In `S:2585-2645` there is no `xray.running` test between the last stale gate and `send('status', { state: 'connected', …`.
- **What the user sees [A]:** a core that dies during `myTun.start()` is reported connected.
- **Right side:** desktop.
- **Change:** the same gate in the service's `connectOnce`, with both languages. On a router, undo through `abortGateway` instead of a bare throw (read `abortGateway` first: the gateway must not be left routing into a closed port).
- **Test:** `tests/serviceGateway.test.js`, fake core that exits inside the TUN start; expect an error status and no `connected`.

### Task A3 (TWIN-3): non-router service — a drop with auto-reconnect off must not be ignored · ★★★ · KI-052 · **owner decision OQ-21**

- **Evidence [V]:** `S:3199` `if (!OPENWRT && !getSettings().autoReconnectOnNetworkChange) return;`. The desktop disconnects or reports instead: `M:2815-2828` (`await doDisconnect()` or `reportReconnectFailed(...)`).
- **What the user sees [A]:** on a Linux host the core dies while the TUN and proxy stay aimed at a closed port; nothing reaches the network until someone acts by hand. On a remote server under TUN this may cut the session used to fix it.
- **Right side:** desktop. Ask the owner (OQ-21) whether a headless server should disconnect or keep retrying regardless of the setting, since nobody is watching a window there.
- **Test:** `tests/serviceGateway.test.js` with `OPENWRT` false and the setting off.

### Task A4 (TWIN-5): desktop — a Connect that throws must not leave the state on `connecting` · ★★ · KI-053

- **Evidence [V]:** `M:1405` only releases the guard (`p.catch(() => releaseGuardAfterFailedConnect()…)`); nothing sets an error status. The service does: `S:1965-1967` `p.catch((e) => { if (conn.state !== 'connecting' || …) return; noteStatus({ state: 'error', …`.
- **What the user sees [V-audit]:** after a refused config the tray still offers "Cancel connecting" (`M:765`), the version picker refuses installs as busy (`M:3231`), and a window reload seeds "connecting".
- **Right side:** service. `tests/connSnapshot.test.js:62` pins the service side; add the desktop twin.

### Task A5 (TWIN-6): desktop — reload gates must also wait for a pending recovery retry · ★★ · KI-054

- **Evidence [V]:** `M:2470` `const quiet = () => xray && xray.running && !connectsInFlight.size && !recovering && !userDisconnecting;` against `S:3106` `… && !recovering && !recoverTimer && !userDisconnecting && !isQuitting;`. Same shape at `M:3687`, `M:4255` and `S:3800`, `S:717` [V-audit].
- **Change:** one `canReload()` in `main.js` with the service's terms; use it at the three sites.

### Task A6 (TWIN-7): desktop — recovery must not flash an error between attempts · ★★ · KI-055

- **Evidence [V-audit]:** `M:2300` sends `{ state: 'error' }` inside a recovery too; `M:2676-2677` sends no status for the wait. Service: `S:2867` `if (!opts.recovery) send('status', { state: 'error', …`, and `S:3398` sends `{ state: 'reconnecting', …, retryInMs: delay }`. The renderer already reads both (`src/renderer/app.js:4111`, `:4057`) and main's own `noteStatus` reads a `retryInMs` it never sends (`M:410`).
- **Right side:** service. This also closes the window Task A1 describes.

### Task A7 (TWIN-8): desktop — say "this server needs Xray-PattN" and "the check was killed" · ★★ · KI-056

- **Evidence [V]:** `pattnNeeded` has 0 hits in `main.js`, 1 in `service.js`, 6 in `xrayManager.js`. Service: `S:2168` (`check.killed`) and `S:2218-2226` (`check.pattnNeeded` → "This server needs Xray-PattN — install it …"). Desktop falls through to `'Config error: ' + check.error + hint` (`M:1603-1659`) [V-audit].
- **Change:** extract a pure `refusalOf(check, lang)` into `src/main/` used by both hosts (first piece of Part B step 11, safe to do now). The renderer's download offer keys on `/Xray-PattN/` (`app.js:3017`): keep that word in both languages.
- **Test:** table test of `refusalOf` for `killed`, `pattnNeeded`, plain error.

### Task A8 (TWIN-9): non-router service — Reconnect after a give-up must reconnect · ★★ · KI-057

- **Evidence [V-audit]:** `M:4075-4080` reapplies when the core runs, else `doConnect(id, …)`. Service: `S:4294-4296` → `reapplyByHand()` → `S:2798` `return { ok: false, error: 'not connected' };`; the hand-over to a fresh connect is router-only (`S:2889`, `S:2907`).
- **Right side:** desktop.

### Task A9 (TWIN-4): service — the three leak-guard fixes after a give-up · ★★★★ · KI-058

- **Evidence [V-audit]:** desktop `M:2729-2734` refuses `guard:release` while connected; `M:1405` releases the guard after a failed connect; `M:2705` sends `guardHeld` with `reconnect-failed`. Service `S:4298-4300` releases on request with no check; `S:3392`, `S:3224` send no `guardHeld`; `S:1965-1968` has no release.
- **Reach:** the guard engages only on win32 and darwin (`src/main/leakGuard.js:1020`), so this bites only where the service runs there.
- **Change:** move `guardInUse`, `releaseGuardOnRequest`, `releaseGuardAfterFailedConnect`, `reportReconnectFailed` into a shared module and call them from both. Fable implements; this is leak-relevant.

### Task A10 (TWIN-10): share `testsCutHello` · ★★ · needs owner's reading of intent

- **Evidence [V-audit]:** `M:2443` `const testsCutHello = () => pathCut || !!(tun && tun.active);` against `S:3702`, `S:4223` `cutHello: pathCut`. `docs/releases/v1.45.3.md:22` states the desktop behaviour.
- **Change [R]:** one shared helper with an `!OPENWRT` term: a router's own traffic does not ride its gateway, a Linux desktop-service under sing-box TUN does. Confirm the intent in the release note before changing.

### Tasks A11–A14 (small, ★)

| Task | Finding | Evidence | Change |
|---|---|---|---|
| A11 | TWIN-11: service `shutdown()` does not flush site usage; a restart loses up to 30 min of per-site figures | `M:4495` `siteUsage.flush()`; none in `S:4610-4643`; save interval `src/main/siteUsage.js:50` [V-audit] | flush in `shutdown()` |
| A12 | TWIN-12: the "managed DNS off" WireGuard warning counts WireGuards no rule routes to, service only | `M:1586` `routedWgResolvers(plan)`; `S:2147` `wgResolverAddresses(plan)` [V-audit] | use `routedWgResolvers` in both (move it to a shared file) |
| A13 | TWIN-13: desktop keeps the fired timer handle, has no `.catch`, and words a drop as "after the network change" | `M:2677`, `M:2655`; service `S:3399-3403`, `S:3366` [V-audit] | null the handle when it fires, add `.catch`, take the service's wording |
| A14 | TWIN-14: two one-sided guards | ARM64 SNI-spoof refusal at `M:1043`, absent in `S:1621-1628`; geo-files warning logged at `S:1603`, status-only at `M:1023-1027` [V-audit] | add each to the other side |

### Not drift (read and judged intentional) [V-audit]

netsh vs nft kill switch; `ROUTER_FORCED`; `abortGateway`; `refusal` / `holdRefused`; the `waiting` state; Windows `notices`; the `net:online` no-op (`S:4276-4291`); the desktop quit asymmetries KI-045 and KI-047 already record.

### Open structural item (TWIN-15) · ★★★

Two bounded-rebuild policies exist for one problem: `DropBudget` with 3 reasons on the desktop (`M:148`, `M:2842`, `M:2745`), `lastRebuilt` / `crashWindowMs` / `backoffAfter` with 5 reasons in the service (`S:3218-3226`, `S:3164`). Their equivalence was **not** analysed. Before Part B step 10: write both policies down as tables in a test, then choose one policy object with per-host parameters.

---

## Part B — extraction (each step keeps configs byte-identical and ships alone)

| Step | New module | What moves | Injected | Precondition | Existing pins | Tier |
|---|---|---|---|---|---|---|
| 0 | `tests/hostSource.js` | `sourceOf(name)` searching `main.js`, `service.js`, `src/main/host/*.js`; switch every text-cutting test to it. No `src` change | — | — | the tests themselves | ★ |
| 1 | `host/planInfo.js` | `planServerIds`, `dialChanged`, `wgEndpointOf`, `routedWgResolvers`, the service's `refusal` | nothing | A12 | `connectPath`, `settingsMeta`, `windowsVisibility` | ★ |
| 2 | `host/defaultSettings.js`, `host/storeView.js` | one base `DEFAULT_SETTINGS` with `{ desktop, server }` overrides; `getSettings`, `getGroups`, `getChains`, `getPool`, `get/setRoutingProfiles`, the three migrations, `installModulesInUse`, `setSelection`, `activeProcNames`, `procRules`, proc cache load/save, `effectiveSettings`, `modulesData` | `store`, `defaults`, `forced` | — | `selectionPersist`, `modules`, `groups`, `settingsMigrate` | ★ |
| 3 | `host/connState.js` | `noteStatus`, `connSnapshot`, `coreChangeBlocked` | `killSwitchState`, `onTransition` | A4 | `connSnapshot`, `coreVersionsIpc` | ★★ |
| 4 | `host/connectPrep.js` | `buildPlan`, `ensureCertPins`, `healCertPin`, `withWgEndpointIps`, `withEntryHostIps`, `muxFor`, `recheckLiveMux`, `lanIp`, `lanCandidates` | store view, `send`, `resolveHost`, `xray`, `pathCut` getter, mux probe | — | `connectPath`, `jsonConnect`, `chainRelay`, `desktopLifecycle:313` | ★★ |
| 5 | `host/handlers.js` | `createHandlers(ctx)` for the 63 identical or cosmetic channels plus `latencyOpts`, `resolveTarget`, `listNetLinks`; main registers by loop, the service spreads | `setServers`, `platformName`, `appVersion`, `dataDir`, `testsCutHello` | A10 | `warpIpc`, `multiWanIpc`, `coreVersionsIpc`, `routeShare`, `lanUsersIpc`, `connectionsWatch`, `subscription`, `serverRequest` | ★★ |
| 6 | (in place) | gather `connGen`, `disconnectGen`, `recoverGen`, `recovering`, `recoverTimer`, `recoverQueued`, `xrayReloading`, `userDisconnecting`, `isQuitting`, `appliedSettings`, `live*` into one `live` object in each host; rewrite the five `new Function` harnesses in the same commit | — | step 0 | `desktopLifecycle`, `cancelConnect` | ★★★ |
| 7 | `host/reload.js` | watch helpers, `start/stopProcWatcher`, `testRecordDelay`, `groupEvictTick`, `queueReload`, `rebuildActiveConfig`, `cutHelloOnDeadRoute`, one `canReload()` | `onLostCore`, `memLine` | A5 | `serviceGateway` reload-window tests, `desktopLifecycle:463-630`, `groupEvict` | ★★★ |
| 8 | `host/buildActive.js` | `buildActive` | `platform.refuse`, `platform.engineFor`, `platform.finish(config)` | A14 | `jsonConnect`, `tuicAnytls`, `sniSpoof`, `serviceOpenwrt` | ★★★ |
| 9 | `host/teardown.js` | `doDisconnect`, `stopAllTuns`, `cleanupAllTunsSync`, `stopNetWatcher`, `reapplyConnection` | `killSwitch.{armForGap, release, onFail}`, `firewall.remove`, `ui` | A6, A11 | `cancelConnect`, `macKeepDns`, `desktopLifecycle:871`, `networkRepair` | ★★★★ |
| 10 | `host/recovery.js` | `recoverFromNetworkChange`, `runRecovery`, one drop handler, `endPendingRecovery`, `reportReconnectFailed`, guard-release helpers | a policy object (backoff, budget, give-up) | A1, A3, A8, A9, A13, TWIN-15 | new `gatewayFakes`-style tests (the desktop's first runnable recovery tests) | ★★★★ |
| 11 | `host/connect.js` | `connectOnce` | `preflight`, `requireGateway`, `prepareLan`, `refusalOf(check)`, `beforeTun`, `tunStartOptions`, `afterTun`, `onTunFailed`, `afterConnected`, `persist` | A2, A7 | `serviceGateway` (whole file), `cancelConnect`, `connectPath`, `desktopLifecycle:333/810`, `desktopRouterGuards` | ★★★★ |

Per step: `- [ ]` move with no edit to the body → `- [ ]` both hosts `require` it → `- [ ]` `npm test` green → `- [ ]` `npm run validate` green where a builder moved → `- [ ]` docs → `- [ ]` commit. If a moved body needs an edit to compile in its new home, stop and reconcile the difference as a Part A style task first.

**Pure functions that can move today with no injection [V-audit]:** `planServerIds` (`M:2110-2129`, `S:2770-2789`), `dialChanged` (`M:2103-2107`, `S:2763-2767`), `wgEndpointOf` (`M:1367-1370`, `S:910-913`).

## Surface gaps worth a decision [V-audit]

- `killswitch:status` is the constant `{ engaged: false }` in the service (`S:4302`) and `killswitch:disarm` a no-op (`S:4292`), even on a router with an armed switch. No renderer call was found for either: remove both from the bridges, or make them real.
- Dead service handler: `open:external` (`S:4356`); `web-api.js` never invokes it.
- `remote:bypass` (`S:4305`) has no `window.api` method.

## Checked and found consistent [V-audit]

The 32 identical functions and 40 identical handlers; `buildPlan` and `ensureCertPins` logic; stale gates in `connectOnce` up to `xray.start` in both hosts; the KI-046 / KI-047 ordering and `overtaken()` in `rebuildActiveConfig`; `doDisconnect` order; stats and usage wiring; subscription, WARP, route-share and core-version wiring; `settings:set` pending-key handling; all 33 `RECONNECT_KEYS` exist in both defaults.

## Not covered by the audit

Equivalence of the two rebuild policies (TWIN-15); whether the browser UI hides desktop-only buttons; `server.js` auth, `luciApi.js`, `src/modules/lanUsers/router` internals; the bodies of the 39 main-only and 68 service-only functions.
