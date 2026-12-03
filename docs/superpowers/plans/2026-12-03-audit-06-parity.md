# Audit 06 — Android and desktop out of step: parity fixes and shared fixtures — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read [2026-12-03-audit-00-roadmap.md](2026-12-03-audit-00-roadmap.md) first: it holds the global constraints, the evidence labels and the order between plans.

**Goal:** The same link, subscription, JSON config or routing profile must give the same servers and the same core config on Windows and on the phone. Fix the places where it does not today, and add shared fixtures so the next drift fails a test on both sides (KI-002).

**Architecture:** The Android `core/` package is a hand port of `src/main/*.js` (D-006); the desktop is the specification unless a task says the Kotlin side is the newer, safer one. Part F builds the fixture mechanism first: one JSON file under `tests/fixtures/`, read by a Node test and by a Kotlin JVM test, exactly as `tests/fixtures/routing/` and `tests/fixtures/json/` already work. Parts O (what the builders emit) and I (what the parsers accept) then land each fix with its fixture case.

**Tech stack:** Node `node --test`; Kotlin JUnit 4 (CI-only compile, D-006). Branch `feature/audit-06-parity` from `main`.

**Source of the findings:** static read of commit `c04e45b` (v1.47.5). `D:` is `src/main/`, `A:` is `android/app/src/main/java/com/irnetfree/vpn/`, `AT:` is `android/app/src/test/java/com/irnetfree/vpn/core/`. Nothing was run or compiled.

**The headline [V-audit]:** the link grammar is in step: schemes and the query-key sets per protocol are identical on both sides, and so are the routing rule order, the DNS plan, the mux object, the `coreCompat` thresholds and the WARP constants. The drift is in subscription fetching, JSON-config interpretation, the sing-box translator, engine choice, validation, and merge policy.

## Global constraints for this plan

- A fix lands on the wrong side with a fixture case that both sides read. A fixture that only one side reads is not done.
- "Off means byte-identical": a config with the touched feature off does not change (`tests/configBuilder.test.js` golden guards; `tests/modules.test.js`).
- Rule order is parity-critical. Do not "improve" an order on one side.
- A new config shape goes into `scripts/validate-configs.js` so real cores see it in CI.
- Public repository: fixtures use placeholders only (`example.com`, the documentation IP ranges, generated keys).
- Kotlin: push and read the `android` CI job. Never claim a Kotlin change works from reading.
- Known and not repeated: KI-002, KI-006, KI-008, KI-030, KI-036, KI-040, KI-042, KI-043, KI-049.

Parallel batches: Part F first (F1–F4, one agent). Then the JS-side tasks **{O5, I3, I5, I7}** can run beside the Kotlin-side tasks, which share `core/` files and go **one at a time**: O1 → O6 → O2 → O3 → O7 → O9 → I2 → I4 → the rest.

---

## Part F — shared fixtures (first)

**How the existing mechanism works [V-audit]:** `tests/fixtures/routing/` holds an input and its expected output as plain files (`profile-link.txt` with `profile-payload.json`). `tests/routeShare.test.js` reads them with `fs`; `AT:RouteShareTest.kt:24` reads the same files as `File("../../tests/fixtures/routing/$name")` (the JVM tests run in `android/app`) and fails loudly when a file is missing. `AT:Canon.kt` gives a key-order-independent JSON comparison. No fixture today holds a built config: `ConfigBuilderTest.kt` is 314 lines of inline assertions against the 2,547 lines of `tests/configBuilder.test.js`.

