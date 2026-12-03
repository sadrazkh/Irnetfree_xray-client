# Audit 03 — the shared renderer: rendering cost, page weight, and the `app.js` split — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Keep the UI fast with a 500-server subscription on Windows and on a phone browser talking to a router, stop work for pages nobody is looking at, and split `src/renderer/app.js` (11,112 lines) so a change stops touching one giant file.

**Architecture:** The renderer is plain scripts with no framework and no bundler (D-001), shared by Electron and the router's web UI. Part A removes whole-list rebuilds where one class or one text changes. Part B cuts what a router page load costs. Part C is the split: first a test helper that reads the renderer as the concatenation of its scripts, then contiguous ranges of `app.js` moved to new files loaded before it.

**Tech stack:** plain DOM, `node --test` with the vm-based renderer tests, the headless server for browser checks (`node src/server/server.js --port 3998 --data-dir <temp>`; never ports 30808/30809/30085, never the real app). Branch `feature/audit-03-renderer` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). Paths are under `src/renderer/` unless written in full. Per-server element counts (31 per card, 16 per picker row) were counted from the templates at `app.js:2094-2119` and `:2453-2467` [V-audit]. Nothing was measured in a browser.

## Global constraints for this plan

- Every string through `t()`, each key once per language in `i18n.js` (`tests/renderer.test.js:68-87` requires each key exactly twice in the file). Logical CSS properties, design tokens, no inline `style`, `[hidden]` hides.
- `tests/syntax.test.js` parses every renderer file; a new file is picked up by its glob.
- 28 test files read `app.js` as text and cut functions out by name; 14 carry their own copy of the extractor. **Task U12 comes before any function moves or is renamed.**
- The Phase B1 helpers are in use and stay: `refreshSelection` (`app.js:2140`), `applyUsageDisplays` (`:2156`) [V-audit].
- Verify each Part A task in a browser against the headless server with a store of 500 generated servers (placeholders only: `example.com`, documentation IP ranges). Say in the commit what was looked at.

Parallel batches: Part A tasks all edit `app.js`: **one at a time**, in the order given, except **U2** (`lanUsers.js`) and **U6** (`src/server/server.js`), which can run beside them. Part C is strictly sequential and starts after Part A is merged.

---

## Part A — stop rebuilding what did not change

### Task U1 (UI-1): polls must stop when the window or tab is hidden · ★

- **Evidence [V]:** `document.hidden` and `visibilitychange` appear nowhere in `src/renderer` (grep: 0 hits). The three `visible` hooks test only the active view: `app.js:1186` `visible: () => logsTabNow === 'conns' && $('#view-logs').classList.contains('active'),` and the same shape at `:1192`, `:1217` [V-audit]. Intervals: `connections.js:36` 1.5 s, `siteUsage.js:211-214` 5 s, `lanUsers.js:3247-3249` 5 s [V-audit].
- **Why:** with the Connections tab left open and the app in the tray, one `conns:get` every 1.5 s; on a router, one HTTP call every 5 s from a background phone tab.
- **Change:** add `&& !document.hidden` to the three hooks and one `visibilitychange` listener that refreshes the active one when the page is shown again.
- **Test:** `tests/connectionsUi.test.js`, `tests/siteUsage.test.js` (both expose `polling()`).
- **Assumption to confirm:** Electron sets `document.hidden` on hide and minimise.

### Task U3 (UI-3): do not rebuild the Home picker while it is closed · ★★

- **Evidence [V]:** `app.js:2416` `menu.innerHTML = '';` then a row per server (`:2544-2546` [V-audit]). `renderPicker()` has 41 call sites (42 textual hits including the definition), among them `selectServer`, every ping result, every status event and the picker's own search keystroke.
- **Why:** at 500 servers that is 8,000 elements and 1,500 closures per call while `#pickerMenu` is hidden.
- **Change:** split into `renderPickerButton()` (`:2337-2408`, keeps `keepSelectionValid()`) and `renderPickerMenu()`. Build the menu only from `openPicker()` or when `!menu.hidden`; otherwise set a `pickerDirty` flag.
- **Tests:** `desktopUx`, `groupFastest`, `groupsUi`, `routingUi` and `renderer.test.js:837` read menu rows after `renderPicker()`; they call `renderPickerMenu()` instead.

