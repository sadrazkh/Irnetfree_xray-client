'use strict';
/*
 * The Settings page (plan 03 Part C step C7), from three places in app.js,
 * moved here unchanged and in their order, loaded right before app.js:
 *   - the settings UI, per-app routing (the list and each app's config) and
 *     the ports outside the VPN;
 *   - settings that need a reconnect (the pending banner, the handlers, the
 *     router's devices);
 *   - the simple / advanced view, the Xray binary, the required components,
 *     backup / restore, the first-run files modal and TUN mode.
 * The module mounts that sat between them (multiWan, modules, lanUsers,
 * connections) stay in app.js.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later.
 */

/* ----------------------------- settings UI ----------------------------- */
function applySettingsToUI() {
  const s = state.settings;
  $('#socksPort').value = s.socksPort ?? 30808;
  $('#httpPort').value = s.httpPort ?? 30809;
  renderDirectPorts();
  $('#dnsRemoteInput').value = (s.dnsRemote || []).join(', ');
  $('#dnsDirectInput').value = (s.dnsDirect || []).join(', ');
  $('#optDnsManaged').checked = s.dnsManaged !== false;
  $('#optIpv6').checked = !!s.ipv6;
  $('#logLevel').value = s.logLevel || 'warning';
  $('#langSelect').value = s.lang || 'fa';
  $('#defaultEngine').value = s.defaultEngine || 'xray';
  $('#themeSelect').value = s.theme || 'dark';
  $('#skinSelect').value = s.skin || 'console';
  $('#optSysProxy').checked = !!s.systemProxy;
  $('#optTun').checked = !!s.tunMode;
  $('#optTunBackend').value = s.tunBackend || 'sing-box';
  $('#optTunAppMode').value = s.tunAppMode || 'off';
  // (the app list and each app's config are drawn from the store by updateTunAppRows → renderTunAppList)
  $('#optTunBackend option[value="native-macos"]').hidden = state.platform !== 'darwin';
  $('#nativeMacControls').hidden = state.platform !== 'darwin';
  $('#optLeakGuard').value = s.leakGuard || 'standard';
  $('#optSingboxDns').value = s.singboxDns === 'core' ? 'core' : 'app';
  $('#optBlockUdpProxy').checked = !!s.blockUdpInProxyMode;
  $('#optAllowLan').checked = !!s.allowLan;
  $('#optKillSwitch').checked = !!s.killSwitch;
  $('#optNetAuto').checked = s.autoReconnectOnNetworkChange !== false;
  $('#optNotify').checked = s.notifications !== false;
  $('#optLaunchAtLogin').checked = !!s.launchAtLogin;
  $('#optAutoConnect').checked = !!s.autoConnect;
  $('#optAutoUpdateAssets').value = ['off', 'geo', 'all'].includes(s.autoUpdateAssets) ? s.autoUpdateAssets : 'geo';
  $('#optMux').value = ['auto', 'on', 'off'].includes(s.mux) ? s.mux : 'off';   // off unless the user turned it on
  fillGroupProbe(s.groupProbeSeconds);
  $('#optBlockAds').checked = !!s.blockAds;
  $('#optSniff').checked = s.enableSniffing !== false;
  $('#optAutoUpdate').checked = s.autoUpdateSubs !== false;
  $('#autoInterval').value = s.autoUpdateInterval || 60;
  $('#customRules').value = customRulesToText(s.customRules || []);
  sayCustomRulesUnreadable();

  $$('#routingSeg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === (s.routingMode || 'global')));
  renderSettingCards();   // the cards mirror the selects, so they follow every load
  syncPreset('#dnsRemotePreset', '#dnsRemoteInput');
  syncPreset('#dnsDirectPreset', '#dnsDirectInput');
  updateGuardRows();
  updateTunAppRows();
}

/**
 * How often a group's health check asks each member (plan 06 O8, the owner's
 * OQ-28): the choices configBuilder.js offers (GROUP_PROBE_CHOICES), 10 s the
 * desktop's and the router's default. A value it does not offer shows as 10,
 * which is what the builder writes for it.
 */
const GROUP_PROBE_CHOICES = [10, 30, 60];
const GROUP_PROBE_DEFAULT = 10;
function fillGroupProbe(seconds) {
  const sel = $('#optGroupProbe');
  const n = Number(seconds);
  const now = GROUP_PROBE_CHOICES.includes(n) ? n : GROUP_PROBE_DEFAULT;
  sel.innerHTML = GROUP_PROBE_CHOICES.map((c) => `<option value="${c}">${escapeHtml(t('gprobe.s').replace('{n}', String(c)))}</option>`).join('');
  sel.value = String(now);
}

/**
 * The leak guard only exists inside the tunnel, and the proxy-mode UDP block only
 * exists outside it — so each row is dimmed and disabled in the mode where it does
 * nothing, with a note saying why instead of a control that silently has no effect.
 * Driven by the TUN *switch*, not by the live connection: this is the setting the
 * next connect will be built from.
 */
/**
 * A <select> whose options are CHOICES WITH CONSEQUENCES, drawn as cards.
 *
 * Two of these menus carry whole sentences as option labels — the leak guard's
 * are 110 characters — and no width makes a dropdown a good home for that.
 * Worse, `appearance: none` had them rendering as flat boxes, so the page was a
 * column of identical rectangles hiding the most consequential choices there
 * are.
 *
 * The <select> stays, and stays authoritative: every existing read of `.value`,
 * every `onchange`, and the reconnect dialog that watches these keys keep
 * working untouched. The cards only set the value and dispatch `change`.
 *
 * The label is split on the em dash the strings already use — "Standard — every
 * adapter's DNS…" becomes a title and a description — so there is still ONE
 * copy of each string, and translating the select translates the cards.
 */
function renderOptionCards(selectId, hostId, icons) {
  const sel = $(selectId);
  const host = $(hostId);
  if (!sel || !host) return;
  host.innerHTML = '';
  for (const opt of [...sel.options]) {
    if (opt.hidden) continue;
    const raw = opt.textContent.trim();
    const cut = raw.indexOf('—');
    const title = cut > 0 ? raw.slice(0, cut).trim() : raw;
    const desc = cut > 0 ? raw.slice(cut + 1).trim() : '';
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'opt-card' + (opt.value === sel.value ? ' active' : '');
    card.dataset.value = opt.value;
    card.disabled = sel.disabled;
    card.innerHTML = `<span class="opt-card-ico">${icons[opt.value] || '•'}</span>
      <span class="opt-card-text"><span class="opt-card-title"></span><span class="opt-card-desc"></span></span>
      <span class="opt-card-check">✓</span>`;
    card.querySelector('.opt-card-title').textContent = title;
    card.querySelector('.opt-card-desc').textContent = desc;
    card.onclick = () => {
      if (sel.disabled || sel.value === opt.value) return;
      sel.value = opt.value;
      // exactly the event picking from the menu would have raised
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      renderOptionCards(selectId, hostId, icons);
    };
    host.appendChild(card);
  }
}

const GUARD_ICONS = { off: '⚪', standard: '🛡', strict: '🔒' };
const BACKEND_ICONS = { 'native-macos': '🍎', 'sing-box': '📦', tun2socks: '🧩' };
const TUNAPP_ICONS = { off: '⚪', exclude: '↩', only: '🎯' };
const SBDNS_ICONS = { app: '🛡', core: '📦' };

/** Every card group, from whatever the selects currently hold. */
function renderSettingCards() {
  renderOptionCards('#optLeakGuard', '#leakGuardCards', GUARD_ICONS);
  renderOptionCards('#optTunBackend', '#tunBackendCards', BACKEND_ICONS);
  renderOptionCards('#optTunAppMode', '#tunAppModeCards', TUNAPP_ICONS);
  renderOptionCards('#optSingboxDns', '#singboxDnsCards', SBDNS_ICONS);
}

function updateGuardRows() {
  const tunOn = !!($('#optTun') && $('#optTun').checked);
  const nativeSelected = state.platform === 'darwin' && $('#optTunBackend').value === 'native-macos';
  $('#nativeMacStrict').hidden = !nativeSelected;
  const guardRow = $('#leakGuardRow');
  if (guardRow) {
    guardRow.classList.toggle('disabled', !tunOn);
    $('#optLeakGuard').disabled = !tunOn;
    $('#guardNeedsTun').hidden = tunOn;
    // the pf anchor behind "strict" has never run on a real Mac (phase 3)
    $('#guardMacNote').hidden = state.platform !== 'darwin' || nativeSelected;
    // Strict blocks everything that does not go through the tunnel — and a
    // "direct" route is exactly that. Say so where the two are chosen, not in a
    // log line the user reads after their bank stops loading.
    const s = state.settings || {};
    const modeBypasses = ['bypass-ir', 'bypass-cn', 'direct'].includes(s.routingMode || 'global');
    const bypasses = s.advancedRouting
      // an advanced plan can send traffic direct through its own rules, and —
      // since v0.15 — through the routing mode it applies underneath them
      // (any routing profile that does: each of them can be the one connected)
      ? advPlans().some(p => (p.rules || []).some(r => r && r.target === 'direct') || p.def === 'direct' ||
        (!!p.useMode && modeBypasses))
      : modeBypasses;
    $('#guardStrictRouting').hidden = !(tunOn && $('#optLeakGuard').value === 'strict' && bypasses);
  }
  // who answers DNS inside the sing-box TUN: a sing-box matter, and the strict
  // guard always keeps it with the app (main.js passes 'app' there)
  const sbRow = $('#singboxDnsRow');
  if (sbRow) {
    const strict = $('#optLeakGuard').value === 'strict';
    const usable = tunOn && $('#optTunBackend').value === 'sing-box';
    sbRow.classList.toggle('disabled', !usable || strict);
    $('#optSingboxDns').disabled = !usable || strict;
    $('#sbdnsStrictNote').hidden = !(usable && strict);
  }
  // the cards carry the row's disabled state too
  renderSettingCards();
  const udpRow = $('#udpBlockRow');
  if (udpRow) {
    udpRow.classList.toggle('disabled', tunOn);
    $('#optBlockUdpProxy').disabled = tunOn;
    $('#udpBlockNote').hidden = !tunOn;
  }
}

/**
 * The per-app row: the list only exists once a mode is chosen, and each warning
 * appears only while it is actually true.
 *
 * Both warnings are about a choice made a few centimetres away, so they belong
 * here and not in a log line read after the fact. Strict promises that nothing
 * leaves outside the tunnel — which is precisely what "send these apps around
 * it" asks for, so one of the two has to give. And only sing-box can see the
 * process behind a packet; under tun2socks the list is simply not applied.
 *
 * Values come from the controls, not from state.settings, so the row is right
 * the moment a card is clicked and still right after the save comes back.
 */
function updateTunAppRows() {
  const row = $('#tunAppRow');
  if (!row) return;                     // the settings view is not built yet
  const on = ($('#optTunAppMode').value || 'off') !== 'off';
  $('#tunAppsBlock').hidden = !on;
  $('#tunAppStrictNote').hidden = !(on && $('#optLeakGuard').value === 'strict');
  // Every backend that is not sing-box, not just tun2socks: the native macOS
  // service runs a sing-box of its own, but the app never writes that config,
  // so the rule would never reach it either.
  $('#tunAppNeedsSingbox').hidden = !(on && $('#optTunBackend').value !== 'sing-box');
  // the mode is what an app with no config of its own does: its picker follows it
  if (on) renderTunAppList();
}

/* ------------------- per-app routing: the list and each app's config ------------------- */

/**
 * The stored app list, cleaned as the connect cleans it (tunApps.js
 * normalizeAppNames): trimmed, no blanks, no repeats, the user's order kept.
 */
function readTunApps() {
  const apps = [];
  for (const raw of Array.isArray((state.settings || {}).tunApps) ? state.settings.tunApps : []) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (name && !apps.includes(name)) apps.push(name);
  }
  return apps;
}