| Task | Fixture | Shape | Read by | Catches |
|---|---|---|---|---|
| F1 | `tests/fixtures/golden/<case>.json` | `{ plan, settings, opts, expect, ignore }`: `expect` is the whole Xray config; `ignore` lists platform-only keys (`metrics`, inbound accounts, `log.access`, `sockopt.interface`, `dns.hosts`). Cases: single global; bypass-ir with custom rules; advanced with a via and a corporate WireGuard; pool with a WireGuard entry; group; chain with relay; cut hello; mux | `tests/configBuilder.test.js`, new `AT:GoldenConfigTest.kt` | O5, O7, O8, O9, O11 |
| F2 | `tests/fixtures/singbox/<case>.json` | record + settings → sing-box config, one per protocol and transport | `tests/singboxBuilder.test.js`, new `AT:SingboxConfigTest.kt` (plan 04 task C15) | O1, O6, O10, O16 |
| F3 | `tests/fixtures/engine/cases.json` | plan + default engine + installed cores → engine or refusal | `tests/engineChoice.test.js`, `AT:EngineChoiceTest.kt` | O2, O3 |
| F4 | `tests/fixtures/pins.json` | Xray, PattN, sing-box, geo tag | a Node test against `D:coreVersions.js` and the text of `android/scripts/fetch-libs.sh` | KI-008 becomes a failing or an explicitly waived test |
| F5 | `tests/fixtures/links/cases.json`, `links/roundtrip.json` | link → canonical record or error; record → share link → record | `tests/parser.test.js`, `AT:LinkParserParityTest.kt` | I7 and future link drift |
| F6 | `tests/fixtures/json/main-outbound-*.json`, `json/singbox-edge.json`, `subscription/reconcile/*.json`, `subscription/http-policy.json`, `routing/invalid/*.json`, `deeplink/cases.json`, `fastest/cases.json` | input → expected | the matching test on each side | I2, I13, I10, I4, I11, I14, I3 |

Start each fixture from what the **desktop** emits today, then run the Kotlin test: every red case is either a task below or a new finding to log in `docs/KNOWN_ISSUES_AND_TECH_DEBT.md`. Record deliberate platform differences in the `ignore` list with a one-line reason, never by deleting a case.

---

## Part O — what the builders emit

### Task O1 (PAR-OUT-1): the sing-box engine must not resolve over plain UDP on Android · ★★★★ · Fable implements · KI-068

- **Evidence [V]:** desktop `D:singboxBuilder.js:76-77` takes the first remote resolver and maps it through `singboxDnsServer`, which gives a DoH URL `{ type: 'https', tag: 'dns-direct', server: … }` (`:424-429`). Android `A:core/SingboxConfig.kt:69-72`: `val dnsServer = s.dnsRemote.mapNotNull { DnsPlan.resolverIp(it) }.firstOrNull() ?: "1.1.1.1"` then `.put("type", "udp").put("tag", "dns-direct").put("server", dnsServer)`.
- **What the user gets [A, not run]:** with default settings every sing-box-engine server on the phone (TUIC and AnyTLS always, Hysteria2 with "allow insecure", any record set to sing-box) has its hostname and its ECH lookup asked in cleartext, off the tunnel. On a network that poisons port 53 the phone fails where the desktop connects.
- **Right side:** desktop. **Change:** port `singboxDnsServer` to Kotlin. Fixture F2. Pinned on the desktop by `tests/singboxBuilder.test.js:9,14`; nothing on Android.

### Task O2 (PAR-OUT-2): plaintext VLESS/Trojan must move to PattN on Android too · ★★★ · KI-069 (adds to KI-040)

- **Evidence [V]:** desktop `D:xrayManager.js:696-700`: when the official core rejects a plaintext config and PattN is installed, it validates on PattN and logs "running it on …". Android has no such path (grep for `prohibited|without TLS` in Android `main`: nothing); `A:vpn/XrayVpnService.kt:2314` takes `chooseEngine` as final [V-audit].
- **What the user gets:** a plaintext server with no core chosen connects on the desktop with PattN installed; on an arm64 phone, which bundles PattN, the in-process core refuses it — and KI-040 records that the same server can test alive there.
- **Change:** a static `needsPlaintextCore(server)` (VLESS or Trojan with `security` none) feeding `chooseEngine` beside `needsPattn`. Fixture F3.

### Task O3 (PAR-OUT-3): a `dialMode` / `merge` mask must not run on the official core · ★★★ · KI-070

