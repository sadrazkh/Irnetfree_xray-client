Last verified: 2026-11-08
Scope: `package.json`, `install.sh`, `openwrt/`, `android/` build files, `relay/`, `.github/workflows/`, `scripts/`, at commit 3e5b74d. Commands are read from those files; none was run for this pass.

# Environment and setup

Labels: **[V]** Verified (evidence named), **[A]** Assumption, **[R]** Recommendation. Rows name their evidence and are [V] unless tagged otherwise. User-facing install steps live in [README.md](../README.md), [GUIDE.md](../GUIDE.md) and [docs/openwrt.md](openwrt.md).

## Toolchains

| Area | Needs | Evidence |
|---|---|---|
| Desktop dev | Node.js; Electron 31 (lockfile 31.7.7), electron-builder 24.13.3 | `package.json`, `package-lock.json` |
| Tests | Node 21 or newer (`node --test` with a glob). CI uses 22 | `README.en.md`; `test.yml` comment |
| Headless server | Node, then cores | `install.sh` |
| Router | OpenWrt 23.05 (node 18) or 24.10 (node 20); 25 and SNAPSHOT are refused | `openwrt/install.sh`, `build-ipk.js` `DEPENDS` |
| Android | JDK 17, Android SDK 34, Gradle 8.7, AGP 8.5.2, Kotlin 1.9.24, Compose BOM 2024.06.00. `minSdk` 26 | `android/app/build.gradle.kts`, `android/build.gradle.kts`, wrapper properties |
| Android release native build | NDK r27c, hev-socks5-tunnel 2.16.0 from source | `release.yml` |
| Relay | Node 20 or newer, or the Docker image (`node:22-alpine`) | `relay/server.js`, `relay/Dockerfile` |
| Native macOS | Xcode `swiftc` on macOS | `native-macos.yml` |

The Gradle wrapper script is not committed; use a local Gradle 8.7 (CI does) [V: `git ls-files android` has no `gradlew`]. `GUIDE.md` says to run `gradle wrapper` once first.

## Run

```bash
git clone --filter=blob:none https://github.com/sadrazkh/Irnetfree_xray-client.git   # skips old file contents (B14)
npm install            # dev dependencies only
npm run fetch-win-tun  # Windows only: tun2socks.exe and wintun.dll into ./bin, pinned SHA-256
npm run get-xray       # official core and geo data into ./bin
npm start              # Electron
npm run server         # headless, see flags below
```

`bin/` tracks only `LICENSE-tun2socks.txt` and `LICENSE-wintun.txt` (since v1.48.0-beta.9). `tun2socks.exe` (xjasonlyu/tun2socks v2.6.0) and `wintun.dll` (Wintun 0.14.1, amd64) are fetched by `scripts/fetch-win-tun.js` against pinned SHA-256s of the upstream archive and of the file, the bytes the repository carried until then (D-043); electron-builder runs it before packing Windows. Cores come from `npm run get-xray` or the app's Settings → Required files [V: `.gitignore`, `git ls-files bin`, `tests/winTun.test.js`].

Headless flags [V: `parseArgs` in `server.js`]: `--port` (6969), `--host` (loopback), `--token`, `--token-file`, `--data-dir`, `--no-auth`. A non-loopback bind without a token creates one. Linux one-liner flags: `install.sh` header (`--start`, `--service`, `--port`, `--host`, `--dir`).

Renderer only, no back end: `node scripts/serve-renderer.js` (also `.claude/launch.json`) [V].

## Test

