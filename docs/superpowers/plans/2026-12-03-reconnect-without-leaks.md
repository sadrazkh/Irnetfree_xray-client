# Reconnect without leaks — the phase after phase 3 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first (global constraints, labels, phases).

**The owner's report (2026-12-03):** «نت قاطی میکنه یا خود برنامه قاطی میکنه با ریکانکت درست نمیشه باید خاموش کرد و دوباره وصل کرد و این لیک میشه … میخواهم با ریکانکتی که کیل سوییچ رو درگیر میکنه درست بشه». Seen on Windows, on the router less often; on Android many users report frequent drops and having to reconnect. The owner wants a Reconnect that fixes what Disconnect + Connect fixes, with the kill switch holding traffic for the whole gap.

**Goal:** one "hard reconnect" per platform, used by the Reconnect button and by the automatic recovery: block → tear down everything that can hold a broken state → rebuild → verify traffic passes → lift. A failure keeps the block and says so. Plus fewer needless drops on Android.

**Standing rule (owner, 2026-12-03):** advanced routing and its combination with chains must not break. No task here touches `buildPlan`, `buildActive`, `configBuilder.js`, `ConfigBuilder.kt` or the plan building in Android's `prepare`: the sequence calls the existing `doConnect` / `startTunnel` unchanged. The verify step uses the existing plan-aware gate (`routeWatch.js` `deadRouteNotice(plan) == null` → no verify, no stall rebuild), so Advanced with a direct or block default, Pool and split-tunnel WireGuard are never judged. Each task adds a test that the settings handed to the builder are the same on a connect and on a hard reconnect, for Single, Chain, Pool and Advanced with and without a base.

**Source:** a read-only investigation (Fable, 2026-12-03) of `main.js`, `service.js` at phase 1's tip and Android's `XrayVpnService.kt` with phase 2's R4. `M:n` = `src/main/main.js`, `S:n` = `src/server/service.js`, `X:n` = `android/.../vpn/XrayVpnService.kt`. Every claim below is [V] (read in code) unless marked [A]. Nothing was run.

**Builds on, does not repeat:** plan 01 A1, A3, A5, A6, A8, A9, A13 and TWIN-15 (no third rebuild policy); plan 02 W3, W9; plan 04 R4, R12 (A-H4 reuses its `askTwice`), R13, R15; KI-036, KI-042, KI-043.

## What happens today

### Desktop (Windows)
- `vpn:reconnect` (`M:4104-4123`) → `reapplyConnection()` (`M:2212-2346`): arms the kill switch only if `settings.killSwitch` (default false, `M:273`), holds the leak guard, `stopAllTuns`, keeps the system proxy, removes the LAN rule, stops the core, `doConnect(..., {holdKillSwitch})`, disarms. `runRecovery` and `onConnectionDrop` use the same, backoff 2/5/15 s, then give up.
- So Reconnect already restarts the core, the sing-box TUN and its adapter, the physical-interface binding and the route bypass. **What it does not reset:**
  - **Server-name lookups:** under the guard's DNS hold (and with the kill switch armed, DoH blocked too) `withEntryHostIps` / `withWgEndpointIps` fall back to the last connect's addresses (`M:1244-1251`, `M:1190-1198`): a DDNS or CDN server is dialled at its old address.
  - **The recovery lock:** `recovering`, `recoverGen`, `recoverQueued`, `recoverTimer`; the lock has no timeout (`M:2574`). A stuck PowerShell leaves `recovering = true`; later triggers only queue; only Disconnect clears it.
  - **netWatcher:** kept, with its `busy` flag (no timeout). Its fingerprint is name|family|address only, so a new gateway or DNS on the same address, or a blip under the 3 s poll, fires nothing.
  - **Hello cut:** not re-asked when the kill switch is held or in a recovery (`M:1494`).
- **No stall recovery:** `routeWatch` only shows a notice (`M:437-442`); "core alive, traffic dead" never triggers a rebuild. After four failed attempts recovery gives up for good.
- **Leak windows:** kill switch off, TUN mode — between `stopAllTuns` and the new TUN, every by-address connection goes direct (only DNS is held). A failed Reconnect by hand with the kill switch off releases the guard and switches the proxy off (`M:1406`, `M:1418`, `M:2319`): fully direct. The kill-switch rule is a blanket outbound block (`M:650-651`): the core cannot reach its server under it, so "verify, then lift" is impossible as built.

### Router (service)
- `vpn:reconnect` (`S:4325`) → `reapplyByHand` (`S:2908`) → `reapplyConnection` (`S:2819`); a failure goes to the recovery. The nft kill switch is armed only when `settings.killSwitch && connectIntent` (`S:1217`; default off).
- `tunnelWatchTick` (`S:3523`): probe every 180 s, recheck at 60 s, two misses → `recoverFromDrop('tunnel-stalled')`, at most one per 10 minutes (`S:274`). About 4 minutes to notice; no check after a rebuild.
- **Leaks:** kill switch off — the LAN is direct for the whole gateway rebuild (`S:3588`: "20-40 s of the LAN direct each time"). Kill switch on — forwarded traffic is rejected, but the router's own traffic is not, so dnsmasq's upstream lookups for the LAN go to the ISP during the gap [V rules; not seen on a device].

