'use strict';
/**
 * Which settings are BAKED INTO a running connection.
 *
 * Everything in `RECONNECT_KEYS` is consumed either by buildConfig() (so it ends
 * up inside the xray config.json that was written at connect time) or by a
 * connect-time side effect (system proxy, TUN device, LAN firewall rule).
 * xray-core has no hot reload for any of it, so changing one of these while
 * connected does NOTHING until the tunnel is torn down and rebuilt.
 *
 * Persisting such a change silently is what made the app lie to the user: the
 * settings page showed "bypass Iran", the tunnel was still routing everything
 * global — or worse, the user switched *to* global expecting their traffic to be
 * tunnelled while it kept going direct. The UI now asks, and main.js keeps a
 * snapshot of the settings the live connection was actually built from
 * (see `pendingReconnectKeys`).
 *
 * Deliberately NOT in this list:
 *   killSwitch          — read live from the store when a drop is detected
 *   autoUpdateSubs/Interval — the subscription timer is re-armed in settings:set
 *   lang, theme         — renderer only
 */
const { normalizeMultiWan } = require('./multiWan');
const { normalizeAppNames, normalizeAppTargets } = require('./tunApps');

/** Settings the running tunnel was built from; changing one needs a reconnect. */
const RECONNECT_KEYS = [
  // local inbounds / core config
  'socksPort', 'httpPort', 'apiPort', 'allowLan', 'directPorts',
  // traffic by site (siteUsage.js): the sniff is written into the TUN's config at connect
  'siteUsage',
  'dnsManaged', 'dnsRemote', 'dnsDirect', 'ipv6', 'logLevel', 'enableSniffing',
  // routing
  'routingMode', 'blockAds', 'customRules',
  'advancedRouting', 'advancedUseMode', 'routeRules', 'routeDefault', 'procRouteWatch',
  // connect-time side effects
  'systemProxy', 'tunMode',
  // which TUN backend runs, how hard the leak guard holds, the proxy-mode UDP
  // block — all decided when the tunnel is built (phase 3)
  'tunBackend', 'leakGuard', 'blockUdpInProxyMode',
  // who answers DNS inside the sing-box TUN: its config's dns_mode (sing-box 1.14+)
  'singboxDns',
  // the per-app split: a process rule written into the sing-box TUN config at
  // connect time, so changing either half needs the tunnel rebuilt (phase D).
  // `tunApps` is compared as-is, so merely reordering the list asks for a
  // reconnect — deliberate: the list is the user's own order, and a comparison
  // that ignored it would have to sort a copy on every settings save.
  'tunAppMode', 'tunApps',
  // …and the config each listed app rides (tunAppTargets.js): a process rule to
  // a loopback inbound the core opens at connect — see VIEWS
  'tunAppTargets',
  // which core the config is validated on and started with
  'defaultEngine',
  // mux on the servers' own outbounds (mux.js) — written into the config
  'mux',
  // how often a group's health check asks (the observatory's probeInterval)
  'groupProbeSeconds',
  // several internets at once (multiWan.js): which interface each outbound
  // binds is written into the config. Its data caps are not — see VIEWS.
  'multiWan',
  // the extensions (src/renderer/modules.js): only two of them reach a config
  // — multiWan (off, the builder treats it as disabled) and lanUsers (off, no
  // inbound) — so only those two are compared; see VIEWS
  'modules'
];

/**
 * The part of a key's value the running config is actually built from, where
 * that is not the whole value. multiWan is compared as the builder reads it —
 * normalized, so a value saved before its defaults were filled in is not a
 * "change" — and without a link's cap (quotaGb, quotaPeriod, and the month's
 * quotaCalendar and quotaResetDay): the quota (multiWanMeter.js) reads caps
 * live, sets a link aside and reloads the core itself, so changing only a cap
 * while connected must not ask for a reconnect.
 */
const VIEWS = {
  multiWan: (v) => {
    const n = normalizeMultiWan(v);
    return Object.assign({}, n, {
      links: n.links.map((l) => {
        const built = Object.assign({}, l);
        delete built.quotaGb;
        delete built.quotaPeriod;
        delete built.quotaCalendar;
        delete built.quotaResetDay;
        return built;
      })
    });
  },
  // An extension removed or installed changes the running config only where
  // it is one of these two — and multiWan only while several internets are on
  // at all (`all`: the whole settings it came from): chains, groups, WARP… off
  // hide their pages, the connection runs on as it was.
  modules: (v, all) => {
    const m = v && typeof v === 'object' ? v : {};
    return { multiWan: m.multiWan === true && normalizeMultiWan(all && all.multiWan).enabled, lanUsers: m.lanUsers === true };
  },
  // The per-app targets as the decision reads them (tunApps.js): cleaned, and
  // only the apps on the list — an entry for an app no longer listed builds
  // nothing, so dropping or keeping it is no change; removing the app itself
  // already is one (`tunApps`).
  tunAppTargets: (v, all) => {
    const map = normalizeAppTargets(v);
    const out = {};
    for (const name of normalizeAppNames(all && all.tunApps)) if (Object.prototype.hasOwnProperty.call(map, name)) out[name] = map[name];
    return out;
  }
};
const viewOf = (k, v, all) => (VIEWS[k] ? VIEWS[k](v, all) : v);

/**
 * Every key above has a human-readable name in the renderer under the i18n key
 * `set.<key>` (both languages), which is what the apply dialog lists so the user
 * sees *what* changed instead of a bare "some settings changed". Adding a key
 * here means adding those two strings to src/renderer/i18n.js.
 */

/**
 * Order-insensitive deep equality, enough for the shapes settings actually hold
 * (primitives, arrays of primitives, arrays of plain rule objects). Arrays ARE
 * order-sensitive here on purpose: routing rules are evaluated top-down, so
 * reordering them genuinely changes behaviour.
 */
function sameValue(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && sameValue(a[k], b[k]));
  }
  return false;
}

/**
 * Keys in `RECONNECT_KEYS` whose value differs between the settings the live
 * connection was built from (`applied`) and the current ones (`current`).
 *
 * `applied` is null when nothing is connected — then there is nothing to be out
 * of sync with and the result is always empty.
 */
function pendingReconnectKeys(applied, current) {
  if (!applied || !current) return [];
  return RECONNECT_KEYS.filter(k => !sameValue(viewOf(k, applied[k], applied), viewOf(k, current[k], current)));
}

/** Snapshot the reconnect-relevant slice of a settings object (deep-copied). */
function snapshotApplied(settings) {
  const out = {};
  for (const k of RECONNECT_KEYS) {
    const v = settings ? settings[k] : undefined;
    out[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
  }
  return out;
}

module.exports = { RECONNECT_KEYS, VIEWS, pendingReconnectKeys, snapshotApplied, sameValue };
