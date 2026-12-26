'use strict';
/**
 * The cores' version picker — Settings → Required files → «انتخاب نسخه» /
 * "Choose version" (docs/superpowers/specs/2026-10-03-core-version-picker-design.md).
 *
 * Which releases of a core to offer, how each one is labelled, and the one
 * table of versions this release of the app is verified with. The releases
 * come from the Downloader (GitHub's API, listReleases), the installed version
 * from the core itself (`<bin> version`); nothing here fetches, spawns or
 * writes. createCoreVersionsApi() is the pair of IPC handlers main.js and the
 * router's service.js share — every effect it has goes through what they hand in.
 *
 * «به‌روزرسانی» / Update is not this: it installs the default target —
 * SUGGESTED below, and never anything newer (Downloader.defaultRelease; D-048)
 * — and the weekly updater still does what the user chose there. SUGGESTED is
 * therefore a CEILING for everything automatic: a core release this app was
 * not tested with reaches a user only by their own pick here, where it is
 * labelled so (`newerThanSuggested`). Why: Xray-PattN 26.11.30 removed the
 * outbound format every app release up to v1.48.0 wrote, and "latest stable"
 * handed it to anyone who pressed Update.
 */
const { cmpVersion } = require('./assetUpdater');

/** The cores with a picker. Geo files, tun2socks and wintun keep their single button. */
const CORE_IDS = ['xray', 'xray-pattn', 'sing-box'];

/** Short names for the log. */
const CORE_NAMES = { xray: 'Xray', 'xray-pattn': 'Xray-PattN', 'sing-box': 'sing-box' };

/**
 * ⭐ Suggested — the version of each core this release of the app is verified
 * with. One value per core; each comment says where it was verified.
 */
