'use strict';
/**
 * Headless core service — the same functionality as the Electron app's main
 * process, but with NO Electron dependency, so it runs on a GUI-less Linux
 * server. It reuses every backend manager from ../main/* verbatim and exposes a
 * single `invoke(channel, arg)` dispatcher that mirrors the Electron IPC handlers
 * (see main.js). Events are pushed through `onEvent`.
 *
 * The desktop-only bits (tray, taskbar overlay, dialog, "relaunch as admin",
 * Windows LAN firewall / kill switch) are intentionally omitted or no-oped.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const { parseMany, parseLink, unreadLinkKeys, unreadText, makeWireguardServer, makeProxyServer, createServer, applyServerEdits, buildShareLink, migrateStoredServer, parseWireguardConf } = require('../main/parser');
const { createRouteWatch, deadRouteNotice } = require('../main/routeWatch');
const { createRebuildPolicy, STALLED } = require('../main/host/rebuildPolicy');   // how often a connection is rebuilt by itself (both hosts)
const { verifyTunnel } = require('../main/host/reconnect');                       // the check after a rebuild (both hosts)
const { pathReadsHello, wouldCut } = require('../main/helloCut');
const { buildConfig, buildTestConfig, buildMultiTestConfig, resolverBypassIpsOf, echResolverIpsOf, wgEndpointHosts, pinnedEntryIps, entryHosts, buildRawConfig, rawServerOf, rawModeNotes, entryAddressesOf, rawApplies, dialerTagsOf, unreadableRuleNote } = require('../main/configBuilder');
const { latencyTest, testsAlone, udpOnly } = require('../main/latencyTest');
const { adapterDnsServers, guardPeers, resolverIp, routerDnsTuning } = require('../main/dnsBuilder');
const { buildSingboxConfig } = require('../main/singboxBuilder');
const { engineFormat } = require('../main/engines');
const { chooseEngine, testEngineFor, isSingboxOnly, singboxOnlyError } = require('../main/engineChoice');
const { spoofsSni, singboxSpoofs, spoofElevated, sniSpoofError } = require('../main/sniSpoof');
const { muxMode, muxCandidates, decideMux, probeMux, rememberVerdicts, markRecheck, muxFingerprint, PROBE_PARALLEL } = require('../main/mux');
const { resolveHost } = require('../main/trustedDns');
const { fetchLeafPin, pinTargets, directServers, staleCertPins, recheckDue, PinWatch } = require('../main/certPin');
const { assetStatus: scanAssets, downloadedFileNames } = require('../main/assets');
const { geoTokensOf, checkGeoTokens } = require('../main/geoCheck');
const { XrayManager, getFreePort, getFreePorts, versionBelow, portKeeper } = require('../main/xrayManager');
const { refusalOf } = require('../main/host/refusal');   // what a connect says when the core did not pass its config (both hosts)
const { routedWgResolvers } = require('../main/host/planInfo');   // the "managed DNS off" warning's resolvers (both hosts)
const { setSystemProxy, useProxyJournal, repairSystemProxy, restoreSystemProxySync } = require('../main/sysproxy');
const { tcpPing, httpThroughProxy, uploadThroughProxy, ipInfo, pLimit } = require('../main/netutils');
const { Store } = require('../main/store');
const { SubscriptionManager, serverIdentity } = require('../main/subscription');
const { TunManager, isOwnTunInterface, TUN_GW } = require('../main/tunManager');
const { TunSingbox, singboxVersionOf } = require('../main/tunSingbox');
const { NativeMacTun } = require('../main/nativeMacTun');
const { recoverMacNetwork } = require('../main/macRecovery');
const { collectDiagnostics } = require('../main/connectionDiagnostics');
const { stopTrackedTunnels, releaseGuardChecked, releaseStrandedGuard } = require('../main/tunnelCleanup');
const { stepTimer } = require('../main/stepTimer');   // the connect's and the disconnect's timings, at log level debug
const tunPlatform = require('../main/tunPlatform');
// the per-app split (tunApps.js decides) and each listed app's own config (tunAppTargets.js)
const { appsForTun } = require('../main/tunApps');
const { createPerApp, missingInbounds, blockRoutes, describeApps } = require('../main/tunAppTargets');
const { LeakGuard } = require('../main/leakGuard');
const { DnsGuardWatch } = require('../main/dnsGuardWatch');
const { StatsPoller, SilenceWatch, GroupHealthWatch, WgHopWatch } = require('../main/stats');
const { GroupEvictor } = require('../main/groupEvict');
const { applyLive } = require('../main/groupLive');
const { UsageMeter, grandTotal, usageKeepIds } = require('../main/usage');
const { Downloader } = require('../main/downloader');
const { listProcesses, collectProcessIps, pruneProcCache, ProcWatcher } = require('../main/procRouter');
const { pendingReconnectKeys, snapshotApplied } = require('../main/settingsMeta');
const { migrateSettings } = require('../main/settingsMigrate');
// the extensions (installed or not, in use or not) — the renderer's own registry
const MODS = require('../renderer/modules');
const { migrateProfiles, mirrorToSettings, mirrorFromSettings, isAdvancedSelection, profileIdOf, selectionIdOf, resolveBaseTargets, advancedTargets, resolveProcessRules, liveRoutingOf, routingPendingKeys } = require('../main/routingProfiles');
const { NetWatcher, fingerprint } = require('../main/netWatcher');
const { createWanWatcher, decide: decideWanChange } = require('../main/wanWatch');
const { exportBundle, importBundle } = require('../main/backup');
const { createRouteShareApi } = require('../main/routeShare');
const { AssetUpdater } = require('../main/assetUpdater');
const { CORE_IDS, createCoreVersionsApi } = require('../main/coreVersions');
const { warpHandler } = require('../main/warp');
const { normalizeGroups, groupRecordsById, isGroupRecord, serversOf } = require('../main/groups');
// several internets used together: the settings' shape, the machine's internets, and each one's data cap
const { normalizeMultiWan } = require('../main/multiWan');
const netLinks = require('../main/netLinks');
const { createMultiWanQuota, mergeLinks } = require('../main/multiWanMeter');
// users and devices on the LAN (module lanUsers): its channels, the build's input and its usage meter
const { registerLanUsers } = require('../modules/lanUsers/ipc');
// the tunnel's live connections by program (the Logs page's Connections tab)
const { createConnectionsWatch } = require('../main/connectionsWatch');
const { createSiteUsage, deviceTable, deviceOfSource, ROUTER_LIMITS } = require('../main/siteUsage');
// OpenWrt: the router as the LAN's tunnel — the gateway backend and the device
// list (docs/superpowers/specs/2026-09-23-openwrt-port-design.md). main.js is
// deliberately NOT given this: Electron never runs on a router.
const { isOpenwrt, lanInterface, lanDevices, lanDeviceAddresses, validMacs, ownOrphanCores, normalizeCidrs } = require('../main/openwrtNet');
const { TunOpenwrt } = require('../main/tunOpenwrt');
// the users module's transparent mode around that gateway: sign-in page, per-user configs, caps by MAC
const { createLanRouter } = require('../modules/lanUsers/router');
const { createKillSwitch } = require('../main/killSwitchOpenwrt');
const { createLogRing } = require('./logRing');
const tcpNet = require('net');

/**
 * Resolves true once 127.0.0.1:port accepts a TCP connection, false at the
 * deadline — or as soon as `opts.stop()` says there is no point (the core
 * that would open it is gone).
 */