### Task U5 (UI-5): a status event must not rebuild both lists to move one class · ★★

- **Evidence [V]:** `app.js:4006-4007` `renderServers(); renderPicker();` on `connected`; the same pair ends `applyConnSnapshot` at `:3312-3313`. Also at `:4043`, `:4102`, `:4116` [V-audit]. `src/server/server.js:223` writes `conn:snapshot` first on every `/events` connect [V-audit].
- **Why:** at 500 servers, 15,500 + 8,000 elements and 6,000 handler bindings per event. A phone whose EventSource drops pays it at every reconnect with nothing changed.
- **Change:** add `refreshActive()` beside `refreshSelection()` that toggles `.active` on `[data-srv-id]`. In `applyConnSnapshot`, return early when state and server id are unchanged.
- **Tests:** `tests/connSnapshot.test.js`, `renderer.test.js:612`.

### Task U4 (UI-4): paint ping results in one pass · ★★

- **Evidence [V-audit]:** `app.js:1710-1714` runs four `$$('[data-ping…="id"]')` per id; `pingMany` (`:2895-2903`) calls `setPingPending` per id, then `setPhasePending` per id, then `applyPingDisplays(id)` per id: about 10·N whole-document selector scans, 5,000 for 500 servers. `:2896` also fires N concurrent `ping:tcp` calls (N HTTP POSTs on a router) while `pingRealMany` is batched.
- **Change:** `paintPings(idSet)` doing one `$$('[data-ping],[data-ping-real],[data-ping-up],[data-ping-dot]')` pass from `state.pings`, flushed once per `requestAnimationFrame`. A `ping:tcpMany` channel is a second step (touches `main.js`, `service.js`, `preload.js`, `web-api.js`).
- **Test:** `tests/groupFastest.test.js` compiles `pingMany` and `applyPingDisplays`.

### Task U8 (UI-8): a lighter server card · ★ then ★★

- **Evidence [V-audit]:** each card is 31 elements, 9 closures and a private hidden menu (`app.js:2094-2131`); `renderServers()` has 30 call sites; `content-visibility` and `contain` are used nowhere.
- **Steps, each its own commit:** (1) ★ hoist the 12 translated strings out of the per-card template; (2) ★★ one delegated `click` on `#serverList` through `closest('[data-srv-id]')`; (3) ★★ one shared `#srvMenu` instead of 8 nodes per card; (4) then try `content-visibility: auto` on `.server-card` — today the `position: fixed` menu inside the card (`lists.css:922-923`) would be clipped, so only after step 3, and only after a look in a browser; (5) build an open 500-card group in `requestAnimationFrame` chunks.
- **Tests:** `desktopUx`, `jsonUi`, `masqueUi`, `warpWgUi` extract `serverCard` and call `.onclick` on its nodes; step 2 adapts them.

### Task U10 (UI-10): coalesce log lines · ★

- **Evidence [V]:** `app.js:4223-4225` `box.appendChild(line); while (box.childNodes.length > MAX_LOG_LINES) box.removeChild(box.firstChild); box.scrollTop = box.scrollHeight;` — one forced layout per line, also while Logs is not shown, and it always jumps to the bottom.
- **Change:** queue lines, flush once per `requestAnimationFrame` with a fragment, trim once, scroll only when the box was at the bottom and `#view-logs` is active.
- **Test:** a vm test beside those that reference `appendLog` in `renderer.test.js` / `windowsVisibility.test.js`.

### Task U2 (UI-2, `lanUsers.js`): the Users page must not repaint while hidden · ★★

- **Evidence [V-audit]:** `app.js:10993` calls `window.lanUsersPage.tick(…)` on every stats event. `lanUsers.js:3241-3245` computes `shape()` (a `JSON.stringify` of config, users, devices and online, `:766-773`) twice and then repaints; `paintUsage` (`:946-950`) replaces every user's meters and a 30-day SVG chart (`:900-943`). The visibility check at `:3247` comes after the repaint.
- **Why:** about 100–130 nodes created and dropped per user per tick: roughly 3,500 nodes per tick for 30 users, on any page.
- **Change:** in `tick`, when the page is not visible only store the data (`showView('users')` already refreshes, `app.js:287`). When visible, compare only the slice that drives the rows and skip `paintChart` unless that user's history changed.
- **Test:** `tests/lanUsersUi.test.js` — "a tick while not visible creates no element".

