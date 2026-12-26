Last verified: 2026-11-08
Scope: questions only the owner can answer, raised by reading the code and release notes at commit 3e5b74d. Ranked by consequence; the first ten are the most important.

# Open questions

Evidence is named in each row. The ranking itself is a **[R]** proposal.

## Top ten

| ID | Question | Why it matters | Evidence |
|---|---|---|---|
| OQ-1 | What is the bar for "done" on Android, the router and a real TUN, and who runs the owed checks? | Almost every round since v1.25 ships with device checks owed; without a bar, IMPLEMENTATION_STATUS stays Partial for nearly everything | `docs/releases/` "Owed" and "Not proven"; ROADMAP P0 |
| OQ-2 | Should core and geo downloads be verified, knowing a stricter check can block updates on filtered networks? | Binaries run elevated | KI-005; `downloader.js` |
| OQ-3 | Unify `main.js` and `service.js`, or keep the mirror as a deliberate cost? | Sets how every future feature is built | KI-001 |
| OQ-4 | SNI spoof on the router: build it, or take it off the router's list? | The router offers it and refuses at connect | KI-007 |
| OQ-5 | **Answered 2026-12-26:** Android's default cores go up with the desktop's; the APK has sing-box 1.14.11 since v1.51.0 (D-053). Was: Android's sing-box stays at 1.13.14 while the desktop suggests 1.14.9. Intentional? | Behaviour differs (`dns_mode`, spoof, hello cut) | KI-008; `fetch-libs.sh` |
| OQ-6 | Pinned TUIC/AnyTLS and pinned records Xray cannot run: keep refusing, or allow unverified with a warning? | v1.35.1 and v1.36.0 leave this to you | `docs/releases/v1.35.1.md`, `v1.36.0.md` |
| OQ-7 | How far is macOS supported, given nobody on the project has a Mac? Does `native-macos` ever become default? | Support promise vs. no way to test | `scripts/mac-selfcheck.sh` header; `tunSingbox.js` header; D-024 |
| OQ-8 | Can you test the hev 2.17+ upgrade on a phone? | Known fix for a stop that can spin, blocked only on a device | `docs/releases/v1.40.1.md`, `v1.44.1.md` |
| OQ-9 | Should the router's web UI stay plain HTTP on the LAN with a token in the URL? Is the LAN trusted? | Control of the gateway | KI-012 |
| OQ-10 | What is the threat model for plain JSON credentials, plain backups and Android `allowBackup`? | Decides whether to add encryption | KI-013, KI-014 |

## Others

| ID | Question | Evidence |
|---|---|---|
| OQ-11 | When TUN cannot start, should the connect refuse (as the comment says) or stay proxy-only (as the code does)? | KI-004 |
| OQ-12 | `package.json` says MIT. Do you want a root `LICENSE` file, and is MIT the intended licence? | KI-010 |
| OQ-13 | What is the policy for upgrading Electron and Android `targetSdk`? | KI-015, KI-022 |
| OQ-14 | Is Android distribution GitHub APK only, or is a store planned? | `release.yml`; `usesCleartextTraffic` |
| OQ-15 | Should the Windows hotspot get its sign-in page ("step 2")? It waited on your test | `docs/releases/v1.35.0.md` |
| OQ-16 | Reality on the sing-box engine: does it need to work, or stay unsupported? | KI-025 |
| OQ-17 | Should `probe-dns-leak.js` and `probe-wg-chain.js` join CI, or be retired? | KI-023 |
| OQ-18 | Is Linux desktop a supported target? It has no kill switch or adapter DNS guard | KI-026 |
| OQ-19 | When may the legacy chain and tun2socks go? | KI-018 |
| OQ-20 | Should sing-box configs honour routing modes, or is it acceptable that they do not? | KI-006 |

## Raised by the audit of 2026-12-03

Each blocks the task named. Index: [2026-12-03-audit-00-roadmap.md](superpowers/plans/2026-12-03-audit-00-roadmap.md).