const SUGGESTED = Object.freeze({
  // XTLS/Xray-core 26.12.22 — GitHub's latest stable (2026-12-22), the first
  // stable official release that reads only the flat outbound form
  // (`settings.vnext` / `servers` refused) and Mux in settings.multiplex:
  // coreCompat.js has written both for every core from its version on since
  // v1.48.1. Also in it: a Chromium-like HTTP/2, a fix in Vision at a TLS
  // record's boundary, mKCP no longer panics on an empty segment, a MASQUE dial
  // is tried again, UDP datagrams too large for Windows. The `blackhole`
  // outbound this app writes for a block rule only warns there. To be verified
  // in CI as 26.11.9 was before it (the `cores` job and its probes, below).
  // 26.11.9 before it — the uTLS fingerprint "chrome" is Chrome 155 now:
  // the core moved to uTLS a13c59f, whose HelloChrome_Auto is HelloChrome_155
  // (#7135, 924a5e78; "untargeted by TSPU yet", the release says), and every
  // config this app writes without a fingerprint of its own says "chrome"
  // (parser.js), so this version alone moves them. `hellochrome_155` is a new
  // explicit name the editor does not offer: Xray-PattN 26.11.1 does not know
  // it. Also in it: a WireGuard endpoint lookup gives up at the connection's
  // deadline (#7323); an inbound that fails to start is closed (#7223); Mux's
  // writes to the underlayer are serialised; XDRIVE (Google Drive) transport
  // work, finalRules' `blockDelay` → `delay` (#7329) and Xray's own TUN on
  // Windows (#7325, #7332), none of which this app writes. Verified in CI as
  // 26.10.31 was before it (the `cores` job and its probes, below).
  // 26.10.31 before it — another emergency security release: a listener on
  // IPv4 MPTCP on Linux was reportedly an easy remote root, and Go 1.24+ turns
  // MPTCP on by default; 26.10.31 turns it off on listeners (#7291, 26.10.29 was
  // withdrawn). It concerns every listener on a LAN: the router (LAN sharing,
  // the transparent proxy, the Users sign-in page) and a phone sharing its
  // connection. It also warns that freedom fragment/noises belong in finalmask
  // (#7242) and ends a WebSocket stream on a normal close frame (#7236). Verified
  // in CI as 26.10.21 was before it (the `cores` job and its probes, below).
  // 26.10.21 before it — an emergency security release: the private keys of
  // eight intermediate certificates (India) were cracked, and the root store the
  // core carries since 26.10.10 (#7105) still trusted their three roots. 26.10.21
  // drops them (#7212) and is built with Go 1.27.3, which filters the bad
  // certificates even where the OS store is old; XTLS withdrew 26.10.10 and
  // 26.10.17 (their release pages are gone) and made 26.10.21 the latest stable.
  // Verified in CI exactly as 26.10.10 was before it: the `cores` job (.github/workflows/
  // test.yml) hands it every config shape this app writes — the plans, the DNS
  // modes, TUN, the v1.18 link forms, the server editor's every field
  // (scripts/validate-configs.js) — through `xray run -test`, the version read
  // from this table, and it is the client of the real-peer WireGuard probe
  // (scripts/probe-wg-base.js). Over 26.9.30 it fixes a gRPC outbound that never
  // redialled after a lost connection (XTLS/Xray-core#6876), two Mux client bugs
  // (#6870, #6822) and Hysteria's QUIC clients outliving the core (#7100); TLS
  // now checks certificates against its own root store, not the OS's (#7105).
  // A plain download installs exactly this (Downloader.defaultRelease, D-048);
  // up to v1.48.0 it was the newer of GitHub's latest stable and this. The next
  // official release removes the nested outbound format and the outbound-level
  // `mux` as Xray-PattN 26.11.30 did (XTLS/Xray-core#7505, #7599, #7364):
  // coreCompat.js already writes the flat form from 25.10.15 on, so 26.11.9
  // gets it too. The oldest official core each part was
  // checked on stays 26.3.27: the DNS block's server objects and the REFUSED
  // hijack rules (dnsBuilder.js), the certificate pins (certPin.js), the
  // finalmask line (xrayManager.js FINALMASK_SINCE), the router's LAN DNS
  // (service.js CORE_DNS_VERIFIED, openwrt/install.sh).
  xray: '26.12.22',

  // patterniha/Xray-core 26.12.25 — Decoy222 again: the decoy is Chrome 120's
  // hello in one packet, the real name is cut across two TLS records as well
  // (cut4, the default; cut3 as 26.12.20 did — dialMode.js SINCE.cut, left out
  // for an older core by forVersion; D-053), at least 30 ms between the decoy
  // and the rest, a connection that stays silent after the decoy is closed and
  // dialled again, `auto` falls back to md5 before ipopt, and on Windows the
  // real hello is sent after the server's SACK and the decoy once more. Upstream
  // merged to 26.12.22. To be verified in CI like 26.12.20 before it: the
  // `cores` job, the decoy222 job on the wire, the grammar on this core, on
  // 26.12.20 and on 26.12.15.
  // 26.12.20 before it — Decoy222 on Windows (the WinDivert driver
  // embedded in xray.exe, loaded as administrator unless `transmitfile`; the
  // TransmitFile path without it) and its embed method on any OS, and a second
  // Decoy222 grammar: hello / swap / get / post / embed, a drop that may be
  // left out, transmitfile — hellostart, hostname and auto-ipopt refused at
  // load (dialMode.js forVersion writes each core its own; D-051). Upstream
  // merged to 2026-12-21: the new ctx mechanism and listener rework, uTLS /
  // REALITY with Chrome's 30 s handshake timeout and no DynamicRecordSizing,
  // XHTTP/2 on its own http2 lib with h2Params, TUN inbound drops multicast.
  // To be verified in CI like 26.12.15 before it: the `cores` job hands it
  // every config shape, the decoy222 job runs it on the wire, and `xray tls
  // decoy222` reads the grammar against dialMode.js (decoy-grammar.js).
  // 26.12.15 before it — the first suggested fork release after the
  // upstream changes that broke every config v1.48.0 and older wrote for it:
  // the nested outbound format (`settings.vnext` / `settings.servers`) is a load
  // error from 26.11.30 (XTLS/Xray-core#7505, #7599) — only the flat
  // `settings: { address, port, … }` is read; the outbound-level `mux` is
  // ignored with a warning from 26.11.24 (#7364) and Mux is `settings.multiplex`
  // of VLESS and VMess only, its fields renamed in 26.12.14 (#4231:
  // maxInnerConns, xudpMaxInnerConns). coreCompat.js writes each core its own
  // form (FLAT_OUTBOUND_SINCE, MULTIPLEX_SINCE); the top-level legacy `reverse`
  // is refused too, which this app never wrote; the `blackhole` outbound only
  // warns. To be verified in CI like the official core: the `cores` job hands
  // it every config shape through coreCompat for its own version.
  // 26.11.1 before it — upstream 26.10.31 (the MPTCP fix above) and the
  // fork's own 26.10.27: sockopt `dialMode` (`oob.<byte>`: a byte sent as TCP
  // urgent data among the first writes, which some DPI boxes lose the ClientHello
  // over), the finalmask `merge` TCP mask (the inverse of a fragment: writes held
  // and sent as one) and the DoH `+one` schemes. Verified in CI like the official
  // core. 26.10.22 before it — upstream 26.10.21's root store (#7212, the
  // same security release) on top of 26.10.19; 26.10.13 still trusted the three
  // roots. Verified in CI like the official core (every
  // config through `xray run -test`) and as the client of the real-peer
  // WireGuard probe, which 26.9.22 failed: from XTLS/Xray-core#6771 until #6804
  // (in the fork from 26.9.24) a WireGuard endpoint that is an IP went to
  // app/dns as a name and came back nil whenever the DNS block names a server —
  // and the app writes WireGuard endpoints as IPs. 26.9.22 is still what the
  // owner's router field rounds ran (v1.16.2: its DNS and open-files fixes);
  // 26.9.1 is where the desktop's DNS hijack rules, certificate pins and chained
  // WireGuard were first verified (dnsBuilder.js, certPin.js,
  // docs/releases/v1.7.2.md).
  'xray-pattn': '26.12.25',

  // SagerNet/sing-box 1.14.11 — the latest stable of the 1.14 line (2026-12-23;
  // "fixes and improvements", as 1.14.9 before it): with Update
  // held at this table (D-048) 1.14.3 would have been where every install
  // stays. Patch releases of the line 1.14.3 was verified on; no config this app
  // writes changes for it. Android bundles it too since v1.51.0
  // (fetch-libs.sh). Verified the same way as 1.14.3, which was
  // verified on a REAL TUN in CI (test.yml `tun-dns`,
  // scripts/tun-dns-probe.js): with the dns_mode "disabled" tunSingbox writes
  // from 1.14 on (by the installed binary's version), a WireGuard's private
  // names reach Xray and no query leaves past the tunnel; the control run
  // without it shows 1.14's hijack. Every TUN config passes `sing-box check` on
  // it in the `cores` job, and it is the WireGuard peer there
  // (scripts/probe-wg-base.js). 1.13.14 stays verified the same way (tun-dns
  // runs both lines) and is still what the macOS app bundles
  // (scripts/build-mac-native.js VERSION — its own TUN config, not tunSingbox's).
  'sing-box': '1.14.11'
});