/** The stored config of each listed app ({ [app]: target }, tunApps.js), as a copy to change. */
function readTunAppTargets() {
  const m = (state.settings || {}).tunAppTargets;
  return m && typeof m === 'object' && !Array.isArray(m) ? Object.assign({}, m) : {};
}

/**
 * What an app the map does not name rides — what its mode always did: around
 * the tunnel for "except these", the connection for "only these" (tunApps.js).
 * From the select, so the pickers follow a card the moment it is clicked.
 */
function tunAppDefault() {
  return $('#optTunAppMode').value === 'only' ? '' : 'direct';
}

/**
 * An app's picker: the Users page's list (lanUsers.js targetOptions) — the
 * connection, direct, blocked, then every config by its pile (configOptions:
 * the hand-added ones, each subscription by its name, the chains, the groups).
 * A config that is gone stays in the list as gone: the connect blocks that app
 * (tunAppTargets.js), and the picker must not show a choice that is not it.
 */
function tunAppTargetOptions(current) {
  const out = [
    { value: '', label: t('tunapp.target.current') },
    { value: 'direct', label: t('tunapp.target.direct') },
    { value: 'block', label: t('tunapp.target.block') },
    ...configOptions(null, current)
  ];
  if (current && !out.some(o => o.value === current)) out.push({ value: current, label: '⚠ ' + t('tunapp.target.missing') });
  return out;
}

/**
 * The list under the mode cards: a row per app — its process name, its config
 * (makeSearchSelect, the routing pages' and the Users page's picker), ✕.
 * `apps` / `map`: what is being saved right now (the store answers after the
 * reconnect question, and the list should not wait for it).
 */
function renderTunAppList(apps = readTunApps(), map = readTunAppTargets()) {
  const host = $('#tunAppsList');
  if (!host) return;
  const def = tunAppDefault();
  host.innerHTML = '';
  for (const name of apps) {
    const row = document.createElement('div');
    row.className = 'tunapp-item';
    row.setAttribute('role', 'listitem');
    const label = document.createElement('span');
    label.className = 'tunapp-name';
    label.dir = 'ltr';
    label.textContent = name;
    label.title = name;
    const value = Object.prototype.hasOwnProperty.call(map, name) ? map[name] : def;
    const pick = document.createElement('div');
    pick.className = 'tunapp-target';
    const ss = makeSearchSelect({ options: tunAppTargetOptions(value), value, onChange: (v) => saveTunAppTarget(name, v) });
    const cur = ss.querySelector('.ss-current');
    if (cur) cur.setAttribute('aria-label', t('tunapp.targetFor').replace('{app}', () => name));
    pick.appendChild(ss);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn danger tunapp-del';
    del.textContent = '✕';
    del.title = t('tunapp.remove');
    del.setAttribute('aria-label', t('tunapp.remove') + ' — ' + name);
    del.onclick = () => removeTunApp(name);
    row.append(label, pick, del);
    host.appendChild(row);
  }
  $('#tunAppsEmpty').hidden = apps.length > 0;
}

/** One app's config, picked: saved at once (it is a reconnect key — saveSettings asks). */
function saveTunAppTarget(name, target) {
  const map = readTunAppTargets();
  map[name] = target;
  return saveSettings({ tunAppTargets: map });
}

/**
 * Names added at the end of the list — the box takes one, or several on
 * separate lines or after commas (a process name can hold a space: 'Google
 * Chrome'). One already listed is not added twice. → whether any was added.
 */
async function addTunApps(text) {
  const apps = readTunApps();
  let added = 0;
  for (const part of String(text == null ? '' : text).split(/[\r\n,]+/)) {
    const name = part.trim();
    if (name && !apps.includes(name)) { apps.push(name); added++; }
  }
  if (!added) return false;
  const saving = saveSettings({ tunApps: apps });
  renderTunAppList(apps);
  await saving;
  return true;
}

/** An app off the list — and its config with it: an entry for an app not listed builds nothing. */
async function removeTunApp(name) {
  const apps = readTunApps().filter(n => n !== name);
  const map = readTunAppTargets();
  delete map[name];
  const saving = saveSettings({ tunApps: apps, tunAppTargets: map });
  renderTunAppList(apps, map);
  await saving;
}

/* ------------------- ports outside the VPN (directPorts.js) ------------------- */

function readDirectPorts() {
  return state.settings && Array.isArray(state.settings.directPorts) ? state.settings.directPorts.map(r => Object.assign({}, r)) : [];
}

/** The ports the app's other listeners hold, as this page knows them. */
function portsHeldElsewhere() {
  const s = state.settings || {};
  const held = new Set([s.socksPort, s.httpPort, s.apiPort].map(Number));
  for (const e of state.pool || []) for (const k of ['socksPort', 'httpPort']) held.add(Number(e && e[k]));
  return held;
}

/** Why this port cannot be row `index`: an i18n key, or '' when it can. */
function directPortProblem(port, rows, index) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'dp.badPort';
  if (rows.some((r, i) => i !== index && Number(r.port) === port)) return 'dp.dup';
  if (portsHeldElsewhere().has(port)) return 'dp.clash';
  return '';
}

/** The first free port from 30810 up: the app's own neighbourhood, and away from the users' 30820–30822. */
function nextDirectPort(rows) {
  const held = portsHeldElsewhere();
  for (const r of rows) held.add(Number(r.port));
  for (let p = 30810; p < 65535; p++) if (!held.has(p) && !(p >= 30820 && p <= 30822)) return p;
  return 0;
}

