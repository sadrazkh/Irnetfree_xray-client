'use strict';
/**
 * What both hosts read out of, and migrate in, the store (plan 01 Part B step
 * 2): the settings, groups, chains, pool and routing profiles; the three
 * one-time migrations and the extensions found in use; the picker's
 * selection; the process-routing rules and the addresses they resolve to.
 * main.js and service.js each carried these, identical apart from comments
 * and two seams, now injected:
 *
 *   createStoreView({ store, defaults, forced, send, pendingKeys, modulesExtra })
 *
 *   store         () => the host's Store, read at each call: the desktop opens
 *                 its store at app ready, after these functions exist
 *   defaults      the host's DEFAULT_SETTINGS (host/defaultSettings.js) — the
 *                 very object its Store answers for a store that never saved
 *                 its settings (migrateModulesStore compares against it)
 *   forced        merged over the stored settings on every read: the router's
 *                 ROUTER_FORCED; nothing on the desktop
 *   send          (channel, payload) for a log line
 *   pendingKeys   () => the host's pending-reconnect keys (setRoutingProfiles)
 *   modulesExtra  () => more of what the extensions count as in use: the
 *                 service's relay file (remote.json); none on the desktop
 *
 * Returns the functions under the names the hosts always called them by.
 */
const { migrateStoredServer } = require('../parser');
const { migrateStoredSub } = require('../subscription');
const { migrateSettings } = require('../settingsMigrate');
const { migrateProfiles, mirrorToSettings, isAdvancedSelection, profileIdOf } = require('../routingProfiles');
const { collectProcessIps, pruneProcCache } = require('../procRouter');
const MODS = require('../../renderer/modules');

function createStoreView(ctx) {
  const DEFAULT_SETTINGS = ctx.defaults;
  const FORCED = ctx.forced || {};
  const send = (channel, payload) => ctx.send(channel, payload);
  const pendingKeys = () => ctx.pendingKeys();
  // the host's Store, looked up at each call (see `store` above)
  const store = {
    get: (key, def) => ctx.store().get(key, def),
    set: (key, value) => ctx.store().set(key, value),
    setLazy: (key, value) => ctx.store().setLazy(key, value)
  };

  /* ----------------------------- settings ----------------------------- */

  function getSettings() {
    return Object.assign({}, DEFAULT_SETTINGS, store.get('settings', {}), FORCED);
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

  /* ----------------------------- migrations ----------------------------- */

  /**
   * One-time upgrade of the saved servers to the shape the current parser and
   * config builder expect (see migrateStoredServer). Runs at startup and writes
   * back, so it costs one pass over the list per launch at most — every later read
   * of `servers` sees the migrated records without repeating the work.
   *
   * Silent on purpose: it has to run before anything reads `servers`, and at that
   * point there is no window (no onEvent listener on the service) to send a log line to.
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
   * The stored subscriptions given what they ran with where a key is missing
   * (subscription.js migrateStoredSub: auto-update as it was read, the
   * XrayClient User-Agent the desktop always sent). Writes only when one changed,
   * so every launch after the first costs a pass over the list and no write.
   */
  function migrateSubscriptions() {
    const subs = store.get('subscriptions', []);
    if (!Array.isArray(subs) || !subs.length) return;
    const migrated = subs.map(migrateStoredSub);
    if (!migrated.some((s, i) => s !== subs[i])) return;
    store.set('subscriptions', migrated);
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
   * now — and on the service the relay's own file (modulesExtra; remote/api.js
   * keeps it apart, read-only here).
   */
  function modulesData(settings) {
    const data = { servers: store.get('servers', []), groups: getGroups(), chains: getChains(), pool: getPool(),
      routingProfiles: store.get('routingProfiles', []), settings: settings || getSettings(), lanUsers: store.get('lanUsers', null) };
    return ctx.modulesExtra ? Object.assign(data, ctx.modulesExtra()) : data;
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

  /* ----------------------------- groups, chains, profiles ----------------------------- */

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

  /* ----------------------------- the selection ----------------------------- */

  /**
   * The config the picker points at — a server, a chain, advanced routing, the
   * pool — remembered on its own. `activeServerId` is cleared at every launch (a
   * new process has no live connection) and `lastServerId` only moves on a
   * connect, so every restart used to land the picker on the first server. The
   * renderer resolves it again at launch against what can still be selected
   * (lastServerId, then the first server, when it cannot). Written only when it
   * moved, and coalesced: clicking down a list is a write per click, and on a
   * router every write is flash.
   */
  function setSelection(id) {
    const v = typeof id === 'string' && id ? id : null;
    if (store.get('selectedServerId', null) !== v) store.setLazy('selectedServerId', v);
    return v;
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

  return {
    getSettings, getPool, getGroups, getChains, getRoutingProfiles, setRoutingProfiles,
    migrateServers, migrateSubscriptions, migrateSettingsStore, migrateModulesStore, installModulesInUse, modulesData,
    setSelection, activeProcNames, procRules, loadProcCache, saveProcCache, effectiveSettings
  };
}

module.exports = { createStoreView };
