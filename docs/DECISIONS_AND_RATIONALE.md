Last verified: 2026-11-08
Scope: decisions readable from code comments, commit messages and `docs/releases/`, checked against the code at commit 3e5b74d. Dates are the first commit or tag carrying the decision. Where no reason is recorded the entry says *Unknown / reconstructed from code*.

# Decisions and rationale

Status values follow the rules: **Verified in code** means the current code does this. It does not mean the reasoning is proven.

## D-001: No runtime npm dependencies  (2026-06-26)
- **Context:** The same code runs in Electron, on a server and on an OpenWrt router.
- **Decision:** Node core modules only; `electron` and `electron-builder` are dev dependencies. The relay also has none.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Hand-written HTTP, WebSocket, tar, QR and i18n code (`src/server/remote/ws.js`, `openwrt/tar.js`, `src/renderer/vendor`). CI runs tests without `npm ci`.
- **Do not change without reconsidering:** The ipk ships no `node_modules` (`openwrt/build-ipk.js`), and routers run Node 18 or 20.
- **Status:** Verified in code (`package.json`; `install.sh` header; `.github/workflows/test.yml` comment)

## D-002: A registry of cores, chosen per config  (2026-07-20)
- **Context:** Started with sing-box as a second core; the Xray fork joined on 2026-09-02. Official Xray refuses plaintext VLESS/Trojan to public addresses, a shape common in the configs this app receives. The fork accepts it.
- **Decision:** `ENGINES` holds official Xray, Xray-PattN, sing-box; each server can name its own, and `validateWithFallback` may move a run to the core that can carry it.
- **Alternatives considered:** A boolean or a single core. The registry comment says a boolean would not allow other config formats.
- **Consequences / limitations:** Version-gate logic grows (`xrayManager.js`). Sing-box is single-config only.
- **Do not change without reconsidering:** Effective engine decides the config format (`buildActive`).
- **Status:** Verified in code (`engines.js`, `engineChoice.js`)

## D-003: Xray stays the proxy core; sing-box is the preferred TUN forwarder  (2026-09-03)
- **Context:** tun2socks left IPv6 outside the tunnel and direct dials re-entered it.
- **Decision:** sing-box `tun` with `auto_route` forwards into Xray's SOCKS inbound; tun2socks remains a fallback.
- **Alternatives considered:** tun2socks only (rejected for those two holes, per `tunSingbox.js` header).
- **Consequences / limitations:** Extra binary; sing-box version differences need gates (`DNS_MODE_SINCE`).
- **Do not change without reconsidering:** v1.21.1 shows why `dns_mode` must be written by binary version.
- **Status:** Verified in code (`tunSingbox.js`, `makeTun`)

## D-004: Whole-system tunnel is the default  (2026-09-03)
- **Context:** Comment: "Whole-system tunnelling is the point of the app". Date reconstructed from the sing-box TUN commit.
- **Decision:** `tunMode: true`, `systemProxy: true` on desktop; a router forces `tunMode`.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Needs admin rights. See KI-004 for the fallback behaviour that differs from the comment.
- **Do not change without reconsidering:** Windows installer is `requireAdministrator` partly for this.
- **Status:** Verified in code (`DEFAULT_SETTINGS`; `package.json` `build.win`)

## D-005: A headless service mirrors the main process; one renderer  (2026-07-15)
- **Context:** Running on a GUI-less server.
- **Decision:** `service.js` reuses `src/main/*` and exposes `invoke(channel, arg)` mirroring IPC. The browser UI is the same renderer, with `web-api.js` replacing the preload.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Connect logic is duplicated (KI-001).
- **Do not change without reconsidering:** `window.api` must stay identical on both sides.
- **Status:** Verified in code (`service.js` and `web-api.js` headers)

## D-006: Android is a Kotlin port; CI is its only compile gate  (2026-07-18)
- **Context:** Tag v0.9.8 is a full Android client rewrite. Workflow comment: nobody working on it can compile Kotlin locally.
- **Decision:** `core/*.kt` mirror the JS with JVM tests compared to desktop pins; the editor's table is generated.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Parity is by test only (KI-002).
- **Do not change without reconsidering:** `ServerFieldsTable.kt` is generated; `tests/serverFieldsAndroid.test.js` fails when stale.
- **Status:** Verified in code (`test.yml` job `android`; `scripts/gen-android-server-fields.js`)

## D-007: Android excludes itself from the VPN and ships its cores in the APK  (2026-07-18)
- **Context:** Core sockets must not loop into the TUN. Android 10+ will not execute downloaded files.
- **Decision:** Own package excluded; hev forwards the TUN to a local SOCKS; libv2ray in-process, PattN and sing-box as `lib*.so` subprocesses; a new core arrives with a new APK.
- **Alternatives considered:** Downloading cores (impossible, per `fetch-libs.sh` comment).
- **Consequences / limitations:** APK size; PattN and sing-box arm64 only by default.
- **Do not change without reconsidering:** `extractNativeLibs` / legacy packaging are needed to exec them.
- **Status:** Verified in code (`XrayVpnService.kt`, `fetch-libs.sh`, `build.gradle.kts`)

## D-008: The router runs the real app on Node; the package has no cores  (2026-09-23)
- **Context:** Whole-LAN tunnel using the same logic.
- **Decision:** ipk of `src/`, assets, LuCI, procd init; `node` from the feed; cores downloaded or from the feed.
- **Alternatives considered:** See `docs/superpowers/specs/2026-09-23-openwrt-port-design.md`.
- **Consequences / limitations:** Needs 256 MB RAM and 128 MB flash at least (`docs/openwrt.md`); 32-64 MB devices are out.
- **Do not change without reconsidering:** The Node 18 floor (`test.yml` openwrt job comment).
- **Status:** Verified in code (`openwrt/build-ipk.js`)

## D-009: Router gateway composes sing-box and owns DNS  (2026-09-23)
- **Context:** `auto_route` already routes forwarded LAN traffic.
- **Decision:** Add an nft table and `ip rule` around sing-box; `managesDns` keeps the leak guard out so dnsmasq stays untouched. Dead core fails closed, dead sing-box fails open until recovery.
- **Alternatives considered:** Unknown / reconstructed from code; a closing kill switch was deferred and then added in v1.16.
- **Consequences / limitations:** KI-027.
- **Do not change without reconsidering:** Verification after start: a gateway that silently is not one leaks the house.
- **Status:** Verified in code (`tunOpenwrt.js` header)

## D-010: Refuse by name, never degrade silently  (2026-09-24)
- **Context:** A chain missing its first hop would dial the exit from the ISP. A spoof that does not run is exposure.
- **Decision:** Broken chains, missing bases, unsupported engines and spoof prerequisites raise a named error in both languages.
- **Alternatives considered:** Filtering the missing hop (the earlier behaviour; replaced, per commit message on `buildPlan`).
- **Consequences / limitations:** More connects fail visibly. A dropped routing rule target still follows the default.
- **Do not change without reconsidering:** Every new requirement should get its own message.
- **Status:** Verified in code (`refuseBroken`, `baseGone`, `singboxOnlyError`, `sniSpoofError`)

## D-011: Leak guard holds across rebuilds, with receipts and a crash file  (2026-09-03)
- **Context:** Windows queries every adapter's DNS; releasing during a rebuild leaks exactly when protection is needed; overlapping connects could undo each other.
- **Decision:** `holdForReconnect` (added 2026-09-08), `engage` returns a token, `tun-state.json` written before touching an adapter. Windows holds on loopback.
- **Alternatives considered:** Peer as hold on Windows (rejected: with the TUN gone it routes out of the NIC, per `leakGuard.js` header).
- **Consequences / limitations:** Names do not resolve in the gap, by design.
- **Do not change without reconsidering:** The ordering contract written above `class LeakGuard`.
- **Status:** Verified in code (`leakGuard.js`, `connectOnce`)

## D-012: Pin the certificate on first use in place of allowInsecure  (2026-09-03)
- **Context:** Cores removed `allowInsecure`; share links still ask for it.
- **Decision:** Read the leaf at first dial, store `certPin`, write `pinnedPeerCertSha256`. Sing-box cannot keep it, so pinned records are refused or run on Xray (v1.35.1).
- **Alternatives considered:** Running unverified on sing-box with a warning was put to the owner (v1.35.1); open.
- **Consequences / limitations:** Trust on first use. Hysteria2 cannot be pinned this way (`needsInsecureCore`).
- **Do not change without reconsidering:** `pathCut` skips learning: on a path that reads names, the certificate is the real site's.
- **Status:** Verified in code (`certPin.js`, `pinnedTls`)

## D-013: The app resolves WireGuard endpoints and entry hosts itself  (2026-09-13)
- **Context:** A failed lookup inside Xray's WireGuard handler could panic the whole core.
- **Decision:** Resolve through `trustedDns` before the config is built.
- **Alternatives considered:** Leaving it to the core per engine (the earlier design, replaced; comment in `engineChoice.js`).
- **Consequences / limitations:** A name that cannot be resolved is still left to the core.
- **Do not change without reconsidering:** The DoH lookup path, which distrusts a fake-IP network.
- **Status:** Verified in code (`withWgEndpointIps`, `withEntryHostIps`)