- **Evidence [V]:** desktop `D:xrayManager.js:568-581` runs such a config on PattN "whatever core was asked" and refuses by name when PattN is absent; it scans every outbound of the built config [V-audit]. Android `A:core/EngineChoice.kt:176-177`: `single.engine?.takeIf { it.isNotBlank() } ?: if (needsPattn(single)) PATTN …` — the record's own core wins. `A:vpn/XrayVpnService.kt:2350-2352`: "Xray-PattN is not bundled for this device (arm64 only) — using the in-process core" then `engine = EngineChoice.XRAY`.
- **What the user gets [A]:** a record that names `xray`, any non-arm64 phone, or a JSON server whose helper carries the mask dials without the bytes the server expects: "Connected" and nothing passes.
- **Change:** `needsPattn` overrides the record's own core, covers helpers, and refuses by name in both languages when PattN is absent (D-010). Fixture F3. **The two sides pin opposite behaviour today:** `AT:EngineChoiceTest.kt:74` (`…_unlessTheServerNamesACoreOfItsOwn`) against `tests/xrayManager.test.js`; the Kotlin test changes.

### Task O5 (PAR-OUT-5): validate IP and port rule values on the desktop too · ★★ · JS side · KI-071

- **Evidence [V]:** Android `A:core/ConfigBuilder.kt:189-192` filters through `RuleValues.usable("ip", vals)` ("one value the core cannot read refuses the whole config"). Desktop `D:configBuilder.js:1228-1230` passes the values as typed: `field = 'ip'; value = vals;`.
- **What the user gets:** the same routing profile with one bad value (a name in an IP rule) connects on the phone and makes the desktop's core refuse the whole config. KI-049(f) fixed this on Android only.
- **Right side:** Android. **Change:** port `RuleValues` to JS, use it in the advanced and custom rule paths, show the dropped value in the rule editor and log it at connect, as Android does. Mirror: `service.js` uses the same builder. Fixture `tests/fixtures/routing/rule-values.json` read by both.

### Task O6 (PAR-OUT-6): the sing-box `http` / `h2` transport loses its Host on Android · ★★★ · KI-072

- **Evidence [V]:** desktop `D:singboxBuilder.js:400` `if (h.host) tr.host = Array.isArray(h.host) ? h.host : [h.host];`. Android `A:core/SingboxConfig.kt:338-342` writes `type` and `path` only.
- **What the user gets:** an h2/http server behind a CDN, set to sing-box, connects on the desktop and not on the phone. One line. Fixture F2. Pinned on neither side today.

### Task O7 (PAR-OUT-7): a pool must not bring a corporate WireGuard's resolver on Android · ★★ · KI-073

- **Evidence [V-audit]:** desktop `D:configBuilder.js:1922-1923` builds the pool's DNS plan with no `targetResolvers`, pinned by `tests/configBuilder.test.js:1031` ("pool: a corporate WireGuard entry brings no resolver"). Android `A:core/ConfigBuilder.kt:282, 296, 318` passes `targetResolversFor(targets)`.
- **What the user gets:** with a WireGuard that names a DNS among the pool's targets, the phone's `dns.servers` gains the company resolver as a fallback for all lookups.
- **Change:** pass an empty list in `buildPool`. Fixture F1 (pool case).

### Task O8 (PAR-OUT-8): group health check every 30 s on Android, 10 s on desktop · ★ · **owner decision OQ-28**

- **Evidence [V]:** `D:configBuilder.js:1495` `const GROUP_PROBE = { url: 'http://cp.cloudflare.com/', seconds: 10 };` against `A:core/ConfigBuilder.kt:1056` `private const val GROUP_PROBE_INTERVAL = "30s"`. Pinned to different values: `tests/groups.test.js:102`, `AT:GroupsTest.kt:190`. `docs/releases/v1.28.1.md` made the 10 s change for "Desktop and router" [V-audit].
- **Decision:** 10 s on the phone too, or 30 s on purpose for battery. Either way record it as a decision in `docs/DECISIONS_AND_RATIONALE.md`.

### Task O9 (PAR-OUT-9): a resolver through a base must not use the direct dial on Android · ★★

- **Evidence [V]:** `D:configBuilder.js:1028` `const viaChain = (tag) => /^out-chain|@/.test(String(tag));` against `A:core/ConfigBuilder.kt:652` `fun viaChain(tag: String) = tag.startsWith("out-chain")` — the `@` form is missing.
- **What the user gets [A]:** when one WireGuard is a target both directly and through a base, the phone asks its DNS through the direct outbound, the path the base exists to avoid. Pinned on the desktop (`tests/configBuilder.test.js:2446`). Fixture F1 (advanced case).

