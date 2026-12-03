# Audit 07 — build, CI, release and package size — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** Make a release impossible to publish half-built or untested, cut what CI downloads and runs for nothing, and shrink what each platform's package carries.

**Architecture:** Three groups. (1) Release safety: one publish job behind the tests, an APK content gate, timeouts, least privilege. (2) CI cost: concurrency, path filters, a split Android job, a cache for core downloads. (3) Size: per-platform `extraResources`, an Android ABI split, R8, and what the headless installer copies.

**Tech stack:** GitHub Actions, electron-builder 24, Gradle 8.7 / AGP 8.5.2, `node --test`. Branch `feature/audit-07-build-ci` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). Sizes come from `git ls-tree -r -l HEAD` (25,829,134 bytes in 710 files) unless marked [A]. **Nothing was built and no job was timed**; the only timing in the repo is the `test` job comment (59–132 s, `test.yml:14-16`).

## Global constraints for this plan

- Many tests read the workflow files and `package.json` as text. Each task names the tests that pin the lines it changes: edit them in the same commit, never loosen one to make a change pass without saying so.
- Before any change to `package.json` `build`, and after it, run `release.yml` by `workflow_dispatch` (it builds without publishing, `release.yml:18`) and compare the artifact list and sizes.
- KI-005, KI-008, KI-010, KI-015, KI-017, KI-020–KI-024, KI-048 are known. B12 is the concrete gate for KI-020 / KI-021.
- D-031: no per-ABI `versionCode` offsets. D-026: a `v*` tag triggers the release.
- A workflow change is verified by a run, not by reading. Say in the commit which run proved it.

Parallel batches: **{B1, B2, B10, B18}** (trivial, different lines) · **{B4, B6, B11}** · then **B3 → B12 → B13** (same jobs of `release.yml`, in order) · **B7 → B8 → B9** (same jobs of `test.yml`, in order) · size tasks **B16a → B16b → B16c** after B3.

---

## Release safety

### Task B3 (BLD-3): one publish job, behind the tests · ★★★ · KI-065

- **Evidence [V-audit]:** `test.yml:6-7` filters on `branches`, so a tag never triggers the tests. No job in `release.yml` has `needs`. Publish steps sit in four places: `release.yml:117` (×3 matrix legs), `:246`, `:339`, `:396`. `:113` `if-no-files-found: ignore` and `:131` `fail_on_unmatched_files: false`.
- **Why:** `git push origin main v1.48.0` publishes while the tests are still running; one failed leg leaves a public "latest" release missing a platform.
- **Change:** build jobs only `upload-artifact`; one `publish` job with `needs: [build, android, openwrt]` downloads everything and publishes once; gate it on the tests (`workflow_call` on `test.yml`, or a required check on the tagged SHA).
- **Tests to edit:** `tests/releaseWorkflow.test.js:219-231` (the openwrt job must contain `softprops/action-gh-release@v2` and `fail_on_unmatched_files: true`), `:401-405` and `:509-513` (the step named `Publish APK to GitHub Release` must follow the verify steps), `:84-88` (Checksums keeps `continue-on-error: true`); `tests/site.test.js:163` needs the workflow name `Build & Release`.

### Task B12 (BLD-12): fail a release whose APK lacks its tunnel · ★★★ · closes KI-020, narrows KI-021

- **Evidence [V-audit]:** `release.yml:177` `continue-on-error: true` on the hev build; `:241` `… | tee build-log.txt || true`; soft failures in `android/scripts/fetch-libs.sh:41-48, 84-86, 121-123, 149-154`.
- **Change:** a step after "Collect APK" (`release.yml:258`) and before the certificate check (`:295`): `unzip -Z1` the APK and, on a tag, exit 1 unless it lists `lib/{arm64-v8a,armeabi-v7a}/libhev-socks5-tunnel.so`, `lib/arm64-v8a/libsingbox.so`, `lib/arm64-v8a/libxraypattn.so`, `assets/geoip.dat`, `assets/geosite.dat`, and the libv2ray library (take its name from `unzip -Z1 app/libs/libv2ray.aar 'jni/*'`; the name was not read [A]). Add `STRICT=1` to `fetch-libs.sh`, set only in `release.yml`. Record the hev commit SHA beside `HEV_TAG` (`:182`) and check `git rev-parse HEAD`.
- **Keep:** the debug-fallback wording and step order pinned by `tests/releaseWorkflow.test.js:186-202, 379-386, 401-405`. Test the new script with an aapt2-style stand-in, as `:441-464` does.