## D-014: Local ports moved to the 30000s  (2026-10-20)
- **Context:** Other clients take the old defaults on the same machine.
- **Decision:** 30808 / 30809 / 30085; a one-time migration moves only old defaults.
- **Alternatives considered:** Not recorded.
- **Consequences / limitations:** Tools configured for old ports need updating.
- **Do not change without reconsidering:** `portsMoved` in `settingsMigrate.js`.
- **Status:** Verified in code (`DEFAULT_SETTINGS`, `settingsMigrate.js`, `docs/releases/v1.30.1.md`)

## D-015: Mux is off by default and decided per server  (2026-10-05)
- **Context:** Mux helps a CPU-limited router but not every server accepts it, and a timeout is not a refusal.
- **Decision:** `off`, `on`, or `auto` with a throwaway-core test and remembered verdicts.
- **Alternatives considered:** On by default (dropped in the review of that round, per merge message).
- **Consequences / limitations:** Benefit only after the user opts in.
- **Do not change without reconsidering:** A timeout must stay `unknown`.
- **Status:** Verified in code (`mux.js`, `mux: 'off'`)

## D-016: A group is a balancer behind a loopback; a chain with a group becomes a group of chains  (2026-10-19)
- **Context:** Xray's balancer has limits with dialing through a loopback.
- **Decision:** Group record is a loopback outbound expanded by `expandGroups`; chains with groups expand into variants (bounded).
- **Alternatives considered:** A chain through the loopback (lost a response about one run in four, `docs/releases/v1.27.0.md`).
- **Consequences / limitations:** A group on an official core older than 26.4.25 moves to a newer core or warns (`GROUP_LOOPBACK_SINCE`).
- **Do not change without reconsidering:** Never remove a balancer's fallback tag (`groupLive.js` header).
- **Status:** Verified in code (`groups.js`, `expandGroups`)

## D-017: Hop dials go through a loopback SOCKS relay  (2026-10-26)
- **Context:** Xray drops the end of a closed connection through a WebSocket hop.
- **Decision:** `relayHopDials` rewrites every TCP dial through a proxy hop to `chain-relay`.
- **Alternatives considered:** Waiting for upstream (no fix at the time, `docs/releases/v1.34.1.md`).
- **Consequences / limitations:** One more loopback inbound.
- **Do not change without reconsidering:** It must run last in `buildConfig`.
- **Status:** Verified in code (`relayHopDials`; `scripts/probe-chain-tail.js`)

## D-018: Cut the TLS hello only on evidence  (2026-11-05)
- **Context:** A server sniffing in front can redirect a Reality or pinned config to the real site.
- **Decision:** Detect (`pathReadsHello`) or react to a dead route, then split hellos; leave any config with its own dial tooling alone.
- **Alternatives considered:** Always cutting (rejected to keep ordinary connections unchanged, `helloCut.js` header).
- **Consequences / limitations:** KI-030.
- **Do not change without reconsidering:** Interval 0, so a connection opens no later.
- **Status:** Verified in code (`helloCut.js`, `cutHellos`)

## D-019: Sniffing stays on, with addresses named by rules excluded  (2026-11-05)
- **Context:** No single sniffing setting suited every host.
- **Decision:** `sniffing.ipsExcluded`, available on cores from 26.4.13; routers always keep the address.
- **Alternatives considered:** A plain on/off (table in `sniffRules.js` header).
- **Consequences / limitations:** Older core ignores the key.
- **Do not change without reconsidering:** The table in that header is measured.
- **Status:** Verified in code (`sniffRules.js`; `probe-domain-routing.js`)

## D-020: SNI spoof runs on sing-box 1.14 or not at all  (2026-11-06)
- **Context:** Only sing-box has `tls.spoof`; it needs raw packets.
- **Decision:** Per-config extension; refuses on the router, on missing rights or versions, or inside a chain, group, routing or pool.
- **Alternatives considered:** Running without the spoof (rejected, D-010).
- **Consequences / limitations:** KI-007, KI-031.
- **Do not change without reconsidering:** Off writes nothing.
- **Status:** Verified in code (`sniSpoof.js`, `refuseSniSpoof`)

## D-021: Extensions are built in; off means hidden, not deleted  (2026-10-26)
- **Context:** The owner wanted install/remove. A VPN runs with elevated rights, Android will not run downloaded code, and GitHub is unreachable on some networks.
- **Decision:** A flag per module; off hides entry points while records keep working; multi-internet and users are inert when off.
- **Alternatives considered:** Downloaded plugins (rejected for the reasons above, `docs/releases/v1.33.0.md`).
- **Consequences / limitations:** All code ships to everyone.
- **Do not change without reconsidering:** A selected item stays selectable, so a connection never changes by itself.
- **Status:** Verified in code (`modules.js` header)

## D-022: LAN user passwords are stored as given  (2026-10-26)
- **Context:** The core's SOCKS/HTTP accounts need the password in the config, and the admin must see and copy it.
- **Decision:** Plain in `store.json`; never logged.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** KI-013.
- **Do not change without reconsidering:** Hashing breaks proxy accounts.
- **Status:** Verified in code (`src/modules/lanUsers/model.js` header)

## D-023: Self-hosted relay, plaintext at the relay  (2026-10-01)
- **Context:** A router may have no static IP and sit behind CGNAT.
- **Decision:** Outbound WebSocket to a relay the owner runs; the UI token stays on the router; a separate `remote.json` keeps the device token out of backups.
- **Alternatives considered:** Cloudflare Tunnel, offered as a second path (`docs/remote.md`).
- **Consequences / limitations:** The relay sees traffic to the UI.
- **Do not change without reconsidering:** The control path must not ride the tunnel.
- **Status:** Verified in code (`relay/server.js`, `remote/agent.js`, `remote/api.js`)

## D-024: Native macOS backend is opt-in  (2026-09-10)
- **Context:** It registers a root LaunchDaemon.
- **Decision:** `native-macos` only when chosen in Settings.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Needs macOS 13 or newer (`SMAppService`).
- **Do not change without reconsidering:** Comment: no default that would change under a Mac user who never opened this page.
- **Status:** Verified in code (`DEFAULT_SETTINGS`; `nativeMacTun.js`)

## D-025: Traffic by site reads sing-box's API only  (2026-11-02)
- **Context:** Xray has no per-name bytes; sing-box's API lists connections.
- **Decision:** Poll while on; sniff only when asked; only the registrable domain is kept; nothing leaves the machine.
- **Alternatives considered:** Xray's access log (no bytes, per `siteUsage.js` header).
- **Consequences / limitations:** KI-034.
- **Do not change without reconsidering:** The option is off by default.
- **Status:** Verified in code (`siteUsage.js`)

## D-026: Patch for fixes, minor for capabilities; tag triggers release  (2026-10-20)
- **Context:** Owner's stated version rule, first written in the v1.28.1 notes.
- **Decision:** Third number for fixes and improvements, second for new capability; a pushed `v*` tag builds all platforms; a suffixed tag is a pre-release.
- **Alternatives considered:** Not recorded.
- **Consequences / limitations:** Every merge to release gets a tag and a note in `docs/releases/`.
- **Do not change without reconsidering:** In-app update checks read latest and never a pre-release.
- **Status:** Verified in code (`release.yml`); rule text in `docs/releases/v1.28.1.md`

## D-027: Test guardrails: no network, parse everything, real cores  (2026-09-13)
- **Context:** v1.7.3 shipped a dead UI from one apostrophe no test executed; tests twice touched a live machine's proxy.
- **Decision:** `tests/syntax.test.js`, `tests/noNetwork.preload.js`, a `cores` CI job with real binaries.
- **Alternatives considered:** Unknown / reconstructed from code.
- **Consequences / limitations:** Real-device behaviour is still outside CI.
- **Do not change without reconsidering:** The block list of commands in `noNetwork.preload.js`.
- **Status:** Verified in code

## D-028: Automatic refresh updates data, not cores, by default  (2026-09-09)
- **Context:** A new core can break a working config; geo data cannot.
- **Decision:** `autoUpdateAssets: 'geo'`, weekly, never under a live tunnel, except a router's quiet-hours window.
- **Alternatives considered:** `all` is offered as a choice.
- **Consequences / limitations:** Security releases reach users by choice or by a new app version.
- **Do not change without reconsidering:** `SUGGESTED` bumps for security are the manual path.
- **Status:** Verified in code (`assetUpdater.js`)

## D-029: Persian by default; logs stay English  (2026-10-20)
- **Context:** Logs are what gets sent to the developer.
- **Decision:** Persian first with English alternative; log lines, core messages and technical labels stay untranslated.
- **Alternatives considered:** Not recorded.
- **Consequences / limitations:** Two languages in every string table.
- **Do not change without reconsidering:** Renderer keys off an untranslated product name in the error text (`connectOnce` comment).
- **Status:** Verified in code (`i18n.js`, `core/I18n.kt`, `docs/releases/v1.30.0.md`)