### Task O4 (PAR-OUT-4): the entry server's name is not resolved or pinned on Android · ★★★ · **owner decision OQ-31**

- **Evidence [V-audit]:** desktop `D:main.js:1233-1266` (`withEntryHostIps`, through `trustedDns`) and `D:configBuilder.js:1339`, `:1370` (`pinEntryHosts`, `dns.hosts`). Android: grep for `entryHost|pinEntryHosts` in `main` returns nothing; `A:vpn/XrayVpnService.kt:2337` resolves WireGuard endpoints only.
- **Assumption, not a finding yet:** the desktop's recursion reason does not apply on Android (the app is outside its own TUN); what is lost is the protection against a poisoned answer for the server's name. Confirm how libv2ray and the PattN subprocess resolve a named server on Android before building anything.

### Task S1: Android's default advanced target is `proxy`; the desktop has no such target · ★★ · **owner decision OQ-29**

- **Evidence [V]:** `A:core/Models.kt:360` `val routeDefault: String = "proxy"`; `D:main.js:268` `routeDefault: '',`. On the desktop `proxy` is an unknown id: a rule to it is dropped and a default of it is refused (`D:configBuilder.js:887-902, 928-935` [V-audit]). On Android it means "the first server" in three places and is skipped in two (plan 04 task C7).
- **Why it matters:** a routing profile shared between phone and PC (`RouteShare`) does not mean the same thing on both.
- **Decision:** keep `proxy` on Android as a documented alias, or drop it and migrate stored rules.

### Smaller Part O tasks

| Task | Finding | Evidence | Right side / change | Tier |
|---|---|---|---|---|
| O10 | PAR-OUT-10: the sing-box engine never cuts the hello on Android | `D:singboxBuilder.js:171` `tls.record_fragment = true`; `A:vpn/TunnelSetup.kt:139-141` says the sing-box cut "is not proved on Android"; `A:core/SingboxConfig.kt:94` takes no cut argument [V-audit] | deliberate in code but missing from KI-030's text: add it there; build it when a device can prove it (the bundled 1.13.14 has `record_fragment`) | ★★★ |
| O11 | PAR-OUT-11: `routingMode: direct` still offers the WireGuard's resolver on Android | `D:configBuilder.js:1296` `if (exitTag !== 'direct') targets.push(…)`; `A:core/ConfigBuilder.kt:87-90` adds it unconditionally [V-audit] | desktop; fixture F1 | ★ |
| O12 | PAR-OUT-12: refusals are English-only on Android and one is worded differently | `D:configBuilder.js:1207-1216`, `D:engineChoice.js:99-121` branch on `lang`; `A:core/ConfigBuilder.kt:151-153`, `A:core/EngineChoice.kt:136-146` are fixed English [V-audit] | with plan 05 task A12 | ★ |
| O13 | PAR-OUT-13: test configs treat WireGuard differently | `A:core/ConfigBuilder.kt:1196-1199` widens AllowedIPs, sanitises the address and applies endpoint IPs; `D:configBuilder.js:1994-2000` does none [V-audit] | read `main.js` ping code first (not read); the effect is an assumption | ★★ |
| O14 | PAR-OUT-14: WireGuard endpoint names inside a JSON server's helpers are resolved on Android only | `D:configBuilder.js:328-336` reads `s.outbound` only; `A:core/ConfigBuilder.kt:692` visits `extraOutbounds` [V-audit] | Android; the desktop's own comment at `D:engineChoice.js:149-169` says a named endpoint can kill the core | ★★ |
| O15 | PAR-OUT-15: no shared word list between the two i18n tables | 121 key names exist on both sides; 56 differ in English, 47 in Persian (Cancel `انصراف` / `لغو`; Routing `مسیریابی` / `روتینگ`; `lan.title` "Allow LAN" / "LAN sharing") [V-audit, by script] | a small shared glossary JSON (term → fa, en) asserted by a Node test and `I18nTest.kt` | ★ |
| O16 | PAR-OUT-16: sing-box translator edge cases | WebSocket Host: `D:singboxBuilder.js:381` also reads lower-case `headers.host`, `A:core/SingboxConfig.kt:326` does not; empty strings: `u.security \|\| 'auto'` against `optString(key, default)`, which keeps an empty string that is present [V-audit] | desktop; fixture F2 | ★ |
| G1 | Geo data ages on the phone: pinned inside the APK, no updater | `android/scripts/fetch-libs.sh:145` `GEO_TAG="${GEO_TAG:-202609152354}"` [V]; the desktop uses `releases/latest` weekly (`D:downloader.js:32`, `autoUpdateAssets: 'geo'`) [V-audit] | **owner decision OQ-30**: bump the tag per release (a line in the release checklist and in F4), or add an in-app geo refresh | ★ / ★★★ |