function renderDirectPorts(rows = readDirectPorts()) {
  const host = $('#directPortsList');
  if (!host) return;
  // a loopback port on a router serves nobody: its LAN has the users' page
  $('#directPortsBox').hidden = state.flavor === 'openwrt';
  host.innerHTML = '';
  rows.forEach((row, i) => {
    const item = document.createElement('div');
    item.className = 'dp-item';
    item.setAttribute('role', 'listitem');
    const addr = document.createElement('span');
    addr.className = 'dp-addr';
    addr.dir = 'ltr';
    addr.textContent = '127.0.0.1 :';
    const port = document.createElement('input');
    port.type = 'number';
    port.className = 'input dp-port';
    port.dir = 'ltr';
    port.min = '1';
    port.max = '65535';
    port.value = String(row.port);
    port.setAttribute('aria-label', t('dp.port'));
    port.onchange = () => {
      const v = Number(port.value);
      const why = directPortProblem(v, rows, i);
      if (why) { toast(t(why), 'err'); port.value = String(row.port); return; }
      rows[i].port = v;
      saveSettings({ directPorts: rows });
    };
    const type = document.createElement('select');
    type.className = 'select dp-type';
    type.setAttribute('aria-label', t('dp.type'));
    for (const v of ['socks', 'http']) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = v === 'socks' ? 'SOCKS' : 'HTTP';
      type.appendChild(o);
    }
    type.value = row.type === 'http' ? 'http' : 'socks';
    type.onchange = () => { rows[i].type = type.value; saveSettings({ directPorts: rows }); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn danger dp-del';
    del.textContent = '✕';
    del.title = t('dp.remove');
    del.setAttribute('aria-label', t('dp.remove') + ' — ' + row.port);
    del.onclick = () => {
      rows.splice(i, 1);
      renderDirectPorts(rows);
      saveSettings({ directPorts: rows });
    };
    item.append(addr, port, type, del);
    host.appendChild(item);
  });
}

function addDirectPort() {
  const rows = readDirectPorts();
  const port = nextDirectPort(rows);
  if (!port) return;
  rows.push({ port, type: 'socks' });
  renderDirectPorts(rows);
  saveSettings({ directPorts: rows });
}

/** Reflect an input's value in its preset dropdown (or "custom"). */
function syncPreset(selSel, inputSel) {
  const sel = $(selSel);
  if (!sel) return;
  const cur = ($(inputSel).value || '').replace(/\s/g, '');
  const match = Array.from(sel.options).find(o => o.value && o.value.replace(/\s/g, '') === cur);
  sel.value = match ? match.value : '';
}

function customRulesToText(rules) {
  return rules.map(r => {
    const kind = r.domain ? 'domain' : r.ip ? 'ip' : 'port';
    const val = r.domain || r.ip || r.port;
    return `${kind}, ${Array.isArray(val) ? val.join('|') : val}, ${r.outboundTag}`;
  }).join('\n');
}
function textToCustomRules(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(',').map(s => s.trim());
    if (parts.length < 3) continue;
    const [kind, val, tag] = parts;
    const rule = { outboundTag: tag };
    if (kind === 'domain') rule.domain = val.split('|');
    else if (kind === 'ip') rule.ip = val.split('|');
    else if (kind === 'port') rule.port = val;
    else continue;
    out.push(rule);
  }
  return out;
}