## D-030: Android: a rebuild that fails is tried four times with the TUN held, then ends  (2026-11-10)
- **Context:** A rebuild is a connect nobody tapped: a change of network, the stall watchdog, a group reload, a core gone for good. One that could not come up ended the VPN at once. The first fix of the v1.47.1 round retried without end with the TUN closed: every app went out around the VPN behind a notification that only said it was trying.
- **Decision:** Three more tries after waits of 30, 60 and 120 s, with the session's TUN held and the phone kept awake through them. Out of tries: the session ends with its error on screen and in a notification; or, where Android has this app as its always-on VPN, the TUN is let go and the retry goes on every 120 s. What no wait improves ends a rebuild at once: a config no core here runs, a VPN interface Android refuses, a service already destroyed. `RebuildRetry.step` in `vpn/TunnelSetup.kt`; `retryRebuild`, `fail`, `alwaysOnNow` in `vpn/XrayVpnService.kt`.
- **Alternatives considered:** End at the first failure (rejected: one attempt lost during a handover ended a session that comes up half a minute later). Retry for good with the TUN closed (rejected: a phone off the VPN for hours with nothing said). Retry for good with the TUN held (rejected: no internet at all, without end, when the server is gone).
- **Consequences / limitations:** Up to 210 s of waits with no internet before it gives up. Under always-on the later retries hold no wake lock, so a sleeping phone tries again when it wakes. KI-042.
- **Do not change without reconsidering:** Letting the TUN go during the first tries brings the leak back. The numbers were chosen in the round, not by the owner, and no phone has run them [A: that they suit real handovers].
- **Status:** Verified in code (JVM test `aRebuildIsTriedAFewTimesWithTheTunHeldAndThenEnds` in `TunnelSetupTest.kt`); the service paths never ran on a phone.