---

## Part I — what the parsers and stores accept

### Task I1 (PAR-IN-1): one subscription User-Agent, decided · ★ once decided · **owner decision OQ-27** · KI-074

- **Evidence [V]:** desktop `D:subscription.js:474` `headers: { 'User-Agent': 'XrayClient/1.0 (subscription)' }`; Android `A:core/Subscriptions.kt:184-185` `.header("User-Agent", "v2rayNG/1.9.5")`. `D:jsonImport.js:5` says "A panel answers this app's User-Agent with JSON" [V-audit].
- **What the user gets [A, depends on the panel]:** the same URL can give JSON servers on Windows and plain links on the phone, with different counts and names.
- **Change:** one constant in a shared fixture (F6 `http-policy.json`), asserted by both. Pinned on the desktop only (`tests/subscription.test.js:881`).

### Task I2 (PAR-IN-2): pick an Xray JSON config's main outbound by the same rule · ★★★ · KI-075

- **Evidence [V]:** desktop `D:jsonImport.js:97` `MATCHERS = ['domain', 'ip', 'port', 'sourcePort', 'source', 'sourceIP', 'localIP', 'localPort', 'protocol', 'inboundTag', 'user', 'attrs', 'process', 'vlessRoute']`; Android `A:core/JsonImport.kt:60` `RULE_KEYS = listOf("domain", "ip", "port", "sourcePort", "protocol", "inboundTag", "user", "attrs")` and `:258` `networkIsAll(r.opt("network")) || RULE_KEYS.none { … }` — a rule with `network: "tcp,udp"` plus a domain counts as a catch-all on Android. The desktop also exempts `port` when it is `0-65535` (`:108`) [V-audit].
- **What the user gets:** a multi-outbound JSON config can import as a different server, or as one server instead of one per balancer member.
- **Right side:** desktop. **Change:** port `isCatchAll` / `catchAllRule` exactly (`anyPort` and `coversBoth` already exist in the Kotlin at `:361-368` but are used only in `ruleInfo`). Fixture F6 `json/main-outbound-*.json`.

### Task I3 (PAR-IN-3): desktop "Auto (fastest)" must not pick a server whose real test failed · ★★ · JS side · KI-076

- **Evidence [V]:** `src/renderer/app.js:2197-2199` `const real = p.real && p.real.ok ? p.real.ms : null;` … `key: real != null ? real : (tcp != null ? 100000 + tcp : null)` — a failed real test falls back to the TCP time. Android `A:core/Fastest.kt:81` `if (real != null) return real.takeIf { it >= 0 }` — a failed real test is no candidate; its comment names the incident [V-audit].
- **What the user gets:** when every real test fails, Windows connects to the quickest TCP handshake; the phone says none answered.
- **Right side:** Android. **Change:** `bestServerId` in the renderer. Fixture F6 `fastest/cases.json`.

### Task I4 (PAR-IN-4): Android must not follow an https subscription to http · ★★ · KI-077

- **Evidence [V]:** desktop `D:subscription.js:443` `throw new Error('refused redirect from https to http')`; Android `A:core/Subscriptions.kt:98-101` `.followRedirects(true).followSslRedirects(true)` with a 35 s call timeout against the desktop's 60 s; any 2xx is accepted against the desktop's 200 only; the cap is 16 M characters against 8 MiB [V-audit].
- **What the user gets:** the subscription token travels in clear on the phone after such a redirect.
- **Change:** `followSslRedirects(false)` or an interceptor porting `redirectTarget`. Fixture F6 `http-policy.json`. The OkHttp redirect cap itself was not read.

