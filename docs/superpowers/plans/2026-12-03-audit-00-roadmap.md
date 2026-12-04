# Audit of 2026-12-03 — optimization and drift, Android and Windows — roadmap for the seven plans

Base: `main` at v1.47.5 (`c04e45b`). Seven plans, one per area, each self-contained so a fresh session on any model can execute it without the conversation that produced it:

| # | Plan file | Theme | Tasks |
|---|---|---|---|
| 01 | [2026-12-03-audit-01-two-hosts.md](2026-12-03-audit-01-two-hosts.md) | `main.js` and `service.js` have drifted: 14 behaviour fixes, then an 11-step extraction into `src/main/host/` (KI-001) | A1–A14, steps 0–11 |
| 02 | [2026-12-03-audit-02-windows-connect.md](2026-12-03-audit-02-windows-connect.md) | Windows: what a Connect, Disconnect and Reconnect spawn and wait for; main-process timers and disk writes | W0–W19 |
| 03 | [2026-12-03-audit-03-renderer.md](2026-12-03-audit-03-renderer.md) | The shared renderer: whole-list rebuilds, hidden-page polls, router page weight, the `app.js` split (KI-003) | U1–U17, C1–C8 |
| 04 | [2026-12-03-audit-04-android-runtime.md](2026-12-03-audit-04-android-runtime.md) | Android `vpn/` and `core/`: fixed sleeps, races, quadratic store and merge work, the `XrayVpnService.kt` split | R1–R18, C1–C15 |
| 05 | [2026-12-03-audit-05-android-ui.md](2026-12-03-audit-05-android-ui.md) | Android Compose: recomposition, main-thread saves, state held in copies, the `MainActivity.kt` split (KI-003) | A1–A17, 13 split steps |
| 06 | [2026-12-03-audit-06-parity.md](2026-12-03-audit-06-parity.md) | The same input giving different servers or configs on phone and PC; shared fixtures (KI-002) | F1–F6, O1–O16, S1, G1, I1–I16 |
| 07 | [2026-12-03-audit-07-build-ci.md](2026-12-03-audit-07-build-ci.md) | Release safety, CI cost, package size | B1–B19 |

خلاصهٔ فارسی: این هفت فایل نتیجهٔ یک بازبینیِ فقط‌خواندنی از کل کد در نسخهٔ v1.47.5 است، با دو هدف: «کجا می‌شود سریع‌تر و سبک‌تر شد» و «کجا چیزها قاطی شده‌اند» (کد تکراری، رفتار متفاوت بین ویندوز و اندروید و سرویسِ روتر، فایل‌های خیلی بزرگ). هر فایل تسک‌های کوچک دارد با شاهد (فایل و خط)، تغییرِ پیشنهادی، تست و درجهٔ سختی. هیچ‌چیز اجرا یا اندازه‌گیری نشده: هر عددِ «چقدر سریع‌تر می‌شود» فرض است تا وقتی روی دستگاه واقعی اندازه گرفته شود. ترتیب پیشنهادی: اول موج ۰ (زیرساخت تست و CI)، بعد موج ۱ (باگ‌های رفتاری)، بعد موج ۲ (سرعت)، و در آخر شکستن فایل‌های بزرگ. تصمیم‌هایی که فقط با خودِ شماست در بخش «Owner decisions» آمده (OQ-21 تا OQ-31).

## Phases, as the owner approved them (2026-12-03)

The work is done in ten phases, one after the other. **Each phase starts only when the owner approves it.** Each ends merged into `main` and tagged as a **pre-release** of 1.48.0 (`v1.48.0-beta.N`): the release workflow builds and publishes it, but the in-app updaters, the router installer, the headless installer and the website all read `releases/latest`, which never names a pre-release, so no user receives it unless they download it on purpose. Only after phase 10 is `v1.48.0` tagged as the release. The owner decides each phase's open questions (the table below) when approving that phase.

