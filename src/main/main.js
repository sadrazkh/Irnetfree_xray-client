'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, dialog, nativeTheme, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const { parseMany, parseLink, unreadLinkKeys, unreadText, makeWireguardServer, makeProxyServer, createServer, applyServerEdits, buildShareLink, migrateStoredServer, parseWireguardConf } = require('./parser');
const { buildConfig, buildTestConfig, buildMultiTestConfig, resolverBypassIpsOf, echResolverIpsOf, wgEndpointHosts, pinnedEntryIps, entryHosts, buildRawConfig, rawServerOf, rawModeNotes, entryAddressesOf, rawApplies, dialerTagsOf, unreadableRuleNote } = require('./configBuilder');
// Raw JSON mode (configBuilder.rawApplies): in proxy mode only — the desktop is no router.
const RAW_OPTS = { openwrt: false };
const { latencyTest, testsAlone, udpOnly } = require('./latencyTest');
const { adapterDnsServers, guardPeers } = require('./dnsBuilder');
const { buildSingboxConfig } = require('./singboxBuilder');
const { engineFormat } = require('./engines');
const { chooseEngine, testEngineFor, isSingboxOnly, singboxOnlyError } = require('./engineChoice');
const { spoofsSni, singboxSpoofs, spoofElevated, sniSpoofError } = require('./sniSpoof');
const { muxMode, muxCandidates, decideMux, probeMux, rememberVerdicts, markRecheck, muxFingerprint } = require('./mux');
const { resolveHost } = require('./trustedDns');
const { fetchLeafPin, pinTargets, directServers, staleCertPins, recheckDue, PinWatch } = require('./certPin');
const { assetStatus: scanAssets, downloadedFileNames } = require('./assets');
const { geoTokensOf, checkGeoTokens } = require('./geoCheck');
const { XrayManager, getFreePort, getFreePorts, portKeeper } = require('./xrayManager');
const { refusalOf } = require('./host/refusal');   // what a connect says when the core did not pass its config (both hosts)
const { routedWgResolvers } = require('./host/planInfo');   // the "managed DNS off" warning's resolvers (both hosts)
const { setSystemProxy, useProxyJournal, repairSystemProxy, restoreSystemProxySync } = require('./sysproxy');
const { tcpPing, httpThroughProxy, uploadThroughProxy, ipInfo, pLimit } = require('./netutils');
const { createRouteWatch, deadRouteNotice } = require('./routeWatch');
const { pathReadsHello, wouldCut } = require('./helloCut');
const { Store } = require('./store');
const { SubscriptionManager, serverIdentity } = require('./subscription');
const { PROTOCOL, parseDeepLink, linkFromArgv } = require('./deepLink');
const { TunManager, isOwnTunInterface, TUN_GW } = require('./tunManager');
const { TunSingbox, TUN_ADDR4, singboxVersionOf } = require('./tunSingbox');
const { NativeMacTun } = require('./nativeMacTun');
const { recoverMacNetwork } = require('./macRecovery');
const { collectDiagnostics } = require('./connectionDiagnostics');
const { stopTrackedTunnels, releaseGuardChecked, releaseStrandedGuard } = require('./tunnelCleanup');
const { stepTimer } = require('./stepTimer');   // the connect's and the disconnect's timings, at log level debug
const tunPlatform = require('./tunPlatform');
// the per-app split under the sing-box TUN (tunApps.js decides) and each listed
// app's own config as a loopback inbound of the core (tunAppTargets.js)
const appTargets = require('./tunAppTargets');
const { LeakGuard } = require('./leakGuard');
const { DnsGuardWatch } = require('./dnsGuardWatch');
const { StatsPoller, SilenceWatch, GroupHealthWatch, WgHopWatch } = require('./stats');
// a group's members leaving and rejoining the rotation (stats.js), said in the log
const groupHealth = new GroupHealthWatch();
// a WireGuard dropped by the config it goes through, named in the log (stats.js)
const wgHops = new WgHopWatch();
// a group's member that stays dead: out of the running config, tested by the app instead (groupEvict.js)
const { GroupEvictor } = require('./groupEvict');
const { applyLive } = require('./groupLive');
const groupEvict = new GroupEvictor();
let groupEvictAt = 0;
let groupEvictBusy = false;
let groupEvictWaitSaid = false;
// the running core's control API (groupLive.js): { port, engine }; null without a group
let liveApi = null;
const { UsageMeter, grandTotal, usageKeepIds } = require('./usage');
const { Downloader, downloadFile, fetchJSON } = require('./downloader');
const { pickUpdateAsset, parseSha256Sums, sha256File } = require('./appUpdate');
const { listProcesses, collectProcessIps, pruneProcCache, ProcWatcher } = require('./procRouter');
const { pendingReconnectKeys, snapshotApplied } = require('./settingsMeta');
const { migrateSettings } = require('./settingsMigrate');
// the extensions (installed or not, in use or not) — the renderer's own registry
const MODS = require('../renderer/modules');
const { migrateProfiles, mirrorToSettings, mirrorFromSettings, isAdvancedSelection, profileIdOf, resolveBaseTargets, advancedTargets, resolveProcessRules, liveRoutingOf, routingPendingKeys } = require('./routingProfiles');
const { NetWatcher, fingerprint } = require('./netWatcher');
const { createRebuildPolicy, POLICIES, STALLED } = require('./host/rebuildPolicy');   // how often a connection is rebuilt by itself (both hosts)
const { verifyTunnel, dohIpsOf, dialScope } = require('./host/reconnect');           // a hard reconnect's verify and its block's holes (both hosts)
const { KILL_RULE, KILL_RULES, ALL_RULES, V6_ALL, scopedBlock, addArgs, deleteArgs, showArgs } = require('./killSwitchWin');
const { isWebUrl, isAppPage } = require('./urlGuard');
const { runElevatedRelaunch } = require('./relaunch');
const { schtasksCreateArgs, schtasksDeleteArgs, schtasksQueryXmlArgs, taskExeFromXml, autostartStale, autostartExe, loginItemSettings, startsHidden } = require('./autostart');
const { sharedWgIdentities, localSubnets, lanOverlaps, targetNeeds, routeTargetName, noticeLine, noticeLevel, forWindow, needsTun } = require('./connectNotices');
const { trayGroups, trayStopItem } = require('./trayMenu');
const { exportBundle, importBundle } = require('./backup');
const { createRouteShareApi } = require('./routeShare');
const { AssetUpdater, cmpVersion } = require('./assetUpdater');
const { CORE_IDS, createCoreVersionsApi } = require('./coreVersions');
const { warpHandler } = require('./warp');
const { normalizeGroups, groupRecordsById, isGroupRecord, serversOf } = require('./groups');
// several internets used together: the settings' shape, the machine's internets, and each one's data cap
const { normalizeMultiWan } = require('./multiWan');
const netLinks = require('./netLinks');
const { createMultiWanQuota, mergeLinks } = require('./multiWanMeter');
const { dayText } = require('./jalali');
// users and devices on the LAN (module lanUsers): its channels, the build's input and its usage meter
const { registerLanUsers, lanCandidates: lanUsersCandidates } = require('../modules/lanUsers/ipc');
const { createHotspotWatch } = require('../modules/lanUsers/hotspot');
let lanUsers = null;
// the tunnel's live connections by program (the Logs page's Connections tab)
const { createConnectionsWatch } = require('./connectionsWatch');
const { createSiteUsage } = require('./siteUsage');
const https = require('https');

let mainWindow = null;
let tray = null;
let xray = null;
let store = null;
let subs = null;
let tun = null;
/**
 * Every TUN backend a connect has started. `tun` alone is not enough: a second
 * connect can replace it while the first is still inside start(), and the
 * tunnel that first call brings up would then hold the machine's default routes
 * with nothing left pointing at it. Disconnect, quit and the exit hook sweep
 * this set, so no tunnel can outlive the app.
 */
const startedTuns = new Set();
let leakGuard = null;
let dnsGuardWatch = null;
let stats = null;
// Lifetime traffic per config. Its own small file, not a key in store.json:
// a save rewrites the WHOLE store, and a user with a large subscription has
// hundreds of KB of servers in there — rewriting that every 30s for the life
// of a connection is a lot of disk for a counter.
let usage = null;
let usageStore = null;
let siteUsage = null;   // traffic by site (siteUsage.js), created with the IPC handlers
// What each internet carried this period, its data cap and the ones set aside
// for it (multiWanMeter.js) — fed by the same stats tick, saved in the same
// small file as `usage` under `multiWanUsage`.
let mwQuota = null;
// The running config's split list (config.multiWanSplit: an XHTTP outbound's
// upload and download links), kept beside stats.groupMap for the same reason:
// it is not enumerable, so the liveDiagnostics copy does not carry it.
let liveMwSplit = null;
// One poll of the core's counters a second while the numbers are on screen;
// one every five while the window is hidden or minimised. The poller keeps
// its baseline across the change (stats.retime), so speeds stay honest and the
// usage meter loses nothing — only 3,600 requests an hour nobody was reading.
const STATS_VISIBLE_MS = 1000, STATS_HIDDEN_MS = 5000;
function statsCadence() {
  const shown = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized();
  return shown ? STATS_VISIBLE_MS : STATS_HIDDEN_MS;
}
let lastUsageSend = 0;
let downloader = null;
let assetUpdater = null;   // the weekly geo/core refresh (assetUpdater.js)
let procWatcher = null;
let netWatcher = null;
const pinWatch = new PinWatch();   // the live plan's pinned servers, for the core's mismatch line
let recoverTimer = null;
let recovering = false;        // a network-change recovery is in flight
let recoverQueued = null;      // reason of a trigger that arrived during that recovery
let recoverGen = 0;            // bumped by doDisconnect(); an older recovery no longer owns `recovering`
let recoveryRun = null;        // the runRecovery() in flight, for a drop to wait on
// How often the connection is rebuilt by itself, and when that stops: the one
// policy both hosts use (host/rebuildPolicy.js), with the desktop's numbers —
// three drops in five minutes (core exit, TUN death, failed reload, a stall;
// see onConnectionDrop / dropBudget.js), the 2/5/15 s backoff, and at most one
// rebuild per ten minutes of a tunnel that is up and does not answer.
const drops = createRebuildPolicy(POLICIES.desktop);
const RECOVER_BACKOFF_MS = POLICIES.desktop.backoffMs;
// Bumped by every hardReconnect() and by doDisconnect(): an older hard
// reconnect that finds it moved no longer owns the block, the verify or the
// last word (see hardReconnect).
let hardGen = 0;
// The firewall block in place is a hard reconnect's own: armed for its
// rebuild, or kept after it failed (the owner's D3: it stays until the user
// acts). While it stands a failed connect does not give the leak guard back
// (releaseGuardAfterFailedConnect). Cleared by every disarm.
let hardBlock = false;
let hardBlockWarned = false;   // "could not be armed" said once while the kill-switch setting is off
// Bumped by doDisconnect() and by every doConnect(). doConnect awaits half a
// dozen times and the user can press the power button in any of those gaps: from
// that moment the older call no longer speaks for the app, so it must not emit a
// status or start a watcher. Comparing the token captured at entry against this
// is how it finds out (see doConnect).
let connGen = 0;
// connGen as the last disconnect left it. While the two are equal nothing has
// connected since, so a call that finds itself overtaken can tell a disconnect
// (a Cancel pressed while connecting: the machine must end up exactly as a
// disconnect leaves it) from a newer connect (which owns whatever it finds).
let disconnectGen = 0;
// A connect or a disconnect by hand: the connect-on-launch timer (ready-to-show)
// must not overtake it — set synchronously by each, as service.js's is.
let bootCancelled = false;
let userBinDir = null;
let isQuitting = false;
let xrayReloading = 0;       // > 0 while xray is restarted on purpose (a count: the sections that do it can overlap)
let userDisconnecting = false; // true during an intentional disconnect (kill switch ignores it)
// Snapshot of the settings the LIVE tunnel was actually built from (null when
// disconnected). Diffing it against the current settings is what tells the user
// "you changed this, but it won't take effect until you reconnect".
let appliedSettings = null;
// The saved servers the live connection dials, and whether one was edited
// since: the edit waits for a reconnect like a settings key (pendingKeys,
// 'servers'). The router's service does the same (field report fix 18).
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
// The per-app configs' loopback inbounds the LIVE tunnel routes apps to (the
// build's `appRoutes`, tunAppTargets.js); null when none. rebuildActiveConfig()
// keeps their ports — the running sing-box points at exactly those.
let liveAppRoutes = null;
let liveDiagnostics = null;
let macRepairPromise = Promise.resolve();
let macRepairError = null;
let networkRepairing = false;
// A disconnect whose teardown threw; network recovery may then run even though the core is still up.
let cleanupFailed = false;

// GitHub repo used for the in-app update check (see app:checkUpdate).
const GITHUB_REPO = 'sadrazkh/Irnetfree_xray-client';

const DEFAULT_SETTINGS = {
  // the 30000s, away from the 10808/10809/10085 every other Xray client takes
  // (v2rayN, v2rayNG, Nekoray…): two clients on one machine fought over them.
  // A store from before keeps its own choices — settingsMigrate.js moves only
  // the old defaults, once (`portsMoved`).
  socksPort: 30808,
  httpPort: 30809,
  allowLan: false,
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
  siteUsage: false,          // traffic by site (siteUsage.js): sniffs under the TUN and records, only when asked
  portsMoved: true,
  systemProxy: true,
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
  // …and the config each listed app rides (tunApps.js): { [app name]: target } —
  // '' the connection, 'direct', 'block', a server's or group's id, 'chain:<id>'.
  // An app it does not name does what its mode says (exclude: direct; only: the connection).
  tunAppTargets: {},
  autoUpdateSubs: true,
  autoUpdateInterval: 60,
  customRules: [],
  // advanced (graphical) routing — per-rule outbound selection
  advancedRouting: false,
  // apply routingMode (bypass Iran/China…) UNDER the advanced rules as well —
  // off keeps the old behaviour, where advanced routing ignored the mode
  advancedUseMode: false,
  routeRules: [],      // [{ id, type:'ip'|'domain'|'port'|'process', value, target }]
  routeDefault: '',    // fallback target (server id | 'chain' | 'direct' | 'block')
  // process routing: keep routes updated while connected (briefly reloads xray)
  procRouteWatch: false,
  // kill switch: block all internet if the VPN drops unexpectedly (Windows)
  killSwitch: false,
  // recover automatically when the machine's network changes (read live, so it
  // needs no reconnect to take effect)
  autoReconnectOnNetworkChange: true,
  // desktop notifications for drops, recoveries and the kill switch (read live)
  notifications: true,
  // start with the OS, hidden in the tray (a logon task on Windows — see
  // autostart.js) and connect to the last server on launch. Both off: each is
  // a persistent change the user makes on purpose.
  launchAtLogin: false,
  autoConnect: false,
  // OpenWrt gateway only (service.js); here so both DEFAULT_SETTINGS agree
  lanBypassMacs: [],
  lanBlockQuic: false,
  // weekly refresh of the downloaded files, never under a live tunnel:
  // 'off' | 'geo' (the data files only — the default: they cannot break a
  // working config) | 'all' (the installed cores too, when a release is newer)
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
  // (its data caps excepted — settingsMeta.js). The router's is the same.
  multiWan: {
    enabled: false,
    mode: 'balance',
    links: [],
    split: { up: '', down: '' }
  },
  // the extensions installed (src/renderer/modules.js): id → true. A new
  // store has none and is migrated already; a store from before gets what it
  // uses, once (migrateModulesStore). The router's is the same.
  modules: {},
  modulesMigrated: true,
  // mux on the servers' own outbounds (mux.js): 'auto' tests each ws /
  // httpupgrade server once and muxes it where it works, 'on' every such
  // server untested, 'off' never — the default: nothing changes unless the
  // user turns it on. Written into the config: a reconnect key.
  mux: 'off'
};

