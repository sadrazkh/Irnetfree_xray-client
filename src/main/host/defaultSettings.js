'use strict';
/**
 * The settings a new store starts with, for both hosts (plan 01 Part B step 2).
 * main.js and service.js each carried a copy, kept equal by hand; they differed
 * in exactly two keys, both on purpose:
 *
 *   systemProxy  desktop true; the headless service false — no desktop session
 *                to set a system proxy for
 *   lang         absent on the desktop (the renderer picks); the service 'fa'
 *
 * DEFAULT_SETTINGS is the desktop's. SERVER_DEFAULT_SETTINGS is a separate copy
 * of it (no nested object shared between the two) with those two keys, `lang`
 * last as the service always had it. Each host hands its own object to its
 * Store as the default AND compares against it (migrateModulesStore: a store
 * that never saved its settings answers this very object).
 */
const DEFAULT_SETTINGS = {
  // the 30000s, away from the 10808/10809/10085 every other Xray client takes
  // (v2rayN, v2rayNG, Nekoray…): two clients on one machine fought over them.
  // A store from before keeps its own choices — settingsMigrate.js moves only
  // the old defaults, once (`portsMoved`).
  socksPort: 30808,
  httpPort: 30809,
  // loopback only. On a VPS `ssh -L` reaches a loopback bind fine; 0.0.0.0
  // would make the auth-less SOCKS port an open relay. The user opts in under
  // Settings → LAN.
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
  siteUsage: false,          // traffic by site (siteUsage.js): the API and the sniff, only when asked
  portsMoved: true,
  systemProxy: true,         // the service's is false: see SERVER_DEFAULT_SETTINGS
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
  // An app it does not name does what its mode says (exclude: direct; only: the
  // connection). Never on a router: no process behind a forwarded packet.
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
  // autostart.js; desktop only) and connect to the last server on launch. Both
  // off: each is a persistent change the user makes on purpose.
  launchAtLogin: false,
  autoConnect: false,
  // OpenWrt gateway (service.js): the devices (by MAC) that go around the
  // tunnel. Applied live to the running gateway — deliberately NOT a reconnect key.
  lanBypassMacs: [],
  // OpenWrt gateway: refuse QUIC (UDP 443) from the LAN so browsers use TCP,
  // which every proxy carries. Applied live. The router turns it on by default.
  lanBlockQuic: false,
  // weekly refresh of the downloaded files, never under a live tunnel — but a
  // router, connected day and night, takes it in its quiet hours (03:00-05:00)
  // and reloads its core on the new files (service.js assetUpdater):
  // 'off' | 'geo' (the data files only — the default: they cannot break a
  // working config) | 'all' (the installed cores too, when a release is newer)
  autoUpdateAssets: 'geo',
  // which surfaces the window shows: 'simple' hides chains, the pool, the log
  // page and the custom-rule editor. A view preference only — renderer-owned,
  // never baked into a config, so it needs no reconnect.
  uiMode: '',   // Windows also offers 'mini', a compact view of Home
  cityFullMode: '',   // the full view to restore when leaving Mini
  // which of the three looks the window wears (renderer-only, like theme)
  skin: 'console',
  theme: 'dark',
  defaultEngine: 'xray',
  // the editor's dialMode card (dialModeCard.js): the decoy names and the
  // ready-made dialModes the person keeps for themselves — [name], [{ name,
  // value }]. Only offered in the editor, so neither is a reconnect key.
  dialModeNames: [],
  dialModePresets: [],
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
  // how often a group's health check asks each member, in seconds
  // (configBuilder.js GROUP_PROBE_CHOICES: 10, 30 or 60; plan 06 O8, the
  // owner's OQ-28). 10 here and on the router; Android's is 30 on purpose
  // (battery). Written into the config: a reconnect key.
  groupProbeSeconds: 10,
  // mux on the servers' own outbounds (mux.js): 'auto' tests each ws /
  // httpupgrade server once and muxes it where it works, 'on' every such
  // server untested, 'off' never — the default: nothing changes unless the
  // user turns it on. Written into the config: a reconnect key.
  mux: 'off'
};

/** The headless service's (router, Linux server): the desktop's, apart from the two keys above. */
const SERVER_DEFAULT_SETTINGS = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), {
  systemProxy: false,        // headless: no desktop session to set a system proxy for
  lang: 'fa'
});

module.exports = { DEFAULT_SETTINGS, SERVER_DEFAULT_SETTINGS };