### Smaller Part A tasks

| Task | Finding | Evidence [V-audit] | Change | Tier |
|---|---|---|---|---|
| U9 | UI-9: every chain card fills a pick list of all servers even when folded | `app.js:7569-7575` `fill()` inside `renderChains` (23 callers); cards start folded (`:7649`) | fill only when the card is open, and from `cgSetOpen` when opening an empty list. Tests `groupsUi`, `groupsUi2` | ★★ |
| U11 | UI-11: `drawSpark` reallocates the canvas and forces layout each stats tick | `app.js:139-147` (`getBoundingClientRect`, `c.width = …`, `getComputedStyle`), called at `:10983` | cache size and colours (invalidate from the ResizeObserver at `:171` and from theme/skin changes), `clearRect`, return when hidden or Home is not active | ★ |
| U17 | UI-17: sequential awaits and whole-list answers | `app.js:533-536` awaits `xrayVersion(id)` three times in sequence; `:2699-2705` awaits `addSub` per URL, then two lists in sequence; single-row mutations return the whole server array (`:2780`, `:2803`, `:6541`) | `Promise.all` for the two list calls. Parallel version calls only if three core processes at once are acceptable on a router [A] | ★ |
| U15 | UI-15: `state` is under-declared and each mutation hand-picks its render calls | seven keys assigned but absent from the literal at `app.js:8-68` (`flavor`, `killEngaged`, `killSwitch`, `lastSettingsError`, `reconnectReason`, `systemDark`, `xrayVersion`); `state.servers` reassigned at 18 sites each followed by a different subset of renders (`:2672`, `:2790`, `:4838`) | declare the keys; one `serversChanged(opts)` that owns the set; a test that every `state.X =` key is declared | ★ |

---

## Part B — what a router page load costs

### Task U6 (UI-6, `src/server/server.js`): cache and compress static files · ★★

- **Evidence [V]:** `server.js:169-173` `fs.readFile(file, …)` then `res.writeHead(200, { 'Content-Type': mimeFor(file), 'Cache-Control': 'no-cache' });` — no ETag, no `Last-Modified`, no 304 path, no gzip. The remote path already gzips (`src/server/remote/agent.js:345-378` [V-audit]).
- **Why [V-audit, sizes by script]:** HTML 103,217 + CSS 244,358 + JS 1,321,626 + `web-api.js` 9,045 = 1,678,246 bytes, plus a 78 KB font, on every load, from a router. A gzip level-6 estimate is about 480 KB [A].
- **Change:** in `sendFile`, an ETag from size + mtime with `If-None-Match` → 304, and `node:zlib` gzip cached per mtime when the request accepts it. Core module only (D-001 holds).
- **Test:** `tests/serverRequest.test.js` — 304 on a matching ETag; gzip only when asked; the body round-trips.

### Task U7 (UI-7): load rarely used scripts on demand · ★★

- **Evidence [V-audit]:** `index.html:1482-1496` loads 15 classic scripts, none `defer`. A new install starts with all extensions off (`modules.js:5-6`), yet `app.js:485` `mountLanUsers()` runs unconditionally. Sizes: `lanUsers.js` 167,940 + `luReports.js` 29,075 + `luVouchers.js` 38,565; `multiWan.js` 26,571; `corePicker.js` 32,618; `vendor/qrcode.js` 58,991; `i18n.js` 292,621 for both languages.
- **Change:** a `loadScript(src)` helper (plain `<script>` injection). Order: qrcode on first QR dialog → the Users trio when that extension is installed → per-language i18n last.
- **Tests that pin script order and must change:** `lanUsersUi.test.js:1756`, `lanUsersExtraUi.test.js:678`, `corePicker.test.js:915`, `connectionsUi.test.js:487`; and `renderer.test.js:68-87` for an i18n split.
- **Assumptions to check first:** the CSP at `index.html:7` allows injected same-origin scripts (it was not read); qrcode is used only by QR dialogs. Packaging lists that name renderer files (electron-builder `files`, `openwrt/build-ipk.js`) must still pick up every file.