### Task B2 (BLD-2): timeouts everywhere · ★

- **Evidence [V-audit]:** job-level `timeout-minutes` exists only at `test.yml:19, 281, 318, 365, 490`. `cores` (`:33`), `tun-dns` (`:229`) and `android` (`:409`) have none; `release.yml` and `native-macos.yml` contain none at all. A hang costs up to six hours, as on 2026-11-10 (KI-045).
- **Change:** a job timeout on each (pick values after reading a few runs [A]). Add `--test-timeout=<ms>` to the `test` script in `package.json:13`, placed **before** `--require`: `tests/noNetwork.test.js:20` pins the `--require … --test "tests/*.test.js"` substring.

### Task B13 (BLD-13): least privilege in the signing job · ★★★★ · Fable implements

- **Evidence [V-audit]:** `release.yml:20-21` `permissions: contents: write` for every job; the default checkout keeps that token in `.git/config` while `npm install` (`:61`), a cloned repository's `ndk-build` (`:186-188`) and Gradle run. `nttld/setup-ndk@v1` (`:167`) and `android-actions/setup-android@v3` (`:150`) run in the job that later receives the keystore (`:201-205`), by mutable tag.
- **Change:** `persist-credentials: false`; `contents: read` on build jobs and `write` only on B3's publish job; pin third-party actions to commit SHAs. `tests/releaseWorkflow.test.js:228` pins the literal `@v2` and needs an edit.

### Task B11 (BLD-11): build logs out of the public release; a checksum for the APK · ★

- **Evidence [V-audit]:** `release.yml:243-256` publishes `android/build-log.txt` and `android/hev-build.txt` with `if: always()`; `tests/site.test.js:23` lists both among a release's assets. The android job has no `SHA256SUMS` step.
- **Change:** upload the logs with `actions/upload-artifact@v4`; add `sha256sum IRNetFree-*.apk > SHA256SUMS-android.txt` and publish it; update the asset list in `tests/site.test.js:22-27`.

### Task B10 (BLD-10): the syntax guard must cover `src/preload` · ★

- **Evidence [V-audit]:** `tests/syntax.test.js:20` `const DIRS = ['src/main', 'src/renderer', 'src/server', 'src/modules', 'scripts', 'openwrt', 'relay', 'site'];` — `src/preload/preload.js` (the IPC bridge) is only regex-read by tests. A syntax error there is the same dead UI as the release D-027 records.
- **Change:** add `'src/preload'` to `DIRS` and to the `must` list.

---

## CI cost

### Task B1 (BLD-1): cancel superseded runs · ★

- **Evidence [V-audit]:** `test.yml:5-8` `push: branches: ['**']` plus `pull_request:`; no `concurrency` key. One push starts 13 job runs; a same-repository PR push starts 26; superseded pushes run to the end.
- **Change:** `concurrency: { group: tests-${{ github.event.pull_request.number || github.ref }}, cancel-in-progress: ${{ github.ref != 'refs/heads/main' }} }`; narrow `push` to `main` if pull requests are used. No test pins the triggers.

### Task B7 (BLD-7): split the Android CI job · ★★

- **Evidence [V-audit]:** `test.yml:440` `bash scripts/fetch-libs.sh`; `:449` `gradle --no-daemon assembleDebug assembleRelease`; `:458` a second invocation, `gradle --no-daemon testDebugUnitTest`. Every push fetches five assets (the aar, sing-box about 58 MB and PattN about 40 MB per `fetch-libs.sh:70,105`, two geo files) and packs them into two APKs; the unit tests need none of them (`android/app/build.gradle.kts:149-150` adds the aar only when present) and report last.
- **Change:** job `android-unit` (no `fetch-libs`, tests only: the fast compile gate plans 04–06 wait on) and job `android-apk` (`fetch-libs`, `assembleRelease`, the version-code check). Drop `assembleDebug` or run it weekly.
- **Pinned:** `tests/releaseWorkflow.test.js:151-169` (a `setup-android` step with `packages:` in `test.yml`) and `:516` (the exact `check-version-code.sh` line).