### Task I7 (PAR-IN-7): the desktop must refuse links the phone refuses · ★ · JS side · KI-078

- **Evidence [V]:** `D:parser.js:311-315`: `const atIdx = beforeQ.lastIndexOf('@'); const uuid = beforeQ.slice(0, atIdx);` with no check for `-1`, and `const port = parseInt(portStr, 10) || 443;` with no range check. Android `A:core/LinkParser.kt:1126-1128` throws "port … is out of range (1–65535)" and `:149` throws for a missing user id [V-audit].
- **What the user gets:** Windows imports a server with a junk id or port 99999 and the core later refuses the whole config; the phone rejects that one line. KI-049(i) records the Android half.
- **Change:** the same two refusals in `parser.js`, per line, in both languages. Fixture F5 (negative cases). Pinned on Android (`AT:LinkParserParityTest.kt:205-214`).

### Smaller Part I tasks

| Task | Finding | Evidence | Right side / change | Tier |
|---|---|---|---|---|
| I5 | PAR-IN-5: a refresh moves the subscription's servers to the end on the desktop | `D:subscription.js:602` `this.opts.setServers(others.concat(fresh));`; `A:core/SubRefresh.kt:348-353` `replace()` keeps the place [V] | Android; port `replace` | ★ |
| I6 | PAR-IN-6: Android never reports link keys it does not read | `D:parser.js:1945-1958` `unreadLinkKeys`, logged at `D:main.js:469`; nothing in Android `main` [V] | desktop; port `LINK_KEYS`, pin with a shared key list | ★★ |
| I8 | PAR-IN-8: no mid-session healing of a rotated pinned certificate on Android | `D:certPin.js:153` `PIN_MISMATCH`, `:162-197` `PinWatch`, `D:main.js:1151-1162`; nothing in Android `main` [V]; only the 6 h recheck at connect (`A:core/CertPin.kt:212-214`) | desktop; needs the core's log line on Android [A] | ★★★ |
| I9 | PAR-IN-9: auto-update is a timer with a per-subscription switch on the desktop, screen-open only on Android | `D:subscription.js:643-651`; `A:ui/MainActivity.kt:3766-3770`; `Subscription.autoUpdate` stored but unread (`A:core/Models.kt:250`); the desktop has no back-off on failure, Android has (`A:core/SubRefresh.kt:384-385`) [V-audit] | **OQ-23**; port the back-off to the desktop | ★★ |
| I10 | PAR-IN-10: what survives a refresh differs | rename inferred from the old link on the desktop only (`D:subscription.js:314`); after a handshake change the desktop keeps every recorded `USER_FIELDS` entry (`:144-160`), Android keeps six (`A:core/SubRefresh.kt:313`); strict identity includes the fingerprint on Android only [V-audit] | fixture F6 `subscription/reconcile/*.json`, then decide per row | ★★ |
| I11 | PAR-IN-11: route-share validation is looser on Android; `process` rules vanish silently | `D:routeShare.js:35` `RULE_TYPES = ['ip', 'domain', 'port', 'process']` [V], `:214` throws on an unknown kind; `A:core/RouteShare.kt:172-177` has no type check and `A:core/ConfigBuilder.kt:207` skips unknown kinds [V-audit] | the Android preview must name the rule kinds it cannot run; align `chains` and the key regex | ★★ |
| I12 | PAR-IN-12: address swap lacks TUIC and AnyTLS on Android | `D:addressSwap.js:25` lists `'tuic', 'anytls'`; `A:core/AddressSwap.kt:31` does not [V] | desktop; no test on either side today | ★ |
| I13 | PAR-IN-13: sing-box JSON import edge cases | a missing `server_port` becomes 443 for every protocol on the desktop (`D:jsonImport.js:381`) but a per-protocol default on Android; WireGuard `address` / `allowed_ips` as a string and `reserved: "1,2,3"` are read on the desktop only; SOCKS with `tls.enabled` is refused on the desktop, imported as plain on Android (`A:core/JsonImport.kt:830`) [V-audit] | per row in fixture F6 `json/singbox-edge.json`; the SOCKS-over-TLS row is the one that matters (a silent downgrade) | ★★ |
| I14 | PAR-IN-14: deep-link details | a config link's name from its `#remark`, a 65,536-char cap and lower-cased keys on the desktop only; `A:core/DeepLink.kt:163` uses `Character.digit`, which `LinkParser.kt:1170-1178` replaced because it accepts other scripts' digits [V-audit] | fixture F6 `deeplink/cases.json` | ★ |
| I15 | PAR-IN-15: stored record shapes are not interchangeable | `_edited` against `edited` with different field names; nested `usage` against flat fields; store keys `subscriptions` / `activeServerId` against `subs` / `selection`; `certPinAt` ISO against `Date.toString()` [V-audit] | nothing breaks today (Android has no backup or restore); write the mapping down before any phone-to-PC backup is built | ★★ |
| I16 | PAR-IN-16: JSON detection, names and error text | several JSON values in a row are read on Android only; Clash recognised by `proxy-providers:` on Android only; a parse error carries the whole line on the desktop (`D:parser.js:2005`) and 24 characters on Android [V-audit] | low; the whole-line error text reaches the log on the desktop: trim it as Android does | ★ |