---

## Part C — the split (after Part A)

### Task U12 (UI-12): one way for tests to read the renderer · ★ · first

- **Evidence [V-audit]:** 28 test files read `src/renderer/app.js`; 14 carry their own copy of the brace-counting extractor (`app.js has no function ${name}`). The source bends to it: `app.js:2639` "an escape, so the tests that cut functions out of this file by counting braces keep their count". The same pattern appears across tests with drifted copies: `fnSource` in 13 files with 4 distinct bodies, `fakeEl` in 8 files with 7 bodies [V-audit, plan 07 BLD-17].
- **Change:** `tests/rendererSource.js` exporting the concatenation of the renderer scripts in `index.html` order, plus `fn(name)` and `constOf(name)`. Replace the 14 copies. After it, moving a function between renderer files touches no test.

### Task U13 (UI-13): one copy of the shared helpers · ★

- **Evidence [V-audit]:** `app.js:113` `const units = ['B','KB','MB','GB','TB','PB'];` while `connections.js:84`, `lanUsers.js:221`, `multiWan.js:77` and `siteUsage.js:42` stop at `'TB'` under a comment saying "as app.js fmtBytes". `el(tag, className, text)` exists in 7 files, but `diagnostics.js:15` is `(tag, text, className)`. 78 helper names are defined in more than one file.
- **Change:** `ui.js` after `i18n.js`, exposing `window.IRNF_UI = { t, fill, lang, el, button, ltr, bytesText, rateText, escapeHtml }`. Convert one module per commit. Add a `bytesText(2**50)` test.

### Task U14 (UI-14): pin the bridge difference in one test · ★

- **Evidence [V-audit, by script]:** `preload.js` exposes 110 methods, `web-api.js` 108. Preload only: `takeDeepLinks`, `onDeepLink`, `autostartCheck`, `autostartRepoint`. Web only: `lanDevices`, `onConnSnapshot`. All six are guarded in `app.js`. Exposed but never called by the renderer: `addServer`, `getChain`, `setChain`, `getSettings`, `getUsage`, `listPool`, `disarmKillSwitch`, `killSwitchStatus`, `hide`, `quit`.
- **Change:** `tests/bridgeParity.test.js` asserting the symmetric difference equals that allow-list, so a method added to one bridge and forgotten in the other fails.

### The split itself (each step cuts a contiguous range and adds a `<script>` before `app.js`)

`app.js` today [V-audit]: 530 top-level functions, 145 top-level wiring statements.

| Lines | Area |
|---|---|
| 1-69 | `$`, `t`, `state` |
| 70-267 | toast, formatters, sparkline, theme, `escapeHtml` |
| 268-427 | navigation, nav fit, `setLang` |
| 428-544 | `init`, core versions |
| 545-1053 | settings UI, per-app routing, direct ports, `saveSettings` |
| 1054-1223 | module mounts, log tabs |
| 1224-1683 | pending-reconnect, settings handlers, `applyFlavor`, router devices |
| 1684-2174 | servers list |
| 2175-2837 | picker, selection, import, delete |
| 2838-2978 | ping, IP |
| 2979-3487 | connect, `setConnUI`, uptime, snapshot, notices, autostart |
| 3488-3959 | home flow, inspector |
| 3960-4251 | status events, store errors, kill switch, logs |
| 4252-4737 | simple/pro, components, backup, files modal, TUN |
| 4738-4842 | subscriptions |
| 4843-6572 | server editor |
| 6573-7393 | WireGuard / WARP / proxy add |
| 7394-8429 | chains, groups, pool |
| 8430-10427 | routing rules, profiles, flow tree, share links |
| 10428-10965 | live group members |
| 10966-11112 | stats, mode modal, boot |

| Step | New file | Takes `app.js` lines | Tier |
|---|---|---|---|
| C1 | `ui.js` (with U13) | 1-6, 70-120, 173-233, 262-266 | ★ |
| C2 | `serverEditor.js` | 4843-6572 | ★★ |
| C3 | `addDialogs.js` | 6573-7393 | ★★ |
| C4 | `routingPage.js` | 8430-10427 | ★★ |
| C5 | `chainsGroups.js` | 7394-8429, 10428-10965 | ★★ |
| C6 | `homeFlow.js` | 3488-3959 | ★★ |
| C7 | `settingsPage.js` | 545-1053, 1224-1683, 4252-4737 | ★★ |
| C8 | `serversPage.js` | 1684-2978 | ★★ |
| — | `app.js` keeps | state, navigation, init, mounts, connect/status, logs, stats, boot (about 2,300 lines) | — |