### Task B8 (BLD-8): path filters · ★★

- **Evidence [V-audit]:** `test.yml` has no `paths` and no job `if:` on changed files: a docs-only commit runs all 13 jobs.
- **Change:** keep the jobs in `test.yml` (tests find them there by name: `tests/validateConfigs.test.js:313`, `multiWanProbe.test.js:47`, `lanUsersProbes.test.js:22-30`, `sniSpoof.test.js:282`, `releaseWorkflow.test.js:304-320`). Add a `changes` job that sets outputs from `git diff --name-only`. Android: `android/**`, `tests/fixtures/**` (the Kotlin tests read `../../tests/fixtures/…`), `package.json`, the workflow. Probe jobs: `src/**`, `scripts/**`. OpenWrt: `src/**`, `openwrt/**`, `assets/**`, `package.json`. `test`: always.

### Task B9 (BLD-9): one core-fetch block, cached, with its literals tested · ★★

- **Evidence [V-audit]:** the fetch block is pasted five times (`test.yml:47-60, 250-260, 288-295, 325-335, 376-389`): 17 release-asset downloads per push, no `actions/cache` in any workflow. The sing-box matrix is a literal at `:243` and `:369` (`['1.13.14', '1.14.3']`) and `:396` (`if: ${{ matrix.singbox == '1.14.3' && !cancelled() }}`); if the matrix is bumped and `:396` forgotten, `probe-lan-shape.js` silently stops running.
- **Change:** a test that the matrices contain `SUGGESTED['sing-box']` and that the `:396` literal is in the matrix; `actions/cache@v4` keyed on `hashFiles('src/main/coreVersions.js')` and the matrix value, with `if: cache-hit != 'true'` on the fetch; the same for the OpenWrt image (`test.yml:512`, which has no `--retry`) and the QEMU apt install (`:501`).
- **Do not** move the fetch text into a composite action without editing `validateConfigs.test.js:320-327`, `multiWanProbe.test.js:54-56`, `sniSpoof.test.js:283`, `coreVersions.test.js:56`.

### Task B15 (BLD-15): exercise packaging before a tag · ★

- **Evidence [V-audit]:** electron-builder runs only at `release.yml:32-36` and `native-macos.yml:50`. `native-macos.yml:33-34` runs `npm ci` then `npm test` on two macOS legs, repeating `test.yml`'s macOS leg. `release.yml:61` runs `npm install`, not `npm ci`. No `cache: npm` anywhere.
- **Change:** drop `native-macos.yml:34`; add `cache: npm`; `npm ci` in the release; a `push: [main]` trigger on packaging files for a no-publish packaging run.

### Task B17 (BLD-17): shared test helpers · ★★

- **Evidence [V-audit, counted by script]:** `function fnSource` is defined in 13 test files with 4 distinct bodies; `fakeEl` in 8 files with 7 bodies; `harness` in 17; `constSource` in 9; `sleep` in 9. The shared `tests/renderCheck.js` is used by 5 files.
- **Change:** this is the same work as plan 01 step 0 (`tests/hostSource.js`) and plan 03 task U12 (`tests/rendererSource.js`); add `tests/fakeDom.js` and migrate file by file.
- **Speed is fine as it is:** one process per file, default parallelism. There are 21 fixed waits of 500 ms or more, 8.5 s of them in `tests/serviceGateway.test.js` (`:349, 581, 603, 721, 752, 779, 1004`); `mock.timers` is used in 2 files.

---

## Package size

### Task B4 (BLD-4): macOS and Linux packages must not carry the Windows TUN binaries · ★★