/** The Settings page form → settings partial. Only the "Save settings" button uses it. */
function readSettingsForm() {
  return {
    socksPort: parseInt($('#socksPort').value, 10) || 30808,
    httpPort: parseInt($('#httpPort').value, 10) || 30809,
    dnsRemote: listFromInput('#dnsRemoteInput'),
    dnsDirect: listFromInput('#dnsDirectInput'),
    dnsManaged: $('#optDnsManaged').checked,
    ipv6: $('#optIpv6').checked,
    logLevel: $('#logLevel').value,
    systemProxy: $('#optSysProxy').checked,
    tunMode: $('#optTun').checked,
    tunBackend: $('#optTunBackend').value,
    tunAppMode: $('#optTunAppMode').value,
    tunApps: readTunApps(),
    leakGuard: $('#optLeakGuard').value,
    singboxDns: $('#optSingboxDns').value,
    blockUdpInProxyMode: $('#optBlockUdpProxy').checked,
    allowLan: $('#optAllowLan').checked,
    killSwitch: $('#optKillSwitch').checked,
    notifications: $('#optNotify').checked,
    autoConnect: $('#optAutoConnect').checked,
    autoUpdateAssets: $('#optAutoUpdateAssets').value,
    mux: $('#optMux').value,
    groupProbeSeconds: Number($('#optGroupProbe').value) || GROUP_PROBE_DEFAULT,
    blockAds: $('#optBlockAds').checked,
    enableSniffing: $('#optSniff').checked
  };
}
function listFromInput(sel) {
  return $(sel).value.split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Persist a settings partial — ONLY the keys the caller changed. Reading the
 * whole Settings form here used to persist abandoned edits from other pages.
 *
 * Most settings are baked into the running xray config (or applied as a
 * connect-time side effect), so while connected they do NOTHING until the tunnel
 * is rebuilt. Main reports exactly which ones are in that state; we then ask the
 * user instead of leaving the UI claiming a change that isn't live.
 *
 * `silent: true` skips the prompt (the caller shows its own), but the pending
 * state is still recorded so the banner stays accurate.
 *
 * The prompt is for what THIS save changed: a key it made pending, or a pending
 * key it changed again. Asking whenever anything is pending brought the dialog
 * back after "Later" on every unrelated save — the theme, the skin, the language.
 */
async function saveSettings(partial = {}, { silent = false } = {}) {
  const before = (state.pendingReconnect || []).slice();
  const prev = state.settings || {};
  const res = await window.api.setSettings(partial);
  // main returns { settings, pendingReconnect, error? }; tolerate the older bare shape
  state.settings = (res && res.settings) ? res.settings : res;
  state.lastSettingsError = (res && res.error) || null;   // a key main refused (and reverted)
  setPending((res && res.pendingReconnect) || []);

  // The home diagram and the inspector are built from settings, so this is the
  // one place they can go stale. Rebuilding here — on a user action — is what
  // keeps them off the per-second stats path entirely.
  renderTrafficPath(state.connected ? 'connected' : state.connecting ? 'connecting' : 'disconnected');
  renderInspector();

  const now = state.settings || {};
  const changed = (k) => Object.prototype.hasOwnProperty.call(partial, k) && JSON.stringify(prev[k]) !== JSON.stringify(now[k]);
  if (!silent && state.pendingReconnect.some(k => !before.includes(k) || changed(k))) await promptApplySettings();
  return state.pendingReconnect;
}

/* ------------------- settings that need a reconnect ------------------- */

/** Record which settings are saved-but-not-live and refresh the banner. */
function setPending(keys) {
  const next = Array.isArray(keys) ? keys : [];
  // a genuinely new change should bring the banner back even after "later"
  if (next.length > state.pendingReconnect.length) state.pendingDismissed = false;
  state.pendingReconnect = next;
  if (!next.length) state.pendingDismissed = false;
  renderPendingBanner();
}

/** Human-readable names for the changed settings, for the dialog + banner. */
function pendingLabels() {
  return state.pendingReconnect.map(k => t('set.' + k)).filter(Boolean);
}

function renderPendingBanner() {
  const banner = $('#pendingBanner');
  if (!banner) return;
  const show = state.pendingReconnect.length > 0 && state.connected && !state.pendingDismissed;
  banner.hidden = !show;
  if (!show) return;
  const names = pendingLabels();
  const sep = (state.settings.lang || 'fa') === 'en' ? ', ' : '، ';
  const shown = names.slice(0, 3).join(sep);
  $('#pendingBannerText').textContent =
    '⚠ ' + t('apply.bannerText') + ': ' + shown + (names.length > 3 ? ' +' + (names.length - 3) : '');
}

/**
 * Ask whether to rebuild the connection now. Resolves once the user picks; the
 * settings are already saved either way — the only question is when they go live.
 */
function promptApplySettings() {
  return new Promise((resolve) => {
    const modal = $('#applyModal');
    if (!modal || !state.connected || !state.pendingReconnect.length) return resolve(false);

    $('#applyList').innerHTML = pendingLabels()
      .map(n => `<li>${escapeHtml(n)}</li>`).join('');
    // the kill switch turns the reconnect gap into a full internet block —
    // say so, because the user is about to lose connectivity on purpose
    $('#applyKillNote').hidden = !state.settings.killSwitch;
    modal.hidden = false;

    const done = (v) => {
      modal.hidden = true;
      $('#applyNow').onclick = null;
      $('#applyLater').onclick = null;
      $('#applyClose').onclick = null;
      resolve(v);
    };
    // "Later" only closes the dialog — the banner stays up as the reminder that
    // the saved settings are not live yet. Only the banner's own Dismiss hides it.
    const later = () => { renderPendingBanner(); done(false); };

    $('#applyNow').onclick = async () => { done(true); await applySettingsNow(); };
    $('#applyLater').onclick = later;
    $('#applyClose').onclick = later;
  });
}

/** Tear the tunnel down and rebuild it so the pending settings take effect. */
async function applySettingsNow() {
  $('#pendingBanner').hidden = true;
  try {
    const res = await window.api.applySettings();
    if (res && res.ok) {
      setPending([]);
      toast(t('apply.done'), 'ok');
      return true;
    }
    // The user disconnected (or connected elsewhere) while the rebuild was in
    // flight, so it abandoned itself. Nothing failed — they changed their mind,
    // and the 'disconnected' status has already repainted the UI. Stay quiet.
    if (res && res.stale) { renderPendingBanner(); return false; }
    // a failed reconnect with the kill switch armed leaves the internet blocked
    // ON PURPOSE — onKillSwitch shows the disarm banner, so just explain why.
    toast((res && res.error) || t('apply.failed'), 'err');
    if (res && res.killSwitchEngaged) toast(t('apply.stillBlocked'), 'warn');
  } catch (e) {
    toast(t('apply.failed') + ': ' + e.message, 'err');
  }
  renderPendingBanner();
  return false;
}

$('#pendingApply').onclick = () => applySettingsNow();
$('#pendingDismiss').onclick = () => { state.pendingDismissed = true; renderPendingBanner(); };
// Windows: the logon task starts another copy — point it at this one, or leave it for this run
$('#autostartFix').onclick = () => repointAutostart();
$('#autostartDismiss').onclick = () => { state.autostartStale = null; renderAutostartBanner(); };

$('#btnSaveSettings').onclick = async () => {
  await saveSettings(readSettingsForm());
  $('#savedHint').textContent = t('saved');
  setTimeout(() => ($('#savedHint').textContent = ''), 1800);
  toast(t('t.settingsSaved'), 'ok');
};

/* routing */
$$('#routingSeg .seg-btn').forEach(btn => {
  btn.onclick = async () => {
    $$('#routingSeg .seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    await saveSettings({ routingMode: btn.dataset.mode });
    updateGuardRows();   // whether the strict guard now contradicts the routing
    renderAdvanced();    // the advanced card names the mode it applies
    toast(t('t.routingMode') + ': ' + btn.textContent, 'ok');
  };
});
$('#optBlockAds').onchange = () => saveSettings({ blockAds: $('#optBlockAds').checked });
$('#optSniff').onchange = () => saveSettings({ enableSniffing: $('#optSniff').checked });

/* DNS presets — pick a provider to fill the input, or type a custom value */
$('#dnsRemotePreset').onchange = () => {
  const v = $('#dnsRemotePreset').value;
  if (v) { $('#dnsRemoteInput').value = v.split(',').join(', '); saveSettings({ dnsRemote: listFromInput('#dnsRemoteInput') }); toast(t('dns.set'), 'ok'); }
};
$('#dnsRemoteInput').oninput = () => syncPreset('#dnsRemotePreset', '#dnsRemoteInput');
$('#dnsDirectPreset').onchange = () => {
  const v = $('#dnsDirectPreset').value;
  if (v) { $('#dnsDirectInput').value = v.split(',').join(', '); saveSettings({ dnsDirect: listFromInput('#dnsDirectInput') }); toast(t('dns.set'), 'ok'); }
};
$('#dnsDirectInput').oninput = () => syncPreset('#dnsDirectPreset', '#dnsDirectInput');
$('#optDnsManaged').onchange = () => saveSettings({ dnsManaged: $('#optDnsManaged').checked });
$('#optIpv6').onchange = () => saveSettings({ ipv6: $('#optIpv6').checked });

/* TUN backend / leak guard / proxy-mode UDP block — each saves only its own key.
   The backend and the guard both decide whether the per-app row's warnings are
   true, so each of them refreshes that row too. */
$('#optTunBackend').onchange = () => { saveSettings({ tunBackend: $('#optTunBackend').value }); updateGuardRows(); updateTunAppRows(); };
$$('[data-native-service]').forEach(button => {
  button.onclick = async () => {
    const buttons = $$('[data-native-service]');
    buttons.forEach(item => { item.disabled = true; });
    const output = $('#nativeMacStatus');
    output.textContent = t('native.working');
    try {
      const reply = await window.api.nativeService(button.dataset.nativeService);
      if (!reply || !reply.ok) throw new Error(reply?.error || t('native.failed'));
      const known = ['enabled', 'requiresApproval', 'notRegistered', 'notFound'];
      output.textContent = known.includes(reply.status) ? t(`native.${reply.status}`) : t('native.unknown');
      if (reply.active === true) output.textContent += ' · ' + t('native.active');
    } catch (error) {
      // The daemon's words are English and technical. They go on a line of their
      // own, UNDER a sentence the user can read — never glued to the end of it.
      output.replaceChildren(t('native.failed'));
      if (error.message) output.append(document.createElement('br'), error.message);
      toast(t('native.failed'), 'err');
    } finally { buttons.forEach(item => { item.disabled = false; }); }
  };
});
$('#optLeakGuard').onchange = () => { saveSettings({ leakGuard: $('#optLeakGuard').value }); updateGuardRows(); updateTunAppRows(); };
$('#optSingboxDns').onchange = () => { saveSettings({ singboxDns: $('#optSingboxDns').value }); updateGuardRows(); };
$('#optBlockUdpProxy').onchange = () => saveSettings({ blockUdpInProxyMode: $('#optBlockUdpProxy').checked });

/* per-app routing — the mode saves itself; an app added, removed or given a config is saved at once */
$('#optTunAppMode').onchange = () => { saveSettings({ tunAppMode: $('#optTunAppMode').value }); updateTunAppRows(); };

/** The box's names onto the list (Enter or the button); the box empties once they are on it. */
async function addTunAppsFromBox() {
  const box = $('#tunAppAdd');
  const text = box.value;
  if (!text.trim()) return;
  box.value = '';
  if (!(await addTunApps(text))) toast(t('tunapp.already'), 'warn');
}
$('#btnTunAppAdd').onclick = () => addTunAppsFromBox();
$('#btnDirectPortAdd').onclick = addDirectPort;
$('#tunAppAdd').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addTunAppsFromBox(); } };

/**
 * Pick a name instead of typing it. The list is the apps that currently have an
 * open connection — not every running app — and what goes onto the app list is
 * each one's `exe`: the image file's leaf name (`chrome.exe`, `Google Chrome`),
 * which is the only string sing-box's `process_name` rule matches. The name the
 * OS calls the process by ('chrome') is a different string that matches nothing
 * here — the routing page's picker goes on storing that one, which is why the
 * two ask processOptions() for different values.
 */
$('#btnTunAppsPick').onclick = async () => {
  let res = null;
  try { res = await window.api.listProcesses(); } catch { res = null; }
  // the enumeration itself failed: say what went wrong instead of claiming the
  // machine is running nothing
  if (res && res.error) { toast(res.error, 'err'); return; }
  const procs = (res && res.ok) ? (res.processes || []) : [];
  // nothing to offer: say so rather than opening an empty menu. The list the
  // routing page already loaded is left alone — this failure says nothing about it.
  if (!procs.length) { toast(t('tunapp.pickNone'), 'warn'); return; }
  state.procList = procs;
  const pick = $('#tunAppsPick');
  pick.innerHTML = processOptions('', { exe: true });   // escapes every name it puts in
  pick.value = '';
  pick.hidden = false;
};

$('#tunAppsPick').onchange = () => {
  const name = $('#tunAppsPick').value;
  $('#tunAppsPick').hidden = true;      // picked or dismissed, the menu is done
  if (!name) return;
  addTunApps(name);                     // one already listed is simply not added again
};

/* kill switch toggle — read live when a drop happens, so it needs no reconnect */
$('#optKillSwitch').onchange = async () => {
  await saveSettings({ killSwitch: $('#optKillSwitch').checked });
  updateKillStatus();
  // kill switch uses the Windows firewall → needs admin (same as TUN)
  if ($('#optKillSwitch').checked && state.platform === 'win32' && !state.elevated) {
    if (await promptRelaunchAdmin()) return;
  }
};

/* auto-reconnect toggle — read live at recovery time, so it needs no reconnect */
$('#optNetAuto').onchange = () => saveSettings({ autoReconnectOnNetworkChange: $('#optNetAuto').checked });
$('#optNotify').onchange = () => saveSettings({ notifications: $('#optNotify').checked });
$('#optAutoConnect').onchange = () => saveSettings({ autoConnect: $('#optAutoConnect').checked });
$('#optAutoUpdateAssets').onchange = () => saveSettings({ autoUpdateAssets: $('#optAutoUpdateAssets').value });
// mux is written into the config: saved, then offered as a reconnect like the other config keys
$('#optMux').onchange = () => saveSettings({ mux: $('#optMux').value });
// the group health check's interval (plan 06 O8): written into the config, so offered as a reconnect too
$('#optGroupProbe').onchange = () => saveSettings({ groupProbeSeconds: Number($('#optGroupProbe').value) || GROUP_PROBE_DEFAULT });
// Deliberately NOT in readSettingsForm(): a plain "save" must never re-run the
// OS registration. Main refuses and reverts when the OS says no — the switch
// then follows what was actually stored, and the reason is shown.
$('#optLaunchAtLogin').onchange = async () => {
  await saveSettings({ launchAtLogin: $('#optLaunchAtLogin').checked });
  $('#optLaunchAtLogin').checked = !!state.settings.launchAtLogin;
  if (state.lastSettingsError) toast(t('login.failed') + ': ' + state.lastSettingsError, 'err');
};