One-liners [V-audit]: `Subscription-Userinfo` accepts only `^\d+$` values on the desktop and any `toLongOrNull` on Android; `streamToQuery` on Android reads only `headers.Host`, not `host`; `makeProxyServer` sets `raw` and trims credentials on the desktop only. The default subscription name is the host on the desktop (`D:subscription.js:558`) and a URL prefix on Android (plan 05 task A1).

---

## Core pins [V-audit]

| Component | Desktop | Android | State |
|---|---|---|---|
| Xray | 26.11.9 (`D:coreVersions.js:73`) | libv2ray `v26.11.9` (`fetch-libs.sh:38`) | in step |
| Xray-PattN | 26.11.1 | `v26.11.1` (`fetch-libs.sh:131`) | in step |
| sing-box | 1.14.3 | `v1.13.14` (`fetch-libs.sh:93`) | KI-008. Detail: the desktop's two 1.14 gates are desktop-only features and everything `SingboxConfig.kt` writes is 1.12-level, so nothing it emits is refused by 1.13.14 |
| Geo data | latest, weekly | pinned in the APK | task G1 |
| `coreCompat` thresholds | 26.1.31, 26.6.1, 26.3.23, 26.9.9, 26.10.5 | identical (`A:core/CoreCompat.kt:27-31`) | in step |

## Compared and found in step [V-audit]

Scheme set and link query keys per protocol; `buildStreamSettings` / `buildStream`; share-link field sets per protocol; base64 subscription detection; the ten reconcile passes and their order; an empty response keeps the servers on both sides. Simple-mode and advanced rule order; pool order; the DNS plan (servers, `queryStrategy`, in-country pair, `dns-out` and its rule position); `applyCertPin`; fragment and noise dialers with presets; group expansion apart from the interval; chain relay sets; policy levels and stats flags; sniffing `destOverride` and exclusions; the mux object and TTLs; `takesCut` conditions; all three `CoreCompat` adapters; engine choice for MASQUE, TUIC / AnyTLS and groups; the `GroupEvictor` constants and state machine; CertPin `wantsPin`, `normalizePin`, the 5 s probe and 6 h recheck; `ServerFieldsTable.kt` against `serverFields.js` (header, 109 ids, 10 fields spot-checked; the staleness test exists).

**By design, not drift:** no `bindDirectDials`, system proxy, leak guard, LAN users, multi-internet or raw-JSON mode on Android; session credentials on its local inbounds; no metrics listener without a group; `log.access: none`. Per-app uses process names on the desktop and package names on Android.

## Not covered by the audit

`core/Masque.kt` against its desktop counterpart; the WARP registration flow line by line; `groupLive.js` against the live half of `GroupEvict.kt`; `ServerEditor.apply` / `read` field by field against `applyServerEdits` / `editFields` (`ServerEditor.kt` hand-duplicates a `Fields` class and an `EDITABLE` list beside the generated table: not audited for drift); `applyJsonEdits`; RouteShare `previewImport` / `applyImport`; `store.js` against `Store.kt` persistence semantics; one row of the suspect-IPv4 lists in `trustedDns.js:38` / `TrustedDns.kt:35`.