- **Evidence [V-audit]:** `package.json:52-60` — a top-level `extraResources` `{ "from": "bin", "to": "bin", "filter": ["**/*"] }`; `build.mac` and `build.linux` have no override. `bin/tun2socks.exe` (10,568,192 B) and `bin/wintun.dll` (427,552 B) are 11.0 MB uncompressed in each of six non-Windows artifacts (dmg ×2, zip ×2, AppImage, deb).
- **Change:** move the entry to `build.win.extraResources`. `bundledBinDir()` (`src/main/main.js:334-338`) falls back when the folder is absent and `scanAssets` uses `existsSync` (`src/main/assets.js:17`); runtime tolerance on macOS and Linux is still an assumption until a packaged run. No test pins `extraResources`. Verify with a `workflow_dispatch` run and `scripts/verify-mac-native.js`.

### Task B16a (WIN-16): what the Windows installer bundles · ★

- **Evidence [V-audit]:** `package.json:47-50` `"files": ["src/**/*", "assets/**/*", "!**/*.map"]`; no `electronLanguages`, no `compression`. `src/server` (about 420 KB; no desktop file requires it) and `assets/icon.icns` go into every installer; `bin/xray_no_window.ps1` and `.vbs` are referenced nowhere in the repository; every Chromium locale pack is kept. NSIS and portable are both built for x64 (`package.json:61-78`), so every release uploads two full-size executables.
- **Change:** `"!src/server/**"` for the win and mac targets; drop the two helper scripts; `electronLanguages: ["en-US", "fa"]`.
- **Keep:** `tests/flagFont.test.js:88-89` (`'src/**/*'` present; no pattern matching `woff2|!.*vendor`), `deepLink.test.js:118`, `site.test.js:121-122`, and the asset-name regexes at `src/main/appUpdate.js:18-20`. Then one packaged-build smoke run on Windows.

### Task B16b (AVPN-8): per-ABI APKs · ★★★ · **owner decision OQ-25**

- **Evidence [V]:** `android/app/build.gradle.kts:55` `ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }` and no `splits` block anywhere in the file. The sing-box (about 58 MB raw) and PattN (about 40 MB raw) binaries are arm64-only (`android/scripts/fetch-libs.sh:70, :95, :105, :133` [V-audit]), yet they ship to every device: a v7a or x86_64 phone downloads about 98 MB it can never execute.
- **Change:** `splits { abi { isEnable = true; include(…); isUniversalApk = true } }`. The same change must touch `release.yml:267-277` (`head -n1`, single `out=`) and the single-file checks at `:305`, `:328`; `test.yml:456` (pinned verbatim by `tests/releaseWorkflow.test.js:516`); `tests/site.test.js:22-27`; `core/UpdateCheck.kt:45` (it takes the first `.apk` asset: choose by `Build.SUPPORTED_ABIS`, test in `core/UpdateCheckTest.kt`); `android/scripts/check-version-code.sh`. Keep a universal `IRNetFree-<ver>.apk` for clients already installed (their updater looks for one file).
- **Cheaper first step (★):** drop `x86_64` from the release only (`build.gradle.kts:55`, `release.yml:188,190`).
- **Owner decision OQ-25:** which APKs to publish, and what the website's download button points at.

### Task B16c (AVPN-9, AVPN-16): icons, R8, baseline profile · ★★ · adds detail to KI-022

- **Evidence [V]:** `build.gradle.kts:71` `isMinifyEnabled = false`; `:126` `implementation("androidx.compose.material:material-icons-extended")`; no `isShrinkResources`. A grep finds 32 distinct `Icons.*` references [V-audit]. `proguard-rules.pro` keeps `libv2ray`, `go` and `vpn.**` but has no `hev.htproxy` rule [V-audit]. `android/app/src/main/baseline-prof.txt` is one wildcard line for `ui/**` only (`HSPLcom/irnetfree/vpn/ui/**;->**(**)**`) [V-audit].
- **Change, lowest risk first:** (a) replace icons-extended with icons-core plus the missing vectors copied locally; (b) later enable R8 and add `-keep class hev.htproxy.** { *; }` — libv2ray is called by reflection (KI-037), so a release APK must run on a device before this ships; (c) widen the baseline profile to `Lcom/irnetfree/vpn/**;` or generate a real one; check whether `profileinstaller` is on the classpath (not checked).