function updateKillStatus() {
  const el = $('#killStatus');
  if (!el) return;
  if (state.flavor === 'openwrt') {
    // the router's: armed — and whether it blocks right now — comes from the service (a snapshot, a killswitch event)
    const ks = state.killSwitch;
    if (!ks || !ks.armed) { el.textContent = ''; el.className = 'tun-status'; return; }
    el.textContent = t(ks.blocking ? 'kill.routerBlocked' : 'kill.routerArmed');
    el.className = 'tun-status ' + (ks.blocking ? 'warn' : 'ok');
    return;
  }
  if (!state.settings.killSwitch) { el.textContent = ''; el.className = 'tun-status'; return; }
  if (state.platform !== 'win32') { el.textContent = t('kill.winOnly'); el.className = 'tun-status warn'; return; }
  if (!state.elevated) { el.textContent = t('kill.needAdmin'); el.className = 'tun-status warn'; return; }
  el.textContent = t('kill.ready'); el.className = 'tun-status ok';
}

$('#optAllowLan').onchange = async () => {
  // the reconnect prompt (saveSettings) already explains that it isn't live yet
  await saveSettings({ allowLan: $('#optAllowLan').checked });
  updateLanInfo();
};

/** Show the address LAN clients should point their proxy at (when sharing). */
async function updateLanInfo() {
  const el = $('#lanInfo');
  if (!el) return;
  if (!state.settings.allowLan) { el.textContent = ''; el.className = 'tun-status'; return; }
  // when connected the live values come from the status event; otherwise ask main
  let info = (state.connected && state.lan && state.lan.ip) ? state.lan : null;
  if (!info) { try { info = await window.api.lanInfo(); } catch { info = null; } }
  if (info && info.ip) {
    el.innerHTML = `${escapeHtml(t('lan.address'))}: ` +
      `<b dir="ltr">${escapeHtml(info.ip)}:${escapeHtml(info.httpPort)}</b> (HTTP) • ` +
      `<b dir="ltr">${escapeHtml(info.ip)}:${escapeHtml(info.socksPort)}</b> (SOCKS)`;
    el.className = 'tun-status ok';
  } else {
    el.textContent = t('lan.noIp');
    el.className = 'tun-status warn';
  }
}

/**
 * OpenWrt: the router IS the tunnel for the LAN, so the switches that only
 * mean something on a desktop go (system proxy, login item, the TUN switch
 * and its backend choice — fixed there, per-app routing — no process behind a
 * forwarded packet, the proxy-mode UDP block, the leak-guard cards) and the
 * device list comes. The parts that read state as they render (the mode card,
 * the TUN status line, Required files, the inspector) check the flavour
 * themselves.
 */
function applyFlavor() {
  const rt = state.flavor === 'openwrt';
  $('#gwRow').hidden = !rt;
  $('#insGatewayRow').hidden = !rt;
  // ...and "DNS managed by the app": on a router the service forces it on (the
  // core must answer every port-53 packet from the LAN), so the switch would lie
  for (const id of ['optSysProxy', 'optLaunchAtLogin', 'optDnsManaged']) {
    const row = $('#' + id).closest('.switch-row');
    if (row) row.hidden = rt;
  }
  // The kill switch row stays on the router, with the router's wording (K1):
  // while the VPN is on and the tunnel is down, the LAN has no internet. The
  // banner's wording and its "off" action follow (K4): turning the VPN off
  // (= disconnect) is what disarms it. Relabelled through data-i18n so a
  // language switch keeps the wording.
  const relabel = (el, key) => { if (!el) return; el.setAttribute('data-i18n', key); el.textContent = t(key); };
  const ksRow = $('#optKillSwitch').closest('.switch-row');
  if (ksRow) {
    ksRow.hidden = false;
    relabel(ksRow.querySelector('.switch-title'), rt ? 'kill.routerTitle' : 'kill.title');
    relabel(ksRow.querySelector('.switch-sub'), rt ? 'kill.routerSub' : 'kill.sub');
  }
  relabel($('#killBanner .kill-banner-text'), rt ? 'kill.routerBlocked' : 'kill.blocked');
  relabel($('#killDisarm'), rt ? 'kill.routerOff' : 'kill.disarm');
  $('#killStatus').hidden = false;
  // "Connect automatically" is, on a router, "Connect when the router starts":
  // after a reboot or a power cut the VPN comes back as it was (B1) — the same
  // setting, named for what it does there
  const acRow = $('#optAutoConnect').closest('.switch-row');
  if (acRow) {
    relabel(acRow.querySelector('.switch-title'), rt ? 'autoconn.routerTitle' : 'autoconn.title');
    relabel(acRow.querySelector('.switch-sub'), rt ? 'autoconn.routerSub' : 'autoconn.sub');
  }
  $('#tunBackendRow').hidden = rt;
  // the router's resolver is dnsmasq: its tunnel's DNS is always the app's (tunSingbox.dnsModeFor)
  $('#singboxDnsRow').hidden = rt;
  $('#tunAppRow').hidden = rt;
  // The router's tunnel is the whole network's, always (field report G2): no
  // TUN switch (its wording is the desktop's — admin rights, "the system"), in
  // its place one line saying so; no proxy-mode UDP block (there is no proxy
  // mode), and no leak-guard cards (the DNS guard they choose is skipped on a
  // router, where dnsmasq answers the LAN through the tunnel) — except while
  // the store still holds "strict" (a desktop backup restored earlier): that
  // level does reach the router's sing-box (strict_route), so it stays in
  // view, where it can be set back.
  const tunRow = $('#optTun').closest('.switch-row');
  if (tunRow) tunRow.hidden = rt;
  $('#tunRouterNote').hidden = !rt;
  $('#udpBlockRow').hidden = rt;
  const guardHidden = rt && (state.settings || {}).leakGuard !== 'strict';
  $('#leakGuardRow').hidden = guardHidden;
  // The inspector mirrors Settings: a row there that no switch stands behind
  // is the "Gateway" the owner could not place (G1). The whole-network row
  // stands for TUN; the guard row follows the guard (renderInspector).
  $('#insTunRow').hidden = rt;
  $('#insGuardRow').hidden = guardHidden;
  // "Allow LAN" on a router only opens the SOCKS/HTTP ports to the LAN (the
  // whole network is tunnelled either way): named for that, or "off" reads as
  // "the LAN gets no VPN"
  const lanRow = $('#optAllowLan').closest('.switch-row');
  if (lanRow) {
    relabel(lanRow.querySelector('.switch-title'), rt ? 'lan.routerTitle' : 'lan.title');
    relabel(lanRow.querySelector('.switch-sub'), rt ? 'lan.routerSub' : 'lan.sub');
  }
  // remote access is set up in LuCI; this page says where, with links
  $('#gwRemoteRow').hidden = !rt;
  if (rt) renderRemotePointer();
  $('#gwQuicRow').hidden = !rt;
  $('#optLanBlockQuic').checked = !!state.settings.lanBlockQuic;
  if (rt) renderLanDevices();
}
$('#optLanBlockQuic').onchange = async () => {
  // not a reconnect key: the service replaces the nft table under the live tunnel
  await saveSettings({ lanBlockQuic: $('#optLanBlockQuic').checked }, { silent: true });
  toast(t('gw.saved'), 'ok');
};