| ID | Question | Evidence | Blocks |
|---|---|---|---|
| OQ-21 | **Answered 2026-12-03: like the desktop (disconnect and report); phase 3.** Headless service on a Linux host with auto-reconnect off, and the core dies: disconnect as the desktop does, or keep retrying because nobody is watching a window? | KI-052 | plan 01 A3 |
| OQ-22 | **Answered 2026-12-03: refuse by name, never shorten (D-034).** Android: deleting a server by hand silently shortens a chain it was in. Should every deletion path leave the id so the chain refuses by name? | KI-062 | plan 04 C5 |
| OQ-23 | **Answered 2026-12-04: wire it as on the desktop (D-038); phase 6 did Android (v1.48.0-beta.7), phase 7 the desktop half (plan 06 I9, v1.48.0-beta.10: the desktop and the router service wait out the interval after a failed refresh, by the same `due` rule and shared cases).** Each subscription's `autoUpdate` is a real switch `SubRefresh.due` honours; the interval stays 60 minutes with no new control; Android keeps its wait after a failed refresh; a missing value is on. Android: `Subscription.autoUpdate` is stored and never read, and the update interval has no control. Wire them, or drop them? Should the desktop back off after a failed refresh as Android does? | `core/Models.kt`, `subscription.js` | plan 04 C12, plan 06 I9 |
| OQ-24 | **Answered 2026-12-04: both (D-039); done in v1.48.0-beta.7.** 200 KB, and no upload when the download leg failed, shown as "not run". Android: every server test uploads 800 KB (`Diagnostics.uploadTest`). Make it 200 KB, or skip the upload when the download leg failed? | `net/Diagnostics.kt` | plan 04 R17 |
| OQ-25 | **Answered 2026-12-04: per-ABI APKs plus a universal one under its old name; the website's button takes arm64-v8a (D-042); phase 10.** Android: publish per-ABI APKs beside a universal one (sing-box and PattN are arm64-only yet ship to every device)? What should the website's button download? | `android/app/build.gradle.kts` `abiFilters`; `fetch-libs.sh` | plan 07 B16b |
| OQ-26 | **Answered 2026-12-04: fetch at build time with pinned SHA-256s, stop tracking the two files, and document `git clone --filter=blob:none` in the READMEs; no history rewrite (D-043); phase 10.** `tun2socks.exe` (10.5 MB) and `wintun.dll` are in git (42.6 % of the tree at HEAD). Fetch at build with a pinned checksum instead? Is a history rewrite acceptable? Ties to OQ-19 | `.gitignore`; `git ls-tree` | plan 07 B14 |
| OQ-27 | **Answered 2026-12-04: a User-Agent chosen per subscription, `v2rayNG/1.9.5` by default (D-044); done in v1.48.0-beta.10 (plan 06 I1).** One subscription User-Agent for both clients: which one? | KI-074 | plan 06 I1 |
| OQ-28 | **Answered 2026-12-04: a setting (10, 30 or 60 s); the defaults stay 30 s on the phone and 10 s on the desktop and the router (D-045); done in v1.48.0-beta.10 (plan 06 O8).** Group health check interval on Android: 10 s as on the desktop, or 30 s on purpose for battery? | `configBuilder.js` `GROUP_PROBE`; `core/ConfigBuilder.kt` `GROUP_PROBE_INTERVAL` | plan 06 O8 |
| OQ-29 | **Answered 2026-12-03: keep `proxy` as the first server, the same everywhere (D-035).** Android's default advanced target is the literal `proxy` (the first server); the desktop has no such target and defaults to none. Keep it as a documented alias, or migrate stored rules away from it? | KI-061 | plan 06 S1 |
| OQ-30 | **Answered 2026-12-04: bump the tag every release, held by a test of its age; no in-app updater (D-045); done in v1.48.0-beta.10 (plan 06 G1).** Geo data on the phone is pinned inside the APK (`GEO_TAG`) and has no updater, while the desktop refreshes weekly. Bump the tag per release, or add an in-app refresh? | `android/scripts/fetch-libs.sh` | plan 06 G1 |
| OQ-31 | Should Android resolve the entry server's name through trusted DNS and pin it in the config, as the desktop does? | `main.js` `withEntryHostIps`; no twin on Android | plan 06 O4 |