### Task B5 (BLD-5): the headless installer must install a release, and only what runs · ★★ · KI-066

- **Evidence [V-audit]:** `install.sh:20` `BRANCH="main"`; `:76` `TARURL="https://codeload.github.com/${REPO}/tar.gz/refs/heads/${BRANCH}"`; `:82` `cp -a "$SRCDIR/." "$APP/"`.
- **Why:** a Linux server gets 25.8 MB in 710 files, of which the runtime needs about 4.2 MB (`src`, `assets`, `package.json`, one script). It also gets unreleased code under a released version number, while the router installer uses `releases/latest` (`openwrt/install.sh:48`).
- **Change:** a job like `openwrt` that packs `irnetfree-headless-<ver>.tar.gz` plus a checksum, and `install.sh` fetches `releases/latest/download/…`. Interim ★ step: extract only `*/src/*`, `*/assets/*`, `*/package.json`, `*/scripts/download-xray.js`. No test reads the root `install.sh`: add one.

### Task B6 (BLD-6): `scripts/download-xray.js` installs an x86-64 core on 32-bit ARM · ★★ · KI-067

- **Evidence [V-audit]:** `scripts/download-xray.js:51` `return arch === 'arm64' ? 'Xray-linux-arm64-v8a.zip' : 'Xray-linux-64.zip';` while `install.sh:47` accepts `armv7l`. `:17` uses the rate-limited `api.github.com/…/releases/latest`. It ignores `SUGGESTED` / `defaultRelease` (`src/main/downloader.js:395`) and the architecture map (`downloader.js:295-299`), and has no test.
- **Change:** make it a thin wrapper over `Downloader`; a unit test for the architecture mapping. KI-005 (no checksum) applies to it too.

### Task B14 (BLD-14): binaries in git · ★★★ · **owner decision OQ-26**

- **Evidence [V-audit]:** `.gitignore:5-7` keeps `tun2socks.exe` and `wintun.dll` tracked: 11.0 of 25.8 MB at HEAD (42.6 %). A full clone took many minutes on the owner's connection on 2026-11-27; a blob-less shallow clone took seconds [V, seen in this audit]. The history's size breakdown was not read (shallow clone).
- **Options:** (a) fetch at build with a pinned SHA-256, as `scripts/build-mac-native.js:11-17,47` already does for sing-box: no new dependency, the first `dist:win` needs the network, and history shrinks only with a rewrite and force-push; (b) Git LFS: a fast clone, but contributors and CI need the LFS client, there is a quota, and it still needs a rewrite; (c) document `git clone --filter=blob:none` in the README: free.
- **Recommendation [R]:** (c) now, (a) when the owner agrees. **Never rewrite history without the owner's explicit yes.**
- **Is `tun2socks.exe` still needed?** It is the only TUN backend present before any download (`src/main/main.js:380-386`), but Xray is not bundled either, so a fresh install downloads anyway, and the downloader can fetch tun2socks (`src/main/downloader.js:697-715`). `wintun.dll` must stay: the sing-box TUN needs it (`src/main/assets.js:26`). Ties to OQ-19.

### Task B18 (BLD-18): ignore gaps and unguarded generated files · ★

- **Evidence [V-audit]:** `.gitignore` has no `.superpowers/` (KI-019 says it is ignored; only `.dockerignore:15` names it), no `.env`, `.idea/`, `.vscode/`, no `bin/tun2socks` (the non-Windows name, `src/main/downloader.js:713`); `*.keystore` and `*.jks` are ignored only under `android/`. `assets/icon.{png,ico,icns}` and `tray.png` are committed and also regenerated at `release.yml:63-64` with no freshness test (`ServerFieldsTable.kt` has one: `tests/serverFieldsAndroid.test.js:12-14`).
- **Change:** add the ignore lines at the repository root; either drop the release step or stop committing the icons.

---

## Where a version number is written [V-audit]