/** The devices behind the router, each with its "direct" tick. */
async function renderLanDevices() {
  const host = $('#gwList');
  if (!host || state.flavor !== 'openwrt' || !window.api.lanDevices) return;
  let devices = [];
  try { devices = (await window.api.lanDevices()) || []; } catch { devices = []; }
  const bypass = new Set((state.settings.lanBypassMacs || []).map(m => String(m).toLowerCase()));
  // an excluded device that is not on the network right now still shows, so it can be un-excluded
  for (const mac of bypass) if (!devices.some(d => d.mac === mac)) devices.push({ mac, ip: '', name: '', online: false });
  host.innerHTML = '';
  if (!devices.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = t('gw.none');
    host.appendChild(p);
    return;
  }
  for (const d of devices) {
    const row = document.createElement('label');
    row.className = 'gw-item';
    row.innerHTML =
      `<span class="gw-dot${d.online ? ' on' : ''}" title="${escapeHtml(t(d.online ? 'gw.online' : 'gw.offline'))}"></span>` +
      `<span class="gw-name">${escapeHtml(d.name || d.mac)}</span>` +
      `<span class="gw-meta">${escapeHtml(d.ip || '')}${d.ip ? ' · ' : ''}${escapeHtml(d.mac)}</span>` +
      `<span class="gw-direct">${escapeHtml(t('gw.direct'))}</span>` +
      `<input type="checkbox" class="gw-check"${bypass.has(d.mac) ? ' checked' : ''} />`;
    row.querySelector('.gw-check').onchange = async (e) => {
      const next = new Set(bypass);
      if (e.target.checked) next.add(d.mac); else next.delete(d.mac);
      // not a reconnect key: the service replaces the nft set under the live tunnel
      await saveSettings({ lanBypassMacs: [...next] }, { silent: true });
      toast(t('gw.saved'), 'ok');
      renderLanDevices();
    };
    host.appendChild(row);
  }
}
$('#btnGwRefresh').onclick = () => renderLanDevices();

/**
 * Settings, scrolled to one row. A category chip or a search can be hiding the
 * row's card — then the page is un-filtered first, or the jump lands nowhere.
 * Only the content column scrolls: scrollIntoView would scroll the page itself
 * as well and push the frameless window's title bar out of view.
 */
function openSettingAt(sel) {
  showView('settings');
  const el = $(sel);
  if (!el) return;
  const card = el.closest('.card');
  if (card && card.hidden) {
    const all = document.querySelector('.settings-chip[data-category="all"]');
    if (all) all.click();
  }
  const column = el.closest('.content');
  if (column) column.scrollTop += el.getBoundingClientRect().top - column.getBoundingClientRect().top - 12;
}
// The inspector's gateway row is a status, not a switch: its tooltip says what
// it means, and a click opens the one thing about it that can be changed — which
// devices go direct (#gwRow starts with the same explanation).
$('#insGatewayRow').onclick = () => openSettingAt('#gwRow');

/**
 * The router's pointer to remote access (field report 17), its two places as
 * links: LuCI's Remote access page on this router (uhttpd, the router's own
 * port — not this page's) and the guide. The words are gw.remote verbatim; a
 * translation without "LuCI … (" and "docs/remote.md" in it stays plain text.
 * applyI18n resets the paragraph to that plain text, so a language switch
 * renders it again.
 */
function renderRemotePointer() {
  const p = $('#gwRemote');
  if (!p) return;
  const text = t('gw.remote');
  const guide = 'docs/remote.md';
  const a = text.indexOf('LuCI'), b = text.indexOf(' (', a), g = text.indexOf(guide, b);
  if (a < 0 || b < 0 || g < 0) { p.replaceChildren(text); return; }
  const link = (label, href) => {
    const el = document.createElement('a');
    el.textContent = label;
    el.href = href;
    el.target = '_blank';
    el.rel = 'noopener';
    return el;
  };
  p.replaceChildren(
    text.slice(0, a),
    link(text.slice(a, b), `${location.protocol}//${location.hostname}/cgi-bin/luci/admin/services/irnetfree/remote`),
    text.slice(b, g),
    link(guide, 'https://github.com/sadrazkh/Irnetfree_xray-client/blob/main/' + guide),
    text.slice(g + guide.length));
}

/**
 * The custom rules' IP and port values no core reads — left out of the
 * config (ruleValues.js) — said under the box as they are typed, as the
 * advanced editor says them under each rule.
 */
function sayCustomRulesUnreadable() {
  const box = $('#customRules');
  const note = $('#customRulesBad');
  if (!box || !note) return;
  const RV = typeof RuleValues === 'object' && RuleValues ? RuleValues : null;
  const rules = RV ? textToCustomRules(box.value || '') : [];
  const ips = [].concat(...rules.filter((r) => r.ip).map((r) => RV.unusable('ip', r.ip)));
  const ports = [].concat(...rules.filter((r) => r.port).map((r) => RV.unusable('port', r.port)));
  const said = [];
  if (ips.length) said.push(t('adv.badIps').replace('{list}', ips.slice(0, 3).join(', ')));
  if (ports.length) said.push(t('adv.badPorts').replace('{list}', ports.slice(0, 3).join(', ')));
  note.hidden = !said.length;
  note.textContent = said.join(' · ');
}
if ($('#customRules')) $('#customRules').addEventListener('input', sayCustomRulesUnreadable);

$('#btnSaveRules').onclick = async () => {
  const rules = textToCustomRules($('#customRules').value);
  await saveSettings({ customRules: rules });
  await warnAboutGeoCodes(rules);
  toast(t('t.rulesSaved') + ' (' + rules.length + ')', 'ok');
};

/* ------------------------- simple / advanced view ------------------------- */

/**
 * Which surfaces are on show. A view preference and nothing more: everything
 * `simple` hides is reachable again in one click, and nothing hidden is needed
 * to get connected — that is the rule the mode has to keep.
 *
 * The default is decided once, from what the user already has: somebody with a
 * chain, a pool entry or a routing rule is already a pro user and must not find
 * their tools missing after an update; a fresh install starts clean.
 */
function defaultUiMode() {
  const s = state.settings || {};
  const hasPro = (state.chains || []).length > 0 || (state.groups || []).length > 0 || (state.pool || []).length > 0 ||
    (s.routeRules || []).length > 0 || !!s.advancedRouting ||
    (state.profiles || []).some(p => (p.rules || []).length > 0);
  return hasPro ? 'advanced' : 'simple';
}

function applyUiMode(mode) {
  const m = mode === 'mini' && windowCity.canMini ? 'mini' : mode === 'simple' ? 'simple' : 'advanced';
  document.body.dataset.uiMode = m;
  const btn = $('#btnUiMode');
  if (btn) btn.textContent = 'MODE: ' + (m === 'simple' ? t('ui.simple') : t('ui.advanced')).toUpperCase();
  if (windowCity.canMini) windowCity.mode(m);
  else if (windowCity.enabled) windowCity.showLabels();
  // a hidden view must never stay the visible one
  if (m === 'simple') {
    const cur = document.querySelector('.nav-item.active');
    if (cur && cur.classList.contains('pro-only')) showView('home');
  }
}

$('#btnUiMode').onclick = async () => {
  if (windowCity.canMini) return windowCity.menu();
  const next = (state.settings.uiMode || defaultUiMode()) === 'simple' ? 'advanced' : 'simple';
  await saveSettings({ uiMode: next });
  applyUiMode(next);
  toast(next === 'simple' ? t('ui.toSimple') : t('ui.toAdvanced'), 'ok');
};

// the inspector repeats the two actions people reach for most
const insPing = $('#btnInsPing');
if (insPing) insPing.onclick = () => $('#btnQuickPing').click();
const insIp = $('#btnInsIp');
if (insIp) insIp.onclick = () => $('#btnCheckIp').click();

/* ----------------------------- xray binary ----------------------------- */
/**
 * Is ANY Xray-format core installed? The official core and the PattN fork run
 * the exact same config, so either one makes the app usable — a fork-only user
 * must not be told "Xray core not found".
 */
function anyXrayCore() {
  const a = state.assets || {};
  return !!(a.xray || a['xray-pattn']);
}

/** @param {boolean} ready any Xray-format core installed (see anyXrayCore) */
function updateXrayStatus(ready) {
  const el = $('#xrayStatus');
  if (ready) {
    el.textContent = t('xray.ok');
    el.className = 'xray-status ok';
  } else {
    el.textContent = t('xray.missing');
    el.className = 'xray-status missing';
  }
}
$('#btnLocateXray').onclick = async () => {
  const res = await window.api.locateXray();
  if (res.ok) { updateXrayStatus(res.ready); state.assets.xray = res.ready; renderComponents(); toast(t('t.xraySet'), 'ok'); }
};
$('#btnOpenData').onclick = () => window.api.openDataDir();
$('#btnDownloadHelp').onclick = () => {
  window.api.openExternal('https://github.com/XTLS/Xray-core/releases/latest');
  toast(t('t.xrayDownPage'));
};

/* ----------------------------- required components ----------------------------- */
// `pick`: the row offers the version picker (corePicker.js) beside its update button
const COMPONENTS = [
  { key: 'xray', label: 'comp.xray', ver: 'xray', pick: true },
  { key: 'xray-pattn', label: 'comp.xrayPattn', ver: 'xray-pattn', pick: true },
  { key: 'sing-box', label: 'comp.singbox', ver: 'sing-box', pick: true, has: (a) => !!a['sing-box'] },
  { key: 'geo', label: 'comp.geo', has: (a) => a.geoip && a.geosite },
  { key: 'tun2socks', label: 'comp.tun2socksLegacy' },
  { key: 'wintun', label: 'comp.wintun', winOnly: true }
];