| Command | What |
|---|---|
| `npm test` | All `tests/*.test.js` with `tests/noNetwork.preload.js`. Needs no core |
| `npm run validate` | Every config shape through `xray run -test`, each written for that core's version first (`coreCompat.adaptForCore`). Needs cores, or `IRNF_XRAY_EXE`. `IRNF_VALIDATE_ONLY=form-` runs only the outbound-form configs — what the `cores` job hands Xray 25.9.11, a core from before the flat form (D-049) |
| `npm run probe:wg`, `probe:wg-base`, `probe:masque`, `probe:warp-chain`, `probe:group`, `probe:domains` | Real-core probes |
| `node scripts/<other probe>.js` | Others in `scripts/`; a probe that starts an Xray core writes its config through `scripts/for-core.js` (the core's own version, as the app does); several need Linux, root and network namespaces with a guard variable such as `IRNF_TUN_PROBE=1` |
| `npm run selfcheck:mac` | macOS self-check for bug reports (`scripts/mac-selfcheck.sh`) |
| `gradle testDebugUnitTest` (in `android/`, after `bash scripts/fetch-libs.sh`) | Android JVM tests |

Probes that create TUN adapters or touch routes must not run on a machine whose network matters. `tests/noNetwork.preload.js` protects `npm test` only [V: its `BLOCKED` list].

`node scripts/gen-android-server-fields.js` rewrites `ServerFieldsTable.kt`; `--check` reports staleness [V].

## Build

| Target | Command | Output |
|---|---|---|
| Windows | `npm run dist:win` | NSIS and portable, x64. Needs the network the first time: `beforePack` fetches the two TUN binaries (D-043) |
| macOS | `npm run dist:mac` | dmg and zip, x64 and arm64; native helpers via `scripts/build-mac-native.js`, verified by `verify-mac-native.js` |
| Linux | `npm run dist:linux` | AppImage and deb, x64 |
| OpenWrt | `node openwrt/build-ipk.js [outDir]` | `irnetfree_<v>_all.ipk`; honours `SOURCE_DATE_EPOCH` |
| Android | `cd android && bash scripts/fetch-libs.sh && gradle assembleRelease` | Four APKs in `app/build/outputs/apk/release/`: `app-<abi>-release.apk` for arm64-v8a, armeabi-v7a and x86_64, and `app-universal-release.apk` (D-042) |
| Relay | Docker build from repo root, `relay/Dockerfile`; `.dockerignore` limits context | Image |

`npm run gen-icons` regenerates icons (run in CI before build).

What each desktop package carries is read by `node scripts/check-desktop-package.js dist <win|mac|linux>` [V: `tests/desktopPackage.test.js`]: every file of `src/` and `assets/` (no `src/server/` on Windows and macOS), `resources/bin` with the two TUN binaries and their licences on Windows only (the pinned bytes), no `bin/` on macOS and Linux, English and Persian locale packs; sizes as notices.

A `files` list under `win`, `mac` or `linux` can only add to the top-level `build.files`: electron-builder 24 copies the two as separate file sets, and a platform list of exclusions alone ships the whole checkout [V: app-builder-lib 24.13.3 `out/util/config.js`, `out/fileMatcher.js`; Desktop packages run 47305283881]. Put an exclusion in the top-level list and add back per platform, as `linux.files` does for `src/server`. On macOS `electronLanguages` trims the app's own `Resources` only; `scripts/build-mac-native.js` (afterPack) trims Chromium's packs in the Electron framework before signing.

## Environment variables

| Variable | Used by | Effect |
|---|---|---|
| `IRNETFREE_DATA` | `service.js` | Data dir |
| `IRNETFREE_NO_SYSTEM_PROXY` | `service.js` | Never touch the machine's system proxy |
| `RELAY_PASSWORD`, `RELAY_DATA`, `PORT` | `relay/server.js` | Relay auth (12+ chars), data dir, port |
| `XRAY_PATH`, `XRAY_LOCATION_ASSET` | core lookup | Override binary or asset path |
| `IRNF_XRAY_EXE`, `IRNF_SINGBOX_EXE`, `IRNF_HOP_EXE`, `IRNF_XRAY_FORK` | probes | Which core |
| `IRNF_VALIDATE_DRY`, `IRNF_VALIDATE_OUT`, `IRNF_CORE_VERSION` | `validate-configs.js` | Build without a core |
| `IRNF_TUN_PROBE`, `IRNF_MW_PROBE`, `IRNF_LP_PROBE`, `IRNF_LU_PROBE`, `IRNF_LS_PROBE`, `IRNF_SPOOF_PROBE` | probes | Guards that say "yes, build namespaces" |
| `VERSION_NAME`, `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Android build | Version and release signing (or local `keystore.properties`, git-ignored). The versionCode is made of the version name by `app/build.gradle.kts` (1.47.3 is 1047003) and is not set from outside (D-031) |
| `LIBV2RAY_TAG`, `PATTN_TAG`, `SINGBOX_TAG`, `GEO_TAG`, `PATTN_ABIS`, `SINGBOX_ABIS`, `HEV_SO_URL_<ABI>` | `fetch-libs.sh` | Pins and ABIs |

## CI

| Workflow | Trigger | Jobs |
|---|---|---|
| `test.yml` | Every push and PR; called by `release.yml` on a tag | `changes` ("what changed"), `test` (3 OSes, always), then only where their part changed: `cores`, `tun-dns`, `sni-spoof`, `decoy222`, `multiwan`, `lan-users` (`src/`, `scripts/`, `tests/fixtures/`), `android-unit` and `android` (`android/`, `tests/fixtures/`), `openwrt` (`src/`, `openwrt/`, `assets/`). This workflow and `package.json` count for all. A branch is compared with `main` (all it changed since it left it), so a run a newer push cancelled is never skipped over; a push to `main` with the push before it; a tag, a manual run or an unreadable list runs everything. A newer push cancels the older run, except on `main`. The probe jobs restore their cores from a cache keyed on `src/main/coreVersions.js` (and the matrix's sing-box line) and fetch only on a miss; the OpenWrt image is cached per release (plan 07 B9, `tests/ciCache.test.js`). `android` builds the four APKs and reads each one's versionCode and ABIs, and notes each one's size |
| `release.yml` | Tag `v*` or `x.y.z`; manual builds only | The whole of `test.yml`, desktop on 3 OSes (by calling `package.yml`), Android, OpenWrt; then one `publish` job attaches everything to the GitHub Release, only if all of them passed (D-033); a tag with a suffix is a pre-release |
| `package.yml` ("Desktop packages") | A push to any branch touching `package.json`, the lock, `bin/`, `assets/`, `native/macos/` or the packaging scripts; called by `release.yml` on a tag; manual | electron-builder on Windows, macOS and Linux (`npm ci`, npm cache), then `check-desktop-package.js`, then the upload. It publishes nothing (plan 07 B15) |
| `native-macos.yml` | PRs touching native or main code; manual | Swift validation and packaging, x64 and arm64, then `check-desktop-package.js`. No `npm test` of its own (`test.yml` runs it on macOS) |
| `pages.yml` | Push to `main` touching `site/**`, `docs/readme/**`, the logo or `scripts/build-site.js`; every finished Build & Release (`workflow_run`); manual | Builds the site with `scripts/build-site.js --require-release` and deploys it to GitHub Pages |

Secrets the release uses: `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, and the keystore [V: `release.yml` step names and `env`].

Release flow [V: `release.yml`, since v1.48.0]: tag → the tests and the builds run side by side (`npm version` syncs each build to the tag; `SHA256SUMS-<os>.txt`, `SHA256SUMS-android.txt`, `SHA256SUMS-openwrt.txt`; every APK, the universal one and each ABI's, is checked for its tunnel, cores and geo files and for no other ABI's code, its certificate and its versionCode) → when all passed, `publish` attaches every file in one step. A failure publishes nothing. The workflow sets no release body; `docs/releases/` holds notes per version.

Reading a failure without a GitHub login: job logs need a sign-in, annotations do not. The Android unit-test job names its failed tests (or the Kotlin compiler's errors) and the OpenWrt job the last lines of its smoke run as annotations: `GET https://api.github.com/repos/sadrazkh/Irnetfree_xray-client/check-runs/<job id>/annotations`. The smoke run's own last lines start `QEMU-SMOKE OK` or `QEMU-SMOKE FAILED:` and name what it waited for and for how long; a boot that failed before `guest-smoke.sh` started is booted once more in a fresh QEMU, and the log says `QEMU-SMOKE: boot attempt 1 of 2 failed …` (D-036, KI-081).

## Website (GitHub Pages)

**[V]** https://sadrazkh.github.io/Irnetfree_xray-client/ (Persian) and `/en/` (English), from `site/` [V: `scripts/build-site.js`, `.github/workflows/pages.yml`]:

- `node scripts/build-site.js --serve` previews on http://127.0.0.1:4517/ (the `site` entry in `.claude/launch.json`); files are read on each request. `--offline` skips the GitHub API.
- `node scripts/build-site.js --out _site` builds what Pages serves: `site/` (names starting with `_` stay out), the README screenshots as `shots/`, `assets/logo.svg` and `assets/icon.png`, plus `release.json` (the latest release's assets, read from the API at build time), `sitemap.xml` and `robots.txt`. `_site/` is git-ignored and in `.dockerignore`.
- The repository's Pages source is "GitHub Actions" (set once through the API on 2026-11-19); there is no `gh-pages` branch.
- The link preview `site/assets/og.png` is rendered from `site/_og.html` at 1200×630 in headless Chrome; render it again after changing that file.
- `tests/site.test.js` builds the site with a made-up release and checks links, the two languages' sections, the download patterns and the workflow.

## Runtime footprint

| Default | Value | Evidence |
|---|---|---|
| Local ports | SOCKS 30808, HTTP 30809, stats 30085 | `DEFAULT_SETTINGS` |
| Android LAN share | 30810, 30811 for a new install | `docs/releases/v1.30.1.md` |
| Web UI | 6969 | `parseArgs`, `irnetfree.config` |
| Router UI bind | All interfaces, with a token file | `openwrt/files/irnetfree.config`, `irnetfree.init` |
| Windows | Runs as administrator | `package.json` `requestedExecutionLevel` |

## Publishing a release

**[V]** `.github/workflows/release.yml` runs when a tag `v*` (or `N.N.N`) is pushed, and publishes what it builds to the GitHub Release of that tag:

| Job | Output |
|---|---|
| `build` (matrix: windows-latest, macos-latest, ubuntu-latest) | Windows installer and portable, macOS dmg (x64, arm64), Linux AppImage and deb |
| `android` | Signed APKs: `IRNetFree-<v>.apk` (universal, the name installed apps look for) and `IRNetFree-<abi>-<v>.apk` for arm64-v8a, armeabi-v7a, x86_64 (D-042) |
| `openwrt` | Router `.ipk` |

Steps:

1. Set the version in `package.json`, both entries of `package-lock.json`, and `android/app/build.gradle.kts`. Commit on `main`.
2. From the repository folder, tag and push:

   ```bash
   git tag -a v1.48.0 -m "v1.48.0"
   git push origin main v1.48.0
   ```

3. Follow the build on the repository's Actions tab; the files appear on the Releases page when it ends.

**[A]** A tag made on GitHub (Releases, Draft a new release, a new tag name, target `main`, Publish) should start the same workflow; the commands above are the path this project has used.

**[V]** Android signing reads four repository secrets (Settings, Secrets and variables, Actions): `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Without them `release.yml` produces a debug-signed APK, which cannot update an installed release build.