| What | Where | Guard today |
|---|---|---|
| App version | `package.json:3`; `package-lock.json:3,9`; `android/app/build.gradle.kts:26` | Gradle vs `package.json`: `tests/releaseWorkflow.test.js:435-439`. Lock: none (the tag rewrites it in CI) |
| App version in docs | `docs/MASTER_CONTEXT.md:25`, `docs/CHANGELOG.md`, `docs/releases/v<ver>.md` | none |
| Xray | `src/main/coreVersions.js:73`; `android/scripts/fetch-libs.sh:38`; hop `26.3.27` at `test.yml:82` | CI reads the table (`coreVersions.test.js:56`). Android pin: none |
| Xray-PattN | `coreVersions.js`; `fetch-libs.sh:131` | Android pin: none |
| sing-box | `coreVersions.js` (`1.14.3`); `test.yml:243, 369, 396`; `fetch-libs.sh:93` (`v1.13.14`, KI-008); `scripts/build-mac-native.js:11,15-16` | table value and mac pin tested; matrices and Android: none |
| Geo data | `fetch-libs.sh:145` (pinned `GEO_TAG` 202609152354 [V]); desktop `releases/latest` (`src/main/downloader.js:32`) | none |
| hev / NDK | `release.yml:182` (2.16.0), `:169` (r27c) | none |
| Gradle / AGP / Kotlin / Compose | `test.yml:438`, `release.yml:164`, `gradle-wrapper.properties:3`; `android/build.gradle.kts:3-4` (8.5.2, 1.9.24); `app/build.gradle.kts:86` (compiler 1.5.14, tracks Kotlin by hand), `:117` (BOM 2024.06.00) | none |
| Node | `test.yml` ×7 (22); `release.yml:45,361` (20); `install.sh:61` (v20.17.0) | none (KI-024) |

**Task B19 [R] · ★:** `tests/fixtures/pins.json` (Xray, PattN, sing-box, geo) asserted against `coreVersions.js` in a Node test and against the `fetch-libs.sh` text, so KI-008 becomes a failing or an explicitly waived test. It is shared with plan 06.

## CI job table [V-audit]

| Workflow / job | Runner × matrix | Job timeout | Downloads per run | Cache |
|---|---|---|---|---|
| test / `test` | ubuntu, windows, macos | 15 | none | — |
| test / `cores` | ubuntu | none | Xray, PattN, sing-box, hop Xray | none |
| test / `tun-dns` | ubuntu × 2 sing-box | none | Xray, sing-box | none |
| test / `sni-spoof` | ubuntu | 6 | sing-box | none |
| test / `multiwan` | ubuntu | 10 | Xray, PattN | none |
| test / `lan-users` | ubuntu × 2 sing-box | 30 | Xray, PattN, sing-box | none |
| test / `android` | ubuntu | none | JDK, SDK, Gradle 8.7, 5 `fetch-libs` assets | setup defaults only |
| test / `openwrt` | ubuntu × 2 releases | 40 | apt `qemu-system-arm`, OpenWrt initramfs | none |
| release / `build` | windows, macos, ubuntu | none | `npm install`, Electron per arch, mac sing-box ×2 | none |
| release / `android` | ubuntu | none | as test/android, plus NDK r27c and the hev clone | setup-gradle default |
| release / `openwrt` | ubuntu | none | none | — |
| native-macos / `package` | macos × 2 arch (PR only) | none | `npm ci`, Electron, sing-box | none |

## Checked and found fine [V-audit]

`npm test` needs no install or network. `ServerFieldsTable.kt` has a freshness test. The versionCode rule, the certificate pin and the all-or-none keystore check are run for real by tests. `scripts/build-mac-native.js` pins sing-box by SHA-256. A missing ipk fails its job. `pages.yml` has triggers, a concurrency group and a success gate. Desktop installers bundle no core.

## Not covered by the audit

Real job durations and artifact sizes (nothing was built; the only APK numbers in the repository are 70.1 → 89.9 → 102.7 MB in `docs/releases/v1.8.0.md`–`v1.9.2.md`); the git history size breakdown; `openwrt/ci/guest-smoke.sh`; probe script internals; `scripts/build-site.js`; `package-lock.json` below the top level; the version of the committed `wintun.dll` against the `0.14.1` in `downloader.js:34`.