function renderComponents() {
  const list = $('#compList');
  list.innerHTML = '';
  const a = state.assets || {};
  const isWin = (a.platform || 'win32') === 'win32';
  const rt = state.flavor === 'openwrt';

  for (const c of COMPONENTS) {
    if (c.winOnly && !isWin) continue;
    // a router's tunnel is sing-box's: tun2socks never runs there, wintun is Windows'
    if (rt && (c.key === 'tun2socks' || c.key === 'wintun')) continue;
    const present = c.has ? c.has(a) : !!a[c.key];
    const v = c.ver && present ? state.coreVersions[c.ver] : '';
    const ver = v ? ` <span class="comp-ver">v${escapeHtml(v)}</span>` : '';
    // sing-box on a router is the whole-network tunnel, not a TUN mode's backend
    const label = rt && c.key === 'sing-box' ? 'comp.singboxRouter' : c.label;
    // a core: «انتخاب نسخه» first, then the update button exactly as it was
    const pick = c.pick ? `<button class="btn ghost comp-pick" type="button">${escapeHtml(t('cv.choose'))}</button>` : '';
    const row = document.createElement('div');
    row.className = 'comp-row';
    row.innerHTML = `
      <div class="comp-info">
        <span class="comp-dot ${present ? 'ok' : 'missing'}"></span>
        <span class="comp-name">${escapeHtml(t(label))}${ver}</span>
        <span class="comp-state ${present ? 'ok' : 'missing'}">${present ? t('comp.installed') : t('comp.missing')}</span>
      </div>
      <div class="comp-actions">${pick}<button class="btn ${present ? 'ghost' : 'primary'} comp-btn">${present ? t('btn.update') : t('btn.download')}</button></div>`;
    const btn = row.querySelector('.comp-btn');
    btn.onclick = () => downloadComponent(c.key, btn);
    const pickBtn = row.querySelector('.comp-pick');
    if (pickBtn) pickBtn.onclick = () => openCorePicker(c.key, pickBtn);
    list.appendChild(row);
  }

  // the Routing page's "download geo files" note is a static hint today and
  // shows even when both files are installed — tie it to the real state
  const note = $('#routingGeoNote');
  if (note) note.hidden = !!(a.geoip && a.geosite);

  // What TUN needs, from the one flag that knows both backends (assets.tunReady:
  // sing-box OR tun2socks, plus wintun on Windows). Older mains do not send it —
  // then say nothing rather than guess from a single component.
  const tunNote = $('#compTunNote');
  if (!tunNote) return;
  if (rt) {
    // The router's own reading: tunReady also counts tun2socks, which cannot
    // carry the gateway — the tunnel's availability is the service's to say.
    const key = routerTunMissingKey();
    tunNote.setAttribute('data-i18n', key);
    tunNote.textContent = t(key);
    tunNote.hidden = !!state.tunAvailable;
  } else {
    tunNote.hidden = typeof a.tunReady !== 'boolean' || a.tunReady;
  }
}

/**
 * Why the router's whole-network tunnel is unavailable, as a string key. It
 * needs sing-box AND nft (TunOpenwrt.isAvailable): with sing-box there, the
 * missing half is nft — "download sing-box" would fix nothing (and
 * missingEssentials does not ask for it then).
 */
function routerTunMissingKey() {
  return (state.assets || {})['sing-box'] ? 'tun.routerNoNft' : 'tun.routerUnavailable';
}

async function downloadComponent(key, btn) {
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('btn.downloading');
  toast(t('t.downloading') + '…');
  const res = await window.api.downloadAsset(key);
  btn.disabled = false;
  btn.textContent = orig;
  if (res.ok) {
    state.assets = res.assets || state.assets;
    state.tunAvailable = !!res.tunAvailable;
    renderComponents();
    updateXrayStatus(res.xrayReady);
    updateTunStatus();
    if (CORE_KEYS.includes(key)) refreshXrayVersion();
    toast(t('t.downloaded'), 'ok');
  } else {
    state.assets = res.assets || state.assets;
    renderComponents();
    // a version install (corePicker.js) holds this core right now: said, not an error
    if (res.coreBusy) toast(t('comp.coreBusy'), 'warn');
    else toast(t('t.downloadFailed') + ': ' + (res.error || ''), 'err');
  }
}

/**
 * Settings → Required files → «انتخاب نسخه»: the version picker (corePicker.js)
 * for one core. Busy is this window's own reading of the connection (the
 * service refuses on its own as well); after an install the rows, the core
 * status and the versions are read again, as after a download.
 */
function openCorePicker(key, opener) {
  if (!window.corePicker) return;
  window.corePicker.open(key, {
    opener,
    busy: () => !!(state.connected || state.connecting),
    toast,
    onInstalled: async (res) => {
      let r = res || {};
      // an install whose answer was lost (the picker asked the service how it
      // ended) carries no assets: read them, and keep what is not said
      if (!r.assets && window.api.assetsStatus) {
        try { r = Object.assign({}, r, { assets: await window.api.assetsStatus() }); } catch { /* the rows keep what they had */ }
      }
      if (r.assets) state.assets = r.assets;
      if (typeof r.tunAvailable === 'boolean') state.tunAvailable = r.tunAvailable;
      renderComponents();
      updateXrayStatus(typeof r.xrayReady === 'boolean' ? r.xrayReady : anyXrayCore());
      updateTunStatus();
      refreshXrayVersion();
    }
  });
}

window.api.onAssetProgress((d) => {
  // the app's own installer reports into the About card, not the toast
  if (d && d.component === 'app') {
    const st = $('#updateStatus');
    if (st) st.textContent = t('about.downloading') + ' ' + Math.round(Number(d.pct) || 0) + '%';
    return;
  }
  // a version the picker is installing: its card shows the progress, no toast on top
  if (window.corePicker && window.corePicker.progress(d)) return;
  // surface coarse progress through the toast + the files modal if open
  toast(`${t('t.downloading')} ${d.component}: ${d.pct}%`);
  const fp = $('#filesProgress');
  if (fp && !$('#filesModal').hidden) fp.textContent = `${t('t.downloading')} ${d.component}: ${d.pct}%`;
});

/* remove all downloaded runtime files */
$('#btnRemoveFiles').onclick = async () => {
  if (state.connected) return toast(t('comp.removeBusy'), 'err');
  if (!window.confirm(t('comp.removeConfirm'))) return;
  const res = await window.api.removeAssets();
  if (res && res.ok) {
    state.assets = res.assets || state.assets;
    state.tunAvailable = !!res.tunAvailable;
    renderComponents();
    updateXrayStatus(res.xrayReady);
    updateTunStatus();
    refreshXrayVersion();
    const n = (res.removed || []).length;
    toast(n ? `${t('comp.removed')} (${n})` : t('comp.removeNone'), n ? 'ok' : '');
  } else {
    toast(t('comp.removeFailed') + (res && res.error ? ': ' + res.error : ''), 'err');
  }
};

/* ----------------------------- app update check ----------------------------- */
/* ----------------------------- backup / restore ----------------------------- */
$('#btnBackupExport').onclick = async () => {
  const text = await window.api.exportBackup();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = 'irnetfree-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(t('backup.exported'), 'ok');
};
$('#btnBackupImport').onclick = () => $('#backupFile').click();
$('#backupFile').onchange = async () => {
  const f = $('#backupFile').files[0];
  $('#backupFile').value = '';
  if (!f) return;
  const res = await window.api.importBackup(await f.text());
  if (!res || !res.ok) return toast(t('backup.failed') + (res && res.error ? ': ' + res.error : ''), 'err');
  // the store changed under the renderer: re-read it the way a launch does
  const data = await window.api.init();
  state.servers = data.servers || [];
  state.subscriptions = data.subscriptions || [];
  state.settings = data.settings || {};
  state.groups = await loadGroups(data);
  state.chains = (data.chains || []).map(c => ({ id: c.id, name: c.name || 'Chain', members: (c.members || []).filter(id => state.servers.some(s => s.id === id) || state.groups.some(g => g.id === id)) }));
  state.pool = (data.pool || []).map(e => ({ id: e.id, name: e.name || 'Proxy', target: e.target || '', socksPort: e.socksPort || 0, httpPort: e.httpPort || 0, enabled: e.enabled !== false }));
  state.usage = data.usage || {};
  state.pendingReconnect = data.pendingReconnect || [];
  applyModules();   // what the backup brought in has its extension now (main installed it)
  applySettingsToUI(); renderServers(); renderPicker(); renderSubs(); renderChains(); renderPool(); renderAdvanced(); renderPendingBanner();
  if (window.multiWanCard && window.multiWanCard.loaded()) window.multiWanCard.refresh();   // its settings came with the backup
  if (window.lanUsersPage && window.lanUsersPage.loaded()) window.lanUsersPage.refresh();   // …and so did the users
  const n = res.added;
  toast(`${t('backup.done')}: ${n.servers} / ${n.subscriptions} / ${n.chains} / ${n.pool}`, 'ok');
};