| Phase | Pre-release | Theme | Tasks | Status |
|---|---|---|---|---|
| 1 | v1.48.0-beta.1 | Release safety, CI, test foundations (no change in app behaviour) | 07 B1, B2, B3, B5 (interim: install the latest release), B7, B8, B10, B11, B12, B13, B18; 01 step 0; 03 U12, U14; 04 C6; 06 F4; 02 W0. Also: `main`'s CI, red since v1.47.5, made green | **done** (published 2026-12-03) |
| 2 | beta.2 | Android: behaviour that is wrong today | 06 O1, I4, O2, O3, O6, O7, O9, I2, S1; 05 A1; 04 R4, C5, C11; 06 F1–F3 | **done** |
| 3 | beta.3 | Desktop and router service: behaviour that is wrong today | 01 A1–A14; 06 O5, I7, I3, I5; 07 B5 (rest), B6 | **done** |
| 3R | beta.4 | Reconnect without leaks (owner's report of 2026-12-03): one hard reconnect per platform, block during the gap, verify, fewer Android drops | [2026-12-03-reconnect-without-leaks.md](2026-12-03-reconnect-without-leaks.md) | **done** |
| 4 | beta.5 | Windows connect speed | 02 W1–W19 | **done** |
| 5 | beta.6 | Renderer and router web UI speed | 03 U1–U11, U15–U17 | **done** |
| 6 | beta.7 | Android runtime and core speed | 04 R1–R18, C1–C4, C8, C9, C12–C14 | **done** (R5 in part, KI-091) |
| 7 | beta.10 | Android UI, and the smaller parity items | 05 A2–A17; 06 O8, O10–O16, I1, I6, I8–I16, G1 | **done** (in part: KI-121 A-tasks, KI-122 O13, O14, I8, I10, KI-123 rests) |
| 8 | beta.8 | Desktop structure | 01 Part B; 03 Part C, U13 | **done** (Part B steps 1–4 of 11, KI-001; U13 half, KI-101) |
| 9 | beta.11 | Android structure | 04 `XrayVpnService.kt` split, C7, C10, R15; 05 `MainActivity.kt` split | **done** (in part: `XrayVpnService.kt` rest and R15, KI-130; C7, C10, KI-131) |
| 10 | beta.9 | Package size | 07 B4, B9, B14, B15, B16a–c, B17 | **done** (R8 stays off, KI-114) |

From 2026-12-04 phases 6 to 10 ran side by side (the owner: as many at once as can be), so each takes the next beta
number in the order it merges; `v1.48.0` is tagged after the last of them: phase 9 (beta.11), on 2026-12-04
([v1.48.0](../../releases/v1.48.0.md)). What the phases left is in the KI rows each names.

B9 (a cache for the cores CI downloads) moved from phase 1 to phase 10: the downloads come from GitHub's own CDN in seconds, and five tests pin the text of those steps.

## How the audit was done, and how far to trust it

Nine read-only passes over the repository on 2026-12-03, one per slice (Android UI, Android runtime, Android `core/`, desktop main process on Windows, renderer, `main.js` against `service.js`, Android against desktop on the input side, the same on the output side, build and CI). **Nothing was compiled, run, timed or tried on a device.** No Kotlin was compiled. No change was made to code.

Labels used in every plan:

| Label | Meaning |
|---|---|
| **[V]** | The cited lines were read by the audit pass **and** re-read by the session that wrote the plan |
| **[V-audit]** | Read by the audit pass only. Re-read the lines before changing them |
| **[A]** | Assumption: an effect, a timing or a size that follows from the code but was not observed. Each says what would confirm it |
| **[R]** | Recommendation |

About sixty of the claims carry [V], most of them on the wave 1 and wave 2 tasks; the label beside each piece of evidence says which kind it is. Line numbers are those of commit `c04e45b` and will move: find the function by name. A finding that turns out wrong is logged in `docs/KNOWN_ISSUES_AND_TECH_DEBT.md` as withdrawn, not silently dropped.

## Global constraints (all seven plans)

- **Docs:** follow `DOCUMENTATION_RULES.md`, Mode B: update only the docs a change affects, in the same change. Each fix that closes a KI row marks it "Fixed in vX.Y.Z" with what was run.
- **No runtime npm dependency** (D-001). CommonJS, `'use strict'`.
- **`npm test` stays offline, green and pristine** (`tests/noNetwork.preload.js`, D-027). `tests/syntax.test.js` parses every shipped JS file.
- **Two hosts:** a change to connect, reload, recovery or settings logic in `main.js` needs its twin in `service.js` in the same commit, until plan 01 Part B has moved that code (D-005, KI-001).
- **Android is CI-compiled only** (D-006): push and read the `android` job of `test.yml`. Never claim Kotlin works from reading it.
- **Off means byte-identical:** a config with the touched feature off does not change; a test pins it.
- **Refuse by name, in Persian and English, never degrade silently** (D-010).
- **Staleness gates:** every `await` on a connect, reload or recovery path keeps its gate.
- **Do not touch a developer's network:** no real TUN, firewall, route or proxy change from a test or a local run. Real-TUN probes are for CI namespaces.
- **Say what was run and what was not** in each release note; do not report a device behaviour as working unless it ran there.
- **Public repository:** no real hostnames, IP addresses, server or subscription names, keys or tokens in code, tests, fixtures, commits or docs.
- **Versions:** this round is 1.48.0, published as `v1.48.0-beta.1` … `beta.10` and then `v1.48.0` (see "Phases"). Keep `package.json`, `package-lock.json` and the `versionName` fallback in `android/app/build.gradle.kts` in step. Each tag adds `docs/releases/v<tag>.md` and one line in `docs/CHANGELOG.md`.
- **Commit or push only when the owner asks.** Work on the branch each plan names.

## Order

Tier legend, unchanged from `2026-09-02-model-assignment.md`: ★ mechanical · ★★ ordinary logic with tests · ★★★ protocol precision or touches the connect path · ★★★★ privileged system changes, leak-relevant, or unverifiable locally.

| Tier | Implementer | Spec review | Code-quality review |
|---|---|---|---|
| ★ / ★★ | Opus (Sonnet is fine for ★) | Opus | Opus |
| ★★★ | Opus | Opus | **Fable** (one pass, findings only) |
| ★★★★ | **Fable** | Opus | Fable |

### Wave 0 — enablers (no behaviour change; do first, they unblock everything else)

| Task | What | Why first |
|---|---|---|
| 07 B7 | Split the Android CI job into `android-unit` and `android-apk` | The unit job is the compile gate plans 04, 05 and 06 wait on; today it downloads about 100 MB first |
| 07 B1, B2, B10 | `concurrency`, timeouts, `src/preload` in the syntax guard | Three one-line safety nets |
| 01 step 0 | `tests/hostSource.js` | About 40 test files cut functions out of `main.js` as text; nothing can move until they share one reader |
| 03 U12, U14 | `tests/rendererSource.js`, `tests/bridgeParity.test.js` | 28 test files read `app.js` as text; the bridge test pins `preload.js` against `web-api.js` |
| 04 C6 | A `Prefs` seam and the first `StoreTest.kt` | 550 lines of store logic have no test; C2, C4, C5 change exactly that code |
| 06 F1–F4 | Golden-config, sing-box, engine and pins fixtures read by both sides | Every parity fix lands with a fixture case |
| 02 W0 | A timing log for the connect path | Every speed task needs a before and an after |

### Wave 1 — behaviour that is wrong today

| Task | Finding in one line | Tier |
|---|---|---|
| 06 O1 | Android sing-box engine resolves over plain UDP 53 where the desktop uses DoH | ★★★★ |
| 06 I4 | Android follows an https subscription redirect to http | ★★ |
| 05 A1 | A nameless subscription on Android is named after its URL, and names reach the shareable log | ★★ |
| 01 A1 | Desktop: a Connect by hand leaves a recovery retry armed, which then tears the new connection down | ★★★ |
| 01 A2 | Service: "connected" is reported when the core died while the tunnel was being built | ★★★ |
| 01 A4–A8 | Desktop state stuck on `connecting`; reload gates; error flashes in recovery; missing "needs Xray-PattN"; service Reconnect after a give-up | ★★ |
| 06 O2, O3 | Android engine choice: plaintext servers and masked dials can run on a core that cannot carry them | ★★★ |
| 06 O5, I7, I3 | Desktop: bad rule values and malformed links are accepted; "Auto" can pick a server whose real test failed | ★ / ★★ |
| 06 O6, O7, O9, I2 | Android: sing-box `http` Host, pool resolver, resolver through a base, JSON main outbound | ★★ / ★★★ |
| 04 R4 | Android: an overtaken connect still writes shared state | ★★★ |
| 07 B3, B12 | A tag publishes untested and piecemeal; an APK can ship without its tunnel (KI-020) | ★★★ |

### Wave 2 — speed, cheap first

| Area | Tasks |
|---|---|
| Windows connect | 02 W1, W2, W4, W13, W8, W11 → W6, W7, W10 → W3, W5, W9 |
| Renderer | 03 U1, U3, U5, U10, U2, U6 → U4, U8, U9, U7 |
| Android runtime | 04 R1, R2, R3, C3, C1 → R6, R7, C4, C2 |
| Android UI | 05 A5, A4, A3, A2 → A6, A7, A9, A10 |
| CI | 07 B8, B9, B15 |

### Wave 3 — structure (after waves 1 and 2 have merged for the files concerned)

01 Part B steps 1–11 · 03 Part C · 04 `XrayVpnService.kt` split, C7, C10 · 05 `MainActivity.kt` split · 07 B17.

### Wave 4 — packages

07 B4, B16a, B16b, B16c, B5, B6, B14, B18.

## Which plans can run side by side

| Lane | Owns these files | Plans and tasks |
|---|---|---|
| Hosts | `src/main/main.js`, `src/server/service.js` | 01 Part A, then 02's `connectOnce` lane (W13, W3, W5, W9), then 01 Part B. **One agent at a time** |
| Main-process modules | `src/main/*.js` other than `main.js` | 02 W1, W2, W4, W6, W7, W8, W10, W11, W12, W14, W15: one agent per module |
| Renderer | `src/renderer/*`, `src/server/server.js` (U6 only) | 03: one agent on `app.js`; U2 and U6 beside it |
| Android `vpn/` | `android/…/vpn/*`, `IRApp.kt` | 04 R-tasks |
| Android `core/` | `android/…/core/*` | 04 C-tasks and 06 Kotlin tasks: **one agent at a time** across both |
| Android `ui/` | `android/…/ui/*` | 05: one agent |
| Workflows | `.github/workflows/*`, `package.json` `build`, `android/app/build.gradle.kts` | 07: one agent per workflow file |

The three Android lanes share one compile gate (CI). Push them as separate branches so a red job names its lane.

## Owner decisions (logged as OQ-21 to OQ-31 in `docs/OPEN_QUESTIONS.md`)

| ID | Question | Blocks |
|---|---|---|
| OQ-21 | Headless service on a Linux host, auto-reconnect off, the core dies: disconnect (as the desktop does) or keep retrying because nobody is watching? | 01 A3 |
| OQ-22 | Android: deleting a server by hand silently shortens a chain. Make every path refuse by name instead? | 04 C5 |
| OQ-23 | Android: `Subscription.autoUpdate` is stored and never read, and the interval has no control. Wire them or drop them? Should the desktop back off after a failed refresh as Android does? | 04 C12, 06 I9 |
| OQ-24 | Android: every test uploads 800 KB per server. 200 KB, or skip the upload when the download failed? | 04 R17 |
| OQ-25 | Android: publish per-ABI APKs beside a universal one? What does the website's button download? | 07 B16b |
| OQ-26 | `tun2socks.exe` (10.5 MB) and `wintun.dll` in git: fetch at build with a pinned checksum, and is a history rewrite acceptable? | 07 B14 |
| OQ-27 | One subscription User-Agent for both clients: which? Panels answer differently per agent | 06 I1 |
| OQ-28 | Group health check: 10 s on the phone as on the desktop, or 30 s on purpose for battery? | 06 O8 |
| OQ-29 | Android's default advanced target `proxy` does not exist on the desktop. Keep as an alias, or migrate it away? | 06 S1, 04 C7 |
| OQ-30 | Geo data on the phone is pinned inside the APK and ages: bump per release, or add an in-app refresh? | 06 G1 |
| OQ-31 | Should Android resolve and pin the entry server's name through trusted DNS as the desktop does? | 06 O4 |

## New KI rows

KI-050 to KI-078 in `docs/KNOWN_ISSUES_AND_TECH_DEBT.md` list the findings that change behaviour a user can meet, one row each, pointing at their task here. The speed, size and structure findings stay in the plans (they are opportunities, not issues).

## What the audit did not cover

Each plan ends with its own list. Across all of them: anything on a real device or a real router; any timing or size measurement; macOS; the OpenWrt router modules beyond their call sites; `leakGuard.js` script generators; the WARP registration flow line by line; the git history's size breakdown (the audit ran on a shallow clone).