function dataDir() {
  const dir = path.join(app.getPath('userData'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Writable dir for downloaded/updated binaries (overrides bundled bin/). */
function userBin() {
  if (!userBinDir) {
    userBinDir = path.join(app.getPath('userData'), 'bin');
    fs.mkdirSync(userBinDir, { recursive: true });
  }
  return userBinDir;
}

function bundledBinDir() {
  const packaged = path.join(process.resourcesPath || '', 'bin');
  if (process.resourcesPath && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, '..', '..', 'bin');
}

/** Presence of each runtime component (checks writable + bundled dirs). */
function assetStatus() {
  const st = scanAssets([userBin(), bundledBinDir()]);
  // a user-located xray (store.xrayPath / XRAY_PATH) counts too
  if (xray) st.xray = st.xray || xray.binExists('xray');
  return st;
}

/**
 * What the users module's build input needs beside the settings
 * (src/modules/lanUsers/ipc.js forBuild): the routing profiles a user may ride
 * (routing 'profile:<id>'), and whether the geo files are there — buildActive's
 * own test, so a user's "Iranian sites direct" never names a geosite the core
 * cannot load.
 */
function lanUsersBuildInput() {
  const st = assetStatus();
  return { routingProfiles: getRoutingProfiles(), geo: !!(st.geoip && st.geosite) };
}

/**
 * The TUN layer for a connect: sing-box unless the user chose tun2socks or
 * sing-box (with wintun next to it, on Windows) is not installed — then
 * tun2socks, and the log says why. Built per connect (`tunBackend` is
 * reconnect-relevant) and kept on `tun` for stop / recovery / quit. The status
 * paths that only ask isAvailable() / isElevated() build a throwaway one with
 * `quiet`, so the fallback line is logged once per connect, not per poll.
 */
function makeTun(settings, { quiet = false } = {}) {
  let selected;
  const opts = { binDir: bundledBinDir(), extraDirs: [userBin()], onLog: (line, level) => send('log', { line, level }), lang: settings.lang, userData: app.getPath('userData'),
    onUnexpectedExit: () => {
      if (userDisconnecting || isQuitting || tun !== selected) return;
      // every platform now: the backends report a tunnel that died on its own
      send('log', { line: 'The tunnel exited unexpectedly; checking recovery', level: 'error' });
      onConnectionDrop('tunnel-exited').catch(e => send('log', { line: e.message, level: 'error' }));
    } };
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

// The last connection state told to the window: while it is 'connecting' the
// tray's Disconnect is the connect's Cancel (trayStopItem).
let lastStatus = 'disconnected';

// The connection as ONE fact, for app:init (the renderer seeds itself from it
// on every load — a reload while connected used to start on "disconnected"
// with no event ever coming to correct it). Mirrors service.js connSnapshot();
// the desktop has no boot retries, and `armed`/`blocking` is its Windows
// firewall block (killEngaged).
const conn = { state: 'disconnected', reason: null, attempt: 0, retryAt: null, since: null, serverId: null, label: null, engine: null, tun: false };
function noteStatus(p) {
  if (!p || !p.state) return;
  const one = (s) => String(s == null ? '' : s).replace(/\s*[\r\n]+\s*/g, ' | ').slice(0, 1000);
  switch (p.state) {
    case 'connecting':
      Object.assign(conn, { state: recovering ? 'reconnecting' : 'connecting', reason: null, attempt: recovering ? conn.attempt : 0, retryAt: null, since: null, serverId: p.serverId || conn.serverId, tun: false });
      break;
    case 'connected':
      Object.assign(conn, { state: 'connected', reason: null, attempt: 0, retryAt: null, since: Date.now(), serverId: p.serverId || null, label: p.label || null, engine: p.engine || null, tun: !!p.tun });
      break;
    case 'reconnecting':
      Object.assign(conn, { state: 'reconnecting', reason: p.reason == null ? null : one(p.reason), attempt: p.attempt || 0, retryAt: p.retryInMs ? Date.now() + p.retryInMs : null, since: null, tun: false });
      break;
    case 'reconnect-failed':
      Object.assign(conn, { state: p.proxyUp ? 'connected' : 'error', reason: p.reason == null ? null : one(p.reason), attempt: 0, retryAt: null, since: p.proxyUp ? conn.since : null, tun: false });
      break;
    case 'error':
      Object.assign(conn, { state: 'error', reason: one(p.message || p.error || 'error'), attempt: 0, retryAt: null, since: null, tun: false });
      break;
    case 'disconnected':
      Object.assign(conn, { state: 'disconnected', reason: null, attempt: 0, retryAt: null, since: null, serverId: null, label: null, engine: null, tun: false });
      break;
    default: break;   // cleanup-failed: the state before it stands
  }
}
// Whether the way out reads the names in TLS hellos, so every core cuts them (helloCut.js). Asked at a connect with no
// tunnel of ours up; a route that dies under a live one is the other way to learn it, since nothing can be asked then.
let pathCut = false;
function cutHelloOnDeadRoute() {
  // nothing in the live config to cut (a WireGuard, a config with its own way to dial): no restart for it
  const live = liveDiagnostics && liveDiagnostics.config;
  if (pathCut || !live || !wouldCut(live.outbounds)) return false;
  pathCut = true;
  queueReload('The way out stopped answering: TLS hellos are cut from here on, in case the path reads them').catch((e) => send('log', { line: 'The reload to cut TLS hellos failed: ' + ((e && e.message) || e), level: 'warn' }));
  return true;   // a reload is on its way
}

// Whether the live connection's way out still answers (routeWatch.js)
let stallSkip = false;   // the dead route's first answer was the hello-cut reload: that goes first, the rebuild waits for the next two misses
const routeWatch = createRouteWatch({
  probe: async (port) => !!(await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/generate_204', timeout: 8000 })).ok,
  onChange: (notice) => { send('route-health', { notice }); stallSkip = !!notice && cutHelloOnDeadRoute(); },
  // every second miss in a row: the tunnel is up and passes nothing — rebuilt, within the policy's limits (onRouteStalled)
  onStall: () => { if (stallSkip) { stallSkip = false; return; } onRouteStalled(); },
  // conn.state, not the last status: proxy-only after a failed recovery says 'reconnect-failed' and is connected
  busy: () => conn.state !== 'connected' || connectsInFlight.size > 0 || recovering || !!recoverTimer || xrayReloading > 0
});

function connSnapshot() {
  const s = getSettings();
  return {
    state: conn.state, reason: conn.reason, cause: null, attempt: conn.attempt,
    retryInMs: conn.retryAt == null ? null : Math.max(0, conn.retryAt - Date.now()),
    since: conn.since, serverId: conn.serverId, label: conn.label, engine: conn.engine, tun: conn.tun,
    routeNotice: routeWatch.notice(),
    killSwitch: { enabled: !!s.killSwitch, armed: !!killEngaged, blocking: !!killEngaged }
  };
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (channel === 'status' && payload && payload.state) lastStatus = payload.state;
  if (channel === 'status') noteStatus(payload);
  // the tray marks the live server and lists what a subscription refresh brought
  if (channel === 'status' || channel === 'subs-updated') refreshTray();
}

/**
 * Keys an import's links carry that this app does not read (parser.unreadLinkKeys):
 * one log line, so a new spelling — `pcn` was one, and its servers never
 * connected — is seen when it arrives, not found by a server that fails.
 */
function sayUnread(unread, who) {
  const text = unreadText(unread);
  if (text) send('log', { line: `${who}: their links carry parameters this app does not read — ${text}; those settings are not applied`, level: 'warn' });
}

/**
 * A desktop notification, for the handful of events that matter while the
 * window is in the tray: the tunnel dropped, came back, was given up on, or
 * the kill switch closed the internet. Off with one switch; silent; never
 * throws — a missing notification centre must not touch the connect path.
 */
function notify(title, body) {
  try {
    if (!getSettings().notifications || !Notification.isSupported()) return;
    new Notification({ title, body, silent: true }).show();
  } catch { /* no notification centre on this desktop */ }
}
/** The user's language, for the few strings main.js shows itself. */
function isEn() { return getSettings().lang === 'en'; }

/**
 * Register or remove the OS autostart. Windows: a logon task (autostart.js
 * says why a login item cannot work for an elevated app). Resolves { ok,
 * error } — never throws, so a refusal from the OS is a message, not a crash.
 */
function setAutostart(enabled) {
  if (process.platform === 'win32') {
    const args = enabled ? schtasksCreateArgs(autostartExe()) : schtasksDeleteArgs();
    return new Promise((resolve) => execFile('schtasks', args, { windowsHide: true }, (err, so, se) =>
      resolve({ ok: !err, error: err ? String(se || err.message).trim() : null })));
  }
  // macOS ignores `args`: it opens hidden through its own setting (autostart.js).
  try { app.setLoginItemSettings(loginItemSettings(enabled, process.platform)); return Promise.resolve({ ok: true }); }
  catch (e) { return Promise.resolve({ ok: false, error: e.message }); }
}

/**
 * Windows: does the logon task start ANOTHER copy of the app? It runs exactly
 * the file it was registered with, so a PC can keep starting an old build — one
 * from before the v1.14 Windows DNS fix — at every logon while this one sits
 * beside it (windows-android-report L1). Asked by the window once it loads
 * (autostart:check), never at launch: one READ of the task (`schtasks /Query
 * /XML`), answered once per run. A packaged build only — a dev run's
 * electron.exe is never the file a task should start. Resolves { stale,
 * taskExe?, currentExe? }; any doubt is { stale: false } (autostartStale).
 */
let autostartChecked = null;
function autostartCheck() {
  if (process.platform !== 'win32' || !app.isPackaged) return Promise.resolve({ stale: false });
  if (!autostartChecked) {
    autostartChecked = new Promise((resolve) => {
      execFile('schtasks', schtasksQueryXmlArgs(), { windowsHide: true, timeout: 15000 }, (err, so) => {
        if (err) return resolve({ stale: false });   // no task (or not readable): nothing to say
        const taskExe = taskExeFromXml(String(so || ''));
        const currentExe = autostartExe();
        if (!autostartStale(taskExe, currentExe, { same: sameFile })) return resolve({ stale: false });
        send('log', { line: `The logon task IRNetFree starts ${taskExe}, not this copy (${currentExe}) — at the next logon Windows runs that build instead of this one`, level: 'warn' });
        resolve({ stale: true, taskExe, currentExe });
      });
    });
  }
  return autostartChecked;
}

/** Two paths that name one file (an 8.3 name, a junction); false when either is not there. */
function sameFile(a, b) {
  try { return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase(); } catch { return false; }
}

/**
 * The banner's button: register the logon task for THIS copy, through the
 * same helper the "launch at login" switch uses — the only write of this
 * round, and only on the owner's click. The next check reads the task again.
 */
async function autostartRepoint() {
  if (process.platform !== 'win32') return { ok: false, error: 'windows only' };
  const r = await setAutostart(true);
  autostartChecked = null;
  send('log', r.ok
    ? { line: `The logon task now starts this copy (${autostartExe()})`, level: 'info' }
    : { line: 'Could not point the logon task at this copy: ' + r.error, level: 'error' });
  return r;
}

/* ----------------------------- LAN sharing ----------------------------- */
// When "Allow LAN" is on, the SOCKS/HTTP inbounds already listen on 0.0.0.0
// (see configBuilder). But on Windows the firewall still blocks inbound on
// those ports, so other devices can't connect — we add allow rules here.
const LAN_RULES = { socks: 'IRNetFree LAN SOCKS', http: 'IRNetFree LAN HTTP' };

// `timeout` only for a netsh that reads (killRulePresent; plan 02 W12): a kill
// halfway through an add or a delete of a firewall rule is worse than a wait.
function netsh(args, { timeout = 0 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('netsh', args, { windowsHide: true, timeout }, (err, so, se) => {
      if (err) return reject(new Error((se || err.message || '').toString().trim()));
      resolve((so || '').toString());
    });
  });
}

async function removeLanFirewall() {
  if (process.platform !== 'win32') return;
  for (const name of Object.values(LAN_RULES)) {
    try { await netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`]); } catch {}
  }
}

/**
 * Open inbound TCP for the proxy ports. Needs admin; returns {ok,error}.
 * The proxy has no authentication, so the hole is the LAN's alone: private and
 * domain networks, the local subnet. On a network Windows calls Public (a café,
 * an airport, a hotel) nobody else gets to use it — or to reach the tunnel's
 * exit through it.
 */
async function addLanFirewall(socksPort, httpPort) {
  if (process.platform !== 'win32') return { ok: true };
  await removeLanFirewall();
  try {
    await netsh(['advfirewall', 'firewall', 'add', 'rule', `name=${LAN_RULES.socks}`,
      'dir=in', 'action=allow', 'protocol=TCP', `localport=${socksPort}`, 'profile=private,domain', 'remoteip=localsubnet']);
    await netsh(['advfirewall', 'firewall', 'add', 'rule', `name=${LAN_RULES.http}`,
      'dir=in', 'action=allow', 'protocol=TCP', `localport=${httpPort}`, 'profile=private,domain', 'remoteip=localsubnet']);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const TUN_LOCAL_IP = '10.255.0.2';   // our own TUN adapter address — never a LAN IP

/**
 * Candidate LAN IPv4 addresses (skips loopback, our TUN adapters, APIPA).
 * sing-box's adapter (172.19.0.1, named IRNetFree) went unskipped: on a 10.x
 * LAN its 172.16/12 address outranked the real one in lanIp.
 */
function lanCandidates() {
  const ifs = os.networkInterfaces();
  const out = [];
  for (const name of Object.keys(ifs)) {
    if (isOwnTunInterface(name)) continue;
    for (const ni of ifs[name] || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      if (ni.address === TUN_LOCAL_IP) continue;
      if (ni.address.startsWith('169.254.')) continue;   // APIPA / link-local
      out.push(ni.address);
    }
  }
  return out;
}

/** Best LAN IPv4 (the address other devices point their proxy at). */
function lanIp() {
  const c = lanCandidates();
  // prefer common home/office private ranges over odd virtual adapters
  const score = (a) => a.startsWith('192.168.') ? 3
    : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2
    : a.startsWith('10.') ? 1 : 0;
  c.sort((x, y) => score(y) - score(x));
  return c[0] || null;
}

/* ----------------------------- kill switch ----------------------------- */
// Blocks ALL outbound traffic (Windows firewall) if the VPN drops unexpectedly,
// so nothing leaks. The user must disarm (or reconnect) to restore internet.
// (the rule names and their netsh arguments: killSwitchWin.js)
let killEngaged = false;
// The shape of the block in place: null — the blanket rule (`remoteip=any`) —
// or the scoped rules of a hard reconnect ({ slot, key }: which of the two
// IPv4 rule names holds the list, and the list). See armScopedBlock.
let killScope = null;
// netsh refused a scoped list once: the blanket rule from then on (the owner's D2 fallback)
let scopeRefused = false;
// the scoped rule names are swept once per run (a crash can have left them), and after that only when they were added
let scopedSwept = false;

/**
 * `added` says whether THIS call put the rule in — a caller that lifts only
 * the block it armed (onConnectionDrop) asks that, never the killEngaged
 * belief read before the call.
 */
async function armKillSwitch() {
  if (process.platform !== 'win32') return { ok: false, error: 'windows only' };
  // Already in: re-arming is a delete then an add — a moment with no block,
  // and a drop arms it while the tunnel is already down. But the flag is only
  // a belief: a disarm racing it (a reapply's, a recovery's) may have deleted
  // the rule meanwhile, so it is trusted only when the rule is really there.
  if (killEngaged && await killRulePresent()) return { ok: true, added: false };
  try {
    await netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${KILL_RULE}`]).catch(() => {});
    await netsh(['advfirewall', 'firewall', 'add', 'rule', `name=${KILL_RULE}`,
      'dir=out', 'action=block', 'protocol=any', 'remoteip=any']);
    killScope = null;   // a scoped rule believed in place was gone (killRulePresent): the blanket rule is the block now
    killEngaged = true;
    return { ok: true, added: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Whether the kill-switch rule exists (netsh fails "No rules match" when not) — the blanket rule, or the scoped block's IPv4 rule.
 * A read, so bounded (plan 02 W12); one that runs out answers "not there", and the caller arms again: never a missing block.
 */
function killRulePresent() {
  return netsh(showArgs(killScope ? KILL_RULES.v4[killScope.slot] : KILL_RULE), { timeout: tunPlatform.READ_TIMEOUT_MS }).then(() => true, () => false);
}

/**
 * Put the block in one shape: `remoteip` null — the blanket rule — or a scoped
 * IPv4 list (killSwitchWin.js scopedBlock). The new rule goes in BEFORE the
 * old one is deleted: two block rules together block the union of what each
 * blocks, so a change of scope — or from the blanket rule a drop armed to a
 * rebuild's scoped one — has no moment without a block. Throws what netsh
 * says when it refuses the add, with the block as it was.
 */
async function setKillRules(remoteip) {
  const was = killScope;
  if (remoteip == null) {
    await netsh(deleteArgs(KILL_RULE)).catch(() => {});
    await netsh(addArgs(KILL_RULE, 'any'));
    killScope = null;
    killEngaged = true;
    if (was) for (const name of [...KILL_RULES.v4, KILL_RULES.v6]) await netsh(deleteArgs(name)).catch(() => {});
    return;
  }
  const slot = was ? 1 - was.slot : 0;
  scopedSwept = false;
  await netsh(deleteArgs(KILL_RULES.v4[slot])).catch(() => {});   // a leftover in the slot about to be filled
  try {
    await netsh(addArgs(KILL_RULES.v4[slot], remoteip));
    if (!was) {
      await netsh(deleteArgs(KILL_RULES.v6)).catch(() => {});
      await netsh(addArgs(KILL_RULES.v6, V6_ALL));
    }
  } catch (e) {
    // half a scoped block is none: what this call added goes, what stood before it stays
    await netsh(deleteArgs(KILL_RULES.v4[slot])).catch(() => {});
    if (!was) await netsh(deleteArgs(KILL_RULES.v6)).catch(() => {});
    throw e;
  }
  killScope = { slot, key: remoteip };
  killEngaged = true;
  // the rule this one replaces: the other slot's, or the blanket rule an unexpected drop armed
  await netsh(deleteArgs(was ? KILL_RULES.v4[was.slot] : KILL_RULE)).catch(() => {});
}

/**
 * A hard reconnect's block (hardReconnect; the owner's D1 and D2): everything
 * but `allow` — the addresses the core dials by itself and the DoH resolvers
 * its lookups ask — so the rebuild can look its servers up afresh, reach them
 * and be verified while nothing else leaves. `allow` null, a hole that cannot
 * be named (an IPv6 server, a name nobody resolved), the hidden setting
 * `reconnectBlock: 'blanket'` or a list netsh refuses: the blanket rule
 * instead, which the caller lifts once the tunnel is up and verifies after.
 * → { ok, added, scoped, error }: `added` as armKillSwitch says it, `scoped`
 * which shape is in place.
 */
async function armScopedBlock(allow) {
  if (process.platform !== 'win32') return { ok: false, error: 'windows only' };
  const want = (scopeRefused || getSettings().reconnectBlock === 'blanket') ? { ok: false, reason: 'off' } : scopedBlock(allow);
  const key = want.ok ? want.remoteip : null;
  const present = killEngaged && await killRulePresent();
  if (present && (killScope ? killScope.key : null) === key) return { ok: true, added: false, scoped: key != null };
  try {
    if (key != null) {
      try {
        await setKillRules(key);
        return { ok: true, added: !present, scoped: true };
      } catch (e) {
        // a blanket rule already in place (a drop's) stays as it is: still a block
        if (present && !killScope) return { ok: true, added: false, scoped: false };
        // the blanket rule tells a list netsh will not take from a firewall it may not change at all
        await setKillRules(null);
        scopeRefused = true;
        send('log', { line: 'The firewall did not take the scoped block (' + ((e && e.message) || e) + ') — blocking everything during a rebuild instead, lifted once the tunnel is up', level: 'warn' });
        return { ok: true, added: !present, scoped: false };
      }
    }
    if (present && !killScope) return { ok: true, added: false, scoped: false };
    await setKillRules(null);
    return { ok: true, added: !present, scoped: false };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

async function disarmKillSwitch() {
  killEngaged = false;
  hardBlock = false;
  const scoped = killScope;
  killScope = null;
  if (process.platform !== 'win32') return;
  // The scoped rules too: always the first time (a crash can have left them:
  // the user is never permanently blocked), after that only when they went in.
  const names = (scoped || !scopedSwept) ? ALL_RULES : [KILL_RULE];
  scopedSwept = true;
  for (const name of names) { try { await netsh(deleteArgs(name)); } catch {} }
}

/** The one page the window shows — and the only one it may navigate to (see urlGuard.js). */
const APP_PAGE = path.join(__dirname, '..', 'renderer', 'index.html');

function createWindow() {
  // Started by the OS at logon — stay in the tray: `--hidden` from the Windows
  // task, or on macOS a launch by the login item (autostart.js).
  const startHidden = startsHidden({ argv: process.argv, platform: process.platform, loginItem: () => app.getLoginItemSettings() });
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    show: !startHidden,
    backgroundColor: '#0d1117',
    title: 'IRNetFree',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // The preload bridge rides along with whatever page this window shows: it
  // shows ours and goes nowhere else, opens no window of its own, and a web
  // link that asks for one goes to the browser instead.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppPage(url, APP_PAGE)) e.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadFile(APP_PAGE);

  // the traffic meter follows the window: fast while shown, slow while hidden
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'focus']) {
    mainWindow.on(ev, () => { if (stats) stats.retime(statsCadence()); });
  }

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  // Windows shutdown, restart or log-off: no before-quit comes, and the process
  // is gone seconds later — the synchronous teardown is all there is time for.
  mainWindow.on('session-end', () => teardownSync('session-end'));

  // mainWindow.webContents.openDevTools({ mode: 'detach' });
}

function createTray() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'tray.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) icon = nativeImage.createEmpty();
  // macOS menu-bar icons look best resized to ~18px.
  if (process.platform === 'darwin' && !icon.isEmpty()) {
    icon = icon.resize({ width: 18, height: 18 });
  }
  tray = new Tray(icon);
  tray.setToolTip('IRNetFree');
  refreshTray();
  tray.on('double-click', () => mainWindow.show());
}

/**
 * The tray menu: show, the servers by subscription (one click connects, the
 * live one marked), disconnect, quit. Rebuilt whenever the servers, the
 * subscriptions, the connection or the language change — cheap, and the only
 * way an Electron context menu can reflect state.
 */
function trayMenuTemplate() {
  const en = isEn();
  const active = store.get('activeServerId', null);
  const item = (it) => ({
    label: (it.id === active ? '● ' : '') + it.name,
    click: () => { bootCancelled = true; drops.reset(); endPendingRecovery(); doConnect(it.id).catch((e) => {
      send('log', { line: 'Connect failed: ' + e.message, level: 'error' });
      // 'connecting' already went out, and nothing in the window asked for this
      // connect to hear its throw: without a terminal status it stays on
      // "Connecting…" (and the tray on Cancel) — as vpn:reconnect says it.
      // Unless a disconnect overtook it: its 'disconnected' is the last word.
      if (connGen !== disconnectGen) send('status', { state: 'error', message: e.message });
    }); }
  });
  const groups = trayGroups(store.get('servers', []), store.get('subscriptions', [])).map((g) => ({
    label: g.label || (en ? 'Servers' : 'سرورها'),
    submenu: g.items.map(item)
  }));
  // Disconnect — or, while a connect is in flight, its Cancel
  const stop = trayStopItem({ active: !!active, state: lastStatus, en });
  return [
    { label: en ? 'Show' : 'نمایش', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show(); } },
    { type: 'separator' },
    ...groups,
    ...(groups.length ? [{ type: 'separator' }] : []),
    { label: stop.label, enabled: stop.enabled, click: () => { bootCancelled = true; doDisconnect(); } },
    { type: 'separator' },
    { label: en ? 'Quit' : 'خروج', click: () => { isQuitting = true; app.quit(); } }
  ];
}

/** Never lets a menu problem out: the tray existed before this menu and must outlive any bug in it. */
function refreshTray() {
  if (!tray) return;
  try { tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate())); }
  catch (e) { send('log', { line: 'Tray menu: ' + e.message, level: 'warn' }); }
}

/** Every write of the servers list from the IPC handlers goes through here, so the tray follows it. */
function setServers(list) {
  store.set('servers', list);
  refreshTray();
}

/**
 * The config the picker points at — a server, a chain, advanced routing, the
 * pool — remembered on its own. `activeServerId` is cleared at every launch (a
 * new process has no live connection) and `lastServerId` only moves on a
 * connect, so every restart used to land the picker on the first server. The
 * renderer resolves it again at launch against what can still be selected
 * (lastServerId, then the first server, when it cannot). Written only when it
 * moved, and coalesced: clicking down a list is a write per click.
 */
function setSelection(id) {
  const v = typeof id === 'string' && id ? id : null;
  if (store.get('selectedServerId', null) !== v) store.setLazy('selectedServerId', v);
  return v;
}

/* ----------------------------- core actions ----------------------------- */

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

function loadProcCache() { return store.get('procIpCache', {}) || {}; }
// Coalesced: the watcher rewrites this every 20 s for the life of a tunnel,
// and a save() rewrites the whole store (every server, fsync, rename) for it.
function saveProcCache(c) { store.setLazy('procIpCache', c); }

/**
 * Return a settings copy carrying `procIps`: for every process the connect's
 * 'process' route rules name (activeProcNames), the addresses it uses — live
 * connections of that process unioned with the persisted per-process cache.
 * buildPlan turns each such rule into a concrete 'ip' rule with them
 * (routingProfiles.resolveProcessRules); the stored rules keep type:'process'.
 */
async function effectiveSettings(serverId, base) {
  const s = base || getSettings();
  const names = activeProcNames(s, serverId);
  if (!names.length) return s;
  const cache = loadProcCache();
  pruneProcCache(cache);
  let ipsByName = {};
  try {
    const r = await collectProcessIps(names, cache);
    ipsByName = r.ips;
    saveProcCache(cache);
  } catch (e) {
    send('log', { line: 'Process routing resolve failed: ' + e.message, level: 'warn' });
  }
  const procIps = {};
  for (const n of names) procIps[n] = ipsByName[n] || (cache[n] && cache[n].ips) || [];
  return Object.assign({}, s, { procIps });
}

/**
 * The connection plan for a target id: { plan, label, entryAddrs }.
 * `entryAddrs` are the addresses the machine dials *directly* (must be bypassed
 * under TUN so the tunnel doesn't loop on itself). A server's own are
 * configBuilder.entryAddressesOf: a link server's address, a JSON server's
 * entry outbounds (the hop of its own chain, not the exit behind it). No side
 * effects.
 */
function buildPlan(serverId, settings) {
  const servers = store.get('servers', []);
  const serversById = {};
  for (const s of servers) serversById[s.id] = s;
  // a group is a record beside the servers (groups.groupRecord), so its id is a
  // target, a base, a chain member and a selection like a server's
  Object.assign(serversById, groupRecordsById(getGroups(), Object.assign({}, serversById)));
  const byId = (id) => servers.find(s => s.id === id) || (isGroupRecord(serversById[id]) ? serversById[id] : null);

  // Named chains (first-class "configs"). Legacy single global chain (store.chain)
  // is kept only as a fallback for old routing rules that target 'chain'.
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
      if (String(tg).indexOf('chain:') === 0) {
        const m = chainsById[String(tg).slice('chain:'.length)];
        return !!(m && m.length >= 2);
      }
      return !!serversById[tg];
    };
    const enabled = getPool().filter(e => e.enabled && e.socksPort);
    for (const e of enabled) refuseBroken(e.target);
    const entries = enabled
      .filter(e => targetExists(e.target))
      .map(e => ({ id: e.id, name: e.name, target: e.target, socksPort: e.socksPort, httpPort: e.httpPort }));
    if (!entries.length) throw new Error(settings.lang === 'en'
      ? 'Enable at least one valid proxy in the pool (with a port and an existing target).'
      : 'حداقل یک پروکسیِ معتبر در استخر را فعال کن (با پورت و یک مقصدِ موجود).');
    const primary = entries[0].target;
    plan = { mode: 'pool', entries, primary, serversById, chainsById, chain: legacyChain };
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
    if (members.length < 2) throw new Error(settings.lang === 'en'
      ? 'This chain needs at least 2 servers'
      : 'این زنجیره حداقل به ۲ سرور نیاز دارد');
    plan = { mode: 'chain', chain: members, name: chainById[serverId].name };
    label = chainById[serverId].name;
    entryAddrs = entryAddressesOf(members[0]);
  } else if (serverId === '__chain__') {
    refuseBroken('chain');
    if (legacyChain.length < 2) throw new Error(settings.lang === 'en'
      ? 'The chain needs at least 2 servers'
      : 'زنجیره حداقل به ۲ سرور نیاز دارد');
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

/**
 * Build the connection plan + xray config for a target id, using already
 * process-resolved settings. Returns { plan, label, entryAddrs, config, geoWarn,
 * engine }. No side effects.
 */
function buildActive(serverId, settings) {
  const { plan, label, entryAddrs } = buildPlan(serverId, settings);
  // A JSON server set to run raw: its own config, as written — a single-server
  // connect only (configBuilder.buildRawConfig). The app's routing mode, and
  // the geo rules it would have skipped, are not in that config.
  const rawServer = rawServerOf(plan, settings, RAW_OPTS);

  // Are the geo databases installed? If not, geosite:/geoip: rules would make
  // xray refuse to start — buildConfig drops them and we warn the user.
  const geoSt = assetStatus();
  const geoAssets = !!(geoSt.geoip && geoSt.geosite);
  let geoWarn = null;
  const usesGeo = plan.mode === 'pool' ? false : (
    (plan.mode === 'advanced' &&
      ((plan.rules || []).some(r => r && /^(geoip|geosite):/i.test(String(r.value || ''))))) ||
    (plan.mode !== 'advanced' &&
      (settings.routingMode === 'bypass-ir' || settings.routingMode === 'bypass-cn' ||
        (settings.blockAds && plan.mode !== 'advanced'))));
  if (!geoAssets && usesGeo && !rawServer) {
    geoWarn = settings.lang === 'en'
      ? 'Geo files (geoip/geosite) are missing — geo-based rules were skipped. Download them under Settings → Required files.'
      : 'فایل‌های geo (geoip/geosite) موجود نیست — قوانین مبتنی بر geo نادیده گرفته شد. از تنظیمات → فایل‌های موردنیاز دانلودشان کن.';
    // a log line too, as the service says it (plan 01 A14): the connect's
    // toast is gone before anyone reads it, and a reload has none at all
    send('log', { line: geoWarn, level: 'warn' });
  }

  // TUIC / AnyTLS (engineChoice.isSingboxOnly): sing-box or nothing — no Xray
  // core to fall back to, so a missing sing-box is said here, by name, rather
  // than as resolveEngine's fallback and Xray's "unknown protocol".
  const sbOnly = plan.mode === 'single' && isSingboxOnly(plan.server) ? plan.server : null;
  if (sbOnly && !xray.resolveBin('sing-box')) throw new Error(singboxOnlyError(sbOnly, 'missing', settings.lang));
  // SNI spoof (sniSpoof.js): sing-box 1.14+ with raw-packet rights, or the
  // connect is refused by name — never run without the spoof it asked for.
  const spoofing = plan.mode === 'single' && !isGroupRecord(plan.server) && !rawServer && spoofsSni(plan.server, settings) ? plan.server : null;
  if (spoofing) {
    const sbBin = xray.resolveBin('sing-box');
    if (!sbBin) throw new Error(sniSpoofError(spoofing, 'missing', settings.lang));
    const sbVersion = singboxVersionOf(sbBin);
    if (!sbVersion) throw new Error(sniSpoofError(spoofing, 'version', settings.lang));
    if (!singboxSpoofs(sbVersion)) throw new Error(sniSpoofError(spoofing, 'old', settings.lang, sbVersion));
    if (process.platform === 'win32' && process.arch === 'arm64') throw new Error(sniSpoofError(spoofing, 'arm64', settings.lang));
    if (!spoofElevated(process.platform, () => tunPlatform.isElevated())) throw new Error(sniSpoofError(spoofing, 'admin', settings.lang, process.platform));
  }

  // Per-config core selection (see engineChoice.js): a single server's own
  // choice, else the default engine; multi-server plans run on PattN when any
  // member needs it. The EFFECTIVE engine (after fallback when the binary is
  // missing) decides the config format.
  let engine = xray.resolveEngine(chooseEngine(plan, settings.defaultEngine, { sniSpoof: MODS.isOn(settings, 'sniSpoof') })).id;
  // A raw config is Xray's own format: it runs on an Xray core, whatever the choice.
  if (rawServer && engineFormat(engine) === 'sing-box') engine = xray.resolveEngine('xray').id;

  let config;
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
    // the forged hello this connect sends (the name picked for it), in the log
    const spoofTls = spoofing && config && config.outbounds && config.outbounds[0] && config.outbounds[0].tls;
    if (spoofTls && spoofTls.spoof) send('log', { line: `SNI spoof: a forged ClientHello with "${spoofTls.spoof}" (${spoofTls.spoof_method || 'wrong-sequence'}) goes before the real one`, level: 'info' });
  }
  if (!config) {
    config = buildConfig(Object.assign({}, plan), Object.assign({}, settings, { geoAssets, cutHello: pathCut }));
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
  // picks up every directly-dialled server without a pin) learns the new one on
  // this same connect.
  //
  // Only the pins that are DUE (certPin.recheckDue): a rotation is a rare
  // event and the check is a TLS dial per server on every connect and every
  // network-change recovery. Whatever was asked is stamped, stale or not.
  const now = Date.now();
  const due = directServers(plan).filter(s => recheckDue(s, now));
  const stale = due.length ? await staleCertPins(due, fetchLeafPin).catch(() => []) : [];
  if (due.length) {
    const dueIds = new Set(due.map(s => s.id));
    const staleIds = new Set(stale.map(s => s.id));
    store.set('servers', store.get('servers', []).map(s => {
      if (!dueIds.has(s.id)) return s;
      const out = Object.assign({}, s, { certPinCheckedAt: now });
      if (staleIds.has(s.id)) { delete out.certPin; delete out.certPinAt; }
      return out;
    }));
    for (const s of stale) {
      send('log', { line: `Certificate changed for ${s.name} — the old pin is gone; the one it presents now will be pinned instead`, level: 'warn' });
      delete s.certPin; delete s.certPinAt;   // the plan holds the same objects
    }
  }
  if (!probe.length && !stale.length) return;
  for (const s of stale) if (!probe.includes(s)) probe.push(s);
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

const lastWgEndpointIps = new Map();   // endpoint name → the address the last connect resolved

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
    const r = await resolveHost(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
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

const lastEntryHostIps = new Map();    // entry server name → the addresses the last connect resolved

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
    const r = await resolveHost(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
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

/**
 * The per-app configs' step of every connect and reload (tunAppTargets.js
 * createPerApp): the apps' decision made BEFORE the build — an app with a
 * config of its own rides a loopback inbound the core has to open — their
 * targets looked up as buildPlan looks them up, their WireGuard names
 * resolved like the connection's.
 */
const perAppStep = appTargets.createPerApp({
  storeLists: () => ({ servers: store.get('servers', []), groups: getGroups(), chains: getChains() }),
  resolveHost, lastWg: lastWgEndpointIps, getFreePorts,
  log: (l) => send('log', l)
});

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
  if (engineFormat(engine) === 'sing-box') return none;
  const servers = muxCandidates(plan, rawServerOf(plan, settings, RAW_OPTS));
  if (!servers.length) return none;
  const { muxIds, learnt } = await decideMux({
    mode, servers, cache: store.get('muxProbes', {}), now: Date.now(), recovery: !!recovery,
    probe: (server) => probeMux(server, {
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
 * Arm the "this tunnel is talking to nobody" watch for the WireGuard outbounds
 * of the config we are about to run, and forget the previous connection's.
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
 * (lanUsers/xray.js `config.lanUsersNotes`: a category without the geo files,
 * safe search over a group) — said once per line while the app runs.
 */
/** Which direct ports this core opened, and any it could not (directPorts.js). */
function sayDirectPorts(config) {
  for (const line of (config && config.directPortsNotes) || []) send('log', { line, level: line.startsWith('Direct ports') ? 'info' : 'warn' });
}

const lanUsersNotesSaid = new Set();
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
 *
 * Without this the user sees only that "the company sites do not open" while
 * every other route works — the core reports the failed handshake at [Debug],
 * which nobody runs — and the obvious conclusion is that routing is broken.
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

/**
 * Every connect in flight. A drop that lands inside one — the core dying while
 * the tunnel is still being built — waits for it to settle before it rebuilds:
 * a second connect started beside it had two sing-box processes fighting over
 * one adapter (see onConnectionDrop). The work itself is connectOnce().
 */
const connectsInFlight = new Set();
function doConnect(serverId, opts) {
  const p = connectOnce(serverId, opts);
  connectsInFlight.add(p);
  const settled = () => connectsInFlight.delete(p);
  p.then(settled, settled);
  // after `settled` (registered first): this connect is no longer "in flight"
  if (!(opts && opts.recovery)) p.catch(() => releaseGuardAfterFailedConnect().catch(() => {}));
  // A connect that threw after its 'connecting' went out (a config the core
  // refused, a core that did not start) must not leave the state there: the
  // tray offered "Cancel connecting", the core picker refused installs as
  // busy, and a window reload seeded "connecting" (service.js has the same;
  // plan 01 A4). Not inside a recovery — its 'connecting' reads
  // "reconnecting" and runRecovery says what comes next — and not after a
  // disconnect that overtook it: its 'disconnected' is the last word.
  p.catch((e) => {
    if (conn.state !== 'connecting' || connGen === disconnectGen) return;
    send('status', { state: 'error', message: (e && e.message) || String(e), serverId });
  });
  return p;
}

/** A hard reconnect's block is in place — armed for its rebuild, or kept after it failed (hardReconnect; the owner's D3). */
function blockHeldForReconnect() {
  return hardBlock && killEngaged;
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
 * @param {string} serverId
 * @param {{ holdKillSwitch?: boolean, recovery?: boolean, onDials?: Function }} [opts] `onDials`:
 *   told, before the core starts, what this connect dials by itself — a hard
 *   reconnect scopes its block to it (hardReconnect). `holdKillSwitch`
 *   keeps an already armed kill-switch block in place instead of clearing it up
 *   front — used by reapplyConnection() so the gap between the old and the new
 *   tunnel can't leak. `recovery`: runRecovery will retry a tunnel that fails
 *   here, so the guard held for it stays (see the end of the TUN block).
 * @returns {Promise<{ ok: boolean, tunError?: string|null, stale?: boolean }>}
 *   `stale: true` means a disconnect (or a newer connect) overtook this call
 *   before it finished: nothing was emitted and nothing was started, and the
 *   caller must not treat it as either a success or a failure worth retrying.
 */
async function connectOnce(serverId, opts = {}) {
  if (networkRepairing) throw new Error('Network recovery is still running');
  // Every await below is a window in which the user can hit the power button.
  // doDisconnect() then stops the core and clears activeServerId, but THIS call
  // would carry on to start both watchers again and emit 'connected' — leaving
  // the UI claiming a tunnel that no longer exists, with two leaked watchers
  // behind it and a recovery retry that the activeServerId guard silently drops,
  // so nothing ever corrects the display. The token says whose turn it is.
  const gen = ++connGen;
  const stale = () => gen !== connGen;
  const abandoned = { ok: false, stale: true };
  // How long each awaited step below takes, said in one line once the connect
  // stands — at log level debug only (stepTimer.js; plan 02 W0). A mark opens
  // a step and closes the one before it; none sits between an await and its gate.
  const timing = stepTimer('start');
  if (process.platform === 'darwin') {
    await macRepairPromise;
    if (stale()) return abandoned;
    if (macRepairError) throw new Error('Network recovery is required before connecting');
  }

  // The watcher only starts once this connect has FINISHED (see the end of this
  // function), so a network that moves while the tunnel is being built is
  // invisible to it: the tunnel comes up bound to the old NIC and routed for the
  // old gateway, the watcher then adopts the new network as its baseline, and
  // nothing is left to notice. A connect that finds a watcher already running
  // (a reconnect, a server switch) is covered by that watcher and takes no
  // reading here.
  const netBefore = netWatcher ? null : currentNetFingerprint();

  timing.step('killswitch');
  // clear any kill-switch block from a previous unexpected drop
  if (!opts.holdKillSwitch) {
    await disarmKillSwitch();
    if (stale()) return abandoned;
    send('killswitch', { engaged: false });
  }
  // Steps that wait on nothing before them start here and run side by side
  // (plan 02 W9); each is awaited — and gated — where its answer is used:
  //  - the NIC read under TUN (the "nic" step below): a route query. Asked of
  //    the live tunnel's backend when there is one — the instance the step
  //    below asks — else of the backend these settings choose, built quietly as
  //    the status paths build one; every backend asks the same shared helper;
  //  - the hello check (the "hello" step): two public addresses dialled by
  //    number, beside the process-IP step — after it only when that step is
  //    followed by giving a held guard back (proxy mode), so the check never
  //    meets that guard's firewall.
  const early = getSettings();
  const nicRead = early.tunMode ? (tun || makeTun(early, { quiet: true })).physicalInterface().catch(() => null) : null;
  // Does the way out read names (helloCut.js)? Not through a tunnel of ours, and a recovery has no time for it.
  const askHello = !opts.recovery && !opts.holdKillSwitch && !(tun && tun.active);
  const guardStep = !early.tunMode && !(tun && tun.active);
  let helloRead = askHello && !guardStep ? pathReadsHello() : null;

  timing.step('settings');
  let settings = await effectiveSettings(serverId);
  if (stale()) return abandoned;
  const byId = (id) => store.get('servers', []).find(s => s.id === id);

  timing.step('guard');
  // No tunnel in this connect, and none still up: a guard held for the last
  // one (a settings apply that turned TUN off, a Retry after the reconnect was
  // given up) points every adapter at a resolver that answers nothing, and
  // nothing below engages or releases it — see releaseStrandedGuard. Given
  // back first: the certificate pin and the lookups below need names too. A
  // tunnel still up (a server switch keeps it) keeps its guard.
  if (!settings.tunMode && !(tun && tun.active)) {
    const released = await releaseStrandedGuard(leakGuard);
    if (stale()) return abandoned;
    if (released && released.released) send('log', { line: 'No tunnel in this connection — the adapters’ DNS, held for the last one, is theirs again', level: 'info' });
  }
  if (askHello && !helloRead) helloRead = pathReadsHello();

  // A WireGuard peer's endpoint is a NAME in every .conf a company hands out,
  // and the two cores disagree about who resolves it: the official one asks its
  // own DNS, the patterniha fork asks the OS resolver ("Unable to update bind:
  // lookup <host>: no such host") or hands the bare name to the next hop of the
  // chain. On that core the tunnel then never comes up — everything else still
  // works, which is what makes it so hard to see. Resolve it here, once, and
  // give the core an address: same behaviour on both, and the tunnel no longer
  // bootstraps through the DNS it is itself supposed to carry. The entry
  // servers' names likewise, before the tunnel and the guard (see
  // withEntryHostIps) — the two side by side: under a held rebuild each can
  // take seconds to fail. Started now, beside the hello check and the pins
  // (plan 02 W9): neither reads what they answer; awaited at "lookups".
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
  // What this connect pinned: a process-route reload (rebuildActiveConfig)
  // keeps the tunnel, whose bypass was cut for exactly these addresses.
  livePins = { wgEndpointIps: settings.wgEndpointIps, entryHostIps: settings.entryHostIps };

  timing.step('build');
  // a group member set aside lately for not answering stays out (groupEvict.js: kept across a reconnect);
  // the chain relay's port: every TCP dial through a hop over a loopback socket (configBuilder.relayHopDials).
  // The last connect's two ports while they are free: the same plan then builds the same bytes and its
  // `-test` is the cached one (xrayManager.portKeeper; plan 02 W5)
  const [apiCtlPort, chainRelayPort] = await connectPorts.take(2);
  settings = Object.assign({}, settings, { groupSkip: groupEvict.skip(), apiCtlPort, chainRelayPort });
  // …and an internet over its data cap this period (multiWanMeter.js; a new period has cleared it by now)
  const mwSkip = mwQuota ? mwQuota.skip() : [];
  settings = Object.assign({}, settings, { multiWanSkip: mwSkip });
  // …and the users on the LAN, as the running app knows them (src/modules/lanUsers/ipc.js; null: off)
  settings = Object.assign({}, settings, { lanUsers: lanUsers ? await lanUsers.forBuild(settings, lanUsersBuildInput()) : null });
  // …and the apps with a config of their own under the sing-box TUN: a loopback
  // inbound each, on a free port (tunAppTargets.js; null: none — nothing changes)
  const perApp = await perAppStep.forConnect(settings, myTun);
  if (stale()) return abandoned;
  settings = Object.assign({}, settings, { appRoutes: perApp && perApp.appRoutes ? perApp.appRoutes : null });
  const { plan, label, entryAddrs, config, geoWarn, engine } = buildActive(serverId, settings);
  // Every address the core will dial by itself, for the tunnel's bypass.
  const pinnedIps = pinnedEntryIps(config, entryAddrs, settings);
  // A hard reconnect's block leaves exactly these reachable (hardReconnect):
  // told here, before the core starts, with the list the tunnel's bypass gets
  // below. It builds nothing and changes nothing in this connect.
  if (opts.onDials) {
    await opts.onDials({
      addrs: [...entryAddrs, ...resolverBypassIpsOf(config), ...echResolverIpsOf(config), ...pinnedIps, ...(perApp ? perApp.bypass : [])],
      pinned: [...Object.keys(settings.entryHostIps || {}), ...Object.keys(settings.wgEndpointIps || {})],
      tun: !!settings.tunMode
    });
    if (stale()) return abandoned;
  }
  // A JSON server set to run raw, said once per connect: run as written, or —
  // in a chain, advanced routing or the pool — used in its full form.
  for (const note of rawModeNotes(plan, settings, RAW_OPTS)) send('log', note);
  // IP and port values no core reads: left out of the config, and said (configBuilder.unreadableRuleNote; plan 06 O5)
  const unread = rawServerOf(plan, settings, RAW_OPTS) ? null : unreadableRuleNote(plan, settings);
  if (unread) send('log', unread);
  // What the window is told besides the log, on Windows (v1.16.3): each one a
  // toast once this connect stands. Said only — nothing below reads them.
  const notices = [];
  // Managed DNS off drops every resolver a routing target brings — a
  // corporate WireGuard's own DNS above all. The names inside that network
  // then never resolve, and nothing else in the log says why.
  if (settings.dnsManaged === false) {
    const corp = routedWgResolvers(plan, planServerIds(plan));   // the ones it dials (host/planInfo.js)
    if (corp.length) {
      send('log', {
        line: `Managed DNS is off, so the resolver of your WireGuard (${corp.join(', ')}) is not in this config and names inside that network will not resolve — turn Settings → DNS → "DNS managed by the app" back on`,
        level: 'warn'
      });
      if (process.platform === 'win32') notices.push({ id: 'corpDnsOff', servers: corp.join(', ') });
    }
  }
  if (process.platform === 'win32') notices.push(...connectHints(plan, { tun: !!settings.tunMode }));

  send('status', { state: 'connecting', serverId });

  timing.step('check');
  // Validate first so chain / advanced-routing mistakes surface as a clear
  // message instead of a config that crashes xray right after "connected".
  const check = await xray.validateWithFallback(config, engine);
  if (stale()) return abandoned;
  if (!check.ok) {
    // What to say, in the user's language — one text with the service's
    // (host/refusal.js; plan 01 A7: the desktop lacked "needs Xray-PattN" and
    // "the check did not finish"). Only Error.message survives the IPC
    // boundary, so the words ARE the signal: the renderer keys off the
    // (untranslated) product name in them. A property set here would be
    // dropped in transit — don't add one.
    const said = refusalOf(check, settings.lang === 'en' ? 'en' : 'fa');
    if (said.killed) {
      send('log', { line: 'The config check did not finish: ' + check.error, level: 'error' });
      throw new Error(said.message);
    }
    send('log', { line: 'Config rejected by xray: ' + check.error, level: 'error' });
    throw new Error(said.message);
  }
  const runEngine = check.engine;
  // A group on a core older than 26.4.25 and none newer installed
  // (xrayManager.validateWithFallback): it runs, but that core's loopback can
  // drop the end of a download through the group — what to update is said.
  if (check.groupCoreOld) {
    send('log', {
      line: settings.lang === 'en'
        ? `This config runs a group, and Xray ${check.coreVersion} can cut short the end of a download through it (fixed in ${check.need}) — update Xray under Settings → Required files`
        : `این کانفیگ گروه دارد و Xray ${check.coreVersion} ممکن است انتهای دانلودی را که از گروه می‌گذرد ببُرد (از ${check.need} درست شده) — از تنظیمات ← فایل‌های موردنیاز، Xray را به‌روز کن`,
      level: 'warn'
    });
  }

  timing.step('core');
  // Suppress the old instance's 'stopped' while switching servers so it isn't
  // mistaken for an unexpected drop (which would trip the kill switch) or flash
  // "disconnected" in the UI. Counted rather than set and cleared: reapplyConnection()
  // wraps the whole teardown+reconnect in the same flag.
  let ownCore = null;   // the core this call started, while it is still the one running
  xrayReloading++;
  try {
    if (await xray.start(config, runEngine)) ownCore = xray.proc;
    // where its control API listens, for a member set aside without a restart (groupLive.js)
    liveApi = config.api ? { port: settings.apiCtlPort, engine: runEngine } : null;
    // the per-app inbounds this core opened: the tunnel below is built to their ports, and a reload keeps them
    liveAppRoutes = settings.appRoutes || null;
    if (!stale()) liveDiagnostics = JSON.parse(JSON.stringify({ config, plan, socksPort: settings.socksPort, tunRequested: !!settings.tunMode }));
  } catch (e) {
    // start() watches for 1.2 s to catch a config that crashes the core on
    // startup. A disconnect landing inside that grace KILLS the process, so the
    // watcher reports "xray exited on startup" — a failure the user caused on
    // purpose, dressed as a config error. Propagating it paints an error toast
    // through the IPC handler, and through reapplyConnection() it emits
    // killswitch { engaged: true } AFTER doDisconnect() already disarmed the
    // block, so the banner claims the internet is blocked while the firewall is
    // open. Abandonment, not an error: answer like every other gate below.
    if (stale()) return abandoned;
    throw e;
  } finally {
    xrayReloading--;
  }
  // A disconnect that overtook this call (Cancel, pressed while connecting) tore
  // down what it found — but this call can have started things AFTER that
  // teardown ran. The core of a server switch above all: start() stops the old
  // core first, and the disconnect's own stop, waiting on the same exit, is
  // released after it, with the new core already spawned — nothing else would
  // ever stop that one. And the kill switch a switch arms (below), whose netsh
  // can land after the disconnect's disarm: the internet blocked behind a
  // window that says "disconnected". Both are undone here, and only for a
  // disconnect with nothing after it: a newer connect owns what it finds (its
  // own start() stops our core first, and it decides about the kill switch).
  const giveWay = async (armedHere = false) => {
    if (connGen === disconnectGen) {
      if (ownCore && xray.proc === ownCore) {
        xrayReloading++;   // ours, not a drop
        try { await xray.stop(); } catch { /* best effort */ } finally { xrayReloading--; }
      }
      if (armedHere) {
        try { await disarmKillSwitch(); } catch { /* best effort */ }
        send('killswitch', { engaged: false });
      }
    }
    return abandoned;
  };
  // The critical one. Writing activeServerId back here would resurrect the very
  // intent the user cancelled — and every side effect below would follow it.
  if (stale()) return giveWay();

  timing.step('store');
  // `activeServerId` is cleared by a disconnect; `lastServerId` survives it,
  // for "connect to the last server" at the next launch. One write for both:
  // each save serialises the whole store, fsyncs and renames, synchronously (plan 02 W13).
  store.assign({ activeServerId: serverId, lastServerId: serverId });
  pinWatch.setLive(directServers(plan));
  // Everything below is a connect-time side effect, so from here on the live
  // tunnel matches these settings exactly — record what it was built from.
  appliedSettings = snapshotApplied(getSettings());
  liveServerIds = planServerIds(plan);
  serverEditPending = false;
  liveMux = mux.ids.length ? mux : null;
  liveRouting = liveRoutingOf({ serverId, plan, profiles: getRoutingProfiles(), chains: getChains(), groups: getGroups() });

  timing.step('proxy');
  // The system proxy and the tunnel below side by side (plan 02 W9 (4)): one
  // writes the registry and tells WinINet, the other brings up the adapter,
  // its routes and its DNS — neither reads what the other writes. The order
  // that matters for a leak is inside the tunnel step and unchanged: the
  // switch's block before a live tunnel is replaced, the guard after the new
  // one is up. Awaited before the gate after the tunnel, which covers both; a
  // disconnect landing meanwhile restores the proxy after this enable
  // (sysproxy runs one operation at a time). Never rejects.
  const proxyStep = settings.systemProxy
    ? setSystemProxy(true, { host: '127.0.0.1', httpPort: settings.httpPort, socksPort: settings.socksPort })
      .then(() => send('log', { line: 'System proxy enabled', level: 'info' }),
        (e) => send('log', { line: 'System proxy failed: ' + e.message, level: 'error' }))
    : null;

  updateTray(true, label);

  timing.step('tunnel');
  // TUN mode (system-wide tunnel via sing-box, or tun2socks as the fallback —
  // see makeTun). Requires admin + the backend's files.
  let tunError = null;
  let guardError = null;
  let guardEngaged = false;
  let guardToken = null;      // receipt for this connect's guard session
  let switchArmed = false;    // the kill-switch block this connect put in for its own tunnel swap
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
      try {
        myTun.lang = settings.lang || 'fa';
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
          // The same gap a settings reapply has — the old tunnel goes below,
          // the new one is not up yet, and every app off the proxy leaves
          // direct meanwhile — sealed the same way: the kill switch, armed
          // here and lifted once this connect stands (below). A caller that
          // already holds a block (holdKillSwitch: a reapply, a recovery)
          // lifts its own.
          if (settings.killSwitch && !opts.holdKillSwitch) {
            const r = await armKillSwitch();
            switchArmed = !!(r && r.ok && r.added);
            if (switchArmed) {
              send('killswitch', { engaged: true });
              send('log', { line: 'Kill switch engaged for the server switch — internet blocked until the new tunnel is up', level: 'warn' });
            } else if (!(r && r.ok) && process.platform === 'win32') {
              send('log', { line: 'Kill switch could not be armed for the server switch (run as admin): ' + (r && r.error), level: 'warn' });
            }
          }
          // HOLD, never release. Releasing here put the adapters back on the
          // ISP's resolvers — and at the strict level took the firewall block
          // with them — for the whole rebuild, with no tunnel, which is the
          // very reason we are rebuilding. Holding keeps the override where it
          // is and only widens the firewall's holes to cover the server about
          // to be dialled; the engage below narrows them back again. The order
          // is a contract; it is written out above `class LeakGuard`.
          let hold = null;
          try {
            if (!tun?.managesDns) hold = await leakGuard.holdForReconnect({
              // (the per-app configs' servers too: under strict their holes must hold across the rebuild)
              excludes: await tunPlatform.resolveServerIps([...entryAddrs, ...pinnedIps, ...(perApp ? perApp.bypass : [])], { ipv6: true }).catch(() => []),
              token: guardToken
            });
          } catch {}
          // keepDns: the held override stays on the main service too (see reapplyConnection).
          if (process.platform === 'darwin') await myTun.stop({ keepDns: !!(hold && hold.held) });
          else { try { await myTun.stop(); } catch {} }
        }
        // The per-app split, decided once and told to the user when it is
        // refused — a rule that is silently dropped looks exactly like a rule
        // that is working (see tunApps.js for the order of the reasons).
        // The native macOS service calls itself 'sing-box' (a sing-box is what
        // it runs), but the app never writes that config — it hands the daemon
        // a fixed set of fields with no process rule in it. So the decision is
        // told what this really is, not what the backend calls itself.
        // Made before the build (perAppStep.forConnect): an app with a config of
        // its own rides a loopback inbound the core had to open.
        let tunApps = perApp ? perApp.apps : null;
        if (perApp && perApp.warn) send('log', { line: perApp.warn, level: 'warn' });
        // …unless this core has no such inbound (a TUIC / AnyTLS connection on
        // sing-box's own format, a JSON server run as written): those apps are
        // blocked — never left to a port nobody opened, never put on the connection
        const unserved = perApp && perApp.appRoutes ? appTargets.missingInbounds(config, perApp.appRoutes.inbounds) : [];
        if (unserved.length) {
          const b = appTargets.blockRoutes(tunApps, unserved.map(e => e.tag));
          tunApps = b.apps;
          if (b.names.length) send('log', { line: `Per-app routing: this connection's core cannot carry another config, so ${b.names.join(', ')} ${b.names.length > 1 ? 'are' : 'is'} blocked — connect through an Xray config to give them their own`, level: 'warn' });
        }
        // Read from the config that is actually about to run, not rebuilt from
        // the plan: `geoAssets` never travelled in `settings`, so the rebuilt
        // list could name a resolver the config does not have (or miss one it
        // does) — a hole in the exclusions either way, and wrong entirely for a
        // sing-box-format config, whose plan is not the one running.
        tunAdapterDns = adapterDnsServers(settings, hijacks ? dnsPeer : null);
        // Every sing-box TUN of ours: its loopback API (127.0.0.1, a fresh secret per tunnel), read by the
        // Logs page's Connections tab (connectionsWatch.js) and the Users page's hotspot check
        // (src/modules/lanUsers/hotspot.js). The backend keeps it where sing-box can name a connection's
        // program (tunSingbox.js WATCH_PLATFORMS); tun2socks and the native macOS service have no such API.
        const tunWatch = myTun.backendId === 'sing-box' && !myTun.native
          ? { port: (await getFreePorts(1))[0], secret: require('crypto').randomBytes(16).toString('hex') } : null;
        // The addresses this connect resolved itself (pinnedIps: the WireGuard
        // endpoints, the entry servers' names) are what the core will dial
        // DIRECTLY (a peer dialled through a chain rides the hop and needs
        // nothing here, but one dialled on its own would loop back into the
        // tunnel it is building) — kept off it even when the backend's own
        // lookup of a name answers otherwise, or nothing, under a held rebuild.
        // The strict guard firewalls the physical adapter, so the resolver the
        // core fetches an ECH config from needs its hole too (configBuilder:
        // its socket is bound to the NIC — elsewhere that alone is enough).
        // The per-app configs' entry servers and WireGuard endpoints are dialled
        // directly too, like the connection's — unless this core carries none of them.
        const appHoles = perApp && unserved.length < (perApp.appRoutes ? perApp.appRoutes.inbounds.length : 0) ? perApp.bypass : [];
        const echHoles = settings.leakGuard === 'strict' ? echResolverIpsOf(config) : [];
        await myTun.start(settings.socksPort, [...entryAddrs, ...resolverBypassIpsOf(config), ...echHoles, ...pinnedIps, ...appHoles],
          tunAdapterDns,
          { ipv6: !!settings.ipv6, strict: settings.leakGuard === 'strict', apps: tunApps, watch: tunWatch, sniff: !!settings.siteUsage,
            // sing-box 1.14+: the app's DNS unless the user left it to sing-box — never under the strict guard
            dnsPolicy: settings.leakGuard !== 'strict' && settings.singboxDns === 'core' ? 'core' : 'app' });   // tun2socks ignores the 4th
        send('log', { line: 'TUN mode active (whole system)', level: 'info' });
        if (tunApps) send('log', { line: appTargets.describeApps(tunApps, (tag) => perApp.labels[tag]), level: 'info' });
        if (settings.leakGuard === 'strict' && myTun.backendId !== 'sing-box') {
          send('log', { line: 'Strict guard on the tun2socks backend: no strict_route and IPv4-only firewall rules — install sing-box for the guard the setting promises', level: 'warn' });
        }
      } catch (e) {
        tunError = e.message;
        if (process.platform === 'darwin' && myTun.active) throw e;
        send('log', { line: 'TUN start failed: ' + e.message, level: 'error' });
      }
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
          // NOT gated on the ipv6 setting. The tunnel peer answers on either
          // family, and gating it left every physical adapter holding its ISP's
          // IPv6 resolvers — which are on-link, so they never meet the tunnel's
          // default route and leak every name a v6-capable app looks up.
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
        // The receipt for THIS session. A connect that is later overtaken
        // presents it to release(), so it can only undo its own guard — never
        // the one belonging to the connect that overtook it.
        guardToken = (res && res.token) || guardToken;
        dnsGuardWatch?.start(guardToken);
      } catch (e) {
        // Not fatal — the tunnel is up and carrying traffic, the adapters just
        // kept their own resolvers. Deliberately NOT tunError: that one means
        // "no tunnel", and the network-change recovery retries the whole
        // connection on it.
        // An engage that failed after writing its state hands its receipt
        // over on the error: that session is still ours to undo.
        guardToken = (e && e.token) || guardToken;
        guardError = e.message;
        send('log', { line: 'Leak guard failed: ' + e.message + ' — the tunnel is up, but the physical adapters keep their own DNS', level: 'error' });
      }
    }
    // No tunnel at the end of this connect after all (its start failed, the
    // backend is missing) — but a switch or a rebuild HELD the guard for one:
    // every adapter would stay on the loopback hold with nothing behind it,
    // and "connected, proxy only" raises no banner to give them back. The
    // guard is only ever for a tunnel (see releaseStrandedGuard). Not inside
    // a recovery that will retry it (a tunnel that could have worked — the
    // same question as runRecovery's tunRetryable): the hold stays until it
    // comes back or the give-up, whose banner offers the resolvers back.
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
      // Its receipt too: a disconnect landing during the lookup above released
      // the guard BEFORE this engage, and the gate below then had no receipt to
      // give the block back with — UDP stayed blocked after the Cancel.
      guardToken = (udp && udp.token) || guardToken;
    } catch (e) {
      guardError = e.message;
      send('log', { line: 'UDP block failed: ' + e.message + ' — WebRTC can still reveal your address in proxy mode', level: 'error' });
    }
  }
  // the system proxy, set beside the tunnel (above): done before this gate decides for both
  if (proxyStep) await proxyStep;
  // tun.start() is the longest await here (a PowerShell round trip on Windows, a
  // password prompt on macOS) — the likeliest place for a disconnect to land.
  if (stale()) {
    // Everything this call started belongs to an intent that no longer
    // exists. The release carries THIS call's receipt: without one it would
    // also undo the guard of the connect that overtook us — on a tunnel that
    // is up and carrying traffic — and delete the state file with it, leaving
    // nothing to restore at the real disconnect. An engage that threw AFTER
    // writing the state file hands its receipt over on the error (see the
    // catch above). No receipt at all: this call engaged nothing of its own,
    // and a release without one is unconditional — so there is none.
    // The tunnel goes too — doDisconnect()'s own tun.stop() may well have run
    // BEFORE this call's start() finished, which would leave the backend
    // holding the machine's default routes while the UI says 'disconnected'.
    if (guardToken) await leakGuard.release({ token: guardToken }).catch(() => {});
    if (myTun && myTun.active) { try { await myTun.stop(); } catch {} }
    return giveWay(switchArmed);
  }

  timing.step('lan');
  // LAN sharing: open the firewall on Windows + report the address other
  // devices should point their proxy at.
  let lan = null;
  if (settings.allowLan) {
    lan = { ip: lanIp(), socksPort: settings.socksPort, httpPort: settings.httpPort };
    const fw = await addLanFirewall(settings.socksPort, settings.httpPort);
    if (process.platform === 'win32') {
      if (fw.ok) send('log', { line: `LAN sharing on — firewall opened for ports ${settings.socksPort}/${settings.httpPort} to the local subnet on private networks (if other devices cannot connect, set this network to Private in Windows)`, level: 'info' });
      else send('log', { line: 'LAN firewall rule failed (run as admin to allow it): ' + fw.error, level: 'warn' });
    }
  } else {
    await removeLanFirewall();
  }
  timing.step('switch');
  // The server switch's own block (see the tunnel rebuild above) goes the way
  // a settings reapply's does: once this connect stands — not over a core
  // that died (its drop rebuilds under it), and not for an intent a newer
  // connect overtook (theirs to decide; a disconnect's is giveWay's).
  if (switchArmed && !stale() && xray.running) {
    await disarmKillSwitch();
    send('killswitch', { engaged: false });
    send('log', { line: 'Kill switch released — tunnel is back up', level: 'info' });
  }
  // Last gate before the irreversible half: the watchers and the 'connected'
  // status. Past this line nothing awaits, so nothing can overtake us.
  // A disconnect that landed during the LAN rule above may have removed it
  // before it was added: gone again with the rest.
  if (stale()) {
    if (settings.allowLan && connGen === disconnectGen) { try { await removeLanFirewall(); } catch {} }
    return giveWay(switchArmed);
  }
  // The core only had to survive start()'s grace period; the tunnel and the
  // guard took seconds more. One that died in between is not a connection —
  // calling it one told a recovery it was done, and lifted the kill switch over
  // nothing. Its drop (onConnectionDrop) waits for this call, then rebuilds.
  if (!xray.running) throw new Error(settings.lang === 'en' ? 'The core exited while the connection was being set up' : 'هسته هنگام برقراری اتصال بسته شد');

  timing.step('finish');
  // Start live traffic stats
  stats.apiPort = settings.apiPort;
  stats.skipTags = rawServerOf(plan, settings, RAW_OPTS) ? dialerTagsOf(config) : null;
  // the groups it runs, member by member, for the window's live view (groups-ui/design.md §3)
  stats.groupMap = config.groupTags || null;
  groupHealth.reset();
  liveMwSplit = config.multiWanSplit || null;   // …and its split outbounds, for each internet's bytes
  groupEvict.reset(plan);
  wgHops.reset(plan);
  watchWgSilence(config);
  // A fresh core starts its counters at zero, so the meter has to be told —
  // otherwise the first poll of the new session reads as growth on the old one
  // and a whole session is credited twice. The plan must be set before the
  // first tick, or those bytes belong to nobody.
  if (usage) { usage.reset(); usage.setPlan(plan, serverId); }
  // the same for each internet's bytes, and the caps are held to what this core was built without
  if (mwQuota) mwQuota.reset(mwSkip);
  stats.start(statsCadence());

  // Keep process routes fresh while connected (opt-in; briefly reloads xray).
  startProcWatcher();
  // Watch for the machine's network moving under the live tunnel. Every reconnect
  // comes through here too (a settings apply, or our own recovery), so keep a
  // watcher that is already running: its baseline is the network the tunnel was
  // built for, and a change it noticed mid-rebuild is still queued on it —
  // replacing it here would adopt the NEW network as normal and leave a tunnel
  // built for the old one with nothing left to notice.
  if (!netWatcher) startNetWatcher();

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

  routeWatch.start(rawServerOf(plan, settings, RAW_OPTS) ? null : deadRouteNotice(plan, settings, getChains()), settings.socksPort);
  updateOverlay('on');
  send('status', {
    state: 'connected', serverId, server: byId(serverId) || null, label, engine: runEngine,
    tun: tun.active, tunError, guardError, geoWarn, lan, pendingReconnect: pendingKeys(),
    notices: tun.active ? notices : notices.filter((n) => !needsTun(n))
  });
  if (settings.logLevel === 'debug') send('log', { line: timing.line('connect timings'), level: 'info' });
  // `tunError` is the one failure this function does NOT throw for: TUN is a
  // best-effort upgrade and we stay connected proxy-only without it. Callers
  // that must know whether the WHOLE system is tunnelled (the network-change
  // recovery) can only find out from here — the status event above is fire and
  // forget. The renderer ignores this value; it only awaits the call.
  return { ok: true, tunError };
}

/**
 * Reconnect-relevant settings the user changed since the live tunnel was built
 * — and 'servers' for an edit of one it dials, 'routingProfiles' / 'chains' for an
 * edit of the routing profile / a chain it was built from.
 */
function pendingKeys() {
  const keys = pendingReconnectKeys(appliedSettings, getSettings());
  if (appliedSettings && serverEditPending) keys.push('servers');
  if (appliedSettings) for (const k of routingPendingKeys(liveRouting, getRoutingProfiles(), getChains(), getGroups())) if (!keys.includes(k)) keys.push(k);
  return keys;
}

/**
 * Multi-internet: the bytes each internet carried (multiWanMeter.js) into the
 * usage file — lazily, so the write of the per-config totals that follows it
 * on a disconnect, a reapply and a quit carries it: one write, not two.
 */
function flushMultiWan() {
  if (!mwQuota || !usageStore || !mwQuota.dirty) return;
  usageStore.setLazy('multiWanUsage', mwQuota.saved());
  mwQuota.markSaved();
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
 * Windows (v1.16.3): what this PC does to a plan that the plan itself cannot
 * show (connectNotices.js) — a WireGuard identity the plan uses that another
 * stored record also holds (W1), and a local network inside a private range
 * advanced routing sends to a tunnel (W4). Each is a line here; those that can
 * be the cause (forWindow) also go, through the 'connected' status, to the
 * window as a toast — a LAN inside a broad range that holds nothing the target
 * needs stays an info line. W4 is about the TUN's routes, so it is asked only
 * of a connect that asks for the tunnel (`tun`); proxy mode sends private
 * ranges around the proxy anyway. Nothing is changed. A hint must never cost a
 * connect: whatever goes wrong in here is swallowed.
 */
function connectHints(plan, { tun = false } = {}) {
  const out = [];
  try {
    const found = sharedWgIdentities(planServerIds(plan), store.get('servers', []), store.get('subscriptions', []));
    if (tun && plan && plan.mode === 'advanced') {
      // our own adapters (an earlier tunnel still up on a server switch) are not "your local network"
      const own = [TUN_LOCAL_IP, String(TUN_ADDR4).split('/')[0]];
      const lans = localSubnets(os.networkInterfaces(), (name, address) => isOwnTunInterface(name) || own.includes(address));
      const chains = getChains();
      // the rules as stored (the routing profile's), not the connect's resolved process rules
      const profile = getRoutingProfiles().find(p => p.id === plan.profileId);
      found.push(...lanOverlaps(lans, profile ? profile.rules : getSettings().routeRules, (tg) => routeTargetName(tg, plan, chains), (tg) => targetNeeds(tg, plan)));
    }
    for (const n of found) {
      send('log', { line: noticeLine(n), level: noticeLevel(n) });
      if (forWindow(n)) out.push(n);
    }
  } catch { /* said nothing; the connect goes on exactly as before */ }
  return out;
}

/**
 * Apply settings that are baked into the running tunnel, by tearing the
 * connection down and building it again from the current settings. xray-core has
 * no hot reload, so this is the only honest way to apply them.
 *
 * When the kill switch is on, the firewall block is armed BEFORE the teardown and
 * lifted only once the new tunnel is up: the gap between the two is exactly when
 * traffic would otherwise escape unproxied, which is what the kill switch exists
 * to prevent. If the reconnect fails the block deliberately STAYS engaged — the
 * UI shows the disarm banner, so restoring the internet is the user's call.
 */
async function reapplyConnection(opts = {}) {
  const serverId = store.get('activeServerId', null);
  // (a hard reconnect also rebuilds over a core that is gone: the teardown then finds little to stop)
  if (!serverId || !xray || (!xray.running && !opts.hard)) return { ok: false, error: 'not connected' };

  // The teardown below is several awaits long and doConnect()'s own token cannot
  // cover it — that token is taken AFTER the teardown, so it is the newest
  // generation by definition and sees nothing. A disconnect landing in this
  // window bumps connGen, clears activeServerId and emits 'disconnected', and
  // the rebuild would then quietly write the serverId captured above back, bring
  // TUN up and report connected: the user's disconnect undone. It is also the
  // likeliest window there is — the tray's Disconnect item is live throughout,
  // and with the kill switch on, the banner this function arms below offers
  // "Unblock internet", whose button calls exactly that.
  const gen = connGen;

  const lang = getSettings().lang === 'en' ? 'en' : 'fa';
  let armed = false;
  // A hard reconnect blocks whatever the kill-switch setting says (the owner's
  // D1), with the block the core can work under (armScopedBlock; D2).
  if (getSettings().killSwitch || opts.hard) {
    const r = opts.hard ? await armScopedBlock(opts.hard.allow) : await armKillSwitch();
    armed = !!(r && r.ok);
    if (armed && opts.hard) hardBlock = true;
    // A disconnect (Cancel) that landed during the arm has already said
    // 'disconnected': a 'connecting' after it put the window back on
    // "Connecting…" for good, over nothing. And its disarm may have run before
    // this netsh added the rule — the internet blocked behind a window that says
    // disconnected — so a block put in for a disconnect's machine is lifted
    // again. A newer connect decides about the kill switch itself.
    if (gen !== connGen) {
      if (armed && connGen === disconnectGen) { try { await disarmKillSwitch(); } catch {} send('killswitch', { engaged: false }); }
      return { ok: false, stale: true };
    }
    // `pending`: a rebuild's own block, a few seconds long — the window raises its banner only if it stays (a failure)
    send('killswitch', Object.assign({ engaged: armed, error: r && r.error }, opts.hard ? { why: 'reconnect', pending: armed } : {}));
    if (armed) send('log', { line: opts.hard ? `Internet blocked for the rebuild (${r.scoped ? 'only the VPN servers and the DoH resolvers stay reachable' : 'everything, until the tunnel is up'}) — lifted once the tunnel is back and answers` : 'Kill switch engaged for a settings reconnect — internet blocked until the tunnel is back', level: 'warn' });
    else if (process.platform === 'win32' && (getSettings().killSwitch || !hardBlockWarned)) {
      hardBlockWarned = true;   // with the setting off: said once, not at every rebuild of a session that is not elevated
      send('log', { line: 'Kill switch could not be armed for the reconnect (run as admin): ' + (r && r.error), level: 'warn' });
    }
  }

  send('status', { state: 'connecting', serverId });

  // The restart is intentional — don't let it look like an unexpected drop (which
  // would arm the kill switch a second time and log a scary line).
  xrayReloading++;
  try {
    stopProcWatcher();
    if (stats) stats.stop();
    // Flush before the counters go away, then reset: the next core starts at
    // zero and must not be read as growth on this one.
    if (usage) { usage.tick(null); if (usage.dirty) { usageStore.set('totals', usage.totals); usage.markSaved(); } usage.reset(); }
    // HOLD the guard across the gap; do NOT give the adapters their own
    // resolvers back. This is the leak the owner reported: releasing here left
    // every lookup going to the ISP — and at the strict level the outbound
    // block gone too — for the whole rebuild, which is 5-30s per attempt and
    // over a minute across the backoff. The kill switch was supposed to seal
    // it, but it is off by default and Windows-only.
    //
    // Holding does mean names stop resolving while the tunnel is down: the
    // adapters point at a peer that routes nowhere. That is the correct
    // failure — closed, not open — and if the retries are given up on, the
    // banner offers the way out (see runRecovery).
    let hold = null;
    try {
      if (leakGuard) {
        // The same server is being rebuilt, so its entry addresses are already
        // in the held state's exclude list — hold merges rather than replaces,
        // so passing them again is cheap and idempotent under retries. Built
        // from the plan rather than a captured variable: this function has only
        // the serverId. Only the strict level has holes to widen, and a name is
        // not asked of the OS for them: every recovery comes through here, on
        // a network that just died, where a lookup takes seconds per attempt.
        // What the last connect pinned stands in for the names it pinned.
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
    // again: switched off, the machine's own (or no) proxy was live for the
    // whole gap — every browser direct — and the journal was spent and taken
    // afresh. Kept, it points at our port while the core restarts: closed,
    // not open. Only a proxy switched OFF in the settings is restored here.
    if (!getSettings().systemProxy) { try { await setSystemProxy(false, {}); } catch {} }
    try { await removeLanFirewall(); } catch {}
    if (xray) await xray.stop();
  } finally {
    xrayReloading--;
  }

  // A disconnect (or a newer connect) overtook the teardown. Everything this
  // function would rebuild belongs to an intent that no longer exists, so stop
  // here — before doConnect() takes a token that could not detect it. The kill
  // switch is the newer operation's too: doDisconnect() disarms it itself, and
  // releasing it here could unblock a machine that operation chose to keep shut.
  if (gen !== connGen) return { ok: false, stale: true };

  // A hard reconnect's own step between the teardown and the connect (the hello cut, asked again by hand).
  if (opts.hard && opts.hard.beforeConnect) {
    await opts.hard.beforeConnect();
    if (gen !== connGen) return { ok: false, stale: true };
  }

  let r;
  try {
    r = await doConnect(serverId, Object.assign({ holdKillSwitch: armed, recovery: !!opts.recovery }, opts.hard ? { onDials: opts.hard.onDials } : {}));
  } catch (e) {
    appliedSettings = null;
    // the proxy kept above must not stay aimed at a core that did not come back
    try { await setSystemProxy(false, {}); } catch {}
    if (armed) {
      send('log', { line: 'Reconnect failed — the internet stays blocked by the kill switch: ' + e.message, level: 'error' });
      // (inside a recovery the banner waits for the give-up: the next attempt is seconds away)
      send('killswitch', Object.assign({ engaged: true }, opts.hard ? { why: 'reconnect', pending: !!opts.recovery } : {}));
    }
    // Inside a recovery the attempt's failure is no "error" for the window:
    // runRecovery says "reconnecting" with the next wait at once (service.js
    // has the same; plan 01 A6). A rebuild by hand says it.
    if (!opts.recovery) send('status', { state: 'error', message: e.message });
    return {
      ok: false,
      killSwitchEngaged: armed,
      error: (lang === 'en' ? 'Reconnect failed: ' : 'اتصال مجدد ناموفق بود: ') + e.message
    };
  }

  // A disconnect overtook the connect: it emitted nothing and started nothing, so
  // neither may we. The newer operation owns the kill switch as well —
  // doDisconnect() disarms it itself, and releasing it here could unblock the
  // machine at a moment that operation chose to keep blocked.
  if (r && r.stale) return { ok: false, stale: true };

  // (a hard reconnect lifts its own block, once the tunnel it built answers: hardReconnect)
  if (armed && !opts.hard) {
    await disarmKillSwitch();
    send('killswitch', { engaged: false });
    send('log', { line: 'Kill switch released — tunnel is back up', level: 'info' });
  }
  // Pass doConnect()'s one non-throwing failure through: the tunnel is up but
  // TUN is not, so this is not a complete reconnect for whoever asked for one.
  return Object.assign({ ok: true, tunError: (r && r.tunError) || null }, opts.hard ? { armed } : {});
}

/**
 * The hard reconnect (the reconnect plan, H1–H4): what Disconnect + Connect
 * fixes, with the traffic held for the whole gap. One function for the
 * Reconnect button, a settings apply and every automatic recovery:
 *
 *   by hand: end the recovery in flight — its pending retry, its queued
 *     trigger and its lock, which has no timeout (a stuck PowerShell held it
 *     for good and every later trigger only queued) — and start the network
 *     watcher afresh (its busy flag has none either);
 *   block: the firewall, whatever the kill-switch setting says (D1). Under TUN
 *     the scoped block — only what the core dials by itself and the DoH
 *     resolvers stay reachable — so the lookups below are fresh and the verify
 *     runs under it; otherwise the blanket rule (armScopedBlock; D2);
 *   the existing teardown and the existing connect, unchanged
 *     (reapplyConnection → doConnect): the guard held, the tunnel, the core,
 *     the bypass and the bindings rebuilt. The entry servers' names are asked
 *     afresh there (withEntryHostIps): the DoH holes are what lets them answer
 *     under the held guard, where they used to fall back to the last addresses;
 *   the hello cut asked again (by hand, with no tunnel of ours up);
 *   verify: the question the route watch asks, of the tunnel just built —
 *     only for a plan it would watch (deadRouteNotice: never an advanced plan
 *     with a direct or block default, a pool, a split-tunnel WireGuard, a
 *     config run as written);
 *   lift. The scoped block after the verify; the blanket one before it (the
 *     core cannot reach its server under it) and put back on a miss.
 *
 * A failure keeps the block and the guard and says so (H4; D3): the banner's
 * Retry comes back here, its Unblock is a disconnect. Inside a recovery a miss
 * is a failed attempt for runRecovery's backoff — except the rebuild of a
 * stall, which is kept as built (rebuildPolicy.js retryVerifyMiss).
 *
 * Staleness: reapplyConnection's and connectOnce's own gates (connGen), then
 * `moved()` after every await here — a newer hard reconnect (hardGen), a
 * connect or a disconnect (connGen) owns the block and the last word.
 *
 * @param {string} reason  'user' | 'settings' | a recovery's reason
 * @param {{ byHand?: boolean, recovery?: boolean, needCore?: boolean, attempt?: number }} [opts]
 *   `needCore`: answer "not connected" over a core that is gone (a settings
 *   apply: the pending retry is what brings that one back).
 * @returns {Promise<{ ok: boolean, tunError?: string|null, stale?: boolean, error?: string, verifyFailed?: boolean, blockHeld?: boolean }>}
 */
async function hardReconnect(reason, opts = {}) {
  const serverId = store.get('activeServerId', null);
  if (!serverId || !xray || (opts.needCore && !xray.running)) return { ok: false, error: 'not connected' };
  const byHand = !!opts.byHand;
  const recovery = !!opts.recovery;
  const hg = ++hardGen;
  if (byHand) {
    drops.reset();            // the user asked: a full budget again, and the next stall may be rebuilt at once
    endPendingRecovery();     // this rebuild is the one a pending retry would make
    recoverGen++;             // a recovery that hung no longer owns the lock…
    recovering = false;       // …and no later trigger queues behind it
    if (netWatcher) startNetWatcher();
    connGen++;                // whatever connect or rebuild is in flight gives way at its next gate
  }
  const s = getSettings();
  const isV4 = (a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(a == null ? '' : a));
  // (IPv6 is blocked whole under the scoped block: a DoH resolver there is simply not asked meanwhile)
  const doh = dohIpsOf(s.dnsRemote).filter(isV4);
  // The first scope, before this connect has resolved anything: what the live
  // tunnel's bypass holds and the addresses the last connect pinned, so the
  // lookups can reach DoH and a cert pin or a mux test its server. connectOnce
  // names the exact list before the core starts (onDials). Proxy mode: null —
  // the core asks the system resolver for its server, which no list covers.
  let allow = null;
  if (s.tunMode) {
    let names = [];
    try {
      const built = buildPlan(serverId, s);
      names = [...(built.entryAddrs || []), ...wgEndpointHosts(built.plan)];
    } catch { /* the connect reports a plan that cannot be built */ }
    allow = [...doh, ...((tun && tun.excludeIps) || []), ...names.flatMap((a) => lastEntryHostIps.get(a) || lastWgEndpointIps.get(a) || [a])].flat().filter(isV4);
  }
  const onDials = async ({ addrs, pinned, tun: underTun }) => {
    if (hg !== hardGen || !blockHeldForReconnect() || !underTun) return;
    const scope = dialScope(addrs, pinned);
    const wasScoped = !!killScope;
    const r = await armScopedBlock(scope.unresolved.length ? null : [...doh, ...scope.ips]);
    if (hg !== hardGen) return;
    if (!(r && r.ok)) send('log', { line: 'The rebuild’s block could not be set to this connection’s servers — it stays as it was: ' + (r && r.error), level: 'warn' });
    else if (wasScoped && !r.scoped && !scopeRefused) send('log', { line: 'This connection dials a server the scoped block cannot name (an IPv6 address, or a name that did not resolve) — everything is blocked until the tunnel is up', level: 'info' });
  };
  const beforeConnect = async () => {
    // Asked by hand, with no tunnel of ours up, and only under the scoped
    // block: its DoH holes are where the samples live; under the blanket rule
    // nothing answers and the last answer stands. With no block at all the
    // connect asks by itself.
    if (!byHand || hg !== hardGen || !blockHeldForReconnect() || !killScope || (tun && tun.active)) return;
    const reads = await pathReadsHello();
    if (hg !== hardGen) return;
    if (reads !== null && reads !== pathCut) {
      pathCut = reads;
      send('log', { line: reads ? 'This network reads the names in TLS hellos on the way out, so a config could reach the real site instead of its own server: hellos are cut from here on' : 'This network no longer reads names on the way out: TLS hellos go whole again', level: 'info' });
    }
  };

  const res = await reapplyConnection({ recovery, hard: { allow, onDials, beforeConnect } });
  if (res && res.stale) return res;
  if (hg !== hardGen) return { ok: false, stale: true };
  // Failed: the block and the guard stay (H4). By hand reapplyConnection has
  // said the error and raised the banner; a recovery's backoff decides the rest.
  if (!res || !res.ok) return Object.assign({ ok: false }, res, { blockHeld: blockHeldForReconnect() });

  // The connection this verdict is about: connectOnce moved connGen to its own.
  const built = connGen;
  const moved = () => hg !== hardGen || built !== connGen || userDisconnecting || isQuitting;
  const lift = async (line) => {
    if (!blockHeldForReconnect()) return;
    await disarmKillSwitch();
    send('killswitch', { engaged: false });
    send('log', { line, level: 'info' });
  };
  // A TUN that did not come up over a live proxy is doConnect's one soft
  // failure: nothing to verify. A recovery that will retry it (the question
  // runRecovery's tunRetryable asks) keeps the block for that; anything else
  // is the connection the user gets — proxy only, as before.
  if (res.tunError) {
    if (!(recovery && tun.isAvailable() && tun.isElevated())) await lift('Kill switch released — the proxy is back up (no tunnel)');
    return { ok: true, tunError: res.tunError };
  }
  const live = liveDiagnostics;
  const eff = Object.assign({}, s, appliedSettings || {});
  const watched = live && live.plan && !rawServerOf(live.plan, eff, RAW_OPTS) ? deadRouteNotice(live.plan, eff, getChains()) : null;
  if (!watched) {
    await lift('Kill switch released — tunnel is back up');
    return { ok: true, tunError: null };
  }
  // The blanket rule: the core cannot reach its server under it, so it is
  // lifted now that the tunnel is up, and the verify runs after (D2's fallback).
  let liftedFirst = false;
  if (blockHeldForReconnect() && !killScope) {
    liftedFirst = true;
    await lift('Kill switch released — tunnel is up, checking that it answers');
    if (moved()) return { ok: false, stale: true };
  }
  const verdict = await verifyTunnel({ probe: () => probeRoute(live.socksPort), stale: moved });
  if (verdict === 'stale') return { ok: false, stale: true };
  if (verdict === 'ok') {
    await lift('Kill switch released — tunnel is back up and answers');
    return { ok: true, tunError: null };
  }
  // A miss. The rebuild of a stall is no worse than what it replaced: kept, and
  // the stall gap decides when the next one may run (no third policy).
  if (recovery && !drops.retryVerifyMiss(reason, opts.attempt || 0)) {
    send('log', { line: `The rebuilt connection does not answer either (${watched.name || 'the way out'}) — kept as built; not rebuilt again for a while`, level: 'warn' });
    await lift('Kill switch released — the tunnel is up (it carries the traffic, answering or not)');
    return { ok: true, tunError: null, unverified: true };
  }
  if (liftedFirst) {
    const r = await armKillSwitch();
    if (moved()) {
      // a disconnect that landed during the add has lifted, or is about to lift, a rule it never saw
      if (r && r.ok && r.added && connGen === disconnectGen) { try { await disarmKillSwitch(); } catch {} send('killswitch', { engaged: false }); }
      return { ok: false, stale: true };
    }
    if (r && r.ok) hardBlock = true;
  }
  const held = blockHeldForReconnect();
  const en = s.lang === 'en';
  send('log', { line: `The connection was rebuilt but ${watched.name || 'its way out'} does not answer${held ? ' — the internet stays blocked so nothing leaks: Retry, or Unblock internet' : ''}`, level: 'error' });
  if (held) send('killswitch', { engaged: true, why: 'reconnect', pending: recovery });
  // by hand this is the last word; a recovery says "reconnecting" with its next wait, or gives up, by itself
  if (!recovery) reportReconnectFailed('verify-failed', { ok: false });
  return {
    ok: false, verifyFailed: true, blockHeld: held, killSwitchEngaged: held,
    error: en ? 'Reconnected, but the server does not answer' : 'اتصال دوباره ساخته شد ولی سرور جواب نمی‌دهد'
  };
}

/** The verify's question (hardReconnect): the route watch's request, with less patience per ask. */
async function probeRoute(port) {
  return !!(await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/generate_204', timeout: 6000 })).ok;
}

/**
 * The tunnel is up and passes nothing (the route watch's second miss in a
 * row, and every second one after it): rebuilt by the recovery as
 * 'tunnel-stalled' — the stall watch the router always had (H3; D6). Within
 * the one policy (rebuildPolicy.js): at most one such rebuild per ten
 * minutes, counted in the drops' budget, and only where a drop is rebuilt at
 * all (automatic reconnect on). Refused, nothing changes: the notice stands,
 * the tunnel stays as it is — up, so nothing leaves around it.
 */
function onRouteStalled() {
  if (!canReload() || conn.state !== 'connected' || !store.get('activeServerId', null)) return;
  if (!getSettings().autoReconnectOnNetworkChange) return;
  const gap = drops.takeStall();
  if (!gap.ok) return;   // rebuilt for this lately: the notice is what the window has
  if (!drops.take()) {
    send('log', { line: 'The connection does not answer and has been rebuilt too often lately — not rebuilt again until you reconnect', level: 'warn' });
    return;
  }
  send('log', { line: 'The tunnel is up but nothing passes through it — rebuilding the connection', level: 'warn' });
  recoverFromNetworkChange(STALLED).catch((e) => send('log', { line: 'Recovery of the stalled tunnel failed: ' + ((e && e.message) || e), level: 'error' }));
}

/**
 * Rebuild + restart ONLY xray for the currently active target. Used by the
 * process-routing watcher when a routed app reaches new destinations, and by
 * the group set-aside (groupEvict.js). Leaves TUN / system proxy / stats in
 * place — xray-core has no hot routing reload, so a brief xray restart is the
 * only way to apply changed routing rules. Through queueReload only (one at a
 * time). → true when the core was restarted; false when there was nothing to
 * reload or a connect, a disconnect or a recovery came first.
 */
async function rebuildActiveConfig(why) {
  const serverId = store.get('activeServerId', null);
  if (!serverId || !xray.running) return false;
  const gen = connGen;
  // What the live tunnel was built with, not a change still waiting for Apply
  // (settingsMeta.js): a pending port, DNS or routing change written into the
  // core here would leave the TUN, the system proxy and the poller on the old one.
  const base = appliedSettings ? Object.assign({}, getSettings(), appliedSettings) : getSettings();
  let settings = await effectiveSettings(serverId, base);
  // the group members set aside for not answering stay out (groupEvict.js); the chain relay's port (see doConnect)
  const [freePort, chainRelayPort] = await getFreePorts(2);
  settings = Object.assign({}, settings, { groupSkip: groupEvict.skip(), apiCtlPort: liveApi ? liveApi.port : freePort, chainRelayPort });
  // …and the internets over their data cap this period (multiWanMeter.js) — the reload it asks for is this one
  const mwSkip = mwQuota ? mwQuota.skip() : [];
  settings = Object.assign({}, settings, { multiWanSkip: mwSkip });
  // …and the users on the LAN as they are now (src/modules/lanUsers/ipc.js) — a reload they ask for is this one
  settings = Object.assign({}, settings, { lanUsers: lanUsers ? await lanUsers.forBuild(settings, lanUsersBuildInput()) : null });
  // …and the per-app inbounds the live tunnel routes apps to, on the same ports
  // (the tunnel is not rebuilt); a config deleted since the connect is blocked now
  settings = Object.assign({}, settings, { appRoutes: perAppStep.forReload(liveAppRoutes) });
  // Keep the binding the live connection was built with (see doConnect): the
  // tunnel stays up across this reload, and asking the OS now would name it.
  if (liveDirectInterface) settings = Object.assign({}, settings, { directInterface: liveDirectInterface });
  // …and the addresses it pinned: the tunnel's bypass names exactly these, and
  // a name asked again now could answer another (see doConnect)
  if (livePins) settings = Object.assign({}, settings, livePins);
  // …and what it muxed: a reload is no new connect, and tests nothing
  if (liveMux) settings = Object.assign({}, settings, { muxServerIds: liveMux.ids });
  // `plan` too: the usage meter needs it to attribute the new core's bytes
  const { plan, config, engine } = buildActive(serverId, settings);
  // The check runs BEFORE the flag below goes up: it is a process of its own
  // (`-test`) and stops nothing. With the flag up over it, a live core that
  // died by itself meanwhile was taken for the reload's own stop: no kill
  // switch, no recovery, and the gate below then stood down ("no core
  // running") without a word — the TUN, the DNS override and the proxy aimed
  // at nothing under a window that said connected. Outside it, that death is
  // the drop it is (onStatus → 'core-exited'), and this reload gives way.
  const check = await xray.validateWithFallback(config, engine);
  if (!check.ok) throw new Error(check.error);
  // a connect, a disconnect or a recovery came meanwhile: it owns the core now
  if (gen !== connGen || userDisconnecting || recovering || !xray.running) return false;
  // A Disconnect that comes while the core is restarting: it marks
  // disconnectGen, and a connect made since moves connGen away from it.
  const overtaken = () => gen !== connGen && connGen === disconnectGen;
  // Suppress the transient 'stopped' status from the old instance so the UI
  // doesn't flash "disconnected" during the reload: from here to the end of
  // start(), the old core's stop is the reload's own.
  xrayReloading++;
  let lostCore = false;
  try {
    await xray.start(config, check.engine);
    // start() stopped the old core first and spawned this one once that one
    // had exited. A Disconnect that came meanwhile asked its stop of the OLD
    // core, waited for the same exit and returned with this one already
    // running: nobody's — a window that says disconnected with the SOCKS and
    // HTTP ports still open, until the next connect or the quit (KI-047).
    // Ended here, as a connect ends its own (giveWay), and only for a
    // disconnect with nothing after it: a newer connect owns the core it finds
    // (its own start() stops this one). Ours, not a drop: the flag is still
    // up. (A quit moves connGen alone — teardownForQuit — and leaves this
    // core, like a connect's, to the exit hook.)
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
    // this restarts the core WITHOUT stopping the poller, so the meter has to
    // hear about it here too — same reason as the connect path
    if (usage) { usage.reset(); usage.setPlan(plan, serverId); }
    if (mwQuota) mwQuota.reset(mwSkip);
  } catch (e) {
    // start() stops the old core before it launches the new one, and the flag
    // above swallowed BOTH stops: a start that failed leaves no core at all
    // while the TUN, the DNS override and the proxy still point at it, and the
    // UI still says connected. That is a drop like any other.
    lostCore = !xray.running;
    throw e;
  } finally {
    xrayReloading--;
    if (lostCore) onConnectionDrop('reload-failed').catch((e) => send('log', { line: 'Recovery after the failed reload failed: ' + ((e && e.message) || e), level: 'error' }));
  }
  // NOTE: appliedSettings is deliberately left alone. This path rebuilds only the
  // xray config; the connect-time side effects (system proxy, TUN, LAN firewall)
  // are untouched, so a pending change to those is still genuinely pending.
  send('log', { line: why || 'Process routes applied (xray reloaded)', level: 'info' });
  return true;
}

/**
 * Reloads one at a time: the process-route watcher and the group set-aside
 * both ask for one, and two starts of the core at once left the first one
 * running, owned by nobody, holding the ports. → the reload's own answer
 * (true when the core was restarted).
 */
let reloadChain = Promise.resolve();
function queueReload(why) {
  const run = reloadChain.then(() => rebuildActiveConfig(why));
  reloadChain = run.catch(() => {});
  return run;
}

/** A test under our own TUN leaves through our own server, which may read names as well as the path may. */
const testsCutHello = () => pathCut || !!(tun && tun.active);

/** A server record measured the way a ping is: a throwaway core on a free port, one request through it. */
async function testRecordDelay(rec) {
  let test;
  try {
    const s = getSettings();
    const port = await getFreePort();
    const t = latencyTest(rec, port, { defaultEngine: s.defaultEngine, hasSingbox: !!xray.resolveBin('sing-box'), dnsRemote: s.dnsRemote, lang: s.lang, cutHello: testsCutHello(), singboxVersion: singboxVersionOf(xray.resolveBin('sing-box')) });
    test = await xray.startTest(t.config, t.engine);
    return await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/' });
  } catch (e) {
    return { ok: false, ms: -1, error: (e && e.message) || String(e) };
  } finally {
    if (test) test.cleanup();
  }
}

/**
 * May a reload of the core start now — the group set-aside, a multi-internet
 * cap, a change to the LAN users? A running core with nothing else rebuilding
 * or ending it: no connect in flight, no recovery and none about to fire (a
 * pending retry rebuilds this core anyway: a reload beside it was a second
 * start of the same core), no disconnect, no quit. One gate with the
 * service's terms (plan 01 A5); the desktop's three copies lacked the last two.
 */
function canReload() {
  return !!(xray && xray.running) && !connectsInFlight.size && !recovering && !recoverTimer && !userDisconnecting && !isQuitting;
}

/**
 * At most every 15 s, from the stats ticks (so only while connected): the
 * set-aside group members whose test is due, one after another, then a reload
 * of the core when one went or came back (groupEvict.js). Never beside a connect.
 */
function groupEvictTick() {
  const now = Date.now();
  if (groupEvictBusy || now - groupEvictAt < 15000) return;
  groupEvictAt = now;
  if (!canReload()) return;
  groupEvictBusy = true;
  (async () => {
    for (const d of groupEvict.due()) {
      if (!canReload()) return;
      const r = await testRecordDelay(d.record);
      for (const l of groupEvict.tested(d.key, r.ok, r.ok ? r.ms : null)) send('log', l);
    }
    if (!canReload()) return;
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
    loadCache: loadProcCache,
    saveCache: saveProcCache,
    onGrow: () => queueReload(),
    onLog: (line, level) => send('log', { line, level }),
    intervalMs: 20000
  });
  procWatcher.start();
}

function stopProcWatcher() {
  if (procWatcher) { procWatcher.stop(); procWatcher = null; }
}

/**
 * The machine's network changed under a live tunnel. xray does not die when that
 * happens — it just stops passing traffic, and under TUN the bypass routes still
 * point at the old gateway — so nothing else would notice. Rebuild the connection
 * from current settings; reapplyConnection() already holds the kill-switch block
 * across the gap, so this cannot leak.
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
  // disconnect still ends the retries.
  if (!store.get('activeServerId', null)) return;
  if (!getSettings().autoReconnectOnNetworkChange) return;
  if (recovering) { recoverQueued = reason; return; }

  // `recovering` is a lock with no timeout behind it: tunManager.run() waits on
  // PowerShell, and macOS waits on a password prompt the user may simply ignore.
  // A run that never returns would park every future trigger for the life of the
  // process, so the lock is stamped with a generation that doDisconnect() bumps —
  // that is the reset, and it is why the release below is conditional.
  const gen = recoverGen;
  recovering = true;
  try {
    // kept so a drop landing meanwhile can wait for THIS rebuild (onConnectionDrop)
    recoveryRun = runRecovery(reason, attempt);
    await recoveryRun;
  } finally {
    // Release the lock and nothing else. The watcher's own baseline is not ours
    // to move: its ignoreInterface predicate already keeps the fingerprint stable
    // across the rebuild, so there is nothing half-seen left to forgive — while a
    // GENUINE change landing in the tail of this recovery is still only pending,
    // and adopting it here would leave the tunnel built for a gateway that is
    // gone with nothing left to notice.
    if (gen === recoverGen) recovering = false;
  }
  // The lock was reset under us (a disconnect): whatever comes next is not ours
  // to start, and the activeServerId guard would refuse it anyway.
  if (gen !== recoverGen) return;

  // A newer network arrived while we were rebuilding for the old one: start over
  // for it, from the first backoff step.
  const queued = recoverQueued;
  if (queued == null) return;
  recoverQueued = null;
  await recoverFromNetworkChange(queued, 0);
}

/** One recovery attempt. Only ever called through recoverFromNetworkChange(). */
async function runRecovery(reason, attempt) {
  const serverId = store.get('activeServerId', null);
  // Whatever backoff step was waiting belongs to a rebuild this attempt is about
  // to redo. Leaving it armed would start a second, competing chain.
  clearTimeout(recoverTimer);
  recoverTimer = null;

  // A drop (onConnectionDrop) takes this same path; the log says which it was.
  const dropped = DROP_REASONS.has(reason);
  send('log', { line: dropped ? `The connection dropped (${reason}) — rebuilding it` : `Network changed (${reason}) — rebuilding the connection`, level: 'warn' });
  send('status', { state: 'reconnecting', reason, attempt: attempt + 1, retryInMs: 0 });
  if (attempt === 0) {
    notify('IRNetFree', dropped
      ? (isEn() ? 'Connection dropped — reconnecting' : 'اتصال قطع شد — در حال اتصال مجدد')
      : (isEn() ? 'Network changed — reconnecting' : 'شبکه عوض شد — در حال اتصال مجدد'));
  }

  // Pick the rebuild path by what the core is ACTUALLY doing. Both paths answer
  // in the same { ok, tunError, error } shape.
  let res;
  try {
    // The hard reconnect, whatever the core is doing (hardReconnect): over a
    // live core the teardown first; over one a previous attempt already
    // stopped there is little to tear down. Either way the block that attempt
    // left engaged is kept, and lifted only for a tunnel that came back and
    // answers — never for a connect that abandoned itself (the newer
    // operation owns the kill switch then).
    res = await hardReconnect(reason, { recovery: true, attempt });
  } catch (e) {
    // a teardown that threw: a failed attempt like any other
    res = { ok: false, error: (e && e.message) || String(e) };
  }

  // The user disconnected (or connected somewhere else) while we were rebuilding.
  // The rebuild abandoned itself without emitting anything; a log line or a
  // retry here would be about a tunnel nobody asked for any more.
  if (res && res.stale) return;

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
  // Missing privileges are permanent in exactly the same way: a non-admin Windows
  // user with tun2socks installed fails with "TUN mode needs Administrator
  // rights" on every attempt, and no rebuild can grant them — retrying just costs
  // them ~25 s of torn-down proxy on every network change. isElevated() is the
  // question "could this ever have worked", so it belongs in the same judgement.
  const tunRetryable = !!(res && res.tunError) && tun.isAvailable() && tun.isElevated();

  // Kept as built — a stall's rebuild that does not answer either (hardReconnect
  // said so): the tunnel is up, and there is nothing to call restored.
  if (res && res.ok && res.unverified) return;

  if (res && res.ok && !tunRetryable) {
    send('log', {
      line: res.tunError
        ? 'Connection restored after the network change — proxy only, TUN is unavailable: ' + res.tunError
        // a drop is said as one (service.js; plan 01 A13): the network did not change
        : (dropped ? 'Connection restored' : 'Connection restored after the network change'),
      level: res.tunError ? 'warn' : 'info'
    });
    notify('IRNetFree', isEn() ? 'Connection restored' : 'اتصال دوباره برقرار شد');
    return;
  }
  if (res && res.tunError) {
    send('log', { line: 'Reconnected without the system-wide tunnel: ' + res.tunError, level: 'error' });
  }
  const delay = RECOVER_BACKOFF_MS[attempt];
  if (delay == null) {
    const proxyUp = !!(res && res.ok);   // see reportReconnectFailed
    send('log', {
      line: proxyUp
        ? 'Could not bring the system-wide tunnel back after the network change — giving up (the proxy is still up)'
        : 'Could not reconnect after the network change — giving up',
      level: 'error'
    });
    // The block the attempts were made under stays (the owner's D3): its banner
    // — Retry, Unblock — is raised now that nothing automatic follows.
    if (blockHeldForReconnect()) send('killswitch', { engaged: true, why: 'reconnect' });
    reportReconnectFailed(reason, res);
    return;
  }
  send('log', { line: `Reconnect failed — retrying in ${delay / 1000}s`, level: 'warn' });
  // Still "reconnecting" through the wait, with the attempt about to run and
  // when (service.js, its S4; plan 01 A6): the window heard nothing for the
  // wait — and, from a rebuild that threw, an "error" between two attempts.
  send('status', { state: 'reconnecting', reason, attempt: attempt + 2, retryInMs: delay });
  recoverTimer = setTimeout(() => {
    // Fired: no longer a retry to come, whatever the call below does — a
    // handle left behind read as one for every reader of recoverTimer
    // (canReload, the route watch, onConnectionDrop); and its failure is said,
    // not lost in an unhandled rejection (service.js; plan 01 A13).
    recoverTimer = null;
    recoverFromNetworkChange(reason, attempt + 1).catch((e) => {
      send('log', { line: 'Network recovery failed: ' + ((e && e.message) || e), level: 'error' });
    });
  }, delay);
  if (recoverTimer.unref) recoverTimer.unref();
}

/**
 * A connect or a reconnect by hand ends a drop's pending retry, as a
 * disconnect does (service.js has the same; its review I5): the backoff timer
 * would otherwise fire into the connection just made — Connect pressed in the
 * 2/5/15 s wait after a failed attempt connected, then the retry tore that
 * connection down to rebuild it. A trigger queued behind a recovery in flight
 * goes too: the connect by hand overtakes that recovery (connGen), and the
 * network it was queued for is the one this connect is built on.
 */
function endPendingRecovery() {
  clearTimeout(recoverTimer);
  recoverTimer = null;
  recoverQueued = null;
}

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

/** The recovery reasons that are a drop of the connection, not the network moving. */
const DROP_REASONS = new Set(['core-exited', 'tunnel-exited', 'reload-failed', 'tunnel-stalled']);

/**
 * The connection dropped under us: the core exited on its own ('core-exited'),
 * the TUN backend died ('tunnel-exited'), or a process-routing reload left no
 * core ('reload-failed'). Nothing else notices. The TUN, the adapters' DNS
 * override and the system proxy all still point at what is gone, so the machine
 * reaches nothing — while the UI, on a core exit, says "Disconnected".
 *
 * So a drop is handled the way the network moving under the tunnel is: the kill
 * switch (when on) closes the gap FIRST — the rebuild reads killEngaged to hold
 * it — and then the same bounded recovery brings the connection back by itself.
 * A connection that keeps dropping is given up on through the same
 * reconnect-failed (see DropBudget): a core that starts, survives the grace
 * period and dies again is a successful rebuild every time, and would loop.
 */
async function onConnectionDrop(reason) {
  if (userDisconnecting || isQuitting || !store.get('activeServerId', null)) return;
  // what the dropped connection muxed: kept for the rebuild, re-tested by the next connect the user or the boot makes
  recheckLiveMux();
  updateOverlay('off');
  const s = getSettings();
  // The block THIS drop put in (not one a reapply or an earlier drop already
  // held — lifting that is its holder's call). A connect in flight disarms up
  // front, so a drop landing inside the user's connect arms AFTER that: the
  // connect then comes up, the drop finds it healed, and without this the
  // window says connected with the internet blocked.
  let armedHere = false;
  const liftOwnBlock = async () => {
    if (!armedHere) return;
    await disarmKillSwitch();
    send('killswitch', { engaged: false });
    send('log', { line: 'Kill switch released — tunnel is back up', level: 'info' });
  };
  if (s.killSwitch) {
    const r = await armKillSwitch();
    // whether THIS call put the rule in — not the killEngaged belief, which a
    // racing disarm may have made stale (armKillSwitch then adds it again)
    armedHere = !!(r && r.ok && r.added);
    send('killswitch', { engaged: !!(r && r.ok), error: r && r.error });
    if (armedHere) {
      send('log', { line: 'Kill switch engaged — internet blocked (VPN dropped unexpectedly)', level: 'warn' });
      notify('IRNetFree', isEn() ? 'VPN dropped — internet blocked by the kill switch' : 'اتصال افتاد — اینترنت با کیل‌سوییچ بسته شد');
    }
    else if (!(r && r.ok) && process.platform === 'win32') send('log', { line: 'Kill switch failed (run as admin): ' + (r && r.error), level: 'error' });
    // A disconnect that landed while the rule went in has already lifted it —
    // or is about to, before this add: the rule this drop put in is not wanted.
    if (armedHere && (userDisconnecting || isQuitting || !store.get('activeServerId', null))) {
      await disarmKillSwitch();
      send('killswitch', { engaged: false });
      return;
    }
  }
  // A connect in flight (the user's, a recovery's, a settings apply's) is where
  // this drop may have landed: let it settle first — it fails over a dead core
  // (see connectOnce) — rather than start a second one beside it. And every
  // one that began while we waited: a recovery's rebuild has its core up
  // before its tunnel, and the snapshot of the first wait never saw it.
  while (connectsInFlight.size) await Promise.allSettled([...connectsInFlight]);
  // the user may have disconnected while the rule went in
  if (userDisconnecting || isQuitting || !store.get('activeServerId', null)) return;
  // Is what this drop broke whole again (a rebuild already brought it back)?
  const healed = () => (reason === 'tunnel-exited' ? !!(tun && tun.active) : !!(xray && xray.running));
  // a connect that settled with a running core (the user's, say) healed it: no
  // budget, no rebuild — and no block of ours left over the connection it made.
  // Not while a recovery runs: its core comes up before its tunnel, and the
  // block stays until it is done (the join below).
  if (healed() && !recovering) return liftOwnBlock();
  // "the proxy works": the core runs AND the kill switch is not blocking it
  const proxyUp = () => !!(xray && xray.running) && !killEngaged;
  if (!s.autoReconnectOnNetworkChange) {
    // Nothing is going to rebuild it. A dead core under a live TUN, DNS override
    // and proxy is a machine that reaches nothing while the UI says
    // "Disconnected" — so make that true. With the kill switch on, the block IS
    // the user's chosen answer and its banner offers the way out; a dead TUN
    // over a live core keeps the proxy — either way the UI is told.
    if (reason !== 'tunnel-exited' && !s.killSwitch) {
      send('log', { line: `The connection dropped (${reason}) and automatic reconnect is off — disconnecting`, level: 'warn' });
      await doDisconnect().catch(() => { /* doDisconnect reports cleanup-failed itself */ });
    } else {
      send('log', { line: `The connection dropped (${reason}) and automatic reconnect is off — reconnect to rebuild it`, level: 'error' });
      reportReconnectFailed(reason, { ok: proxyUp(), tunError: reason === 'tunnel-exited' ? 'the tunnel exited' : null });
    }
    return;
  }
  if (recovering) {
    // A recovery is already rebuilding. Queuing behind it meant a second full
    // rebuild of a tunnel it had just built: wait for it instead. A retry it
    // scheduled (or a queued trigger it runs next) rebuilds anyway, and one it
    // brought back whole needs nothing; only a drop left unhealed goes on.
    await (recoveryRun || Promise.resolve()).catch(() => {});
    await Promise.resolve();   // let it release its lock and start what it queued
    if (userDisconnecting || isQuitting || !store.get('activeServerId', null)) return;
    if (recoverTimer || recovering) return;
    // a rebuild that captured "not held" before this drop armed lifts nothing itself
    if (healed()) return liftOwnBlock();
  }
  if (!drops.take()) {
    send('log', { line: `The connection keeps dropping (${reason}) — no more automatic rebuilds until you reconnect`, level: 'error' });
    // Nothing automatic may follow the give-up: no pending retry, no queued trigger.
    clearTimeout(recoverTimer);
    recoverTimer = null;
    recoverQueued = null;
    const gen = connGen;
    // Leave what a failed recovery leaves: no tunnel and no system proxy aimed
    // at a core that is gone — only the DNS guard, held on purpose (its banner
    // gives the resolvers back) — and the kill switch as it is. Before each
    // step: a connect or a disconnect the user made meanwhile owns the tunnel
    // and the proxy now, and must not have them swept from under it.
    if (!(xray && xray.running)) {
      if (gen !== connGen) return;
      try { await stopAllTuns(); } catch { /* a tunnel that will not stop is retried by the next disconnect */ }
      if (gen !== connGen) return;
      try { await setSystemProxy(false, {}); } catch {}
    }
    if (gen !== connGen) return;
    reportReconnectFailed(reason, { ok: proxyUp() });
    return;
  }
  await recoverFromNetworkChange(reason);
}

/**
 * The machine's network as the watcher would see it right now — the same pure
 * fingerprint, with the same predicate for our own adapters, so a reading taken
 * before the watcher exists is comparable with the baseline it will adopt.
 */
function currentNetFingerprint() {
  return fingerprint(os.networkInterfaces(), isOwnTunInterface);
}

function startNetWatcher() {
  stopNetWatcher();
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

function stopNetWatcher() {
  clearTimeout(recoverTimer);
  recoverTimer = null;
  // A trigger parked behind a recovery in flight has nothing left to recover.
  // `recovering` itself is deliberately NOT cleared HERE: startNetWatcher() calls
  // this first, and a recovery's own reconnect can reach it — releasing the lock
  // there would let a second recovery start alongside the one still going.
  // doDisconnect() is where the reset belongs, and it does it explicitly.
  recoverQueued = null;
  if (netWatcher) { netWatcher.stop(); netWatcher = null; }
}

/**
 * Stop every TUN backend a connect has started, not just the current one — an
 * overlapping connect can leave an older instance holding the machine's routes
 * with nothing else pointing at it (see startedTuns).
 */
async function stopAllTuns(opts) {
  dnsGuardWatch?.stop();
  await stopTrackedTunnels(startedTuns, tun, process.platform, opts);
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
    // Anything already in flight stops speaking for the app from this line on: a
    // doConnect() past xray.start() must not emit 'connected' or restart the
    // watchers, and a recovery that hung (a stuck PowerShell, an ignored macOS
    // password prompt) must not keep its lock and park every future trigger.
    connGen++;
    disconnectGen = connGen;
    recoverGen++;
    recovering = false;
    hardGen++;                       // a hard reconnect in flight no longer owns the block or the last word
    drops.reset();                   // the next connection starts with a full budget
    stopProcWatcher();
    stopNetWatcher();                // nothing live to recover any more
    routeWatch.stop();
    if (stats) stats.stop();
    // Flush before the counters go away, then reset: the next core starts at
    // zero and must not be read as growth on this one.
    flushMultiWan();   // first: the totals' own write below carries it
    if (mwQuota) mwQuota.stop();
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
    // `tun` is the instance doConnect() started (makeTun), whichever backend it
    // chose — the same one before-quit and the exit hook tear down.
    await stopAllTuns();
    timing.step('proxy');
    try { await setSystemProxy(false, {}); } catch {}
    timing.step('lan');
    try { await removeLanFirewall(); } catch {}
    timing.step('killswitch');
    try { await disarmKillSwitch(); } catch {}
    send('killswitch', { engaged: false });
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
    updateTray(false);
    updateOverlay('off');
    cleanupFailed = false;
    send('status', { state: 'disconnected' });
    if (getSettings().logLevel === 'debug') send('log', { line: timing.line('disconnect timings'), level: 'info' });
  } catch (e) {
    // A CODE, not a sentence: the desktop says this one in the user's language
    // (net.cleanupFailed) and a headless consumer gets something it can branch on.
    cleanupFailed = true;
    send('status', { state: 'cleanup-failed', error: 'cleanup-failed' });
    throw e;
  } finally { userDisconnecting = false; }
}

function updateTray(connected, name) {
  if (!tray) return;
  tray.setToolTip(connected ? `IRNetFree — ${name}` : 'IRNetFree — disconnected');
}

/* ----- taskbar overlay badge (green ✓ when connected, red ✕ when off) ----- */
let _overlayCache = {};
function makeStateIcon(kind) {
  if (_overlayCache[kind]) return _overlayCache[kind];
  const W = 16, H = 16;
  const buf = Buffer.alloc(W * H * 4); // BGRA, starts fully transparent
  const set = (x, y, b, g, r, a) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a;
  };
  const col = kind === 'on' ? [80, 185, 63] : [73, 81, 248]; // B,G,R (green / red)
  const cx = 7.5, cy = 7.5, rad = 7.3;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= rad) set(x, y, col[0], col[1], col[2], d > rad - 1 ? 170 : 255);
    }
  }
  const line = (x0, y0, x1, y1) => {
    const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 3);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
      set(x, y, 255, 255, 255, 255);
      set(x + 1, y, 255, 255, 255, 255);
      set(x, y + 1, 255, 255, 255, 255);
    }
  };
  if (kind === 'on') { line(4, 8, 6.5, 11); line(6.5, 11, 12, 4.5); }     // ✓
  else { line(4.5, 4.5, 11.5, 11.5); line(11.5, 4.5, 4.5, 11.5); }        // ✕
  const img = nativeImage.createFromBitmap(buf, { width: W, height: H });
  _overlayCache[kind] = img;
  return img;
}

/** Badge the Windows taskbar icon with the connection state. */
function updateOverlay(stateStr) {
  if (!mainWindow || mainWindow.isDestroyed() || process.platform !== 'win32') return;
  try {
    if (stateStr === 'on') mainWindow.setOverlayIcon(makeStateIcon('on'), 'Connected');
    else mainWindow.setOverlayIcon(makeStateIcon('off'), 'Disconnected');
  } catch {}
}

function getSettings() {
  return Object.assign({}, DEFAULT_SETTINGS, store.get('settings', {}));
}

/**
 * Proxy pool entries: [{ id, name, target, socksPort, httpPort, enabled }].
 * `target` is a server id or 'chain:<chainId>'. Each enabled entry becomes its
 * own local SOCKS/HTTP inbound routed to that exit (see buildPoolConfig).
 */
function getPool() {
  const raw = store.get('pool', []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(e => e && e.id)
    .map(e => ({
      id: String(e.id),
      name: String(e.name || 'Proxy').trim() || 'Proxy',
      target: String(e.target || ''),
      socksPort: parseInt(e.socksPort, 10) || 0,
      httpPort: parseInt(e.httpPort, 10) || 0,
      enabled: e.enabled !== false
    }));
}

/**
 * One-time upgrade of the saved servers to the shape the current parser and
 * config builder expect (see migrateStoredServer). Runs at startup and writes
 * back, so it costs one pass over the list per launch at most — every later read
 * of `servers` sees the migrated records without repeating the work.
 *
 * Silent on purpose: it has to run before anything reads `servers`, and at that
 * point there is no window to send a log line to.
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

/** What the extensions count as in use (modules.inUseOf): the store as it is now. */
function modulesData(settings) {
  return { servers: store.get('servers', []), groups: getGroups(), chains: getChains(), pool: getPool(),
    routingProfiles: store.get('routingProfiles', []), settings: settings || getSettings(), lanUsers: store.get('lanUsers', null) };
}

/**
 * The extensions (modules.js), once: a store from before them gets every one
 * it USES installed — an update must not hide what someone set up — and the
 * rest stay off. A store that never saved its settings answers DEFAULT_SETTINGS
 * itself (marked migrated): it is from before only when it holds something.
 */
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

/** Groups (groups.js): [{ id, name, strategy, members: [{ id, address?, port? }] }] — several configs used as one. */
function getGroups() {
  const groups = store.get('groups', []);
  return Array.isArray(groups) ? groups : [];
}

/** Named proxy chains: [{ id, name, members:[serverId,...] }]. */
function getChains() {
  const chains = store.get('chains', null);
  if (Array.isArray(chains)) return chains;
  // One-time migration: turn the old single global chain into a named chain.
  const legacy = store.get('chain', []) || [];
  const seed = legacy.length >= 2 ? [{ id: 'chain-' + Date.now().toString(36), name: 'زنجیره ۱', members: legacy.slice() }] : [];
  store.set('chains', seed);
  return seed;
}

/**
 * The routing profiles (routingProfiles.js), migrated: none stored yet → today's
 * advanced-routing settings as `rp-default`, written once — at start, beside
 * the other store migrations; any later caller finds them stored.
 */
function getRoutingProfiles() {
  const { profiles, changed } = migrateProfiles({ stored: store.get('routingProfiles', null), settings: getSettings() });
  if (changed) store.set('routingProfiles', profiles);
  return profiles;
}

/**
 * Save the routing profiles (routing:setProfiles): each normalized, rp-default
 * mirrored into the settings' routeRules / routeDefault / advancedUseMode. An
 * edit of the live profile waits for a reconnect (pendingKeys).
 */
function setRoutingProfiles(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'not a list of profiles', profiles: getRoutingProfiles(), pendingReconnect: pendingKeys() };
  const { profiles } = migrateProfiles({ stored: list, settings: getSettings() });
  store.set('routingProfiles', profiles);
  const stored = store.get('settings', {});
  const mirrored = mirrorToSettings(profiles, stored);
  if (mirrored !== stored) store.set('settings', mirrored);
  return { ok: true, profiles, pendingReconnect: pendingKeys() };
}

/* ----------------------------- IPC handlers ----------------------------- */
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
    if (process.platform === 'darwin') failed = await recoverMacNetwork({ userData: app.getPath('userData'), onLog: (line, level) => send('log', { line, level }), guard: () => releaseGuardChecked(leakGuard) });
    else await releaseGuardChecked(leakGuard);
    if (failed) throw failed;
    macRepairError = null;
    cleanupFailed = false;
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Network recovery incomplete. Retry and allow the macOS administrator prompt.' };
  } finally { networkRepairing = false; }
}

/**
 * After a core's binary changed — a download, or a version chosen in the
 * picker: what was cached about it. binPath caches ONLY the official core — and
 * holds the path the user picked with "Locate xray…" — so a change to the fork
 * must not clear it.
 */
function afterCoreChanged(component) {
  if (component === 'xray') xray.binPath = null;
  xray.forgetVersions();
}

/**
 * A core is never replaced under a connection (the version picker's
 * 'cores:install'): the core or a tunnel up, a connect in flight, a recovery
 * between its attempts, or the window told anything but disconnected or an error.
 */
function coreChangeBlocked() {
  return connectsInFlight.size > 0 || recovering || !!recoverTimer
    || !!store.get('activeServerId', null)
    || !!(xray && xray.running) || !!(tun && tun.active)
    || ['connecting', 'reconnecting', 'connected'].includes(conn.state);
}

function registerIpc() {
  ipcMain.handle('diagnostics:connection', (e, probe) => connectionDiagnostics(probe));
  ipcMain.handle('network:repair', () => repairNetwork());
  ipcMain.handle('native:service', (e, command) => nativeService(command));
  ipcMain.handle('app:init', () => ({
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
    version: app.getVersion(),
    // what the desktop asks for — the renderer needs it for theme: 'system'
    systemDark: nativeTheme.shouldUseDarkColors,
    // survives a renderer reload: the banner must not disappear on refresh
    pendingReconnect: pendingKeys(),
    // lifetime traffic per config, so a renderer reload does not lose it
    usage: usage ? usage.totals : {},
    // set when the saved data was unreadable at startup (the window did not
    // exist yet, so the store-error event could not have been delivered)
    storeError: store.loadError,
    // the connection as it IS: a renderer reload while connected starts connected
    conn: connSnapshot()
  }));

  ipcMain.handle('servers:import', (e, text) => {
    const { servers: parsed, errors, unread } = parseMany(text);
    sayUnread(unread, 'These links');
    const existing = store.get('servers', []);
    const merged = existing.concat(parsed);
    setServers(merged);
    return { added: parsed.length, errors, servers: merged };
  });

  ipcMain.handle('servers:add', (e, link) => {
    const server = parseLink(link);
    sayUnread(Object.fromEntries(unreadLinkKeys(link).map((k) => [k, 1])), `"${server.name}"`);
    const existing = store.get('servers', []);
    existing.push(server);
    setServers(existing);
    return server;
  });

  ipcMain.handle('servers:addWireguard', (e, fields) => {
    const server = makeWireguardServer(fields || {});
    const existing = store.get('servers', []);
    existing.push(server);
    setServers(existing);
    return { server, servers: existing };
  });

  ipcMain.handle('servers:addProxy', (e, fields) => {
    const server = makeProxyServer(fields || {});
    const existing = store.get('servers', []);
    existing.push(server);
    setServers(existing);
    return { server, servers: existing };
  });

  // a server made in the editor from scratch (parser.createServer); what it lacks, said
  ipcMain.handle('servers:create', (e, fields) => {
    let server;
    try { server = createServer(fields || {}); } catch (err) { return { ok: false, error: err.message }; }
    const existing = store.get('servers', []);
    existing.push(server);
    setServers(existing);
    return { ok: true, server, servers: existing };
  });

  // + WARP (warp.js): WARP devices registered — straight out, or through the
  // live connection's own SOCKS port — or imported; one MASQUE server per HTTP
  // version, or one WireGuard server (with its chain over a config of the
  // user's), made by createServer and saved like servers:create. One sign-up
  // at a time; the reason a refusal has comes back as a code.
  const addWarp = warpHandler({
    createServer,
    connected: () => conn.state === 'connected',
    socksPort: () => (appliedSettings || getSettings()).socksPort,
    getServers: () => store.get('servers', []),
    setServers,
    getChains,
    setChains: (list) => store.set('chains', list),
    log: (line, level) => send('log', { line, level: level || 'info' })
  });
  ipcMain.handle('servers:addWarp', (e, args) => addWarp(args || {}));

  // Read a WireGuard .conf the user picks, and parse .conf text into form fields.
  ipcMain.handle('wg:pickConf', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select a WireGuard configuration',
      properties: ['openFile'],
      filters: [{ name: 'WireGuard', extensions: ['conf', 'txt'] }]
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
    try { return { ok: true, text: fs.readFileSync(res.filePaths[0], 'utf8') }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('wg:parseConf', (e, text) => {
    try { return { ok: true, fields: parseWireguardConf(text) }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('servers:update', (e, { id, fields }) => {
    const servers = store.get('servers', []);
    const idx = servers.findIndex(s => s.id === id);
    if (idx === -1) return { ok: false, error: 'not found', servers };
    const before = servers[idx];
    // An edit can be refused — a JSON config that does not parse, or has no
    // proxy outbound left: the reason goes back, the record stays as it was.
    try { servers[idx] = applyServerEdits(before, fields || {}); } catch (err) { return { ok: false, error: err.message, servers }; }
    setServers(servers);
    // an edit of a server the live connection dials waits for a reconnect (see liveServerIds)
    // — one that changes what is dialled: a rename, or a Save with nothing changed, is none
    const live = !!appliedSettings && liveServerIds.has(id) && dialChanged(before, servers[idx]);
    if (live) serverEditPending = true;
    return { ok: true, server: servers[idx], servers, live, pendingReconnect: pendingKeys() };
  });

  ipcMain.handle('chain:get', () => store.get('chain', []));
  ipcMain.handle('chain:set', (e, ids) => {
    const valid = Array.isArray(ids) ? ids : [];
    store.set('chain', valid);
    return valid;
  });

  // Named proxy chains (first-class configs)
  // Groups (groups.js): several configs used as one
  ipcMain.handle('groups:list', () => getGroups());
  ipcMain.handle('groups:set', (e, groups) => {
    const valid = normalizeGroups(groups);
    store.set('groups', valid);
    return valid;
  });

  ipcMain.handle('chains:list', () => getChains());
  ipcMain.handle('chains:set', (e, chains) => {
    const valid = Array.isArray(chains)
      ? chains
          .filter(c => c && c.id)
          .map(c => ({ id: c.id, name: String(c.name || 'Chain').trim() || 'Chain', members: Array.isArray(c.members) ? c.members.filter(Boolean) : [] }))
      : [];
    store.set('chains', valid);
    return valid;
  });

  // Routing profiles (routingProfiles.js): several saved advanced routings
  ipcMain.handle('routing:profiles', () => ({ profiles: getRoutingProfiles() }));
  ipcMain.handle('routing:setProfiles', (e, profiles) => setRoutingProfiles(profiles));

  // Proxy pool (multi-config): each enabled entry becomes its own local
  // SOCKS/HTTP port routed to its own exit.
  ipcMain.handle('pool:list', () => getPool());
  ipcMain.handle('pool:set', (e, entries) => {
    const valid = Array.isArray(entries)
      ? entries
          .filter(c => c && c.id)
          .map(c => ({
            id: String(c.id),
            name: String(c.name || 'Proxy').trim() || 'Proxy',
            target: String(c.target || ''),
            socksPort: parseInt(c.socksPort, 10) || 0,
            httpPort: parseInt(c.httpPort, 10) || 0,
            enabled: c.enabled !== false
          }))
      : [];
    store.set('pool', valid);
    return valid;
  });

  // Routing share links (routeShare.js): a profile or a chain with every server
  // and chain it needs, as one irnetfree://routing/ text — copy, preview, import.
  // The same handlers the router's service has.
  const routeShare = createRouteShareApi({
    store,
    getSettings,
    getChains,
    linkOf: buildShareLink,
    parseMany,
    identityOf: (s) => serverIdentity(s, true),
    afterWrite: () => refreshTray(),
    // an import only adds; it raises the reconnect state when it moves what the live selection connects
    liveSelection: () => (appliedSettings ? store.get('activeServerId', null) : null),
    markLive: () => { serverEditPending = true; },
    pendingKeys
  });
  ipcMain.handle('routing:shareProfile', (e, arg) => routeShare.shareProfile(arg));
  ipcMain.handle('routing:shareChain', (e, arg) => routeShare.shareChain(arg));
  ipcMain.handle('routing:importPreview', (e, arg) => routeShare.importPreview(arg));
  ipcMain.handle('routing:import', (e, arg) => routeShare.importShare(arg));

  // Relaunch the app elevated (Windows) so TUN mode can configure routes.
  ipcMain.handle('app:relaunchAdmin', async () => {
    if (process.platform !== 'win32') return { ok: false, error: 'only on Windows' };
    if (makeTun(getSettings(), { quiet: true }).isElevated()) return { ok: false, error: 'already elevated' };
    // 1) The UAC prompt, before anything is torn down (see relaunch.js): an
    //    elevated helper that waits for THIS process to exit, then starts the
    //    copy. A cancelled prompt fails here, and the app — connected or not —
    //    simply keeps running as it was. Only the dev relaunch (`electron .`)
    //    needs this instance's working directory; an installed build starts
    //    from its own path and passes none.
    try {
      await runElevatedRelaunch({ exe: process.execPath, args: process.argv.slice(1), pid: process.pid, cwd: app.isPackaged ? null : process.cwd() });
    } catch (e) {
      send('log', { line: 'Relaunch as administrator did not happen (' + e.message + ') — IRNetFree keeps running as it is', level: 'warn' });
      return { ok: false, error: null };
    }
    // 2) Accepted: this instance goes down first — the copy repairs the same
    //    userData files (the guard's state, the proxy journal) and binds the
    //    same ports — then hands the lock over and quits. The helper starts the
    //    copy once this process is gone, so the copy finds the lock free, and
    //    the quit below has nothing left to tear down.
    isQuitting = true;
    let timer = null;
    await Promise.race([teardownForQuit().catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, QUIT_TEARDOWN_MS); })]);
    clearTimeout(timer);
    quitTeardown = 'done';
    app.releaseSingleInstanceLock();
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  });

  ipcMain.handle('servers:delete', (e, id) => {
    let servers = store.get('servers', []);
    servers = servers.filter(s => s.id !== id);
    setServers(servers);
    return servers;
  });

  // the Undo of a delete: the record back where it stood, unless a refresh brought it back first
  ipcMain.handle('servers:restore', (e, { server, index }) => {
    const servers = store.get('servers', []);
    if (!server || !server.id || servers.some(s => s.id === server.id)) return servers;
    servers.splice(Math.max(0, Math.min(Number(index) || 0, servers.length)), 0, server);
    setServers(servers);
    return servers;
  });

  ipcMain.handle('servers:clear', () => {
    setServers([]);
    return [];
  });

  ipcMain.handle('servers:list', () => store.get('servers', []));
  ipcMain.handle('selection:set', (e, id) => setSelection(id));
  // links opened with the app (receiveLink): the window takes them when it is ready, and asks about each
  ipcMain.handle('links:take', () => pendingLinks.splice(0));
  // Serialize a server (with ALL its settings) back into a shareable link.
  ipcMain.handle('servers:link', (e, id) => {
    const s = store.get('servers', []).find(x => x.id === id);
    return s ? buildShareLink(s) : '';
  });

  /* ----- subscriptions ----- */
  ipcMain.handle('subs:list', () => subs.list());
  ipcMain.handle('subs:add', async (e, { url, name }) => {
    const res = await subs.add(url, name);
    return { sub: res.sub, added: res.added, servers: store.get('servers', []) };
  });
  ipcMain.handle('subs:refresh', async (e, id) => {
    const res = await subs.refresh(id);
    return { added: res.added, servers: store.get('servers', []), subs: subs.list() };
  });
  ipcMain.handle('subs:refreshAll', async () => {
    const results = await subs.refreshAll();
    return { results, servers: store.get('servers', []), subs: subs.list() };
  });
  ipcMain.handle('subs:remove', (e, id) => {
    subs.remove(id);
    return { subs: subs.list(), servers: store.get('servers', []) };
  });
  ipcMain.handle('subs:autoUpdate', (e, { id, enabled }) => {
    subs.setAutoUpdate(id, enabled);
    return subs.list();
  });

  // a drop's pending retry would rebuild the connection a connect by hand makes (endPendingRecovery)
  ipcMain.handle('connect', (e, id) => { bootCancelled = true; drops.reset(); endPendingRecovery(); return doConnect(id); });
  ipcMain.handle('disconnect', () => { bootCancelled = true; return doDisconnect(); });

  ipcMain.handle('settings:get', () => getSettings());
  /**
   * Persist settings and report which of them the live tunnel is NOT yet using.
   * Returns { settings, pendingReconnect } — the renderer offers to reconnect
   * when `pendingReconnect` is non-empty instead of pretending the change is live.
   */
  ipcMain.handle('settings:set', async (e, partial) => {
    const prev = getSettings();
    const next = Object.assign({}, prev, partial);
    store.set('settings', next);
    // the advanced-routing keys are profile rp-default's mirror (routingProfiles.js)
    if (['routeRules', 'routeDefault', 'advancedUseMode'].some(k => k in partial)) {
      const profiles = getRoutingProfiles();
      const synced = mirrorFromSettings(profiles, next);
      if (synced !== profiles) store.set('routingProfiles', synced);
    }
    // react to auto-update changes live
    if ('autoUpdateSubs' in partial || 'autoUpdateInterval' in partial) {
      if (next.autoUpdateSubs) subs.startAuto(next.autoUpdateInterval);
      else subs.stopAuto();
    }
    // turning the kill switch off should immediately restore internet
    if ('killSwitch' in partial && !next.killSwitch && killEngaged) {
      disarmKillSwitch().then(() => send('killswitch', { engaged: false }));
    }
    if ('lang' in partial) refreshTray();   // the tray's own labels follow the language
    // Start with the OS: a persistent change to the machine, made only when the
    // switch itself moves — never on a plain "save" — and undone in the store
    // when the OS refuses, so the switch cannot claim something that is not so.
    let error = null;
    if ('launchAtLogin' in partial && !!next.launchAtLogin !== !!prev.launchAtLogin) {
      const r = await setAutostart(!!next.launchAtLogin);
      if (r.ok) {
        send('log', { line: next.launchAtLogin ? 'IRNetFree will start with the OS, in the tray' : 'IRNetFree will no longer start with the OS', level: 'info' });
      } else {
        error = r.error || 'autostart failed';
        next.launchAtLogin = !!prev.launchAtLogin;
        store.set('settings', next);
        send('log', { line: 'Could not change "start with the OS": ' + error, level: 'error' });
      }
    }
    return { settings: next, pendingReconnect: pendingKeys(), error };
  });
  /**
   * Which geo codes in these rules the installed data files do not carry. The
   * core is the only authority on that (the codes change with every release),
   * so this asks it — see geoCheck.js. Called when routing rules are saved, so
   * a typo is caught there instead of taking the next connection down with it.
   */
  ipcMain.handle('routing:checkGeo', async (e, rules) => {
    const tokens = geoTokensOf(rules);
    if (!tokens.length) return { checked: true, bad: [] };
    return checkGeoTokens(tokens, (cfg) => xray.validate(cfg));
  });
  ipcMain.handle('settings:pending', () => pendingKeys());
  // A rebuild by hand — the hard reconnect — ends a drop's pending retry
  // (hardReconnect, by hand) — unless there is no core to rebuild: it then
  // answers "not connected" and builds nothing (needCore), and that retry is
  // what brings it back.
  ipcMain.handle('settings:apply', () => hardReconnect('settings', { byHand: true, needCore: true }));

  /* ------------------------- extensions (src/renderer/modules.js) ------------------------- */
  // The Extensions page. The router's service answers the same two channels
  // with the same shapes (service.js). → { modules, inUse, platform }
  ipcMain.handle('modules:get', () => {
    const s = getSettings();
    return { modules: MODS.normalizeModules(s.modules), inUse: MODS.inUseOf(modulesData(s)), platform: 'desktop' };
  });
  // { id, on } → { modules, inUse, pendingReconnect, blockedBy? }: one installed
  // (with what it needs) or removed — refused while another installed one needs
  // it. A removal keeps the data; only multiWan and lanUsers change a config.
  ipcMain.handle('modules:set', (e, arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    const s = getSettings();
    const r = MODS.setModule(s.modules, a.id, !!a.on, 'desktop');
    if (!r.error && !r.blockedBy) store.set('settings', Object.assign({}, s, { modules: r.modules }));
    const out = { modules: r.modules, inUse: MODS.inUseOf(modulesData()), pendingReconnect: pendingKeys() };
    if (r.blockedBy) out.blockedBy = r.blockedBy;
    if (r.error) out.error = r.error;
    return out;
  });

  /* ------------------------- several internets (multiWan.js) ------------------------- */
  // Settings → «ترکیب اینترنت‌ها». The router's service answers the same three
  // channels with the same shapes (service.js).

  /**
   * The machine's internets now (netLinks.js); none when they cannot be read —
   * said in the log. A read takes seconds on Windows (PowerShell), so a speed
   * test — asked one internet at a time, for the card's progress — takes the
   * list multiwan:get read moments ago; multiwan:get ("find again") always reads.
   */
  let netLinksRead = { at: 0, list: [] };
  async function listNetLinks({ fresh = true } = {}) {
    if (!fresh && Date.now() - netLinksRead.at < 60000) return netLinksRead.list;
    let list = [];
    try { list = await netLinks.listLinks({}); }
    catch (err) { send('log', { line: 'Multi-internet: the network interfaces could not be read — ' + ((err && err.message) || err), level: 'warn' }); }
    netLinksRead = { at: Date.now(), list: Array.isArray(list) ? list : [] };
    return netLinksRead.list;
  }
  // → { settings, links, usage, live }: the settings normalized; the internets
  // found merged with the configured ones (`present: false` for one not
  // connected now); each one's bytes this period against its cap; and while
  // connected how fast each is moving (bytes/s, from the stats tick).
  ipcMain.handle('multiwan:get', async () => {
    const mw = normalizeMultiWan(getSettings().multiWan);
    const links = mergeLinks(await listNetLinks(), mw, store.get('multiWanTests', {}));
    const live = mwQuota && xray && xray.running && store.get('activeServerId', null) ? mwQuota.rates() : {};
    return { settings: mw, links, usage: mwQuota ? mwQuota.usage() : {}, live };
  });
  // A part of the multiWan settings (enabled, mode, links, split) → saved
  // whole and normalized; answered like settings:set — pendingReconnect says
  // when the live connection was built without it (a cap alone never is).
  ipcMain.handle('multiwan:set', (e, partial) => {
    const p = partial && typeof partial === 'object' ? partial : {};
    const cur = normalizeMultiWan(getSettings().multiWan);
    const multiWan = normalizeMultiWan(Object.assign({}, cur, p, { split: Object.assign({}, cur.split, p.split && typeof p.split === 'object' ? p.split : {}) }));
    const next = Object.assign({}, getSettings(), { multiWan });
    store.set('settings', next);
    return { settings: next, multiWan, pendingReconnect: pendingKeys() };
  });
  // [linkId] → [{ id, ok, rttMs, downMbps, upMbps, error, code? }], in that
  // order: each internet measured on its own, one after another, through the
  // selected config (the live one while connected) — a throwaway core bound to
  // that interface, started the way the pings start theirs (netLinks.testAll).
  // `code` names what the app refused before testing (unknown, absent,
  // noServer). The last result per link is kept for the window.
  ipcMain.handle('multiwan:test', async (e, ids) => {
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
        res = await netLinks.testAll({ links: runnable, server: target, buildTestConfig, startTest: (cfg) => xray.startTest(cfg, engine), dataDir: dataDir() });
      } catch (err) { res = runnable.map((l) => ({ id: l.id, ok: false, error: (err && err.message) || String(err) })); }
      const tests = Object.assign({}, store.get('multiWanTests', {}));
      for (const l of runnable) {
        const got = (Array.isArray(res) ? res : []).find((x) => x && x.id === l.id) || { error: 'no result' };
        byId[l.id] = tests[l.id] = Object.assign({ id: l.id, ok: false, rttMs: null, downMbps: null, upMbps: null }, got, { id: l.id, at: Date.now() });
      }
      store.set('multiWanTests', tests);
    }
    return want.map((id) => byId[id]);
  });

  /* ------------------------- users and devices (src/modules/lanUsers/) ------------------------- */
  // lanusers:get / config / user / device / backup / restore — the router's service answers the same channels.
  // A change the running core must take is one reload, through the one queue (as the multi-internet caps').
  lanUsers = registerLanUsers({
    handle: (channel, fn) => ipcMain.handle(channel, (e, arg) => fn(arg)),
    store, getSettings, usageStore, platform: 'desktop',
    // written into the Users module's own backup (lanusers:backup)
    appVersion: app.getVersion(),
    running: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    canReload,   // (plan 01 A5)
    pending: () => pendingKeys(),
    queueReload: (why) => queueReload(why),
    resolveHost,
    log: (l) => send('log', l),
    notify: (text) => notify('IRNetFree', text),
    // Windows: the hotspot's devices and whether the tunnel saw them (the step before a hotspot transparent mode)
    hotspot: process.platform === 'win32' ? createHotspotWatch({
      watch: () => (tun && tun.active && tun.watch) || null,
      lanAddresses: () => lanUsersCandidates()
    }) : undefined
  });

  /* ------------------------- the tunnel's live connections (connectionsWatch.js) ------------------------- */
  // The Logs page's Connections tab: conns:get → the tunnel's open connections by program, with
  // their bytes, rates and outbound, or why there are none to show; conns:close (id) → { ok }.
  // Read only when the page asks (every ~1.5 s while the tab is open); the router's service
  // answers the same two channels (service.js).
  const connsWatch = createConnectionsWatch({
    connected: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    tun: () => (tun && tun.active ? tun : null)
  });
  ipcMain.handle('conns:get', () => connsWatch.read());
  ipcMain.handle('conns:close', (e, id) => connsWatch.close(id));

  /* ------------------------- traffic by site (siteUsage.js) ------------------------- */
  // The Logs page's third tab: sites:get (range) → how much went where, or why nothing is being recorded.
  // A file of its own, as the service's (plan 02 W15): the table rode usage.json, so every save of either
  // rewrote both. Read from the old key once — a table saved there before — and the old key goes with the
  // first save here.
  const siteStore = new Store(path.join(app.getPath('userData'), 'site-usage.json'), {});
  siteUsage = createSiteUsage({
    enabled: () => !!getSettings().siteUsage,
    connected: () => !!(xray && xray.running) && !!store.get('activeServerId', null),
    tun: () => (tun && tun.active ? tun : null),
    load: () => siteStore.get('usage', null) || usageStore.get('siteUsage', null),
    save: (v) => {
      siteStore.set('usage', v);
      if (usageStore.get('siteUsage', undefined) !== undefined) usageStore.set('siteUsage', undefined);
    }
  });
  siteUsage.start();
  ipcMain.handle('sites:get', (e, req) => siteUsage.report(req));
  ipcMain.handle('sites:clear', () => siteUsage.clear());

  // Resolve a ping/test target: a single server OR a named chain's entry hop.
  // What latencyTest needs to know about this machine: a server that runs on
  // sing-box is measured on it, when it is installed.
  function latencyOpts() {
    const s = getSettings();
    return { defaultEngine: s.defaultEngine, hasSingbox: !!xray.resolveBin('sing-box'), dnsRemote: s.dnsRemote, lang: s.lang, cutHello: testsCutHello(), singboxVersion: singboxVersionOf(xray.resolveBin('sing-box')) };
  }

  function resolveTarget(id) {
    const servers = store.get('servers', []);
    const server = servers.find(s => s.id === id);
    if (server) return { server, chain: null };
    // a group: its record, measured through its balancer (buildTestConfig)
    const group = getGroups().find(g => g && g.id === id);
    if (group) {
      const byId = {};
      for (const s of servers) byId[s.id] = s;
      const rec = groupRecordsById([group], byId)[group.id];
      return rec ? { server: rec, chain: null } : { server: null, chain: null };
    }
    const chain = getChains().find(c => c.id === id);
    if (chain) {
      const byId = {};
      for (const s of servers) byId[s.id] = s;
      const members = (chain.members || []).map(m => byId[m]).filter(Boolean);
      if (members.length) return { server: members[0], chain: members };
    }
    return { server: null, chain: null };
  }

  // TCP ping — to a server, or to a chain's first hop (its entry point).
  ipcMain.handle('ping:tcp', async (e, id) => {
    const { server } = resolveTarget(id);
    if (!server) return { ok: false, error: 'not found' };
    if (isGroupRecord(server)) return { ok: false, na: true, error: 'a group has no one address to knock on' };
    if (udpOnly(server)) return { ok: false, na: true, error: 'UDP only — no TCP port to ping' };
    return tcpPing(server.address, server.port);
  });

  // Real delay: launch a throwaway xray on a free port, request through it.
  // Works for single servers and full chains (measures end-to-end latency).
  ipcMain.handle('ping:real', async (e, id) => {
    const { server, chain } = resolveTarget(id);
    if (!server) return { ok: false, error: 'not found' };
    if (!xray.binExists()) return { ok: false, error: 'xray binary missing' };
    let test;
    try {
      const port = await getFreePort();
      const t = latencyTest(chain && chain.length >= 2 ? chain : server, port, latencyOpts());
      test = await xray.startTest(t.config, t.engine);
      const result = await httpThroughProxy(port, { host: 'cp.cloudflare.com', port: 80, path: '/' });
      return result;
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      if (test) test.cleanup();
    }
  });

  // Upload delay: throwaway xray on a free port, push ~1.5MB through it and time
  // the flush. Surfaces configs with slow/broken UPLOAD (download can look fine).
  ipcMain.handle('ping:upload', async (e, id) => {
    const { server, chain } = resolveTarget(id);
    if (!server) return { ok: false, error: 'not found' };
    if (!xray.binExists()) return { ok: false, error: 'xray binary missing' };
    let test;
    try {
      const port = await getFreePort();
      const t = latencyTest(chain && chain.length >= 2 ? chain : server, port, latencyOpts());
      test = await xray.startTest(t.config, t.engine);
      return await uploadThroughProxy(port, {});
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      if (test) test.cleanup();
    }
  });

  // Real delay for MANY targets: one throwaway core per engine, up to
  // REAL_BATCH targets each (a config with 200 inbounds is slow to start and
  // one bad member would take the batch down), REAL_PARALLEL requests in
  // flight so the test site is not hammered. Returns a result per id.
  const REAL_BATCH = 20, REAL_PARALLEL = 6;
  ipcMain.handle('ping:realMany', async (e, ids) => {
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
        } finally {
          if (test) test.cleanup();
        }
      }
    }
    return out;
  });

  // IP info — direct or through the active proxy
  ipcMain.handle('ip:check', async (e, viaProxy) => {
    if (viaProxy) {
      const s = getSettings();
      return ipInfo(s.socksPort);
    }
    return ipInfo(null);
  });

  // window controls
  ipcMain.on('win:minimize', () => mainWindow.minimize());
  ipcMain.on('win:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('win:hide', () => mainWindow.hide());
  ipcMain.on('win:close', () => { mainWindow.hide(); });
  ipcMain.on('app:quit', () => { isQuitting = true; app.quit(); });
  // web links only: openExternal hands file:, smb:, ms-settings: and custom
  // protocols to whichever program owns them (see urlGuard.js)
  ipcMain.on('open:external', (e, url) => {
    if (isWebUrl(url)) shell.openExternal(url);
    else send('log', { line: 'Refused to open a link that is not http(s): ' + String(url).slice(0, 100), level: 'warn' });
  });
  ipcMain.handle('open:dataDir', () => { shell.openPath(dataDir()); return dataDir(); });
  // Windows: which copy the logon task starts (a read), and the banner's fix (the owner's click)
  ipcMain.handle('autostart:check', () => autostartCheck());
  ipcMain.handle('autostart:repoint', () => autostartRepoint());

  // runtime components (xray / tun2socks / wintun / geo files)
  ipcMain.handle('assets:status', () => assetStatus());
  ipcMain.handle('assets:download', async (e, component) => {
    try {
      const res = await downloader.download(component);
      // refresh the stats binary, the cached versions and the xray path in case
      // a core was (re)installed — sing-box too: its version is shown beside it
      if (CORE_IDS.includes(component)) afterCoreChanged(component);
      return { ok: true, files: res.files, assets: assetStatus(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable(), xrayReady: xray.binExists() };
    } catch (err) {
      send('log', { line: 'Download failed (' + component + '): ' + err.message, level: 'error' });
      // coreBusy: a version install holds this core (Downloader.holdCore) — the page words it
      return { ok: false, error: err.message, coreBusy: err.code === 'ECOREBUSY', assets: assetStatus() };
    }
  });

  // the version picker (Required files → Choose version): a core's releases, and
  // one installed by its tag — the same handlers the router's service has
  const coreVersions = createCoreVersionsApi({
    downloader,
    installedVersion: (id) => xray.version(id),
    busy: coreChangeBlocked,
    afterInstall: afterCoreChanged,
    result: () => ({ assets: assetStatus(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable(), xrayReady: xray.binExists() }),
    onLog: (line, level) => send('log', { line, level })
  });
  ipcMain.handle('cores:versions', (e, arg) => coreVersions.versions(arg));
  ipcMain.handle('cores:install', (e, arg) => coreVersions.install(arg));

  ipcMain.handle('xray:locate', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select xray executable',
      properties: ['openFile'],
      filters: [{ name: 'xray', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }]
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false };
    xray.binPath = res.filePaths[0];
    store.set('xrayPath', res.filePaths[0]);
    return { ok: true, path: res.filePaths[0], ready: xray.binExists() };
  });

  // core version string for an engine (e.g. "26.9.1")
  ipcMain.handle('xray:version', async (e, engineId) => {
    try { return { ok: true, version: await xray.version(engineId || 'xray') }; }
    catch (err) { return { ok: false, error: err.message }; }
  });

  // App version + GitHub "is there a newer release?" check.
  ipcMain.handle('app:checkUpdate', async () => {
    const current = app.getVersion();
    try {
      // the strict reader (plan 02 W12): a time limit, a size cap, GitHub’s own error words
      const rel = await fetchJSON(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
      const latest = String(rel.tag_name || '').replace(/^v/i, '').trim();
      if (!latest) return { ok: false, current, error: 'no release found' };
      const asset = pickUpdateAsset(rel.assets);
      return {
        ok: true,
        current,
        latest,
        hasUpdate: cmpVersion(latest, current) > 0,
        url: rel.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
        // the installer for this machine, and the checksum files published beside it
        asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
        sums: (rel.assets || []).filter(a => a && /^SHA256SUMS.*\.txt$/i.test(String(a.name))).map(a => a.browser_download_url)
      };
    } catch (e) {
      return { ok: false, current, error: e.message };
    }
  });

  // Download the installer for this machine into the temp dir and hand it to
  // the OS — but only a file whose SHA-256 matches what the release published.
  // With no checksum published for it, the file is shown, never run: opening
  // an unverified installer is exactly the step the user can take themselves.
  // The app keeps running; the installer asks it to close when it is ready.
  const RELEASE_ASSET_URL = new RegExp(`^https://github\\.com/${GITHUB_REPO.replace(/[.]/g, '\\.')}/releases/download/`, 'i');
  ipcMain.handle('app:downloadUpdate', async (e, info) => {
    const asset = info && info.asset;
    if (!asset || !asset.url || !asset.name) return { ok: false, error: 'no installer for this platform' };
    if (!RELEASE_ASSET_URL.test(String(asset.url))) return { ok: false, error: 'not a release asset of this app' };
    const dir = path.join(app.getPath('temp'), 'IRNetFree-update');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, path.basename(String(asset.name)));
    const discard = () => { try { fs.rmSync(file, { force: true }); } catch { /* nothing to discard */ } };
    try {
      await downloadFile(asset.url, file, (p) => send('asset-progress', { component: 'app', pct: p }));
      let verified = false;
      for (const url of Array.isArray(info.sums) ? info.sums : []) {
        const sums = parseSha256Sums(await getBody(url).catch(() => ''));
        const want = sums[path.basename(file)];
        if (!want) continue;
        const have = await sha256File(file);
        if (have !== want) {
          discard();
          send('log', { line: `Update ${asset.name}: checksum mismatch — the download was discarded`, level: 'error' });
          return { ok: false, error: 'checksum mismatch — the download was discarded' };
        }
        verified = true;
        break;
      }
      if (!verified) {
        send('log', { line: `Update ${asset.name} downloaded, but no checksum was published for it — it was not opened: ${file}`, level: 'warn' });
        shell.showItemInFolder(file);
        return { ok: true, file, verified: false };
      }
      send('log', { line: `Update ${asset.name} downloaded and its checksum verified — opening the installer`, level: 'info' });
      if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o755); } catch { /* a dmg needs no mode */ } }
      const openErr = await shell.openPath(file);
      if (openErr) return { ok: false, error: openErr };
      return { ok: true, file, verified: true };
    } catch (err) {
      discard();
      return { ok: false, error: err.message };
    }
  });

  // Running processes that currently have outbound TCP connections (for the
  // process-routing picker).
  ipcMain.handle('proc:list', async () => {
    try { return { ok: true, processes: await listProcesses() }; }
    catch (e) { return { ok: false, error: e.message, processes: [] }; }
  });

  // Clear the learned per-process IP cache (stale / shared IPs).
  ipcMain.handle('proc:clearCache', () => {
    store.set('procIpCache', {});
    return { ok: true };
  });

  // LAN sharing address (for the live IP:port display when the toggle is on).
  ipcMain.handle('net:lanInfo', () => {
    const s = getSettings();
    return { ip: lanIp(), all: lanCandidates(), socksPort: s.socksPort, httpPort: s.httpPort };
  });

  // The renderer saw the OS come back online — the fast path into the watcher
  // (polling alone would take a couple of ticks plus the debounce to notice).
  ipcMain.on('net:online', () => { if (netWatcher) netWatcher.poke('online'); });

  // Kill switch: manual disarm (restore internet) + status query.
  ipcMain.handle('killswitch:disarm', async () => { await disarmKillSwitch(); return { ok: true }; });
  ipcMain.handle('killswitch:status', () => ({ engaged: killEngaged }));
  ipcMain.handle('usage:get', () => ({ totals: usage ? usage.totals : {}, grand: grandTotal(usage ? usage.totals : {}) }));
  // Forget a lifetime total on request — one config, or all of them. Written
  // through at once: an absence the next flush might not reach is a number
  // that comes back at the next launch.
  ipcMain.handle('usage:clear', (e, id) => {
    if (usage && usage.clear(id == null ? null : String(id))) {
      usageStore.set('totals', usage.totals);
      usage.markSaved();
      send('usage', { totals: usage.totals });
    }
    return { ok: true, totals: usage ? usage.totals : {} };
  });
  // Backup: everything the user has, as one JSON string the renderer saves.
  ipcMain.handle('backup:export', () => JSON.stringify(exportBundle({
    version: app.getVersion(),
    store: { servers: store.get('servers', []), subscriptions: store.get('subscriptions', []), chains: getChains(), pool: getPool(), routingProfiles: getRoutingProfiles(), groups: getGroups(), settings: getSettings(), lanUsers: store.get('lanUsers', undefined) },
    usage: usage ? usage.totals : {}
  }), null, 2));
  // Restore: a merge by id (backup.js) — nothing on this machine is lost, and
  // the imported servers go through the same migration a stored one does.
  ipcMain.handle('backup:import', (e, text) => {
    let bundle;
    try { bundle = JSON.parse(String(text || '')); } catch { return { ok: false, error: 'not JSON' }; }
    let r;
    try {
      r = importBundle(bundle, {
        servers: store.get('servers', []), subscriptions: store.get('subscriptions', []),
        chains: getChains(), pool: getPool(), routingProfiles: getRoutingProfiles(), groups: getGroups(), settings: getSettings(), usage: usage ? usage.totals : {},
        lanUsers: store.get('lanUsers', undefined)
      });
    } catch (err) { return { ok: false, error: err.message }; }
    store.assign({ servers: r.next.servers.map(migrateStoredServer), subscriptions: r.next.subscriptions, chains: r.next.chains, pool: r.next.pool, routingProfiles: r.next.routingProfiles, groups: r.next.groups, settings: r.next.settings });
    if (r.next.lanUsers) store.set('lanUsers', r.next.lanUsers);   // users and devices, when the backup had them (backup.js)
    installModulesInUse();   // what the backup brought in shows (modules.js)
    if (usage) { usage.totals = r.next.usage; usage.dirty = true; usageStore.set('totals', usage.totals); usage.markSaved(); }
    refreshTray();
    send('log', { line: `Backup restored: ${r.added.servers} servers, ${r.added.subscriptions} subscriptions, ${r.added.chains} chains, ${r.added.pool} pool entries, ${r.added.routingProfiles} routing profiles, ${r.added.groups} groups added`, level: 'info' });
    return { ok: true, added: r.added };
  });

  // Reconnect on demand: the same leak-free path the network-change recovery
  // uses, so the guard is held across the gap rather than released — and the
  // traffic blocked for it, whatever the kill-switch setting says.
  ipcMain.handle('vpn:reconnect', async () => {
    const id = store.get('activeServerId', null);
    if (!id) return { ok: false, error: 'not connected' };
    try {
      // The hard reconnect (hardReconnect): the user asked, so a full budget
      // again and the pending retry ended; over a live core the teardown
      // first, and after a give-up (the banner's Retry) the core that is gone
      // is built again — the block held until the tunnel is up and answers.
      return await hardReconnect('user', { byHand: true });
    } catch (e) {
      // 'connecting' already went out: without a terminal status the window
      // stays on "Connecting…" and the power button does nothing
      send('status', { state: 'error', message: e.message });
      return { ok: false, error: e.message };
    }
  });
  // The way out when a reconnect has been given up on and the guard is still
  // holding: puts the adapters' own resolvers back, deliberately, on request —
  // never under a live tunnel (releaseGuardOnRequest).
  ipcMain.handle('guard:release', () => releaseGuardOnRequest());

  // Delete the files the app downloaded into the writable bin (userData/bin).
  // Does NOT touch a user-located xray (store.xrayPath) or the bundled bin.
  ipcMain.handle('assets:remove', async () => {
    if (xray.running || (tun && tun.active)) {
      return { ok: false, error: 'disconnect first', assets: assetStatus() };
    }
    const dir = userBin();
    const names = downloadedFileNames();
    const removed = [];
    for (const n of names) {
      const p = path.join(dir, n);
      try { if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); removed.push(n); } } catch {}
    }
    // re-resolve xray (falls back to a user-located path or bundled bin if any)
    xray.binPath = store.get('xrayPath', null);
    xray.forgetVersions();
    send('log', { line: 'Removed downloaded files: ' + (removed.join(', ') || '(none)'), level: 'info' });
    return { ok: true, removed, assets: assetStatus(), xrayReady: xray.binExists(), tunAvailable: makeTun(getSettings(), { quiet: true }).isAvailable() };
  });
}