let updateInfo = null;
$('#btnCheckUpdate').onclick = async () => {
  const st = $('#updateStatus');
  const btn = $('#btnCheckUpdate');
  btn.disabled = true;
  st.textContent = t('about.checking');
  st.className = 'update-status';
  try {
    const res = await window.api.checkUpdate();
    if (!res || !res.ok) {
      st.textContent = t('about.checkFailed') + (res && res.error ? ': ' + res.error : '');
      st.className = 'update-status warn';
    } else if (res.hasUpdate) {
      updateInfo = res;
      st.textContent = `${t('about.newVersion')} ${res.latest} (${t('about.current')} ${res.current})`;
      st.className = 'update-status ok';
      $('#btnDownloadUpdate').hidden = false;
    } else {
      st.textContent = t('about.upToDate') + ' (v' + res.current + ')';
      st.className = 'update-status ok';
      $('#btnDownloadUpdate').hidden = true;
    }
  } catch (e) {
    st.textContent = t('about.checkFailed') + ': ' + e.message;
    st.className = 'update-status warn';
  } finally {
    btn.disabled = false;
  }
};
$('#btnDownloadUpdate').onclick = async () => {
  const url = (updateInfo && updateInfo.url) || 'https://github.com/sadrazkh/Irnetfree_xray-client/releases/latest';
  // No installer named for this machine (or an older backend): the release page, as before.
  if (!updateInfo || !updateInfo.asset || !window.api.downloadUpdate) {
    window.api.openExternal(url);
    toast(t('about.opening'));
    return;
  }
  const btn = $('#btnDownloadUpdate'), st = $('#updateStatus');
  btn.disabled = true;
  st.textContent = t('about.downloading') + ' 0%';
  st.className = 'update-status';
  const res = await window.api.downloadUpdate({ asset: updateInfo.asset, sums: updateInfo.sums || [] });
  btn.disabled = false;
  if (!res || !res.ok) {
    st.textContent = t('about.downloadFailed') + (res && res.error ? ': ' + res.error : '');
    st.className = 'update-status warn';
    return;
  }
  st.textContent = res.verified ? t('about.installerOpened') : t('about.downloadedUnverified');
  st.className = 'update-status ok';
};

/* ----------------------------- first-run required files modal ----------------------------- */
function missingEssentials() {
  const a = state.assets || {};
  const isWin = state.platform === 'win32';
  const want = state.settings.tunMode;   // tun files only matter if TUN is on
  const list = [];
  if (!anyXrayCore()) list.push('xray');
  if (!(a.geoip && a.geosite)) list.push('geo');
  // On a router sing-box is the backend and tun2socks never runs — and sing-box
  // is not optional there: without it the whole-network tunnel cannot start, and
  // the package does not depend on it (a freshly flashed router meets it first
  // as a failed connect). Only when it is the missing piece: with sing-box
  // present and the tunnel still unavailable, downloading it again fixes nothing.
  if (state.flavor === 'openwrt') {
    if (!state.tunAvailable && !a['sing-box']) list.push('sing-box');
  } else {
    if (want && !a.tun2socks) list.push('tun2socks');
    if (want && isWin && !a.wintun) list.push('wintun');
  }
  return list;
}

function maybePromptMissingFiles() {
  const missing = missingEssentials();
  // Only auto-prompt when the core (xray) is missing — geo/tun are optional and
  // already surfaced in Settings → Required files. On a router sing-box is not
  // optional (it IS the gateway), so it prompts too.
  if (!missing.includes('xray') && !missing.includes('sing-box')) return;
  openFilesModal(missing);
}

const COMP_LABEL = {
  xray: 'comp.xray', 'xray-pattn': 'comp.xrayPattn', 'sing-box': 'comp.singbox',
  geo: 'comp.geo', tun2socks: 'comp.tun2socks', wintun: 'comp.wintun'
};
/** The prompt's name for a component: on a router sing-box is the whole-network tunnel. */
function compLabel(key) {
  if (key === 'sing-box' && state.flavor === 'openwrt') return 'comp.singboxRouter';
  return COMP_LABEL[key] || key;
}

function openFilesModal(missing) {
  const listEl = $('#filesList');
  listEl.innerHTML = '';
  for (const key of missing) {
    const row = document.createElement('div');
    row.className = 'files-row';
    row.innerHTML = `<span class="files-dot missing"></span><span class="files-name">${escapeHtml(t(compLabel(key)))}</span>`;
    listEl.appendChild(row);
  }
  $('#filesProgress').textContent = '';
  $('#filesModal').dataset.missing = missing.join(',');
  $('#filesModal').hidden = false;
}
function closeFilesModal() { $('#filesModal').hidden = true; }
$('#filesClose').onclick = closeFilesModal;
$('#filesLater').onclick = closeFilesModal;
$('#filesModal').onclick = (e) => { if (e.target === $('#filesModal')) closeFilesModal(); };

$('#filesDownload').onclick = async () => {
  const missing = ($('#filesModal').dataset.missing || '').split(',').filter(Boolean);
  const btn = $('#filesDownload');
  btn.disabled = true;
  for (const key of missing) {
    $('#filesProgress').textContent = `${t('t.downloading')} ${t(compLabel(key))}…`;
    const res = await window.api.downloadAsset(key);
    if (res && res.ok) {
      state.assets = res.assets || state.assets;
      state.tunAvailable = !!res.tunAvailable;
    } else {
      $('#filesProgress').textContent = t('t.downloadFailed') + ': ' + ((res && res.error) || '');
      btn.disabled = false;
      renderComponents();
      updateXrayStatus(anyXrayCore());
      return;
    }
  }
  btn.disabled = false;
  renderComponents();
  updateXrayStatus(anyXrayCore());
  updateTunStatus();
  refreshXrayVersion();
  closeFilesModal();
  toast(t('t.downloaded'), 'ok');
};

/* ----------------------------- TUN mode ----------------------------- */
/**
 * TUN needs Administrator on Windows. When the user wants TUN but we're not
 * elevated, offer to close and relaunch elevated right away. Returns true if a
 * relaunch was started (the app is quitting), so callers should stop.
 */
async function promptRelaunchAdmin(why) {
  if (state.platform !== 'win32' || state.elevated) return false;
  // `why`: the question's key when it is not TUN's — a config's SNI spoof asks the same
  const ok = window.confirm(t(why || 'tun.relaunchConfirm'));
  if (!ok) return false;
  const res = await window.api.relaunchAdmin();
  if (!res || !res.ok) { toast((res && res.error) || t('t.adminFailed'), 'err'); return false; }
  return true;
}

$('#optTun').onchange = async () => {
  const on = $('#optTun').checked;
  if (on && !state.tunAvailable) toast(t('t.tunNeedFiles'), 'err');
  // save silently first: relaunching as admin restarts the app, so asking about a
  // reconnect before that question is answered would be pointless
  await saveSettings({ tunMode: on }, { silent: true });
  updateTunStatus();
  if (on && state.tunAvailable && !state.elevated && state.platform === 'win32') {
    if (await promptRelaunchAdmin()) return;
  }
  if (state.pendingReconnect.length) await promptApplySettings();
};

function updateTunStatus() {
  // the guard/UDP rows follow the TUN switch, and every caller here has just
  // flipped it (settings switch, mode modal, a component download)
  updateGuardRows();
  const el = $('#tunStatus');
  if (!el) return;
  if (state.flavor === 'openwrt') {
    // The router has no TUN switch and no admin question: the whole-network
    // tunnel is ready, or sing-box (else nft) is missing — the line says which,
    // and where to get it.
    el.textContent = t(state.tunAvailable ? 'tun.routerReady' : routerTunMissingKey());
    el.className = 'tun-status ' + (state.tunAvailable ? 'ok' : 'warn');
    updateAdminBtn(false);
    return;
  }
  if (!state.tunAvailable) {
    el.textContent = t('tun.unavailable');
    el.className = 'tun-status warn';
  } else if (!state.elevated && state.settings.tunMode) {
    el.textContent = t('tun.needAdmin');
    el.className = 'tun-status warn';
  } else if (state.settings.tunMode) {
    el.textContent = t('tun.ready');
    el.className = 'tun-status ok';
  } else {
    el.textContent = t('tun.off');
    el.className = 'tun-status';
  }
  // show the "relaunch as admin" button when TUN is wanted but we're not elevated
  updateAdminBtn(state.settings.tunMode && state.tunAvailable && !state.elevated);
}

function updateAdminBtn(show) {
  const btn = $('#btnRunAdmin');
  if (!btn) return;
  btn.hidden = !show;
}
$('#btnRunAdmin').onclick = async () => {
  const res = await window.api.relaunchAdmin();
  if (!res || !res.ok) toast((res && res.error) || t('t.adminFailed'), 'err');
};