**The trap for every step [V-audit]:** inside one file a top-level statement may call a function declared lower down (hoisting); across files it may not. Before each move, list the moved range's top-level statements and `const x = fn()` initialisers and check they call nothing from a file that loads later. Do not redeclare `t` or `$` in a non-IIFE file: across classic scripts that is a load-time `SyntaxError` and a dead UI (D-027). Per step: `- [ ]` cut the range unchanged → `- [ ]` add the `<script>` → `- [ ]` `npm test` → `- [ ]` open the pages the range owns through the headless server → `- [ ]` commit.

### Task U16 (UI-16): dead code · ★

Re-grep every name before deleting [V-audit, by word-match script]:
- `poolTargetLabel` (`app.js:2247`) is unreferenced; seven functions are referenced only by tests (`isPseudo` 2239, `fieldExtras` 6109, `masqueProtocolPane` 6194, `warpAccountBody` 6951, `warpLicenseNodes` 7044, `warpNewNodes` 7065, `warpFootNodes` 7262).
- 28 i18n keys used nowhere in `src/` (about 3.2 KB), for example `app.name`, `chain.add`, `chain.enable`, `chain.hint`, `chain.pickHint`, `chain.poolEmpty`, `cn.closed`, `edit.host`, `edit.sni`, `lan.on`.
- 10 CSS classes matching no word in any `src` js/html: `big-switch`, `logo-dot`, `mi-c1`, `mi-c2`, `mono`, `pi-ping`, `pool-add`, `pool-item`, `rd-label`, `rd-wide`. 127 selectors recur in more than one rule block, 15 across files (for example `.logbox` in `settings.css` and `styles.css`).

---

## Re-render table [V-audit]

| Function | Where | Trigger | Scales with | Task |
|---|---|---|---|---|
| `renderServers` | `app.js:1883` | 30 sites: status ×4, snapshot, subs-updated, import/delete/edit, sort | 31 el × N | U5, U8 |
| `renderPicker` | `:2336` | 41 sites: select, each ping, status, search keystroke | 16 el × N | U3 |
| `applyPingDisplays` | `:1705` | each ping result | 4 document scans per id | U4 |
| `renderChains` + groups | `:7430` | 23 sites | chains × N rows | U9 |
| `renderAdvanced` + `renderFlowTree` | `:8701`, `:9631` | 33 sites, every rule edit | rules × (N options ×2) | keep; build options once per call |
| stats handler | `:10979` | 1/s (5 s when the Electron window is hidden) | text writes + `drawSpark` | U11 |
| `lanUsersPage.tick` | `lanUsers.js:3238` | every stats event | users × (meters + chart) | U2 |
| `appendLog` | `app.js:4218` | every log line | 1 node + layout | U10 |
| connections `paint` | `connections.js:311` | 1.5 s while the tab is on | keyed in place | fine |

## Checked and found fine [V-audit]

i18n: 1,913 keys in each language, none missing either way, no duplicates; all 1,287 literal `t('…')` / `data-i18n*` keys are defined in both. The log cap exists (`MAX_LOG_LINES = 500`). `index.html` has 0 inline `style` attributes. Folded server groups and folded picker piles build no rows. `connections.js` updates in place. Every `window.api.on*` is subscribed once. CSS: `backdrop-filter` in 2 rules and `:has()` in 7, none on list rows; no `transition: all`.

## Not covered by the audit

Internals of `settingsExperience.js`, `extensions.js`, `diagnostics.js`, `serverFields.js`, `luReports.js`, `luVouchers.js`, `vendor/qrcode.js`, `theme-boot.js`; re-render behaviour inside the server editor and WARP dialog (`app.js:4843-7393`), `renderGroups`, `renderGroupEditor`, `renderPool`, `wireRowDrag`; the CSP content; the service's actual stats interval; any measurement in a browser.