## D-031: The APK's versionCode is made of the version  (2026-11-10)
- **Context:** The versionCode was the release workflow's run number. The repository was recreated on 2026-11-08 and the number began again at 1: v1.47.1 and v1.47.2 went out as 11 and 12 to phones that held up to 155, and Android refuses a code lower than the installed one (KI-048).
- **Decision:** `versionCode = major * 1,000,000 + minor * 1,000 + patch` of the version name (1.47.3 is 1047003), made in `app/build.gradle.kts` (`versionCodeOf`). No workflow hands a code in. `android/scripts/check-version-code.sh` reads the built APK against the rule in `test.yml` and in `release.yml`, before anything is uploaded.
- **Alternatives considered:** Keep the run number and add an offset (rejected: it breaks again the next time the repository or the workflow is recreated, and an old tag that is built again gets a higher code than a newer version, so Android would take the older app as an update). A number kept in a file and raised by hand at each release (rejected: one more thing to forget, with the same failure when it is forgotten).
- **Consequences / limitations:** A tag that is built again carries the same code, and so does a pre-release of the same version (`1.48.0-beta.1` and `1.48.0` are both 1048000): Android installs either over the other. The second and third numbers must stay under 1000; the build fails above that. A build without a tag in `release.yml` is named 0.9.0 (code 9000) and does not install over a release.
- **Do not change without reconsidering:** The code may never go down. Any other rule has to start above the highest code already on phones (1047003 and rising with each release), not above 155.
- **Status:** Verified in code (`tests/releaseWorkflow.test.js`: the rule's text, and the checker run over a stand-in for aapt2). [A] That Gradle makes the number as written: Gradle runs only in CI. That v1.47.3 installs over an app from the old repository is owed.

## D-055: A town with no picture gets the nearest city of its own country, at any distance  (2026-12-27)
- **Context:** After D-054 the owner asked that a recognised country (his example: Spain) never shows the general landscape: something of that country, a random city of it, or a better idea. In D-054's sample 982 of 3,600 addresses were in a country with pictures but further than 30 km from every one of them. The owner took the proposal below and asked for no new drawings.
- **Decision:** The 30 km limit is gone. The picture is the city by name, else the nearest city of the same country to the place in the answer, however far. A named town with no usable place, and an answer with a country but no town, get the country's first city in the list (Madrid, London, New York…). The text keeps the name the service gave, or the country alone. The general landscape is left for a country with no city in the list and for an answer with no country.
- **Alternatives considered:** A random city of the country (rejected: the same server would change its picture, and a town in the south could get one from the north). Keep the 30 km limit (D-054's choice; the owner prefers a picture of the country, and the text under it names the real town). A drawing per country, or new cities for the countries without one (not done: the owner asked for no new drawings).
- **Consequences / limitations:** In the same sample 3,291 of 3,600 addresses now get a picture of their country (2,309 before); the other 309 are in countries with no city in the list, 182 of them in China. A picture may show a landmark hundreds of kilometres from the exit (Vladivostok gets Moscow). With no town in the answer the place is not used: IP databases then give the middle of the country [A: not checked per service].
- **Do not change without reconsidering:** The first row of a country in `CityAtlas.kt` is what an answer with no town shows. The nearest city is looked for in the same country only.
- **Status:** Verified in code (`tests/windowsCity.test.js`, `CityAtlasTest.kt`). [A] Not seen on a phone.

## D-054: The home picture goes by where the IP is, not only by its city's name  (2026-12-27)
- **Context:** An IP database often names a borough, a suburb or the authority instead of the city. The owner's exit was "City of London" and got the balloon landscape, because the atlas looked names up exactly. In a sample of 3,600 random public addresses asked of ip-api.com on 2026-12-27, 1,797 found their city by name and 512 more stood in or beside one of the 200 cities under another name (Minato and Chiyoda City for Tokyo, Brooklyn for New York, Aubervilliers for Paris).
- **Decision:** The IP check keeps the latitude and longitude the same answer already carries. The picture is the city by name (with "City of", "Greater", "Central" and "Inner" left off), else the nearest of the atlas's cities in the same country within 30 km, else the general landscape. The text always keeps the name the service gave. Every row of `CityAtlas.kt` carries its place; the desktop and the router read the same through `assets/windows-city.json`.
- **Alternatives considered:** A longer list of names (rejected: never complete, and each service spells them its own way). The country's main city for every other town (not done: Big Ben over a town 200 km away would say something untrue about the exit). A larger radius (not done: towns of their own begin there).
- **Consequences / limitations:** A town further than 30 km from every atlas city still gets the general landscape (982 of the 3,600). The place is held in memory beside the IP and is not written to a log or a file. 148 of the 200 places were compared with the service's own answers; the other 52 did not come up in the sample.
- **Do not change without reconsidering:** A new row in `CityAtlas.kt` needs its latitude and longitude, and `assets/windows-city.json` must follow it (`scripts/generate-city-atlas.js`; `tests/windowsCity.test.js` compares the two). A name with no country, and a blank name, never pick a city by place.
- **Status:** The 30 km limit and the general landscape for a far town are replaced by D-055 (v1.51.2); the rest stands. Verified in code (`tests/windowsCity.test.js`, `CityAtlasTest.kt`, `CityExitTest.kt`). [A] Not seen on a phone.

## D-053: The dialMode is chosen part by part, a way is looked for on the server itself, and the cuts of 26.12.25 are left out for an older core  (2026-12-26)
- **Context:** The owner asked for the fixes of the new PattN / PattNG and for an easier dialMode: pick between options, add one's own. Xray-PattN 26.12.25 changed Decoy222 inside (Chrome 120's hello as the decoy, the real name cut across two TLS records, 30 ms between the decoy and the rest, a silent connection closed and dialled again, `auto` to `md5` before `ipopt`, a second decoy on Windows) and added one word, `cut3` / `cut4`, with `hello` or `hex` only. `cut1` and `cut2` are refused. 26.12.20 to 26.12.22 read `cut4` as the start of the decoy's name: no error, a wrong name. [V: patterniha/Xray-core v26.12.25 `transport/internet/decoy/decoy.go`, `conn.go`, `conn_windows.go`, `transport/internet/dialmode.go`, read for this change.]
- **Decision:** `dialMode.js` reads the cuts as the core does and `forVersion` leaves one out below 26.12.25 (it says the method and the drop where the next word would otherwise be read as another part); the log names it. The editor's dialMode is a card (`dialModeCard.js`, Android `DialModeCard.kt`), in the Simple and the Pro view, on Android in the Pro view: off, Decoy222, OOB, TTL or a value of one's own; for Decoy222 the site's name, the method and, folded, the drop, the cut, strict and transmitfile. The text it makes stays beside it, editable, and is read back into the parts (`model` / `compose`). One's own names and values are kept in the settings (`dialModeNames`, `dialModePresets`), not in the record. "Find a way that works" (`dialmode:try`, `dialModeTry.js`) measures the server as the form holds it, without a dialMode and then each way with `strict`, one at a time and on Xray-PattN only: an answer means the decoy went out. Nothing is saved until the person picks one and saves. Suggested cores: Xray 26.12.22, Xray-PattN 26.12.25, sing-box 1.14.11, and the APK carries the same three (this answers OQ-5).
- **Alternatives considered:** Refuse a cut on an older core (rejected: it only tunes the decoy; the value works without it). Write `cut4` into new values (rejected: it is the core's default, and the word breaks the name on 26.12.20). Measure without `strict` (rejected: the core then sends the real hello alone where it cannot send the decoy, and the row would say the decoy works). Pick the fastest way by itself (rejected: what passes a filter today is the person's call, and one answer on a quiet line proves little). A list of names known to be open (rejected: none is known to this project; the hint says to pick a site that opens without a VPN).
- **Consequences / limitations:** The five names offered are well-known sites, not names known to pass any filter (KI-140). An answer in the finder is one round trip through one core start; a filter that lets a first connection pass and closes later ones is not seen. The finder on Windows loads the WinDivert driver as a connect would (KI-145).
- **Do not change without reconsidering:** The finder never measures a dialMode on the official core: it ignores the key and would answer. The raw text is never rewritten while someone types in it.
- **Status:** Verified in code (`tests/dialMode.test.js`, `tests/dialModeCard.test.js`, `tests/decoy222Probe.test.js`) and, for the grammar and the name on the wire, by the `decoy222` CI job. [A] Everything on a real network, on Windows and on a phone.

## D-052: City ships as an edition of the router package and a local picture of the checked IP; Lite stays the default  (2026-12-21)
- **Context:** The City home (a picture of the exit city: 200 cities in 58 countries, a balloon landscape elsewhere, day and night) came on Android, Windows, macOS, Linux and the router's web panel in v1.50.0-beta.1 to beta.3. Its archive (`assets/windows-city.bin`, about 1.6 MiB on the desktop) is too large to force on every router's flash. *Unknown / reconstructed from code and the beta notes* where no reason is written down.
- **Decision:** The router gets two packages with the same opkg name, version and config path: `irnetfree_<v>_all.ipk` (Lite, IP and location as text) and `irnetfree_<v>_full.ipk` (Full, with the archive). `openwrt/install.sh` keeps the installed edition on an upgrade (Full when `/usr/lib/irnetfree/assets/windows-city.bin` exists), installs Lite on a new router, and takes `--lite` / `--full` or a local file name to switch. The optional TProxy and Router DNS packages are released as `*_addon.ipk` (renamed in `release.yml`), so the site's `_all.ipk` slot and the installer never pick one of them. The picture is drawn from the archive on the device; no map or image is fetched. On Android a check made by hand while disconnected shows the public IP, country and city for one minute (`HomeScreen.kt`, `delay(60_000)`), and the theme follows the phone's night mode until the user picks one (`Theme.kt`, key `dark` in `appearance`).
- **Alternatives considered:** One router package with the archive (rejected per the beta.2 note: about 1.6 MiB more installed on routers with little flash). Fetching the pictures at run time (rejected: an outside request on every IP check, and nothing without a connection).
- **Consequences / limitations:** The Full package and the edition switch have never run in the QEMU job (it installs Lite; KI-146). An Android phone in light mode that never chose a theme moves from the old always-dark look to the new light one (KI-147). The desktop's Windows City Simple view draws no speed chart (`drawSpark` returns early). The site shows the Full package under the Lite one once a release carries it.
- **Do not change without reconsidering:** Lite stays what a new router gets. The add-on packages never end in `_all.ipk`.
- **Status:** Verified in code (`tests/openwrtPackage.test.js`, `tests/site.test.js`, `tests/windowsCity.test.js`, `CityAtlasTest.kt`). [A] Phone layout, the router's Full panel and multi-monitor Windows: no device check.

## D-051: Decoy222 has two grammars and runs on Windows from Xray-PattN 26.12.20; the app reads both and writes each core its own  (2026-12-21)
- **Context:** Xray-PattN 26.12.20 runs Decoy222 on Windows — with its embedded, signed WinDivert 2.2.2 driver when it runs as administrator (x86/x64), or through TransmitFile when the value carries `transmitfile.` — and adds the method `embed` (the decoy inside a uTLS ClientHello; any OS), `get` and `post`. It also changed the words: `Decoy222.[strict.][transmitfile.][hello|swap|hex|get|post|embed.][1..255|ipopt|md5.]<name or hex>`, the drop may be left out (auto; the name then holds a dot), `clienthello`/`fullhello` stay as aliases, and `hellostart`, `hostname` and `auto-ipopt` are refused at load. 26.12.14–26.12.15 refuse the new words and Decoy222 off Linux/Android. [V: patterniha/Xray-core v26.12.20 `transport/internet/decoy/decoy.go`, `dialmode*.go`, `conn_windows.go`, `divert_windows.go`, `main/commands/all/tls/decoy.go`, read for this change.] The desktop app runs elevated on Windows (`requireAdministrator`), so the WinDivert path is the one it takes unless `transmitfile.` is set.
- **Decision:** `src/renderer/dialMode.js` reads both grammars as the cores do (`parseNew` is a step-by-step port of the Go `Parse`, `parseOld` the 26.12.15 one) and says which grammar a value belongs to. The record keeps what the user or the link gave. At the last step (`coreCompat.adaptForCore`) `forVersion` writes the value in the installed core's grammar — old words become new ones on 26.12.20 and up (an unknown version counts as the newest), new ones are said the old way on 26.12.14–15 where that is possible — and the log names the rewrite. `get`/`post`/`embed` and Decoy222 on Windows ask for 26.12.20 (`PATTN_NEED_SINCE` `Decoy222+`, `Decoy222@win32`). The connect's gate refuses by name: Decoy222 on macOS except `embed`; `md5` on Windows with `transmitfile` or off x86/x64 (it needs WinDivert); `embed` without a uTLS hello (TLS on `hellogolang` or `unsafe`) or under a TCP finalmask. The editor's chips say how it will run here (WinDivert, TransmitFile, macOS only embed, old words, needs 26.12.20). CI holds the parser against `xray tls decoy222` of the suggested core string for string and against `run -test` of 26.12.15 (`scripts/decoy-grammar.js` in the `decoy222` job). Xray-PattN 26.12.20 is the suggested version (desktop and APK).
- **Alternatives considered:** Rewrite stored records to the new grammar once (rejected: a phone or desktop still on 26.12.15 would then refuse them; the core that runs is only known at connect). Accept only the new grammar (rejected: every link and record made for v1.49.0 uses the old words). Keep Decoy222 refused on Windows (rejected: the core now runs it; D-010 says refuse only what cannot run). Default `transmitfile.` on Windows so no driver is loaded (rejected for now: TransmitFile allows two connections at a time system-wide and cannot carry `md5`; left to the user, see KI-145).
- **Consequences / limitations:** On Windows, a Decoy222 connect loads a kernel driver from the user's cache folder; security software may flag it (KI-145). 26.12.20's `auto` falls back to `ipopt`, then `md5`, where no TTL works (26.12.15 sent the hello unchanged, and `strict` closed): in the CI namespaces, where the runner could not drop IP options, the core logged that its `ipopt` decoy reached the server and moved to `md5` [V: the `decoy222` job's near rounds, 2026-12-21]. Nothing of this was run on Windows or on the wire on Windows. The grammar step in CI runs on Linux only.
- **Do not change without reconsidering:** The parser follows the core's reading, not a stricter one, in both grammars. The value is translated only at the last step, never in the record.
- **Status:** Verified in code (`tests/dialMode.test.js`, `tests/masqueUi.test.js`, `tests/serverFields.test.js`, `tests/coreVersions.test.js`). [A] That the cores agree with the parser: the CI step had not run when this was written. [A] Windows behaviour: no Decoy222 config was run on this machine (the owner's rule).

## D-050: Decoy222 is a second SNI spoof, Xray-PattN's, on Linux and the router only, on an outbound that dials by itself  (2026-12-14; Windows and the second grammar: D-051)
- **Context:** Xray-PattN 26.12.14 added `Decoy222.[strict.][<method>.]<drop>.<name>` as a value of `streamSettings.sockopt.dialMode`: before the TLS ClientHello a decoy hello naming another host goes out and dies before the server (a TTL measured per server, IPv4 options or a TCP-MD5 option), and the kernel's retransmission carries the real one. No root. The core refuses it at load on anything but Linux and Android, with `tcpFastOpen`/`tcpMptcp`, beside `oob`/`ttl` or with a malformed value; on an outbound with a `dialerProxy` it only warns and does nothing (patterniha/Xray-core v26.12.15 `infra/conf/transport_sockopt.go`, `transport/internet/dialmode.go`, `transport/internet/decoy/decoy.go`). The app already had an SNI spoof on sing-box 1.14 (D-020), desktop only, with Administrator/root. PattNG's share links now carry `dialMode`, `tut`, `cp` and `esr`, which the app did not read.
- **Decision:** Decoy222 is a second method, not a replacement: it lives in the `dialMode` field (with PattNG's presets `oob.0,0`, `ttl.10`, `Decoy222.auto.chatgpt.com`) and runs on Xray-PattN like every dialMode. One parser for the window, the router's page and Node (`src/renderer/dialMode.js`) reads the value as the core does; the editor shows what it reads under the field and refuses a save the core would refuse (`serverFields.readDialMode`, `dialModeRefusal`). At connect (`src/main/dialModeGate.js`, both hosts' `buildActive`) a plan is refused by name — before a core is chosen — when a dialMode is malformed, or Decoy222 is on Windows/macOS (naming the sing-box SNI spoof extension and the router), beside the sing-box spoof on the same record, beside TFO/MPTCP, a Fragment/Noise field or a finalmask `fragment`, or on a server with no TLS hello over TCP; then the built config is read: a Decoy222 outbound with a `dialerProxy` (a chain's later hop, a target riding a base, a dialer) is refused by name. Xray-PattN's version is asked per family (`PATTN_NEED_SINCE`: oob 26.10.27, ttl 26.11.30, Decoy222 26.12.14) and an old one is told only what it lacks; the window opens Required files on it. Tests (pings) of a dialMode run on Xray-PattN; a Decoy222 one runs alone and its row says why where the connect would refuse. sing-box never carries a Decoy222 record (it falls back to Xray). The four link keys are read and written for VLESS, VMess, Trojan and Shadowsocks; `tcpUserTimeout` and `enableSessionResumption` became editor fields, `dialMode` and `curvePreferences` lost `local`.
- **Alternatives considered:** Replace the sing-box spoof with Decoy222 (rejected: Windows and macOS have no Decoy222, and the sing-box one is the only spoof there). Run Decoy222 on Windows anyway and let the core refuse (rejected: the core's refusal takes the whole config down — every member of a group, chain or the pool — in words that name no fix; D-010). Refuse Decoy222 in chains, groups, routing and the pool as the sing-box spoof is (rejected: it is an Xray outbound and works wherever that outbound dials its own socket; only the `dialerProxy` positions are refused, read off the built config rather than guessed from the plan). Silently drop it from later hops (rejected: D-010).
- **Consequences / limitations:** The chain relay (`relayHopDials`) never moves a first hop's dial, so a first hop keeps its decoy; any later hop or a target through a base is refused. The app's hello cut never touches an outbound with a dialMode (`helloCut.cuttable`). Nothing here was run against a real network or a real Xray-PattN 26.12.14 (KI-139, KI-140). Android's own Kotlin (validator, link parser, tests that pin the table) moves with the regenerated `ServerFieldsTable.kt` and `tests/fixtures/links/link-keys.json` (KI-141).
- **Do not change without reconsidering:** Decoy222 is never sent where the core would ignore it (a `dialerProxy`) or refuse it (not Linux): refused by name instead. The parser stays the core's grammar, not a stricter one. The record stores the value as the link or the editor gave it; the gate decides, per platform, at connect.
- **Status:** Verified in code (`tests/dialMode.test.js`, `tests/serverFields.test.js`, `tests/serverEditorUi.test.js`, `tests/masqueUi.test.js`). [A] That the fork behaves as its source reads: no Decoy222 config was run on this machine (the owner's rule).

## D-049: The outbound's shape and its Mux are written per core version, at the last step; records stay nested  (2026-12-14)
- **Context:** Xray-PattN 26.11.30 removed the nested outbound format (`settings.vnext`, `settings.servers`; XTLS/Xray-core#7505, #7599): a config holding one does not load. From 26.11.24 the outbound-level `mux` is ignored with a log line (#7364) and Mux is `settings.multiplex` of VLESS and VMess only, its fields renamed in 26.12.14 (#4231). The next official release carries the same changes [A: merged upstream, not released on 2026-12-14; the latest official is 26.11.9]. Every release of the app up to v1.48.0 wrote the nested form and the outbound-level `mux` (KI-133). [V: the parser structs of patterniha/Xray-core v26.12.15, `infra/conf/{vless,vmess,trojan,shadowsocks,socks,http,xray}.go`, read for this change.]
- **Decision:** `coreCompat.adaptForCore` (already the one place a finished config is rewritten for the core about to run it) converts every proxy outbound: flat `settings: { address, port, … }` for a core at or above 25.10.15 (`FLAT_OUTBOUND_SINCE`) or of unknown version, nested below it, from whichever form the config holds; from 26.11.24 (`MULTIPLEX_SINCE`) an outbound-level `mux` of VLESS/VMess becomes `settings.multiplex` carrying both generations of names (`concurrency` + `maxInnerConns`, `xudpConcurrency` + `xudpMaxInnerConns`), a `mux` on any other outbound is dropped and `compatNotes` gives the line `xrayManager.start` logs. The app's own records, and everything that reads them, stay nested: a JSON config that arrives flat is nested at import (`jsonImport.recordFor`, `coreCompat.nestOutbound`), and one stored flat by an older version at startup (`parser.migrateStoredServer`). `json` / `raw` stay the provider's text.
- **Alternatives considered:** Write flat in `parser.js` and `configBuilder.js` and convert every reader (rejected: about fifteen readers — the editor's field paths in `serverFields.js`, the share links, `singboxBuilder.js`, the subscription identity, the Android twin — for no gain, and cores below 25.10.15 would still need the nested form written somewhere). Keep flat JSON imports flat and teach each reader both forms (rejected: five readers already knew both and the rest did not, which is how a flat import lost its identity and its share link; one form in the store is checkable). Write only the new `multiplex` names (rejected: Xray-PattN 26.11.24–26.12.8 read only the old ones, and Xray ignores a JSON field it does not know [V: `encoding/json` without `DisallowUnknownFields` in `infra/conf`; A: not run here]).
- **Consequences / limitations:** nearly every config now needs the core's version before it is written (`needsCoreVersion`), so `xrayManager` asks `<core> version` once per core file and keeps the answer; `start`/`startTest` still spawn in the calling tick when it is known (`forCoreNow`). `groupLive`'s `ado` gets its outbound through `forCore` too. The probes that spawn a core themselves go through `scripts/for-core.js`. A config with more than one server or user in an outbound has no flat form and is left for the core to refuse. Trojan and Shadowsocks have no Mux on those cores (KI-134). Android has its own `CoreCompat.kt` and is not covered by this entry.
- **Do not change without reconsidering:** no other module writes a config file for an Xray core without `adaptForCore`; the two version constants move only with a core that was run (`form-*` in `scripts/validate-configs.js`, the `cores` job).
- **Status:** Verified in code (`tests/coreFormats.test.js`, `tests/xrayManager.test.js`). [A] That the cores accept what is written: no core was run on the development machine; the `cores` job runs the suggested Xray and Xray-PattN on every shape and Xray 25.9.11 on the `form-*` configs, and had not run on this change when this was written.

## D-048: Update never installs a core newer than the one the app was tested with  (2026-12-14)
- **Context:** `Downloader.defaultRelease` installed "GitHub's latest stable, or `SUGGESTED` when newer" — on first install, on Update and in the weekly updater. Xray-PattN's latest stable became 26.12.15, which refuses every config v1.48.0 writes for it (KI-133): pressing Update broke a working install.
- **Decision (the owner's, 2026-12-14; replaces the "latest stable" rule above):** `SUGGESTED` in `coreVersions.js` is a ceiling for everything automatic. `defaultRelease` asks for the suggested tag and nothing else; if that cannot be fetched it falls back to the latest stable only when that is not newer, and otherwise installs nothing and says where a version is chosen by hand. `latestVersion` (the weekly updater's target) is `SUGGESTED[id]`, without a request. A newer version can still be installed by hand in Required files → Choose version, where its card says "Not tested with this version of the app" (`newerThanSuggested`, `cv.badge.untested`); nothing blocks it, and the weekly updater leaves a newer installed core alone, as before. Same module on the desktop and the router (`main.js`, `service.js`).
- **Alternatives considered:** Keep "latest stable" and rely on `coreCompat` (rejected: it protects only against changes already known; the next removal upstream would break installs the same way before a release of the app exists). Block versions above the ceiling in the picker (rejected by the owner: the user may choose, with the label).
- **Consequences / limitations:** a core fix upstream (a security release included) reaches users only with a release of the app that bumps `SUGGESTED` — which the recipe in `AI_WORKING_GUIDELINES.md` and `tests/corePins.test.js` already tie to CI. Update on a core picked by hand above the ceiling leaves it as it is and says so (`coreVersions.keepsNewerCore`, asked by both Update handlers, `tests/keepsNewerCore.test.js`); the weekly updater already left such a core alone. Only the picker changes it. Releases of the app up to v1.48.0 keep the old rule: only updating the app fixes them (KI-133).
- **Do not change without reconsidering:** no automatic path may install a version that the `cores` job did not run.
- **Status:** Verified in code (`tests/downloader.versions.test.js`, `tests/coreVersions.test.js`, `tests/corePicker.test.js`); the downloads themselves are tested against fakes only.

## D-047: A connect's start is one typed value handed over in the process; the Intent extras stay only as a fallback  (2026-12-04)
- **Context:** since v1.48.0-beta.7 the prepared connect no longer crossed system_server (`Handover`), but it was still an Intent with sixteen extras that `startTunnel` read back with defaults of its own, 1,800 lines from where `prepare()` wrote them (KI-091, plan 04 R5).
- **Decision:** `ConnectPrepare.prepare` returns a `LaunchSpec` data class (`vpn/LaunchSpec.kt`) holding every value with its default once; `Handover<LaunchSpec>` carries it from `connect()` to `onStartCommand`; the session keeps it (`Launch.spec`) and a rebuild replays `spec.copy(groupReload = false)`. The start Intent carries the action, the generation and the label, as before. A start nothing was handed for still reads its own extras, with the same defaults (`LaunchSpec.fromIntent`).
- **Alternatives considered:** drop the extras altogether (rejected for now: a start nothing was handed for would lose what it carried; the fallback costs one function); keep the LAN share and the groups as JSON strings in the spec (rejected: the service only decoded them again, and `LaunchSpecTest` shows the decoding gave back the same objects).
- **Consequences / limitations:** the `EXTRA_*` names stay, read only by `fromIntent`. `prepare()` fills in every field, so the defaults matter only for that fallback.
- **Do not change without reconsidering:** `prepare()` builds the config exactly as before; the spec only carries it (the owner's routing rule).
- **Status:** Verified in code (`LaunchSpecTest`, CI); not run on a phone (KI-132).

## D-046: The Android splits are moves into files of the same package, with instance code as extension functions  (2026-12-04)
- **Context:** `MainActivity.kt` (5,648 lines) and `XrayVpnService.kt` (2,754) were the largest Kotlin files (KI-003; plans 04 and 05). Kotlin compiles only in CI here, and the owner's rule forbids any change to how routing and chains build.
- **Decision:** (phase 9) code moves, unchanged, into new files of the same package, one file or group per commit, with no behaviour change in a move commit. A private top-level declaration another file names becomes `internal`. Code of the service's instance becomes `internal fun XrayVpnService.x()` extension functions, so each body reads the session's state as before; the members those bodies name go from private to internal, and nested classes are imported by name (`XrayVpnService.Launch`). Companion code becomes an `internal object` (`ConnectPrepare`, `VpnNotifications`, `EngineRestart`) whose members are imported by name, so every call site reads as it did; companion members the moved code names are imported as `XrayVpnService.Companion.x`. A body changes only where Kotlin requires it: `this@XrayVpnService` reads `this@<function>` (the extension's own label). Each move was checked by comparing the multiset of non-import lines before and after.
- **Alternatives considered:** a small host interface the moved code talks to (plan 04 step 7; not done: every body would change, which a move commit may not, and it needs a phone to verify); top-level classes taking the service as a parameter (rejected: every member access in the bodies would change); leaving the files whole (rejected: KI-003).
- **Consequences / limitations:** 34 of the service's members are `internal` instead of private, so any file of the module can reach them (KI-130). `stopForegroundCompat` and the inner `NetWatcher` stay in the class (a supertype's static and an inner class do not move as extensions). A JS test that reads Kotlin source looks in the new file (`tests/chainRelay.test.js` reads `ConnectPrepare.kt`).
- **Do not change without reconsidering:** a split commit moves code and nothing else; behaviour changes go in their own commits.
- **Status:** Verified in code: CI's `compile android` and `android unit tests` on the branch (v1.48.0-beta.11). Not run on a phone (KI-132).

## D-045: The group probe interval is a setting, and the phone's geo data is pinned and bumped every release  (2026-12-04)
- **Context:** two values where Android and the desktop differ on purpose (plan 06 O8, G1). A group's observatory probed its members every 10 s on the desktop and the router and every 30 s on Android (OQ-28). The desktop downloads geo data from `releases/latest` weekly; the APK carries a pinned `GEO_TAG` with no updater, and the pin had gone 80 days without a bump (OQ-30).
- **Decision:** the owner's answers of 2026-12-04. (1) `groupProbeSeconds` is a setting on all three platforms, 10, 30 or 60 s; the defaults stay 10 s (desktop, router) and 30 s (Android), and a stored value not offered is the default (`configBuilder.js` `GROUP_PROBE_CHOICES`, `ConfigBuilder.kt` `GROUP_PROBE_CHOICES`). A multi-internet group's own longer interval still wins. (2) The APK's geo data stays pinned, the tag is bumped every release (a line in the release checklist, `AI_WORKING_GUIDELINES.md`), and `tests/corePins.test.js` fails when `GEO_TAG` is more than `geoMaxAgeDays` (60) older than the newest release line of `docs/CHANGELOG.md`; no in-app geo updater.
- **Alternatives considered:** one interval for both (10 s on the phone costs battery [A]; 30 s on the desktop notices a dead member later); an in-app geo refresh on Android (rejected by the owner: more code, another download path to verify).
- **Consequences / limitations:** at the default the config is byte for byte the one before (`tests/groups.test.js`, `GroupsTest.kt`); another choice changes `probeInterval` alone. The age test reads the changelog, not a clock, so it cannot flake offline, and it holds only if each release adds its changelog line. 60 days is an agreed figure, not a measured one [R].
- **Do not change without reconsidering:** the default interval of each platform builds the same config as before; a release does not ship a geo tag older than the limit.
- **Status:** Verified in code and tests (v1.48.0-beta.10). The interval's effect on battery and on how fast a dead member is set aside: not measured on a device.

## D-044: Each subscription has its own User-Agent; v2rayNG by default  (2026-12-04)
- **Context:** the desktop fetched subscriptions as `XrayClient/1.0 (subscription)` and Android as `v2rayNG/1.9.5`, so a panel could answer the same subscription differently on each (KI-074, OQ-27).
- **Decision:** the owner's answer to OQ-27: the User-Agent is chosen per subscription (a picker on each subscription card, on the desktop, the router page and Android), between `v2rayng` (`v2rayNG/1.9.5`) and `xrayclient` (`XrayClient/1.0 (subscription)`). A new subscription is `v2rayng` [A: common panels answer it with base64 links and the `Subscription-Userinfo` header]. A stored record keeps what it was fetched with: Android's have no key and read as `v2rayng`; the desktop's are given `xrayclient` once by `migrateStoredSub` (at start, in both hosts, and on a backup restore). An id this version does not know is fetched with the default. Both sides are held to `tests/fixtures/subscription/http-policy.json`.
- **Alternatives considered:** one agent for both clients (the question as asked): whichever was chosen, the other client's subscriptions would have been fetched differently from the next refresh on.
- **Consequences / limitations:** a panel that answers `XrayClient` with a JSON body still does so for a desktop record from before the change; a new desktop subscription gets base64 links where it used to get JSON from such a panel [A].
- **Do not change without reconsidering:** an existing subscription's agent is never changed by an update.
- **Status:** Verified in code and tests (`tests/subscriptionPolicy.test.js`, `SubscriptionsTest`; v1.48.0-beta.10). Not tried against a real panel.

## D-043: The Windows TUN binaries are fetched at build time, pinned twice  (2026-12-04)
- **Context:** `bin/tun2socks.exe` (10,568,192 B) and `bin/wintun.dll` (427,552 B) were committed: 11.0 of the 25.8 MB of a checkout at HEAD (42.6 %). A full clone took many minutes on the owner's connection; a blob-less one took seconds (plan 07 B14).
- **Decision:** the owner chose fetch-at-build plus the blob-less clone in the README (OQ-26). `scripts/fetch-win-tun.js`, electron-builder's `beforePack` (Windows only; also `npm run fetch-win-tun`), downloads upstream's own archives, xjasonlyu/tun2socks v2.6.0 `tun2socks-windows-amd64.zip` and wintun.net's `wintun-0.14.1.zip`, checks each archive's SHA-256, reads the one file out of it and checks that file's size and SHA-256. Both are byte for byte the files the repository carried: `git cat-file -p 53000c2:bin/<file> | sha256sum` matched the file in the archive on 2026-12-04. The two files left the index with `git rm --cached` (b1df796) and are in `.gitignore`; their licences stay tracked. `scripts/check-desktop-package.js` refuses a Windows package whose two binaries are not the pinned bytes.
- **Alternatives considered:** Git LFS (rejected by the plan: a client and a quota for every contributor and CI, and still a rewrite). Rewriting history to drop the old blobs (not done: never without the owner's explicit yes; a blob-less clone skips them anyway). Fetching the latest tun2socks (rejected: the bytes must not change without a pin change).
- **Consequences / limitations:** The first `dist:win` and every Windows release build need github.com and www.wintun.net; either one unreachable, or an archive replaced upstream, fails the build: nothing is packed without the two files. A Windows checkout run with `npm start` has no `bin/tun2socks.exe` until `npm run fetch-win-tun` (the app's downloader can fetch both too). Past commits keep the blobs: only a blob-less clone is small.
- **Do not change without reconsidering:** A new tun2socks or Wintun is a change of both pins (archive and file) in one commit, with the archive's source named. Nothing in the script runs what it downloads.
- **Status:** Verified in code (`tests/winTun.test.js`, `tests/desktopPackage.test.js`) and against the real archives offline. [A] That the Windows leg of `package.yml` fetches them and packs them: its first run is this branch's.

## D-042: One APK per ABI beside a universal one  (2026-12-04)
- **Context:** sing-box and Xray-PattN (about 98 MB raw) exist for arm64 only, yet the one APK carried them to every phone, and every phone downloaded all three ABIs' libraries (plan 07 B16b). Installed apps take the first `.apk` of the latest release (`core/UpdateCheck.kt` until v1.48.0).
- **Decision:** the owner chose per-ABI APKs plus a universal one (OQ-25). `build.gradle.kts` splits by ABI (arm64-v8a, armeabi-v7a, x86_64) with `isUniversalApk`; `ndk.abiFilters` gives way (AGP refuses both) and packaging excludes keep the dependencies' other ABIs out of the universal APK. The release publishes `IRNetFree-<abi>-<v>.apk` and the universal one under its old name `IRNetFree-<v>.apk`; GitHub lists assets by name, so a digit after the dash sorts it before the per-ABI ones and old updaters still find it. Every APK passes every gate the one APK passed (tunnel pieces, no other ABI's code, release certificate, versionCode), and a missing split fails the job. `UpdateCheck` picks the APK of the phone's first `Build.SUPPORTED_ABIS` that has one, else the universal one. The website's Android button takes the arm64-v8a APK, with the universal one linked under it.
- **Alternatives considered:** Drop x86_64 from the release only (the plan's cheaper step; rejected by the owner's answer). Per-ABI versionCode offsets (rejected: D-031, one code made of the version).
- **Consequences / limitations:** Four APKs a release instead of one. An armeabi-v7a or x86_64 phone that follows the website's button gets an APK it cannot install; the link under it and the release page have the others. A 32-bit x86 phone gets the universal one, as before.
- **Do not change without reconsidering:** The universal APK's name: an app installed before v1.48.0 takes the first `.apk` GitHub lists. Per-ABI names must start with a letter after `IRNetFree-`.
- **Status:** Verified in code (`UpdateCheckTest.kt`, `tests/releaseWorkflow.test.js`, `tests/site.test.js`). [A] That AGP builds the four as written and that GitHub keeps listing by name: CI builds them on this branch; the order was read from v1.48.0-beta.6's asset list, not from any GitHub documentation.

## D-041: app.js is split into classic scripts loaded before it, not into modules  (2026-12-04)
- **Context:** `app.js` had grown to 11,502 lines (KI-003). The renderer is plain scripts with no bundler (D-001), and the same files serve the Electron window and the router's page (`server.js`).
- **Decision:** (plan 03 Part C) contiguous ranges of `app.js` move, unchanged, to new classic scripts that `index.html` loads after `ruleValues.js` and before `app.js` (`ui.js` right after `i18n.js`): their functions and top-level names stay the page's globals, so no call site changes. A split file's top-level statements may use only what an earlier script declares, and nothing but an IIFE may declare `$` or `t` again (a load-time `SyntaxError`, D-027). `ui.js` also hands the shared helpers to the self-contained modules as `window.IRNF_UI` (U13). Tests read "what `app.js` did" through `tests/rendererSource.js` `app()` (the split files with `app.js`, listed in `APP_PARTS`).
- **Alternatives considered:** ES modules or a bundler (rejected: a new tool and a build step for the router's page, against D-001); new files loaded after `app.js` (rejected: `app.js`'s own top level calls into the moved code at load); IIFE files exporting through `window` (rejected for the split: every call site would change; kept for U13's shared helpers).
- **Consequences / limitations:** The order of the script tags matters, and a top-level listener's registration order can change with a move (read for C4–C8: KI-100). A new script needs nothing but its tag: `server.js` serves any renderer file with its ETag and gzip, `openwrt/build-ipk.js` takes all of `src/`, and electron-builder's `build.files` all of `src/**/*`.
- **Do not change without reconsidering:** no split file's top level may call into a later file. Keep `APP_PARTS` in step with `index.html`, or the text tests stop seeing the moved code.
- **Status:** Verified in code and tests (`tests/rendererUi.test.js`; `tests/serverRequest.test.js` and `tests/openwrtPackage.test.js` read every script `index.html` loads). [A] The pages in a real window and on a router: owed (KI-100).

## D-040: What both hosts share is a factory over the host's own state  (2026-12-04)
- **Context:** `main.js` and `service.js` kept the same connect code by hand (KI-001, D-005). Both keep their live state in top-level `let`s (`xray`, `tun`, `recovering`, …) that change during a connect, and the desktop opens its store only when Electron is ready.
- **Decision:** (plan 01 Part B) shared code lives in `src/main/host/`. Pure helpers are plain exports (`planInfo.js`, `refusal.js`, `defaultSettings.js`). Code that needs the host's state is a factory, `createX(ctx)`, whose context carries the store as a getter (`store: () => store`), the host's live variables as getters (`live: { get xray() { return xray; } }`) and the platform's hooks (`send`, `resolveHost`, `onTransition`, `killSwitchState`); the host destructures what it returns under the old names. A difference between the hosts is a context value, not a branch on the platform (the router's `ROUTER_FORCED` settings, its defaults, its `remote.json`). Tests read a host with its shared code through `tests/hostSource.js` `withShared`.
- **Alternatives considered:** Passing values instead of getters (rejected: a connect replaces `xray` or `pathCut` while the factory's functions are held). A class per host (rejected: more churn for the same seam). Moving a function that differs between the hosts only by router lines (`muxFor`, `recheckLiveMux`) with a flag (rejected for now: the tests pin those two copies' exact difference; left to step 6).
- **Consequences / limitations:** The factories' functions sit two spaces in, so a test cutting them out ends at `\n  }\n`. Each extraction step is proved by building every plan kind on both hosts before and after (byte-identical), as the owner's routing rule asks.
- **Do not change without reconsidering:** a shared function must build the same config for every plan kind on both hosts (`tests/connectPlansStable.test.js` unchanged). The deliberate host differences (plan 01 "Not drift") stay context values.
- **Status:** Verified in code and tests for Part B steps 1–4 (v1.48.0-beta.8). Steps 5–11 not done (KI-001).

## D-039: A server test uploads 200 KB, and only after a round trip that answered  (2026-12-04)
- **Context:** every Android server test uploaded 800 KB (`Diagnostics.uploadTest`): "test all" over 50 servers sent about 40 MB of mobile data, and a server the round trip could not reach got the upload anyway, whose failure showed as × beside the real one (plan 04 R17).
- **Decision:** the owner's answer to OQ-24, both: the upload is 200 KB (`Diagnostics.UPLOAD_BYTES`), and the upload leg is skipped when the download leg failed (`Diagnostics.uploadAfter`). The result then says the upload was not run (`TestState.upNotRun`, the UP tile's "not run"), never 0 or a failure.
- **Alternatives considered:** only the smaller size; only the skip (OQ-24 offered either).
- **Consequences / limitations:** a 200 KB upload is a coarser figure on a fast link than 800 KB was [A]. An upload that runs and fails is still ×.
- **Do not change without reconsidering:** an upload that was not run is never shown as a number or a failure.
- **Status:** Verified in code and in tests (`net/DiagnosticsTest`, passed in CI runs 47310790151 and 47317392936). Not run on a phone.

## D-038: Each subscription's auto-update switch is real; the interval stays 60 minutes  (2026-12-04)
- **Context:** Android stored `Subscription.autoUpdate` and read it nowhere, and `AppSettings.autoUpdateInterval` had no control (plan 04 C12, OQ-23). The desktop's timer refreshes only subscriptions whose `autoUpdate` is on (`subscription.js` `startAuto`), and each card has its switch.
- **Decision:** the owner's answer to OQ-23: as on the desktop. `SubRefresh.due` refreshes a subscription only when its switch is on; each subscription card has the switch (`SubRefresh.setAutoUpdate`). The interval stays `AppSettings.autoUpdateInterval` (60 minutes) with no new control. Android keeps its wait after a failed refresh (`lastTried`). A record without the field is on (`Subscription.fromJson`, and what the desktop's `add()` writes).
- **Alternatives considered:** drop the field (rejected by the owner); add an interval control (not wanted).
- **Consequences / limitations:** the refresh buttons fetch a subscription whose switch is off. The desktop's `startAuto` filter treated a record without the field as off; since v1.48.0-beta.10 (plan 06 I9) the desktop and the router service read a missing switch as on, give their old records the value they ran with (`migrateStoredSub`), and wait out the interval after a failed refresh by the same rule (`autoUpdateDue`, the shared cases of `tests/fixtures/subscription/http-policy.json`).
- **Do not change without reconsidering:** a subscription whose switch is off is never fetched by auto-update.
- **Status:** Verified in code and in tests (`SubRefreshTest …_C12`, passed in CI runs 47310790151 and 47317392936). Not run on a phone.

## D-037: A Reconnect is a hard reconnect that never leaks  (2026-12-03)
- **Context:** the owner reported that when the network or the app gets into a bad state, Reconnect does not fix it, and the Disconnect + Connect that does leaks; Android users reported frequent drops. A read-only investigation found the state a Reconnect left broken (stale server addresses, a recovery lock without a timeout, a network watcher blind to some changes), no stall rebuild on the desktop, traffic direct during every rebuild with the kill switch off, and an Android stall watch that rebuilt some routing plans in a loop.
- **Decision:** (the owner's D1 to D6) one hard reconnect per platform, for Reconnect by hand and every automatic recovery: block (even with the kill switch off) → tear down what can hold a broken state → the existing connect, unchanged → verify that traffic passes → lift. On Windows the block is scoped to the tunnel's own bypass list, DoH and loopback (the blanket block where that cannot be used); on a router a transient nft table; on Android the TUN held. A failure keeps the block until the user chooses Retry or Unblock (Android: Stop). One rebuild policy shared by the desktop and the service (`src/main/host/rebuildPolicy.js`), the router's limits.
- **Alternatives considered:** a Reconnect that only clears the state, without a block (rejected: the owner's report is the leak); the blanket block alone (kept only as the fallback: under it the core cannot reach its server, so nothing can be verified before lifting); lifting the block after a failure (rejected: D3).
- **Consequences / limitations:** a failed reconnect leaves the device without internet until the user acts; the verify depends on one probe host (KI-083); the scoped rule is unverified on Windows (KI-082); the router's own DNS still leaves during the gap (KI-084). D-030's four tries are unchanged, but what follows them is now the hold, not the end of the session.
- **Do not change without reconsidering:** nothing in the hard reconnect changes what a connect builds (the owner's routing rule; tests compare the builder's input on a connect and a hard reconnect for every plan kind).
- **Status:** Verified in code and in tests (`hardReconnect`, `hardReconnectRouter`, `rebuildPolicy`, `killSwitchWin`, `StallWatchTest`, `TunnelSetupTest`). [A] Its effect on a device: owed.

## D-036: The OpenWrt smoke boots once more when the boot fails, never when the test does  (2026-12-03)
- **Context:** A release waits for the OpenWrt QEMU job (D-033), and that job failed now and then before `guest-smoke.sh` started: an emulated boot whose LAN came late (KI-081). Such a failure says nothing about the package.
- **Decision:** `openwrt/ci/qemu-smoke.js` (`bootWithRetry`) boots at most twice: a failure from QEMU's start up to the downloaded files (no console, no prompt, no LAN, no route, a dropped download, QEMU gone) kills that QEMU, logs `QEMU-SMOKE: boot attempt 1 of 2 failed …` and boots a fresh one. `guest-smoke.sh` and the LuCI check run once, outside the retry: a failure there fails the job. One boot may take 9 minutes, the whole run 38, so the run ends with its own reason before the job's 40.
- **Alternatives considered:** Rerun the job from the Actions tab (the state before: a release tag published nothing until someone did). A retry of the whole job in the workflow (rejected: it would rerun a real test failure too, and a second 20-minute smoke does not fit the 40-minute limit). Only longer waits (rejected alone: a QEMU that hangs or dies at boot is not cured by waiting; they are in as well).
- **Consequences / limitations:** A boot that fails every time still fails the job, after two tries, with both reasons in its last lines. A run that needs the retry takes up to 9 minutes more. A hiccup inside `guest-smoke.sh` (a feed download, say) is not retried here; the guest script retries those itself.
- **Do not change without reconsidering:** Nothing after the start of `guest-smoke.sh` is retried. Two boots plus the slowest smoke seen fit the run's budget, and that budget fits the job's limit (`tests/qemuSmoke.test.js` reads it from `test.yml`).
- **Status:** Verified in code (`tests/qemuSmoke.test.js`) and in CI: both OpenWrt jobs passed at 3298da7 (run 47188838069, 2026-12-03). [A] That it holds over many runs: one green run so far.

## D-035: Android's "proxy" target stays, and means the first server everywhere  (2026-12-03)
- **Context:** Android's stored rules and advanced default use the literal target `proxy` (`Models.kt`, `routeDefault = "proxy"`); the desktop has no such target. ConfigBuilder, Mux and the self-check resolved it to the first server with an outbound, while engine choice and pin learning skipped it (KI-061).
- **Decision:** the owner kept it (OQ-29): `proxy` is the first server with an outbound, in ConfigBuilder, Mux, TunnelSetup, CertPin and EngineChoice alike.
- **Alternatives considered:** migrate stored rules from `proxy` to an explicit server id (rejected by the owner: it changes users' profiles).
- **Consequences / limitations:** a routing profile shared from the phone to the PC with `proxy` in it does not mean the same there (the desktop drops a rule to an unknown target). The eight places that walk a plan's targets remain until plan 04 C7 makes them one.
- **Do not change without reconsidering:** every new walker of a plan's targets resolves `proxy` the same way.
- **Status:** Verified in code (`CertPinTest`, `EngineChoiceTest`).

## D-034: A chain never loses a hop silently  (2026-12-03)
- **Context:** on Android, deleting a server or a group by hand removed its id from every chain, so A → B → C with B deleted connected as A → C, leaving at an exit the user never chose; the same B dropped by a subscription refresh made the chain refuse by name (KI-049g, KI-062). The desktop never pruned.
- **Decision:** the owner chose refusal (OQ-22): every path leaves the id; the chain does not connect, names the hop to fix, and the editor shows it in red.
- **Alternatives considered:** keep pruning on a delete by hand (rejected: a different exit without a word); prune with a notice (rejected: a chain is a route the user built on purpose).
- **Consequences / limitations:** a chain with a deleted hop stays broken until edited.
- **Do not change without reconsidering:** no code path removes a chain's member without the user doing it in the chain editor.
- **Status:** Verified in code (`StoreTest`).

## D-033: A release is published once, after the tests and every build  (2026-12-03)
- **Context:** A tag never ran `test.yml` (it triggers on branches only), and each job of `release.yml` published its own files as it finished. v1.47.5 went out on 2026-11-23 while the Android unit tests were failing on `main`, and stayed so for ten days; one failed build leg would have left a public "latest" release missing a platform (KI-065). The job logs that said why could only be read signed in to GitHub.
- **Decision:** `release.yml` calls the whole of `test.yml` (`workflow_call`) and builds in parallel; one `publish` job, which `needs` the tests and every build, downloads the build artifacts by name and attaches them all in one step with `fail_on_unmatched_files: true`. It is the only job with `contents: write`; every other job reads only, no checkout keeps the token, and the third-party actions of the job that holds the release key are pinned to commits. The APK is read for its native pieces before it leaves its job (`android/scripts/check-apk-contents.sh`, KI-020). Test failures are written as public annotations (Android unit tests, the OpenWrt smoke run), so anyone, and an agent without a login, can read which check failed.
- **Alternatives considered:** Keep per-job publishing and add `needs` to each publish step (rejected: three to four writers still race to create the release, and a failed leg still leaves a partial one). Require a green `test.yml` run on the tagged commit through branch protection (rejected: protection does not apply to tags, and the owner pushes tags by hand). Run only the fast unit tests on a tag (rejected: the probe and QEMU jobs are the only ones that run real cores and a router; a release is when they matter most).
- **Consequences / limitations:** A tag takes as long as the slowest test job (about 20 minutes, the OpenWrt QEMU boot) before anything is published. A flaky test job blocks the release until it is re-run from the Actions tab. A tag pushed while a job is broken publishes nothing; the tag stays, and a new pre-release number is the clean retry. The Android build logs are no longer release assets; they are kept with the run.
- **Do not change without reconsidering:** Nothing but the publish job publishes or writes. Every artifact the release carries is downloaded by name: the test workflow, run inside the release, keeps an untagged OpenWrt package of its own (`IRNetFree-OpenWrt-dev`).
- **Status:** Verified in code (`tests/releaseWorkflow.test.js`). [A] That GitHub runs it as written: the first tag after this change (`v1.48.0-beta.1`) is its first run.

## D-032: The website is built by Actions from site/, with the release read at build time  (2026-11-19)
- **Context:** The owner asked for a GitHub Pages site «شکلی و قشنگ و کامل». Visitors who come for the download may be on a network that blocks or slows third-party hosts.
- **Decision:** `site/` holds the pages (Persian at the root, English under `en/`); `scripts/build-site.js` adds the README screenshots and the logo from where they already are and writes `release.json` from the GitHub API; `pages.yml` deploys with `actions/deploy-pages`, after site changes and after every Build & Release. The pages load nothing from another host: system fonts, inline SVG icons, the release data from their own origin (the browser asks api.github.com only if `release.json` is empty).
- **Alternatives considered:** Pages from `/docs` on main (rejected: `docs/` is the project documentation and Jekyll would publish it). A `gh-pages` branch (rejected: a second history to keep in step, and the screenshots would be copied into it). Asking the API from the browser only (rejected: one blocked host and the buttons lose their files). A web font such as Vazirmatn from a CDN (rejected: a third-party request on every visit; self-hosting it means adding the font files, not done without the owner's say).
- **Consequences / limitations:** A release reaches the page only when Build & Release finishes successfully; a release edited by hand later is picked up at the next site build (or a manual run of Pages). Persian text uses the visitor's system font. The two pages are written by hand, so a change to one has to be made in the other; `tests/site.test.js` fails when their sections or buttons differ.
- **Do not change without reconsidering:** No external script, stylesheet or font. Asset names in `release.yml`/electron-builder and the patterns in `site/assets/site.js` (`SLOTS`) move together.
- **Status:** Verified in code (`tests/site.test.js`).