function waitForLocalPort(port, ms, opts = {}) {
  const deadline = Date.now() + ms;
  const stop = typeof opts.stop === 'function' ? opts.stop : () => false;
  const tryOnce = () => new Promise((resolve) => {
    const s = tcpNet.connect({ host: '127.0.0.1', port, timeout: 1000 });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => { s.destroy(); resolve(false); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
  });
  return (async () => {
    for (;;) {
      if (await tryOnce()) return true;
      if (Date.now() >= deadline || stop()) return false;
      await new Promise(r => setTimeout(r, 300));
    }
  })();
}

const DEFAULT_SETTINGS = {
  // the 30000s, away from the 10808/10809/10085 every other Xray client takes
  // (v2rayN, v2rayNG, Nekoray…): two clients on one machine fought over them.
  // A store from before keeps its own choices — settingsMigrate.js moves only
  // the old defaults, once (`portsMoved`).
  socksPort: 30808,
  httpPort: 30809,
  allowLan: false,           // loopback only, like the desktop. `ssh -L` reaches a loopback
                             // bind fine; 0.0.0.0 would make the auth-less SOCKS port an
                             // open relay on a VPS. The user opts in under Settings → LAN.
  routingMode: 'global',
  blockAds: true,
  enableSniffing: true,
  // name resolution (see dnsBuilder.js): remote over DoH through the tunnel,
  // an in-country resolver for bypass modes, every port-53 packet answered by
  // the core. `dnsManaged:false` restores the old "use these servers" behaviour.
  dnsManaged: true,
  dnsRemote: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'],
  dnsDirect: ['178.22.122.100', '185.51.200.2'],
  ipv6: false,
  logLevel: 'warning',
  apiPort: 30085,
  directPorts: [],           // local ports that leave outside the VPN (directPorts.js)
  siteUsage: false,          // traffic by site (siteUsage.js): the API and the sniff, only when asked
  portsMoved: true,
  systemProxy: false,        // headless: no desktop session to set a system proxy for
  // Whole-system tunnelling is the point of the app, so it is the default.
  // It needs a backend (sing-box, or the legacy tun2socks) and admin rights;
  // when either is missing the connect refuses with a message that says what
  // to install rather than silently falling back to proxy-only, which looked
  // like it had worked while half the machine was still outside the tunnel.
  tunMode: true,
  // TUN backend: sing-box (auto_route, v4+v6) when installed, else tun2socks.
  // 'native-macos' is opt-in only, on every platform and every build: its root
  // LaunchDaemon is registered from Settings, never by a default that would
  // change under a Mac user who never opened this page.
  tunBackend: 'sing-box',
  // leak guard under TUN: 'off' | 'standard' (adapter DNS override) | 'strict'
  // (+ strict_route and a firewall for everything off the tunnel)
  leakGuard: 'standard',
  // who answers DNS inside the sing-box TUN (tunSingbox.tunDnsModeFor): 'app' —
  // sing-box 1.14+ gets dns_mode "disabled" and every query reaches Xray — or
  // 'core', sing-box's own default (1.14+: it answers them itself). Never 'core'
  // under the strict guard; the router's is always the app's.
  singboxDns: 'app',
  // proxy mode only: block outbound UDP except :53 on physical adapters (WebRTC)
  blockUdpInProxyMode: false,
  // per-app split under the sing-box TUN (see tunApps.js): 'off' | 'exclude'
  // (these apps go around the tunnel) | 'only' (only these apps use it), over
  // process names as the OS shows them. Refused without sing-box, and refused
  // at the strict guard level, which promises nothing leaves outside the tunnel.
  tunAppMode: 'off',
  tunApps: [],
  // …and the config each listed app rides (see main.js; never on a router — no process behind a forwarded packet)
  tunAppTargets: {},
  autoUpdateSubs: true,
  autoUpdateInterval: 60,
  customRules: [],
  advancedRouting: false,
  // apply routingMode (bypass Iran/China…) UNDER the advanced rules as well —
  // off keeps the old behaviour, where advanced routing ignored the mode
  advancedUseMode: false,
  routeRules: [],
  routeDefault: '',
  procRouteWatch: false,
  killSwitch: false,
  // recover automatically when the machine's network changes (read live, so it
  // needs no reconnect to take effect)
  autoReconnectOnNetworkChange: true,
  // desktop notifications for drops, recoveries and the kill switch (read live)
  notifications: true,
  // start with the OS (desktop-only) and connect to the last server on launch
  launchAtLogin: false,
  autoConnect: false,
  // OpenWrt gateway: the devices (by MAC) that go around the tunnel. Applied
  // live to the running gateway — deliberately NOT a reconnect key.
  lanBypassMacs: [],
  // OpenWrt gateway: refuse QUIC (UDP 443) from the LAN so browsers use TCP,
  // which every proxy carries. Applied live. The router turns it on by default.
  lanBlockQuic: false,
  // weekly refresh of the downloaded files, never under a live tunnel — but a
  // router, connected day and night, takes it in its quiet hours (03:00-05:00)
  // and reloads its core on the new files (see assetUpdater below):
  // 'off' | 'geo' (the data files only — the default) | 'all' (the cores too)
  autoUpdateAssets: 'geo',
  // which surfaces the window shows: 'simple' hides chains, the pool, the log
  // page and the custom-rule editor. A view preference only — renderer-owned,
  // never baked into a config, so it needs no reconnect.
  uiMode: '',
  // which of the three looks the window wears (renderer-only, like theme)
  skin: 'console',
  theme: 'dark',
  defaultEngine: 'xray',
  // several internets used together (multiWan.js): off, no links, until the
  // user turns it on in Settings. Written into the config: a reconnect key
  // (its data caps excepted — settingsMeta.js). The desktop's is the same.
  multiWan: {
    enabled: false,
    mode: 'balance',
    links: [],
    split: { up: '', down: '' }
  },
  // the extensions installed (src/renderer/modules.js): id → true. A new
  // store has none and is migrated already; a store from before gets what it
  // uses, once (migrateModulesStore). The desktop's is the same.
  modules: {},
  modulesMigrated: true,
  // mux on the servers' own outbounds (mux.js): 'auto' tests each ws /
  // httpupgrade server once and muxes it where it works, 'on' every such
  // server untested, 'off' never — the default: nothing changes unless the
  // user turns it on. Written into the config: a reconnect key.
  mux: 'off',
  lang: 'fa'
};

/** The official core the LAN's DNS plan was verified on (dnsBuilder.js: the hijack's `rules` form). */
const CORE_DNS_VERIFIED = '26.3.27';
/** Public anycast resolvers — no in-country resolver for a bypass mode (Google, Cloudflare, Quad9). */
const PUBLIC_ANYCAST_DNS = new Set(['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112', '2001:4860:4860::8888', '2001:4860:4860::8844', '2606:4700:4700::1111', '2606:4700:4700::1001', '2620:fe::fe', '2620:fe::9']);

function defaultDataDir() {
  const base = process.env.IRNETFREE_DATA
    || (process.platform === 'win32'
      ? path.join(process.env.APPDATA || os.homedir(), 'IRNetFree')
      : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'irnetfree'));
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function createService(opts = {}) {
  // Test seams — tests/serviceGateway.test.js drives the real connect, boot
  // and recovery paths with every one of these faked (tests/gatewayFakes.js):
  // nothing is spawned or bound, and the machine's proxy / routes are never
  // touched. Production passes none of them.
  const deps = opts.deps || {};
  // IRNETFREE_NO_SYSTEM_PROXY=1: never touch the machine's system proxy — a
  // TEST-ONLY switch, for a server started by the test suite, whose Ctrl+C
  // reaches it and runs shutdown(). Said once at start: set anywhere else, a
  // "System proxy enabled" line would otherwise be the only thing to go by.
  const noSystemProxy = process.env.IRNETFREE_NO_SYSTEM_PROXY === '1';
  if (noSystemProxy && !deps.setSystemProxy) console.warn('  ! IRNETFREE_NO_SYSTEM_PROXY=1 — the system proxy is never touched (a test-only switch)');
  const setProxy = deps.setSystemProxy || (noSystemProxy ? async () => {} : setSystemProxy);
  // The REAL proxy is journaled, as on the desktop (sysproxy.js): what it was
  // before we set it is what a disconnect, a shutdown and the exit hook put
  // back — and only when we set it — instead of a blind "off" that killed a
  // corporate proxy. (Configured once the data dir is known, below.)
  const realProxy = !deps.setSystemProxy && !noSystemProxy;
  const waitPort = deps.waitForLocalPort || waitForLocalPort;
  // the router's read-only LAN lookups (ubus, ip neigh) for the device list
  const lanRun = deps.lanRun || tunPlatform.run;
  const T = Object.assign({
    bootDelayMs: 1000, bootEveryMs: 15000, bootSlowAfter: 20, bootSlowMs: 60000,
    routerBackoffMs: [2000, 5000, 15000, 30000, 60000],
    // off a router: the waits between a recovery's attempts (main.js has the same three); past the last it gives up
    recoverBackoffMs: [2000, 5000, 15000],
    refusedRetryMs: 600000,      // a connect the core refused (holdRefused): tried again this rarely — no WAN to wait for
    crashWindowMs: 120000,       // a drop this soon after a rebuild continues that rebuild's backoff
    syslogTunQuietMs: 10000,     // one sing-box line of a kind per this, into syslog
    outOfFilesQuietMs: 60000,    // a core's "too many open files": one line with the numbers per this (watchOpenFiles)
    // the router's WAN watcher (wanWatch.js): the poll, how long a change must hold still, the gap between the two probes
    wanIntervalMs: 5000, wanSettleMs: 10000, wanProbeGapMs: 5000,
    ksVerifyMs: 30000,           // while the kill switch should be armed: how often the kernel is asked for its table
    // the router's tunnel watchdog (startTunnelWatch): how often the live tunnel is asked,
    // how soon a miss is asked again, and the least time between two rebuilds it starts
    tunnelWatchMs: 180000, tunnelRecheckMs: 60000, tunnelRebuildGapMs: 600000,
    // the check after a rebuild (verifyRebuilt): how often the tunnel just built is asked, and how far apart
    verifyTries: 3, verifyGapMs: 1500,
    // whether the live connection's way out still answers, for the window (routeWatch.js)
    routeWatchFirstMs: 8000, routeWatchEveryMs: 180000, routeWatchRecheckMs: 30000,
    // the weekly asset update's first look after start, and its interval (0: the
    // platform's own — hourly on a router, whose quiet hours are two hours wide)
    assetFirstMs: 30000, assetEveryMs: 0,
    // how often a router polls the core's counters (see doConnect's stats.start)
    routerStatsMs: 3000
  }, deps.timing || {});
  // the machine's internets and their speed tests (netLinks.js) — a test hands in its own
  const listNetLinksRaw = deps.listLinks || ((o) => netLinks.listLinks(o));
  const testLinks = deps.testAll || ((o) => netLinks.testAll(o));
  // "does the tunnel answer" — an HTTP 204 through the local SOCKS inbound, 5 s (a test hands in an answer)
  const probeTunnel = deps.probeTunnel || (async () => {
    const r = await httpThroughProxy(getSettings().socksPort, { host: 'cp.cloudflare.com', port: 80, path: '/generate_204', timeout: 5000 });
    return !!(r && r.ok);
  });
  // Whether the way out reads the names in TLS hellos, so every core cuts them (helloCut.js): a router behind another
  // VPN. Asked at a connect with no tunnel of ours up; a route that dies under a live one is the other way to learn it.
  const askPath = deps.pathReadsHello || (deps.xray ? (async () => null) : pathReadsHello);
  let pathCut = false;
  const cutHelloOnDeadRoute = () => {
    // nothing in the live config to cut (a WireGuard, a config with its own way to dial): no restart for it
    const live = liveDiagnostics && liveDiagnostics.config;
    if (pathCut || !live || !wouldCut(live.outbounds)) return false;
    pathCut = true;
    queueReload('The way out stopped answering: TLS hellos are cut from here on, in case the path reads them').catch((e) => send('log', { line: 'The reload to cut TLS hellos failed: ' + ((e && e.message) || e), level: 'warn' }));
    return true;   // a reload is on its way
  };
  let stallSkip = false;   // the dead route's first answer was the hello-cut reload: that goes first (see main.js)
  // whether the live connection's way out still answers, for the window (routeWatch.js)
  const routeWatch = createRouteWatch({
    probe: () => probeTunnel(),
    onChange: (notice) => { send('route-health', { notice }); stallSkip = !!notice && cutHelloOnDeadRoute(); },
    // every second miss in a row: up and passing nothing — off a router, rebuilt within the policy's limits
    // (onRouteStalled; the router has its own watchdog, tunnelWatchTick, on the same policy)
    onStall: () => { if (stallSkip) { stallSkip = false; return; } onRouteStalled(); },
    busy: () => isQuitting || userDisconnecting || !!xrayReloading || recovering || !!recoverTimer || connectsInFlight.size > 0 || conn.state !== 'connected',
    timing: { firstMs: T.routeWatchFirstMs, everyMs: T.routeWatchEveryMs, recheckMs: T.routeWatchRecheckMs }
  });
  // the wall clock, ms epoch — the router's quiet hours are read from it (a test hands in its own)
  const clock = deps.now || (() => Date.now());

  const dataDir = opts.dataDir || defaultDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  // A journal of its own: on Windows the default data dir is the desktop app's
  // userData, and the desktop may be connected right now — this start's repair
  // must never read (and drop) the desktop's live record.
  if (realProxy) useProxyJournal(path.join(dataDir, 'proxy-journal-server.json'));
  const userBinDir = path.join(dataDir, 'bin');
  fs.mkdirSync(userBinDir, { recursive: true });

  // bin/ that ships with the source checkout (xray + geo may be downloaded here)
  const bundledBinDir = path.join(__dirname, '..', '..', 'bin');
  // OpenWrt: `opkg install xray-core sing-box` puts the official cores in
  // /usr/bin. Searched LAST — a core downloaded into userBinDir still wins.
  const OPENWRT = isOpenwrt();
  // Raw JSON mode (configBuilder.rawApplies): never on a router, whose LAN
  // lives on the app's port-53 answer — there a raw server runs its full form.
  const RAW_OPTS = { openwrt: OPENWRT };
  const systemBinDirs = OPENWRT ? ['/usr/bin'] : [];
  // A router is headless: after a power cut the tunnel has to come back by
  // itself, so "connect at start" is the default THERE (the user can still turn
  // it off; a stored value always wins). Everywhere else the desktop's default.
  // Declared up here: getSettings() is hoisted and runs before the store exists.
  const ROUTER_DEFAULTS = OPENWRT ? { autoConnect: true, lanBlockQuic: true } : {};
  // Applied AFTER the stored settings: not a default but a fact of the platform.
  // The managed DNS plan is what makes the core answer every port-53 packet
  // (dnsBuilder's hijack). Off, a LAN client's or dnsmasq's plain UDP query
  // rides the proxy as UDP — which most servers do not carry — and the whole
  // LAN has no names (the AC-1304 log: `udp:1.1.1.1:53 [socks-in -> proxy]`,
  // never answered). On a router that switch has no meaning; the UI hides it.
  // TUN likewise: "connected, proxy only" on a router is every device behind
  // it going direct while the panel says connected — and with the kill switch
  // armed, a LAN with no internet at all (killSwitchState: the gateway is
  // never up). A desktop backup restored there carried exactly that.
  const ROUTER_FORCED = OPENWRT ? { dnsManaged: true, tunMode: true } : {};
  // What a backup restored on a router does not overlay (backup:import): the
  // desktop's own switches, and the router's choices a desktop file would
  // undo — a desktop's lanBlockQuic:false / autoConnect:false / killSwitch
  // turned the router's defaults off with nothing said (field report D5, fix 9).
  const ROUTER_KEEPS_ON_IMPORT = ['tunMode', 'tunBackend', 'tunAppMode', 'tunApps', 'systemProxy', 'launchAtLogin', 'leakGuard', 'blockUdpInProxyMode', 'autoConnect', 'lanBlockQuic', 'killSwitch'];

  const listeners = new Set();
  const oneLine = (s) => String(s == null ? '' : s).replace(/\s*[\r\n]+\s*/g, ' | ').slice(0, 1000);

  /* ----------------------------- the connection as one fact ----------------------------- */
  // Everything a page needs on load and after every events reconnect
  // (connSnapshot): the LAST state told to the clients, kept where the status
  // events pass (tell, below — the one funnel), plus what only the service
  // knows — who caused it, when the tunnel came up, when the next attempt is.
  // A page that loaded while the tunnel was up used to start on
  // "disconnected" with no event ever coming to correct it, and its Connect
  // was a 20-40 s rebuild of a gateway that was fine (v1.16 S1/S2).
  const ring = createLogRing(500);   // the last 500 log lines and state changes, for LuCI (S7)
  const conn = { state: 'disconnected', reason: null, cause: null, attempt: 0, retryAt: null, since: null, serverId: null, label: null, engine: null, tun: false };
  const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
  // the service's own files under /proc (Linux); a test hands in fakes
  const readProc = deps.readProc || ((p) => fs.readFileSync(p, 'utf8'));
  /** node, the core and the gateway's sing-box, by pid (a process not running is absent). */
  function procPids() {
    return { node: process.pid, xray: xray && xray.proc && xray.proc.pid, 'sing-box': tun && tun.inner && tun.inner.proc && tun.inner.proc.pid };
  }
  /**
   * MemAvailable and the RSS of node, xray and sing-box, from /proc — on Linux;
   * a file that is not there is a field that is not reported. Logged at every
   * connect and drop (S6: a 512 MB router), and in the diagnostics bundle.
   *
   * No GOMEMLIMIT for the cores. Measured in the QEMU smoke while connected
   * (v1.16, armsr-armv7, one idle connection): node 36-40 MB, sing-box 22-32 MB,
   * xray 25 MB RSS — ~100 MB for the three, against ~570 MB available of the
   * guest's 768 MB and the AC-1304's 512 MB. A limit only matters once a Go
   * heap balloons under load, and one set near these figures would make the
   * collector burn a Cortex-A7 core for nothing; the figures the router logs
   * here are what would justify one later.
   */
  function memInfo() {
    const out = { memAvailableKb: null, rss: {} };
    try { const m = /^MemAvailable:\s+(\d+)/m.exec(readProc('/proc/meminfo')); if (m) out.memAvailableKb = Number(m[1]); } catch { /* not Linux */ }
    const pids = procPids();
    for (const [name, pid] of Object.entries(pids)) {
      if (!pid) continue;
      try { const m = /^VmRSS:\s+(\d+)/m.exec(readProc(`/proc/${pid}/status`)); if (m) out.rss[name] = Number(m[1]); } catch { /* gone, or not Linux */ }
    }
    return out;
  }
  function memLine() {
    const m = memInfo();
    const rss = Object.entries(m.rss).map(([k, v]) => `${k}=${v}kB`).join(' ');
    if (m.memAvailableKb == null && !rss) return '';
    return ` mem:${m.memAvailableKb != null ? ` avail=${m.memAvailableKb}kB` : ''}${rss ? ` rss ${rss}` : ''}`;
  }
  /* ----------------------------- the router's open files (v1.16.2) ----------------------------- */
  // The owner's AC-1304 (23.05.4, v1.16.1): 49-90 s after the gateway came up,
  // sing-box said "socket: too many open files" hundreds of times and no
  // device could browse. procd set no limit, so node and the cores had the
  // kernel's 4096; irnetfree.init now sets 65536. What each process really got
  // is read here — at every connect, in the diagnostics, and when a core runs
  // out — so the next field log carries the budget. The router only: a
  // desktop's limits are the desktop's business, and none of this runs there.
  /** The router's own directory listings under /proc; a test hands in fakes. */
  const listProc = deps.listProc || ((p) => fs.readdirSync(p));
  /** What irnetfree.init sets (procd `limits nofile`), and below what a core's limit is said at warn. */
  const ROUTER_NOFILE = 65536;
  const ROUTER_NOFILE_FLOOR = 16384;
  /** Per process: descriptors in use (/proc/<pid>/fd) and "Max open files" soft/hard (/proc/<pid>/limits); {} without /proc. */
  function openFiles() {
    const out = {};
    const num = (v) => (v === 'unlimited' ? Infinity : Number(v));
    for (const [name, pid] of Object.entries(procPids())) {
      if (!pid) continue;
      const e = { open: null, soft: null, hard: null };
      try { const m = /^Max open files\s+(\d+|unlimited)\s+(\d+|unlimited)/m.exec(readProc(`/proc/${pid}/limits`)); if (m) { e.soft = num(m[1]); e.hard = num(m[2]); } } catch { /* gone, or not Linux */ }
      try { e.open = listProc(`/proc/${pid}/fd`).length; } catch { /* gone, or not Linux */ }
      if (e.open != null || e.soft != null) out[name] = e;
    }
    return out;
  }
  const ofNum = (v) => (v == null ? '?' : String(v));
  /** "node=12/65536 xray=40/65536 sing-box=31/65536" — in use / soft limit. */
  function openFilesText(of = openFiles()) {
    return Object.entries(of).map(([k, e]) => `${k}=${ofNum(e.open)}/${ofNum(e.soft)}`).join(' ');
  }
  /** At every connect, once the gateway is up: the budget, at warn when a core got less than the init sets. */
  function noteOpenFiles() {
    if (!OPENWRT) return;
    const of = openFiles();
    if (!Object.keys(of).length) return;   // no /proc to read
    const now = Object.entries(of).map(([k, e]) => `${k} ${ofNum(e.open)} of ${ofNum(e.soft)}`).join(', ');
    const low = ['xray', 'sing-box'].filter(k => of[k] && of[k].soft != null && of[k].soft < ROUTER_NOFILE_FLOOR);
    if (!low.length) { send('log', { line: `Open files at connect: ${now}`, level: 'info' }); return; }
    const limits = [...new Set(low.map(k => of[k].soft))];
    const said = limits.length === 1 ? `${low.join(' and ')} may hold only ${limits[0]}` : low.map(k => `${k} may hold only ${of[k].soft}`).join(', ');
    send('log', {
      line: `Open files: ${said} (${low.length > 1 ? 'their' : 'its'} "Max open files") — a busy LAN runs that out ("too many open files": no device behind the router can browse). The service's init gives every process ${ROUTER_NOFILE}: restart it (/etc/init.d/irnetfree restart), or reinstall the package if this stays. Now: ${now}`,
      level: 'warn'
    });
  }
  /** A core's "too many open files": one error line with the numbers, at most one a minute (the cores print it per connection). */
  let outOfFilesAt = 0;
  function watchOpenFiles(line) {
    if (!OPENWRT || !/too many open files/i.test(String(line))) return;
    const now = Date.now();
    if (outOfFilesAt && now - outOfFilesAt < T.outOfFilesQuietMs) return;
    outOfFilesAt = now;
    const text = openFilesText();
    send('log', { line: `Out of open files ("too many open files")${text ? ': ' + text : ''} — new connections from the LAN fail until some close`, level: 'error' });
  }
  /** The status event just told to the clients, folded into `conn`; one ring line per transition, with its cause. */
  function noteStatus(p) {
    if (!p || !p.state) return;
    switch (p.state) {
      case 'connecting':
        // the rebuild inside a recovery is still the recovery, and a boot retry still "waiting"
        Object.assign(conn, { state: recovering ? 'reconnecting' : 'connecting', reason: null, attempt: recovering ? conn.attempt : 0, retryAt: null, since: null, serverId: p.serverId || conn.serverId, tun: false });
        break;
      case 'waiting':
        Object.assign(conn, { state: 'waiting', reason: p.reason == null ? conn.reason : oneLine(p.reason), attempt: p.attempt || 0, retryAt: p.retryInMs == null ? null : Date.now() + p.retryInMs, since: null, serverId: p.serverId || conn.serverId, tun: false });
        break;
      case 'connected':
        Object.assign(conn, { state: 'connected', reason: null, attempt: 0, retryAt: null, since: Date.now(), serverId: p.serverId || null, label: p.label || null, engine: p.engine || null, tun: !!p.tun });
        break;
      case 'reconnecting':
        Object.assign(conn, { state: 'reconnecting', reason: p.reason == null ? null : oneLine(p.reason), attempt: p.attempt || 0, retryAt: p.retryInMs ? Date.now() + p.retryInMs : null, since: null, tun: false });
        break;
      case 'reconnect-failed':
        Object.assign(conn, { state: p.proxyUp ? 'connected' : 'error', reason: p.reason == null ? null : oneLine(p.reason), attempt: 0, retryAt: null, since: p.proxyUp ? conn.since : null, tun: false });
        break;
      case 'error':
        Object.assign(conn, { state: 'error', reason: oneLine(p.message || p.error || 'error'), attempt: 0, retryAt: null, since: null, tun: false });
        break;
      case 'disconnected':
        Object.assign(conn, { state: 'disconnected', reason: null, attempt: 0, retryAt: null, since: null, serverId: null, label: null, engine: null, tun: false });
        break;
      default: return;   // cleanup-failed: the state before it stands
    }
    conn.cause = p.cause || null;
    const detail = [`cause=${conn.cause}`, `gen=${connGen}`];
    if (conn.attempt) detail.push(`attempt=${conn.attempt}`);
    if (p.reason) detail.push(`reason=${oneLine(p.reason)}`);
    if (conn.state === 'error') detail.push(`error=${conn.reason}`);
    ring.push(`${stamp()} status: ${conn.state} (${detail.join(', ')})${conn.state === 'connected' || conn.state === 'reconnecting' ? memLine() : ''}`);
    publishKillSwitch();   // the gateway's up/down is what `blocking` follows
  }
  /** The connection, as one fact (see above): app:init.conn, the first event of every /events stream, LuCI's status. */
  function connSnapshot() {
    return {
      state: conn.state, reason: conn.reason, cause: conn.cause, attempt: conn.attempt,
      retryInMs: conn.retryAt == null ? null : Math.max(0, conn.retryAt - Date.now()),
      since: conn.since, serverId: conn.serverId, label: conn.label, engine: conn.engine, tun: conn.tun,
      routeNotice: routeWatch.notice(),
      killSwitch: killSwitchState()
    };
  }

  // to the clients only — for an event whose reason syslog already has
  const tell = (channel, payload) => {
    if (channel === 'status') {
      // a boot retry's own "connecting" reads "waiting" as well — no flip
      // between the two every 15 s while the WAN is not there (B3)
      if (payload && payload.state === 'connecting' && payload.cause === 'boot' && bootAttempt > 1) {
        payload = { state: 'waiting', serverId: payload.serverId, attempt: bootAttempt, cause: 'boot' };
      }
      noteStatus(payload);
    } else if (channel === 'log' && payload) ring.push(`${stamp()} [${payload.level || 'info'}] ${oneLine(payload.line)}`);
    for (const cb of listeners) { try { cb(channel, payload); } catch {} }
  };
  const send = (channel, payload) => {
    if (OPENWRT) { try { toSyslog(channel, payload); } catch {} }
    tell(channel, payload);
  };
  /** Keys an import's links carry that this app does not read (parser.unreadLinkKeys): one log line (main.js sayUnread). */
  const sayUnread = (unread, who) => {
    const text = unreadText(unread);
    if (text) send('log', { line: `${who}: their links carry parameters this app does not read — ${text}; those settings are not applied`, level: 'warn' });
  };
  // On a router the service's stdout/stderr ARE its log: procd hands them to
  // syslog, tagged `node[pid]` — and nothing about the gateway used to reach
  // it but the banner. Warnings, errors and the connection's state changes
  // are mirrored there, one line each, marked so `logread -e irnetfree`
  // finds them. Info lines stay out: syslog on a router is a small ring buffer.
  const syslog = deps.syslog || ((level, text) => (level === 'err' ? process.stderr : process.stdout).write(text + '\n'));
  // sing-box's own output (`[tun] …`) can be a line per connection when
  // something is wrong: one line of a kind (digits aside) per 10s reaches
  // syslog, with a count of what was held back. The service's own lines are
  // never held back.
  const tunQuiet = new Map();
  function tunLineSuffix(line) {
    const kind = line.replace(/\d+/g, '#').slice(0, 80);
    const now = Date.now();
    const q = tunQuiet.get(kind);
    if (q && now - q.at < T.syslogTunQuietMs) { q.held++; return null; }
    if (tunQuiet.size > 200) tunQuiet.clear();
    tunQuiet.set(kind, { at: now, held: 0 });
    return q && q.held ? ` (+${q.held} like it held back)` : '';
  }
  function toSyslog(channel, p) {
    if (!p) return;
    if (channel === 'log') {
      if (p.level !== 'warn' && p.level !== 'error') return;
      const line = oneLine(p.line);
      const suffix = line.startsWith('[tun] ') ? tunLineSuffix(line) : '';
      if (suffix !== null) syslog('err', `irnetfree: [${p.level}] ${line}${suffix}`);
      return;
    }
    if (channel !== 'status') return;
    if (p.state === 'connected') syslog('info', `irnetfree: connected — ${oneLine(p.label)}${p.tun ? ', gateway up' : ', proxy only (no gateway)'}`);
    else if (p.state === 'disconnected') syslog('info', 'irnetfree: disconnected');
    else if (p.state === 'reconnecting') syslog('info', `irnetfree: reconnecting (${oneLine(p.reason)}, attempt ${p.attempt})`);
    else if (p.state === 'reconnect-failed') syslog('err', `irnetfree: could not reconnect (${oneLine(p.reason)})`);
    else if (p.state === 'error' || p.state === 'cleanup-failed') syslog('err', `irnetfree: ${p.state} — ${oneLine(p.message || p.error)}`);
  }
  // No notification centre on a server; kept so the shared call sites mirror main.js one-to-one.
  const notify = () => {};
  const isEn = () => getSettings().lang === 'en';

  const appVersion = (() => {
    try { return require(path.join(__dirname, '..', '..', 'package.json')).version || '0.0.0'; } catch { return '0.0.0'; }
  })();

  let isQuitting = false;
  let xrayReloading = 0;   // > 0 while the core is restarted on purpose; a count — the sections that do it can overlap
  let userDisconnecting = false;
  let procWatcher = null;
  let netWatcher = null;
  const pinWatch = new PinWatch();   // the live plan's pinned servers, for the core's mismatch line
  let recoverTimer = null;
  let recovering = false;        // a network-change recovery is in flight
  let recoverQueued = null;      // reason of a trigger that arrived during that recovery
  let recoverGen = 0;            // bumped by doDisconnect(); an older recovery no longer owns `recovering`
  const RECOVER_BACKOFF_MS = T.recoverBackoffMs;
  // Bumped by doDisconnect() and by every doConnect(). doConnect awaits several
  // times and the operator can hit disconnect in any of those gaps: from that
  // moment the older call no longer speaks for the service, so it must not emit a
  // status or start a watcher. Comparing the token captured at entry against this
  // is how it finds out (see doConnect).
  let connGen = 0;
  // connGen as the last disconnect left it: while the two are equal nothing has
  // connected since, so an overtaken call can tell a disconnect (a Cancel while
  // connecting) from a newer connect, which owns whatever it finds (see main.js).
  let disconnectGen = 0;
  // Settings the LIVE tunnel was built from (null when disconnected) — see
  // ../main/settingsMeta.js.
  let appliedSettings = null;
  // The saved servers the live connection dials (every hop, every target), and
  // whether one of them was edited since it was built: the edit is only in the
  // store until a reconnect — a pending change like a settings key ('servers'
  // in pendingKeys), so a Connect on the live server is not "nothing to
  // rebuild" while it waits (field report S3, fix 18).
  let liveServerIds = new Set();
  let serverEditPending = false;
  // The routing profile and the chains the live connection was built from
  // (routingProfiles.liveRoutingOf): an edit of either since waits for a
  // reconnect too (pendingKeys, 'routingProfiles' / 'chains').
  let liveRouting = null;
  // The physical interface the LIVE connection's direct dials are bound to (see
  // doConnect); null when not under TUN. rebuildActiveConfig() reuses it rather
  // than asking the OS again — with the tunnel up, the default route IS the tunnel.
  let liveDirectInterface = null;
  // The addresses the LIVE connection pinned ({ wgEndpointIps, entryHostIps },
  // see doConnect); rebuildActiveConfig() reuses them for the same reason.
  let livePins = null;
  // The control API's and the chain relay's loopback ports, the same from one
  // connect to the next while they are free (xrayManager.portKeeper; plan 02 W5).
  const connectPorts = portKeeper();
  // The servers the LIVE connection muxes ({ ids, fps }, see muxFor); null when
  // none. rebuildActiveConfig() keeps them; a drop forgets their verdicts.
  let liveMux = null;
  // The per-app configs' loopback inbounds the LIVE tunnel routes apps to (see main.js); null when none.
  let liveAppRoutes = null;
  let liveDiagnostics = null;
  let macRepairPromise = Promise.resolve();
  let macRepairError = null;
  let networkRepairing = false;
  // A disconnect whose teardown threw; network recovery may then run even though the core is still up.
  let cleanupFailed = false;
  // A connect or disconnect by hand ends the boot-time retries (autoConnectAtLaunch).
  let bootCancelled = false;
  // Core stops that are ours but not a reload (abortGateway): not a crash.
  // A counter, not a saved-and-restored flag: overlapping calls cannot leave it stuck.
  let quietStops = 0;
  // Every connect in flight (see doConnect): a drop waits for them (recoverFromDrop).
  const connectsInFlight = new Set();
  // Every 'stopped' the core manager reported, numbered, with how it ended;
  // and the number of the one a connect reported as ITS failure (the router's
  // wait for the SOCKS port: coreGoneError). That death was a drop too — but
  // the connect's caller retries it, so the drop is not (recoverFromDrop).
  let coreStops = 0;
  let coreStopReported = 0;
  let lastCoreExit = null;

  const store = new Store(path.join(dataDir, 'store.json'), {
    servers: [], subscriptions: [], settings: DEFAULT_SETTINGS, activeServerId: null, xrayPath: null
  }, {
    // Losing the store means losing every saved server — never let that pass
    // unnoticed. A load error also travels through app:init, since no browser is
    // listening yet at this point.
    onError: (kind, info) => {
      const line = kind === 'load'
        ? `Saved data could not be read: ${info.reason}` +
          (info.recovered ? ' — recovered from the unsaved copy' : '') +
          (info.backup ? ` (the unreadable file was kept at ${info.backup})` : '')
        : `Could not write saved data to disk: ${info.reason}`;
      console.error('  ! ' + line);
      send('log', { line, level: 'error' });
      send('store-error', Object.assign({ kind }, info));
    }
  });

  // A write only when the value really changes: an endless recovery on a
  // router must not rewrite store.json (flash) on every attempt.
  function setIfChanged(key, value) { if (store.get(key, undefined) !== value) store.set(key, value); }
  /** setIfChanged for several keys in ONE store write — or none, when nothing moved. */
  function assignIfChanged(values) {
    const moved = {};
    for (const [key, value] of Object.entries(values)) if (store.get(key, undefined) !== value) moved[key] = value;
    if (Object.keys(moved).length) store.assign(moved);
  }

  /**
   * The config the picker points at, remembered on its own (see main.js):
   * `activeServerId` is cleared at every start and `lastServerId` only moves
   * on a connect, so every restart used to land on the first server. Written
   * only when it moved, and coalesced — clicking down a list is a write per
   * click, and on a router every write is flash.
   */
  function setSelection(id) {
    const v = typeof id === 'string' && id ? id : null;
    if (store.get('selectedServerId', null) !== v) store.setLazy('selectedServerId', v);
    return v;
  }

  migrateServers();
  migrateSettingsStore();
  // The router's defaults are WRITTEN into the store once, not overlaid under
  // it: a fresh store answers `settings` with the desktop's whole
  // DEFAULT_SETTINGS object, so an overlay beneath it never wins (the QEMU
  // smoke found the QUIC rule missing on a fresh install for exactly that).
  // After this first start the user's own choices persist like any other.
  if (OPENWRT && !store.get('routerDefaultsApplied', false)) {
    store.set('settings', Object.assign({}, store.get('settings', {}), ROUTER_DEFAULTS));
    store.set('routerDefaultsApplied', true);
  }
  if (OPENWRT && !(store.get('routerRepair', 0) >= 1)) repairRouterSettings();
  getRoutingProfiles();   // today's advanced routing becomes profile rp-default, once
  migrateModulesStore();   // the extensions an older store uses are installed, once
  // A new process has no live connection. `activeServerId` means "connected
  // to this, in THIS process" and lives in the store — only a disconnect ever
  // cleared it, so after a reboot, a power cut or a crash it was still there,
  // and the boot connect took it for "already connected": the router's
  // gateway never came back, and nothing said why. What it says about the
  // last run is kept for the boot connect (autoConnectAtLaunch).
  const bootIntent = store.get('activeServerId', null);
  if (bootIntent) store.set('activeServerId', null);
  // OpenWrt: the connection stays the way the user left it. `connectIntent` is
  // written by every connect once its core is up — BEFORE the gateway is, so
  // the last command wins: a switch to B whose gateway then fails leaves the
  // router disconnected now and resumes B, not A, at the next boot. It is
  // cleared ONLY by a disconnect the user asked for — not by a shutdown, a
  // power cut, a failed boot attempt or a gateway that did not come up — and
  // the boot connect resumes exactly that. So a router the user disconnected
  // stays disconnected after a reboot, and one that was connected comes back
  // even after two power cuts in a row. A router upgraded from before this key
  // takes it from the last run's live id.
  if (OPENWRT && store.get('connectIntent', undefined) === undefined) store.set('connectIntent', bootIntent || null);
  // lifetime traffic per config — its own file, so a 30s save does not
  // rewrite every saved server (see main.js)
  const usageStore = new Store(path.join(dataDir, 'usage.json'), { totals: {} });
  let siteUsage = null;   // traffic by site (siteUsage.js), created with the channels
  const usage = new UsageMeter({ totals: usageStore.get('totals', {}) });
  // the totals of configs deleted since (plan 02 W19, as main.js): once, at start
  if (usage.prune(usageKeepIds({ servers: store.get('servers', []), groups: getGroups(), chains: getChains() }))) { usageStore.set('totals', usage.totals); usage.markSaved(); }
  let lastUsageSend = 0;
  // Several internets: each one's bytes this period, its cap, the ones set
  // aside for it (multiWanMeter.js), saved beside the totals (mirrors main.js).
  // A reload it asks for waits like the group set-aside's.
  const mwQuota = createMultiWanQuota({
    usage: usageStore.get('multiWanUsage', {}),
    settings: () => normalizeMultiWan(getSettings().multiWan),
    live: () => (appliedSettings && store.get('activeServerId', null) ? normalizeMultiWan(appliedSettings.multiWan) : null),
    canReload: () => !!(xray && xray.running) && !connectsInFlight.size && !recovering && !recoverTimer && !userDisconnecting && !isQuitting,
    pending: () => pendingKeys(),
    reload: (why) => queueReload(why),
    log: (l) => send('log', l),
    now: clock
  });
  // The running config's split list (config.multiWanSplit), kept beside
  // stats.groupMap: not enumerable, so the liveDiagnostics copy lacks it (mirrors main.js).
  let liveMwSplit = null;
  /** The internets' bytes into the usage file, lazily: the totals' write that follows carries them (mirrors main.js). */
  function flushMultiWan() {
    if (!mwQuota.dirty) return;
    usageStore.setLazy('multiWanUsage', mwQuota.saved());
    mwQuota.markSaved();
  }
  /**
   * The machine's internets now (netLinks.js; it finds out on its own that this
   * is a router); none when they cannot be read — said in the log. A speed test
   * takes the list multiwan:get read moments ago (mirrors main.js).
   */
  let netLinksRead = { at: 0, list: [] };
  async function listNetLinks({ fresh = true } = {}) {
    if (!fresh && clock() - netLinksRead.at < 60000) return netLinksRead.list;
    let list = [];
    try { list = await listNetLinksRaw({}); }
    catch (err) { send('log', { line: 'Multi-internet: the network interfaces could not be read — ' + ((err && err.message) || err), level: 'warn' }); }
    netLinksRead = { at: clock(), list: Array.isArray(list) ? list : [] };
    return netLinksRead.list;
  }

  function binDirs() { return [userBinDir, bundledBinDir, ...systemBinDirs]; }
  function assetStatus() {
    const st = scanAssets(binDirs());
    if (xray) st.xray = st.xray || xray.binExists('xray');
    return st;
  }

  /**
   * The TUN layer for a connect: sing-box unless the user chose tun2socks or
   * sing-box (with wintun next to it, on Windows) is not installed — then
   * tun2socks, and the log says why. Built per connect (`tunBackend` is
   * reconnect-relevant) and kept on `tun` for stop / recovery / shutdown. The
   * status paths that only ask isAvailable() / isElevated() build a throwaway
   * one with `quiet`, so the fallback line is logged once per connect, not per poll.
   */
  function makeTun(settings, { quiet = false } = {}) {
    let selected;
    const opts = { binDir: bundledBinDir, extraDirs: [userBinDir, ...systemBinDirs], onLog: (line, level) => { send('log', { line, level }); watchOpenFiles(line); }, lang: settings.lang, userData: dataDir,
      // the macOS health check, and on a router the gateway's own watch on its sing-box
      onUnexpectedExit: () => {
        if (userDisconnecting || isQuitting || tun !== selected) return;
        send('log', { line: 'The tunnel exited unexpectedly — rebuilding it' + memLine(), level: 'error' });
        publishKillSwitch();   // the gateway is down: the LAN is blocked from this moment (K4)
        recoverFromDrop('tunnel-exited');
      } };
    // On a router the backend is not a choice: the gateway wraps sing-box and
    // adds the device exclusions. `tunBackend` is ignored here.
    if (OPENWRT) return (selected = deps.gateway ? deps.gateway(opts) : new TunOpenwrt(opts));
    if (process.platform === 'darwin' && settings.tunBackend === 'native-macos') return (selected = new NativeMacTun(opts));
    const sb = new TunSingbox(opts);
    const legacy = new TunManager(opts);
    if (settings.tunBackend === 'tun2socks') return (selected = legacy);
    if (sb.isAvailable()) return (selected = sb);
    if (legacy.isAvailable()) {
      if (!quiet) send('log', { line: 'sing-box not installed — TUN falls back to tun2socks', level: 'warn' });
      return (selected = legacy);
    }
    return (selected = sb);   // neither: the sing-box error message names what to install
  }

  const wgHops = new WgHopWatch();   // a WireGuard dropped by the config it goes through, named in the log
  // a group's member that stays dead: out of the running config, tested by the app instead (groupEvict.js)
  const groupEvict = new GroupEvictor();
  let groupEvictAt = 0;
  let groupEvictBusy = false;
  let groupEvictWaitSaid = false;
  // the running core's control API (groupLive.js): { port, engine }; null without a group
  let liveApi = null;
  const xrayOpts = {
    binPath: store.get('xrayPath', null),
    dataDir,
    // a Cortex-A7 can take far longer than 6 s over `-test`: past the
    // deadline a config counts as unverified (fix 20) — give it room there
    testTimeoutMs: OPENWRT ? 30000 : undefined,
    extraBinDirs: [userBinDir, ...systemBinDirs],
    onLog: (line, level) => {
      send('log', { line, level });
      healCertPin(line);
      watchOpenFiles(line);
      const hop = wgHops.onLine(line, () => getSettings().lang);   // the settings asked only for a line it answers (plan 02 W18)
      if (hop) send('log', hop);
    },
    onStatus: (state, info) => {
      if (state === 'stopped') { coreStops++; lastCoreExit = info || null; }
      if ((xrayReloading || quietStops > 0) && state === 'stopped') return;
      const drop = state === 'stopped' && !userDisconnecting && !isQuitting && !!store.get('activeServerId', null);
      // rebuilt on a router always, elsewhere with the switch on (off: dropNotRebuilt)
      const rebuilds = OPENWRT || !!getSettings().autoReconnectOnNetworkChange;
      if (drop) {
        // The core died under a live connection (OOM, a panic, kill -9) and
        // nothing asked it to: under TUN the tunnel keeps routing into a SOCKS
        // port nobody answers — on a router the whole LAN offline behind a
        // gateway that still says "up". (headless: no Windows kill switch.)
        // Rebuilt like a network change; deferred a tick so the drop is
        // reported to the clients first. Inside a connect it may be that
        // connect's own core, which then fails it (coreGoneError) and is not
        // rebuilt here — so "rebuilding" is not promised; the recovery says
        // it when it is the one that rebuilds.
        const seq = coreStops;
        const how = `code=${info && info.code != null ? info.code : '-'} signal=${(info && info.signal) || '-'}`;
        send('log', { line: `The core exited on its own (${how})${connectsInFlight.size ? ' while connecting' : (rebuilds ? ' — rebuilding the connection' : '')}${memLine()}`, level: 'error' });
        setTimeout(() => recoverFromDrop('core-exited', seq), 0);
      }
      // `rebuilding`: this stop is a drop the service is about to rebuild (on
      // a router always, elsewhere with the switch on) — the window keeps
      // "connected" until the recovery says "reconnecting" (S4), instead of
      // painting "disconnected" with a red toast for the whole backoff.
      send('xray-status', { state, info, rebuilding: drop && rebuilds });
    }
  };
  const xray = deps.xray ? deps.xray(xrayOpts) : new XrayManager(xrayOpts);

  const subs = new SubscriptionManager({
    getSubs: () => store.get('subscriptions', []),
    setSubs: (arr) => store.set('subscriptions', arr),
    getServers: () => store.get('servers', []),
    setServers: (arr) => store.set('servers', arr),
    onUpdate: (sub, info) => {
      sayUnread(info && info.unread, `Subscription "${sub.name}"`);
      send('subs-updated', { sub, info, servers: store.get('servers', []), subs: store.get('subscriptions', []) });
    },
    // an automatic refresh that failed used to vanish without a word
    onError: (sub, e) => {
      send('log', { line: `Subscription "${sub.name}" could not be updated automatically: ${e.message}`, level: 'warn' });
      send('subs-updated', { sub, info: { error: e.message }, servers: store.get('servers', []), subs: store.get('subscriptions', []) });
    }
  });

  // A placeholder until the first connect picks the backend for real (see
  // makeTun / doConnect) — so shutdown always has an instance.
  let tun = makeTun(getSettings(), { quiet: true });
  /**
   * Every TUN backend a connect has started. `tun` alone is not enough: a
   * second connect can replace it while the first is still inside start(), and
   * the tunnel that first call brings up would then hold the machine's default
   * routes with nothing left pointing at it. Disconnect, quit and the exit hook
   * sweep this set, so no tunnel can outlive the process.
   */
  const startedTuns = new Set();
  // Users (module lanUsers), transparent mode — the router only, and only with
  // the module installed and the mode on (src/modules/lanUsers/router): off, its
  // every call below answers "nothing" and the gateway is built as before.
  // (deps.lanRouter: a test's, over a fake file system and LAN)
  const lanRouter = (deps.lanRouter || createLanRouter)({
    openwrt: OPENWRT, dataDir, run: lanRun, getSettings, getFreePorts,
    getLanUsers: () => store.get('lanUsers', null),
    records: () => ({ servers: store.get('servers', []), groups: getGroups(), chains: getChains() }),
    log: (line, level) => send('log', { line, level })
  });

  /**
   * Arm the "this tunnel is talking to nobody" watch for the WireGuard
   * outbounds of the config we are about to run (mirrors main.js).
   */
  let wgSilence = null;
  function watchWgSilence(config) {
    const wg = (config && config.outbounds || []).filter(o => o && o.protocol === 'wireguard');
    wgSilence = wg.length
      ? { watch: new SilenceWatch(wg.map(o => o.tag)), by: new Map(wg.map(o => [o.tag, wgEndpointOf(o)])) }
      : null;
    sayLanUsersNotes(config);
    sayDirectPorts(config);
  }

  /**
   * What a user's content filter could not do in the config about to run
   * (lanUsers/xray.js `config.lanUsersNotes`), said once per line while the
   * service runs (mirrors main.js; the router's own inbounds say theirs in
   * lanUsers/router applyXray).
   */
  const lanUsersNotesSaid = new Set();
  /** Which direct ports this core opened, and any it could not (directPorts.js). */
  function sayDirectPorts(config) {
    for (const line of (config && config.directPortsNotes) || []) send('log', { line, level: line.startsWith('Direct ports') ? 'info' : 'warn' });
  }

  function sayLanUsersNotes(config) {
    for (const line of (config && config.lanUsersNotes) || []) {
      if (lanUsersNotesSaid.has(line)) continue;
      lanUsersNotesSaid.add(line);
      send('log', { line, level: 'warn' });
    }
  }

  /** The peer address a WireGuard outbound dials, for the message below. */
  function wgEndpointOf(o) {
    const peer = o.settings && o.settings.peers && o.settings.peers[0];
    return (peer && peer.endpoint) || '';
  }

  /**
   * A WireGuard that has sent and never been answered, said out loud once.
   * The core reports the failed handshake at [Debug], which nobody runs, so
   * without this the only symptom is "the company sites do not open".
   */
  function reportSilentTunnels(vars) {
    if (!wgSilence) return;
    for (const tag of wgSilence.watch.check(vars)) {
      const ep = wgSilence.by.get(tag);
      send('log', {
        line: getSettings().lang === 'en'
          ? `WireGuard ${ep || tag}: traffic is being routed into this tunnel and nothing is coming back — the peer is not completing the handshake. Check the endpoint, its port, and whether the hop in front of it carries UDP.`
          : `وایرگارد ${ep || tag}: ترافیک به این تونل فرستاده می‌شود ولی هیچ پاسخی برنمی‌گردد — یعنی handshake با peer کامل نمی‌شود. endpoint و پورتش را چک کن و این‌که هاپِ قبل از آن UDP را عبور می‌دهد یا نه.`,
        level: 'warn'
      });
    }
  }

  let lastStats = null;   // the poller's last sample, for the facade's traffic line
  const groupHealth = new GroupHealthWatch();   // a group's members leaving and rejoining the rotation, said in the log
  const stats = new StatsPoller({
    binPath: xray.anyBin(),
    apiPort: getSettings().apiPort,
    onStats: (s) => {
      lastStats = s;
      // what the app has set aside (groupEvict.js), for the live groups view
      if (s.groups) s.setAside = groupEvict.list();
      // each internet's speed and its period's bytes, while several carry the connection (multiWanMeter.js)
      const mwLive = mwQuota.rates();
      if (Object.keys(mwLive).length) s.multiWan = { live: mwLive, usage: mwQuota.usage() };
      // …and each LAN user's, while the core carries them (src/modules/lanUsers/ipc.js)
      const luLive = lanUsers.statsLive();
      if (luLive) s.lanUsers = luLive;
      send('stats', s);
      // a group's members leaving and rejoining the rotation, said in the log
      for (const l of groupHealth.update(s.groups)) send('log', l);
      // ...and one that stays dead set aside, tested by the app until it answers (groupEvict.js)
      for (const l of groupEvict.update(s.groups)) send('log', l);
      groupEvictTick();
      // the internets' bytes into the usage file, lazily: the totals' write below carries them when both are due
      if (mwQuota.dueForSave()) flushMultiWan();
      if (!usage) return;
      usage.tick(s.per);
      // the live figures ride `s.per`; the lifetime total needs neither that
      // resolution on the wire nor on disk
      const now = Date.now();
      if (usage.dirty && now - lastUsageSend >= 5000) { lastUsageSend = now; send('usage', { totals: usage.totals }); }
      if (usage.dueForSave(now)) { usageStore.set('totals', usage.totals); usage.markSaved(now); }
    },
    onRaw: (vars) => {
      reportSilentTunnels(vars);
      // each internet's bytes, from the counters before the groups are folded (multiWanMeter.js) —
      // a cap reached here sets that internet aside and asks for the reload
      mwQuota.tick(vars, stats.groupMap, liveMwSplit);
      // each LAN user's bytes (src/modules/lanUsers/meter.js) — a cap reached here turns them off with one reload
      lanUsers.tick(vars);
    }
  });

  const downloaderOpts = {
    destDir: userBinDir,
    onLog: (line, level) => send('log', { line, level }),
    onProgress: (component, pct) => send('asset-progress', { component, pct })
  };
  // deps.downloader: a test's Downloader over a fake GitHub (coreVersionsIpc.test.js)
  const downloader = deps.downloader ? deps.downloader(downloaderOpts) : new Downloader(downloaderOpts);

  /**
   * After a core's binary changed — a download, or a version chosen in the
   * picker: what was cached about it. binPath caches ONLY the official core
   * (and holds a user-located path), so a change to the fork must not clear it.
   */
  function afterCoreChanged(component) {
    if (component === 'xray') xray.binPath = null;
    xray.forgetVersions();
  }

  /**
   * A core is never replaced under a connection (the version picker's
   * 'cores:install'): a core or the gateway up, a connect in flight, a recovery
   * between its attempts, or a boot connect waiting for the WAN — anything the
   * clients are shown as other than disconnected or an error.
   */
  function coreChangeBlocked() {
    return connectsInFlight.size > 0 || recovering || !!recoverTimer
      || !!store.get('activeServerId', null)
      || !!(xray && xray.running) || !!(tun && tun.active)
      || ['connecting', 'waiting', 'reconnecting', 'connected'].includes(conn.state);
  }

  // the version picker (Settings → Required files → Choose version): the handlers main.js has too
  const coreVersions = createCoreVersionsApi({
    downloader,
    installedVersion: (id) => xray.version(id),
    busy: coreChangeBlocked,
    afterInstall: afterCoreChanged,
    result: () => ({ assets: assetStatus(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable(), xrayReady: xray.binExists() }),
    onLog: (line, level) => send('log', { line, level })
  });

  // Routing share links (routeShare.js): the handlers main.js has too
  const routeShare = createRouteShareApi({
    store,
    getSettings,
    getChains,
    linkOf: buildShareLink,
    parseMany,
    identityOf: (s) => serverIdentity(s, true),
    // an import only adds; it raises the reconnect state when it moves what the live selection connects
    liveSelection: () => (appliedSettings ? store.get('activeServerId', null) : null),
    markLive: () => { serverEditPending = true; },
    pendingKeys
  });

  // The weekly refresh of what the downloader put in place — same as main.js,
  // except on a router. "Never under a live tunnel" meant never there: a router
  // is connected day and night, so its geoip/geosite never moved and
  // bypass-Iran went stale with nothing said. In its quiet hours (local time,
  // ASSET_QUIET_HOURS) the run goes ahead under the live connection, downloads
  // as it always does, and the core is then reloaded on the new files
  // (applyAssetsLive). Hourly there: every 6 h could step over a two-hour window
  // for good (a router started at 11:30 looks at 05:30, 11:30, 17:30, 23:30).
  /** The router's quiet hours, local time: [from, to) — when a house is asleep and a reload of the core costs nobody anything. */
  const ASSET_QUIET_HOURS = [3, 5];
  function inQuietHours(ms) {
    const h = new Date(ms).getHours();
    return h >= ASSET_QUIET_HOURS[0] && h < ASSET_QUIET_HOURS[1];
  }
  const assetUpdater = new AssetUpdater({
    getSettings,
    getCheckedAt: () => store.get('assetsCheckedAt', 0),
    setCheckedAt: (t) => store.set('assetsCheckedAt', t),
    download: async (c) => {
      await downloader.download(c);
      if (c !== 'geo') { if (c === 'xray') xray.binPath = null; xray.forgetVersions(); }
    },
    installed: (id) => !!assetStatus()[id],
    currentVersion: (id) => xray.version(id),
    latestVersion: (id) => downloader.latestVersion(id),
    busy: () => !!(xray.running || (tun && tun.active)),
    liveWindow: (ms) => OPENWRT && inQuietHours(ms),
    applyLive: (done) => applyAssetsLive(done),
    onLog: (line, level) => send('log', { line, level }),
    now: clock
  });
  assetUpdater.start(T.assetEveryMs || (OPENWRT ? 3600 * 1000 : 6 * 3600 * 1000), T.assetFirstMs);

  /**
   * After the weekly run took the files under the live connection (the router's
   * quiet hours): the core is reloaded on them — Xray reads geoip/geosite only
   * when it starts, and a core binary that was replaced runs only from its next
   * start. The tunnel stays up; only the core restarts. A connection that is
   * changing right now (a connect, a recovery, a disconnect) is left alone:
   * whatever core it starts reads the new files anyway. The gateway's sing-box,
   * when it was among them, runs the new version from the gateway's next start.
   */
  async function applyAssetsLive(done) {
    const what = done.join(', ');
    if (!store.get('activeServerId', null) || !(xray && xray.running) || connectsInFlight.size || recovering || recoverTimer || userDisconnecting || isQuitting || xrayReloading) {
      send('log', { line: `Updated in the quiet hours (${what}) — the connection is changing, so the core is not reloaded now; its next start uses the new files`, level: 'info' });
      return;
    }
    // through the queue like every reload (one at a time; built from what the connection was built with)
    await queueReload(`Updated in the quiet hours (${what}) — the core reloaded on the new files`);
  }

  // A proxy journal a dead run left is restored now, as the desktop does at
  // launch (proxy operations run one at a time, so a boot connect waits for
  // it). Only our own port marks a leftover of a build before the journal.
  if (realProxy) {
    repairSystemProxy({ legacyServer: `127.0.0.1:${getSettings().httpPort}` }).then((r) => {
      if (r === 'restored') send('log', { line: 'The system proxy a previous run left set was put back the way it was', level: 'warn' });
      else if (r === 'legacy') send('log', { line: 'The system proxy an older version left pointing at IRNetFree was switched off', level: 'warn' });
    });
  }

  // The leak guard and its crash repair. A `tun-state.json` left in the data dir
  // means the last session died with every physical adapter still pointing at a
  // tunnel that is gone — the machine has no working DNS until the originals go
  // back — and the tunnel process it started may still be running with its
  // routes in place. Deliberately NOT awaited: createService() is synchronous
  // and the restore is a shell round trip. Every operation on the state file is
  // serialized inside the guard, so a connect that starts while the repair is
  // still running cannot lose its own record.
  const leakGuard = new LeakGuard({
    userData: dataDir,
    onLog: (line, level) => send('log', { line, level }),
    run: tunPlatform.run,
    runScriptPrivileged: tunPlatform.runScriptPrivileged,
    platform: process.platform
  });
  const dnsGuardWatch = new DnsGuardWatch({
    guard: leakGuard,
    // and only over a core that is actually running (see main.js)
    isActive: () => !!tun?.active && !tun.managesDns && !userDisconnecting && !isQuitting && !xrayReloading && !!xray?.running,
    onError: () => send('log', { line: 'DNS guard refresh failed; check network protection or reconnect.', level: 'warn' })
  });
  if (process.platform === 'darwin') {
    // Native daemon first (it can be holding the system's DNS right now and it
    // outlives the app; a no-op when the bridge is not there), then both
    // backends' journals, then the guard — EACH ON ITS OWN (macRecovery.js): a
    // step that throws no longer stops the ones after it, and a native failure
    // no longer refuses sing-box / tun2socks connects.
    macRepairPromise = recoverMacNetwork({
      userData: dataDir,
      onLog: (line, level) => send('log', { line, level }),
      guard: async () => {
        await leakGuard.repairAtLaunch();
        if (leakGuard.readState()) throw new Error('Saved DNS recovery is incomplete');
      }
    }).then(e => { if (e) { macRepairError = e; send('log', { line: 'Network recovery required', level: 'error' }); } });
  } else {
    leakGuard.repairAtLaunch().catch((e) => send('log', { line: 'Leak guard repair failed: ' + e.message, level: 'error' }));
  }

  // A hard `kill -9` of the headless server runs no shutdown path at all, so the
  // override would outlive it. This is the same sync, best-effort cleanup the
  // desktop app does on exit (macOS only when already root — nothing can answer
  // a password prompt here); anything it cannot do is repaired at the next launch.
  // The DNS override AND the tunnel itself: restoring the resolvers while the
  // backend keeps the machine's default routes would leave it with a working
  // resolver it cannot reach (and the state file, the launch repair's only
  // record, is gone by then).
  // The core too: a service that died of an exception used to leave its xray
  // running, holding the SOCKS port the respawned service then could not bind.
  process.on('exit', () => {
    // the proxy first, as on the desktop: only what the journal says we set, put back as it was
    if (realProxy) { try { restoreSystemProxySync(); } catch {} }
    try { leakGuard.releaseSync(); } catch {}
    cleanupAllTunsSync();
    try { if (xray && xray.proc) xray.proc.kill(); } catch {}
  });

  // OpenWrt: what a KILLED previous run left behind goes before the first
  // connect. No exit hook runs on a SIGKILL (the OOM killer; procd after a slow
  // stop), so its cores keep running — an xray holding the SOCKS port, a
  // sing-box holding the IRNetFree device and routing the LAN into it — with
  // our rules and table (the QUIC refusal among them) still in the kernel.
  // Only processes whose command line points into THIS service are touched
  // (openwrtNet.ownOrphanCores). doConnect() waits for this; it never rejects.
  const killPid = deps.kill || ((pid, sig) => process.kill(pid, sig));
  // app:quit ends the process (a test hands in a spy, never process.exit)
  const exitProcess = deps.exit || ((code) => process.exit(code));
  async function sweepOrphans() {
    const found = deps.orphans ? deps.orphans() : ownOrphanCores({ dataDir: path.resolve(dataDir), tmpDir: os.tmpdir() });
    if (found.length) {
      send('log', { line: `Ending ${found.length} core process(es) a previous run left behind: ${found.map(f => `${f.pid} ${path.basename(f.argv[0])}`).join(', ')}`, level: 'warn' });
      const alive = (pid) => { try { killPid(pid, 0); return true; } catch { return false; } };
      for (const f of found) { try { killPid(f.pid, 'SIGTERM'); } catch { /* gone already */ } }
      const deadline = Date.now() + 3000;
      while (found.some(f => alive(f.pid)) && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
      for (const f of found) if (alive(f.pid)) { try { killPid(f.pid, 'SIGKILL'); } catch { /* gone meanwhile */ } }
    }
    const gw = makeTun(getSettings(), { quiet: true });
    if (typeof gw.clearLeftovers === 'function') await gw.clearLeftovers();
  }
  const orphanSweep = OPENWRT
    ? sweepOrphans().catch(e => send('log', { line: 'Cleaning up after the previous run failed: ' + ((e && e.message) || e), level: 'warn' }))
    : Promise.resolve();

  /* ----------------------------- settings / data ----------------------------- */
  function getSettings() { return Object.assign({}, DEFAULT_SETTINGS, store.get('settings', {}), ROUTER_FORCED); }

  /* ----------------------------- the kill switch (K1–K6) ----------------------------- */
  // Armed ⇔ settings.killSwitch && connectIntent: the VPN is meant to be on —
  // by the user, or restored at boot. Armed, LAN devices' forwarded traffic to
  // the internet is rejected unless it goes through the tunnel; never the
  // excluded devices, private destinations, the replies of inbound
  // connections, or the router's own traffic (killSwitchOpenwrt.js). Its own
  // table, which the gateway's teardown and the orphan sweep never touch: it
  // survives rebuilds, recoveries, server switches, a crash of this service
  // and — through the snippet /etc/init.d/irnetfree-ks replays at boot — a
  // reboot. The user turning the VPN off (the disconnect clears the intent)
  // or the setting off disarms it; `blocking` = armed with the gateway down.
  const ks = deps.killSwitch ? deps.killSwitch({ dataDir }) : createKillSwitch({ run: tunPlatform.run, dataDir, fs });
  let ksTold = null;   // {enabled|armed|blocking} as last told to the clients
  // A rebuild's own block (the reconnect plan, R-H1; the owner's D1): with the
  // switch off in the settings, the same table is loaded for a Reconnect, an
  // Apply and every automatic recovery — no boot snippet — and lifted once the
  // tunnel is back and answers (holdLan / releaseLan). It needs the intent like
  // the switch itself: whatever clears that lifts it.
  let ksTransient = false;
  function killSwitchState() {
    const enabled = !!getSettings().killSwitch;
    const armed = OPENWRT && ks.isArmed();
    return { enabled, armed, blocking: armed && !(tun && tun.active) };
  }
  /** Tell the clients and the log whenever {enabled, armed, blocking} moved — `blocking` is the LAN's internet, said loudly. */
  function publishKillSwitch() {
    if (!OPENWRT) return;
    const st = killSwitchState();
    const key = `${st.enabled}|${st.armed}|${st.blocking}`;
    if (key === ksTold) return;
    const was = ksTold;
    ksTold = key;
    if (st.blocking) send('log', { line: 'Kill switch: the tunnel is down — LAN internet is blocked until it is back (excluded devices and the router itself are not)', level: 'warn' });
    else if (was && was.endsWith('|true')) send('log', { line: 'Kill switch: the tunnel is back — LAN internet restored', level: 'info' });
    ring.push(`${stamp()} killswitch: ${JSON.stringify(st)}`);
    tell('killswitch', Object.assign({ engaged: st.blocking, router: true }, st));
  }
  // One arm / disarm at a time, in order: a connect's arm and a disconnect's disarm must never race.
  let ksQueue = Promise.resolve();
  function syncKillSwitch(why) {
    if (!OPENWRT) return Promise.resolve();
    ksQueue = ksQueue.then(async () => {
      const s = getSettings();
      const bySetting = !!s.killSwitch && !!store.get('connectIntent', null);
      const want = bySetting || (ksTransient && !isQuitting && !!store.get('connectIntent', null));
      const persistent = () => (ks.isPersistent ? ks.isPersistent() : true);
      const macs = validMacs(s.lanBypassMacs);
      if (want) {
        // armed as far as we remember — but is the table still in the kernel?
        // `fw4 stop` / `fw4 flush`, a package's postinst, a hand `nft flush
        // ruleset` empty the whole ruleset (review I2); asked on every pass
        // except a settings change, which rewrites the table anyway
        if (ks.isArmed() && why !== 'settings' && !(await ks.check())) {
          send('log', { line: 'Kill switch: the table is gone from the kernel (a firewall flush or restart?) — re-arming', level: 'warn' });
        }
        if (!ks.isArmed()) {
          await ks.arm({ bypassMacs: macs, wanDevs: [], persist: bySetting });
          send('log', { line: bySetting
            ? `Kill switch armed (${why}): while the VPN is on and the tunnel is down, LAN internet is blocked; ${macs.length} device(s) excluded`
            : `LAN internet is blocked for the rebuild (the kill switch is off in the settings: this block is lifted once the tunnel is back and answers, and never survives a reboot); ${macs.length} device(s) excluded`, level: 'info' });
        } else if (bySetting !== persistent()) {
          // the switch came on under a rebuild's block (its boot snippet is owed), or went off under one (the snippet goes, the block stays for the rebuild)
          await ks.arm({ bypassMacs: macs, wanDevs: [], persist: bySetting });
        } else if (why === 'settings') {
          await ks.setBypassMacs(macs);
        }
      } else if (ks.isArmed() || why === 'start') {
        const was = ks.isArmed();
        await ks.disarm();   // at start: whatever a killed run or the boot script left behind
        if (was) send('log', { line: `Kill switch disarmed (${why}): the LAN goes direct whenever the tunnel is down`, level: 'info' });
      }
    }).catch((e) => send('log', { line: `Kill switch: ${why} failed: ${(e && e.message) || e}`, level: 'error' }))
      .then(() => publishKillSwitch());
    return ksQueue;
  }
  /** Block the LAN for a rebuild, whatever the switch says (R-H1). Nothing to do where the switch already holds it. */
  function holdLan() {
    if (!OPENWRT || ksTransient) return Promise.resolve();
    ksTransient = true;
    return syncKillSwitch('rebuild');
  }
  /** The rebuild is over — the tunnel is back and answers, or nothing rebuilds it any more: the block goes unless the switch itself wants it. */
  function releaseLan(why) {
    if (!OPENWRT || !ksTransient) return Promise.resolve();
    ksTransient = false;
    return syncKillSwitch(why || 'rebuilt');
  }

  // A saved intent means "the VPN is on" only if the boot connect will run (B1,
  // review I1): with "Connect when the router starts" off the VPN stays off
  // after this boot, and a saved connection that no longer builds brings
  // nothing — so the intent is cleared, and nothing (the kill switch above
  // all) acts on a connection that is not coming: armed with nothing coming
  // was a dark LAN until someone found the UI.
  // It runs as the first step of the kill switch queue — after createService
  // returned, so the caller's listeners see the verdict — and before 'start'.
  function gateBootIntent() {
    const target = store.get('connectIntent', null);
    if (!target) return;
    const s0 = getSettings();
    let why = null;
    if (!s0.autoConnect) why = '"Connect when the router starts" is off, the VPN stays off after this boot';
    else { try { buildPlan(target, s0); } catch (e) { why = `the last connection (${target}) cannot be built any more — ${(e && e.message) || e}`; } }
    if (!why) return;
    send('log', { line: `Auto-connect: ${why}; the saved connection is cleared`, level: s0.autoConnect ? 'error' : 'info' });
    if (s0.killSwitch) {
      send('log', { line: s0.autoConnect
        ? 'Kill switch: not armed — the saved connection cannot be built, nothing will connect; turn the VPN on by hand to arm it'
        : 'Kill switch: not armed at start — "Connect when the router starts" is off, the VPN stays off after this boot', level: s0.autoConnect ? 'warn' : 'info' });
    }
    store.set('connectIntent', null);
  }
  if (OPENWRT) ksQueue = ksQueue.then(gateBootIntent);
  // A new service: armed before the boot connect starts (the boot script
  // already replayed the snippet at boot; this re-applies the same table).
  const ksReady = syncKillSwitch('start');
  // …and while it should be armed, the kernel is asked every T.ksVerifyMs
  // whether the table is still there, and it is re-armed when not (review I2)
  let ksTimer = null;
  if (OPENWRT) {
    ksTimer = setInterval(() => {
      if (isQuitting || !(getSettings().killSwitch || ksTransient) || !store.get('connectIntent', null)) return;
      syncKillSwitch('verify');
    }, T.ksVerifyMs);
    if (ksTimer.unref) ksTimer.unref();
  }

  /**
   * One-time upgrade of the saved servers to the shape the current parser and
   * config builder expect (see migrateStoredServer). Runs at startup and writes
   * back, so it costs one pass over the list per launch at most — every later read
   * of `servers` sees the migrated records without repeating the work.
   *
   * Silent on purpose: it has to run before anything reads `servers`, and at that
   * point createService() has not returned, so no onEvent listener exists yet.
   */
  function migrateServers() {
    const servers = store.get('servers', []);
    if (!Array.isArray(servers) || !servers.length) return;
    const migrated = servers.map(migrateStoredServer);
    // migrateStoredServer returns the very same object when there is nothing to
    // do, so this is false on every launch after the first.
    if (!migrated.some((s, i) => s !== servers[i])) return;
    store.set('servers', migrated);
  }

  /**
   * Convert a pre-phase-2 `dns` setting into `dnsRemote` / `dnsDirect`. Runs
   * before anything reads settings, writes only when something changed.
   */
  function migrateSettingsStore() {
    const raw = store.get('settings', null);
    const { settings, changed } = migrateSettings(raw);
    if (changed) store.set('settings', settings);
  }

  /**
   * What the extensions count as in use (modules.inUseOf): the store as it is
   * now, and the relay's own file (remote/api.js keeps it apart, read-only here).
   */
  function modulesData(settings) {
    let remote = null;
    try { remote = JSON.parse(fs.readFileSync(path.join(dataDir, 'remote.json'), 'utf8')); } catch { /* none, or not JSON */ }
    return { servers: store.get('servers', []), groups: getGroups(), chains: getChains(), pool: getPool(),
      routingProfiles: store.get('routingProfiles', []), settings: settings || getSettings(), lanUsers: store.get('lanUsers', null), remote };
  }

  /** The extensions (modules.js), once — as main.js migrateModulesStore. */
  function migrateModulesStore() {
    const raw = store.get('settings', null);
    const fresh = !raw || raw === DEFAULT_SETTINGS;
    if (!fresh && raw.modulesMigrated === true) return;
    const from = fresh ? {} : raw;
    const modules = MODS.migrateModules(from, modulesData(Object.assign({}, DEFAULT_SETTINGS, from)));
    if (fresh && !Object.keys(modules).length) return;
    store.set('settings', Object.assign({}, fresh ? DEFAULT_SETTINGS : raw, { modules, modulesMigrated: true }));
  }

  /** After a backup restore: what it brought that this store now uses gets its extension too. */
  function installModulesInUse() {
    const s = getSettings();
    const modules = MODS.installInUse(s.modules, MODS.inUseOf(modulesData(s)));
    // installInUse only ever adds: a longer list is a change
    if (Object.keys(modules).length > Object.keys(MODS.normalizeModules(s.modules)).length) store.set('settings', Object.assign({}, store.get('settings', {}), { modules }));
  }

  /**
   * v1.16.2, once per router (`routerRepair`): what a desktop backup restored
   * before v1.16.1 overwrote — the restore kept nothing of the router's then
   * (fix 9 came later). The owner's AC-1304 connected with bypass-ir's
   * in-country DNS set to 1.1.1.1 / 8.8.8.8, asked in plain text from inside
   * Iran; a desktop's backup also always carries lanBlockQuic:false (the
   * desktop has no such switch, and every LAN QUIC flow then held a SOCKS UDP
   * session — descriptors the gateway ran out of) and autoConnect:false (every
   * restart then left the LAN direct, the kill switch unarmed).
   *
   * Only with a desktop's TRACE in the stored settings: an in-country list of
   * public resolvers alone (the router's menu offers Iranian ones only), or a
   * value the router's UI has not been able to set since v1.13.0 — a choice
   * made on the router itself is left alone. Never touched: the kill switch,
   * the routing mode, the DoH list, sniffing, LAN access, the rules. Said once
   * at warn; each value can be set back under Settings, and it never runs again.
   */
  function repairRouterSettings() {
    const raw = Object.assign({}, store.get('settings', {}));
    const direct = Array.isArray(raw.dnsDirect) ? raw.dnsDirect : null;
    const publicDirect = !!direct && direct.length > 0 && direct.every(e => PUBLIC_ANYCAST_DNS.has(resolverIp(e) || ''));
    const fromDesktop = publicDirect || raw.systemProxy === true || raw.launchAtLogin === true
      || (typeof raw.tunBackend === 'string' && raw.tunBackend !== 'sing-box')
      || (typeof raw.tunAppMode === 'string' && raw.tunAppMode !== 'off');
    const did = [];
    if (fromDesktop && raw.lanBlockQuic === false) { raw.lanBlockQuic = true; did.push('QUIC (UDP 443) from the LAN is refused again'); }
    if (fromDesktop && raw.autoConnect === false) { raw.autoConnect = true; did.push('"Connect when the router starts" is on again'); }
    if (publicDirect) {
      did.push(`the in-country DNS is ${DEFAULT_SETTINGS.dnsDirect.join(', ')} instead of the public ${direct.join(', ')}`);
      raw.dnsDirect = DEFAULT_SETTINGS.dnsDirect.slice();
    }
    store.assign(did.length ? { settings: raw, routerRepair: 1 } : { routerRepair: 1 });
    if (did.length) send('log', { line: `Router settings repaired once (a desktop backup restored before v1.16.1 had overwritten them): ${did.join('; ')} — each can be set back under Settings`, level: 'warn' });
  }

  /** Groups (groups.js), as on the desktop. */
  function getGroups() {
    const groups = store.get('groups', []);
    return Array.isArray(groups) ? groups : [];
  }

  function getChains() {
    const chains = store.get('chains', null);
    if (Array.isArray(chains)) return chains;
    const legacy = store.get('chain', []) || [];
    const seed = legacy.length >= 2 ? [{ id: 'chain-' + Date.now().toString(36), name: 'زنجیره ۱', members: legacy.slice() }] : [];
    store.set('chains', seed);
    return seed;
  }

  /** The routing profiles, migrated (see main.js): none stored yet → today's advanced-routing settings as `rp-default`, written once. */
  function getRoutingProfiles() {
    const { profiles, changed } = migrateProfiles({ stored: store.get('routingProfiles', null), settings: getSettings() });
    if (changed) store.set('routingProfiles', profiles);
    return profiles;
  }

  /** routing:setProfiles (see main.js): each normalized, rp-default mirrored into the settings. */
  function setRoutingProfiles(list) {
    if (!Array.isArray(list)) return { ok: false, error: 'not a list of profiles', profiles: getRoutingProfiles(), pendingReconnect: pendingKeys() };
    const { profiles } = migrateProfiles({ stored: list, settings: getSettings() });
    store.set('routingProfiles', profiles);
    const stored = store.get('settings', {});
    const mirrored = mirrorToSettings(profiles, stored);
    if (mirrored !== stored) store.set('settings', mirrored);
    return { ok: true, profiles, pendingReconnect: pendingKeys() };
  }

  function getPool() {
    const raw = store.get('pool', []);
    if (!Array.isArray(raw)) return [];
    return raw.filter(e => e && e.id).map(e => ({
      id: String(e.id),
      name: String(e.name || 'Proxy').trim() || 'Proxy',
      target: String(e.target || ''),
      socksPort: parseInt(e.socksPort, 10) || 0,
      httpPort: parseInt(e.httpPort, 10) || 0,
      enabled: e.enabled !== false
    }));
  }

  /* ----------------------------- process routing ----------------------------- */
  /**
   * Process names referenced by advanced routing 'process' rules — the rules of
   * the routing profile `serverId` connects (the live connection's when not
   * given), else the settings' own (rp-default's mirror), as before.
   */
  function activeProcNames(settings, serverId) {
    if (!settings || !settings.advancedRouting) return [];
    return [...new Set(procRules(settings, serverId)
      .filter(r => r && r.type === 'process' && r.value)
      .map(r => String(r.value)))];
  }

  function procRules(settings, serverId) {
    const id = serverId === undefined ? store.get('activeServerId', null) : serverId;
    if (isAdvancedSelection(id)) {
      const profiles = getRoutingProfiles();
      const pid = profileIdOf(id, profiles);
      const profile = pid && profiles.find(p => p.id === pid);
      if (profile) return profile.rules || [];
    }
    return settings.routeRules || [];
  }
  const loadProcCache = () => store.get('procIpCache', {}) || {};
  // Coalesced: the watcher rewrites this every 20 s for the life of a tunnel,
  // and a save() rewrites the whole store (every server, fsync, rename) for it.
  const saveProcCache = (c) => store.setLazy('procIpCache', c);

  /** See main.js: the settings with `procIps` — what each process the connect's rules name uses now. */
  async function effectiveSettings(serverId, base) {
    const s = base || getSettings();
    const names = activeProcNames(s, serverId);
    if (!names.length) return s;
    const cache = loadProcCache();
    pruneProcCache(cache);
    let ipsByName = {};
    try { const r = await collectProcessIps(names, cache); ipsByName = r.ips; saveProcCache(cache); }
    catch (e) { send('log', { line: 'Process routing resolve failed: ' + e.message, level: 'warn' }); }
    const procIps = {};
    for (const n of names) procIps[n] = ipsByName[n] || (cache[n] && cache[n].ips) || [];
    return Object.assign({}, s, { procIps });
  }

  /* ----------------------------- plan / config ----------------------------- */
  // Mirrors main.js buildPlan() / buildActive(). Kept in sync deliberately
  // (duplicated so the desktop app stays untouched).
  function buildPlan(serverId, settings) {
    const servers = store.get('servers', []);
    const serversById = {};
    for (const s of servers) serversById[s.id] = s;
    // groups beside the servers, as main.js has them
    Object.assign(serversById, groupRecordsById(getGroups(), Object.assign({}, serversById)));
    const byId = (id) => servers.find(s => s.id === id) || (isGroupRecord(serversById[id]) ? serversById[id] : null);

    const chains = getChains();
    const chainById = {};
    for (const c of chains) chainById[c.id] = c;
    const membersOf = (c) => (c && Array.isArray(c.members) ? c.members.map(id => serversById[id]).filter(Boolean) : []);
    const chainsById = {};
    for (const c of chains) chainsById[c.id] = membersOf(c);
    const legacyIds = store.get('chain', []) || [];
    const legacyChain = legacyIds.map(byId).filter(Boolean);
    // A chain is its members in order, or nothing: one that lost a member —
    // deleted, or replaced by a subscription update — is not a shorter chain.
    // [xhttp → corporate WireGuard] without its first hop is the WireGuard
    // dialled from the ISP, the very thing the chain was built to avoid.
    // Refused, by name, wherever this plan uses it (like the advanced default
    // that no longer exists, in configBuilder).
    const lostMember = (ids) => Array.isArray(ids) && ids.some(id => !serversById[id]);
    const brokenChain = (name) => new Error(settings.lang === 'en'
      ? `The chain “${name}” lost a server (it was removed, or replaced by a subscription update) — connecting would skip that hop. Put the server back into the chain under Chain.`
      : `زنجیرهٔ «${name}» یکی از سرورهایش را از دست داده (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — اتصال آن هاپ را دور می‌زد. در بخشِ زنجیره سرور را دوباره در زنجیره بگذار.`);
    const refuseBroken = (tg) => {
      if (tg === 'chain' && lostMember(legacyIds)) throw brokenChain(legacyChain.map(s => s.name).join(' → '));
      if (String(tg).indexOf('chain:') === 0) {
        const c = chainById[String(tg).slice('chain:'.length)];
        if (c && lostMember(c.members)) throw brokenChain(c.name || c.id);
      }
    };

    let plan, label;
    let entryAddrs = [];
    const addEntryForTarget = (tg) => {
      if (!tg || tg === 'direct' || tg === 'block') return;
      if (tg === 'chain') { if (legacyChain[0]) entryAddrs.push(...entryAddressesOf(legacyChain[0])); return; }
      if (String(tg).indexOf('chain:') === 0) {
        const m = chainsById[String(tg).slice('chain:'.length)];
        if (m && m[0]) entryAddrs.push(...entryAddressesOf(m[0]));
        return;
      }
      if (serversById[tg]) entryAddrs.push(...entryAddressesOf(serversById[tg]));
    };

    if (serverId === '__pool__') {
      const targetExists = (tg) => {
        if (String(tg).indexOf('chain:') === 0) { const m = chainsById[String(tg).slice('chain:'.length)]; return !!(m && m.length >= 2); }
        return !!serversById[tg];
      };
      const enabled = getPool().filter(e => e.enabled && e.socksPort);
      for (const e of enabled) refuseBroken(e.target);
      const entries = enabled.filter(e => targetExists(e.target))
        .map(e => ({ id: e.id, name: e.name, target: e.target, socksPort: e.socksPort, httpPort: e.httpPort }));
      if (!entries.length) throw new Error(settings.lang === 'en'
        ? 'Enable at least one valid proxy in the pool (with a port and an existing target).'
        : 'حداقل یک پروکسیِ معتبر در استخر را فعال کن (با پورت و یک مقصدِ موجود).');
      plan = { mode: 'pool', entries, primary: entries[0].target, serversById, chainsById, chain: legacyChain };
      label = (settings.lang === 'en' ? '🧩 Proxy Pool' : '🧩 استخر پروکسی') + ` (${entries.length})`;
      for (const e of entries) addEntryForTarget(e.target);
    } else if (isAdvancedSelection(serverId)) {
      // A routing profile (routingProfiles.js): `__advanced__:<id>`, or plain
      // `__advanced__` — the first one (LuCI, old stores, old selections).
      const profiles = getRoutingProfiles();
      const pid = profileIdOf(serverId, profiles);
      const profile = pid && profiles.find(p => p.id === pid);
      if (!profile) throw new Error(settings.lang === 'en'
        ? 'This routing profile no longer exists — choose another one under Routing.'
        : 'این پروفایلِ روتینگ دیگر وجود ندارد — در بخشِ روتینگ یکی دیگر انتخاب کن.');
      // its process rules as the addresses those processes use now (effectiveSettings)
      const rules = resolveProcessRules(Array.isArray(profile.rules) ? profile.rules : [], settings.procIps);
      const def0 = profile.def || (servers[0] && servers[0].id) || 'direct';
      if (def0 === 'base' && !profile.base) throw new Error(settings.lang === 'en'
        ? 'This routing sends everything else out through its base, but it has no base — choose one under Routing.'
        : 'این روتینگ بقیهٔ ترافیک را از پایه خارج می‌کند ولی پایه‌ای ندارد — در بخشِ روتینگ یک پایه انتخاب کن.');
      // "exit at the base" is the base itself from here on (routingProfiles.resolveBaseTargets)
      const { rules: atBase, def, defVia } = resolveBaseTargets({ rules, def: def0, defVia: profile.defVia, base: profile.base });
      // leaving from a base that is gone is refused, as riding on one is (configBuilder's baseGone):
      // left out, a rule's traffic would follow the default — perhaps direct
      const baseHere = (b) => String(b).indexOf('chain:') === 0
        ? ((chainsById[String(b).slice('chain:'.length)] || []).some(x => x && x.outbound))
        : !!(serversById[b] && serversById[b].outbound);
      if (profile.base && (def0 === 'base' || rules.some(r => r && r.target === 'base')) && !baseHere(profile.base)) throw new Error(settings.lang === 'en'
        ? 'Advanced routing: the base this routing leaves from no longer exists (it was removed, or replaced by a subscription update) — choose another base under Routing.'
        : 'روتینگ ویژه: پایه‌ای که این روتینگ از آن خارج می‌شود دیگر وجود ندارد (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — در بخش روتینگ پایهٔ دیگری انتخاب کن.');
      plan = { mode: 'advanced', profileId: profile.id, serversById, chainsById, chain: legacyChain, rules: atBase, def, defVia, base: profile.base, useMode: profile.useMode };
      label = '🧭 ' + (profile.name || (settings.lang === 'en' ? 'Advanced routing' : 'روتینگ ویژه'));
      // every target and every base one goes through is refused when broken; the
      // bypass is cut for what is dialled directly — a base, never a target behind it
      const { targets, vias, entries } = advancedTargets(plan);
      for (const tg of [...targets, ...vias]) refuseBroken(tg);
      for (const tg of entries) addEntryForTarget(tg);
    } else if (chainById[serverId]) {
      refuseBroken('chain:' + serverId);
      const members = membersOf(chainById[serverId]);
      if (members.length < 2) throw new Error(settings.lang === 'en' ? 'This chain needs at least 2 servers' : 'این زنجیره حداقل به ۲ سرور نیاز دارد');
      plan = { mode: 'chain', chain: members, name: chainById[serverId].name };
      label = chainById[serverId].name;
      entryAddrs = entryAddressesOf(members[0]);
    } else if (serverId === '__chain__') {
      refuseBroken('chain');
      if (legacyChain.length < 2) throw new Error(settings.lang === 'en' ? 'The chain needs at least 2 servers' : 'زنجیره حداقل به ۲ سرور نیاز دارد');
      plan = { mode: 'chain', chain: legacyChain };
      label = legacyChain.map(s => s.name).join(' → ');
      entryAddrs = entryAddressesOf(legacyChain[0]);
    } else {
      const server = byId(serverId);
      if (!server) throw new Error(settings.lang === 'en' ? 'Server not found' : 'سرور پیدا نشد');
      plan = { mode: 'single', server };
      label = server.name;
      entryAddrs = entryAddressesOf(server, rawApplies(server, settings, RAW_OPTS));
    }
    entryAddrs = [...new Set(entryAddrs.filter(Boolean))];
    return { plan, label, entryAddrs };
  }

  function buildActive(serverId, settings) {
    const { plan, label, entryAddrs } = buildPlan(serverId, settings);
    // A JSON server set to run raw: its own config, as written — a single-server
    // connect only (configBuilder.buildRawConfig). The app's routing mode, the
    // geo rules it would have skipped and the router's DNS block are not in it.
    const rawServer = rawServerOf(plan, settings, RAW_OPTS);

    const geoSt = assetStatus();
    const geoAssets = !!(geoSt.geoip && geoSt.geosite);
    let geoWarn = null;
    const usesGeo = plan.mode === 'pool' ? false : (
      (plan.mode === 'advanced' && ((plan.rules || []).some(r => r && /^(geoip|geosite):/i.test(String(r.value || ''))))) ||
      (plan.mode !== 'advanced' && (settings.routingMode === 'bypass-ir' || settings.routingMode === 'bypass-cn' || (settings.blockAds && plan.mode !== 'advanced'))));
    if (!geoAssets && usesGeo && !rawServer) {
      geoWarn = settings.lang === 'en'
        ? 'Geo files (geoip/geosite) are missing — geo-based rules were skipped. Download them under Settings → Required files.'
        : 'فایل‌های geo (geoip/geosite) موجود نیست — قوانین مبتنی بر geo نادیده گرفته شد. از تنظیمات → فایل‌های موردنیاز دانلودشان کن.';
      // a log line too: on a router bypass-ir then IS global routing, and a
      // toast at connect time is gone before anyone reads it (field report D4)
      send('log', { line: geoWarn, level: 'warn' });
    }

    // Per-config core selection (see engineChoice.js): a single server's own
    // choice, else the default engine; multi-server plans run on PattN when any
    // member needs it. The EFFECTIVE engine (after fallback when the binary is
    // missing) decides the config format.
    // TUIC / AnyTLS (engineChoice.isSingboxOnly): sing-box or nothing. The
    // router moves every sing-box config to Xray (below), which has neither —
    // refused there by name; elsewhere a missing sing-box is said here, rather
    // than as resolveEngine's fallback and Xray's "unknown protocol".
    const sbOnly = plan.mode === 'single' && isSingboxOnly(plan.server) ? plan.server : null;
    if (sbOnly && OPENWRT) throw new Error(singboxOnlyError(sbOnly, 'router', settings.lang));
    if (sbOnly && !xray.resolveBin('sing-box')) throw new Error(singboxOnlyError(sbOnly, 'missing', settings.lang));
    // SNI spoof (sniSpoof.js): sing-box 1.14+ as root, or refused by name — never
    // run without the spoof it asked for. The OpenWrt router moves every
    // sing-box config to Xray (below), which cannot forge a hello: refused there.
    const spoofing = plan.mode === 'single' && !isGroupRecord(plan.server) && !rawServer && spoofsSni(plan.server, settings) ? plan.server : null;
    if (spoofing) {
      if (OPENWRT) throw new Error(sniSpoofError(spoofing, 'router', settings.lang));
      const sbBin = xray.resolveBin('sing-box');
      if (!sbBin) throw new Error(sniSpoofError(spoofing, 'missing', settings.lang));
      const sbVersion = singboxVersionOf(sbBin);
      if (!sbVersion) throw new Error(sniSpoofError(spoofing, 'version', settings.lang));
      if (!singboxSpoofs(sbVersion)) throw new Error(sniSpoofError(spoofing, 'old', settings.lang, sbVersion));
      // Windows on ARM: refused there by name, as main.js does (plan 01 A14)
      if (process.platform === 'win32' && process.arch === 'arm64') throw new Error(sniSpoofError(spoofing, 'arm64', settings.lang));
      if (!spoofElevated(process.platform, () => tunPlatform.isElevated())) throw new Error(sniSpoofError(spoofing, 'admin', settings.lang, process.platform));
    }
    let engine = xray.resolveEngine(chooseEngine(plan, settings.defaultEngine, { sniSpoof: MODS.isOn(settings, 'sniSpoof') })).id;
    let config;
    // A raw config is Xray's own format: it runs on an Xray core, whatever the choice.
    if (rawServer && engineFormat(engine) === 'sing-box') engine = xray.resolveEngine('xray').id;
    // A router's LAN has names only because the core answers every port-53
    // packet (dnsBuilder's hijack), and a config on the sing-box core carries
    // none — every device behind the router without DNS, the v1.13.4 failure.
    // There the config runs on Xray, and the log says why.
    if (OPENWRT && engineFormat(engine) === 'sing-box') {
      send('log', { line: 'This config is set to the sing-box core, which has no port-53 hijack: the LAN behind the router would have no DNS — running it on Xray instead', level: 'warn' });
      engine = xray.resolveEngine('xray').id;
    }
    if (rawServer) {
      config = buildRawConfig(rawServer, settings);
    } else if (engineFormat(engine) === 'sing-box') {
      try {
        // a path that reads names: sing-box's own cut (record_fragment), by the binary's version
        config = buildSingboxConfig(plan.server, Object.assign({}, settings, { cutHello: pathCut, singboxVersion: singboxVersionOf(xray.resolveBin('sing-box')) }));
      } catch (e) {
        // what sing-box cannot carry runs on Xray — but a TUIC / AnyTLS has no Xray (a pinned certificate)
        if (sbOnly) throw new Error(singboxOnlyError(sbOnly, 'pin', settings.lang));
        // …and a spoofing config has no Xray either: only sing-box forges the hello
        if (spoofing) throw new Error(sniSpoofError(spoofing, 'carry', settings.lang, e.message));
        send('log', { line: `sing-box: ${e.message} — using Xray`, level: 'warn' });
        engine = 'xray';
      }
      const spoofTls = spoofing && config && config.outbounds && config.outbounds[0] && config.outbounds[0].tls;
      if (spoofTls && spoofTls.spoof) send('log', { line: `SNI spoof: a forged ClientHello with "${spoofTls.spoof}" (${spoofTls.spoof_method || 'wrong-sequence'}) goes before the real one`, level: 'info' });
    }
    if (!config) {
      // sniffRouteOnly: a device behind a router may run its own VPN client (configBuilder.sniffingFor).
      // Given here, never a setting: a backup a desktop restores must not carry it.
      config = buildConfig(Object.assign({}, plan), Object.assign({}, settings, { geoAssets, sniffRouteOnly: OPENWRT, cutHello: pathCut }));
    }
    // The router's DNS block (v1.16.2, dnsBuilder.routerDnsTuning): 8 s per
    // DoH server, the DoH servers raced, a known name answered from cache
    // through an outage of the exit's DoH. Here, after buildConfig, so the
    // connect and every rebuild get it and a desktop's config never does —
    // nor a raw config, whose DNS runs as written.
    if (OPENWRT && !rawServer && engineFormat(engine) === 'xray' && config.dns) config.dns = routerDnsTuning(config.dns);
    // the users' transparent mode: their configs' loopback inbounds — the connect's own, or a reload's running ones (lanUsers/router)
    if (OPENWRT && engineFormat(engine) === 'xray') lanRouter.applyXray(config, { serverId, plan, settings, raw: !!rawServer });
    // A router carries a house: one access-log line per connection, through the
    // service's stdout into syslog, is real CPU on a Cortex-A7 (the AC-1304 log
    // was a wall of `accepted udp:…`). Kept when the user asks for a verbose
    // level — that is how today's two faults were read. Here, not in the
    // connect, so every config the router builds has it: a reload (process
    // routes, a group's member set aside, the quiet-hours update) used to
    // bring the access log back — a line per LAN connection, flooding the
    // 500-line log ring and every events stream.
    if (OPENWRT && !/^(info|debug)$/i.test(String(settings.logLevel || ''))) {
      config.log = Object.assign({}, config.log, { access: 'none' });
    }
    return { plan, label, entryAddrs, config, geoWarn, engine };
  }

  /**
   * allowInsecure is gone from the core (see certPin.js): before the plan is
   * built, read and store the certificate of every server the plan dials
   * directly that asked for it and has no pin yet — one dial each, in parallel,
   * 5 s at most. A failed probe is logged and the core then verifies the
   * certificate itself; its own error is the user's signal. A server behind
   * another hop cannot be probed from here.
   */
  async function ensureCertPins(serverId, settings) {
    // on a path that reads names a certificate is the real site's, not the server's: nothing learned or dropped from it
    if (pathCut) return;
    let plan;
    try { plan = buildPlan(serverId, settings).plan; } catch { return; }   // buildActive reports it
    const { probe, behind } = pinTargets(plan);
    for (const s of behind) {
      send('log', { line: `${s.name} sits behind a proxy; its certificate cannot be pinned automatically — connect to it directly once to pin it`, level: 'warn' });
    }
    // A certificate that rotated since it was pinned makes the core refuse every
    // dial to that server, and it says so only at log level `info` — which the
    // app does not run at, so healCertPin() below never hears it and the server
    // is dead for good. Asking the servers ourselves works at any log level: a
    // pin that no longer matches is dropped here, and the probe below (which
    // picks up every directly-dialled server without a pin) learns the new one
    // on this same connect.
    //
    // Only the pins that are DUE (certPin.recheckDue): a rotation is a rare
    // event and the check is a TLS dial per server on every connect and every
    // network-change recovery. Whatever was asked is stamped, stale or not.
    const now = Date.now();
    const due = directServers(plan).filter(x => recheckDue(x, now));
    const stale = due.length ? await staleCertPins(due, fetchLeafPin).catch(() => []) : [];
    if (due.length) {
      const dueIds = new Set(due.map(x => x.id));
      const staleIds = new Set(stale.map(x => x.id));
      store.set('servers', store.get('servers', []).map(x => {
        if (!dueIds.has(x.id)) return x;
        const out = Object.assign({}, x, { certPinCheckedAt: now });
        if (staleIds.has(x.id)) { delete out.certPin; delete out.certPinAt; }
        return out;
      }));
      for (const x of stale) {
        send('log', { line: `Certificate changed for ${x.name} — the old pin is gone; the one it presents now will be pinned instead`, level: 'warn' });
        delete x.certPin; delete x.certPinAt;   // the plan holds the same objects
      }
    }
    for (const x of stale) if (!probe.includes(x)) probe.push(x);
    if (!probe.length) return;
    const learned = {};
    await Promise.all(probe.map(async (s) => {
      const tlsSettings = s.outbound.streamSettings.tlsSettings;
      try {
        const pin = await fetchLeafPin({ host: s.address, port: s.port, servername: tlsSettings.serverName || s.address });
        learned[s.id] = pin;
        send('log', { line: `Certificate pinned on first use for ${s.name}: ${pin}`, level: 'info' });
      } catch (e) {
        send('log', { line: `Could not read the certificate of ${s.name} to pin it (${e.message}) — the core will verify it itself`, level: 'warn' });
      }
    }));
    if (!Object.keys(learned).length) return;
    const certPinAt = new Date().toISOString();
    // A pin learned now was, by definition, checked now.
    store.set('servers', store.get('servers', []).map(s => learned[s.id] ? Object.assign({}, s, { certPin: learned[s.id], certPinAt, certPinCheckedAt: Date.now() }) : s));
  }

  /**
   * The core reports a pinned certificate that no longer matches at log level
   * info only, once the dial's retries are spent (certPin.js). Clear the stale
   * pin so the next connect pins the new one — and only that: a changed
   * certificate deserves a look before it is trusted again, so no reconnect.
   */
  function healCertPin(line) {
    if (pathCut) return;   // the mismatch is the real site's certificate, not a rotated one
    const hit = pinWatch.onLine(line);
    if (!hit) return;
    const ids = new Set(hit.map(s => s.id));
    store.set('servers', store.get('servers', []).map(s => {
      if (!ids.has(s.id)) return s;
      const out = Object.assign({}, s);
      delete out.certPin; delete out.certPinAt;
      return out;
    }));
    for (const s of hit) send('log', { line: `Certificate changed for ${s.name} — pin cleared, reconnect to pin the new one`, level: 'warn' });
  }

  /* ----------------------------- connect / disconnect ----------------------------- */
  // The resolver behind the two lookups below (trustedDns); the gateway tests
  // answer names themselves — no test may ask a real resolver.
  const resolveName = deps.resolveHost || resolveHost;
  const lastWgEndpointIps = new Map();   // endpoint name → the address the last connect resolved
  const lastEntryHostIps = new Map();    // entry server name → the addresses the last connect resolved
  // the per-app configs' step of every connect and reload (see main.js) — a desktop's alone: never on a router
  const perAppStep = createPerApp({
    storeLists: () => ({ servers: store.get('servers', []), groups: getGroups(), chains: getChains() }),
    resolveHost: (h, o) => resolveName(h, o), lastWg: lastWgEndpointIps, getFreePorts,
    log: (l) => send('log', l)
  });

  /**
   * @returns {Promise<{ ok: boolean, tunError?: string|null, stale?: boolean }>}
   *   `stale: true` means a disconnect (or a newer connect) overtook this call
   *   before it finished: nothing was emitted and nothing was started, and the
   *   caller must not treat it as either a success or a failure worth retrying.
   */
  /**
   * The settings for this connect, with every WireGuard peer endpoint that is a
   * NAME resolved to an address (see configBuilder.wgEndpointHosts for why).
   * A name nobody can resolve is left as it is — the core's own error is clearer
   * than anything invented here.
   *
   * For EVERY core, not just the fork any more: a core that has to resolve the
   * endpoint itself and fails takes the whole process down with it (see
   * engineChoice.js). The lookup goes through trustedDns, so a network that
   * answers every name with a fake-IP address does not get to place the peer.
   */
  async function withWgEndpointIps(serverId, settings) {
    let hosts = [];
    try {
      hosts = wgEndpointHosts(buildPlan(serverId, settings).plan);
    } catch { return settings; }
    if (!hosts.length) return settings;
    const map = {};
    const notes = [];
    await Promise.all(hosts.map(async (h) => {
      const r = await resolveName(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
      if (!r || !r.ips.length) {
        // A recovery rebuilds with the kill switch armed and the guard held, so
        // nothing resolves at that moment — and a name left to the core can take
        // the official core down with it (see above). The address the tunnel was
        // using a moment ago is the best answer there is.
        const last = lastWgEndpointIps.get(h);
        if (last) {
          map[h] = last;
          notes.push(`${h} does not resolve right now — using ${last}, the address of the last connect`);
          return;
        }
        send('log', { line: `Could not resolve the WireGuard endpoint ${h} — leaving it to the core`, level: 'warn' });
        return;
      }
      map[h] = r.ips[0];
      lastWgEndpointIps.set(h, r.ips[0]);
      if (r.source === 'doh') {
        notes.push(`this network answered ${h} with ${r.suspect.join(', ')}; using ${r.ips[0]} from DoH instead`);
      } else if (r.source === 'os-suspect') {
        notes.push(`${h} resolves to ${r.ips[0]}, which no public server can be — if the endpoint is not on this LAN, the network is answering for it`);
      }
    }));
    for (const n of notes) send('log', { line: 'WireGuard endpoint: ' + n, level: 'warn' });
    const named = Object.keys(map);
    if (!named.length) return settings;
    send('log', { line: 'WireGuard endpoint: ' + named.map(h => `${h} → ${map[h]}`).join(', '), level: 'info' });
    return Object.assign({}, settings, { wgEndpointIps: map });
  }

  /**
   * The settings for this connect, with the addresses of every entry server
   * the core dials by NAME (configBuilder.entryHosts) — answered from the
   * config, so the core never asks the OS for its own server (see
   * configBuilder.pinEntryHosts: under TUN the OS resolver is the tunnel, and
   * the question waited on the very server it was about). Only under TUN:
   * without a tunnel the OS resolver is the network's and nothing loops.
   *
   * Resolved here, before the tunnel and the guard, through trustedDns like
   * the WireGuard endpoints. A recovery rebuilds under the armed kill switch
   * and the held guard, where nothing resolves: the addresses of the last
   * connect are the best answer there is. A name with neither is left to the
   * core, as before.
   */
  async function withEntryHostIps(serverId, settings) {
    if (!settings.tunMode) return settings;
    let hosts = [];
    try {
      hosts = entryHosts(buildPlan(serverId, settings).plan);
    } catch { return settings; }
    if (!hosts.length) return settings;
    const map = {};
    const notes = [];
    await Promise.all(hosts.map(async (h) => {
      const r = await resolveName(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
      if (!r || !r.ips.length) {
        const last = lastEntryHostIps.get(h);
        if (last) {
          map[h] = last;
          notes.push(`${h} does not resolve right now — using ${last.join(', ')}, the address of the last connect`);
          return;
        }
        send('log', { line: `Could not resolve the server ${h} — leaving it to the core, which asks the system resolver`, level: 'warn' });
        return;
      }
      map[h] = r.ips.slice();
      lastEntryHostIps.set(h, r.ips.slice());
      if (r.source === 'doh') {
        notes.push(`this network answered ${h} with ${r.suspect.join(', ')}; using ${r.ips.join(', ')} from DoH instead`);
      } else if (r.source === 'os-suspect') {
        notes.push(`${h} resolves to ${r.ips.join(', ')}, which no public server can be — if the server is not on this LAN, the network is answering for it`);
      }
    }));
    for (const n of notes) send('log', { line: 'Server address: ' + n, level: 'warn' });
    const named = Object.keys(map);
    if (!named.length) return settings;
    send('log', { line: 'Server address: ' + named.map(h => `${h} → ${map[h].join(', ')}`).join('; '), level: 'info' });
    return Object.assign({}, settings, { entryHostIps: map });
  }

  // The probe behind muxFor; the mux tests hand in their own verdicts — no test may start a core
  const muxProbe = deps.probeMux || probeMux;
  // A router tests one server at a time: three cold test cores at once on its
  // CPU make the 5 s mux share easy to miss (final review, minor 7)
  const MUX_PARALLEL = OPENWRT ? 1 : PROBE_PARALLEL;

  /**
   * Mux for this connect (mux.js, spec §4). `auto` tests every eligible server
   * the plan dials as a target of its own that has no fresh verdict, or one
   * marked for a re-test — before the config is built, with the names this
   * connect resolved, at most three at once (one on a router) and 8 s each —
   * and remembers the answers (the store's `muxProbes`). A recovery's connect
   * (`recovery`) tests nothing: it takes what is remembered (mux.js judge).
   * `on` takes them all untested; `off` changes nothing. `ids` go to
   * buildConfig as `muxServerIds`; `fps` stay with the live connection, for a
   * drop to mark for a re-test (recheckLiveMux). A chain's hops never get mux,
   * nor a config on the sing-box engine.
   */
  async function muxFor(serverId, settings, recovery) {
    const none = { ids: [], fps: [] };
    const mode = muxMode(settings.mux);
    // off — unless a server is set to Mux on (its own `mux`, the editor's Advanced tab)
    if (mode === 'off' && !(store.get('servers', []) || []).some((s) => s && s.mux === 'on')) return none;
    let plan;
    try { plan = buildPlan(serverId, settings).plan; } catch { return none; }   // buildActive reports it
    let engine = xray.resolveEngine(chooseEngine(plan, settings.defaultEngine), { quiet: true }).id;
    if (OPENWRT && engineFormat(engine) === 'sing-box') engine = xray.resolveEngine('xray', { quiet: true }).id;   // as buildActive runs it
    if (engineFormat(engine) === 'sing-box') return none;
    const servers = muxCandidates(plan, rawServerOf(plan, settings, RAW_OPTS));
    if (!servers.length) return none;
    const { muxIds, learnt } = await decideMux({
      mode, servers, cache: store.get('muxProbes', {}), now: Date.now(), recovery: !!recovery,
      parallel: MUX_PARALLEL,
      probe: (server) => muxProbe(server, {
        buildTestConfig: (target, port) => buildTestConfig(target, port, { entryHostIps: settings.entryHostIps, ipv6: settings.ipv6, cutHello: pathCut }),
        startTest: (config) => xray.startTest(config, testEngineFor(engine)),
        getFreePort,
        httpThroughProxy
      }),
      log: (line, level) => send('log', { line, level })
    });
    if (learnt.length) store.set('muxProbes', rememberVerdicts(store.get('muxProbes', {}), learnt, Date.now()));
    return { ids: muxIds, fps: servers.filter((s) => muxIds.includes(s.id)).map(muxFingerprint) };
  }

  /**
   * A muxed connection that dropped: its servers' ok verdicts are marked for a
   * re-test (markRecheck) — the recovery's connect still muxes them (it never
   * tests), the next connect the user or the boot makes tests them again.
   * Nothing is written when they are marked already.
   */
  function recheckLiveMux() {
    if (!liveMux) return;
    const cache = store.get('muxProbes', {});
    const next = markRecheck(cache, liveMux.fps);
    liveMux = null;
    if (next !== cache) store.set('muxProbes', next);
  }

  /**
   * A connect, tracked while it is in flight. A drop that lands inside one —
   * the core dying while the gateway is still being built — waits for it
   * before it rebuilds (recoverFromDrop): a second connect started beside it
   * built a second gateway while the first was inside start(), and the
   * loser's undo deleted the shared nft table by name. The work itself is
   * connectOnce(). (main.js: doConnect / onConnectionDrop.)
   */
  function doConnect(serverId, opts) {
    const p = connectOnce(serverId, opts);
    connectsInFlight.add(p);
    const settled = () => connectsInFlight.delete(p);
    p.then(settled, settled);
    // after `settled` (registered first): this connect is no longer "in flight".
    // A guard a give-up left holding is given back when a connect fails before
    // any tunnel came up (releaseGuardAfterFailedConnect; plan 01 A9, main.js
    // has the same); a recovery keeps its hold.
    if (!(opts && opts.recovery)) p.catch(() => releaseGuardAfterFailedConnect().catch(() => {}));
    // A connect that threw before any status could say so (a config the core
    // refused; a first connect's failed gateway — abortGateway tells only the
    // caller): the snapshot must not stay on "connecting" for every later page
    // load. A boot attempt's failure is said by the boot loop itself (waiting).
    p.catch((e) => {
      if (conn.state !== 'connecting' || (opts && opts.cause === 'boot')) return;
      noteStatus({ state: 'error', message: (e && e.message) || String(e), serverId, cause: (opts && opts.cause) || 'user' });
    });
    return p;
  }

  /**
   * A connect refused before anything starts: the core's own verdict on the
   * config (Xray-PattN needed among them), a plan that cannot be built. No
   * quick retry changes that — a file installed, an edit or a subscription
   * refresh does — so the router's boot loop and recovery say it as an error
   * and try again rarely (holdRefused), instead of "Waiting for internet…"
   * every 15-60 s. A binary missing is not one: it may be back in a minute.
   */
  const refusal = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { refused: true });

  async function connectOnce(serverId, opts = {}) {
    // Shut down (shutdown()): nothing connects any more — a Connect that
    // arrives before the process is gone, a retry that slipped past its own
    // gate. Abandoned like an overtaken call, and before the token below: that
    // one must stay what the shutdown left it (giveWay).
    if (isQuitting) return { ok: false, stale: true };
    if (networkRepairing) throw new Error('Network recovery is still running');
    // Every await below is a window in which the operator can hit disconnect.
    // doDisconnect() then stops the core and clears activeServerId, but THIS call
    // would carry on to start both watchers again and emit 'connected' — leaving
    // the panel claiming a tunnel that no longer exists, with two leaked watchers
    // behind it and a recovery retry that the activeServerId guard silently
    // drops, so nothing ever corrects the display. The token says whose turn it is.
    const gen = ++connGen;
    const stale = () => gen !== connGen;
    const abandoned = { ok: false, stale: true };
    // How long each awaited step below takes, said in one line once the connect
    // stands — at log level debug only (stepTimer.js; plan 02 W0, as main.js). A
    // mark opens a step and closes the one before it; none sits between an
    // await and its gate.
    const timing = stepTimer('start');
    // what the intent was before this call — a router's failed gateway puts it back (abortGateway)
    const prevActive = store.get('activeServerId', null);
    // who asked (the snapshot's `cause`): the user, the boot, a switch, or the recovery that called
    const cause = opts.cause || (opts.recovery ? recoveryCause : 'user');
    if (process.platform === 'darwin') {
      await macRepairPromise;
      if (stale()) return abandoned;
      if (macRepairError) throw new Error('Network recovery is required before connecting');
    }
    if (OPENWRT) {
      await orphanSweep;           // a killed run's cores and rules go first (see sweepOrphans)
      if (stale()) return abandoned;
    }

    // The watcher only starts once this connect has FINISHED (see the end of
    // this function), so a network that moves while the tunnel is being built
    // is invisible to it: the tunnel comes up built for the old network, the
    // watcher then adopts the new one as its baseline, and nothing is left to
    // notice. A connect that finds a watcher already running is covered by it.
    const netBefore = netWatcher ? null : currentNetFingerprint();

    // Steps that wait on nothing before them start here and run side by side
    // (plan 02 W9, as main.js); each is awaited — and gated — where its answer
    // is used: the NIC read under TUN (the "nic" step), asked of the live
    // tunnel's backend when there is one, else of the backend these settings
    // choose; the hello check (the "hello" step), beside the process-IP step —
    // after it only when a held guard is given back first (proxy mode).
    const early = getSettings();
    const nicRead = early.tunMode ? (tun || makeTun(early, { quiet: true })).physicalInterface().catch(() => null) : null;
    // Does the way out read names (helloCut.js)? Not through a tunnel of ours, and a recovery has no time for it.
    const askHello = !opts.recovery && !opts.holdKillSwitch && !(tun && tun.active);
    const guardStep = !early.tunMode && !(tun && tun.active);
    let helloRead = askHello && !guardStep ? askPath() : null;

    timing.step('settings');
    let settings = await effectiveSettings(serverId);
    if (stale()) return abandoned;
    const byId = (id) => store.get('servers', []).find(s => s.id === id);

    timing.step('guard');
    // No tunnel in this connect, and none still up: a guard held for the last
    // one (a settings apply that turned TUN off, a connect after the recovery
    // gave up) would leave every adapter without a resolver — see main.js.
    if (!settings.tunMode && !(tun && tun.active)) {
      const released = await releaseStrandedGuard(leakGuard);
      if (stale()) return abandoned;
      if (released && released.released) send('log', { line: 'No tunnel in this connection — the adapters’ DNS, held for the last one, is theirs again', level: 'info' });
    }
    if (askHello && !helloRead) helloRead = askPath();

    // A WireGuard peer's endpoint is a NAME in every .conf a company hands out,
    // and the two cores disagree about who resolves it: the official one asks its
    // own DNS, the patterniha fork asks the OS resolver ("Unable to update bind:
    // lookup <host>: no such host") or hands the bare name to the next hop of the
    // chain. On that core the tunnel then never comes up — everything else still
    // works, which is what makes it so hard to see. Resolve it here, once, and
    // give the core an address: same behaviour on both, and the tunnel no longer
    // bootstraps through the DNS it is itself supposed to carry. The entry
    // servers' names likewise, before the gateway (see withEntryHostIps) — the
    // two side by side: under a held rebuild each can take seconds to fail.
    // Started now, beside the hello check and the pins (plan 02 W9): neither
    // reads what they answer; awaited at "lookups".
    const lookups = Promise.all([withWgEndpointIps(serverId, settings), withEntryHostIps(serverId, settings)]);
    lookups.catch(() => {});   // a connect abandoned before it is awaited leaves no unhandled rejection

    timing.step('hello');
    if (helloRead) {
      const reads = await helloRead;
      if (stale()) return abandoned;
      if (reads !== null && reads !== pathCut) {
        pathCut = reads;
        send('log', { line: reads ? 'This network reads the names in TLS hellos on the way out, so a config could reach the real site instead of its own server: hellos are cut from here on' : 'This network no longer reads names on the way out: TLS hellos go whole again', level: 'info' });
      }
    }

    timing.step('pins');
    // allowInsecure is gone from the core: pin the certificate on first use instead.
    // (after the hello answer: on a path that reads names nothing is learned — ensureCertPins)
    await ensureCertPins(serverId, settings);
    if (stale()) return abandoned;

    timing.step('lookups');
    const [wgSet, entrySet] = await lookups;
    if (stale()) return abandoned;
    settings = Object.assign({}, settings, { wgEndpointIps: wgSet.wgEndpointIps, entryHostIps: entrySet.entryHostIps });

    timing.step('mux');
    // Mux, decided per server (muxFor): in `auto` a server with no fresh verdict
    // is tested now — with the names just resolved, before the config is built.
    // Never in a recovery's rebuild, which takes what is remembered.
    const mux = await muxFor(serverId, settings, !!opts.recovery);
    if (stale()) return abandoned;
    if (mux.ids.length) settings = Object.assign({}, settings, { muxServerIds: mux.ids });

    // The TUN layer for this connect — the backend setting plus what is
    // installed. A LIVE instance is never replaced: switching servers keeps the
    // running tunnel (tun.start() is a no-op while active); a new choice takes
    // effect through reapplyConnection() / doDisconnect(), which stop it first.
    if (!tun || !tun.active) tun = makeTun(settings);
    // The instance THIS call works with. `tun` is module-level and a second
    // connect can replace it while this one is still inside tun.start(); the
    // tunnel we started would then be unreachable by every teardown path.
    // Ours stays in hand, and startedTuns is what disconnect/quit/exit sweep.
    const myTun = tun;
    startedTuns.add(myTun);
    // On a router "connected, proxy only" is the whole LAN going direct behind
    // a gateway that says it is up — so there the gateway is not optional: a
    // missing sing-box / nft is a failed connect, before any core is started.
    // (no refusal(): a binary gone for a while — an opkg upgrade, a file held —
    // comes back by itself, and the recovery's backoff is what finds it)
    if (OPENWRT && settings.tunMode && !myTun.isAvailable()) {
      throw new Error(settings.lang === 'en'
        ? 'The whole-network tunnel needs sing-box and nft on the router: opkg install sing-box nftables (or Settings → Required files for sing-box)'
        : 'تونل کل شبکه روی روتر به sing-box و nft نیاز دارد: opkg install sing-box nftables (یا sing-box از تنظیمات → فایل‌های موردنیاز)');
    }
    timing.step('prepare');
  if (settings.tunMode && myTun.prepare) {
    await myTun.prepare({ strict: settings.leakGuard === 'strict' });
    if (stale()) return abandoned;
  }

    timing.step('nic');
    // Under TUN the OS default route is the tunnel, so every dial Xray makes
    // itself (direct, the anti-DPI dialers, the first hop of a chain) must be
    // bound to the physical NIC or it re-enters the TUN and loops. Read on
    // every (re)connect — a live tunnel too: this connect rebuilds it, and the
    // network may have moved under it (a server switch, a recovery that finds
    // the tunnel still up). The pick never names our own adapters or their
    // routes, so asking with the tunnel up is safe; a read that still names
    // nothing usable keeps the name the live tunnel was built with. Never
    // persisted: effectiveSettings() is the source, the store never sees it.
    // The read started at the top of this connect (plan 02 W9); asked here when
    // it was not (TUN turned on since).
    if (settings.tunMode) {
      const phys = await (nicRead || tun.physicalInterface().catch(() => null));
      if (stale()) return abandoned;
      const name = (phys && phys.name && !isOwnTunInterface(phys.name)) ? phys.name : ((tun.active && liveDirectInterface) || null);
      if (name) settings = Object.assign({}, settings, { directInterface: name });
      else send('log', { line: 'Could not find the physical network interface — direct traffic under TUN may loop', level: 'warn' });
      liveDirectInterface = name;
    } else {
      liveDirectInterface = null;
    }
    timing.step('build');
    // the users' transparent mode: a loopback port per user config the gateway will route devices to ([] when off)
    if (OPENWRT) {
      settings = Object.assign({}, settings, { lanUsersTp: await lanRouter.prepare() });
      if (stale()) return abandoned;
    }
    // What this connect pinned: a process-route reload (rebuildActiveConfig)
    // keeps the tunnel, whose bypass was cut for exactly these addresses.
    livePins = { wgEndpointIps: settings.wgEndpointIps, entryHostIps: settings.entryHostIps };

    // a group member set aside lately for not answering stays out (groupEvict.js: kept across a reconnect);
    // the chain relay's port: every TCP dial through a hop over a loopback socket (configBuilder.relayHopDials).
    // The last connect's two ports while they are free: the same plan then builds the same bytes and its
    // `-test` is the cached one (xrayManager.portKeeper; plan 02 W5)
    const [apiCtlPort, chainRelayPort] = await connectPorts.take(2);
    settings = Object.assign({}, settings, { groupSkip: groupEvict.skip(), apiCtlPort, chainRelayPort });
    // …and an internet over its data cap this period (multiWanMeter.js; a new period has cleared it by now)
    const mwSkip = mwQuota.skip();
    settings = Object.assign({}, settings, { multiWanSkip: mwSkip });
    // …and the users on the LAN, as the running app knows them (src/modules/lanUsers/ipc.js; null: off)
    settings = Object.assign({}, settings, { lanUsers: await lanUsers.forBuild(settings, lanUsersBuildInput(settings)) });
    // …and the apps with a config of their own under a desktop's sing-box TUN (see main.js; never a router's)
    const perApp = OPENWRT ? null : await perAppStep.forConnect(settings, myTun);
    if (stale()) return abandoned;
    settings = Object.assign({}, settings, { appRoutes: perApp && perApp.appRoutes ? perApp.appRoutes : null });
    let active;
    try { active = buildActive(serverId, settings); } catch (e) { throw refusal(e); }   // a target gone, a chain short of a member
    const { plan, label, entryAddrs, config, geoWarn, engine } = active;
    // Every address the core will dial by itself, for the gateway's bypass.
    const pinnedIps = pinnedEntryIps(config, entryAddrs, settings);
    // A JSON server set to run raw, said once per connect: run as written, or —
    // in a chain, advanced routing or the pool — used in its full form.
    for (const note of rawModeNotes(plan, settings, RAW_OPTS)) send('log', note);
    // IP and port values no core reads: left out of the config, and said (configBuilder.unreadableRuleNote; plan 06 O5)
    const unread = rawServerOf(plan, settings, RAW_OPTS) ? null : unreadableRuleNote(plan, settings);
    if (unread) send('log', unread);
    // (a router's config comes without the access log: buildActive)
    // Managed DNS off drops every resolver a routing target brings — a
    // corporate WireGuard's own DNS above all. The names inside that network
    // then never resolve, and nothing else in the log says why.
    if (settings.dnsManaged === false) {
      // only the WireGuards this plan dials (host/planInfo.js; plan 01 A12): an
      // advanced or pool plan carries every stored server, and a corporate
      // WireGuard no rule routes to was warned about on every connect
      const corp = routedWgResolvers(plan, planServerIds(plan));
      if (corp.length) {
        send('log', {
          line: `Managed DNS is off, so the resolver of your WireGuard (${corp.join(', ')}) is not in this config and names inside that network will not resolve — turn Settings → DNS → "DNS managed by the app" back on`,
          level: 'warn'
        });
      }
    }

    send('status', { state: 'connecting', serverId, cause });

    timing.step('check');
    // asked beside the validation (cached by the manager after the first ask): see the check below
    const officialVersion = OPENWRT ? Promise.resolve(xray.version('xray')).catch(() => '') : null;
    const check = await xray.validateWithFallback(config, engine);
    if (stale()) return abandoned;
    if (!check.ok) {
      // What to say, in the user's language — one text with the desktop's
      // (host/refusal.js; plan 01 A7). Only Error.message survives the bridge
      // (web-api.js rebuilds it with new Error(data.error)), so the words ARE
      // the signal: the renderer keys off the (untranslated) product name in
      // them. A property set here would be dropped in transit — don't add one.
      const said = refusalOf(check, settings.lang === 'en' ? 'en' : 'fa');
      // Its check never gave a verdict: killed (the kernel's OOM killer on a
      // 512 MB router) or out of memory in Go's runtime (xrayManager.validate).
      // No refusal() — that would wait 10 minutes with the LAN blocked or
      // direct; the boot loop's and the recovery's own pace try it again, and
      // memory freed by then lets it finish (v1.16.1 re-review).
      if (said.killed) {
        send('log', { line: 'The config check did not finish: ' + check.error, level: 'error' });
        throw new Error(said.message);
      }
      send('log', { line: 'Config rejected by xray: ' + check.error, level: 'error' });
      // The core's verdict is a refusal(): retrying does not teach a core ECH,
      // MASQUE or finalmask, nor make it take the config — an update, a file
      // installed or an edit does. Unless its check never ran: a spawn short of
      // memory, its file gone or being replaced (an opkg upgrade) — those come
      // back by themselves (said.refused). (`refused` is read in this process
      // only — the boot loop and the recovery — never by the renderer.)
      throw said.refused ? refusal(said.message) : new Error(said.message);
    }
    const runEngine = check.engine;
    // A group on a core older than 26.4.25 — the opkg feed's are — and none
    // newer installed (validateWithFallback): it runs, not a refusal, but that
    // core's loopback can drop the end of a download through the group.
    if (check.groupCoreOld) {
      send('log', {
        line: settings.lang === 'en'
          ? `This config runs a group, and Xray ${check.coreVersion} can cut short the end of a download through it (fixed in ${check.need}) — update Xray under Settings → Required files`
          : `این کانفیگ گروه دارد و Xray ${check.coreVersion} ممکن است انتهای دانلودی را که از گروه می‌گذرد ببُرد (از ${check.need} درست شده) — از تنظیمات ← فایل‌های موردنیاز، Xray را به‌روز کن`,
        level: 'warn'
      });
    }
    // The LAN's DNS plan (the hijack's `rules` form, `expectedIPs`) is verified
    // on the official core from 26.3.27 (dnsBuilder.js); an older one — the
    // 23.05 feed's xray-core is 24.12.31 — leaves HTTPS/SVCB queries with no
    // answer at all. Said at every connect on it (field report D2, fix 21).
    if (OPENWRT && runEngine === 'xray') {
      const v = await officialVersion;
      if (stale()) return abandoned;
      if (versionBelow(v, CORE_DNS_VERIFIED)) {
        send('log', {
          line: settings.lang === 'en'
            ? `The xray core is ${v}; the LAN's DNS is verified on ${CORE_DNS_VERIFIED} and newer — download the core under Settings → Required files`
            : `هستهٔ xray نسخهٔ ${v} است؛ DNS شبکه روی ${CORE_DNS_VERIFIED} و بالاتر آزموده شده — هسته را از تنظیمات ← فایل‌های موردنیاز دانلود کن`,
          level: 'warn'
        });
      }
    }
    // The resolvers a bypass mode asks direct are asked in plain text from
    // inside the country: a public anycast one there (a desktop backup's
    // 8.8.8.8 / 1.1.1.1 — dnsDirect is not kept on a restore) is filtered or
    // answers poisoned, and tells the ISP every name. Said at every connect
    // (field report D3).
    if (OPENWRT) {
      const anycast = resolverBypassIpsOf(config).filter(ip => PUBLIC_ANYCAST_DNS.has(ip));
      if (anycast.length) {
        const mode = String(settings.routingMode || '');
        send('log', {
          line: settings.lang === 'en'
            ? `The in-country DNS of ${mode} holds public resolvers (${anycast.join(', ')}): they are asked in plain text from inside the country, where they are filtered or answer poisoned — put in-country resolvers in the direct DNS list`
            : `DNS داخلی ${mode} رزولورهای عمومی دارد (${anycast.join(', ')}): از داخل کشور بی‌رمز پرسیده می‌شوند، جایی که فیلتر شده‌اند یا جواب مسموم می‌دهند — رزولورهای داخل کشور را در فهرست DNS مستقیم بگذار`,
          level: 'warn'
        });
      }
    }

    timing.step('core');
    // counted rather than set and cleared — reapplyConnection() wraps the whole
    // teardown+reconnect in the same flag
    let ownCore = null;   // the core this call started, while it is still the one running
    xrayReloading++;
    try {
      if (await xray.start(config, runEngine)) ownCore = xray.proc;
      // where its control API listens, for a member set aside without a restart (groupLive.js)
      liveApi = config.api ? { port: settings.apiCtlPort, engine: runEngine } : null;
      // the per-app inbounds this core opened (see main.js)
      liveAppRoutes = settings.appRoutes || null;
      if (!stale()) liveDiagnostics = JSON.parse(JSON.stringify({ config, plan, socksPort: settings.socksPort, tunRequested: !!settings.tunMode }));
    } catch (e) {
      // start() watches for 1.2 s to catch a config that crashes the core on
      // startup. A disconnect landing inside that grace KILLS the process, so
      // the watcher reports "xray exited on startup" — a failure the operator
      // caused on purpose, dressed as a config error. Propagating it surfaces an
      // error to the client for something it asked for itself, and makes
      // runRecovery() log a retry for a tunnel nobody wants. Abandonment, not an
      // error: answer like every other gate below.
      if (stale()) return abandoned;
      throw e;
    } finally { xrayReloading--; }
    // A disconnect that overtook this call (a Cancel while connecting) tore down
    // what it found — but this call can have started its core AFTER that
    // teardown: in a server switch start() stops the old core first, and the
    // disconnect's own stop, waiting on the same exit, is released after it,
    // with the new core already spawned. Nothing else would ever stop that one.
    // Stopped here, and only for a disconnect with nothing after it: a newer
    // connect owns the core it finds (its own start() stops ours first). Ours,
    // not a crash (quietStops).
    const giveWay = async () => {
      if (connGen === disconnectGen && ownCore && xray.proc === ownCore) {
        quietStops++;
        try { await xray.stop(); } catch { /* best effort */ } finally { quietStops--; }
      }
      return abandoned;
    };
    // The critical one. Writing activeServerId back here would resurrect the
    // very intent that was cancelled — and every side effect below would follow it.
    if (stale()) return giveWay();
    timing.step('store');
    // One write for all of them, and none when nothing moved (plan 02 W13; on a router every write is flash):
    // lastServerId survives a disconnect — "connect to the last server" at launch; connectIntent is the router's "stay like this" (see bootIntent)
    assignIfChanged(Object.assign({ activeServerId: serverId, lastServerId: serverId }, OPENWRT ? { connectIntent: serverId } : {}));
    timing.step('killswitch');
    if (OPENWRT) {
      await syncKillSwitch('connect');   // the VPN is meant to be on from here: armed before the gateway (K2)
      if (stale()) return giveWay();
    }
    pinWatch.setLive(directServers(plan));
    appliedSettings = snapshotApplied(getSettings());
    liveServerIds = planServerIds(plan);
    serverEditPending = false;
    liveMux = mux.ids.length ? mux : null;
    liveRouting = liveRoutingOf({ serverId, plan, profiles: getRoutingProfiles(), chains: getChains(), groups: getGroups() });

    timing.step('proxy');
    // The system proxy and the tunnel below side by side (plan 02 W9 (4), as
    // main.js): neither reads what the other writes, and the order that matters
    // for a leak is inside the tunnel step, unchanged. Awaited before the gate
    // after the tunnel, which covers both. Never rejects.
    const proxyStep = settings.systemProxy
      ? setProxy(true, { host: '127.0.0.1', httpPort: settings.httpPort, socksPort: settings.socksPort })
        .then(() => send('log', { line: 'System proxy enabled', level: 'info' }),
          (e) => send('log', { line: 'System proxy failed: ' + e.message, level: 'error' }))
      : null;

    timing.step('tunnel');
    // TUN mode (system-wide tunnel via sing-box, or tun2socks as the fallback —
    // see makeTun). Requires root/admin + the backend's files.
    let tunError = null;
    let guardError = null;
    let guardEngaged = false;
    let guardToken = null;      // receipt for this connect's guard session
    // What the TUN adapter's own resolver was set to. The leak guard points the
    // PHYSICAL adapters at the same thing (see dnsBuilder.guardPeers): when the
    // core hijacks port 53 that is the tunnel peer, and when it does not, the
    // peer answers nothing and the machine must not be sent to it.
    let tunAdapterDns = null;
    if (settings.tunMode) {
      if (!myTun.isAvailable()) {
        tunError = settings.lang === 'en'
          ? 'TUN needs sing-box (or tun2socks) and wintun in the bin folder.'
          : 'حالت TUN به sing-box (یا tun2socks) و wintun در پوشه bin نیاز دارد.';
        send('log', { line: 'TUN requested but sing-box/tun2socks (with wintun) not found — connected proxy-only', level: 'error' });
      } else {
        // Managed DNS: the adapter's resolver is the tunnel's own peer, so every
        // query the OS sends there enters the TUN and is answered by dns-out.
        // The peer is the backend's: 172.19.0.2 for sing-box, 10.255.0.1 for
        // tun2socks. (The physical adapters keep their own resolvers until the
        // phase-3 guard overrides them.) A sing-box-format config carries no
        // hijack, so the adapter gets a resolver the proxy can reach instead.
        // The in-country resolver is dialled `direct` — under TUN that would
        // re-enter the tunnel, so it needs a bypass route exactly like the
        // server addresses (the direct outbound is also bound to the NIC).
        const hijacks = engineFormat(runEngine) !== 'sing-box';
        const dnsPeer = myTun.dnsPeer || TUN_GW;
        // A tunnel that is already up was built for the PREVIOUS server: its
        // route exclusions — and, at the strict level, the firewall holes cut
        // from them — still name that server's address, so the new one would
        // be blocked by our own guard. Tear it down and build it for this
        // connect; the kill switch (when armed) seals the gap.
        if (myTun.active) {
          // HOLD, never release — see the contract above `class LeakGuard`.
          // Releasing here put the adapters back on the ISP's resolvers for the
          // whole rebuild, with no tunnel; holding keeps the override and only
          // widens the firewall's holes to the server about to be dialled.
          let hold = null;
          try {
            if (!tun?.managesDns) hold = await leakGuard.holdForReconnect({
              excludes: await tunPlatform.resolveServerIps([...entryAddrs, ...pinnedIps, ...(perApp ? perApp.bypass : [])], { ipv6: true }).catch(() => []),
              token: guardToken
            });
          } catch {}
          // keepDns: the held override stays on the main service too (see reapplyConnection).
          if (process.platform === 'darwin') await myTun.stop({ keepDns: !!(hold && hold.held) });
          else { try { await myTun.stop(); } catch {} }
          publishKillSwitch();   // a router's switch: the LAN is blocked across the gap (K3)
        }
        try {
          myTun.lang = settings.lang || 'fa';
          // The per-app split, decided once and told to the user when it is
          // refused — a rule that is silently dropped looks exactly like a rule
          // that is working (see tunApps.js for the order of the reasons).
          // The native macOS service calls itself 'sing-box' (a sing-box is what
          // it runs), but the app never writes that config — it hands the daemon
          // a fixed set of fields with no process rule in it. So the decision is
          // told what this really is, not what the backend calls itself.
          // A desktop's was made before the build (perAppStep, see main.js); a
          // router's backend ('openwrt') never takes one, and says so as before.
          const decided = OPENWRT ? { apps: null, warn: appsForTun(settings, myTun.backendId).warn } : (perApp || { apps: null, warn: null });
          let tunApps = decided.apps;
          if (decided.warn) send('log', { line: decided.warn, level: 'warn' });
          // a core with no such inbound (sing-box's own format, a raw JSON): those apps are blocked (see main.js)
          const unserved = perApp && perApp.appRoutes ? missingInbounds(config, perApp.appRoutes.inbounds) : [];
          if (unserved.length) {
            const b = blockRoutes(tunApps, unserved.map(e => e.tag));
            tunApps = b.apps;
            if (b.names.length) send('log', { line: `Per-app routing: this connection's core cannot carry another config, so ${b.names.join(', ')} ${b.names.length > 1 ? 'are' : 'is'} blocked — connect through an Xray config to give them their own`, level: 'warn' });
          }
          const appHoles = perApp && unserved.length < (perApp.appRoutes ? perApp.appRoutes.inbounds.length : 0) ? perApp.bypass : [];
          // from the running config, not rebuilt from the plan — see main.js
          tunAdapterDns = adapterDnsServers(settings, hijacks ? dnsPeer : null);
          // The addresses this connect resolved itself (pinnedIps: the WireGuard
          // endpoints, the entry servers' names) are what the core will dial
          // DIRECTLY (a peer dialled through a chain rides the hop and needs
          // nothing here, but one dialled on its own would loop back into the
          // tunnel it is building) — kept off it even when the backend's own
          // lookup of a name answers otherwise, or nothing, under a held rebuild.
          // A slow router: the core takes seconds to bind its SOCKS inbound after
          // start() returns (nine on the AC-1304), and a TUN that comes up first
          // answers every LAN connection "connection refused" until then.
          // A core that DIED meanwhile is a failed connect, said with its own
          // last lines — the gateway would only route the whole LAN into a
          // port nobody will ever open, then rebuild, forever (fix 20). One
          // still running after the 20 s may just be slow: it gets the gateway.
          if (OPENWRT) {
            const bound = await waitCorePort(settings.socksPort, 20000, ownCore);
            if (stale()) return giveWay();
            // this connect's failure — and so its caller's retry, not the drop's (recoverFromDrop)
            if (bound === 'exited') { coreStopReported = coreStops; throw coreGoneError(settings); }
            if (bound !== 'bound') send('log', { line: `The core has not opened 127.0.0.1:${settings.socksPort} after 20s — starting the gateway anyway`, level: 'warn' });
            // the remote control's destinations, laid with the gateway (setRemoteBypass)
            if (typeof myTun.setBypass === 'function') await myTun.setBypass(remoteBypass().cidrs);
          }
          // The in-country resolvers the core dials `direct` (bypass-ir) are a
          // route exclusion on a desktop. Not on a router: there the exclusion
          // is for the WHOLE LAN on every port — dnsmasq's upstream, or a phone
          // with a hard-coded resolver, then went to them in plain text by the
          // ISP, and filtered names came back poisoned (field report D3). The
          // core's own query to them needs no hole: its `direct` outbound is
          // bound to the WAN device (configBuilder.bindDirectDials,
          // SO_BINDTODEVICE), which no route in sing-box's table matches. The
          // entry servers, WireGuard endpoints and pinned addresses stay off.
          // The router's OWN lookups through them (the relay link's) still go
          // around the tunnel — this process's UDP 53 only, by a rule for its
          // user from the router itself (`ownDirect`, TunOpenwrt.layOwnDirect):
          // the remote way in must not need the VPN.
          // Likewise the resolver an ECH config is fetched from: bound, so a
          // hole only where the strict guard firewalls a desktop's adapter.
          // the users' transparent mode (lanUsers/router): its nft sets, sing-box routes and the
          // entry servers of its configs (kept off the tunnel by the gateway) — null when off, and then no key at all
          const lanUsersGw = OPENWRT ? await lanRouter.gatewayOptions(settings.lanUsersTp) : null;
          // a headless desktop's sing-box TUN: its loopback API, a fresh secret per tunnel — the
          // Connections tab reads it (connectionsWatch.js; main.js says the rest). A router's only
          // while "traffic by site" is on: nothing else reads it there, and it costs the router memory.
          const tunWatch = (OPENWRT ? !!settings.siteUsage : myTun.backendId === 'sing-box' && !myTun.native)
            ? { port: (await getFreePorts(1))[0], secret: require('crypto').randomBytes(16).toString('hex') } : null;
          const resolverHoles = OPENWRT ? [] : [...resolverBypassIpsOf(config), ...(settings.leakGuard === 'strict' ? echResolverIpsOf(config) : [])];
          await myTun.start(settings.socksPort, [...entryAddrs, ...resolverHoles, ...pinnedIps, ...appHoles],
            tunAdapterDns,
            Object.assign({ ipv6: !!settings.ipv6, strict: settings.leakGuard === 'strict', apps: tunApps, bypassMacs: settings.lanBypassMacs, blockQuic: !!settings.lanBlockQuic, ownDirect: OPENWRT ? resolverBypassIpsOf(config) : [] }, lanUsersGw ? { lanUsers: lanUsersGw } : {}, tunWatch ? { watch: tunWatch, sniff: !!settings.siteUsage } : {}));   // tun2socks ignores the 4th; only the router reads bypassMacs/blockQuic/ownDirect/lanUsers
          if (OPENWRT) await lanRouter.gatewayUp(myTun);
          send('log', { line: 'TUN mode active (whole system)', level: 'info' });
          noteOpenFiles();   // the router's descriptor budget, now that sing-box runs (v1.16.2)
          if (tunApps) send('log', { line: describeApps(tunApps, (tag) => perApp && perApp.labels[tag]), level: 'info' });
        // the router's gateway IS sing-box (composed): its strict level is strict_route
        if (settings.leakGuard === 'strict' && !['sing-box', 'openwrt'].includes(myTun.backendId)) {
          send('log', { line: 'Strict guard on the tun2socks backend: no strict_route and IPv4-only firewall rules — install sing-box for the guard the setting promises', level: 'warn' });
        }
        } catch (e) { tunError = e.message;
        // (the router's failure path is abortGateway, below — never this macOS one)
        if (!OPENWRT && process.platform === 'darwin' && myTun.active) throw e; send('log', { line: (e && e.coreGone ? '' : 'TUN start failed: ') + e.message, level: 'error' }); }
      }
      // The leak guard (standard): the TUN adapter's own resolver is ours, but
      // Windows asks the resolvers of EVERY connected adapter in parallel and
      // macOS resolves per network service — so until we take them, the physical
      // adapters still hand every name to the ISP. Only for a tunnel that
      // actually came up: with no tunnel there is nothing to point them at, and
      // doing it anyway would leave the machine unable to resolve at all.
      if (myTun.active && !myTun.managesDns && settings.leakGuard !== 'off') {
        try {
          const res = await leakGuard.engage({
            originalMacServices: myTun.macState && myTun.macState.service
              ? [{ name: myTun.macState.service, dns: myTun.macState.savedDns }] : [],
            level: settings.leakGuard,
            // not gated on the ipv6 setting — see main.js: the peer answers on
            // either family, and gating it left the ISP owning IPv6 resolution
            ...guardPeers(tunAdapterDns, { peer4: myTun.dnsPeer || TUN_GW, peer6: myTun.dnsPeer6 || null }),
            // macOS: the strict level's pf anchor has to name the REAL tunnel
            // device (the utun the backend was given at start), not the Windows
            // adapter name — a ruleset that cannot name the tunnel would block
            // the machine's whole network.
            tunAlias: (process.platform === 'darwin' && myTun.macState && myTun.macState.dev) || myTun.interfaceName || 'XrayTun',
            backend: myTun.backendId || null,
            // What may still leave through the physical adapters at the strict
            // level: the tunnel's own bypass list (the resolved server entry IPs
            // and the direct resolvers). Read AFTER start — that is when the
            // backend has resolved them.
            excludes: myTun.excludeIps || []
          });
          guardEngaged = true;
          // the receipt for THIS session, so an overtaken connect can only ever
          // undo its own guard
          guardToken = (res && res.token) || guardToken;
        dnsGuardWatch?.start(guardToken);
        } catch (e) {
          // Not fatal — the tunnel is up and carrying traffic, the adapters just
          // kept their own resolvers. Deliberately NOT tunError: that one means
          // "no tunnel", and the network-change recovery retries the whole
          // connection on it.
          // a failed engage hands its receipt over (see main.js)
          guardToken = (e && e.token) || guardToken;
          guardError = e.message;
          send('log', { line: 'Leak guard failed: ' + e.message + ' — the tunnel is up, but the physical adapters keep their own DNS', level: 'error' });
        }
      }
      // No tunnel at the end of this connect after all, but a switch or a
      // rebuild HELD the guard for one — see main.js. Not inside a recovery
      // that will retry it: the hold stays until it comes back or the give-up.
      if (!myTun.active && !stale() && !(opts.recovery && myTun.isAvailable() && myTun.isElevated())) {
        const released = await releaseStrandedGuard(leakGuard);
        if (released && released.released) send('log', { line: 'The tunnel did not come up — the adapters’ DNS, held for it, is theirs again', level: 'warn' });
      }
    } else if (settings.blockUdpInProxyMode) {
      // Proxy mode carries no UDP at all, so WebRTC's question to a STUN server
      // goes around the proxy and comes back with the real address. This is the
      // only thing we can do about it without a tunnel. Windows only; a failure
      // is logged and nothing more — the proxy itself is up and working.
      try {
        // entryAddrs are what the user typed — a hostname there would be no
      // exclusion at all, and a UDP-transport server addressed by name would be
      // the first thing this block cut off. Resolve them the way the TUN layer
      // does before they become firewall holes.
      const udpExcludes = await tunPlatform.resolveServerIps(entryAddrs, { ipv6: true }).catch(() => []);
      const udp = await leakGuard.engageUdpBlock({ excludes: udpExcludes });
        guardEngaged = true;
        // its receipt too: a connect overtaken below gives back what it engaged
        guardToken = (udp && udp.token) || guardToken;
      } catch (e) {
        guardError = e.message;
        send('log', { line: 'UDP block failed: ' + e.message + ' — WebRTC can still reveal your address in proxy mode', level: 'error' });
      }
    }
    // the system proxy, set beside the tunnel (above): done before this gate decides for both
    if (proxyStep) await proxyStep;
    // tun.start() is the longest await here (a privileged shell round trip) — the
    // likeliest place for a disconnect to land. Past this line nothing awaits, so
    // this is the last gate before the watchers and the 'connected' status.
    if (stale()) {
      // Everything this call started belongs to an intent that no longer
      // exists. The release carries this call's receipt (an engage that threw
      // AFTER writing the state file hands one over too); with none there is
      // nothing of ours to undo — and a release without one is unconditional:
      // it would undo the newer connect's live guard (see main.js).
      // The tunnel goes too — the disconnect's own tun.stop() may well have run
      // BEFORE this call's start() finished, which would leave the backend
      // holding the machine's default routes while the client is told
      // "disconnected".
      if (guardToken) await leakGuard.release({ token: guardToken }).catch(() => {});
      if (myTun && myTun.active) { try { await myTun.stop(); } catch {} }
      return giveWay();
    }

    // On a router a gateway that did not come up is a FAILED connect, not the
    // desktop's "connected, proxy only": that would be the whole LAN going
    // direct while the panel, the boot retries and the recovery all took it
    // for a success. Undone and thrown, so each of them retries.
    if (OPENWRT && settings.tunMode && tunError) {
      const overtaken = await abortGateway(serverId, prevActive, myTun, stale, tunError, cause === 'boot');
      if (overtaken) return giveWay();
      throw new Error(tunError);
    }
    // The core only had to survive start()'s grace (on a router, open its
    // port); the tunnel and the guard took seconds more. One that died in
    // between is not a connection: "connected" over it told a recovery it was
    // done (main.js has the same gate). Elsewhere its drop (recoverFromDrop)
    // waits for this call, then rebuilds, as the desktop's does. On a router
    // the gateway this call built is undone first (abortGateway) — never left
    // routing the LAN into a port nobody will open — and the failure is this
    // connect's, retried by its caller (the recovery's backoff, the boot loop,
    // a hand-over), not by the drop as well (as for the wait on the port above).
    if (!xray.running) {
      const gone = settings.lang === 'en' ? 'The core exited while the connection was being set up' : 'هسته هنگام برقراری اتصال بسته شد';
      if (OPENWRT) {
        coreStopReported = coreStops;
        const overtaken = await abortGateway(serverId, prevActive, myTun, stale, gone, cause === 'boot');
        if (overtaken) return giveWay();
      }
      throw new Error(gone);
    }

    timing.step('finish');
    // headless LAN info: which address forwarded clients point at
    let lan = null;
    if (settings.allowLan) lan = { ip: lanIp(), socksPort: settings.socksPort, httpPort: settings.httpPort };

    stats.apiPort = settings.apiPort;
    stats.skipTags = rawServerOf(plan, settings, RAW_OPTS) ? dialerTagsOf(config) : null;
    // the groups it runs, member by member, for the window's live view (groups-ui/design.md §3)
    stats.groupMap = config.groupTags || null;
    groupHealth.reset();
    liveMwSplit = config.multiWanSplit || null;   // …and its split outbounds, for each internet's bytes
    groupEvict.reset(plan);
    wgHops.reset(plan);
    watchWgSilence(config);
    // a fresh core counts from zero — tell the meter, or the first poll of the
    // new session reads as growth on the old one (see main.js)
    if (usage) { usage.reset(); usage.setPlan(plan, serverId); }
    // the same for each internet's bytes, and the caps are held to what this core was built without
    mwQuota.reset(mwSkip);
    // a router polls the core's counters every 3 s, not every second: the
    // sparkline is not worth a Cortex-A7's time while it is forwarding a house
    stats.start(OPENWRT ? T.routerStatsMs : 1000);

    startProcWatcher();
    // Watch for the machine's network moving under the live tunnel. Every reconnect
    // comes through here too (a settings apply, or our own recovery), so keep a
    // watcher that is already running: its baseline is the network the tunnel was
    // built for, and a change it noticed mid-rebuild is still queued on it —
    // replacing it here would adopt the NEW network as normal and leave a tunnel
    // built for the old one with nothing left to notice.
    if (!netWatcher) startNetWatcher();
    // …and, on a router, for a tunnel that is up with nothing passing (a fresh count per connection)
    startTunnelWatch();
    routeWatch.start(rawServerOf(plan, settings, RAW_OPTS) ? null : deadRouteNotice(plan, settings, getChains()), settings.socksPort);

    // The network moved while we were building for the old one. The watcher just
    // adopted the NEW network as normal, so it will never fire for this; say so
    // and rebuild. Deferred by a tick so the 'connected' status below goes out
    // first and the recovery's own 'reconnecting' follows it in order.
    if (netBefore != null && currentNetFingerprint() !== netBefore) {
      send('log', { line: 'The network changed while connecting — rebuilding for the one we have now', level: 'warn' });
      setTimeout(() => recoverFromNetworkChange('changed-during-connect').catch((e) => {
        send('log', { line: 'Network recovery failed: ' + ((e && e.message) || e), level: 'error' });
      }), 0);
    }

    send('status', {
      state: 'connected', serverId, server: byId(serverId) || null, label, engine: runEngine,
      tun: tun.active, tunError, guardError, geoWarn, lan, pendingReconnect: pendingKeys(), cause
    });
    if (settings.logLevel === 'debug') send('log', { line: timing.line('connect timings'), level: 'info' });
    // `tunError` is the one failure this function does NOT throw for: TUN is a
    // best-effort upgrade and we stay connected proxy-only without it. Callers
    // that must know whether the WHOLE system is tunnelled (the network-change
    // recovery) can only find out from here — the status event above is fire and
    // forget. The clients ignore this value; they only await the call.
    return { ok: true, tunError };
  }

  /**
   * The router's wait for the core's SOCKS inbound (connectOnce): 'bound',
   * 'timeout' — or 'exited' as soon as the core this connect started is gone
   * (start() watches only its first 1.2 s; the A7 needs ~9 s to bind).
   */
  async function waitCorePort(port, ms, core) {
    const gone = () => !xray.running || (!!core && xray.proc !== core);
    let timer = null;
    let over = false;
    const exited = new Promise((resolve) => {
      const tick = () => {
        if (over) return;
        if (gone()) { resolve('exited'); return; }
        timer = setTimeout(tick, 200);
        if (timer.unref) timer.unref();
      };
      tick();
    });
    try {
      const r = await Promise.race([
        Promise.resolve(waitPort(port, ms, { stop: gone })).then((b) => (b ? 'bound' : 'timeout')),
        exited
      ]);
      return gone() ? 'exited' : r;
    } finally { over = true; clearTimeout(timer); }
  }

  /**
   * The connect's error for a core that exited before its port opened — in the
   * user's language: how it ended (an OOM kill prints nothing; the signal and
   * the memory are the clue), and what it said. A Go panic is quoted by its
   * own `panic:` line, not the stack frames printed after it.
   */
  function coreGoneError(settings) {
    const all = typeof xray.recentLines === 'function' ? xray.recentLines(60) : [];
    const key = all.find(l => /^(panic|fatal error):|Failed to start/i.test(l));
    const last = key ? [key] : all.slice(-5);
    const ex = lastCoreExit || {};
    const how = `code=${ex.code != null ? ex.code : '-'} signal=${ex.signal || '-'}`;
    const en = settings.lang === 'en';
    const said = last.length ? last.join(' | ') : (en ? '(it printed nothing)' : '(چیزی چاپ نکرد)');
    const e = new Error(en
      ? `The core exited (${how}) before it opened 127.0.0.1:${settings.socksPort} — the whole-network tunnel was not started. Its last lines: ${said}${memLine()}`
      : `هسته پیش از باز کردن 127.0.0.1:${settings.socksPort} بسته شد (${how}) — تونل کل شبکه راه‌اندازی نشد. آخرین خطوط آن: ${said}${memLine()}`);
    e.coreGone = true;
    return e;
  }

  /**
   * OpenWrt: undo a connect whose gateway did not come up (see doConnect).
   * The gateway goes first if it is up after all — never left routing the LAN
   * into a SOCKS port about to close — then the core this call started, which
   * is ours, not a crash (quietStops). Then the live state goes back to what it
   * was: a rebuild of the same connection (the recovery) keeps it, so the
   * retries go on; anything else (the boot connect, a connect or a switch by
   * hand) ends disconnected — and says so when there WAS a connection before
   * it (the panel, every other client and syslog were still showing it). A
   * boot attempt or a first connect had none: a "disconnected" every 15 s of
   * boot retries would only fill syslog. Every client was told "connecting"
   * though, and only the one that asked hears the throw — so the others get
   * the error (`message`), and syslog does not: it has the reason already
   * ("TUN start failed", "Auto-connect failed"). The router's connectIntent is
   * not touched: only the user's disconnect clears that.
   *
   * Returns true when a disconnect or a newer connect overtook this call
   * while it awaited: that one owns the state now, so nothing is written.
   * A boot attempt (`boot`) says nothing here at all: the boot loop reports
   * its waiting between the retries (B3).
   */
  async function abortGateway(serverId, prevActive, myTun, stale, message, boot = false) {
    if (myTun && myTun.active) { try { await myTun.stop(); } catch { /* best effort */ } }
    if (stale()) return true;
    quietStops++;
    try { if (xray) await xray.stop(); } catch { /* best effort */ }
    finally { quietStops--; }
    if (stale()) return true;
    const keep = !!prevActive && prevActive === serverId;
    setIfChanged('activeServerId', keep ? serverId : null);
    liveDiagnostics = null;
    pinWatch.clear();
    appliedSettings = null;
    if (!keep) {
      stopProcWatcher();
      stopNetWatcher();
      stopTunnelWatch();
      if (stats) stats.stop();
      flushMultiWan();
      mwQuota.stop();
      liveDirectInterface = null;
      if (prevActive) send('status', { state: 'disconnected', cause: 'abort' });
      else if (!boot) tell('status', { state: 'error', message, serverId, cause: 'abort' });
      // a rebuild's own block was for a connection that is no longer being rebuilt (the switch's own stays, below)
      await releaseLan('connect failed');
      // The intent stays (only the user's Disconnect clears it), so an armed
      // kill switch keeps the LAN blocked — with no retry coming. Said plainly.
      if (!boot && killSwitchState().blocking) {
        send('log', { line: 'Kill switch: the connect failed and nothing retries it — LAN internet stays blocked until a connect succeeds or you press Disconnect', level: 'warn' });
      }
    }
    return false;
  }

  /**
   * Reconnect-relevant settings changed since the live tunnel was built — and
   * 'servers' for an edit of one it dials, 'routingProfiles' / 'chains' for an edit
   * of the routing profile / a chain it was built from.
   */
  function pendingKeys() {
    const keys = pendingReconnectKeys(appliedSettings, getSettings());
    if (appliedSettings && serverEditPending) keys.push('servers');
    if (appliedSettings) for (const k of routingPendingKeys(liveRouting, getRoutingProfiles(), getChains(), getGroups())) if (!keys.includes(k)) keys.push(k);
    return keys;
  }

  /** Did an edit change what the core dials? Everything but the name (a label, never in the config) and `_edited` (which fields a subscription refresh keeps), key order aside. */
  function dialChanged(a, b) {
    const canon = (v) => (Array.isArray(v) ? v.map(canon) : (v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = canon(v[k]); return o; }, {}) : v));
    const dialled = (s) => JSON.stringify(canon(Object.assign({}, s, { name: null, _edited: null })));
    return dialled(a) !== dialled(b);
  }

  /** The ids of every saved server a plan dials: each hop of a chain, every pool and advanced-routing target, every base one goes through. */
  function planServerIds(plan) {
    const ids = new Set();
    // a group: its own id and every member's (the servers it dials)
    const add = (rec) => { if (rec && rec.id) ids.add(rec.id); for (const s of serversOf(rec)) if (s && s.id) ids.add(s.id); };
    const hops = (list) => { for (const s of list || []) add(s); };
    const target = (tg) => {
      if (!tg || tg === 'direct' || tg === 'block') return;
      if (tg === 'chain') return hops(plan.chain);
      if (String(tg).indexOf('chain:') === 0) return hops((plan.chainsById || {})[String(tg).slice('chain:'.length)]);
      add((plan.serversById || {})[tg]);
    };
    switch (plan && plan.mode) {
      case 'single': add(plan.server); break;
      case 'chain': hops(plan.chain); break;
      case 'pool': for (const e of plan.entries || []) if (e) target(e.target); break;
      case 'advanced': { const t = advancedTargets(plan); for (const tg of [...t.targets, ...t.vias]) target(tg); break; }
      default: break;
    }
    return ids;
  }

  /**
   * Rebuild the connection so settings baked into it take effect (xray-core has
   * no hot reload). The headless build has no Windows firewall kill switch, so
   * this is a plain teardown + reconnect.
   */
  async function reapplyConnection(opts = {}) {
    const serverId = store.get('activeServerId', null);
    if (!serverId || !xray || !xray.running) return { ok: false, error: 'not connected' };

    // The teardown below is several awaits long and doConnect()'s own token
    // cannot cover it — that token is taken AFTER the teardown, so it would be
    // the newest generation and see nothing. A `disconnect` RPC landing in this
    // window (it is accepted at any time) bumps connGen, clears activeServerId
    // and emits 'disconnected', and the rebuild would then quietly write the
    // serverId captured above back, bring TUN up and report connected: the
    // operator's disconnect undone.
    const gen = connGen;
    const cause = opts.recovery ? recoveryCause : 'user';

    send('status', { state: 'connecting', serverId, cause });

    xrayReloading++;              // intentional restart, not a drop
    try {
      stopProcWatcher();
      if (stats) stats.stop();
      // Flush before the counters go away, then reset: the next core starts at
      // zero and must not be read as growth on this one.
      if (siteUsage) siteUsage.flush();
      if (usage) { usage.tick(null); if (usage.dirty) { usageStore.set('totals', usage.totals); usage.markSaved(); } usage.reset(); }
      // HOLD the guard across the gap. Releasing here sent every lookup to the
      // ISP — and at the strict level took the outbound block with it — for the
      // whole rebuild. Holding means names stop resolving while the tunnel is
      // down, which is the correct failure: closed, not open.
      let hold = null;
      try {
        if (leakGuard) {
          // only the strict level has holes to widen, and no name is asked of
          // the OS for them on a network that just died (see main.js)
          let entries = [];
          const strict = !!(leakGuard.readState() || {}).strict;
          if (strict) {
            try { entries = buildPlan(serverId, getSettings()).entryAddrs || []; } catch { /* fall back to what is held */ }
          }
          const addrs = entries.flatMap(a => lastEntryHostIps.get(a) || [a]);
          if (!tun?.managesDns) hold = await leakGuard.holdForReconnect({
            excludes: await tunPlatform.resolveServerIps(addrs, { ipv6: true }).catch(() => [])
          });
        }
      } catch {}
      // macOS: while the guard holds, the tunnel's teardown must not put the
      // main service back on the ISP's DNS either (keepDns) — only a disconnect does.
      await stopAllTuns({ keepDns: !!(hold && hold.held) });
      // The system proxy stays through the rebuild when the connect will set it
      // again (see main.js): switched off, every browser went direct for the
      // whole gap. Only a proxy switched OFF in the settings is restored here.
      if (!getSettings().systemProxy) { try { await setProxy(false, {}); } catch {} }
      if (xray) await xray.stop();
    } finally {
      xrayReloading--;
    }

    // A disconnect (or a newer connect) overtook the teardown. Everything this
    // function would rebuild belongs to an intent that no longer exists, so stop
    // here — before doConnect() takes a token that could not detect it.
    if (gen !== connGen) return { ok: false, stale: true };

    let r;
    try {
      r = await doConnect(serverId, { recovery: !!opts.recovery });
    } catch (e) {
      appliedSettings = null;
      // the proxy kept above must not stay aimed at a core that did not come back
      try { await setProxy(false, {}); } catch {}
      // Inside a recovery the attempt's failure is not an "error" for the
      // clients: runRecovery says "reconnecting" with the next wait at once,
      // and the log line carries the reason (S4). A rebuild by hand says it.
      if (!opts.recovery) send('status', { state: 'error', message: e.message, serverId, cause });
      return { ok: false, error: e.message, refused: !!(e && e.refused) };
    }
    // A disconnect overtook the connect: it emitted nothing and started nothing,
    // so neither may we.
    if (r && r.stale) return { ok: false, stale: true };
    // Pass doConnect()'s one non-throwing failure through: the tunnel is up but
    // TUN is not, so this is not a complete reconnect for whoever asked for one.
    return { ok: true, tunError: (r && r.tunError) || null };
  }

  /**
   * A rebuild asked for by hand (apply settings, reconnect). On a router one
   * whose gateway did not come up keeps the intent with nothing running (see
   * abortGateway) — so it is handed to the recovery, which goes on trying as
   * after any other drop. Not used by the recovery itself: that one has its
   * own backoff.
   */
  async function reapplyByHand() {
    endPendingRecovery();
    policy.resetStall();   // the user asked: the next stall may be rebuilt at once (R-H2)
    // On a router the hard reconnect (the reconnect plan, R-H1 / R-H2): the LAN
    // blocked for the rebuild whatever the switch says, the existing rebuild
    // unchanged, then the tunnel just built is asked whether it answers —
    // and only then is the block lifted. Only over something to rebuild.
    const hard = OPENWRT && !!store.get('activeServerId', null) && !!(xray && xray.running);
    if (hard) await holdLan();
    const r = await reapplyConnection();
    // (its 'error' status is said already: reapplyConnection, by hand)
    if (OPENWRT && r && !r.ok && !r.stale) handToRecovery('gateway-failed', { refused: !!r.refused, message: r.error, said: true });
    if (!hard) return r;
    // failed: the block stays for the recovery that took it over — unless
    // nothing was torn down and nothing retries (the old connection still runs)
    if (!r || !r.ok) {
      if (r && !r.stale && !recoverTimer && !recovering && (xray && xray.running) && (tun && tun.active)) await releaseLan('nothing rebuilt');
      return r;
    }
    const verdict = await verifyRebuilt();
    if (verdict === 'stale') return { ok: false, stale: true };
    if (verdict === 'miss') {
      // Up and passing nothing: the recovery takes it over like a rebuild that
      // failed (from its second attempt, after the first wait), under the block.
      send('log', { line: 'The connection was rebuilt but the tunnel does not answer — LAN internet stays blocked while the recovery tries again', level: 'error' });
      handToRecovery('gateway-failed', null, { up: true });
      return { ok: false, verifyFailed: true, error: isEn() ? 'Reconnected, but the server does not answer' : 'اتصال دوباره ساخته شد ولی سرور جواب نمی‌دهد' };
    }
    await releaseLan('rebuilt');
    return r;
  }

  /**
   * The check after a rebuild (the reconnect plan, R-H2): the tunnel just
   * built is asked the watchdog's question (probeTunnel), a few times, before
   * anyone calls it restored. Plan-aware like the route watch: a plan it would
   * not watch (deadRouteNotice: an advanced plan with a direct or block
   * default, a pool, a split-tunnel WireGuard, a config run as written) can
   * never answer and is never judged — 'skip'. So is a connection with no
   * tunnel where one was asked for, and a service run over a test's fake core
   * with no probe of its own (as askPath).
   * → 'ok' | 'miss' | 'skip' | 'stale' (the connection moved on meanwhile)
   */
  async function verifyRebuilt() {
    if (!verifyProbe) return 'skip';
    const live = liveDiagnostics;
    const eff = Object.assign({}, getSettings(), appliedSettings || {});
    const watched = live && live.plan && !rawServerOf(live.plan, eff, RAW_OPTS) ? deadRouteNotice(live.plan, eff, getChains()) : null;
    if (!watched) return 'skip';
    if (live.tunRequested && !(tun && tun.active)) return 'skip';
    const built = connGen;
    const moved = () => built !== connGen || isQuitting || userDisconnecting;
    return verifyTunnel({ probe: () => verifyProbe(), tries: T.verifyTries, gapMs: T.verifyGapMs, stale: moved });
  }

  /** recoverQueued's mark for a hand-over that came while a recovery was in flight (handToRecovery). */
  const HAND_OVER = 'hand-over';

  /**
   * A rebuild by hand — a Reconnect, an Apply, a Connect on the live
   * connection — that failed and kept the intent (abortGateway), with nothing
   * running: the recovery takes it over as after any drop, from its SECOND
   * attempt, after the first wait — the try by hand was the first. Taken up at
   * once instead, a core that dies before its port opens was started twice in
   * a row, and then (through the drop its death also was) again and again with
   * no backoff at all (review of v1.16.1, critical). `failure`: the core
   * refused it ({ refused, message, said }) — no quick retry (holdRefused).
   */
  function handToRecovery(reason, failure = null, { up = false } = {}) {
    if (!OPENWRT || isQuitting || !store.get('activeServerId', null) || recoverTimer) return;
    // A recovery in flight is either the one this hand action overtook (it
    // goes stale and retries nothing) or one a drop started after it (it owns
    // the retry, and backs off by itself if it fails). Only its end tells
    // which, so the hand-over is asked again then — when the connection is up,
    // or a retry armed, or neither and the hand-over is due. A timer armed
    // here instead fired into that recovery, was only queued, and left a
    // handle that read as "a retry is coming" for good (v1.16.1 re-review).
    // A drop already queued behind it goes first: that one rebuilds too.
    if (recovering) { if (recoverQueued == null) recoverQueued = HAND_OVER; return; }
    // refused before anything was torn down: the old connection still runs —
    // unless that is the trouble (`up`: rebuilt, and it does not answer)
    if (!up && ((xray && xray.running) || (tun && tun.active))) return;
    recoveryCause = causeOf(reason);
    if (failure && failure.refused) { holdRefused(reason, failure.message, { said: !!failure.said }); return; }
    const wait = policy.backoffAfter(0);
    send('log', { line: `Reconnect failed — retrying in ${wait / 1000}s`, level: 'warn' });
    send('status', { state: 'reconnecting', reason, attempt: 2, retryInMs: wait, cause: recoveryCause });
    // every recovery timer lets go of its handle as it fires: whatever the
    // call then does (queued behind a recovery, an intent gone), a handle
    // left behind would read as a retry still to come (recoverFromDrop, judgeWanChange, alreadyUp)
    recoverTimer = setTimeout(() => {
      recoverTimer = null;
      recoverFromNetworkChange(reason, 1).catch((e) => {
        send('log', { line: 'Recovery failed: ' + ((e && e.message) || e), level: 'error' });
      });
    }, wait);
    if (recoverTimer.unref) recoverTimer.unref();
  }

  /**
   * On a router: a connect the core refused (refusal() — the config, Xray-PattN
   * needed, a plan that cannot be built), from the recovery or a hand-over.
   * The intent stays; the clients hear why as an error (LuCI: "Error: …"), not
   * "Reconnecting… (attempt n)" with the reason only in syslog; it is tried
   * again rarely (T.refusedRetryMs) — a file installed, an edit or a
   * subscription refresh may have changed it — or at once by a Connect.
   * (v1.16.1 re-review: a finalmask server with no Xray-PattN on a feed core.)
   */
  function holdRefused(reason, message, { said = false } = {}) {
    const wait = T.refusedRetryMs;
    send('log', { line: `The core refuses this connection — tried again in ${inWords(wait)}, or at once by Connect: ${message}`, level: 'error' });
    if (!said) send('status', { state: 'error', message, serverId: store.get('activeServerId', null), cause: recoveryCause });
    sayRefusedBlocking();
    clearTimeout(recoverTimer);
    recoverTimer = setTimeout(() => {
      recoverTimer = null;
      recoverFromNetworkChange(reason, 0).catch((e) => {
        send('log', { line: 'Recovery failed: ' + ((e && e.message) || e), level: 'error' });
      });
    }, wait);
    if (recoverTimer.unref) recoverTimer.unref();
  }
  /** An armed kill switch holds the LAN through a refusal — said, with the way out. */
  function sayRefusedBlocking() {
    if (killSwitchState().blocking) {
      send('log', { line: 'Kill switch: the core refuses this connection — LAN internet stays blocked until it connects or you press Disconnect', level: 'warn' });
    }
  }
  const inWords = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${ms / 1000}s`);

  /**
   * A connect or a reconnect by hand ends a drop's pending retry, as a
   * disconnect does (review I5): the backoff timer would otherwise fire into
   * the connection just made and rebuild it — a 20-40 s LAN outage shown as
   * "reconnecting", for nothing.
   */
  function endPendingRecovery() {
    clearTimeout(recoverTimer);
    recoverTimer = null;
    recoverQueued = null;
  }

  // The leak guard after a give-up (plan 01 A9): the desktop's three fixes,
  // ported with the same bodies as main.js's (tests/serviceHeadless.test.js
  // holds the two copies equal until plan 01 Part B moves them into one module).
  // The guard engages only on Windows and macOS (leakGuard.js), so on a router
  // and a Linux server every one of them finds nothing held.

  /**
   * Giving up on a connection the user still wants: every automatic rebuild is
   * spent. `res` is the last attempt's { ok, tunError } — ok means the core and
   * the proxy are up and only the system-wide tunnel is missing.
   */
  function reportReconnectFailed(reason, res) {
    // "Nothing came back" and "everything came back except TUN" are different
    // failures: on the second, xray is running and the proxy ports carry traffic,
    // so painting the UI red would be a lie. `proxyUp` is what tells them apart.
    const proxyUp = !!(res && res.ok);
    // The guard is STILL engaged, on purpose: it was held across every attempt
    // so the ISP never answered a lookup. Giving up therefore leaves the
    // machine unable to resolve — and at the strict level unable to reach
    // anything. That is the safe failure, but it must be SAID, or a leak has
    // simply been traded for a mystery. `guardHeld` drives a banner whose
    // button calls guard:release.
    let guardHeld = false;
    try { guardHeld = !!(leakGuard && leakGuard.readState()); } catch { /* no state, nothing held */ }
    if (guardHeld) {
      send('log', {
        line: 'Your adapters are still pointed at the tunnel, so nothing is leaking — but names will not resolve until you reconnect or restore them from the banner',
        level: 'warn'
      });
    }
    send('status', { state: 'reconnect-failed', reason, proxyUp, guardHeld, tunError: (res && res.tunError) || null });
    notify('IRNetFree', isEn() ? 'Could not reconnect — open the app' : 'اتصال مجدد ناموفق — برنامه را باز کنید');
  }

  /**
   * Is the guard's override some connection's own DNS right now? The core
   * running over a live TUN (the guard engaged for it, or held over its
   * rebuild), or a connect in flight — which holds, or is about to take, its own
   * guard receipt. Never true after a give-up: every give-up leaves either no
   * core or no tunnel (the proxy up, only TUN missing).
   */
  function guardInUse() {
    return connectsInFlight.size > 0 || !!(xray && xray.running && tun && tun.active);
  }

  /**
   * guard:release — the banner's "give my internet back" after a give-up with
   * the guard held. A release without a receipt is unconditional (the user's own
   * intent), so asked while a connection uses the guard it would put every
   * physical adapter back on the ISP's resolvers under a tunnel that carries the
   * traffic: a DNS leak with the window saying connected (the banner used to
   * outlive its give-up and offer exactly that). Refused then — a disconnect
   * gives the resolvers back — and otherwise as it always was.
   */
  async function releaseGuardOnRequest() {
    if (guardInUse()) {
      send('log', { line: 'Not giving the adapters their own DNS back: a connection is up (or being built) and the leak guard belongs to it — disconnect to restore them', level: 'warn' });
      return {
        ok: false,
        refused: 'connected',
        error: isEn()
          ? 'A connection is up and the adapters’ DNS is its own — disconnect to give it back'
          : 'اتصال برقرار است و DNS آداپتورها مال همین اتصال است — برای برگرداندنش قطع کن'
      };
    }
    try { if (leakGuard) await leakGuard.release(); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  }

  /** A rebuild's own block is in place (the router's: holdLan) — main.js has the desktop's, for the same question. */
  function blockHeldForReconnect() {
    return OPENWRT && ksTransient && ks.isArmed();
  }

  /**
   * A connect that failed before any tunnel came up (a refused config, the core
   * not starting): a guard still held for a reconnect that was given up points
   * every adapter at a resolver nothing answers, and the window's "give my
   * internet back" banner went away with this connect's 'connecting'. Given back
   * here, as a TUN that fails to start does — unless a tunnel is up or another
   * connect is being built (the guard is theirs). A recovery keeps its hold.
   */
  async function releaseGuardAfterFailedConnect() {
    if (blockHeldForReconnect()) return null;   // a hard reconnect's block stands: the guard stays with it (its banner is the way out)
    if (guardInUse()) return null;
    const r = await releaseStrandedGuard(leakGuard);
    if (r && r.released) send('log', { line: 'The connect failed before a tunnel came up — the adapters’ DNS, held for the last connection, is theirs again', level: 'info' });
    return r;
  }

  /**
   * Rebuild + restart only the core for the active target (mirrors main.js):
   * the process-route watcher and the group set-aside, through queueReload
   * only. Built from what the live connection was built with — a change still
   * waiting for Apply (a port above all: the gateway forwards to the old one)
   * stays pending. A connect, a disconnect or a recovery that came meanwhile
   * owns the core: nothing is started. A start that left no core is a drop,
   * rebuilt like one ('reload-failed') — before v1.28.3 the LAN stayed behind a
   * gateway forwarding into a closed port while the status said connected.
   * So is a live core that dies by itself while the new config is still being
   * checked ('core-exited', through onStatus: the reload's flag is not up yet).
   * A Disconnect or a shutdown that comes while the core is restarting does
   * not leave the new core behind: the reload ends it itself (`overtaken`).
   * → true when the core was restarted.
   */
  async function rebuildActiveConfig(why) {
    const serverId = store.get('activeServerId', null);
    if (!serverId || !xray.running) return false;
    const gen = connGen;
    const base = appliedSettings ? Object.assign({}, getSettings(), appliedSettings) : getSettings();
    let settings = await effectiveSettings(serverId, base);
    // Keep the binding the live connection was built with (see doConnect): the
    // tunnel stays up across this reload, and asking the OS now would name it.
    if (liveDirectInterface) settings = Object.assign({}, settings, { directInterface: liveDirectInterface });
    // …and the addresses it pinned: the tunnel's bypass names exactly these, and
    // a name asked again now could answer another (see doConnect)
    if (livePins) settings = Object.assign({}, settings, livePins);
    // …and what it muxed: a reload is no new connect, and tests nothing
    if (liveMux) settings = Object.assign({}, settings, { muxServerIds: liveMux.ids });
    // the group members set aside for not answering stay out (groupEvict.js); the chain relay's port (see connect)
    const [freePort, chainRelayPort] = await getFreePorts(2);
    settings = Object.assign({}, settings, { groupSkip: groupEvict.skip(), apiCtlPort: liveApi ? liveApi.port : freePort, chainRelayPort });
    // …and the internets over their data cap this period (multiWanMeter.js) — the reload it asks for is this one
    const mwSkip = mwQuota.skip();
    settings = Object.assign({}, settings, { multiWanSkip: mwSkip });
    // …and the users on the LAN as they are now (src/modules/lanUsers/ipc.js) — a reload they ask for is this one
    settings = Object.assign({}, settings, { lanUsers: await lanUsers.forBuild(settings, lanUsersBuildInput(settings)) });
    // …and the per-app inbounds the live tunnel routes apps to, on the same ports (see main.js)
    settings = Object.assign({}, settings, { appRoutes: perAppStep.forReload(liveAppRoutes) });
    // `plan` too: the usage meter needs it to attribute the new core's bytes
    const { plan, config, engine } = buildActive(serverId, settings);
    // The check runs BEFORE the flag below goes up: it is a process of its own
    // (`-test`, seconds on a router) and stops nothing. With the flag up over
    // it, a live core that died by itself meanwhile was taken for the reload's
    // own stop: no drop, the gate below then stood down ("no core running")
    // without a word, and the gateway went on routing into a closed SOCKS
    // port under "connected". Outside it, that death is the drop it is
    // (onStatus → 'core-exited'), and this reload gives way to its rebuild.
    const check = await xray.validateWithFallback(config, engine);
    if (!check.ok) throw new Error(check.error);
    if (gen !== connGen || userDisconnecting || recovering || !xray.running) return false;
    // A Disconnect or a shutdown that comes while the core is restarting: both
    // mark disconnectGen, and a connect made since moves connGen away from it.
    const overtaken = () => gen !== connGen && connGen === disconnectGen;
    // from here to the end of start(): the old core's stop is the reload's own
    xrayReloading++;
    let lostCore = false;
    try {
      await xray.start(config, check.engine);
      // start() stopped the old core first and spawned this one once that one
      // had exited. A Disconnect or a shutdown that came meanwhile asked its
      // stop of the OLD core, waited for the same exit and returned with this
      // one already running: nobody's — "disconnected" with the SOCKS and HTTP
      // ports still open, until the next connect or the exit (KI-047). Ended
      // here, as a connect ends its own (giveWay), and only for those two: a
      // newer connect owns the core it finds (its own start() stops this one).
      // Ours, not a drop: the flag above is still up.
      if (overtaken()) {
        try { await xray.stop(); } catch { /* best effort */ }
        return false;
      }
      liveApi = config.api ? { port: settings.apiCtlPort, engine: check.engine } : null;
      liveDiagnostics = JSON.parse(JSON.stringify({ config, plan, socksPort: settings.socksPort, tunRequested: !!settings.tunMode }));   // start() stops the old instance first
      watchWgSilence(config);   // the plan may have changed under the live tunnel
      wgHops.reset(plan);
      // the groups it runs now, member by member (a member set aside is no longer one of them)
      stats.groupMap = config.groupTags || null;
      groupHealth.reset();
      liveMwSplit = config.multiWanSplit || null;
      if (usage) { usage.reset(); usage.setPlan(plan, serverId); }
      mwQuota.reset(mwSkip);
    } catch (e) {
      // start() stops the old core before it launches the new one, and the
      // count above swallowed both stops: no core may be left at all
      lostCore = !xray.running;
      throw e;
    } finally {
      xrayReloading--;
      // (not when a Disconnect or a shutdown overtook it: their own stop is what
      // ended the new core, inside its first second, and nothing is rebuilt after them)
      if (lostCore && !overtaken()) {
        send('log', { line: `The core did not come back after a reload${memLine()} — rebuilding the connection`, level: 'error' });
        setTimeout(() => recoverFromDrop('reload-failed'), 0);
      }
    }
    send('log', { line: why || 'Process routes applied (xray reloaded)', level: 'info' });
    return true;
  }

  /** Reloads one at a time (mirrors main.js): two starts at once left the first core running, owned by nobody. */
  let reloadChain = Promise.resolve();
  function queueReload(why) {
    const run = reloadChain.then(() => rebuildActiveConfig(why));
    reloadChain = run.catch(() => {});
    return run;
  }

  /** A server record measured the way a ping is: a throwaway core on a free port, one request through it (mirrors main.js). */
  async function testRecordDelay(rec) {
    let test;
    try {
      const port = await getFreePort();
      const t = latencyTest(rec, port, latencyOpts());
      test = await xray.startTest(t.config, t.engine);
      return await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/' });
    } catch (e) {
      return { ok: false, ms: -1, error: (e && e.message) || String(e) };
    } finally {
      if (test) test.cleanup();
    }
  }

  /** At most every 15 s, from the stats ticks: the due tests of the set-aside group members, then a reload when one went or came back (mirrors main.js). */
  function groupEvictTick() {
    const now = Date.now();
    if (groupEvictBusy || now - groupEvictAt < 15000) return;
    groupEvictAt = now;
    const quiet = () => xray.running && !connectsInFlight.size && !recovering && !recoverTimer && !userDisconnecting && !isQuitting;
    if (!quiet()) return;
    groupEvictBusy = true;
    (async () => {
      for (const d of groupEvict.due()) {
        if (!quiet()) return;
        const r = await testRecordDelay(d.record);
        for (const l of groupEvict.tested(d.key, r.ok, r.ok ? r.ms : null)) send('log', l);
      }
      if (!quiet()) return;
      // set aside / put back in the running core, without a restart (groupLive.js) —
      // a reload only for what cannot be done there
      const ch = groupEvict.takeChanges();
      if (ch.out.length || ch.back.length) {
        const live = await applyLive({
          changes: ch, map: stats.groupMap,
          outbounds: liveDiagnostics && liveDiagnostics.config && liveDiagnostics.config.outbounds,
          bin: liveApi && xray.resolveEngine(liveApi.engine).bin, port: liveApi && liveApi.port
        });
        if (live.ok) {
          groupEvict.liveApplied();
          send('log', { line: `Groups: done in the running core, no restart — ${live.done.map((d) => (d.how === 'out' ? 'out ' : 'back ') + d.tag).join(', ')}`, level: 'info' });
          return;
        }
      }
      if (!groupEvict.wantsReload()) return;
      // a change waiting for Apply would go live with the reload: the set-aside waits for it
      if (pendingKeys().length) {
        if (!groupEvictWaitSaid) { groupEvictWaitSaid = true; send('log', { line: 'Groups: a member to set aside or bring back waits for your pending settings — apply them (or reconnect) and the core reloads', level: 'info' }); }
        return;
      }
      groupEvictWaitSaid = false;
      if (!groupEvict.takeReload()) return;
      let done = false;
      try { done = await queueReload('Groups: the core reloaded with the members that answer'); } finally { if (!done) groupEvict.reloadFailed(); }
    })().catch((e) => send('log', { line: 'Groups: ' + ((e && e.message) || e), level: 'warn' })).finally(() => { groupEvictBusy = false; });
  }

  function startProcWatcher() {
    stopProcWatcher();
    const s = getSettings();
    if (!s.advancedRouting || !s.procRouteWatch || !activeProcNames(s).length) return;
    procWatcher = new ProcWatcher({
      getNames: () => activeProcNames(getSettings()),
      loadCache: loadProcCache, saveCache: saveProcCache,
      onGrow: () => queueReload(),
      onLog: (line, level) => send('log', { line, level }),
      intervalMs: 20000
    });
    procWatcher.start();
  }
  function stopProcWatcher() { if (procWatcher) { procWatcher.stop(); procWatcher = null; } }

  /**
   * The connection dropped by itself (a core or the gateway died, a reload left
   * no core, or — the router's tunnel watchdog — both alive and nothing
   * passing), not because the network moved.
   */
  const DROP_REASONS = new Set(['tunnel-exited', 'core-exited', 'gateway-failed', 'reload-failed', 'tunnel-stalled']);
  // How often the connection is rebuilt by itself, and when that stops: the one
  // policy both hosts use (host/rebuildPolicy.js; plan 01 TWIN-15), with this
  // host's numbers. It holds what `lastRebuilt` and `tunnelWatchRebuiltAt`
  // held — the last recovery that brought the connection back (when, and on
  // which attempt) and the last stall rebuild — and answers what backoffAfter()
  // answered: the wait before attempt `i + 1` after attempt `i` did not hold
  // (a router's never ends; off a router null past the last one: give up).
  const policy = createRebuildPolicy({
    backoffMs: OPENWRT ? T.routerBackoffMs : RECOVER_BACKOFF_MS, endless: OPENWRT,
    dropLimit: Infinity, crashWindowMs: T.crashWindowMs, stallGapMs: T.tunnelRebuildGapMs
  });
  // the verify after a rebuild asks the tunnel through this; none over a test's fake core that hands in no probe
  const verifyProbe = deps.probeTunnel || (deps.xray ? null : probeTunnel);
  // The recovery in flight, for the snapshot's `cause`: a drop being rebuilt
  // ('recovery') or the network having moved ('netwatch'). Read by the
  // connect/reapply it calls (their status events carry it).
  let recoveryCause = 'recovery';
  const causeOf = (reason) => (DROP_REASONS.has(reason) ? 'recovery' : 'netwatch');

  /**
   * A drop. The first one is rebuilt at once. One that comes within
   * T.crashWindowMs of the last successful rebuild is the same trouble
   * continuing — a core OOM-killed or panicking seconds after every start —
   * and rebuilding it at once, forever, is a full core restart, two flash
   * writes and a handful of syslog lines every few seconds on the router. So it
   * carries on from that rebuild's attempt: the backoff applies, and only a
   * quiet spell longer than the window starts it from the beginning again.
   * (A stray late `stopped` from a core already replaced lands here too.)
   */
  function recoverFromDrop(reason, seq = null) {
    const fail = (e) => send('log', { line: 'Recovery failed: ' + ((e && e.message) || e), level: 'error' });
    // The death of a core whose connect reported it as its own failure
    // (coreGoneError, `seq`: the core's stop): that connect's caller retries
    // — the recovery's backoff, the boot loop, a hand-over (handToRecovery) —
    // or, for a connect by hand that kept nothing, nobody does. Not here too.
    const reported = () => seq != null && seq === coreStopReported;
    if (reported()) return;
    // the same gates as recoverFromNetworkChange(), before anything is said or armed
    if (isQuitting || !store.get('activeServerId', null)) return;
    // what the dropped connection muxed: kept for the rebuild, re-tested by the next connect the user or the boot makes
    recheckLiveMux();
    // Automatic reconnect off, and no router (a router rebuilds whatever the
    // switch says: nobody is there to do it by hand): nothing rebuilds this
    // drop — dropNotRebuilt(), once a connect in flight has settled.
    const rebuilds = OPENWRT || !!getSettings().autoReconnectOnNetworkChange;
    // A retry already scheduled (a failed attempt's backoff, a hand-over, an
    // earlier drop's wait) is the rebuild for this drop too. Taken up again
    // here, a drop with no successful rebuild to count from ran attempt 0 at
    // once and cancelled that backoff (review of v1.16.1, critical).
    if (recoverTimer) return;
    if (recovering) { recoverQueued = reason; return; }
    // A connect in flight (the operator's, the boot's, a settings apply's) is
    // where this drop may have landed: never a second one beside it (see
    // doConnect). Once it has settled, look again — every gate above, and
    // whether that connect brought back what this drop broke.
    if (connectsInFlight.size) {
      Promise.allSettled([...connectsInFlight]).then(() => {
        if (userDisconnecting || isQuitting) return;
        if ((reason === 'core-exited' || reason === 'reload-failed') ? !!(xray && xray.running) : !!(tun && tun.active)) return;
        recoverFromDrop(reason, seq);
      }).catch(fail);
      return;
    }
    if (!rebuilds) { dropNotRebuilt(reason); return; }
    const verdict = policy.onDrop();
    if (verdict.action === 'rebuild') { recoverFromNetworkChange(reason, 0).catch(fail); return; }
    const since = verdict.sinceMs;
    const wait = verdict.waitMs;
    if (verdict.action === 'give-up') {
      send('log', { line: `The connection keeps dropping right after every rebuild (${reason}) — giving up`, level: 'error' });
      // a tunnel that keeps dying over a live core leaves the proxy up — say
      // so, and whether the guard still holds the adapters (plan 01 A9)
      reportReconnectFailed(reason, { ok: !!(xray && xray.running) });
      return;
    }
    const attempt = verdict.attempt;
    send('log', { line: `The connection dropped again ${Math.round(since / 1000)}s after it was rebuilt (${reason}) — waiting ${wait / 1000}s before the next rebuild${memLine()}`, level: 'warn' });
    // Said at once and kept through the wait (S4): the clients would otherwise
    // show "disconnected" until the rebuild starts. The attempt is the one
    // about to run — the number runRecovery will report for it.
    send('status', { state: 'reconnecting', reason, attempt: attempt + 1, retryInMs: wait, cause: causeOf(reason) });
    clearTimeout(recoverTimer);
    recoverTimer = setTimeout(() => { recoverTimer = null; recoverFromNetworkChange(reason, attempt).catch(fail); }, wait);
    if (recoverTimer.unref) recoverTimer.unref();
  }

  /**
   * A drop nothing is going to rebuild: automatic reconnect is off, and this
   * is no router (plan 01 A3, the owner's call on OQ-21: as main.js's
   * onConnectionDrop). It used to be ignored: a dead core under a live TUN,
   * DNS override and system proxy is a machine that reaches nothing — on a
   * remote server under TUN, the session used to fix it cut too — while the
   * clients said "disconnected". So that is made true: a disconnect. The
   * desktop keeps its Windows kill-switch block instead, as the user's chosen
   * answer with its own banner; the headless service has no such block
   * (`killSwitch` is the router's nft switch, and a router never comes here),
   * so only the desktop's other case is kept: a dead tunnel over a live core
   * keeps the proxy, and the clients are told (reconnect-failed). Asked once
   * no connect is in flight (recoverFromDrop): one that brought back what this
   * drop broke — or a stray late stop of a core already replaced — leaves
   * nothing to do.
   */
  function dropNotRebuilt(reason) {
    const healed = reason === 'tunnel-exited' ? !!(tun && tun.active) : !!(xray && xray.running);
    if (healed || userDisconnecting) return;
    if (reason !== 'tunnel-exited') {
      send('log', { line: `The connection dropped (${reason}) and automatic reconnect is off — disconnecting`, level: 'warn' });
      doDisconnect().catch(() => { /* doDisconnect reports cleanup-failed itself */ });
      return;
    }
    send('log', { line: `The connection dropped (${reason}) and automatic reconnect is off — reconnect to rebuild it`, level: 'error' });
    reportReconnectFailed(reason, { ok: !!(xray && xray.running), tunError: 'the tunnel exited' });
  }

  /**
   * The machine's network changed under a live tunnel. xray does not die when that
   * happens — it just stops passing traffic, and under TUN the bypass routes still
   * point at the old gateway — so nothing else would notice. Rebuild the connection
   * from current settings. (Mirrors main.js; the headless build has no kill switch,
   * so reapplyConnection() here is a plain teardown + rebuild.)
   *
   * Only one recovery runs at a time (see `recovering`): a watcher trigger and an
   * already-scheduled backoff retry would otherwise have two reapplyConnection()
   * calls tearing down and starting the same core against each other. A trigger
   * that arrives during a recovery is remembered rather than dropped — the rebuild
   * in flight was made for the network we have already left, and the watcher has
   * long since adopted the new one as its baseline, so nothing would fire again.
   */
  async function recoverFromNetworkChange(reason, attempt = 0) {
    // The INTENT to be connected is the saved active server, not xray.running: an
    // attempt that failed leaves the core stopped, and that is exactly the state
    // the next retry exists for. doDisconnect() clears the id, so a deliberate
    // disconnect still ends the retries. A shutdown keeps the id (the next
    // start resumes it) and ends them by its own flag.
    if (isQuitting || !store.get('activeServerId', null)) return;
    // The switch is about network changes. A router rebuilds a dead core or
    // gateway whatever it says: nobody is there to do it by hand.
    if (!getSettings().autoReconnectOnNetworkChange && !(OPENWRT && DROP_REASONS.has(reason))) return;
    if (recovering) { recoverQueued = reason; return; }

    // `recovering` is a lock with no timeout behind it: tunManager.run() waits on
    // a privileged shell that can hang. A run that never returns would park every
    // future trigger for the life of the process, so the lock is stamped with a
    // generation that doDisconnect() bumps — that is the reset, and it is why the
    // release below is conditional.
    const gen = recoverGen;
    recovering = true;
    try {
      await runRecovery(reason, attempt);
    } finally {
      // Release the lock and nothing else. The watcher's own baseline is not
      // ours to move: its ignoreInterface predicate already keeps the
      // fingerprint stable across the rebuild, so there is nothing half-seen
      // left to forgive — while a GENUINE change landing in the tail of this
      // recovery is still only pending, and adopting it here would leave the
      // tunnel built for a gateway that is gone with nothing left to notice.
      if (gen === recoverGen) recovering = false;
    }
    // The lock was reset under us (a disconnect): whatever comes next is not ours
    // to start, and the activeServerId guard would refuse it anyway.
    if (gen !== recoverGen) return;

    // A newer network arrived while we were rebuilding for the old one: start over
    // for it, from the first backoff step. A DROP that arrived meanwhile goes
    // through recoverFromDrop() instead: the rebuild just made counts, and a
    // core dying again right after it waits its turn (the crash window).
    const queued = recoverQueued;
    if (queued == null) return;
    recoverQueued = null;
    // a hand action that failed during this recovery: asked again now (see handToRecovery)
    if (queued === HAND_OVER) { handToRecovery('gateway-failed'); return; }
    if (DROP_REASONS.has(queued)) { recoverFromDrop(queued); return; }
    // the router's WAN verdict is never replayed blind: the rebuild that just
    // finished built for the network we have now (review I3; judgeWanChange
    // does not queue behind a recovery either, this is the belt to its braces)
    if (queued === 'wan-changed') {
      send('log', { line: 'A network change judged during the rebuild is not replayed — the rebuild built for the network we have now', level: 'info' });
      return;
    }
    await recoverFromNetworkChange(queued, 0);
  }

  /** One recovery attempt. Only ever called through recoverFromNetworkChange(). */
  async function runRecovery(reason, attempt) {
    const serverId = store.get('activeServerId', null);
    // Whatever backoff step was waiting belongs to a rebuild this attempt is about
    // to redo. Leaving it armed would start a second, competing chain.
    clearTimeout(recoverTimer);
    recoverTimer = null;

    const dropped = DROP_REASONS.has(reason);
    recoveryCause = causeOf(reason);
    send('log', { line: `${dropped ? 'The connection dropped' : 'Network changed'} (${reason}) — rebuilding the connection`, level: 'warn' });
    send('status', { state: 'reconnecting', reason, attempt: attempt + 1, retryInMs: 0, cause: recoveryCause });
    if (attempt === 0) notify('IRNetFree', isEn() ? 'Network changed — reconnecting' : 'شبکه عوض شد — در حال اتصال مجدد');

    // On a router the LAN is blocked for the rebuild whatever the switch says
    // (R-H1), until the tunnel is back and answers — through the waits between
    // the attempts too.
    await holdLan();
    if (isQuitting || !store.get('activeServerId', null)) return;

    // Pick the rebuild path by what the core is ACTUALLY doing. Both paths answer
    // in the same { ok, tunError, error } shape. (No Windows firewall block here,
    // so the direct path needs none of main.js's hold/release around it.)
    let res;
    try {
      // A previous attempt already stopped the core, so there is nothing to tear
      // down and reapplyConnection() would refuse — connect straight away.
      res = (xray && xray.running) ? await reapplyConnection({ recovery: true }) : await doConnect(serverId, { recovery: true });
    } catch (e) {
      // doConnect() throws where reapplyConnection() returns { ok: false }.
      res = { ok: false, error: (e && e.message) || String(e), refused: !!(e && e.refused) };
    }

    // The operator disconnected (or connected somewhere else) while we were
    // rebuilding. The rebuild abandoned itself without emitting anything; a log
    // line or a retry here would be about a tunnel nobody asked for any more.
    // The same for a shutdown, whatever its attempt answered: an attempt that
    // failed on the core the shutdown stopped is not one to retry.
    if ((res && res.stale) || isQuitting) return;

    // Refused by the core before anything started: no backoff step changes
    // that — said as an error, tried again rarely (holdRefused).
    if (OPENWRT && res && !res.ok && res.refused) { holdRefused(reason, res.error); return; }

    // doConnect() does not throw when TUN was asked for and did not come up: it
    // reports tunError and carries on proxy-only. Calling that a restored
    // connection would tell the user the whole system is tunnelled when it is not —
    // so it counts as a failed attempt and the backoff retries it. But only a TUN
    // that COULD have worked is worth retrying: with tun2socks/wintun simply not
    // installed the failure is a configuration problem no rebuild can fix, and
    // retrying it would spend the whole backoff — four complete teardown+rebuild
    // cycles — on every single network change. The proxy is up either way, so that
    // case is accepted here (doConnect() already logged the missing files, and its
    // 'connected' status carried the tunError to the UI).
    //
    // Missing privileges are permanent in exactly the same way: a service running
    // unprivileged fails with "TUN mode requires root" on every attempt, and no
    // rebuild can grant it — retrying just costs ~25 s of torn-down proxy on every
    // network change. isElevated() is the question "could this ever have worked",
    // so it belongs in the same judgement.
    const tunRetryable = !!(res && res.tunError) && tun.isAvailable() && tun.isElevated();

    // Up — but does it answer (verifyRebuilt; R-H2)? A miss is a failed attempt
    // for the backoff below, under the block — except where the policy keeps
    // the connection as built: a stall's own rebuild (no worse than what it
    // replaced; the stall gap decides the next one), and a router past its
    // backoff table (left to the watchdog from there).
    let kept = false;   // up, not answering, and kept as built: nothing to call restored
    if (res && res.ok && !tunRetryable && !res.tunError) {
      const verdict = await verifyRebuilt();
      if (verdict === 'stale' || isQuitting) return;
      if (verdict === 'miss') {
        if (policy.retryVerifyMiss(reason, attempt)) {
          send('log', { line: 'The connection was rebuilt but the tunnel does not answer', level: 'warn' });
          res = { ok: false, error: 'the rebuilt connection does not answer', verifyFailed: true };
        } else {
          send('log', { line: 'The rebuilt connection does not answer either — kept as built; not rebuilt again for a while', level: 'warn' });
          kept = true;
        }
      }
    }

    if (res && res.ok && !tunRetryable) {
      if (!kept) {
        send('log', {
          line: res.tunError
            ? 'Connection restored after the network change — proxy only, TUN is unavailable: ' + res.tunError
            : (dropped ? 'Connection restored' : 'Connection restored after the network change'),
          level: res.tunError ? 'warn' : 'info'
        });
        notify('IRNetFree', isEn() ? 'Connection restored' : 'اتصال دوباره برقرار شد');
      }
      policy.rebuilt(attempt);   // a drop soon after this continues from here (recoverFromDrop)
      await releaseLan('rebuilt');
      return;
    }
    if (res && res.tunError) {
      send('log', { line: 'Reconnected without the system-wide tunnel: ' + res.tunError, level: 'error' });
    }
    // A router has nobody to press a button: while the intent stands (the
    // saved active server; a disconnect clears it and stops this timer) it
    // goes on trying, backing off to a minute between attempts. The desktop
    // gives up after its three and says so.
    const delay = policy.backoffAfter(attempt);
    if (delay == null) {
      // "Nothing came back" and "everything came back except TUN" are different
      // failures: on the second, xray is running and the proxy ports carry traffic,
      // so painting the UI red would be a lie. `proxyUp` is what tells them apart.
      const proxyUp = !!(res && res.ok);
      send('log', {
        line: proxyUp
          ? 'Could not bring the system-wide tunnel back after the network change — giving up (the proxy is still up)'
          : 'Could not reconnect after the network change — giving up',
        level: 'error'
      });
      // …and whether the guard still holds the adapters: its banner offers them back (plan 01 A9)
      reportReconnectFailed(reason, res);
      return;
    }
    send('log', { line: `Reconnect failed — retrying in ${delay / 1000}s`, level: 'warn' });
    // still "reconnecting" through the wait, with the attempt about to run (S4)
    send('status', { state: 'reconnecting', reason, attempt: attempt + 2, retryInMs: delay, cause: recoveryCause });
    recoverTimer = setTimeout(() => {
      recoverTimer = null;   // fired: no longer a retry to come, whatever the call below does (see handToRecovery)
      recoverFromNetworkChange(reason, attempt + 1).catch((e) => {
        send('log', { line: 'Recovery failed: ' + ((e && e.message) || e), level: 'error' });
      });
    }, delay);
    if (recoverTimer.unref) recoverTimer.unref();
  }

  /**
   * The router's verdict on a settled WAN change (wanWatch.js, S3): the
   * tunnel is asked whether it survived — twice, 5 s apart — and only one
   * that answers neither time is rebuilt, through the same recovery a drop
   * uses; the device the live connection's direct dials are bound to having
   * vanished is a rebuild at once. Said either way, with the diff.
   */
  async function judgeWanChange(diff) {
    const what = diff.lines.length ? diff.lines.join('; ') : 'the link moved and settled back';
    const bound = liveDirectInterface;
    // A rebuild in flight (a drop's recovery, a backoff retry scheduled, a
    // connect by hand) builds for the network we have NOW, and a gateway that
    // is down for a drop cannot answer a probe: judged, this change would only
    // queue a second, blind rebuild behind the first (review I3). Not judged.
    const busy = () => recovering || !!recoverTimer || connectsInFlight.size > 0 || !(tun && tun.active);
    if (busy()) {
      send('log', { line: `Network changed (${what}) — a rebuild is in flight, which builds for the network we have now; not judged`, level: 'info' });
      return;
    }
    const gen = connGen;   // the connection this verdict is about (review M4)
    let verdict;
    try { verdict = await decideWanChange({ diff, boundDev: bound, probe: probeTunnel, probeGapMs: T.wanProbeGapMs }); }
    catch { verdict = 'rebuild'; }
    if (gen !== connGen) {
      send('log', { line: `Network changed (${what}) — the connection moved meanwhile, verdict dropped`, level: 'info' });
      return;
    }
    if (verdict === 'kept') { send('log', { line: `Network changed (${what}) — the tunnel answers, kept`, level: 'info' }); return; }
    if (busy()) {
      send('log', { line: `Network changed (${what}) — the tunnel does not answer, but a rebuild is already in flight; not queued`, level: 'info' });
      return;
    }
    const why = bound && diff.devGone.includes(bound) ? `the WAN device the tunnel is bound to (${bound}) is gone` : 'the tunnel does not answer';
    send('log', { line: `Network changed (${what}) — ${why}, rebuilding`, level: 'warn' });
    await recoverFromNetworkChange('wan-changed').catch((e) => {
      send('log', { line: 'Network recovery failed: ' + ((e && e.message) || e), level: 'error' });
    });
  }

  /* ----------------------------- the router's tunnel watchdog ----------------------------- */
  // A gateway can be up with nothing passing through it: the core and sing-box
  // both alive, so neither exit reaches recoverFromDrop, the WAN unchanged, so
  // the WAN judge never asks — and the whole LAN offline behind a router that
  // says "connected" until somebody presses Reconnect. So while the connection
  // is up and settled, the tunnel is asked the WAN judge's question
  // (probeTunnel) every T.tunnelWatchMs; a miss is asked again
  // T.tunnelRecheckMs later, and a second miss in a row hands the connection to
  // the drop recovery as 'tunnel-stalled' — a DROP_REASON, so it runs whatever
  // autoReconnectOnNetworkChange says (nobody is there to do it by hand). At
  // most one such rebuild per T.tunnelRebuildGapMs: a server that is down for
  // an hour must not cost the LAN a 20-40 s rebuild every few minutes on top.
  // Armed by every connect that came up (a recovery's too: a fresh connection
  // starts a fresh count), stopped by a disconnect, a connect undone and the
  // shutdown; the timer never holds the process.
  let tunnelWatchTimer = null;
  let tunnelWatchMisses = 0;
  // (when the last watchdog rebuild was: the policy's stall gap — rebuildPolicy.js takeStall)
  // bumped by every start and stop: a probe that was in flight then arms nothing
  let tunnelWatchGen = 0;

  /** Up, settled and nothing in flight: the only state a probe's answer says anything about. */
  function tunnelWatchSettled() {
    return OPENWRT && !isQuitting && !userDisconnecting && !xrayReloading && !recovering && !recoverTimer
      && !connectsInFlight.size && conn.state === 'connected' && !!store.get('activeServerId', null) && !!(tun && tun.active);
  }

  function armTunnelWatch(ms) {
    clearTimeout(tunnelWatchTimer);
    tunnelWatchTimer = null;
    if (!OPENWRT || isQuitting) return;
    tunnelWatchTimer = setTimeout(() => {
      tunnelWatchTimer = null;
      tunnelWatchTick().catch((e) => send('log', { line: 'Tunnel watchdog: ' + ((e && e.message) || e), level: 'warn' }));
    }, ms);
    if (tunnelWatchTimer.unref) tunnelWatchTimer.unref();
  }

  function startTunnelWatch() {
    if (!OPENWRT) return;
    tunnelWatchGen++;
    tunnelWatchMisses = 0;
    armTunnelWatch(T.tunnelWatchMs);
  }

  function stopTunnelWatch() {
    routeWatch.stop();
    tunnelWatchGen++;
    clearTimeout(tunnelWatchTimer);
    tunnelWatchTimer = null;
    tunnelWatchMisses = 0;
  }

  async function tunnelWatchTick() {
    // a connect, a reload, a recovery under way: not asked now, and a miss
    // counted before it says nothing about what it leaves behind. Looked at
    // again later while the intent stands (a disconnect stops it outright).
    if (!tunnelWatchSettled()) {
      tunnelWatchMisses = 0;
      if (store.get('activeServerId', null)) armTunnelWatch(T.tunnelWatchMs);
      return;
    }
    const watch = tunnelWatchGen;
    const gen = connGen;   // the connection this answer is about (as judgeWanChange)
    let ok;
    try { ok = !!(await probeTunnel()); } catch { ok = false; }
    // stopped, or started afresh by a connect, while it was asked: that one owns the timer
    if (watch !== tunnelWatchGen) return;
    if (gen !== connGen || !tunnelWatchSettled()) {
      // the connection moved, or started moving, while it was asked: not counted
      tunnelWatchMisses = 0;
      if (store.get('activeServerId', null)) armTunnelWatch(T.tunnelWatchMs);
      return;
    }
    if (ok) {
      if (tunnelWatchMisses) send('log', { line: 'Tunnel watchdog: the tunnel answers again — kept', level: 'info' });
      tunnelWatchMisses = 0;
      armTunnelWatch(T.tunnelWatchMs);
      return;
    }
    tunnelWatchMisses++;
    if (tunnelWatchMisses < 2) {
      send('log', { line: `Tunnel watchdog: the tunnel did not answer — asking again in ${inWords(T.tunnelRecheckMs)}`, level: 'warn' });
      armTunnelWatch(T.tunnelRecheckMs);
      return;
    }
    tunnelWatchMisses = 0;
    const gap = policy.takeStall();
    const since = gap.sinceMs;
    if (!gap.ok) {
      send('log', { line: `Tunnel watchdog: the tunnel did not answer twice in a row — not rebuilt again, the last watchdog rebuild was ${inWords(Math.round(since / 1000) * 1000)} ago (at most one per ${inWords(T.tunnelRebuildGapMs)})`, level: 'warn' });
      armTunnelWatch(T.tunnelWatchMs);
      return;
    }
    send('log', { line: `Tunnel watchdog: the tunnel did not answer twice in a row — the gateway is up but nothing passes through it; rebuilding the connection${memLine()}`, level: 'warn' });
    // the rebuild's connect arms it afresh; this keeps it going if the recovery ends without one
    armTunnelWatch(T.tunnelWatchMs);
    recoverFromDrop(STALLED);
  }

  /**
   * Off a router: the route watch's second miss in a row (and every second
   * one after it) — the tunnel is up and passes nothing — goes to the drop
   * recovery as 'tunnel-stalled', as the router's watchdog above does (the
   * reconnect plan, H3; the owner's D6). The same policy: at most one such
   * rebuild per T.tunnelRebuildGapMs, and only where a drop is rebuilt at all
   * (automatic reconnect on — with it off recoverFromDrop would disconnect,
   * which a tunnel that is merely slow has not earned).
   */
  function onRouteStalled() {
    if (OPENWRT || isQuitting || userDisconnecting || recovering || recoverTimer || connectsInFlight.size || conn.state !== 'connected') return;
    if (!store.get('activeServerId', null) || !getSettings().autoReconnectOnNetworkChange) return;
    if (!policy.takeStall().ok) return;   // rebuilt for this lately: the notice is what the clients have
    send('log', { line: 'The tunnel is up but nothing passes through it — rebuilding the connection', level: 'warn' });
    recoverFromDrop(STALLED);
  }

  function startNetWatcher() {
    stopNetWatcher();
    if (OPENWRT) {
      // The router's watcher: WAN facts only, from netifd (the interfaces
      // holding a default route — up, device, IPv4 address, gateway; IPv6 by
      // up and device only), judged by a probe (judgeWanChange). The desktop's
      // every-address fingerprint rebuilt the gateway on an IPv6 prefix
      // rotation and on every WAN blip — 20-40 s of the LAN direct each time.
      netWatcher = createWanWatcher({
        readDump: async () => JSON.parse(await lanRun('ubus', ['call', 'network.interface', 'dump'], { timeout: 5000 })),
        settleMs: T.wanSettleMs,
        intervalMs: T.wanIntervalMs,
        onChange: ({ diff }) => judgeWanChange(diff)
      });
      netWatcher.start();
      return;
    }
    netWatcher = new NetWatcher({
      read: () => os.networkInterfaces(),
      // Our own TUN adapter is not part of "the machine's network": a rebuild
      // destroys and recreates it, so counting it would make every recovery
      // manufacture the change that triggers the next one.
      ignoreInterface: isOwnTunInterface,
      // The watcher cannot report a failure of its own (it only awaits the promise
      // to know when it may fire again), so the handler logs its own errors —
      // otherwise a throw in here would vanish without a trace.
      onChange: (why) => recoverFromNetworkChange(why).catch((e) => {
        send('log', { line: 'Network recovery failed: ' + ((e && e.message) || e), level: 'error' });
      })
    });
    netWatcher.start();
  }

  /**
   * The machine's network as the watcher would see it right now — the same pure
   * fingerprint, with the same predicate for our own adapters, so a reading
   * taken before the watcher exists is comparable with the baseline it adopts.
   */
  function currentNetFingerprint() {
    if (OPENWRT) return null;   // the router judges WAN changes by a probe (startNetWatcher), never by this
    return fingerprint(os.networkInterfaces(), isOwnTunInterface);
  }

  function stopNetWatcher() {
    clearTimeout(recoverTimer);
    recoverTimer = null;
    // A trigger parked behind a recovery in flight has nothing left to recover.
    // `recovering` itself is deliberately NOT cleared HERE: startNetWatcher()
    // calls this first, and a recovery's own reconnect can reach it — releasing
    // the lock there would let a second recovery start alongside the one still
    // going. doDisconnect() is where the reset belongs, and it does it explicitly.
    recoverQueued = null;
    if (netWatcher) { netWatcher.stop(); netWatcher = null; }
  }

  /**
   * Stop every TUN backend a connect has started, not just the current one — an
   * overlapping connect can leave an older instance holding the machine's
   * routes with nothing else pointing at it (see startedTuns).
   */
  async function stopAllTuns(opts) {
    dnsGuardWatch?.stop();
    await stopTrackedTunnels(startedTuns, tun, process.platform, opts);
    publishKillSwitch();   // the gateway is down: a rebuild's gap is blocked, a disconnect's is not (disarmed before it)
  }

  /** The same sweep for the exit hook, where nothing can be awaited. */
  function cleanupAllTunsSync() {
    const all = new Set(startedTuns);
    if (tun) all.add(tun);
    for (const t of all) { try { t.cleanupSync(); } catch {} }
  }

  async function doDisconnect() {
    // each awaited step's time, in one line at log level debug (stepTimer.js; see connectOnce)
    const timing = stepTimer('stop');
    userDisconnecting = true;
    try {
      // Anything already in flight stops speaking for the service from this line
      // on: a doConnect() past xray.start() must not emit 'connected' or restart
      // the watchers, and a recovery that hung (a stuck privileged shell) must not
      // keep its lock and park every future trigger.
      connGen++;
      disconnectGen = connGen;
      recoverGen++;
      recovering = false;
      policy.forget();                 // a connection made afresh starts with no crash history
      ksTransient = false;             // …and no rebuild whose block is owed (the disconnect's own sync lifts it)
      stopProcWatcher();
      stopNetWatcher();                // nothing live to recover any more
      stopTunnelWatch();               // …nor a tunnel to watch
      if (stats) stats.stop();
      // Flush before the counters go away, then reset: the next core starts at
      // zero and must not be read as growth on this one.
      flushMultiWan();   // first: the totals' own write below carries it
      mwQuota.stop();
      if (siteUsage) siteUsage.flush();
      if (usage) { usage.tick(null); if (usage.dirty) { usageStore.set('totals', usage.totals); usage.markSaved(); } usage.reset(); }
      if (usage) send('usage', { totals: usage.totals });   // settle the UI on the final figure
      timing.step('guard');
      // The adapters point at real resolvers again BEFORE the tunnel goes: in
      // between they would be pointing at an address that no longer routes anywhere.
      if (process.platform === 'darwin') {
        // Stop the owned process before removing the guard, retaining recovery on failure.
        await stopAllTuns();
        await releaseGuardChecked(leakGuard);
      } else {
        try { if (leakGuard) await leakGuard.release(); } catch {}
      }
      timing.step('tunnel');
      // `tun` is the instance doConnect() started (makeTun), whichever backend
      // it chose — the same one shutdown() tears down.
      await stopAllTuns();
      timing.step('proxy');
      try { await setProxy(false, {}); } catch {}
      timing.step('core');
      if (xray) await xray.stop();
      timing.step('finish');
      store.set('activeServerId', null);
      liveDiagnostics = null;
      pinWatch.clear();
      appliedSettings = null;          // nothing live to be out of sync with
      liveDirectInterface = null;
      liveMux = null;
      liveAppRoutes = null;
      cleanupFailed = false;
      send('status', { state: 'disconnected', cause: 'user' });
      if (getSettings().logLevel === 'debug') send('log', { line: timing.line('disconnect timings'), level: 'info' });
    } catch (e) {
      // A CODE, not a sentence: the desktop says this one in the user's language
      // (net.cleanupFailed) and a headless consumer gets something it can branch on.
      cleanupFailed = true;
      send('status', { state: 'cleanup-failed', error: 'cleanup-failed' });
      throw e;
    } finally { userDisconnecting = false; }
  }

  /* ----------------------------- LAN address ----------------------------- */
  function lanCandidates() {
    const ifs = os.networkInterfaces();
    const out = [];
    for (const name of Object.keys(ifs)) {
      if (isOwnTunInterface(name)) continue;   // our TUN adapters (sing-box's 172.19.0.1 too): no device reaches them
      for (const ni of ifs[name] || []) {
        if (ni.family !== 'IPv4' || ni.internal) continue;
        if (ni.address === '10.255.0.2') continue;
        if (ni.address.startsWith('169.254.')) continue;
        out.push(ni.address);
      }
    }
    return out;
  }
  function lanIp() {
    const c = lanCandidates();
    const score = (a) => a.startsWith('192.168.') ? 3 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : a.startsWith('10.') ? 1 : 0;
    c.sort((x, y) => score(y) - score(x));
    return c[0] || null;
  }

  /**
   * Whether a test (a ping, a group member's check) cuts TLS hellos: the path
   * reads names (pathCut), or — off a router — a tunnel of ours is up: the
   * test's own dials then leave through our own server, which may read names as
   * well as the path may (main.js testsCutHello; docs/releases/v1.45.3.md,
   * "also under our own TUN"). A router keeps pathCut alone, as before: whether
   * its own test cores ride its gateway was not established (plan 01 A10).
   */
  const testsCutHello = () => pathCut || (!OPENWRT && !!(tun && tun.active));

  // What latencyTest needs to know about this machine: a server that runs on
  // sing-box is measured on it, when it is installed — and a TUIC / AnyTLS,
  // which a router cannot run at all (buildActive), is refused there as its connect is.
  function latencyOpts() {
    const s = getSettings();
    return { defaultEngine: s.defaultEngine, hasSingbox: !!xray.resolveBin('sing-box'), dnsRemote: s.dnsRemote, router: OPENWRT, lang: s.lang, cutHello: testsCutHello(), singboxVersion: singboxVersionOf(xray.resolveBin('sing-box')) };
  }

  function resolveTarget(id) {
    const servers = store.get('servers', []);
    const server = servers.find(s => s.id === id);
    if (server) return { server, chain: null };
    const group = getGroups().find(g => g && g.id === id);
    if (group) {
      const byId = {}; for (const s of servers) byId[s.id] = s;
      const rec = groupRecordsById([group], byId)[group.id];
      return rec ? { server: rec, chain: null } : { server: null, chain: null };
    }
    const chain = getChains().find(c => c.id === id);
    if (chain) {
      const byId = {}; for (const s of servers) byId[s.id] = s;
      const members = (chain.members || []).map(m => byId[m]).filter(Boolean);
      if (members.length) return { server: members[0], chain: members };
    }
    return { server: null, chain: null };
  }

  /* ----------------------------- IPC-equivalent dispatcher ----------------------------- */
  // ping:realMany — one throwaway core per engine for up to REAL_BATCH targets,
  // REAL_PARALLEL requests in flight (see main.js for the reasoning)
  const REAL_BATCH = 20, REAL_PARALLEL = 6;
  async function connectionDiagnostics(probe) {
    return collectDiagnostics(Object.assign({}, liveDiagnostics || {}, {
      coreRunning: !!(xray && xray.running), tunActive: !!(tun && tun.active), cleanupFailed, probe
    }));
  }

  async function nativeService(command) {
    if (!['status', 'register', 'unregister', 'settings'].includes(command)) throw new Error('Unsupported native service command');
    const manager = new NativeMacTun();
    if (command === 'unregister') {
      await doDisconnect();
      await manager.recoverMacSessions();
    }
    return manager.service(command);
  }

  /**
   * Undo what a CRASHED session left behind — never what a live one is using.
   *
   * It used to open with doDisconnect(), which made a button sitting between
   * "Refresh state" and "Copy report" drop the VPN with no warning (and on
   * Windows and Linux, where the darwin block below is skipped, that was the
   * whole of what it did). Recovery is for an app that is not connected, so a
   * connected one is a refusal — a code, so the renderer can say it in the
   * user's own language. The one exception is a disconnect whose teardown threw:
   * the core is then still up AND the network half undone, and refusing there
   * would leave the cleanup-failed toast pointing at a button that is never shown.
   */
  async function repairNetwork() {
    if (networkRepairing) return { ok: false, error: 'Network recovery is already running' };
    if (xray && xray.running && !cleanupFailed) return { ok: false, error: 'connected' };
    networkRepairing = true;
    try {
      await macRepairPromise;
      // The teardown that failed, once more, before the recoveries.
      if (cleanupFailed) { try { await doDisconnect(); } catch { /* the recoveries below are the point */ } }
      // Each recovery on its own (macRecovery.js); the guard's release is its last
      // step (whatever the others did, unless a live tunnel still uses it), and a
      // failure that gates Connect is reported after it.
      let failed = null;
      if (process.platform === 'darwin') failed = await recoverMacNetwork({ userData: dataDir, onLog: (line, level) => send('log', { line, level }), guard: () => releaseGuardChecked(leakGuard) });
      else await releaseGuardChecked(leakGuard);
      if (failed) throw failed;
      macRepairError = null;
      cleanupFailed = false;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Network recovery incomplete. Retry and allow the macOS administrator prompt.' };
    } finally { networkRepairing = false; }
  }

  // + WARP (warp.js), as on the desktop: registered straight out or through the
  // gateway's own SOCKS port, or imported; one MASQUE server per HTTP version,
  // or one WireGuard server with its chain over a config of the user's.
  // deps.warp: a test's fake API (`request`), parser stub (`createServer`) and `pause`.
  const addWarp = warpHandler(Object.assign({
    createServer,
    connected: () => conn.state === 'connected',
    socksPort: () => (appliedSettings || getSettings()).socksPort,
    getServers: () => store.get('servers', []),
    setServers: (list) => store.set('servers', list),
    getChains,
    setChains: (list) => store.set('chains', list),
    log: (line, level) => send('log', { line, level: level || 'info' })
  }, deps.warp || {}));

  // Users and devices (src/modules/lanUsers/): the same six channels as main.js, spread into
  // the table right after multiwan:test. On a router the proxy binds its LAN address (ubus).
  // deps.lanDevices: a test's fake list of the devices answering now.
  const lanUsers = registerLanUsers({
    store, getSettings, usageStore, platform: OPENWRT ? 'router' : 'server', run: lanRun,
    running: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    canReload: () => !!(xray && xray.running) && !connectsInFlight.size && !recovering && !recoverTimer && !userDisconnecting && !isQuitting,
    pending: () => pendingKeys(),
    queueReload: (why) => queueReload(why),
    resolveHost: resolveName,
    // the router's transparent mode (src/modules/lanUsers/router): its devices with their rates, its own count
    // per device, and a fresh look at the devices after every change (nft, the rule sets, the portal)
    devices: deps.lanDevices || (OPENWRT ? () => lanRouter.online() : undefined),
    deviceUsage: OPENWRT ? () => lanRouter.deviceUsage() : undefined,
    portal: OPENWRT ? () => lanRouter.portalInfo() : undefined,
    // the speed shaper (tc, or the policing it falls back to) as the Users page shows it
    shaper: OPENWRT ? () => (typeof lanRouter.shaperInfo === 'function' ? lanRouter.shaperInfo() : null) : undefined,
    onChange: OPENWRT ? () => lanRouter.refresh() : undefined,
    // written into the Users module's own backup (lanusers:backup)
    appVersion,
    log: (l) => send('log', l),
    now: clock
  });
  // the devices' bytes count against their users' caps: the router hands each tick's per-user deltas over,
  // and reads back who is over (usage()) to hold their devices
  lanRouter.setMeter({
    feedDevices: (byUser) => { for (const [id, v] of Object.entries(byUser || {})) lanUsers.addBytes(id, Number(v && v.bytes) || 0); },
    usage: () => lanUsers.meter.usage(),
    // each user's speed now, policed in the gateway's table at its next tick (never a reload)
    speeds: () => lanUsers.speeds(),
    // v1.40 — the sign-in page's: a device that signed in as a user with "remember" becomes theirs,
    // a voucher's first sign-in starts it, a top-up asked for on the status page
    assignDevice: (a) => lanUsers.assignDevice(a),
    activateVoucher: (id) => lanUsers.activateVoucher(id),
    request: (id, r) => lanUsers.request(id, r)
  });
  /**
   * What the users' build needs beside the settings (ipc.js forBuild `more`),
   * as main.js hands it: the routing profiles the users may ride, whether the
   * geo files are there — and on the router its own transparent inbounds
   * (lanUsers/router tpFor: the connect's list, or the running gateway's),
   * whose users' holds and profiles the router's half of the config reads.
   */
  function lanUsersBuildInput(settings) {
    const st = assetStatus();
    return Object.assign({ routingProfiles: getRoutingProfiles(), geo: !!(st.geoip && st.geosite) },
      OPENWRT ? { routerTp: lanRouter.tpFor(settings) } : {});
  }

  // the Connections tab (connectionsWatch.js): read only when the page asks; nothing on a router
  const connsWatch = createConnectionsWatch({
    router: OPENWRT,
    connected: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    tun: () => (tun && tun.active ? tun : null),
    request: deps.connsRequest
  });

  // traffic by site (siteUsage.js): a file of its own, so a router's save writes only this. On a router each device
  // has its rows, and the device list is read again every couple of minutes, only while it records.
  let siteDevices = new Map();
  const siteStore = new Store(path.join(dataDir, 'site-usage.json'), {});
  siteUsage = createSiteUsage(Object.assign({
    enabled: () => !!getSettings().siteUsage,
    connected: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    tun: () => (tun && tun.active ? tun : null),
    load: () => siteStore.get('usage', null),
    save: (v) => siteStore.set('usage', v)
  }, OPENWRT ? {
    router: true,
    limits: ROUTER_LIMITS,
    device: (m) => deviceOfSource(siteDevices, m.sourceIP),
    refreshDevices: async () => {
      const lanIf = await lanInterface(lanRun);
      siteDevices = deviceTable(await lanDeviceAddresses({ run: lanRun, lanIf }));
    }
  } : {}, deps.siteUsageFetch ? { fetch: deps.siteUsageFetch } : {}));
  siteUsage.start();

  const handlers = {
    'sites:get': (req) => siteUsage.report(req),
    'sites:clear': () => siteUsage.clear(),
    'diagnostics:connection': connectionDiagnostics,
    'network:repair': repairNetwork,
    'native:service': nativeService,
    'app:init': () => ({
      servers: store.get('servers', []),
      subscriptions: store.get('subscriptions', []),
      settings: getSettings(),
      activeServerId: store.get('activeServerId', null),
      // the picker's own choice, and the last connection made: what a restart restores
      selectedServerId: store.get('selectedServerId', null),
      lastServerId: store.get('lastServerId', null),
      chain: store.get('chain', []),
      chains: getChains(),
      groups: getGroups(),
      pool: getPool(),
      xrayReady: xray.binExists(),
      tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable(),
      elevated: makeTun(getSettings(), { quiet: true }).isElevated(),
      assets: assetStatus(),
      platform: process.platform,
      // the router flavour of Linux, and the backend a connect would build (the
      // renderer shows the device list and hides the desktop-only rows on it)
      flavor: OPENWRT ? 'openwrt' : null,
      tunBackendId: makeTun(getSettings(), { quiet: true }).backendId,
      version: appVersion,
      // a headless server has no desktop theme, so theme: 'system' behaves as
      // dark here unless the user picks light explicitly
      systemDark: true,
      pendingReconnect: pendingKeys(),
      // lifetime traffic per config, so a browser reload does not lose it
      usage: usage ? usage.totals : {},
      storeError: store.loadError,
      // the connection as it IS (S1): a page that loads while the tunnel is up starts connected
      conn: connSnapshot()
    }),

    'servers:import': (text) => {
      const { servers: parsed, errors, unread } = parseMany(text);
      sayUnread(unread, 'These links');
      const merged = store.get('servers', []).concat(parsed);
      store.set('servers', merged);
      return { added: parsed.length, errors, servers: merged };
    },
    'servers:add': (link) => { const server = parseLink(link); sayUnread(Object.fromEntries(unreadLinkKeys(link).map((k) => [k, 1])), `"${server.name}"`); const e = store.get('servers', []); e.push(server); store.set('servers', e); return server; },
    'servers:addWireguard': (fields) => { const server = makeWireguardServer(fields || {}); const e = store.get('servers', []); e.push(server); store.set('servers', e); return { server, servers: e }; },
    'servers:addProxy': (fields) => { const server = makeProxyServer(fields || {}); const e = store.get('servers', []); e.push(server); store.set('servers', e); return { server, servers: e }; },
    // a server made in the editor from scratch (parser.createServer); what it lacks, said
    'servers:create': (fields) => {
      let server;
      try { server = createServer(fields || {}); } catch (err) { return { ok: false, error: err.message }; }
      const e = store.get('servers', []); e.push(server); store.set('servers', e);
      return { ok: true, server, servers: e };
    },
    'servers:addWarp': (args) => addWarp(args || {}),
    // headless: no native dialog; the browser picks the file itself
    'wg:pickConf': () => ({ ok: false, error: 'not available in server mode' }),
    'wg:parseConf': (text) => {
      try { return { ok: true, fields: parseWireguardConf(text) }; }
      catch (err) { return { ok: false, error: err.message }; }
    },
    'servers:update': ({ id, fields }) => {
      const servers = store.get('servers', []);
      const idx = servers.findIndex(s => s.id === id);
      if (idx === -1) return { ok: false, error: 'not found', servers };
      const before = servers[idx];
      // An edit can be refused — a JSON config that does not parse, or has no
      // proxy outbound left: the reason goes back, the record stays as it was.
      try { servers[idx] = applyServerEdits(before, fields || {}); } catch (err) { return { ok: false, error: err.message, servers }; }
      store.set('servers', servers);
      // an edit of a server the live connection dials waits for a reconnect (see liveServerIds)
      // — one that changes what is dialled: a rename, or a Save with nothing changed, is none
      const live = !!appliedSettings && liveServerIds.has(id) && dialChanged(before, servers[idx]);
      if (live) serverEditPending = true;
      return { ok: true, server: servers[idx], servers, live, pendingReconnect: pendingKeys() };
    },
    'servers:delete': (id) => { const servers = store.get('servers', []).filter(s => s.id !== id); store.set('servers', servers); return servers; },
    'servers:restore': ({ server, index }) => {
      const servers = store.get('servers', []);
      if (!server || !server.id || servers.some(s => s.id === server.id)) return servers;
      servers.splice(Math.max(0, Math.min(Number(index) || 0, servers.length)), 0, server);
      store.set('servers', servers);
      return servers;
    },
    'servers:clear': () => { store.set('servers', []); return []; },
    'servers:list': () => store.get('servers', []),
    'servers:link': (id) => { const s = store.get('servers', []).find(x => x.id === id); return s ? buildShareLink(s) : ''; },
    'selection:set': (id) => setSelection(id),

    'chain:get': () => store.get('chain', []),
    'chain:set': (ids) => { const v = Array.isArray(ids) ? ids : []; store.set('chain', v); return v; },
    'groups:list': () => getGroups(),
    'groups:set': (groups) => { const v = normalizeGroups(groups); store.set('groups', v); return v; },
    'chains:list': () => getChains(),
    'chains:set': (chains) => {
      const v = Array.isArray(chains) ? chains.filter(c => c && c.id).map(c => ({ id: c.id, name: String(c.name || 'Chain').trim() || 'Chain', members: Array.isArray(c.members) ? c.members.filter(Boolean) : [] })) : [];
      store.set('chains', v); return v;
    },
    // Routing profiles (routingProfiles.js): several saved advanced routings
    'routing:profiles': () => ({ profiles: getRoutingProfiles() }),
    'routing:setProfiles': (profiles) => setRoutingProfiles(profiles),
    'pool:list': () => getPool(),
    'pool:set': (entries) => {
      const v = Array.isArray(entries) ? entries.filter(c => c && c.id).map(c => ({
        id: String(c.id), name: String(c.name || 'Proxy').trim() || 'Proxy', target: String(c.target || ''),
        socksPort: parseInt(c.socksPort, 10) || 0, httpPort: parseInt(c.httpPort, 10) || 0, enabled: c.enabled !== false
      })) : [];
      store.set('pool', v); return v;
    },
    'routing:shareProfile': (arg) => routeShare.shareProfile(arg),
    'routing:shareChain': (arg) => routeShare.shareChain(arg),
    'routing:importPreview': (arg) => routeShare.importPreview(arg),
    'routing:import': (arg) => routeShare.importShare(arg),

    'subs:list': () => subs.list(),
    'subs:add': async ({ url, name }) => { const res = await subs.add(url, name); return { sub: res.sub, added: res.added, servers: store.get('servers', []) }; },
    'subs:refresh': async (id) => { const res = await subs.refresh(id); return { added: res.added, servers: store.get('servers', []), subs: subs.list() }; },
    'subs:refreshAll': async () => { const results = await subs.refreshAll(); return { results, servers: store.get('servers', []), subs: subs.list() }; },
    'subs:remove': (id) => { subs.remove(id); return { subs: subs.list(), servers: store.get('servers', []) }; },
    'subs:autoUpdate': ({ id, enabled }) => { subs.setAutoUpdate(id, enabled); return subs.list(); },

    // by hand: either one ends the boot-time retries — and a connect made
    // afresh starts with no crash history (recoverFromDrop), as after a disconnect
    'connect': (id) => {
      bootCancelled = true; policy.forget();
      endPendingRecovery();   // a drop's pending retry would rebuild the connection this makes (review I5)
      // On a router a Connect on the connection that is already up — a page
      // that loaded while the tunnel was up and had no idea (S1), pressed again
      // — is not a 20-40 s rebuild of a gateway that is fine (S2). (The crash
      // history is still cleared above: the user asked for this connection afresh.)
      if (OPENWRT && alreadyUp(id)) {
        send('log', { line: `Connect: already connected to ${conn.label || id} with the gateway up — nothing to rebuild`, level: 'info' });
        return { ok: true, already: true };
      }
      const p = doConnect(id, { cause: store.get('activeServerId', null) ? 'switch' : 'user' });
      if (!OPENWRT) return p;
      // A Connect on the live connection (a pending edit or setting) that
      // failed keeps its intent (abortGateway) with nothing running: the
      // recovery takes it over like a failed Reconnect. A first connect or a
      // switch ends disconnected, and is not retried.
      return p.then(async (r) => {
        // a connect by hand that came up is the connection: a rebuild's own block (R-H1) has nothing left to hold
        if (r && r.ok && !r.stale) await releaseLan('connected');
        return r;
      }, (e) => {
        if (store.get('activeServerId', null) === id) handToRecovery('gateway-failed', { refused: !!(e && e.refused), message: e && e.message });
        throw e;
      });
    },
    // ...and a disconnect by hand is the one thing that clears the router's connectIntent —
    // and disarms the kill switch BEFORE the teardown: the user's own "off" never blocks the LAN
    'disconnect': async () => {
      bootCancelled = true;
      if (OPENWRT) { ksTransient = false; setIfChanged('connectIntent', null); await syncKillSwitch('disconnect'); }
      return doDisconnect();
    },

    'settings:get': () => getSettings(),
    // returns { settings, pendingReconnect } — see main.js / settingsMeta.js
    /**
     * Which geo codes in these rules the installed data files do not carry —
     * the core is the only authority on that (see geoCheck.js). Called when
     * routing rules are saved, so a typo is caught there instead of taking the
     * next connection down with it.
     */
    'routing:checkGeo': async (rules) => {
      const tokens = geoTokensOf(rules);
      if (!tokens.length) return { checked: true, bad: [] };
      return checkGeoTokens(tokens, (cfg) => xray.validate(cfg));
    },
    'settings:set': async (partial) => {
      const next = Object.assign(getSettings(), partial);
      store.set('settings', next);
      // the advanced-routing keys are profile rp-default's mirror (routingProfiles.js)
      if (['routeRules', 'routeDefault', 'advancedUseMode'].some(k => k in partial)) {
        const profiles = getRoutingProfiles();
        const synced = mirrorFromSettings(profiles, next);
        if (synced !== profiles) store.set('routingProfiles', synced);
      }
      if ('autoUpdateSubs' in partial || 'autoUpdateInterval' in partial) {
        if (next.autoUpdateSubs) subs.startAuto(next.autoUpdateInterval); else subs.stopAuto();
      }
      // The gateway's exclusions change under a live tunnel without rebuilding
      // it: the nft set is replaced, sing-box is not touched (TunOpenwrt).
      if ('lanBypassMacs' in partial) {
        next.lanBypassMacs = validMacs(next.lanBypassMacs);
        store.set('settings', next);
        if (tun && tun.active && typeof tun.setBypassMacs === 'function') {
          tun.setBypassMacs(next.lanBypassMacs).catch(e => send('log', { line: 'Gateway exclusions not applied: ' + e.message, level: 'error' }));
        }
      }
      if ('lanBlockQuic' in partial && tun && tun.active && typeof tun.setBlockQuic === 'function') {
        tun.setBlockQuic(!!next.lanBlockQuic).catch(e => send('log', { line: 'QUIC setting not applied: ' + e.message, level: 'error' }));
      }
      // the kill switch follows its setting at once, and the excluded devices live (K2)
      if (OPENWRT && ('killSwitch' in partial || 'lanBypassMacs' in partial)) await syncKillSwitch('settings');
      // "Start with the OS" is a desktop setting: on a server the process is a
      // service already. Refuse it in the store so the switch cannot claim it.
      let error = null;
      if ('launchAtLogin' in partial && next.launchAtLogin) {
        next.launchAtLogin = false;
        store.set('settings', next);
        error = 'desktop-only';
        send('log', { line: '"Start with the OS" is a desktop setting — on a server, run IRNetFree as a service', level: 'warn' });
      }
      // the answer is the EFFECTIVE settings: on a router a forced key (dnsManaged) wins over what was just written
      return { settings: Object.assign({}, next, ROUTER_FORCED), pendingReconnect: pendingKeys(), error };
    },
    'settings:pending': () => pendingKeys(),
    'settings:apply': () => reapplyByHand(),

    // The extensions (src/renderer/modules.js) — the same two channels and shapes as main.js;
    // a router is 'router', the headless service anywhere else the desktop's.
    'modules:get': () => {
      const s = getSettings();
      return { modules: MODS.normalizeModules(s.modules), inUse: MODS.inUseOf(modulesData(s)), platform: OPENWRT ? 'router' : 'desktop' };
    },
    'modules:set': (arg) => {
      const a = arg && typeof arg === 'object' ? arg : {};
      const s = getSettings();
      const r = MODS.setModule(s.modules, a.id, !!a.on, OPENWRT ? 'router' : 'desktop');
      if (!r.error && !r.blockedBy) store.set('settings', Object.assign({}, store.get('settings', {}), { modules: r.modules }));
      const out = { modules: r.modules, inUse: MODS.inUseOf(modulesData()), pendingReconnect: pendingKeys() };
      if (r.blockedBy) out.blockedBy = r.blockedBy;
      if (r.error) out.error = r.error;
      return out;
    },

    // Several internets (multiWan.js) — the same three channels and shapes as main.js:
    // → { settings, links, usage, live }
    'multiwan:get': async () => {
      const mw = normalizeMultiWan(getSettings().multiWan);
      const links = mergeLinks(await listNetLinks(), mw, store.get('multiWanTests', {}));
      const live = xray.running && store.get('activeServerId', null) ? mwQuota.rates() : {};
      return { settings: mw, links, usage: mwQuota.usage(), live };
    },
    // a part of the settings → saved whole and normalized; answered like settings:set
    'multiwan:set': (partial) => {
      const p = partial && typeof partial === 'object' ? partial : {};
      const cur = normalizeMultiWan(getSettings().multiWan);
      const multiWan = normalizeMultiWan(Object.assign({}, cur, p, { split: Object.assign({}, cur.split, p.split && typeof p.split === 'object' ? p.split : {}) }));
      const next = Object.assign({}, getSettings(), { multiWan });
      store.set('settings', next);
      return { settings: Object.assign({}, next, ROUTER_FORCED), multiWan, pendingReconnect: pendingKeys() };
    },
    // [linkId] → [speed test result], in that order: one internet after another, through the selected config
    'multiwan:test': async (ids) => {
      const want = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean).map(String))];
      const s = getSettings();
      const links = mergeLinks(await listNetLinks({ fresh: false }), normalizeMultiWan(s.multiWan));
      const { server, chain } = resolveTarget(store.get('activeServerId', null) || store.get('selectedServerId', null) || store.get('lastServerId', null));
      const target = chain && chain.length >= 2 ? chain : server;
      const byId = {};
      const runnable = [];
      for (const id of want) {
        const link = links.find((l) => l.id === id);
        const blank = { id, ok: false, rttMs: null, downMbps: null, upMbps: null };
        if (!link) byId[id] = Object.assign(blank, { code: 'unknown', error: 'no such internet' });
        else if (!link.present) byId[id] = Object.assign(blank, { code: 'absent', error: 'not connected now' });
        else if (!target) byId[id] = Object.assign(blank, { code: 'noServer', error: 'select a server first' });
        else runnable.push(link);
      }
      if (runnable.length) {
        const engine = testEngineFor(chooseEngine(Array.isArray(target) ? { mode: 'chain', chain: target } : { mode: 'single', server: target }, s.defaultEngine));
        let res;
        try {
          // the throwaway core the pings use: its version adaptation, and on a router the orphan sweep knows it
          res = await testLinks({ links: runnable, server: target, buildTestConfig, startTest: (cfg) => xray.startTest(cfg, engine), dataDir });
        } catch (err) { res = runnable.map((l) => ({ id: l.id, ok: false, error: (err && err.message) || String(err) })); }
        const tests = Object.assign({}, store.get('multiWanTests', {}));
        for (const l of runnable) {
          const got = (Array.isArray(res) ? res : []).find((x) => x && x.id === l.id) || { error: 'no result' };
          byId[l.id] = tests[l.id] = Object.assign({ id: l.id, ok: false, rttMs: null, downMbps: null, upMbps: null }, got, { id: l.id, at: clock() });
        }
        store.set('multiWanTests', tests);
      }
      return want.map((id) => byId[id]);
    },
    // users and devices — lanusers:get / config / user / device (src/modules/lanUsers/ipc.js)
    ...lanUsers.handlers,

    // The tunnel's live connections by program (connectionsWatch.js) — the same two channels and
    // shapes as main.js. A headless desktop's sing-box TUN answers them; a router says `router`.
    'conns:get': () => connsWatch.read(),
    'conns:close': (id) => connsWatch.close(id),

    'ping:tcp': async (id) => {
      const { server } = resolveTarget(id);
      if (!server) return { ok: false, error: 'not found' };
      if (isGroupRecord(server)) return { ok: false, na: true, error: 'a group has no one address to knock on' };
      if (udpOnly(server)) return { ok: false, na: true, error: 'UDP only — no TCP port to ping' };
      return tcpPing(server.address, server.port);
    },
    'ping:real': async (id) => {
      const { server, chain } = resolveTarget(id);
      if (!server) return { ok: false, error: 'not found' };
      if (!xray.binExists()) return { ok: false, error: 'xray binary missing' };
      let test;
      try {
        const port = await getFreePort();
        const t = latencyTest(chain && chain.length >= 2 ? chain : server, port, latencyOpts());
        test = await xray.startTest(t.config, t.engine);
        return await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/' });
      } catch (err) { return { ok: false, error: err.message }; }
      finally { if (test) test.cleanup(); }
    },
    'ping:upload': async (id) => {
      const { server, chain } = resolveTarget(id);
      if (!server) return { ok: false, error: 'not found' };
      if (!xray.binExists()) return { ok: false, error: 'xray binary missing' };
      let test;
      try {
        const port = await getFreePort();
        const t = latencyTest(chain && chain.length >= 2 ? chain : server, port, latencyOpts());
        test = await xray.startTest(t.config, t.engine);
        return await uploadThroughProxy(port, {});
      } catch (err) { return { ok: false, error: err.message }; }
      finally { if (test) test.cleanup(); }
    },
    'ping:realMany': async (ids) => {
      const out = {};
      const list = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))];
      if (!xray.binExists()) { for (const id of list) out[id] = { ok: false, error: 'xray binary missing' }; return out; }
      const byEngine = new Map();
      const alone = [];   // measured on a core of their own (latencyTest: sing-box)
      const opts = latencyOpts();
      for (const id of list) {
        const { server, chain } = resolveTarget(id);
        if (!server) { out[id] = { ok: false, error: 'not found' }; continue; }
        const isChain = chain && chain.length >= 2;
        const plan = isChain ? { mode: 'chain', chain } : { mode: 'single', server };
        if (!isChain && testsAlone(server, opts)) { alone.push({ id, target: server }); continue; }
        const eng = testEngineFor(chooseEngine(plan, getSettings().defaultEngine));
        if (!byEngine.has(eng)) byEngine.set(eng, []);
        byEngine.get(eng).push({ id, target: isChain ? chain : server });
      }
      const limit = pLimit(REAL_PARALLEL);
      await Promise.all(alone.map(a => limit(async () => {
        let test = null;
        try {
          const port = await getFreePort();
          const t = latencyTest(a.target, port, opts);
          test = await xray.startTest(t.config, t.engine);
          out[a.id] = await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/' });
        } catch (err) { out[a.id] = { ok: false, error: err.message }; }
        finally { if (test) test.cleanup(); }
      })));
      for (const [eng, targets] of byEngine) {
        for (let i = 0; i < targets.length; i += REAL_BATCH) {
          const batch = targets.slice(i, i + REAL_BATCH);
          let test = null;
          try {
            const ports = await getFreePorts(batch.length);
            test = await xray.startTest(buildMultiTestConfig(batch.map(b => b.target), ports, { cutHello: testsCutHello() }), eng);
            await Promise.all(batch.map((b, k) => limit(async () => {
              out[b.id] = await httpThroughProxy(ports[k], { host: 'cp.cloudflare.com', port: 80, path: '/' });
            })));
          } catch (err) {
            for (const b of batch) if (!out[b.id]) out[b.id] = { ok: false, error: err.message };
          } finally { if (test) test.cleanup(); }
        }
      }
      return out;
    },
    'ip:check': async (viaProxy) => { if (viaProxy) { const s = getSettings(); return ipInfo(s.socksPort); } return ipInfo(null); },

    'assets:status': () => assetStatus(),
    'assets:download': async (component) => {
      try {
        const res = await downloader.download(component);
        // a core (sing-box too: its version is shown beside it now) — see afterCoreChanged
        if (CORE_IDS.includes(component)) afterCoreChanged(component);
        return { ok: true, files: res.files, assets: assetStatus(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable(), xrayReady: xray.binExists() };
      } catch (err) {
        send('log', { line: 'Download failed (' + component + '): ' + err.message, level: 'error' });
        // coreBusy: a version install holds this core (Downloader.holdCore) — the page words it
        return { ok: false, error: err.message, coreBusy: err.code === 'ECOREBUSY', assets: assetStatus() };
      }
    },
    // a core's releases for the picker, and one installed by its tag (refused while connected or connecting)
    'cores:versions': (arg) => coreVersions.versions(arg),
    'cores:install': (arg) => coreVersions.install(arg),
    'assets:remove': async () => {
      if (xray.running || (tun && tun.active)) return { ok: false, error: 'disconnect first', assets: assetStatus() };
      const names = downloadedFileNames();
      const removed = [];
      for (const n of names) { const p = path.join(userBinDir, n); try { if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); removed.push(n); } } catch {} }
      xray.binPath = store.get('xrayPath', null); xray.forgetVersions();
      return { ok: true, removed, assets: assetStatus(), xrayReady: xray.binExists(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable() };
    },

    'xray:version': async (engineId) => { try { return { ok: true, version: await xray.version(engineId || 'xray') }; } catch (e) { return { ok: false, error: e.message }; } },
    'xray:locate': () => ({ ok: false, error: 'not available in server mode' }),
    'app:checkUpdate': () => ({ ok: false, current: appVersion, error: 'update check is desktop-only' }),
    'app:downloadUpdate': () => ({ ok: false, error: 'update download is desktop-only' }),

    'proc:list': async () => { try { return { ok: true, processes: await listProcesses() }; } catch (e) { return { ok: false, error: e.message, processes: [] }; } },
    'proc:clearCache': () => { store.set('procIpCache', {}); return { ok: true }; },

    'net:lanInfo': () => { const s = getSettings(); return { ip: lanIp(), all: lanCandidates(), socksPort: s.socksPort, httpPort: s.httpPort }; },
    // OpenWrt: the devices behind the router (DHCP leases + neighbour table) — the exclusion list's source
    'net:lanDevices': async () => {
      if (!OPENWRT) return [];
      const lanIf = await lanInterface(lanRun);
      return lanDevices({ run: lanRun, lanIf });
    },
    // Deliberately a no-op — do NOT mirror main.js's netWatcher.poke() here.
    //
    // On the desktop the renderer runs on the same machine as the tunnel, so the
    // browser's 'online' event genuinely means "this machine's network came
    // back". Headless, the renderer runs in the OPERATOR'S browser and the tunnel
    // runs on the VPS: the event says the operator's laptop woke up, switched
    // Wi-Fi or had its lid closed — nothing whatsoever about the server's
    // network. Poking the watcher would tear the VPS tunnel down and rebuild it
    // every time the operator opens their laptop.
    //
    // The server's own network changes are still caught: netWatcher polls
    // os.networkInterfaces() on the VPS, which is the only trustworthy source
    // here. The handler is kept (rather than deleted) so web-api.js can go on
    // mirroring the preload API one-to-one and the shared renderer needs no
    // feature detection.
    'net:online': () => {},
    'killswitch:disarm': () => ({ ok: true }),
    // the same leak-free rebuild the network-change recovery uses
    'vpn:reconnect': async () => {
      const id = store.get('activeServerId', null);
      if (!id) return { ok: false, error: 'not connected' };
      // Off a router, a give-up (reconnect-failed: the intent stands, no core
      // left) has nothing to rebuild around — reapplyConnection() answered
      // "not connected" to the banner's Retry. Built again instead, as the
      // desktop's Retry does (plan 01 A8), with a fresh crash history (the
      // desktop's full drop budget). A router hands that case to its recovery
      // (reapplyByHand → handToRecovery), as before.
      if (!OPENWRT && !(xray && xray.running)) {
        endPendingRecovery();
        policy.forget();
        try { return await doConnect(id, { cause: 'user' }); } catch (e) {
          // 'connecting' already went out: every client hears how it ended (main.js says it too)
          send('status', { state: 'error', message: e.message, serverId: id, cause: 'user' });
          return { ok: false, error: e.message };
        }
      }
      try { return await reapplyByHand(); } catch (e) { return { ok: false, error: e.message }; }
    },
    // The banner's way out after a give-up with the guard held — never under a
    // live tunnel or beside a connect (releaseGuardOnRequest; plan 01 A9)
    'guard:release': () => releaseGuardOnRequest(),
    'killswitch:status': () => ({ engaged: false }),
    // the remote control's destinations (feat/remote calls setRemoteBypass in
    // process; the QEMU smoke and any token holder reach it here)
    'remote:bypass': async (arg) => {
      const a = arg && typeof arg === 'object' ? arg : {};
      await setRemoteBypass(a.owner, a);
      return Object.assign({ ok: true }, remoteBypassByOwner.get(a.owner));
    },
    'usage:get': () => ({ totals: usage ? usage.totals : {}, grand: grandTotal(usage ? usage.totals : {}) }),
    // Forget a lifetime total — one config, or all of them. Written through at
    // once: an absence the next flush might not reach comes back at launch.
    'usage:clear': (id) => {
      if (usage && usage.clear(id == null ? null : String(id))) {
        usageStore.set('totals', usage.totals);
        usage.markSaved();
        send('usage', { totals: usage.totals });
      }
      return { ok: true, totals: usage ? usage.totals : {} };
    },

    // Backup and restore — see backup.js; the same merge-by-id the desktop does.
    'backup:export': () => JSON.stringify(exportBundle({
      version: appVersion,
      store: { servers: store.get('servers', []), subscriptions: store.get('subscriptions', []), chains: getChains(), pool: getPool(), routingProfiles: getRoutingProfiles(), groups: getGroups(), settings: getSettings(), lanUsers: store.get('lanUsers', undefined) },
      usage: usage ? usage.totals : {},
      flavor: OPENWRT ? 'openwrt' : null   // a router's own backup brings its router-only settings back (backup:import)
    }), null, 2),
    'backup:import': (text) => {
      let bundle;
      try { bundle = JSON.parse(String(text || '')); } catch { return { ok: false, error: 'not JSON' }; }
      let r;
      try {
        r = importBundle(bundle, {
          servers: store.get('servers', []), subscriptions: store.get('subscriptions', []),
          chains: getChains(), pool: getPool(), routingProfiles: getRoutingProfiles(), groups: getGroups(), settings: getSettings(), usage: usage ? usage.totals : {},
          lanUsers: store.get('lanUsers', undefined)
        // the keep list is for a backup made elsewhere (a desktop's, or one
        // from before the mark): the router's own, restored after a reset or
        // a re-flash, is exactly what should bring its kill switch back
        }, { keep: OPENWRT && !(bundle && bundle.flavor === 'openwrt') ? ROUTER_KEEPS_ON_IMPORT : [] });
      } catch (err) { return { ok: false, error: err.message }; }
      store.assign({ servers: r.next.servers.map(migrateStoredServer), subscriptions: r.next.subscriptions, chains: r.next.chains, pool: r.next.pool, routingProfiles: r.next.routingProfiles, groups: r.next.groups, settings: r.next.settings });
      if (r.next.lanUsers) store.set('lanUsers', r.next.lanUsers);   // users and devices, when the backup had them (backup.js)
      installModulesInUse();   // what the backup brought in shows (modules.js)
      if (usage) { usage.totals = r.next.usage; usage.dirty = true; usageStore.set('totals', usage.totals); usage.markSaved(); }
      send('log', { line: `Backup restored: ${r.added.servers} servers, ${r.added.subscriptions} subscriptions, ${r.added.chains} chains, ${r.added.pool} pool entries, ${r.added.routingProfiles} routing profiles, ${r.added.groups} groups added`, level: 'info' });
      // `kept`: the router-only keys the backup wanted changed — for the renderer's own words
      if (r.kept.length) send('log', { line: 'Backup restored on a router: desktop-only settings were kept as the router needs them (TUN, system proxy, per-app routing, leak guard, connect at start, QUIC refusal, kill switch)', level: 'warn' });
      return { ok: true, added: r.added, kept: r.kept };
    },

    // desktop-only / no-op in server mode
    'app:relaunchAdmin': () => ({ ok: false, error: 'not applicable on a server' }),
    'open:dataDir': () => dataDir,
    'open:external': () => {},
    'win:minimize': () => {}, 'win:maximize': () => {}, 'win:hide': () => {}, 'win:close': () => {},
    // The headless service's quit is an orderly EXIT, for procd to restart
    // (S5): it used to take the gateway down and leave node running with
    // isQuitting set — no recovery, no boot connect — until a restart by hand.
    // Answered first, exited a moment later so the reply gets out.
    'app:quit': async () => {
      await shutdown();
      const t = setTimeout(() => exitProcess(0), 200);
      if (t.unref) t.unref();
      return { ok: true, exiting: true };
    }
  };

  async function invoke(channel, arg) {
    const h = handlers[channel];
    if (!h) throw new Error('unknown channel: ' + channel);
    return await h(arg);
  }

  /**
   * Do two connect ids name the same thing? A plain `__advanced__` (an old boot
   * intent) and `__advanced__:<id>` (what LuCI lists for it) are the same profile.
   */
  function sameTarget(a, b) {
    if (a === b) return true;
    if (!isAdvancedSelection(a) || !isAdvancedSelection(b)) return false;
    const profiles = getRoutingProfiles();
    const p = profileIdOf(a, profiles);
    return !!p && p === profileIdOf(b, profiles);
  }

  /** Connected to exactly `id`, core running, gateway up, nothing rebuilding or in flight: a Connect has nothing to do. */
  function alreadyUp(id) {
    return !!id && sameTarget(id, store.get('activeServerId', null)) && !!(xray && xray.running) && !!(tun && tun.active)
      && !recovering && !recoverTimer && !connectsInFlight.size && conn.state === 'connected'
      && !pendingKeys().length;   // settings waiting for a reconnect: that is what the Connect is for (review M5)
  }

  /* ----------------------------- destinations that never ride the tunnel (A10) ----------------------------- */
  // The remote control's destinations (spec R8/C2), per owner — the relay
  // agent, cloudflared — with the union applied: while the gateway is up one
  // `ip rule … pref 8997 to <cidr> lookup main` per cidr (TunOpenwrt.setBypass:
  // live, swept with the gateway's own rules). Node cannot mark its own
  // sockets, so the router's own dials are kept off the tunnel by destination.
  // No xray routing rule for them (review I4): the ip rules already take every
  // socket of the router's out of the tunnel, and an xray rule would have sent
  // the agent's one deliberate dial THROUGH the tunnel (the SOCKS fallback, R9)
  // direct — the path that was blocked. The hosts are kept for the record and
  // the facade. The kill switch never touches any of this: it filters
  // forwarded traffic, not OUTPUT.
  const remoteBypassByOwner = new Map();
  const REMOTE_OWNERS = ['relay', 'cloudflared'];
  function remoteBypass() {
    const hosts = [];
    const cidrs = [];
    for (const list of remoteBypassByOwner.values()) {
      for (const h of list.hosts) if (!hosts.includes(h)) hosts.push(h);
      for (const c of list.cidrs) if (!cidrs.includes(c)) cidrs.push(c);
    }
    return { hosts, cidrs };
  }
  async function setRemoteBypass(owner, list) {
    if (!REMOTE_OWNERS.includes(owner)) throw new Error(`setRemoteBypass: unknown owner "${owner}" (${REMOTE_OWNERS.join(' | ')})`);
    const l = list && typeof list === 'object' ? list : {};
    const hosts = [...new Set((Array.isArray(l.hosts) ? l.hosts : []).map(h => String(h == null ? '' : h).trim().toLowerCase()).filter(h => /^[a-z0-9][a-z0-9.-]*$/.test(h)))];
    const cidrs = normalizeCidrs(Array.isArray(l.cidrs) ? l.cidrs : []);
    remoteBypassByOwner.set(owner, { hosts, cidrs });
    if (tun && tun.active && typeof tun.setBypass === 'function') await tun.setBypass(remoteBypass().cidrs);
  }
  /**
   * The in-country resolvers the running config dials direct — else the plain
   * addresses of the setting. Since v1.16.1 (field report D3) they are no
   * longer route-excluded on a router: a LAN device's query to them, and
   * dnsmasq's upstream, ride the tunnel. The router's own control path still
   * reaches them by the WAN: this process's UDP 53 by a rule of its own
   * (TunOpenwrt.layOwnDirect — the relay agent's lookup), and a dnsmasq
   * drop-in by binding its server line to directDevice() (cloudflared's edge
   * discovery: `server=/…/<resolver>@<device>`). In global mode the config
   * dials none: this is then the setting, and no rule is laid for it.
   */
  function directResolvers() {
    if (liveDiagnostics && liveDiagnostics.config) {
      const live = resolverBypassIpsOf(liveDiagnostics.config);
      if (live.length) return live;
    }
    return (getSettings().dnsDirect || []).map(x => String(x == null ? '' : x).trim()).filter(x => tcpNet.isIP(x));
  }
  /**
   * The router's WAN device, for what must leave by it whatever the tunnel
   * does — a dnsmasq server line bound to it (SO_BINDTODEVICE) skips table
   * 2022 the way the core's bound `direct` dials do. The live connection's
   * binding when there is one; else the main table's default route with the
   * lowest metric (/proc/net/route: the main table only — sing-box's routes
   * live in 2022), never our own tunnel; null when there is none (no WAN yet).
   */
  function directDevice() {
    if (!OPENWRT) return null;
    if (liveDirectInterface) return liveDirectInterface;
    let text = '';
    try { text = String(readProc('/proc/net/route')); } catch { return null; }
    let best = null;
    for (const line of text.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 8 || f[1] !== '00000000' || f[7] !== '00000000') continue;   // a default route
      if (!(parseInt(f[3], 16) & 1) || isOwnTunInterface(f[0])) continue;            // up, and not ours
      const metric = parseInt(f[6], 10) || 0;
      if (!best || metric < best.metric) best = { dev: f[0], metric };
    }
    return best ? best.dev : null;
  }

  /* ----------------------------- what the LuCI facade reads (luciApi.js) ----------------------------- */

  /** The live core's counters, zero when nothing runs: { up, down, upRate, downRate } (bytes, bytes/s). */
  function traffic() {
    const s = (xray && xray.running && lastStats) || null;
    return { up: s ? s.totalUp || 0 : 0, down: s ? s.totalDown || 0 : 0, upRate: s ? s.upSpeed || 0 : 0, downRate: s ? s.downSpeed || 0 : 0 };
  }

  /** Every connectable config, grouped the way the web UI's picker groups them. */
  function configsForLuci() {
    const servers = store.get('servers', []);
    const subs = store.get('subscriptions', []);
    const item = (sv) => ({ id: sv.id, name: sv.name || sv.address || sv.id, proto: sv.protocol || 'unknown' });
    const groups = [];
    for (const sub of subs) {
      groups.push({ id: 'sub:' + sub.id, name: sub.name || sub.url || sub.id, kind: 'subscription', items: servers.filter(sv => sv.subId === sub.id).map(item) });
    }
    const subIds = new Set(subs.map(x => x.id));
    const manual = servers.filter(sv => !sv.subId || !subIds.has(sv.subId)).map(item);
    if (manual.length || !groups.length) groups.push({ id: 'manual', name: 'Manual', kind: 'manual', items: manual });
    const byId = {};
    for (const sv of servers) byId[sv.id] = sv;
    // a chain is connectable with two members that still exist
    const chains = getChains().filter(c => (c.members || []).filter(id => byId[id]).length >= 2).map(c => ({ id: c.id, name: c.name || 'Chain', proto: 'chain' }));
    if (chains.length) groups.push({ id: 'chains', name: 'Chains', kind: 'chains', items: chains });
    const pool = getPool().filter(e => e.enabled && e.socksPort);
    if (pool.length) groups.push({ id: 'pools', name: 'Proxy pool', kind: 'pools', items: [{ id: '__pool__', name: `Proxy pool (${pool.length})`, proto: 'pool' }] });
    // one item per routing profile that has rules or a default (routingProfiles.js)
    const s = getSettings();
    const profiles = getRoutingProfiles();
    const routing = profiles.filter(p => (p.rules || []).length || p.def)
      .map(p => ({ id: selectionIdOf(p.id), name: p.name || 'Advanced routing', proto: 'advanced' }));
    if (s.advancedRouting && routing.length) groups.push({ id: 'routing', name: 'Advanced routing', kind: 'routing', items: routing });
    // a plain `__advanced__` (an older selection, the boot intent) is the first profile's item
    const first = profiles[0] ? selectionIdOf(profiles[0].id) : null;
    const listed = (id) => (id === '__advanced__' && first ? first : id);
    return { selectedId: listed(store.get('selectedServerId', null)), activeId: listed(store.get('activeServerId', null)), groups };
  }

  /** The four router settings LuCI edits. */
  function settingsForLuci() {
    const s = getSettings();
    return { autoConnect: !!s.autoConnect, killSwitch: !!s.killSwitch, lanBlockQuic: !!s.lanBlockQuic, lanBypassMacs: validMacs(s.lanBypassMacs) };
  }
  /** …written the way settings:set writes them (validated and applied live by it); the facade validated the values. */
  async function setSettingsForLuci(partial) {
    const allowed = {};
    for (const k of ['autoConnect', 'killSwitch', 'lanBlockQuic']) if (typeof partial[k] === 'boolean') allowed[k] = partial[k];
    if (Array.isArray(partial.lanBypassMacs)) allowed.lanBypassMacs = validMacs(partial.lanBypassMacs);
    if (Object.keys(allowed).length) await handlers['settings:set'](allowed);
    return settingsForLuci();
  }

  /** The devices behind the router with their "bypass" tick; an excluded device not on the LAN right now still shows. */
  async function devices() {
    const list = OPENWRT ? await handlers['net:lanDevices']() : [];
    const bypass = new Set(validMacs(getSettings().lanBypassMacs));
    const out = list.map(d => ({ mac: d.mac, ip: d.ip || '', name: d.name || '', online: !!d.online, bypass: bypass.has(d.mac) }));
    for (const mac of bypass) if (!out.some(d => d.mac === mac)) out.push({ mac, ip: '', name: '', online: false, bypass: true });
    return out;
  }

  const logTail = (n) => ring.tail(n);

  /** The secrets no diagnostics text may carry: the UI token, the remote control's device / tunnel tokens. */
  function secrets() {
    const out = new Set();
    try { const t = fs.readFileSync(path.join(dataDir, 'token'), 'utf8').trim(); if (t) out.add(t); } catch { /* no token file (a loopback bind) */ }
    const walk = (v, depth = 0) => {
      if (!v || typeof v !== 'object' || depth > 3) return;
      for (const [k, x] of Object.entries(v)) {
        if (/token|password|secret/i.test(k) && typeof x === 'string' && x.length >= 6) out.add(x);
        else if (x && typeof x === 'object') walk(x, depth + 1);
      }
    };
    walk(store.get('remote', null));
    walk((store.get('settings', null) || {}).remote);
    // feat/remote keeps its settings (the device token, the tunnel token) in <dataDir>/remote.json
    try { walk(JSON.parse(fs.readFileSync(path.join(dataDir, 'remote.json'), 'utf8'))); } catch { /* none, or not JSON */ }
    return [...out];
  }
  function redact(text) {
    let t = text;
    for (const sec of secrets()) t = t.split(sec).join('[redacted]');
    return t.replace(/([?&]token=)[^&\s"']+/g, '$1[redacted]');
  }

  /** One text for "Copy diagnostics": status, versions, memory, the rules, the last 300 lines — no secrets. */
  async function diagnostics() {
    const s = getSettings();
    const lines = [];
    lines.push(`IRNetFree ${appVersion} — node ${process.version} ${process.platform}/${process.arch}, ${OPENWRT ? 'openwrt' : 'headless'}, service up ${Math.round(process.uptime())}s, ${new Date().toISOString()}`);
    lines.push('status: ' + JSON.stringify(connSnapshot()));
    lines.push('settings: ' + JSON.stringify({
      tunMode: !!s.tunMode, routingMode: s.routingMode, advancedRouting: !!s.advancedRouting, defaultEngine: s.defaultEngine, ipv6: !!s.ipv6, logLevel: s.logLevel,
      autoConnect: !!s.autoConnect, killSwitch: !!s.killSwitch, lanBlockQuic: !!s.lanBlockQuic, lanBypassMacs: validMacs(s.lanBypassMacs).length
    }));
    lines.push('store: ' + JSON.stringify({
      servers: store.get('servers', []).length, subscriptions: store.get('subscriptions', []).length, chains: getChains().length,
      connectIntent: store.get('connectIntent', null), activeServerId: store.get('activeServerId', null), selectedServerId: store.get('selectedServerId', null)
    }));
    const versions = {};
    const installed = assetStatus();
    for (const id of ['xray', 'xray-pattn', 'sing-box']) {
      if (!installed[id]) continue;
      try { versions[id] = await Promise.race([xray.version(id), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000).unref())]); }
      catch (e) { versions[id] = 'error: ' + ((e && e.message) || e); }
    }
    lines.push('cores: ' + JSON.stringify(versions));
    const m = memInfo();
    if (m.memAvailableKb != null) lines.push(`MemAvailable: ${m.memAvailableKb} kB`);
    if (Object.keys(m.rss).length) lines.push('RSS: ' + Object.entries(m.rss).map(([k, v]) => `${k}=${v} kB`).join(', '));
    if (OPENWRT) { const of = openFilesText(); if (of) lines.push(`open files (in use/Max open files): ${of}`); }
    lines.push(`gateway: ${tun && tun.active ? 'up' : 'down'}, core: ${xray && xray.running ? 'running' : 'stopped'}, kill switch: ${JSON.stringify(killSwitchState())}`);
    if (OPENWRT) {
      try { lines.push('ip rule:', String(await lanRun('ip', ['rule', 'show'])).trim()); }
      catch (e) { lines.push('ip rule: unavailable (' + ((e && e.message) || e) + ')'); }
    }
    lines.push('--- log (last 300 lines) ---');
    lines.push(...ring.tail(300));
    return { text: redact(lines.join('\n')) };
  }

  /** HTTP 204 through the tunnel (the local SOCKS inbound), 5 s: { ok, ms } or { ok: false, error }. */
  async function testThroughTunnel() {
    if (!(xray && xray.running) || !store.get('activeServerId', null)) return { ok: false, error: 'not connected' };
    const r = await httpThroughProxy(getSettings().socksPort, { host: 'cp.cloudflare.com', port: 80, path: '/generate_204', timeout: 5000 });
    return r && r.ok ? { ok: true, ms: r.ms } : { ok: false, error: (r && (r.error || (r.status ? 'HTTP ' + r.status : null))) || 'no answer' };
  }

  /** The actions LuCI starts; each is the same RPC the web UI uses. */
  const actions = {
    connect: (id) => { setSelection(id); return Promise.resolve().then(() => handlers.connect(id)); },
    select: (id) => setSelection(id),
    disconnect: () => Promise.resolve().then(() => handlers.disconnect()),
    reconnect: () => Promise.resolve().then(() => handlers['vpn:reconnect']()),
    subsUpdate: () => Promise.resolve().then(() => handlers['subs:refreshAll']())
  };
  const log = (line, level) => send('log', { line, level: level || 'info' });

  function onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); }

  async function shutdown() {
    if (isQuitting) return; isQuitting = true;
    userDisconnecting = true;
    // A connect or a recovery still in flight stops speaking for the service
    // from this line on, as at a disconnect (doDisconnect): past the stops
    // below it went on — an attempt failed on the core stopped here, waited
    // its backoff and connected again, after the shutdown: "connected" with a
    // core and a gateway up, and a watcher keeping alive a process that was
    // told to go (KI-045). disconnectGen with it: an overtaken connect that
    // started its core after the stop below ends that core itself (giveWay).
    // The intent is NOT touched — activeServerId / connectIntent are what the
    // next start resumes — so, unlike after a disconnect, the recovery's
    // "is there still an intent" gates stay open: they read isQuitting.
    connGen++;
    disconnectGen = connGen;
    recoverGen++;
    if (ksTimer) clearInterval(ksTimer);
    // A rebuild's own block has no boot snippet and nobody left to lift it: it
    // goes with the service (the switch's own stays: the boot script replays it).
    if (OPENWRT && ksTransient) { ksTransient = false; await syncKillSwitch('shutdown'); }
    try { store.flush(); } catch {}   // whatever setLazy() still holds
    try { assetUpdater.stop(); } catch {}
    try { stopNetWatcher(); } catch {}
    try { stopTunnelWatch(); } catch {}
    try { if (stats) stats.stop(); } catch {}
    try { flushMultiWan(); } catch {}   // first: the totals' own write below carries it
    // …and the traffic by site, as the desktop's quit does: the router saves it
    // every 30 minutes, so a restart or a reboot lost up to that much (TWIN-11)
    try { if (siteUsage) siteUsage.flush(); } catch {}
    try { if (usage) { usage.tick(null); usageStore.set('totals', usage.totals); usage.markSaved(); } } catch {}
    if (process.platform === 'darwin') {
      try { await stopAllTuns(); await releaseGuardChecked(leakGuard); }
      catch { send('log', { line: 'Network cleanup pending; recovery retained for next launch', level: 'error' }); }
    } else {
      try { if (leakGuard) await leakGuard.release(); } catch {}
      await stopAllTuns();
    }
    try { await setProxy(false, {}); } catch {}
    try { if (xray) await xray.stop(); } catch {}
  }

  // kick off auto-update if enabled
  const st = getSettings();
  if (st.autoUpdateSubs) subs.startAuto(st.autoUpdateInterval);

  // Connect on launch — the headless server's main use: to what the last run
  // was connected to (bootIntent, read before the stale id was cleared), else
  // the last connection made. On a router: exactly its connectIntent and
  // nothing else — the connection stays the way the user left it, so after a
  // disconnect by hand it stays disconnected. Any target a connect takes — a
  // server, a chain, advanced routing, the pool — as long as it can still be
  // built; one that cannot is said, not silently skipped. A failure is a log
  // line, the process stays up.
  //
  // On a router the service starts with the boot (procd START=95) — usually
  // before the WAN has an address, and with the clock not yet set (a TLS
  // handshake fails until NTP runs), and the ISP's modem may take longer
  // still after a power cut. One attempt would fail every boot, and a router
  // has nobody to press a button, so there it retries for as long as it
  // takes: every 15s for the first five minutes, then every minute. A connect
  // made by hand, or a disconnect, ends the retries.
  const AUTO_RETRY = OPENWRT
    ? { tries: Infinity, everyMs: T.bootEveryMs, slowAfter: T.bootSlowAfter, slowMs: T.bootSlowMs }
    : { tries: 1, everyMs: 0, slowAfter: Infinity, slowMs: 0 };
  // The boot connect's attempt in flight or waiting (0: none). While it is a
  // RETRY its statuses read "waiting for internet" (B3): the first attempt is
  // a plain connect, every one after it says what it is — the WAN, the modem
  // or the clock not there yet — instead of flipping connecting↔error.
  let bootAttempt = 0;
  function autoConnectAtLaunch(attempt = 1) {
    bootAttempt = 0;
    if (bootCancelled || isQuitting) return;                         // done by hand meanwhile, or going away
    if (store.get('activeServerId', null)) return;                   // connected meanwhile
    const target = OPENWRT ? store.get('connectIntent', null) : (bootIntent || store.get('lastServerId', null));
    if (!target) return;
    try { buildPlan(target, getSettings()); } catch (e) {
      send('log', { line: `Auto-connect: the last connection (${target}) cannot be built any more — ${e.message}`, level: 'error' });
      return;
    }
    bootAttempt = attempt;
    doConnect(target, { cause: 'boot' }).then(() => { bootAttempt = 0; }, (e) => {
      bootAttempt = 0;
      if (bootCancelled || isQuitting) return;
      const more = attempt < AUTO_RETRY.tries;
      // Refused by the core (refusal(): a finalmask server with no Xray-PattN
      // on a feed core, a config it rejects, a plan it cannot build) — not the WAN,
      // the modem or the clock: "Waiting for internet…" every 15-60 s would
      // hide it (v1.16.1 re-review). Said as an error, tried again rarely.
      const refused = OPENWRT && !!(e && e.refused);
      const wait = refused ? T.refusedRetryMs : attempt >= AUTO_RETRY.slowAfter ? AUTO_RETRY.slowMs : AUTO_RETRY.everyMs;
      const of = Number.isFinite(AUTO_RETRY.tries) ? `/${AUTO_RETRY.tries}` : '';
      send('log', { line: `Auto-connect failed (${attempt}${of}): ${e.message}` + (more ? ` — retrying in ${inWords(wait)}` : ''), level: 'error' });
      if (!more) return;
      if (refused) {
        send('status', { state: 'error', message: e.message, serverId: target, cause: 'boot' });
        sayRefusedBlocking();
        // afresh then: a plain connect, not a "waiting" retry
        const t = setTimeout(() => autoConnectAtLaunch(1), wait);
        if (t.unref) t.unref();
        return;
      }
      // "waiting for internet", not an error, between the attempts (B3)
      send('status', { state: 'waiting', serverId: target, attempt, retryInMs: wait, reason: e.message, cause: 'boot' });
      const t = setTimeout(() => autoConnectAtLaunch(attempt + 1), wait);
      if (t.unref) t.unref();
    });
  }
  // (after the kill switch has been armed from the saved intent — ksReady — so the LAN is covered before the gateway is built)
  if (st.autoConnect) { const t = setTimeout(() => { ksReady.then(() => autoConnectAtLaunch()); }, T.bootDelayMs); if (t.unref) t.unref(); }

  return {
    invoke, onEvent, shutdown, dataDir, getSettings, assetStatus, version: appVersion,
    // the connection as one fact (S1), for server.js's events stream and the LuCI facade
    connSnapshot,
    // what the LuCI facade (luciApi.js) reads and starts
    memInfo, traffic, configsForLuci, settingsForLuci, setSettingsForLuci, devices, logTail, diagnostics, testThroughTunnel, actions, log,
    // the remote control's destinations that never ride the tunnel (feat/remote's agent and cloudflared)
    setRemoteBypass, remoteBypass, directResolvers, directDevice
  };
}

module.exports = { createService, DEFAULT_SETTINGS };