/** Stable: the 6 newest with this platform's build. With pre-releases: also the 4 newest pre-releases. */
const STABLE_COUNT = 6;
const PRERELEASE_COUNT = 4;

/** A release tag the picker may ask for: `v26.9.22`, `1.13.14`, `v1.15.0-alpha.10`. */
const TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

/**
 * The first version in a tag or in a core's own output, its pre-release part
 * kept: 'v1.15.0-alpha.10' → '1.15.0-alpha.10'; 'Xray 26.3.27 (Xray, …)' →
 * '26.3.27'; 'sing-box version 1.13.14' → '1.13.14'; '' when there is none.
 */
function fullVersion(s) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)/.exec(String(s == null ? '' : s));
  return m ? m[1] : '';
}

const sameVersion = (a, b) => !!a && !!b && cmpVersion(a, b) === 0;

/** GitHub's pre-release flag — or a semver pre-release tag (`-alpha.3`) a release was published without it. */
function isPrerelease(r) {
  return !!(r && (r.prerelease || /-/.test(fullVersion(r.tag_name))));
}

const usable = (r) => !!(r && typeof r === 'object' && !r.draft && fullVersion(r.tag_name));
const newestFirst = (a, b) => cmpVersion(b.version, a.version);

/**
 * GitHub's latest stable release: the tag `/releases/latest` named, or else the
 * newest stable release in the list that is not a draft (what that endpoint
 * would have answered). '' for an empty list.
 */
function latestOf(releases, latestTag) {
  const given = fullVersion(latestTag);
  if (given) return given;
  let best = '';
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!usable(r) || isPrerelease(r)) continue;
    const v = fullVersion(r.tag_name);
    if (!best || cmpVersion(v, best) > 0) best = v;
  }
  return best;
}