### Android
- Every Reconnect ends in `XrayVpnService.connect` (`X:2213`). `startTunnel` keeps the old TUN (`teardown(keepTun = true)`, `X:584`), starts the core, `establish()`es and then closes the old one (`X:670-684`). **A successful Reconnect does not leak.**
- **Where the TUN is released:** a connect by hand that fails in the service (`fail` → `downUnlessRebuilt`, `X:1754-1768`); one that fails in `prepare` (`stopOlder`, `X:2219`, `X:2234`); a rebuild out of tries; `establish()` null; a dead process; `onRevoke`. Each is a leak unless Always-on lockdown is set, and each ends the session.
- **Drop causes, most likely first:** (1) the stall watchdog does not know the plan (`X:724`, `X:1552-1604`): its probes go through the SOCKS inbound to `cp.cloudflare.com`/`gstatic`, which an Advanced plan with a `block` default or a split-tunnel WireGuard can never answer, so it rebuilds them in a loop (1/2/4/8/10-minute spacing) — the desktop excludes exactly these plans (`deadRouteNotice`); (2) a 6 s probe timeout on slow uplinks (`NetWatch.kt:29-35`); (3) DEAD after 45 s of upload with nothing back, which blocked UDP/QUIC on an idle phone can fit [A]; (4) a group reload is a full session rebuild, up to once a minute; (5) the OS killing the process (no battery-optimisation exemption) and `coreGone` ending the session on a second death within 5 minutes; (6) hev's 300 s idle cut (KI-043) and its stop (KI-036). Nothing verifies a rebuild (`selfCheck` only logs).

## Tasks

### Desktop
- **H1 ★★★ `hardReconnect(reason, {byHand})`**, one function for `vpn:reconnect`, `runRecovery`, `onConnectionDrop` and settings apply. Order: end the pending recovery (A1's helper; by hand also `recoverGen++`, `recovering = false`, restart netWatcher) → block → the existing teardown (guard held) → fresh lookups → `doConnect` → hello cut re-asked → verify → lift. Staleness: the existing gates plus one `hardGen`. Tests: a harness read through `tests/hostSource.js` (ordering, a hung recovery cleared, the gates).
- **H2 ★★★★ a block the core can work under** (owner decision D2): replace the blanket rule during a rebuild by the complement of {entry addresses, DoH addresses} (`rangeComplement`, `winStrictApplyScript` exist: `leakGuard.js:1089-1090`), so lookups and the verify probe work while everything else is blocked. Fallback: blanket block, lift once the TUN is up, then verify. Tests: pure range tests; device: elevated Windows, and whether `netsh` takes the list [A].
- **H3 ★★ stall recovery** on the desktop and the non-router service: `routeWatch`'s second miss hands to recovery as `tunnel-stalled`, with the router's rebuild gap and the drop budget — reconcile with TWIN-15, no third policy.
- **H4 ★★ failure path:** the block and the guard stay; `reconnect-failed` shows the existing banner with Retry and Unblock; `releaseGuardAfterFailedConnect` is skipped while a hard reconnect holds a block.

### Router
- **R-H1 ★★★ a transient block:** with the kill switch not armed, arm the nft table for the rebuild only (`arm({persist: false})`, no boot snippet), disarm after verify. Tests: `killSwitchOpenwrt.test.js`, the gateway fakes.
- **R-H2 ★★ verify after a rebuild** with `probeTunnel` in `reapplyByHand` and `runRecovery`; a miss goes to `handToRecovery`; a Reconnect by hand resets `tunnelWatchRebuiltAt`.
- **R-H3 ★★★ router-origin DNS during the gap** (owner decision D4): an output-hook rule for dnsmasq's upstream port 53 in the kill-switch table. Needs a device or QEMU check before any code (the router's own NTP and opkg lookups).

### Android
- **A-H1 ★★★ a connect by hand onto a live or held session fails like a rebuild:** `fail` keeps the TUN held, shows the error and a Stop action; a `prepare` failure no longer calls `stopOlder` on a live session. Pure step function beside `RebuildRetry`.
- **A-H2 ★** Reconnect enabled in ERROR with a held TUN.
- **A-H3 ★★★ plan-aware stall watch:** pure `StallWatch.watches(plan)` mirroring `deadRouteNotice`; DEAD needs one failed probe; the probe timeout scales below 1 MB a tick.
- **A-H4 ★★ verify after a rebuild** with R12's `askTwice`; a miss counts as a failed attempt, TUN held.
- **A-H5 ★★ group reloads:** a longer quiet period, or batching.

## Owner decisions

All six were accepted by the owner on 2026-12-03, as proposed.

| ID | Question | Decision |
|---|---|---|
| D1 | Block traffic during a Reconnect and an automatic recovery even when the kill-switch setting is off? (Windows needs admin; the packaged build has it) | **Yes** |
| D2 | Windows: scoped block (only the VPN servers and DoH reachable while blocked), or blanket block with verify after lift? | **Scoped**; the blanket block with verify after lift where `netsh` refuses the list |
| D3 | After a failed hard reconnect, the block stays until the user acts (Retry / Unblock), on all three platforms? | **Yes** |
| D4 | Router: block the router's own DNS during the gap? | **Yes, once a QEMU or device run shows the router's own NTP and opkg still work**; not before |
| D5 | Android: a failed Reconnect by hand keeps the phone without internet (held TUN, Stop in the notification) instead of going direct? | **Yes** |
| D6 | Desktop stall rebuild limits: the router's (two misses, one rebuild per 10 minutes)? | **Yes**, through one policy shared with the service (TWIN-15) |

## Could not be determined from the code

Which of stale entry addresses or the stuck recovery lock is the owner's Windows case: the app log at the moment a Reconnect fails would say (look for "does not resolve right now — using", or a recovery that never logs its end). Whether the sing-box/wintun stop leaves adapter or route residue. What `ensureCertPins` and the mux probe do under an armed block. Android: Doze's effect on the core's sockets, OEM process kills, real frequencies of causes 2, 3 and 5, and whether the `establish()` hand-over is gap-free on every version. Router: the dnsmasq leak and the real gap on hardware. `netsh` limits for a long `remoteip` list.