/** Redirect-following GET returning the body as text (GitHub API and release assets). */
function getBody(url, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 6) return reject(new Error('too many redirects'));
    https.get(url, { headers: { 'User-Agent': 'IRNetFree' } }, (res) => {
      if (res.statusCode >= 300 && res.headers.location) {
        res.resume();
        return resolve(getBody(res.headers.location, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

// cmpVersion lives in assetUpdater.js now (the weekly check needs it too).

/* ----------------------------- lifecycle ----------------------------- */
// One app per user session. The window hides to the tray on close, so a second
// launch — the shortcut again, the logon task — started a whole second app beside
// the first, and ITS launch repair ran against the first one's live session:
// disarmKillSwitch() lifted its kill switch, repairAtLaunch() killed its tunnel
// and put the adapters back on the ISP's resolvers, and both rewrote store.json.
// So the lock is taken here, before the ready handler exists; a second instance
// quits at once, and every way out below checks it — quitting must not touch
// anything that belongs to the first.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();

function focusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * A link opened with the app (deepLink.js). Held until the window takes it,
 * since it may come before there is a window; nothing is written here. A link
 * that is none of what the app reads is dropped without a word.
 */
const pendingLinks = [];
function receiveLink(url) {
  const link = parseDeepLink(url);
  if (!link) return;
  if (pendingLinks.length < 10) pendingLinks.push(link);
  if (!app.isReady()) return;
  focusWindow();
  send('deep-link');
}

// macOS hands a link to the running app, and may do so before it is ready.
app.on('open-url', (e, url) => {
  e.preventDefault();
  receiveLink(url);
});

/** Make this app the one the OS opens irnetfree:// with. A portable build runs from a temp folder: its real file is registered. */
function registerLinkHandler() {
  if (!app.isPackaged) return;
  try {
    if (process.platform === 'win32') app.setAsDefaultProtocolClient(PROTOCOL, process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
    else app.setAsDefaultProtocolClient(PROTOCOL);
  } catch { /* links just do not open the app */ }
}

// The first instance hears about the second launch: bring the window forward.
app.on('second-instance', (e, argv) => {
  const link = linkFromArgv(argv);
  if (link) receiveLink(link);
  // the logon task starts us with --hidden (autostart.js): a running app stays in the tray
  if (Array.isArray(argv) && argv.includes('--hidden')) return;
  focusWindow();
});

app.whenReady().then(() => {
  // A second instance is already quitting (see primaryInstance): it must not
  // repair, write or show anything on its way out.
  if (!primaryInstance) return;
  registerLinkHandler();
  const launchLink = linkFromArgv(process.argv);
  if (launchLink) receiveLink(launchLink);
  const dir = dataDir();
  // The system proxy is journaled (sysproxy.js): what it was before we set it
  // is what every disconnect, quit and exit puts back — and only if we set it.
  useProxyJournal(path.join(dir, 'proxy-journal.json'));
  store = new Store(path.join(dir, 'store.json'), {
    servers: [], subscriptions: [], settings: DEFAULT_SETTINGS, activeServerId: null, xrayPath: null
  }, {
    // Losing the store means losing every saved server — never let that pass
    // unnoticed. A load error also reaches the renderer through app:init, since
    // the window does not exist yet at this point.
    onError: (kind, info) => {
      const line = kind === 'load'
        ? `Saved data could not be read: ${info.reason}` +
          (info.recovered ? ' — recovered from the unsaved copy' : '') +
          (info.backup ? ` (the unreadable file was kept at ${info.backup})` : '')
        : `Could not write saved data to disk: ${info.reason}`;
      send('log', { line, level: 'error' });
      send('store-error', Object.assign({ kind }, info));
    }
  });

  migrateServers();
  migrateSettingsStore();
  getRoutingProfiles();   // today's advanced routing becomes profile rp-default, once
  migrateModulesStore();   // the extensions an older store uses are installed, once
  // A new process has no live connection. An activeServerId still in the store
  // is what a crash or a kill left: the tray marked it "●", and a network change
  // at launch would "recover" a connection nobody asked for. Connect-on-launch
  // reads lastServerId, which stays.
  if (store.get('activeServerId', null)) store.set('activeServerId', null);
  // A proxy journal a dead session left is restored now. Proxy operations run
  // one at a time, so an auto-connect a second later waits for this. Only OUR
  // port marks a leftover of a pre-journal build as ours: a sibling build (the
  // Plus fork) writes the same bypass list for its own port.
  repairSystemProxy({ legacyServer: `127.0.0.1:${getSettings().httpPort}` }).then((r) => {
    if (r === 'restored') send('log', { line: 'The system proxy a previous session left set was put back the way it was', level: 'warn' });
    else if (r === 'legacy') send('log', { line: 'The system proxy an older version left pointing at IRNetFree was switched off', level: 'warn' });
  });
  // Lifetime traffic per config, in its own small file (see the declaration).
  usageStore = new Store(path.join(dir, 'usage.json'), { totals: {} });
  usage = new UsageMeter({ totals: usageStore.get('totals', {}) });
  // the totals of configs deleted since (plan 02 W19): once, at launch — a delete can still be undone while the app runs
  if (usage.prune(usageKeepIds({ servers: store.get('servers', []), groups: getGroups(), chains: getChains() }))) { usageStore.set('totals', usage.totals); usage.markSaved(); }
  // Several internets: each one's bytes this period, its cap, the ones set
  // aside for it (multiWanMeter.js). Caps are read from the settings as they
  // are now; whether the running core uses several internets at all, from the
  // settings it was built with. A reload it asks for waits like the group
  // set-aside's: never beside a connect, a recovery or pending settings.
  mwQuota = createMultiWanQuota({
    usage: usageStore.get('multiWanUsage', {}),
    settings: () => normalizeMultiWan(getSettings().multiWan),
    live: () => (appliedSettings && store.get('activeServerId', null) ? normalizeMultiWan(appliedSettings.multiWan) : null),
    canReload,   // (plan 01 A5)
    pending: () => pendingKeys(),
    reload: (why) => queueReload(why),
    log: (l) => send('log', l),
    // the day a monthly cap renews, as the link's month has it: '1 آذر' in Persian
    notify: ({ name, capGb, period, until, calendar }) => notify('IRNetFree', isEn()
      ? `“${name}” reached its ${capGb} GB ${period === 'day' ? 'daily' : 'monthly'} cap — set aside until ${period === 'day' ? 'tomorrow' : (dayText(until, 'en', calendar) || 'next month')}`
      : `«${name}» به سقف ${capGb} گیگابایتِ ${period === 'day' ? 'روزانه' : 'ماهانه'} رسید — تا ${period === 'day' ? 'فردا' : (dayText(until, 'fa') || 'ماه بعد')} کنار گذاشته شد`)
  });

  const ubin = userBin();

  xray = new XrayManager({
    binPath: store.get('xrayPath', null),
    dataDir: dir,
    extraBinDirs: [ubin],
    onLog: (line, level) => {
      send('log', { line, level });
      healCertPin(line);
      const hop = wgHops.onLine(line, () => getSettings().lang);   // the settings asked only for a line it answers (plan 02 W18)
      if (hop) send('log', hop);
    },
    onStatus: (state, info) => {
      // The proc-routing watcher restarts xray in place; don't surface the
      // old instance's 'stopped' as a disconnect.
      if (xrayReloading && state === 'stopped') return;
      // Unexpected drop (xray died without us asking) while we believe we're
      // connected: the kill switch if enabled, then the recovery (onConnectionDrop).
      if (state === 'stopped' && !userDisconnecting && store.get('activeServerId', null)) {
        onConnectionDrop('core-exited').catch((e) => send('log', { line: 'Recovery after the core exited failed: ' + ((e && e.message) || e), level: 'error' }));
      }
      send('xray-status', { state, info });
    }
  });

  subs = new SubscriptionManager({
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
  // makeTun / doConnect) — so quit and the exit hook always have an instance.
  tun = makeTun(getSettings(), { quiet: true });

  stats = new StatsPoller({
    binPath: xray.anyBin(),
    apiPort: getSettings().apiPort,
    onStats: (s) => {
      // what the app has set aside (groupEvict.js), for the live groups view
      if (s.groups) s.setAside = groupEvict.list();
      // each internet's speed and its period's bytes, while several carry the connection (multiWanMeter.js)
      const mwLive = mwQuota ? mwQuota.rates() : {};
      if (Object.keys(mwLive).length) s.multiWan = { live: mwLive, usage: mwQuota.usage() };
      // …and each LAN user's, while the core carries them (src/modules/lanUsers/ipc.js)
      const luLive = lanUsers ? lanUsers.statsLive() : null;
      if (luLive) s.lanUsers = luLive;
      send('stats', s);
      // a group's members leaving and rejoining the rotation, said in the log
      for (const l of groupHealth.update(s.groups)) send('log', l);
      // ...and one that stays dead set aside, tested by the app until it answers (groupEvict.js)
      for (const l of groupEvict.update(s.groups)) send('log', l);
      groupEvictTick();
      // the internets' bytes into the usage file, lazily: the totals' write below carries them when both are due
      if (mwQuota && mwQuota.dueForSave()) flushMultiWan();
      if (!usage) return;
      usage.tick(s.per);
      // Two cadences on purpose: the live per-second figures already ride
      // `s.per`, so the LIFETIME total only needs to reach the UI every few
      // seconds, and only needs to reach the disk every thirty.
      const now = Date.now();
      if (usage.dirty && now - lastUsageSend >= 5000) { lastUsageSend = now; send('usage', { totals: usage.totals }); }
      if (usage.dueForSave(now)) { usageStore.set('totals', usage.totals); usage.markSaved(now); }
    },
    onRaw: (vars) => {
      reportSilentTunnels(vars);
      // each internet's bytes, from the counters before the groups are folded (multiWanMeter.js) —
      // a cap reached here sets that internet aside and asks for the reload
      if (mwQuota) mwQuota.tick(vars, stats.groupMap, liveMwSplit);
      // each LAN user's bytes (src/modules/lanUsers/meter.js) — a cap reached here turns them off with one reload
      if (lanUsers) lanUsers.tick(vars);
    }
  });

  downloader = new Downloader({
    destDir: ubin,
    onLog: (line, level) => send('log', { line, level }),
    onProgress: (component, pct) => send('asset-progress', { component, pct })
  });

  // The weekly refresh of what the downloader put in place. Never while a
  // tunnel is up; the same after-download steps the manual button takes.
  assetUpdater = new AssetUpdater({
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
    onLog: (line, level) => send('log', { line, level })
  });
  assetUpdater.start();

  // Clear any leftover kill-switch firewall block from a previous crash so the
  // user is never permanently blocked.
  disarmKillSwitch().catch(() => {});

  // The leak guard and its crash repair. A `tun-state.json` left in userData
  // means the last session died with every physical adapter still pointing at a
  // tunnel that is gone — the machine has no working DNS until the originals go
  // back — and the tunnel process it started may still be running with its
  // routes in place. Deliberately NOT awaited: on macOS the restore needs a
  // password prompt and the window must not sit behind it. Every operation on
  // the state file is serialized inside the guard, so a connect that starts
  // while the repair is still running cannot lose its own record.
  leakGuard = new LeakGuard({
    userData: dir,
    onLog: (line, level) => send('log', { line, level }),
    run: tunPlatform.run,
    runScriptPrivileged: tunPlatform.runScriptPrivileged,
    platform: process.platform
  });
  dnsGuardWatch = new DnsGuardWatch({
    guard: leakGuard,
    // and only over a core that is actually running: re-applying the override
    // every 30 s for a core that died only kept the machine pointed at nothing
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
      userData: app.getPath('userData'),
      onLog: (line, level) => send('log', { line, level }),
      guard: async () => {
        await leakGuard.repairAtLaunch();
        if (leakGuard.readState()) throw new Error('Saved DNS recovery is incomplete');
      }
    }).then(e => { if (e) { macRepairError = e; send('log', { line: 'Network recovery required', level: 'error' }); } });
  } else {
    leakGuard.repairAtLaunch().catch((e) => send('log', { line: 'Leak guard repair failed: ' + e.message, level: 'error' }));
    // tun2socks' server bypass routes sit on the physical NIC and outlive a killed app until a reboot (see tunManager.js)
    if (process.platform === 'win32') new TunManager({ userData: dir, onLog: (line, level) => send('log', { line, level }) }).recoverRoutesWindows().catch(() => {});
  }

  registerIpc();
  createWindow();
  createTray();

  // the OS flipped light/dark — the renderer only reacts when theme is 'system'
  nativeTheme.on('updated', () => send('system-theme', { dark: nativeTheme.shouldUseDarkColors }));

  // waking from sleep is the other way the network changes under us
  try {
    const { powerMonitor } = require('electron');
    powerMonitor.on('resume', () => { if (netWatcher) netWatcher.poke('resume'); });
    // macOS / Linux shutdown or reboot (Windows: the window's session-end)
    powerMonitor.on('shutdown', () => {
      teardownSync('session-end');
      scheduleShutdownCancelCheck();
    });
  } catch {}

  mainWindow.once('ready-to-show', () => {
    updateOverlay('off');
    // Connect to the last connection on launch — once the renderer exists, so
    // the 'connecting' and 'connected' events have somewhere to land. Any
    // target a connect takes — a server, a chain, advanced routing, the pool
    // (the service's autoConnectAtLaunch asks the same) — as long as it can
    // still be built; one that cannot is said, not silently skipped. A failure
    // is a log line, the app stays up.
    const boot = getSettings();
    const lastId = store.get('lastServerId', null);
    let buildable = false;
    if (boot.autoConnect && lastId) {
      try { buildPlan(lastId, boot); buildable = true; } catch (e) {
        send('log', { line: `Auto-connect: the last connection (${lastId}) cannot be built any more — ${e.message}`, level: 'error' });
      }
    }
    if (buildable) {
      setTimeout(() => {
        // A connect or a disconnect by hand in this second is the user's
        // answer: this one would overtake it silently (it comes back stale,
        // with no status) and land on the last connection instead.
        if (bootCancelled || isQuitting || store.get('activeServerId', null)) return;
        doConnect(lastId).catch((e) => send('log', { line: 'Auto-connect failed: ' + e.message, level: 'error' }));
      }, 1000);
    }
  });

  // kick off auto-update for subscriptions if enabled
  const st = getSettings();
  if (st.autoUpdateSubs) subs.startAuto(st.autoUpdateInterval);

  app.on('activate', () => {
    // macOS: the Dock icon was clicked. Closing the window HIDES it (see
    // createWindow), so getAllWindows() is never empty here and the click did
    // nothing — the tray menu was the only way back. Show the window we have.
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); return; }
    createWindow();
  });
});

/**
 * The teardown every exit shares: the adapters' resolvers first, then the
 * tunnel, the system proxy, the firewall rules and the core. Each step is
 * best-effort so one failure cannot keep the rest from running.
 */
async function teardownForQuit() {
  userDisconnecting = true;   // quitting on purpose — don't trip the kill switch
  // A connect or a recovery still in flight stops speaking for the app, as at
  // a disconnect: past the xray.stop() below it would start its core again,
  // and nothing would stop that one.
  connGen++;
  recoverGen++;
  try { if (store) store.flush(); } catch {}   // whatever setLazy() still holds
  try { if (assetUpdater) assetUpdater.stop(); } catch {}
  try { stopNetWatcher(); } catch {}
  try { routeWatch.stop(); } catch {}
  try { if (stats) stats.stop(); } catch {}
  try { flushMultiWan(); } catch {}   // first: the totals' own write below carries it
  try { if (siteUsage) siteUsage.flush(); } catch {}   // …and the traffic by site with it
  try { if (usage) { usage.tick(null); usageStore.set('totals', usage.totals); usage.markSaved(); } } catch {}
  // The system proxy before anything that can wait on a password prompt: on
  // macOS the privileged steps below run under the 20 s cap, and a quit that
  // ran out there used to leave every browser aimed at a port nobody listens on.
  try { await setSystemProxy(false, {}); } catch {}
  // macOS: the core too — no password needed, and nothing is left behind if the cap hits
  if (process.platform === 'darwin') { try { if (xray) await xray.stop(); } catch {} }
  if (process.platform === 'darwin') {
    try { await stopAllTuns(); await releaseGuardChecked(leakGuard); }
    catch { send('log', { line: 'Network cleanup pending; recovery retained for next launch', level: 'error' }); }
  } else {
    try { if (leakGuard) await leakGuard.release(); } catch {}
    await stopAllTuns();
  }
  try { await removeLanFirewall(); } catch {}
  try { await disarmKillSwitch(); } catch {}
  try { if (xray) await xray.stop(); } catch {}
}

// A macOS password prompt nobody answers must not hold the quit for ever: past
// this the process goes, and the next launch repairs what is left (leakGuard).
const QUIT_TEARDOWN_MS = 20000;
let quitTeardown = null;   // the teardown in flight, or 'done'

/**
 * Every way out lands here: the tray's Quit and the elevated relaunch (both set
 * isQuitting first), and — on macOS — Cmd+Q, Dock → Quit and a logout or
 * shutdown, which the OS starts with isQuitting still false.
 *
 * Two things the old handler got wrong, both visible only on macOS:
 *  - It returned unless isQuitting was set, so an OS-initiated quit ran no
 *    teardown — and the window's close handler, which hides instead of closing,
 *    then cancelled the quit outright: Cmd+Q only hid the window, and a logout
 *    or shutdown got no teardown either. Whoever force-quit (or was logged out)
 *    at that point left the system proxy pointing at a port nothing listens on.
 *  - Electron does not wait for an async listener: it went on closing windows
 *    while the awaits were still pending. Windows has the synchronous
 *    `process.on('exit')` hook below; macOS has no such fallback for the proxy
 *    or the tunnel (both need a privileged prompt), so the quit has to wait.
 * The first pass therefore holds the quit, runs the teardown once, bounded, and
 * asks to quit again; the second pass lets Electron finish.
 */
app.on('before-quit', (e) => {
  if (!primaryInstance) return;   // a second instance: nothing here is its to tear down
  isQuitting = true;         // the close handler may let the window go now
  if (quitTeardown === 'done') return;
  e.preventDefault();
  if (quitTeardown) return;  // already running — it calls app.quit() when it ends
  let timer = null;
  const deadline = new Promise((resolve) => { timer = setTimeout(resolve, QUIT_TEARDOWN_MS); });
  quitTeardown = Promise.race([teardownForQuit().catch(() => {}), deadline])
    .then(() => { clearTimeout(timer); quitTeardown = 'done'; app.quit(); });
});

app.on('window-all-closed', () => {
  // keep running in tray; quit only on explicit request
});

// Ensure system proxy + TUN routes + kill-switch block are cleared on a hard
// exit (Windows only) — otherwise a kill-switch block would outlive the app and
// leave the machine with no internet.
//
// The same synchronous path runs when the SESSION ends under a live tunnel
// (reason 'session-end'): a Windows shutdown, restart or log-off emits no
// before-quit, so the static DNS on the tunnel peer, the strict firewall group
// and the proxy all survived the reboot; macOS and Linux get it from
// powerMonitor 'shutdown'. Nothing here awaits — the OS gives a few seconds —
// and each step is bounded. It runs once: the exit hook that follows a session
// end finds it done.
let syncTeardownDone = false;
function teardownSync(reason) {
  // A second instance never held any of this: its exit must not lift the first
  // one's system proxy or kill switch.
  if (!primaryInstance || syncTeardownDone) return;
  syncTeardownDone = true;
  // The tunnel and the core are about to go with the process: not a drop to recover.
  isQuitting = true;
  userDisconnecting = true;
  // The system proxy first: the fastest step, and the one every browser depends
  // on. Only what the journal says we set, put back as it was — no journal, no
  // write (a blind ProxyEnable=0 here killed a corporate proxy on every exit).
  try { restoreSystemProxySync(); } catch {}
  // A kill-switch block that outlives the app is a machine with no internet —
  // after a reboot too, until the app is started again. Fast, so before the
  // slow PowerShell restore below.
  if (process.platform === 'win32') {
    try { require('child_process').execFileSync('netsh',
      ['advfirewall', 'firewall', 'delete', 'rule', `name=${KILL_RULE}`], { windowsHide: true, timeout: 5000 }); } catch {}
    // …and a hard reconnect's scoped rules, when they are in (killSwitchWin.js)
    if (killScope) {
      for (const name of [...KILL_RULES.v4, KILL_RULES.v6]) {
        try { require('child_process').execFileSync('netsh', deleteArgs(name), { windowsHide: true, timeout: 5000 }); } catch {}
      }
    }
  }
  try { if (store) store.flush(); } catch {}   // a coalesced write must not die with the process
  // The DNS override outlives the app if nobody puts it back, so it goes before
  // the win32 gate below: on macOS (when we are already root) this is the last
  // chance to restore it without a password prompt nobody can answer here.
  try { if (leakGuard) leakGuard.releaseSync(); } catch {}
  // The core too (the headless service's exit hook does the same): one that
  // outlives the app holds the SOCKS port the next launch needs.
  try { if (xray && xray.proc) xray.proc.kill(); } catch {}
  if (process.platform !== 'win32' && reason === 'exit') return;
  cleanupAllTunsSync();   // every backend a connect started, either kind
}
process.on('exit', () => teardownSync('exit'));

/**
 * macOS / Linux: the 'shutdown' notice can come before every other app has
 * agreed, and one of them can still cancel a logout. The synchronous teardown
 * has then run under a machine that stays up, and its flags would keep every
 * later drop and recovery silent for good. A process still here a minute later
 * was not shut down: the flags go down again, and the window says the
 * connection was taken down. Unref'd — never what keeps a quitting app alive —
 * and a real quit in progress is left alone.
 */
function scheduleShutdownCancelCheck() {
  const timer = setTimeout(() => {
    if (quitTeardown) return;
    isQuitting = false;
    userDisconnecting = false;
    syncTeardownDone = false;
    // Said, not rebuilt: on a macOS TUN a rebuild is a password prompt in the
    // middle of what may still be a slow logout. The user reconnects (or the
    // network watcher does, when the network moves).
    if (store && store.get('activeServerId', null)) {
      // A Mac as non-root: the exit teardown could run nothing privileged, so
      // the TUN is most likely still up — only the system proxy, the core
      // (and a native-service tunnel) may have gone. Saying "taken down" there
      // is not true.
      const partial = process.platform === 'darwin' && !(process.getuid && process.getuid() === 0);
      send('log', {
        line: partial
          ? 'The shutdown was cancelled — the connection may be only partly up (stopping the tunnel needs a password, so it was left running; the system proxy may have been put back); reconnect to be sure'
          : 'The shutdown was cancelled — the connection was taken down for it; reconnect to bring it back',
        level: 'warn'
      });
      reportReconnectFailed(partial ? 'shutdown-cancelled-partial' : 'shutdown-cancelled', { ok: false });
    }
  }, 60000);
  timer.unref();
}