/**
 * The picker's cards for one core, newest version first.
 *
 *   releases    GitHub's release objects (tag_name, prerelease, draft,
 *               published_at, assets [{ name, size }]) — raw or trimmed
 *   matchAsset  (assetName) → this platform's archive of the core?
 *   installed   the installed core's version ('' if none, or unreadable)
 *   latestTag   GitHub's latest stable tag ('' if unknown: see latestOf)
 *   suggested   SUGGESTED[core]
 *   prerelease  offer the pre-releases too
 *
 * Offered: the STABLE_COUNT newest stable releases that carry this platform's
 * archive; with `prerelease` also the PRERELEASE_COUNT newest pre-releases; and
 * always the suggested and the installed release when they are in the list —
 * the ⭐ card is the one to go back to, and the installed one says where you
 * are. Never a draft, a release without this platform's build, or a tag
 * without a version; one card per version.
 *
 * Each card: { version, tag, date, size, asset, prerelease, isInstalled,
 * isSuggested, isLatest, action, olderThanSuggested, newerThanSuggested } —
 * `action` is what installing it does to what is there: 'upgrade' |
 * 'downgrade' | 'reinstall', or 'install' when nothing (readable) is
 * installed. `newerThanSuggested`: a release this app was not tested with —
 * offered and never blocked, labelled so in the picker; no automatic path
 * installs it.
 */
function buildCards({ releases, matchAsset, installed, latestTag, suggested, prerelease } = {}) {
  const match = typeof matchAsset === 'function' ? matchAsset : () => false;
  const inst = fullVersion(installed);
  const latest = latestOf(releases, latestTag);
  const seen = new Set();
  const all = [];
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!usable(r)) continue;
    const asset = (Array.isArray(r.assets) ? r.assets : []).find((a) => a && match(String(a.name || '')));
    if (!asset) continue;
    const version = fullVersion(r.tag_name);
    const key = version.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    all.push({ r, asset, version });
  }
  all.sort(newestFirst);
  const pick = new Set([
    ...all.filter((x) => !isPrerelease(x.r)).slice(0, STABLE_COUNT),
    ...(prerelease ? all.filter((x) => isPrerelease(x.r)).slice(0, PRERELEASE_COUNT) : []),
    ...all.filter((x) => sameVersion(x.version, suggested) || sameVersion(x.version, inst))
  ]);
  return all.filter((x) => pick.has(x)).map(({ r, asset, version }) => {
    const cmp = inst ? cmpVersion(version, inst) : null;
    return {
      version,
      tag: String(r.tag_name),
      date: r.published_at || r.created_at || null,
      size: Number(asset.size) || 0,
      asset: String(asset.name),
      prerelease: isPrerelease(r),
      isInstalled: cmp === 0,
      isSuggested: sameVersion(version, suggested),
      isLatest: sameVersion(version, latest),
      action: cmp === null ? 'install' : cmp > 0 ? 'upgrade' : cmp < 0 ? 'downgrade' : 'reinstall',
      olderThanSuggested: !!fullVersion(suggested) && cmpVersion(version, suggested) < 0,
      newerThanSuggested: !!fullVersion(suggested) && cmpVersion(version, suggested) > 0
    };
  });
}

/** Thrown out of installVersion's last step when a connection started while it downloaded. */
function refusedConnected() {
  return Object.assign(new Error('a connection started — the core is not replaced under it'), { refused: 'connected' });
}

/**
 * The two IPC handlers — 'cores:versions' and 'cores:install' — for main.js and
 * the router's service.js, which differ only in what they hand in:
 *
 *   downloader        the Downloader (listReleases, assetMatcher, target, installVersion)
 *   installedVersion  (core) → Promise<string>: the core's own `version` output
 *   busy              () → connected, connecting or rebuilding a connection
 *   afterInstall      (core) → the refresh a download does (versions, stats, binPath)
 *   result            () → { assets, tunAvailable, xrayReady } as after a download
 *   onLog             (line, level)
 *
 * A core is never replaced under a connection: refused while busy() before
 * anything is fetched, and asked again right before the binary is put in place
 * (a connect may start during the download). One install at a time.
 */
function createCoreVersionsApi({ downloader, installedVersion, busy, afterInstall, result, onLog = () => {} }) {
  let installing = null;
  const isBusy = () => { try { return !!busy(); } catch { return false; } };
  const readInstalled = async (id) => { try { return fullVersion(await installedVersion(id)); } catch { return ''; } };
  const where = () => (installing ? { component: installing.component, tag: installing.tag } : null);

  async function versions(arg) {
    const { component } = arg || {};
    if (!CORE_IDS.includes(component)) return { ok: false, error: 'unknown core: ' + component };
    const prerelease = !!(arg && arg.prerelease);
    const installed = await readInstalled(component);
    const out = {
      component, installed, suggested: SUGGESTED[component], latest: '', platform: downloader.target(component),
      prerelease, busy: isBusy(), installing: where(), cards: []
    };
    try {
      const { releases, latestTag } = await downloader.listReleases(component, { force: !!(arg && arg.force) });
      out.latest = latestOf(releases, latestTag);
      out.cards = buildCards({ releases, matchAsset: downloader.assetMatcher(component), installed, latestTag, suggested: SUGGESTED[component], prerelease });
      return Object.assign({ ok: true }, out);
    } catch (e) {
      return Object.assign({ ok: false, error: (e && e.message) || String(e), reason: e && e.rateLimited ? 'rate-limit' : 'network' }, out);
    }
  }

  async function install(arg) {
    const { component } = arg || {};
    const tag = arg && typeof arg.tag === 'string' ? arg.tag.trim() : '';
    if (!CORE_IDS.includes(component)) return { ok: false, error: 'unknown core: ' + component };
    if (!TAG_RE.test(tag)) return { ok: false, error: 'not a release tag: ' + tag };
    if (isBusy()) return { ok: false, refused: 'connected', component, tag };
    if (installing) return { ok: false, refused: 'installing', component, tag, installing: where() };
    installing = { component, tag };
    const name = `${CORE_NAMES[component]} ${tag}`;
    try {
      const res = await downloader.installVersion(component, tag, { beforePlace: () => { if (isBusy()) throw refusedConnected(); } });
      afterInstall(component);
      onLog(`${name} installed (chosen under Required files)`, 'info');
      return Object.assign({ ok: true, component, tag, version: (res && res.version) || fullVersion(tag) }, result());
    } catch (e) {
      if (e && e.refused) return { ok: false, refused: e.refused, component, tag };
      // an Update (or the weekly updater) is writing this core right now: the page says so in its language
      if (e && e.code === 'ECOREBUSY') return { ok: false, refused: 'core-busy', component, tag };
      const error = (e && e.message) || String(e);
      // Windows: the core file held by a latency test or a config check — nothing broke, nothing was replaced
      if (e && e.code === 'ECOREINUSE') {
        onLog(`Installing ${name}: ${error}`, 'warn');
        return { ok: false, component, tag, error, reason: 'in-use', assets: result().assets };
      }
      onLog(`Installing ${name} failed: ${error}`, 'error');
      return { ok: false, component, tag, error, assets: result().assets };
    } finally {
      installing = null;
    }
  }

  return { versions, install, installing: where };
}

/**
 * Update installs SUGGESTED and nothing newer (D-048). A core the user picked
 * by hand ABOVE it stays: pressing Update would otherwise move it down. The
 * line to show when Update leaves the core as it is, '' when Update may run.
 * `currentVersion(id)` is the installed core's own answer (xrayManager.version);
 * an unreadable one is no reason to refuse.
 */
async function keepsNewerCore(id, currentVersion) {
  const suggested = SUGGESTED[id];
  if (!CORE_IDS.includes(id) || !fullVersion(suggested) || typeof currentVersion !== 'function') return '';
  let cur = '';
  try { cur = fullVersion(await currentVersion(id)); } catch { cur = ''; }
  if (!cur || cmpVersion(cur, suggested) <= 0) return '';
  return `${CORE_NAMES[id] || id} ${cur} is newer than ${suggested}, the version this release of the app was tested with: Update leaves it as it is. To change it, choose a version under Required files.`;
}

/**
 * The last Xray-PattN of Decoy222's first grammar (26.12.14–26.12.15; D-051):
 * the `decoy222` CI job holds dialMode.js's old reading against it
 * (scripts/decoy-grammar.js). Never installed by the app; here so the job's
 * cache key (this file's hash) sees it.
 */
const PATTN_DECOY_OLD_GRAMMAR = '26.12.15';
/**
 * An Xray-PattN of the second grammar without cut3 / cut4 (26.12.20–26.12.22;
 * D-053) — what v1.50.0 installed. The same job holds forVersion against it: a
 * cut left in would be read there as part of the decoy's name.
 */
const PATTN_DECOY_NO_CUT = '26.12.20';

module.exports = {
  CORE_IDS, CORE_NAMES, SUGGESTED, PATTN_DECOY_OLD_GRAMMAR, PATTN_DECOY_NO_CUT, STABLE_COUNT, PRERELEASE_COUNT, TAG_RE,
  fullVersion, isPrerelease, latestOf, buildCards, createCoreVersionsApi, keepsNewerCore
};
