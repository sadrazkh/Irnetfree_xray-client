'use strict';
/* Renderer logic — talks to main via window.api (preload bridge). */

const state = {
  servers: [],
  subscriptions: [],
  settings: {},
  activeServerId: null,   // currently connected server
  activeEngine: '',       // core the live connection runs on
  selectedServerId: null, // chosen in the picker (target for connect)
  pickerQuery: '',        // the Home picker's search (its menu is drawn again with every change)
  savedSelection: null,   // what main last stored as the selection (keepSelectionValid)
  sortByPing: false,      // the server list shows the fastest first (view only; localStorage)
  pingOrder: null,        // id -> place, as of the last time it was asked for: a list that moves only then
  failedId: null,         // the server the last connect failed on (renderTryNext)
  triedIds: new Set(),    // what "try the next config" has been through since the user last chose
  nextRun: false,         // this connect is that button's: it keeps triedIds
  selectedSub: null,      // the subscription the selected server is from, for when the panel drops it
  lastServerId: null,     // the last connection made — a selection that is gone falls back to it
  connected: false,
  connecting: false,
  tunAvailable: false,
  elevated: false,         // running as Administrator (Windows) — needed for TUN
  assets: {},
  version: '',             // app version (from main)
  coreVersions: {},        // engineId -> version string
  platform: 'win32',       // process.platform
  procList: [],            // running processes for the routing picker
  lan: null,               // { ip, socksPort, httpPort } when LAN sharing active
  chain: [],               // legacy: ordered server ids (first hop → exit)
  chains: [],              // [{ id, name, members:[serverId | groupId,...] }] — first-class chains
  // [{ id: 'grp-…', name, strategy, members: [{ id: serverId, address?, port? }] }] — groups
  // (v1.27): several configs used together as one; a group id is a target like a server id
  groups: [],
  pool: [],                // [{ id, name, target, socksPort, httpPort, enabled }] — multi-proxy pool
  // the extensions not installed here ({ id: true }, applyModules): what they draw is not drawn
  modsOff: {},
  // [{ id, name, rules, def, defVia, useMode, base }] — routing profiles (several
  // advanced routings); null on a back end without them, which keeps the
  // routing page today's single advanced routing
  profiles: null,
  profileSel: null,        // the profile the routing page edits
  editingId: null,         // server being edited in the modal
  // Settings saved while connected that the live tunnel is NOT using yet.
  // Owned by main (it knows what the running config was built from) — the
  // renderer only mirrors it.
  pendingReconnect: [],
  pendingDismissed: false, // user chose "later"; keep the banner out of the way
  wasReconnecting: false,  // main is rebuilding after a network change (toast on success)
  // what the live connection did not do — proxy only, the leak guard — kept on
  // Home under the state while it is up (connIssuesFrom / renderConnIssues)
  connIssues: [],
  // the live connection's way out stopped answering (routeWatch.js); under the state too, while it lasts
  routeIssue: null,
  // main's notices about this PC (W1/W3/W4) already toasted for this connection
  noticesToasted: new Set(),
  // …and those about the store itself (a WireGuard identity stored twice), toasted once per run
  noticesOnce: new Set(),
  // Windows: the logon task starts another copy of the app ({ task, current }) — checkAutostart
  autostartStale: null,
  // lifetime traffic per config id — survives disconnect and restart
  usage: {},
  pings: {}, // id -> { tcp, real }
  // (every key the renderer sets is declared here: tests/rendererSpeed.test.js)
  flavor: null,            // 'openwrt' on the router's page (app:init), else null
  systemDark: true,        // the OS's own theme is dark (for the 'system' theme)
  xrayVersion: '',         // the Xray core's version, as Home and Settings show it
  lastSettingsError: null, // a setting main refused (and reverted) on the last save
  reconnectReason: '',     // why the tunnel is being rebuilt (a drop or the network moving)
  killSwitch: null,        // the router's kill switch: { enabled, armed, blocking }
  killEngaged: false       // a block holds the traffic (the kill switch, or one kept after a failed reconnect)
};

/* ----------------------------- speed sparkline ----------------------------- */
// Sixty seconds of speed, two lines, one canvas. Drawn once per stats tick;
// nothing in the DOM is created or measured for it, so it costs what a
// 60-point polyline costs and no more. Declared up here, before the theme and
// skin appliers that redraw it, so no caller can reach `hist` before it exists.
const SPARK_N = 60;
const hist = { down: [], up: [], time: [] };
function pushHist(down, up) {
  const speed = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  hist.down.push(speed(down)); hist.up.push(speed(up)); hist.time.push(Date.now());
  while (hist.time.length > 120 || (hist.time.length > 1 && hist.time[0] < Date.now() - 60000)) {
    hist.down.shift(); hist.up.shift(); hist.time.shift();
  }
}
/*
 * What a draw used to measure every tick — the canvas's size (a forced layout,
 * and a new bitmap each time) and the theme's colours (a style recalculation)
 * — kept until they change: the size by the canvas's ResizeObserver, the
 * colours by applyTheme / applySkin (sparkTokens).
 */
const spark = { w: 0, h: 0, colors: null };
function sparkTokens() { spark.colors = null; }
function drawSpark() {
  const c = $('#speedSpark');
  if (!c || !c.getContext) return;
  // nobody to draw for: a hidden window or tab, or Home not on screen — the
  // next tick draws it, and Home shown again resizes the canvas (the observer)
  if (document.hidden || !$('#view-home').classList.contains('active')) return;
  if (!spark.w || !spark.h) {
    const box = c.getBoundingClientRect();
    spark.w = box.width; spark.h = box.height;
  }
  if (!spark.w || !spark.h) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  const W = spark.w, H = spark.h;
  const pw = Math.round(W * ratio), ph = Math.round(H * ratio);
  if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }   // a new bitmap only for a new size
  const ctx = c.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!spark.colors) {
    const css = getComputedStyle(document.documentElement);
    spark.colors = {};
    for (const token of ['--line', '--accent', '--ok']) spark.colors[token] = css.getPropertyValue(token).trim();
  }
  const peak = Math.max(1024, ...hist.down, ...hist.up);
  const order = Math.pow(10, Math.floor(Math.log10(peak)));
  const max = Math.ceil(peak / order) * order;
  $('#chartScale').textContent = fmtSpeed(max);
  const top = 20, bottom = H - 6, height = bottom - top;
  ctx.strokeStyle = spark.colors['--line']; ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  for (let n = 0; n <= 2; n++) { const y = top + height * n / 2; ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); }
  ctx.setLineDash([]);
  const now = hist.time.at(-1) || Date.now();
  for (const [arr, token, dashed] of [[hist.down, '--accent', false], [hist.up, '--ok', true]]) {
    if (!arr.length) continue;
    const points = arr.map((v,i) => [Math.max(0, 1 - (now - hist.time[i]) / 60000) * W, bottom - (v / max) * height]);
    const color = spark.colors[token] || '#888';
    ctx.beginPath(); points.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.lineTo(points.at(-1)[0],bottom); ctx.lineTo(points[0][0],bottom); ctx.closePath();
    const wash = ctx.createLinearGradient(0,top,0,bottom); wash.addColorStop(0,color); wash.addColorStop(1,'transparent');
    ctx.globalAlpha = dashed ? .06 : .16; ctx.fillStyle = wash; ctx.fill(); ctx.globalAlpha = 1;
    ctx.beginPath(); points.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.setLineDash(dashed ? [5,3] : []); ctx.stroke(); ctx.setLineDash([]);
    const [x,y] = points.at(-1); ctx.beginPath(); ctx.arc(Math.min(W-3,x),y,2.5,0,Math.PI*2); ctx.fillStyle=color; ctx.fill();
  }
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { spark.w = 0; drawSpark(); }).observe($('#speedSpark'));

/* ----------------------------- theme ----------------------------- */
/** 'dark' | 'light' | 'system' -> the attribute the CSS keys off. */
/**
 * Which of the three looks the window wears. A skin only re-declares tokens and
 * a few shapes (see skins.css) — the layout, the markup and every hook are the
 * same in all three, so switching is instant and cannot break a screen.
 * Remembered the same way the theme is, so the first paint is already right.
 */
function applySkin(skin) {
  const s = ['cockpit', 'console', 'legacy'].includes(skin) ? skin : 'console';
  document.documentElement.setAttribute('data-skin', s);
  try { localStorage.setItem('irnetfree.skin', s); } catch { /* only costs a flash */ }
  sparkTokens();
  drawSpark();   // the sparkline's colours are the skin's tokens
  return s;
}

function applyTheme(pref, systemDark) {
  const dark = pref === 'system' ? systemDark !== false : pref !== 'light';
  const theme = dark ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  // Remember the RESOLVED theme (not the preference) so theme-boot.js can paint
  // it from <head> on the next launch, before app:init has answered. Storage is
  // best-effort: a failure here only costs the flash it exists to avoid.
  try { localStorage.setItem('irnetfree.theme', theme); } catch {}
  sparkTokens();
  drawSpark();   // the sparkline's colours are the theme's tokens
}

/* ----------------------------- navigation ----------------------------- */
let logsTabNow = 'log';   // the Logs page's tab on show: 'log' | 'conns' | 'sites' (logsTab)
function showView(view) {
  const btn = document.querySelector(`.nav-item[data-view="${view}"]`);
  if (!btn) return;
  // the page of an extension not installed (modules.js) is not opened — not by a link from elsewhere either
  if (window.IRNF_MODULES && window.IRNF_MODULES.hiddenBy(btn.getAttribute('data-module'), state.modsOff)) return;
  $$('.nav-item').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  $$('.view').forEach(v => v.classList.remove('active'));
  const v = $('#view-' + view);
  if (v) v.classList.add('active');
  // the multi-internet card asks for the machine's internets the first time Settings opens (multiWan.js)
  if (view === 'settings' && window.multiWanCard && !window.multiWanCard.loaded()) window.multiWanCard.refresh();
  // the per-app pickers name configs as they are now (a subscription may have renamed or replaced one)
  if (view === 'settings') updateTunAppRows();
  // the Extensions page asks what is in use each time it opens (extensions.js)
  if (view === 'modules' && window.extensionsPage) window.extensionsPage.refresh();
  // the Users page reads its users, devices and usage each time it opens (lanUsers.js)
  if (view === 'users' && window.lanUsersPage) window.lanUsersPage.refresh();
  // …and its QRs (a user's link, the sign-in card, the voucher sheet) are drawn by the QR maker: loaded as it opens
  if (view === 'users' && window.lanUsersPage) loadQr();
  // the Logs page's Connections tab reads while it is on screen (connections.js stops by itself once it is not)
  if (view === 'logs' && logsTabNow === 'conns' && window.connsPage) window.connsPage.open();
  if (view === 'logs' && logsTabNow === 'sites' && window.sitesPage) window.sitesPage.open();
  // the log could not scroll while it was hidden: shown, it is at its newest line (unless its reader left it elsewhere)
  if (view === 'logs') followLog();
}
$$('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

/*
 * The rail keeps every item in view. Its items at their own size used to run
 * past the rail's end on a short window — more extensions installed, a
 * labelled skin, a phone held sideways on the router's page — and the last of
 * them (Extensions, Settings: under the spacer) were simply not there. Now
 * they shrink together instead: --navz (styles.css) zooms every item, the
 * gaps and the padding as one, to what fits, and back up to their own size —
 * never past it — as the window grows. In steps: a labelled skin's labels
 * would be unreadable below NAV_LABEL_ZOOM, so there the icons go alone first
 * (data-nav-compact; the tooltip still names each); below NAV_MIN_ZOOM a tap
 * target is too small, so there the rail scrolls instead (data-nav-scroll).
 * Measured at their own size each time: on a resize of the rail (the window's
 * height), and whenever what it shows changes (an extension installed or
 * removed, Simple / Pro, the skin, the language).
 */
const NAV_MIN_ZOOM = 0.55;
const NAV_LABEL_ZOOM = 0.75;
let navFitQueued = false;
/** The zoom that fits the rail's items in its height at their size now: 1 when they fit. */
function navZoom(rail) {
  const shown = [...rail.children].filter(n => n.getClientRects().length);
  const cs = getComputedStyle(rail);
  const gaps = (parseFloat(cs.rowGap) || 0) * Math.max(0, shown.length - 1);
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const need = shown.reduce((s, n) => s + (n.classList.contains('sidebar-spacer') ? 0 : n.getBoundingClientRect().height), 0) + gaps + pad;
  return need > rail.clientHeight ? Math.floor(rail.clientHeight / need * 100) / 100 : 1;
}
function fitNav() {
  navFitQueued = false;
  const rail = document.querySelector('.sidebar');
  if (!rail || !rail.clientHeight) return;
  rail.style.setProperty('--navz', '1');
  delete rail.dataset.navCompact;
  delete rail.dataset.navScroll;
  let z = navZoom(rail);
  const label = rail.querySelector('.nav-item > span:not(.nav-ico)');
  if (z < NAV_LABEL_ZOOM && label && label.getBoundingClientRect().width > 2) {
    rail.dataset.navCompact = '';
    z = navZoom(rail);
  }
  if (z < NAV_MIN_ZOOM) {
    z = NAV_MIN_ZOOM;
    rail.dataset.navScroll = '';
  }
  if (z < 1) rail.style.setProperty('--navz', String(z));
  else rail.style.removeProperty('--navz');
}
function fitNavSoon() {
  if (navFitQueued) return;
  navFitQueued = true;
  requestAnimationFrame(fitNav);
}
if (document.querySelector('.sidebar')) {
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitNavSoon).observe(document.querySelector('.sidebar'));
  if (typeof MutationObserver !== 'undefined') {
    const watch = new MutationObserver(fitNavSoon);
    // body/html: data-mod-*, data-ui-mode, data-skin, lang; the rail: an item hidden or shown, a label's text
    watch.observe(document.body, { attributes: true });
    watch.observe(document.documentElement, { attributes: true });
    watch.observe(document.querySelector('.sidebar'), { subtree: true, childList: true, characterData: true, attributeFilter: ['hidden', 'class'] });
  }
  fitNavSoon();
}

/* window controls */
$('#btnMin').onclick = () => window.api.minimize();
$('#btnMax').onclick = () => window.api.maximize();   // maximize/restore (was wrongly hiding the app)
$('#btnClose').onclick = () => window.api.close();

/* language toggle */
$('#btnLang').onclick = () => setLang(window.i18n.lang === 'fa' ? 'en' : 'fa');
$('#langSelect').onchange = () => setLang($('#langSelect').value);

/* default core — saves itself (readSettingsForm() deliberately leaves it out) */
$('#defaultEngine').onchange = () => saveSettings({ defaultEngine: $('#defaultEngine').value });

/* theme — renderer-only, applied immediately then persisted */
$('#themeSelect').onchange = () => {
  const theme = $('#themeSelect').value;
  applyTheme(theme, state.systemDark);
  saveSettings({ theme });
};

$('#skinSelect').onchange = () => {
  const skin = applySkin($('#skinSelect').value);
  saveSettings({ skin });
};

/* the OS switched between light and dark while the app is open */
window.api.onSystemTheme((d) => {
  state.systemDark = !!(d && d.dark);
  if ((state.settings.theme || 'dark') === 'system') applyTheme('system', state.systemDark);
});

function setLang(lang) {
  window.i18n.applyI18n(lang);
  // applyI18n left the remote-access pointer as plain text: its links again
  if (state.flavor === 'openwrt') renderRemotePointer();
  $('#btnLang').textContent = lang === 'fa' ? 'EN' : 'فا';
  $('#langSelect').value = lang;
  // re-render dynamic content so it picks up the new language
  renderServers();
  renderPicker();
  renderSubs();
  renderComponents();
  renderChains();
  renderPool();
  renderAdvanced(); // rule/target labels and the AllowedIPs notes are built with t()
  updateXrayStatus(anyXrayCore());
  updateTunStatus();
  setModeWidget();
  refreshConnLabels();
  renderAutostartBanner();
  renderSettingCards();   // option labels are translated strings
  updateTunAppRows();     // …and so are the per-app pickers' first three choices
  if (window.multiWanCard) window.multiWanCard.render();   // the multi-internet card is drawn with t()
  if (window.extensionsPage) window.extensionsPage.render();   // …and so is the Extensions page
  if (window.lanUsersPage) window.lanUsersPage.render();   // …and so is the Users page
  if (window.connsPage) window.connsPage.render();   // …and the Logs page's Connections tab
  if (window.sitesPage) window.sitesPage.render();   // …and its traffic by site
  // the chrome carries three strings that are not data-i18n nodes: the mode
  // badge, the path diagram's own labels and the inspector's on/off words
  applyUiMode(state.settings.uiMode || defaultUiMode());
  renderTrafficPath(state.connected ? 'connected' : state.connecting ? 'connecting' : 'disconnected');
  renderInspector();
  refreshJsonFormLang();   // an open JSON edit form: its help line and summary are built with t()
  if (warpShown()) renderWarp();   // the + WARP dialog is drawn with t() too
  if (grpShown()) renderGroupEditor();   // …and so is the group editor (renderChains drew the cards)
  if ($('#xrayVersion')) $('#xrayVersion').textContent = state.xrayVersion ? (t('xray.version') + ': ' + state.xrayVersion) : '';
  saveSettings({ lang });
}

/* ----------------------------- init ----------------------------- */
async function init() {
  const data = await window.api.init();
  state.servers = data.servers || [];
  state.subscriptions = data.subscriptions || [];
  state.settings = data.settings || {};
  state.activeServerId = data.activeServerId || null;
  state.lastServerId = data.lastServerId || null;
  state.tunAvailable = !!data.tunAvailable;
  state.elevated = !!data.elevated;
  state.assets = data.assets || {};
  state.version = data.version || '';
  state.platform = data.platform || (data.assets && data.assets.platform) || 'win32';
  // the router flavour of Linux: the device list shows, the desktop-only rows go
  state.flavor = data.flavor || null;
  // main only reports pending keys while something is actually connected, so a
  // fresh launch always starts empty
  state.pendingReconnect = data.pendingReconnect || [];
  state.usage = data.usage || {};
  state.chain = (data.chain || []).filter(id => state.servers.some(s => s.id === id));
  // the groups before the chains: a chain's hop may be one of them
  state.groups = await loadGroups(data);
  state.chains = (data.chains || []).map(c => ({
    id: c.id, name: c.name || 'Chain',
    members: (c.members || []).filter(id => state.servers.some(s => s.id === id) || state.groups.some(g => g.id === id))
  }));
  state.pool = (data.pool || []).map(e => ({
    id: e.id, name: e.name || 'Proxy', target: e.target || '',
    socksPort: e.socksPort || 0, httpPort: e.httpPort || 0, enabled: e.enabled !== false
  }));
  // Routing profiles, before the selection is resolved: '__advanced__:<id>' is
  // selectable only once they are in. null on a back end without them.
  state.profiles = await loadRoutingProfiles(data);
  state.profileSel = (profileOfSel(data.selectedServerId) || (state.profiles && state.profiles[0]) || {}).id || null;
  // The picker's choice survives a restart: the one main stored, then the live
  // connection (a reload of a connected window), then the last one made, then
  // the first server. Resolved once the chains, the pool and the settings are
  // in — they decide what can still be selected.
  state.savedSelection = data.selectedServerId || null;
  state.selectedServerId = resolveSelection([data.selectedServerId, data.activeServerId, data.lastServerId], selectable, state.servers);

  window.i18n.applyI18n(state.settings.lang || 'fa');
  $('#btnLang').textContent = (state.settings.lang || 'fa') === 'fa' ? 'EN' : 'فا';

  state.systemDark = data.systemDark !== false;
  applyTheme(state.settings.theme || 'dark', state.systemDark);
  applySkin(state.settings.skin || 'console');

  // the view preference, before anything paints, so a simple-mode user never
  // sees the pro surfaces flash past
  applyUiMode(state.settings.uiMode || defaultUiMode());
  // …and the extensions not installed, for the same reason (modules.js)
  applyModules();

  applySettingsToUI();
  mountMultiWan();
  mountExtensions();
  mountLanUsers();
  mountConns();
  renderServers();
  renderPicker();
  renderSubs();
  renderComponents();
  renderChains();
  renderPool();
  renderAdvanced();
  // first paint: name the selected config instead of leaving the markup's
  // "no server selected" placeholder standing next to a filled picker
  refreshConnLabels();
  updateXrayStatus(data.xrayReady);
  updateTunStatus();
  setModeWidget();
  updateLanInfo();
  updateKillStatus();
  applyFlavor();
  renderPendingBanner();
  // The connection as it IS (S1): a page that loads while the tunnel is up
  // starts connected, with the real uptime — not on "disconnected" until an
  // event that never comes on a stable tunnel.
  if (data.conn) applyConnSnapshot(data.conn);

  // app version (Settings → About, and small under the logo) + xray-core version
  $('#appVersion').textContent = 'v' + (state.version || '?');
  $('#tbVersion').textContent = state.version ? 'v' + state.version : '';
  refreshXrayVersion();

  // the store failed to load before this window existed, so it is delivered here
  if (data.storeError) reportStoreError(Object.assign({ kind: 'load' }, data.storeError));

  // prompt to download required files on first run / when essentials are missing
  maybePromptMissingFiles();

  // Windows: does the logon task start another copy of the app? (main reads it; a banner if so)
  checkAutostart();
}

/* ----------------------------- core versions ----------------------------- */
// the cores with a version beside their row (and the version picker, corePicker.js)
const CORE_KEYS = ['xray', 'xray-pattn', 'sing-box'];
/** A core's own `version` answer as its number ('sing-box version 1.13.14' → '1.13.14'); anything else as it was. */
function coreVersionText(v) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)/.exec(String(v || ''));
  return m ? m[1] : String(v || '').trim();
}
async function refreshXrayVersion() {
  const ask = async (id) => {
    try {
      const res = await window.api.xrayVersion(id);
      state.coreVersions[id] = (res && res.ok) ? coreVersionText(res.version) : '';
    } catch { state.coreVersions[id] = ''; }
  };
  // each answer is a core process run once (`version`): the three at once on a desktop; one after
  // another on a router, where three core processes at the same moment are memory a small box may not have
  if (state.flavor === 'openwrt') { for (const id of CORE_KEYS) await ask(id); }
  else await Promise.all(CORE_KEYS.map(ask));
  state.xrayVersion = state.coreVersions.xray || state.coreVersions['xray-pattn'] || '';
  const el = $('#xrayVersion');
  if (el) el.textContent = state.xrayVersion ? (t('xray.version') + ': ' + state.xrayVersion) : '';
  renderComponents();
}

/* ------------------- several internets (multiWan.js) ------------------- */

/**
 * The multi-internet card's save: multiwan:set, then what a settings save
 * does — the stored settings, the pending banner, and the offer to reconnect
 * when this change made something pending the live connection was built
 * without. A second edit of a key already pending asks no more (the card is a
 * dozen small controls; one question per change would be a question a click).
 * A data cap alone is never pending: the service applies it itself.
 */
async function saveMultiWan(partial) {
  const before = (state.pendingReconnect || []).slice();
  const res = await window.api.multiWanSet(partial);
  if (res && res.settings) state.settings = res.settings;
  if (res && Array.isArray(res.pendingReconnect)) setPending(res.pendingReconnect);
  if (state.connected && (state.pendingReconnect || []).some(k => !before.includes(k))) await promptApplySettings();
  return res;
}

/** The card's box and its hooks; it loads its internets when Settings first opens (showView). */
function mountMultiWan() {
  if (!window.multiWanCard) return;
  window.multiWanCard.mount($('#multiWanCard'), {
    save: saveMultiWan,
    connected: () => !!state.connected,
    settings: () => (state.settings || {}).multiWan,
    toast: (msg, kind) => toast(msg, kind)
  });
}

/* ------------------------- extensions (modules.js) ------------------------- */

/** Where this window runs, in the registry's words: the router's page, or a desktop's window (the headless service's too). */
function modPlatform() { return state.flavor === 'openwrt' ? 'router' : 'desktop'; }

/**
 * The extensions not installed draw nothing. The body says, per extension,
 * data-mod-<id> "off" (exists here, not installed) or "on" (installed, or no
 * extension on this platform at all) — one rule in styles.css hides each
 * [data-module] of an "off" one; the lists and pickers drawn here read
 * state.modsOff. Hidden, never deleted: a chain, a group, a pool entry, a
 * profile keep working, and a picker keeps the one already chosen.
 */
function applyModules() {
  const M = window.IRNF_MODULES;
  if (!M) return;
  const off = {};
  for (const m of M.MODULES) {
    const hide = M.available(m.id, modPlatform()) && !M.isOn(state.settings, m.id);
    if (hide) off[m.id] = true;
    document.body.setAttribute(M.attrOf(m.id), hide ? 'off' : 'on');
  }
  state.modsOff = off;
  // a view hidden now must never stay the visible one (as applyUiMode)
  const cur = document.querySelector('.nav-item.active');
  if (cur && M.hiddenBy(cur.getAttribute('data-module'), off)) showView('home');
}

/**
 * One installed or removed (the Extensions page's modules:set answer): the
 * body, every list and picker drawn again — and, like a settings save, the
 * offer to reconnect when it changed what the live connection runs on.
 */
async function afterModulesChanged(res) {
  const before = (state.pendingReconnect || []).slice();
  const modsBefore = Object.assign({}, (state.settings || {}).modules || {});
  state.settings = Object.assign({}, state.settings, { modules: res.modules });
  applyModules();
  renderServers(); renderPicker(); renderChains(); renderPool(); renderAdvanced();
  // SNI spoof installed with no sing-box 1.14 to run it: say so, and open the dialog that downloads it
  afterSniSpoofInstalled(modsBefore, res.modules);
  if (Array.isArray(res.pendingReconnect)) setPending(res.pendingReconnect);
  if (state.connected && (state.pendingReconnect || []).some(k => !before.includes(k))) await promptApplySettings();
}

/** The Extensions page's box and its hooks; it asks what is in use when it opens (showView). */
function mountExtensions() {
  if (!window.extensionsPage) return;
  window.extensionsPage.mount($('#modList'), {
    platform: modPlatform,
    modules: () => (state.settings || {}).modules,
    changed: afterModulesChanged,
    showView: (v) => showView(v),
    confirm: (msg) => window.confirm(msg),
    toast: (msg, kind) => toast(msg, kind)
  });
}

/* ------------------- users on this network (lanUsers.js) ------------------- */

/**
 * A lanusers:* answer: what a settings save does with it — the pending banner,
 * and the offer to reconnect when the change made something pending the live
 * connection was built without (a list of keys, as settings:set answers; a bare
 * `true` names the users).
 */
async function lanUsersApplied(res) {
  const before = (state.pendingReconnect || []).slice();
  const p = res && res.pendingReconnect;
  if (Array.isArray(p)) setPending(p);
  else if (p === true) setPending([...new Set([...before, 'lanUsers'])]);
  if (state.connected && (state.pendingReconnect || []).some(k => !before.includes(k))) await promptApplySettings();
}

/* ------------------- the tunnel's live connections (connections.js) ------------------- */

// The Logs page's three tabs: the log, the tunnel's connections app by app, and
// how much went where (logsTabNow, declared with showView). The second and the
// third read only while they are on screen (visible).
function logsTab(name) {
  const tabs = !$('#logsTabs').hidden;
  logsTabNow = name === 'conns' && window.connsPage && tabs && !$('#logsTabConns').hidden ? 'conns' : (name === 'sites' && window.sitesPage && tabs ? 'sites' : 'log');
  const conns = logsTabNow === 'conns', sites = logsTabNow === 'sites';
  for (const [id, on] of [['#logsTabLog', !conns && !sites], ['#logsTabConns', conns], ['#logsTabSites', sites]]) {
    $(id).classList.toggle('active', on);
    $(id).setAttribute('aria-selected', String(on));
  }
  $('#logBox').hidden = conns || sites;
  $('#connsPage').hidden = !conns;
  $('#sitesPage').hidden = !sites;
  $('#btnClearLogs').hidden = conns || sites;   // it clears the log, nothing else
  if (conns && $('#view-logs').classList.contains('active')) window.connsPage.open();
  if (sites && $('#view-logs').classList.contains('active')) window.sitesPage.open();
  if (!conns && !sites) followLog();
}
$('#logsTabLog').onclick = () => logsTab('log');
$('#logsTabConns').onclick = () => logsTab('conns');
$('#logsTabSites').onclick = () => logsTab('sites');

/**
 * The pages that read on a timer (the Connections and Sites tabs, the Users
 * page) read only while they are on screen — and a window in the tray or
 * minimised, or the router's page in a background tab, shows nothing
 * (document.hidden; Electron sets it while backgroundThrottling is on, its
 * default). Shown again, the one on screen reads at once instead of waiting
 * for a tick.
 */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  drawSpark();   // it was not drawn while hidden (a disconnect meanwhile cleared its history)
  const logs = $('#view-logs').classList.contains('active');
  if (logs && logsTabNow === 'conns' && window.connsPage) window.connsPage.open();
  if (logs && logsTabNow === 'sites' && window.sitesPage) window.sitesPage.open();
  if ($('#view-users').classList.contains('active') && window.lanUsersPage) window.lanUsersPage.refresh({ quiet: true });
});

/** The Connections tab's box and hooks; on a back end without conns:get, and on the router, the tabs go. */
function mountConns() {
  const on = !!window.connsPage && window.connsPage.mount($('#connsPage'), {
    connected: () => !!state.connected,
    visible: () => logsTabNow === 'conns' && $('#view-logs').classList.contains('active') && !document.hidden,
    router: () => state.flavor === 'openwrt',
    toast: (msg, kind) => toast(msg, kind)
  });
  // the third tab, on a router too: there it is the only one beside the log
  const sites = !!window.sitesPage && window.sitesPage.mount($('#sitesPage'), {
    visible: () => logsTabNow === 'sites' && $('#view-logs').classList.contains('active') && !document.hidden,
    router: () => state.flavor === 'openwrt',
    enabled: () => !!(state.settings && state.settings.siteUsage),
    save: (partial) => saveSettings(partial)
  });
  $('#logsTabConns').hidden = !on;
  $('#logsTabSites').hidden = !sites;
  $('#logsTabs').hidden = !on && !sites;
  if (!on && !sites) logsTab('log');
}

/** The Users page's box and hooks: its config picker is the app's own (every config by its subscription). */
function mountLanUsers() {
  if (!window.lanUsersPage) return;
  window.lanUsersPage.mount($('#lanUsersPage'), {
    applied: lanUsersApplied,
    connected: () => !!state.connected,
    targets: () => configOptions(),
    picker: (o) => makeSearchSelect(o),
    // a user's routing can be one of the app's routing profiles (the router's own on its page): their ids and names
    routingProfiles: () => (Array.isArray(state.profiles) ? state.profiles : []).map(p => ({ id: p.id, name: p.name })),
    // a content filter's categories need geosite.dat (lanUsers/xray.js leaves them out without it)
    geo: () => geoReady(),
    platform: () => state.platform,
    router: () => state.flavor === 'openwrt',
    visible: () => $('#view-users').classList.contains('active') && !document.hidden,
    copy: (text) => copyText(text),
    confirm: (msg) => window.confirm(msg),
    toast: (msg, kind) => toast(msg, kind)
  });
}

/* ----------------------------- servers ----------------------------- */
// Compact latency: drop the "ms", show seconds for slow results, × for failure.
function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '×';
  return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : String(ms);
}
function pingLabel(id) {
  const p = state.pings[id] || {};
  const tcp = p.tcp;
  if (!tcp || tcp.na) return { txt: '—', cls: '' };
  return { txt: tcp.ok ? fmtMs(tcp.ms) : '×', cls: pingClass(tcp.ok ? tcp.ms : -1) };
}

/** Label for any ping result ({ ok, ms } or undefined). */
function pingResultLabel(res) {
  // `na`: nothing to measure this way (a UDP-only server has no TCP port)
  if (!res || res.na) return { txt: '—', cls: '' };
  return { txt: res.ok ? fmtMs(res.ms) : '×', cls: pingClass(res.ok ? res.ms : -1) };
}

/*
 * The ping cells (a server's card, a picker row, a chain's or a group's card)
 * are painted from state.pings in ONE pass over the page per frame, however
 * many results came in: a test of 500 servers used to scan the whole page
 * about ten times per server. A cell whose test is running shows '...'
 * (pingBusy); the quality dot is colour only, from the TCP result.
 */
/** A cell's data-* name → the result it shows. */
const PING_CELLS = { ping: 'tcp', pingReal: 'real', pingUp: 'upload' };
/** The cells of a test now running, by target id: a Set of 'tcp' | 'real' | 'upload'. */
const pingBusy = new Map();
/** The targets whose cells wait for the next frame. */
const pingDirty = new Set();
let pingFrame = 0;

/** Paint the cells of the targets in `ids` (a Set of ids), everywhere they are drawn, in one pass. */
function paintPings(ids) {
  if (!ids || !ids.size) return;
  const labels = new Map();
  for (const el of $$('[data-ping],[data-ping-real],[data-ping-up],[data-ping-dot]')) {
    const d = el.dataset;
    const key = d.ping != null ? 'ping' : d.pingReal != null ? 'pingReal' : d.pingUp != null ? 'pingUp' : 'pingDot';
    const id = d[key];
    if (!ids.has(id)) continue;
    if (!labels.has(id)) {
      const p = state.pings[id] || {};
      labels.set(id, { tcp: pingResultLabel(p.tcp), real: pingResultLabel(p.real), upload: pingResultLabel(p.upload) });
    }
    const l = labels.get(id);
    if (key === 'pingDot') { el.className = 'q-dot' + (l.tcp.cls ? ' ' + l.tcp.cls : ''); continue; }
    const kind = PING_CELLS[key];
    const base = d.pbase || 'srv-ping';
    const busy = pingBusy.get(id);
    if (busy && busy.has(kind)) { el.textContent = '...'; el.className = base; continue; }
    el.textContent = l[kind].txt;
    el.className = base + (l[kind].cls ? ' ' + l[kind].cls : '');
  }
}
function flushPings() {
  pingFrame = 0;
  const ids = new Set(pingDirty);
  pingDirty.clear();
  paintPings(ids);
}
/** `id`'s cells are painted with the next frame, together with every other result that came in meanwhile. */
function paintPingsSoon(id) {
  pingDirty.add(String(id));
  if (pingFrame) return;
  pingFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(flushPings) : setTimeout(flushPings, 16);
}

/** `id`'s results are in state.pings: its cells show them, everywhere (none of them '...' any more). */
function applyPingDisplays(id) {
  pingBusy.delete(String(id));
  paintPingsSoon(id);
}

/**
 * The servers list, GROUPED BY WHERE EACH CONFIG CAME FROM.
 *
 * Subscription servers already carry `subId` (subscription.js sets it so a
 * refresh can replace them), but the list showed one flat run of cards — with
 * two subscriptions and a few hand-added configs there was no way to tell what
 * belonged to what, or which of them the next refresh was about to replace.
 *
 * Hand-added configs come first: they are the ones a user curates by hand, and
 * the only ones that survive every refresh.
 */
/**
 * How much has EVER gone through a config, in one short string. Empty when
 * nothing has, so a config that has never been used carries no column at all
 * rather than a row of zeroes.
 */
function usageLabel(id) {
  const u = (state.usage || {})[id];
  if (!u || (!u.down && !u.up)) return '';
  return `↓${escapeHtml(fmtBytes(u.down))}<span class="u-sep">·</span>↑${escapeHtml(fmtBytes(u.up))}`;
}

function serverGroups() {
  const byId = new Map((state.subscriptions || []).map(x => [x.id, x]));
  const manual = [];
  const groups = new Map();          // subId -> { name, items }
  for (const s of state.servers) {
    if (!s.subId) { manual.push(s); continue; }
    if (!groups.has(s.subId)) {
      const sub = byId.get(s.subId);
      // A subscription can be deleted while its servers stay behind. Name the
      // group honestly rather than tipping them into the hand-added pile, where
      // the next refresh would look like it had lost them.
      groups.set(s.subId, { name: sub ? sub.name : t('srv.subGone'), sub: sub || null, items: [] });
    }
    groups.get(s.subId).items.push(s);
  }
  const out = [];
  if (manual.length) out.push({ id: '', name: t('srv.manual'), sub: null, items: manual });
  for (const [id, g] of groups) out.push({ id, name: g.name, sub: g.sub, items: g.items });
  return out;
}

/**
 * Every config a picker offers, in the piles the Servers page shows — the
 * hand-added ones, each subscription by its name, then the ready chains and
 * the groups — so a choice always says where it comes from:
 * [{ value, label, pile: { key, name, ico } }]. `keep(server)`: which servers.
 * The chains and the groups only with their extension installed (modules.js)
 * — or the one a picker already holds (`current`: a value or a list of them),
 * which must not turn into «—».
 */
function configOptions(keep, current) {
  const out = [];
  const off = state.modsOff || {};
  const held = new Set([].concat(current == null ? [] : current).map(String));
  for (const g of serverGroups()) {
    const pile = { key: groupKey(g.id), name: g.name, ico: g.id ? '🔗' : '✎' };
    for (const s of g.items) if (!keep || keep(s)) out.push({ value: s.id, label: s.name, pile });
  }
  const chainPile = { key: 'chains', name: t('pile.chains'), ico: '⛓' };
  for (const c of state.chains) if (chainReady(c) && (!off.chains || held.has('chain:' + c.id))) out.push({ value: 'chain:' + c.id, label: '⛓ ' + c.name, pile: chainPile });
  // a group (v1.27) by its bare id, like a server, while a member of it is here
  const groupPile = { key: 'groups', name: t('pile.groups'), ico: '⧉' };
  for (const g of state.groups || []) if (srvById(g.id) && (!off.groups || held.has(g.id))) out.push({ value: g.id, label: '⧉ ' + g.name, pile: groupPile });
  return out;
}

/** The piles folded in the pickers (the Servers page keeps its own): remembered under irnf.pileFold, never required. */
function pileFolds() {
  try { return new Set(JSON.parse(localStorage.getItem('irnf.pileFold') || '[]')); } catch { return new Set(); }
}
function setPileFold(key, folded) {
  const s = pileFolds();
  if (folded) s.add(key); else s.delete(key);
  try { localStorage.setItem('irnf.pileFold', JSON.stringify([...s])); } catch { /* only costs the memory */ }
}

/**
 * A pile's head in a picker: chevron, icon, name, count — a click, or Enter / Space
 * on it, folds or opens it. Without `onToggle` it only names the pile: one that
 * cannot fold now (it holds the current choice, or a search shows every match).
 *
 * `onToggle` draws the list again, which is the head's parent and its scroller:
 * the scroll stays where it was (it jumped to the top), and a toggle from the
 * keyboard puts the focus on the new head of the same pile.
 */
function pileHead(cls, pile, count, folded, onToggle) {
  const head = document.createElement('div');
  head.className = cls + (folded ? ' folded' : '') + (onToggle ? '' : ' pile-fixed');
  head.dataset.pile = pile.key;
  head.innerHTML = '<span class="srv-group-chev" aria-hidden="true">▾</span><span class="pile-ico" aria-hidden="true"></span><span class="pile-name"></span><span class="srv-group-count"></span>';
  head.querySelector('.pile-ico').textContent = pile.ico;
  head.querySelector('.pile-name').textContent = pile.name;
  head.querySelector('.srv-group-count').textContent = String(count);
  if (!onToggle) return head;
  head.setAttribute('role', 'button');
  head.setAttribute('tabindex', '0');
  head.setAttribute('aria-expanded', String(!folded));
  const toggle = (byKey) => {
    const box = head.parentNode;
    const top = box ? box.scrollTop : 0;
    onToggle();
    if (!box) return;
    box.scrollTop = top;
    if (byKey) for (const c of box.children) if (c !== head && c.dataset && c.dataset.pile === pile.key) { c.focus(); break; }
  };
  head.onclick = (e) => { e.stopPropagation(); toggle(false); };
  head.onkeydown = (e) => {
    if (!e || (e.key !== 'Enter' && e.key !== ' ')) return;
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    toggle(true);
  };
  return head;
}

/* ------------------- folded groups (remembered per window) ------------------- */
// The groups the user folded, by key ('manual', 'sub:<id>'). Kept the way the
// theme is — in this window's storage, and per browser on the router — and
// open is the default, so a group nobody folded (a new subscription too) shows
// its servers.
const FOLDED_KEY = 'irnetfree.foldedGroups';
const foldedGroups = loadFoldedGroups();
function loadFoldedGroups() {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []);
  } catch { return new Set(); }
}
function setGroupFolded(key, folded) {
  if (folded) foldedGroups.add(key); else foldedGroups.delete(key);
  try { localStorage.setItem(FOLDED_KEY, JSON.stringify([...foldedGroups])); } catch { /* only costs remembering it */ }
}
/** A group's key: the subscription it came from, or the hand-added pile. */
function groupKey(subId) { return subId ? 'sub:' + subId : 'manual'; }

/**
 * A subscription's quota and time left, short enough for its group head:
 * { data, time, level } — empty strings for what it does not report; `level`
 * by the thresholds subUsageHtml() colours its bars with ('' | 'mid' | 'bad').
 * `data` is figures only (it is set left-to-right in both languages): an
 * unlimited quota reads "1.5 GB / ∞".
 */
function subUsageBrief(sub) {
  const out = { data: '', time: '', level: '' };
  const u = sub && sub.usage;
  if (!u) return out;
  const used = (u.upload || 0) + (u.download || 0);
  let pct = 0;
  if (u.total > 0) {
    pct = Math.round(used / u.total * 100);
    out.data = `${fmtBytes(used)} / ${fmtBytes(u.total)}`;
  } else if (used > 0) {
    out.data = `${fmtBytes(used)} / ∞`;
  }
  let days = Infinity;
  if (u.expire > 0) {
    const rem = u.expire - Date.now() / 1000;
    days = rem / 86400;
    out.time = rem <= 0 ? t('sub.expired') : `${fmtDuration(rem)} ${t('sub.left')}`;
  }
  out.level = (pct >= 90 || days < 3) ? 'bad' : (pct >= 70 || days < 7) ? 'mid' : '';
  return out;
}

function renderServers() {
  const list = $('#serverList');
  // the cards' shared menu goes with the card it was opened on; the slices of the last draw with it
  closeSrvMenu();
  cardSlices.length = 0;
  list.innerHTML = '';
  $('#serverEmpty').hidden = state.servers.length > 0;

  const groups = serverGroups().map((g) => (state.sortByPing ? Object.assign({}, g, { items: inPingOrder(g.items) }) : g));
  // no headings when there is nothing to tell apart
  const labelled = groups.length > 1 || !!(groups[0] && groups[0].id);
  if (!labelled) {
    for (const g of groups) appendCards(list, g.items);
    return;
  }
  groups.forEach((g, n) => list.appendChild(serverGroup(g, n)));
  refreshSelection();   // a folded group holding the selection says so on its head
}

/*
 * A list of hundreds of cards is built a slice at a time: the first CARD_SLICE
 * at once (more than a window shows, and every list of a usual size whole),
 * the rest one slice per frame, so the page answers in between. A redraw
 * drops the slices of the one before it (renderServers); what needs a card
 * now (a reveal, a scroll to it) builds the rest first (flushCards).
 */
const CARD_SLICE = 60;
const cardSlices = [];   // [{ box, items, at }]: what is still to be built, in order
let cardFrame = 0;
/** The cards of `items` into `box`: a slice now, the rest frame by frame. */
function appendCards(box, items) {
  for (const s of items.slice(0, CARD_SLICE)) box.appendChild(serverCard(s));
  if (items.length <= CARD_SLICE) return;
  cardSlices.push({ box, items, at: CARD_SLICE });
  if (!cardFrame) cardFrame = requestAnimationFrame(nextCardSlice);
}
function nextCardSlice() {
  cardFrame = 0;
  const job = cardSlices[0];
  if (!job) return;
  for (const s of job.items.slice(job.at, job.at + CARD_SLICE)) job.box.appendChild(serverCard(s));
  job.at += CARD_SLICE;
  if (job.at >= job.items.length) cardSlices.shift();
  if (cardSlices.length) cardFrame = requestAnimationFrame(nextCardSlice);
}
/** Every card still waiting for its frame, built now. */
function flushCards() {
  for (const job of cardSlices) for (const s of job.items.slice(job.at)) job.box.appendChild(serverCard(s));
  cardSlices.length = 0;
}

/**
 * How a server's last test ranks it: 0 real delay answered, 1 only TCP did, 2
 * not tested, 3 tested and nothing answered. With the time it took, for the
 * first two. The same order as bestServerId.
 */
function pingRank(p) {
  const real = p && p.real, tcp = p && p.tcp;
  if (real && real.ok) return [0, real.ms];
  if (tcp && tcp.ok) return [1, tcp.ms];
  return (real && !real.na) || (tcp && !tcp.na) ? [3, 0] : [2, 0];
}

/** `items` with the fastest first: never the stored order, and ties and untested stay as they were. */
function sortByPing(items, pings) {
  return items.map((s, i) => ({ s, i, r: pingRank(pings[s.id]) }))
    .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.i - b.i)
    .map((x) => x.s);
}

/** Take the order as the tests now say: when it is turned on, and when a whole test ends. A row's own test moves nothing under the pointer. */
function rememberPingOrder() {
  state.pingOrder = new Map(sortByPing(state.servers, state.pings).map((s, i) => [s.id, i]));
}
function inPingOrder(items) {
  const at = (s) => { const p = state.pingOrder ? state.pingOrder.get(s.id) : undefined; return p == null ? Infinity : p; };
  return items.map((s, i) => ({ s, i, p: at(s) })).sort((a, b) => (a.p === b.p ? a.i - b.i : a.p - b.p)).map((x) => x.s);
}

/** The ids whose address or port changed: a panel that rotates keeps the id, so the old test no longer says anything about it. */
function movedServerIds(before, after) {
  const was = new Map((before || []).map((s) => [s.id, `${s.address}:${s.port}`]));
  return (after || []).filter((s) => was.has(s.id) && was.get(s.id) !== `${s.address}:${s.port}`).map((s) => s.id);
}

/** A subscription's refresh is in: the list, without the tests that were of another address. */
function takeRefreshedServers(next) {
  for (const id of movedServerIds(state.servers, next)) { delete state.pings[id]; delete pingAt[id]; }
  state.servers = next;
  renderTryNext();   // the config it offers may be one the panel just dropped
}

/**
 * One group of the list. Its head folds it — a button with aria-expanded, the
 * count always on it — and a subscription's head carries that subscription's
 * own refresh, and its quota and time left when it reports them, so it can be
 * looked after from here (adding and editing stay on the Subscriptions page).
 * Any group of two or more configs also carries 📶 (test them all) and ⚡
 * (connect to the fastest of them).
 * A folded group builds no cards until it is opened: a 300-server
 * subscription folded away costs one row.
 */
function serverGroup(g, n) {
  const key = groupKey(g.id);
  const open = !foldedGroups.has(key);
  const wrap = document.createElement('div');
  wrap.className = 'srv-group' + (open ? '' : ' folded');
  wrap.dataset.group = key;

  const head = document.createElement('div');
  head.className = 'srv-group-head';
  const toggle = document.createElement('button');
  toggle.className = 'srv-group-toggle';
  toggle.type = 'button';
  toggle.innerHTML = `<span class="srv-group-chev" aria-hidden="true">▾</span>
    <span class="srv-group-ico" aria-hidden="true">${g.id ? '🔗' : '✎'}</span>
    <span class="srv-group-name"></span><span class="srv-group-count"></span>`;
  toggle.querySelector('.srv-group-name').textContent = g.name;
  toggle.querySelector('.srv-group-count').textContent = String(g.items.length);
  toggle.title = t('srv.groupToggle');
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-controls', 'srvGroup' + n);
  head.appendChild(toggle);

  if (g.sub) {
    const brief = subUsageBrief(g.sub);
    if (brief.data || brief.time) {
      const meta = document.createElement('span');
      meta.className = 'srv-group-meta' + (brief.level ? ' ' + brief.level : '');
      meta.title = t('sub.lastUpdate') + ': ' + timeAgo(g.sub.lastUpdated);
      for (const [text, dir] of [[brief.data, 'ltr'], [brief.time, '']]) {
        if (!text) continue;
        const part = document.createElement('span');
        if (dir) part.dir = dir;
        part.textContent = text;
        meta.appendChild(part);
      }
      head.appendChild(meta);
    }
  }

  // 📶 tests every config of the group, ⚡ connects to its fastest (connectAuto);
  // with one config there is nothing to rank or to choose between
  if (g.items.length >= 2) {
    const ids = g.items.map(s => s.id);
    const ping = document.createElement('button');
    ping.className = 'icon-btn srv-group-ping';
    ping.type = 'button';
    ping.textContent = '📶';
    ping.title = t('srv.groupPing');
    ping.setAttribute('aria-label', ping.title);
    ping.onclick = () => { ping.disabled = true; pingMany(ids).finally(() => { ping.disabled = false; }); };
    const fast = document.createElement('button');
    fast.className = 'icon-btn srv-group-fastest';
    fast.type = 'button';
    fast.textContent = '⚡';
    fast.title = t('srv.groupFastest');
    fast.setAttribute('aria-label', fast.title);
    fast.onclick = () => connectAuto({ ids, name: g.name });
    head.appendChild(ping);
    head.appendChild(fast);
  }

  if (g.sub) {
    const refresh = document.createElement('button');
    refresh.className = 'icon-btn srv-group-refresh';
    refresh.type = 'button';
    refresh.textContent = '⟳';
    refresh.title = t('srv.subRefresh');
    refresh.setAttribute('aria-label', refresh.title);
    refresh.onclick = () => {
      refresh.disabled = true;
      refreshSub(g.id).finally(() => { refresh.disabled = false; });
    };
    head.appendChild(refresh);
  }
  wrap.appendChild(head);

  const body = document.createElement('div');
  body.className = 'srv-group-body';
  body.id = 'srvGroup' + n;
  body.hidden = !open;
  if (open) appendCards(body, g.items);
  wrap.appendChild(body);

  toggle.onclick = () => {
    const nowOpen = toggle.getAttribute('aria-expanded') !== 'true';
    setGroupFolded(key, !nowOpen);
    toggle.setAttribute('aria-expanded', String(nowOpen));
    wrap.classList.toggle('folded', !nowOpen);
    body.hidden = !nowOpen;
    if (nowOpen && !body.firstChild) appendCards(body, g.items);
  };
  return wrap;
}

/**
 * What a card says beside a server's name, never stored: `WARP` for a server
 * made from a WARP account (its `warp`, either protocol, or a MASQUE outbound
 * holding one) — `WARP+` when the account is WARP+ — and a MASQUE server's
 * HTTP version (`h3` / `h2`, serverFields.masqueHttpOf — the core's own rule).
 */
function srvTags(s) {
  if (!s) return [];
  const st = (s.outbound && s.outbound.streamSettings) || {};
  const ms = st.masqueSettings || {};
  const acct = s.warp && typeof s.warp === 'object' ? s.warp : null;
  const tags = [];
  if (acct || (s.protocol === 'masque' && ms.warp && typeof ms.warp === 'object')) tags.push(acct && acct.warpPlus ? 'WARP+' : 'WARP');
  if (s.protocol === 'masque') tags.push(sfTable().masqueHttpOf(st.tlsSettings));
  return tags;
}

/**
 * The words of a server card, escaped, once per language: a list of 500 used
 * to ask t() 6,000 times per draw. (They are t(…) as the card is built:
 * applyI18n ran before it, so data-i18n-title alone left an English
 * placeholder until the next language switch.)
 */
function cardWords() {
  const lang = window.i18n ? window.i18n.lang : '';
  if (cardWords.cache && cardWords.cache.lang === lang) return cardWords.cache;
  const keys = { selected: 'srv.selected', jsonRaw: 'ed.jsonRaw', jsonFull: 'ed.jsonFull', jsonBadge: 'srv.jsonBadge', tcp: 'ping.tcp', real: 'ping.real',
    upload: 'ping.upload', usage: 'srv.usage', usageClick: 'srv.usageClick', quickPing: 'btn.quickPing', more: 'srv.more' };
  const w = { lang };
  for (const [name, key] of Object.entries(keys)) w[name] = escapeHtml(t(key));
  cardWords.cache = w;
  return w;
}

/**
 * One server's card. It carries no handler of its own: one listener on the
 * list answers every card (onServerListClick), and its ⋯ opens the one menu
 * every card shares (#srvMenu, fillSrvMenu) — 31 elements and 9 closures a
 * card, before.
 */
function serverCard(s) {
  const w = cardWords();
  const card = document.createElement('div');
  const isActive = s.id === state.activeServerId && state.connected;
  const isSel = s.id === state.selectedServerId;
  card.className = 'server-card' + (isActive ? ' active' : '') + (isSel ? ' selected' : '');
  card.dataset.srvId = s.id;

  const tl = pingResultLabel((state.pings[s.id] || {}).tcp);
  const rl = pingResultLabel((state.pings[s.id] || {}).real);
  const ul = pingResultLabel((state.pings[s.id] || {}).upload);
  // always in the markup, hidden when not selected: refreshSelection() can
  // then move it between cards without rebuilding either of them
  const selBadge = `<span class="sel-badge"${isSel ? '' : ' hidden'}>✓ ${w.selected}</span>`;
  // A JSON config (source 'json'): the badge says so and, on hover, how it runs
  const isJson = s.source === 'json';
  const jsonRaw = isJson && s.jsonMode === 'raw';
  const jsonBadge = isJson
    ? ` <span class="proto-badge proto-json json-badge${jsonRaw ? ' raw' : ''}" title="${jsonRaw ? w.jsonRaw : w.jsonFull}">${w.jsonBadge}</span>`
    : '';
  // what the record is, beside its name: WARP (WARP+), and the HTTP version (MASQUE)
  const tags = srvTags(s);
  const tagsHtml = tags.length
    ? `<span class="srv-tags">${tags.map((x) => `<span class="srv-tag${x.startsWith('WARP') ? ' warp' : ''}" dir="ltr">${escapeHtml(x)}</span>`).join('')}</span>`
    : '';

  card.innerHTML = `
    <span class="q-dot ${tl.cls}" data-ping-dot="${escapeHtml(s.id)}"></span>
    <span class="proto-badge proto-${escapeHtml(s.protocol)}">${escapeHtml(s.protocol)}</span>
    <div class="srv-info">
      <div class="srv-name">${escapeHtml(s.name)}${tagsHtml} ${selBadge}</div>
      <div class="srv-addr">${escapeHtml(s.address)}:${escapeHtml(s.port)}${jsonBadge}</div>
    </div>
    <div class="stat-group">
      <span class="stat" title="${w.tcp}"><i>TCP</i><b class="stat-v ${tl.cls}" data-pbase="stat-v" data-ping="${escapeHtml(s.id)}">${tl.txt}</b></span>
      <span class="stat" title="${w.real}"><i>↓</i><b class="stat-v ${rl.cls}" data-pbase="stat-v" data-ping-real="${escapeHtml(s.id)}">${rl.txt}</b></span>
      <span class="stat" title="${w.upload}"><i>↑</i><b class="stat-v ${ul.cls}" data-pbase="stat-v" data-ping-up="${escapeHtml(s.id)}">${ul.txt}</b></span>
    </div>
    <span class="srv-usage" data-usage="${escapeHtml(s.id)}" title="${w.usage} — ${w.usageClick}">${usageLabel(s.id)}</span>
    <div class="srv-actions">
      <button class="icon-btn ping-srv" data-i18n-title="btn.quickPing" title="${w.quickPing}">⚡</button>
      <button class="icon-btn connect-srv" title="▶">▶</button>
      <button class="icon-btn srv-more-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="srvMenu" data-i18n-title="srv.more" title="${w.more}">⋯</button>
    </div>`;
  connectGlyph(card.querySelector('.connect-srv'));
  return card;
}

/**
 * Every card's clicks, by what was clicked: the body or the protocol badge
 * selects the server (in step with the home picker), ⚡ tests it, ▶ connects,
 * the lifetime figure is its own clear button. The ⋯ is the document's
 * (openMoreMenu): nothing here.
 */
function onServerListClick(e) {
  const at = (sel) => (e.target && e.target.closest ? e.target.closest(sel) : null);
  const card = at('.server-card[data-srv-id]');
  if (!card) return;
  const id = card.dataset.srvId;
  if (at('.srv-more-btn')) return;
  if (at('.ping-srv')) { e.stopPropagation(); pingServer(id); return; }
  if (at('.connect-srv')) { e.stopPropagation(); connect(id); return; }
  if (at('.srv-usage')) { e.stopPropagation(); clearUsageFor(id); return; }
  if (at('.srv-info') || at('.proto-badge')) selectServer(id);
}
$('#serverList').addEventListener('click', onServerListClick);

/**
 * Selection changed: toggle the class and the badge on the cards that exist.
 * Rebuilding the whole list for one click reset the scroll position and,
 * under a large subscription, cost hundreds of nodes per keystroke.
 */
function refreshSelection() {
  const sel = state.selectedServerId;
  $$('#serverList .server-card[data-srv-id]').forEach((card) => {
    const on = card.dataset.srvId === sel;
    card.classList.toggle('selected', on);
    const badge = card.querySelector('.sel-badge');
    if (badge) badge.hidden = !on;
  });
  // a folded group has no cards to mark: its head says it holds the selection
  const selSrv = srvById(sel);
  // (a group of configs — v1.27 — lives in no subscription's pile)
  const selGroup = selSrv && selSrv.protocol !== 'group' ? groupKey(selSrv.subId) : null;
  $$('#serverList .srv-group[data-group]').forEach((g) => g.classList.toggle('has-sel', g.dataset.group === selGroup));
}

/**
 * The connection came, went or moved (a status event, a snapshot): the card of
 * what is live is marked, with the class serverCard() draws, on the cards that
 * exist; nothing is rebuilt. The play button of each card is setConnUI's
 * (refreshConnectControls).
 */
function refreshActive() {
  const live = state.connected && state.activeServerId != null ? String(state.activeServerId) : null;
  $$('#serverList .server-card[data-srv-id]').forEach((card) => card.classList.toggle('active', card.dataset.srvId === live));
}

/** Lifetime totals changed: rewrite the spans that show them, nothing else. */
function applyUsageDisplays() {
  $$('[data-usage]').forEach((el) => { el.innerHTML = usageLabel(el.dataset.usage); });
}

/**
 * Forget what one config has ever carried, or all of them (`id` null). The
 * user's own "start over": a subscription that changed hands, a server that
 * was only ever a test. The configs themselves are untouched.
 */
async function clearUsageFor(id) {
  if (!window.api.clearUsage) return;
  if (id != null && !usageLabel(id)) return;             // nothing to clear
  if (!window.confirm(t(id == null ? 'confirm.clearUsageAll' : 'confirm.clearUsageOne'))) return;
  const res = await window.api.clearUsage(id);
  state.usage = (res && res.totals) || {};
  applyUsageDisplays();
  toast(t('t.usageCleared'), 'ok');
}

/* ----------------------------- unified picker (home) ----------------------------- */
const ADV_ID = '__advanced__';
const POOL_ID = '__pool__';
/** "Exit at the base": a routing target that is the profile's own base (routingProfiles.TARGET_BASE) — it follows the base. */
const TARGET_BASE = 'base';
/** The picker's "Auto" row: not a selection but an action — test, then connect to the fastest. */
const AUTO_ID = '__auto__';

/** When each target's last test finished — a group's ⚡ trusts results younger than GROUP_FRESH_MS. */
const pingAt = {};
const GROUP_FRESH_MS = 3 * 60 * 1000;

/**
 * The fastest tested server — of `ids` when given (a group's ⚡), else of every
 * server: real delay first (it proves the tunnel carries traffic), the TCP
 * handshake as the fallback for servers that only have that. A real delay
 * that was tried and FAILED is no candidate at all (plan 06 I3, as Android's
 * Fastest.score): it fell back to the handshake, and when every real test
 * failed ⚡ connected to the quickest handshake — a server it had just
 * measured as carrying nothing. null when nothing in it has been tested, or
 * nothing answered — the caller runs the test first, or says so.
 */
function bestServerId(ids) {
  const pool = ids ? ids.map(srvById).filter(Boolean) : state.servers;
  const scored = pool.map((s) => {
    const p = state.pings[s.id] || {};
    if (p.real && !p.real.ok) return { id: s.id, key: null };
    const real = p.real && p.real.ok ? p.real.ms : null;
    const tcp = p.tcp && p.tcp.ok ? p.tcp.ms : null;
    return { id: s.id, key: real != null ? real : (tcp != null ? 100000 + tcp : null) };
  }).filter(x => x.key != null).sort((a, b) => a.key - b.key);
  return scored.length ? scored[0].id : null;
}

/**
 * ⚡: test, then connect to the fastest — of every server (the picker's Auto
 * row: tested only when nothing ever was, as before), or of one group
 * (`scope` = { ids, name }: a group head's ⚡ and the "Fastest — <subscription>"
 * rows), tested again unless all of it was tested in the last GROUP_FRESH_MS.
 */
async function connectAuto(scope) {
  if (state.connecting) {
    // The picker's ⚡ Auto row is the Cancel while connecting (it says so:
    // power.cancelHint). A group's ⚡ and a "⚡ Fastest — <subscription>" row
    // keep their connect label, so a tap there must not quietly cancel the
    // connect in flight: it says what is happening instead.
    if (!scope) return cancelConnect();
    return toast(t('t.autoGroupBusy'), 'warn');
  }
  const ids = scope ? scope.ids : null;
  let best = bestServerId(ids);
  const stale = !!scope && ids.some((id) => !(pingAt[id] > Date.now() - GROUP_FRESH_MS));
  if (!best || stale) { await pingMany(ids || state.servers.map(s => s.id)); best = bestServerId(ids); }
  if (!best) return toast(t(scope ? 't.autoGroupNone' : 't.autoNone'), 'err');
  // The test takes a while. A connect that began meanwhile (another ⚡, a ▶) is
  // the later choice, and connect() below would be its Cancel: leave it be.
  if (scope && state.connecting) return;
  const s = srvById(best);
  const label = scope ? t('picker.autoSub').replace('{name}', () => scope.name) : t('picker.auto');
  toast(`${label} → ${s ? s.name : best}`, 'ok');
  // Already on the group's fastest: connect() would be that connection's toggle.
  if (scope && state.connected && state.activeServerId === best) return;
  return connect(best);
}
function chainById(id) { return state.chains.find(c => c.id === id); }
function isChainId(id) { return !!chainById(id); }
function chainMembers(c) { return ((c && c.members) || []).map(srvById).filter(Boolean); }
function chainReady(c) { return chainMembers(c).length >= 2; }
function anyChainReady() { return state.chains.some(chainReady); }
function isPseudo(id) { return id === ADV_ID || String(id).startsWith(ADV_ID + ':') || id === POOL_ID || isChainId(id); }

/** A pool target ('chain:<id>' or a server id) that currently resolves. */
function poolTargetValid(target) {
  if (!target) return false;
  if (String(target).startsWith('chain:')) return chainReady(chainById(String(target).slice(6)));
  return !!srvById(target);
}
/** Enabled pool entries with a valid target + port (connectable). */
function poolEnabledValid() {
  return state.pool.filter(e => e.enabled && e.socksPort && poolTargetValid(e.target));
}
function poolReady() { return poolEnabledValid().length > 0; }
/**
 * Whether advanced routing can be connected: `id` one selection of it
 * ('__advanced__' = the first profile, '__advanced__:<id>' = that one), or —
 * without `id` — any of it. With routing profiles a profile counts once it has
 * rules or a default; without them (an older back end) today's settings do,
 * and a profile id means nothing.
 */
function advancedReady(id) {
  if (!state.settings.advancedRouting) return false;
  if (!Array.isArray(state.profiles)) {
    if (id !== undefined && id !== ADV_ID) return false;
    return ((state.settings.routeRules || []).length > 0) || !!state.settings.routeDefault;
  }
  return id === undefined ? state.profiles.some(profileReady) : profileReady(profileOfSel(id));
}

/**
 * Which config the picker points at: the first of `candidates` that can still
 * be selected (`valid`), else the first server, else nothing. Pure — the order
 * of the candidates is the caller's (see init and keepSelectionValid).
 */
function resolveSelection(candidates, valid, servers) {
  for (const id of candidates || []) if (id && valid(id)) return id;
  return (servers && servers[0] && servers[0].id) || null;
}

/** Whether `id` can be connected right now: a server, a ready chain, advanced routing or the pool once set up. */
function selectable(id) {
  if (id === ADV_ID || String(id).startsWith(ADV_ID + ':')) return advancedReady(id);
  if (id === POOL_ID) return poolReady();
  if (isChainId(id)) return chainReady(chainById(id));
  return !!srvById(id);
}

/**
 * The selection survives a restart (main's selectedServerId). Checked whenever
 * the picker is drawn — which every change of what can be selected ends in —
 * so one that is gone falls back to the live connection, the same subscription,
 * the last one made, then the first server; and whatever it is now goes to main
 * when it moved.
 */
function keepSelectionValid() {
  if (selectable(state.selectedServerId)) {
    const picked = state.servers.find(s => s.id === state.selectedServerId);
    state.selectedSub = (picked && picked.subId) || null;
  }
  const sibling = state.selectedSub ? state.servers.find(s => s.subId === state.selectedSub) : null;
  const id = resolveSelection([state.selectedServerId, state.activeServerId, sibling && sibling.id, state.lastServerId], selectable, state.servers);
  if (id !== state.selectedServerId) {
    state.selectedServerId = id;
    refreshSelection();
  }
  if (id !== state.savedSelection && window.api.setSelection) {
    state.savedSelection = id;
    Promise.resolve(window.api.setSelection(id)).catch(() => { state.savedSelection = undefined; });
  }
}

/** Whether `id` is what the live connection runs: '__advanced__' and its first profile are one. */
function isLiveSelection(id) {
  if (!state.connected) return false;
  if (state.activeServerId === id) return true;
  const p = profileOfSel(id);
  return !!p && profileLive(p.id);
}

function selectServer(id) {
  state.selectedServerId = id;
  refreshSelection();
  renderPicker();
  // the path draws the SELECTED config's route, so it follows this choice
  refreshConnLabels();
  // immediate ping feedback for the chosen target (chains ping too; skip adv/pool)
  if (id && id !== ADV_ID && id !== POOL_ID && !String(id).startsWith(ADV_ID + ':') && !state.pings[id]) pingServer(id);
}

/** The picker's menu is not what the state says any more: built again when it next opens (openPicker). */
let pickerStale = true;

function renderPicker() {
  const btnProto = $('#pickerProto');
  const btnName = $('#pickerName');
  const btnPing = $('#pickerPing');
  const menu = $('#pickerMenu');

  // a selection that can no longer be connected (a server deleted or dropped
  // by a refresh, a chain that lost a hop, the pool or advanced routing
  // emptied) falls back — and whatever it is now, main keeps it
  keepSelectionValid();

  const selId = state.selectedServerId;
  const sel = state.servers.find(s => s.id === selId);
  const selChain = chainById(selId);
  // a group (v1.27) is drawn like a chain: its record while a member of it is still here
  const selGrp = (state.groups || []).some(g => g && g.id === selId) ? srvById(selId) : null;
  const hasAny = state.servers.length || anyChainReady() || advancedReady() || poolReady();
  // nothing to connect to yet: Home says what to do (index.html #homeEmpty)
  const homeEmpty = $('#homeEmpty');
  if (homeEmpty) {
    homeEmpty.hidden = !!hasAny;
    $('#view-home').classList.toggle('home-none', !hasAny);
  }
  if (!hasAny) {
    btnProto.hidden = true;
    btnName.textContent = t('picker.none');
    btnPing.textContent = '';
  } else if (selChain && chainReady(selChain)) {
    btnProto.hidden = false;
    btnProto.textContent = '⛓';
    btnProto.className = 'proto-badge proto-chain';
    btnName.textContent = selChain.name;
    const pl = pingLabel(selChain.id);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else if (selGrp) {
    btnProto.hidden = false;
    btnProto.textContent = '⧉';
    btnProto.className = 'proto-badge proto-group';
    btnName.textContent = selGrp.name;
    // a group has no TCP handshake of its own (ping:tcp answers na): its real delay
    const pl = pingResultLabel((state.pings[selGrp.id] || {}).real);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else if (selId === ADV_ID || String(selId).startsWith(ADV_ID + ':')) {
    btnProto.hidden = false;
    btnProto.textContent = '🧭';
    btnProto.className = 'proto-badge proto-advanced';
    btnName.textContent = advSelName(selId);
    btnPing.textContent = '';
  } else if (selId === POOL_ID) {
    btnProto.hidden = false;
    btnProto.textContent = '🧩';
    btnProto.className = 'proto-badge proto-pool';
    btnName.textContent = t('picker.pool') + ' (' + poolEnabledValid().length + ')';
    btnPing.textContent = '';
  } else if (sel) {
    btnProto.hidden = false;
    btnProto.textContent = sel.protocol;
    btnProto.className = 'proto-badge proto-' + sel.protocol;
    btnName.textContent = sel.name;
    const pl = pingLabel(sel.id);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else {
    btnProto.hidden = true;
    btnName.textContent = t('picker.choose');
    btnPing.textContent = '';
  }

  // The menu is built only while it is open: at 500 servers it is 8,000
  // elements, and most changes (a selection, a ping, a status event) come
  // while nobody is looking at it. Closed, it is only marked; openPicker
  // builds it before it shows.
  if (menu.hidden) { pickerStale = true; return; }
  renderPickerMenu();
}

/**
 * The picker's menu — header (ping all) + the search + special targets +
 * servers. Drawn again on every change while it is open (each letter typed, a
 * refresh, a selection): a search box that had the focus gets it back on the
 * new one, with its caret where it was.
 */
function renderPickerMenu() {
  const menu = $('#pickerMenu');
  pickerStale = false;
  const selId = state.selectedServerId;
  const hasAny = state.servers.length || anyChainReady() || advancedReady() || poolReady();
  // the plain '__advanced__' selection (LuCI, an older store) is the first
  // routing profile, and that profile's row is the one marked
  const selKey = selId === ADV_ID && Array.isArray(state.profiles) && state.profiles[0] ? ADV_ID + ':' + state.profiles[0].id : selId;
  const ae = document.activeElement;
  const typing = !!ae && ae.parentNode === menu && ae.classList.contains('picker-search');
  const caret = typing ? [ae.selectionStart, ae.selectionEnd] : null;
  menu.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'picker-head';
  header.innerHTML = `
    <span class="picker-head-label">${escapeHtml(t('picker.listLabel'))}</span>
    <button class="picker-pingall">⚡ ${escapeHtml(t('btn.pingAll'))}</button>`;
  header.querySelector('.picker-pingall').onclick = (e) => { e.stopPropagation(); pingAllVisible(); };
  menu.appendChild(header);

  // the search (makeSearchSelect's look): a row is kept when its name — or, for a server, its
  // pile's — holds the text; while it is set every pile with a match is open
  const q = String(state.pickerQuery || '').trim().toLowerCase();
  const hit = (...words) => !q || words.some(w => String(w || '').toLowerCase().includes(q));
  let search = null;
  if (hasAny) {
    search = document.createElement('input');
    search.className = 'input ss-search picker-search';
    search.setAttribute('dir', 'auto');
    search.setAttribute('aria-label', t('picker.search'));
    search.placeholder = t('picker.search');
    search.value = state.pickerQuery || '';
    search.oninput = () => { state.pickerQuery = search.value; renderPickerMenu(); };
    // Esc clears the search; on an empty one it closes the menu
    search.onkeydown = (e) => {
      if (!e || e.key !== 'Escape') return;
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      if (search.value) { state.pickerQuery = ''; renderPickerMenu(); } else closePicker();
    };
    menu.appendChild(search);
  }
  let shown = 0;

  const addRow = (id, badgeHtml, name, pingId, isSpecial) => {
    const tl = pingId ? pingResultLabel((state.pings[pingId] || {}).tcp) : null;
    const rl = pingId ? pingResultLabel((state.pings[pingId] || {}).real) : null;
    const ul = pingId ? pingResultLabel((state.pings[pingId] || {}).upload) : null;
    const row = document.createElement('div');
    row.className = 'picker-item' + (isSpecial ? ' picker-special' : '') + (id === selId || id === selKey ? ' active' : '');
    const pingPart = pingId
      ? `<span class="stat-group">` +
          `<span class="stat" title="${escapeHtml(t('ping.tcp'))}"><i>⚡</i><b class="stat-v ${tl.cls}" data-pbase="stat-v" data-ping="${escapeHtml(id)}">${tl.txt}</b></span>` +
          `<span class="stat" title="${escapeHtml(t('ping.real'))}"><i>↓</i><b class="stat-v ${rl.cls}" data-pbase="stat-v" data-ping-real="${escapeHtml(id)}">${rl.txt}</b></span>` +
          `<span class="stat" title="${escapeHtml(t('ping.upload'))}"><i>↑</i><b class="stat-v ${ul.cls}" data-pbase="stat-v" data-ping-up="${escapeHtml(id)}">${ul.txt}</b></span>` +
        `</span>` +
        `<button class="pi-ping-btn" title="${escapeHtml(t('btn.quickPing'))}">⚡</button>`
      : '';
    const dot = pingId ? `<span class="q-dot ${tl.cls}" data-ping-dot="${escapeHtml(id)}"></span>` : '<span class="q-dot"></span>';
    // ▶ starts it from here, as a config card's does: connected, the tunnel is rebuilt for it (connectOnce) and an armed kill switch seals the gap.
    // Not on what is live: there connect() is a disconnect.
    const go = isLiveSelection(id) ? '' : `<button class="pi-ping-btn pi-go" title="${escapeHtml(t('power.connect'))}" aria-label="${escapeHtml(t('power.connect'))}">${state.connecting ? '■' : '▶'}</button>`;
    row.innerHTML = `${dot}${badgeHtml}<span class="pi-name">${escapeHtml(name)}</span>${pingPart}${go}`;
    // closed first: the selection then draws the button alone, not a menu about to go
    row.onclick = () => { closePicker(); selectServer(id); };
    const pb = row.querySelector('.pi-ping-btn:not(.pi-go)');
    if (pb) pb.onclick = (e) => { e.stopPropagation(); pingServer(id); };
    const gb = row.querySelector('.pi-go');
    if (gb) gb.onclick = (e) => { e.stopPropagation(); closePicker(); connect(id); };
    menu.appendChild(row);
    shown++;
  };

  // "Auto": with two or more servers there is something to choose between.
  // Not a selection (the selected target stays what it was) — a click tests
  // and connects, and the picker then shows the server that won. A search
  // leaves it in place: it is an action over every config, not one of them —
  // and refreshConnectControls rewrites the first .picker-auto, which must be it.
  if (state.servers.length >= 2) {
    const row = document.createElement('div');
    row.className = 'picker-item picker-special picker-auto';
    row.innerHTML = `<span class="q-dot"></span><span class="proto-badge proto-auto">⚡</span><span class="pi-name">${escapeHtml(t(state.connecting ? 'power.cancelHint' : 'picker.auto'))}</span>`;
    row.onclick = () => { closePicker(); connectAuto(); };
    menu.appendChild(row);
  }
  // "Fastest — <subscription>": the same ⚡ for one subscription, when there are
  // groups to choose between. The Servers page has the hand-added pile's own.
  const groups = serverGroups();
  if (groups.length >= 2) {
    for (const g of groups) {
      if (!g.id || g.items.length < 2) continue;
      const name = t('picker.autoSub').replace('{name}', () => g.name);
      if (!hit(name)) continue;
      const row = document.createElement('div');
      row.className = 'picker-item picker-special picker-auto picker-auto-sub';
      row.innerHTML = '<span class="q-dot"></span><span class="proto-badge proto-auto">⚡</span><span class="pi-name"></span>';
      row.querySelector('.pi-name').textContent = name;
      row.onclick = () => { closePicker(); connectAuto({ ids: g.items.map(s => s.id), name: g.name }); };
      menu.appendChild(row);
      shown++;
    }
  }
  // an extension not installed (modules.js) offers no row — but the one selected stays
  const off = state.modsOff || {};
  const poolName = t('picker.pool') + ' (' + poolEnabledValid().length + ')';
  if (poolReady() && hit(poolName) && (!off.pool || selId === POOL_ID)) addRow(POOL_ID, '<span class="proto-badge proto-pool">🧩</span>', poolName, null, true);
  if (Array.isArray(state.profiles)) {
    // one 🧭 row per routing profile that has rules or a default
    if (state.settings.advancedRouting) {
      for (const p of state.profiles) {
        const name = p.name || t('picker.advanced');
        if (profileReady(p) && hit(name) && (!off.advancedRouting || selKey === ADV_ID + ':' + p.id)) addRow(ADV_ID + ':' + p.id, '<span class="proto-badge proto-advanced">🧭</span>', name, null, true);
      }
    }
  } else if (advancedReady() && hit(t('picker.advanced')) && (!off.advancedRouting || selId === ADV_ID)) addRow(ADV_ID, '<span class="proto-badge proto-advanced">🧭</span>', t('picker.advanced'), null, true);
  for (const c of state.chains) {
    if (chainReady(c) && hit(c.name) && (!off.chains || c.id === selId)) addRow(c.id, '<span class="proto-badge proto-chain">⛓</span>', c.name, c.id, true);
  }
  // groups (v1.27): «⧉ name · n configs», while a member of it is still here
  for (const g of state.groups || []) {
    const rec = srvById(g.id);
    if (rec && hit(g.name) && (!off.groups || g.id === selId)) addRow(g.id, '<span class="proto-badge proto-group">⧉</span>', g.name + ' · ' + grpCountText(rec.group.size), g.id, true);
  }
  // the servers under the pile they come from (the hand-added ones, each subscription), folded
  // as the pickers remember — the pile of the selected server stays open; one pile needs no head.
  // A head that cannot fold now (that pile, or any while searching) is drawn without a toggle:
  // a click on it wrote a fold this menu did not show, and every other picker did
  const piles = serverGroups();
  const folds = pileFolds();
  for (const g of piles) {
    const key = groupKey(g.id);
    const items = hit(g.name) ? g.items : g.items.filter(s => hit(s.name));
    if (!items.length) continue;
    const canFold = piles.length > 1 && !q && !g.items.some(s => s.id === selId);
    const folded = canFold && folds.has(key);
    if (piles.length > 1) {
      menu.appendChild(pileHead('picker-pile', { key, name: g.name, ico: g.id ? '🔗' : '✎' }, items.length, folded,
        canFold ? () => { setPileFold(key, !folded); renderPickerMenu(); } : null));
    }
    if (folded) continue;
    for (const s of items) {
      addRow(s.id, `<span class="proto-badge proto-${escapeHtml(s.protocol)}">${escapeHtml(s.protocol)}</span>`, s.name, s.id, false);
    }
  }
  if (q && !shown) {
    const none = document.createElement('div');
    none.className = 'ss-empty';
    none.textContent = t('ss.none');
    menu.appendChild(none);
  }
  if (search && typing) {
    search.focus();
    try { search.setSelectionRange(caret[0], caret[1]); } catch { /* a caret is only a nicety */ }
  }
}

/** Ping every server + ready chain + group shown in the picker (TCP + real delay). */
async function pingAllVisible() {
  await pingMany([...state.servers.map(s => s.id), ...state.chains.filter(chainReady).map(c => c.id),
    ...(state.groups || []).filter(g => srvById(g.id)).map(g => g.id)]);
}

function openPicker() {
  if (!(state.servers.length || anyChainReady() || advancedReady() || poolReady())) return;
  // it opens on everything: a search left from the last time is not kept; and
  // what changed while it was closed (renderPicker only marked it) is built now
  if (state.pickerQuery || pickerStale) { state.pickerQuery = ''; renderPickerMenu(); }
  const menu = $('#pickerMenu');
  menu.hidden = false;
  // ready to type into — but not on a touch screen (the router's page), where the keyboard would cover the list
  const search = menu.querySelector('.picker-search');
  const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  if (search && !touch) setTimeout(() => search.focus(), 0);
}
function closePicker() { $('#pickerMenu').hidden = true; }
$('#pickerBtn').onclick = (e) => {
  e.stopPropagation();
  const m = $('#pickerMenu');
  m.hidden ? openPicker() : closePicker();
};
document.addEventListener('click', (e) => {
  if (!$('#serverPicker').contains(e.target)) closePicker();
});

$('#btnAddOpen').onclick = () => { $('#importBox').hidden = !$('#importBox').hidden; };
$('#btnHomeAdd').onclick = () => { showView('servers'); $('#importBox').hidden = false; $('#importText').focus(); };
$('#btnHomeSub').onclick = () => { showView('subs'); $('#subAddBox').hidden = false; $('#subUrl').focus(); };

/*
 * The ⋯ menus: a row's less common actions, and the toolbar's. Fixed to the
 * window, as a list's edge would clip them. Listening while the click goes down
 * closes a menu even under the buttons that stop their click from bubbling.
 */
/** The ⋯ of a server card the shared menu (#srvMenu) is open for. */
let srvMenuOpener = null;
/** The menu a ⋯ opens: the toolbar's own, beside it; a server card's, the one #srvMenu every card shares. */
function moreMenuOf(btn) {
  return btn.closest && btn.closest('.server-card[data-srv-id]') ? $('#srvMenu') : btn.nextElementSibling;
}
function closeMoreMenus() {
  $$('.srv-menu').forEach((m) => {
    if (m.hidden) return;
    m.hidden = true;
    const opener = m.id === 'srvMenu' ? srvMenuOpener : m.previousElementSibling;
    if (opener) opener.setAttribute('aria-expanded', 'false');
  });
}
/** The shared menu goes with its card (a redraw of the list). */
function closeSrvMenu() {
  const m = $('#srvMenu');
  if (!m || m.hidden) return;
  m.hidden = true;
  if (srvMenuOpener) srvMenuOpener.setAttribute('aria-expanded', 'false');
}
/**
 * What Copy and QR give for server `s`, by their i18n keys: the config itself
 * for a JSON server, the share link otherwise, which for MASQUE is its
 * one-line JSON too (no client has a standard link for it).
 */
function srvMenuKeys(s) {
  const isJson = !!s && s.source === 'json';
  const isMasque = !!s && s.protocol === 'masque';
  return { copy: isJson ? 'ed.jsonCopy' : isMasque ? 'srv.copyJson' : 'btn.copy', qr: isMasque ? 'btn.qrJson' : 'btn.qr' };
}
/** The shared menu, for server `s`: its id, and each item's title and words in the window's language. */
function fillSrvMenu(menu, s) {
  menu.dataset.srvId = s ? s.id : '';
  const keys = srvMenuKeys(s);
  for (const [cls, key] of [['edit-srv', 'btn.edit'], ['copy-srv', keys.copy], ['qr-srv', keys.qr], ['del-srv', 'srv.delete']]) {
    const item = menu.querySelector('.' + cls);
    if (!item) continue;
    item.setAttribute('data-i18n-title', key);
    item.title = t(key);
    const words = item.querySelector('span');
    if (words) { words.setAttribute('data-i18n', key); words.textContent = t(key); }
  }
}
function openMoreMenu(btn) {
  const menu = moreMenuOf(btn);
  if (menu.id === 'srvMenu') {
    srvMenuOpener = btn;
    fillSrvMenu(menu, srvById(btn.closest('.server-card[data-srv-id]').dataset.srvId));
  }
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect();
  const fromStart = document.documentElement.dir === 'rtl' ? window.innerWidth - r.right : r.left;
  menu.style.insetInlineStart = Math.max(8, Math.min(fromStart, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  const below = r.bottom + 4 + menu.offsetHeight <= window.innerHeight - 8;
  menu.style.top = Math.max(8, below ? r.bottom + 4 : r.top - menu.offsetHeight - 4) + 'px';
  // the shared menu is not next to its ⋯ in the page: opened from the keyboard, the focus goes into it (Tab no longer would)
  if (menu.id === 'srvMenu' && btn.matches && btn.matches(':focus-visible')) {
    const first = menu.querySelector('button');
    if (first) first.focus();
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest ? e.target.closest('.srv-more-btn') : null;
  const menu = btn ? moreMenuOf(btn) : null;
  // the shared menu is open for this ⋯ only when it was this one that opened it
  const wasOpen = !!menu && !menu.hidden && (menu.id !== 'srvMenu' || srvMenuOpener === btn);
  closeMoreMenus();
  if (btn && !wasOpen) openMoreMenu(btn);
}, true);
// the shared menu's items, on the server it was opened for (the click itself has closed it, above)
$('#srvMenu').addEventListener('click', (e) => {
  const item = e.target && e.target.closest ? e.target.closest('button') : null;
  const id = $('#srvMenu').dataset.srvId;
  if (!item || !id) return;
  e.stopPropagation();
  if (item.classList.contains('edit-srv')) openEdit(id);
  else if (item.classList.contains('copy-srv')) copyServerLink(id);
  else if (item.classList.contains('qr-srv')) showServerQr(id);
  else if (item.classList.contains('del-srv')) deleteServer(id);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Esc in the shared menu gives the focus back to the ⋯ that opened it
  const inside = document.activeElement && document.activeElement.closest && document.activeElement.closest('#srvMenu');
  closeMoreMenus();
  if (inside && srvMenuOpener && srvMenuOpener.isConnected) srvMenuOpener.focus();
});
window.addEventListener('scroll', closeMoreMenus, true);
window.addEventListener('resize', closeMoreMenus);
$('#btnImportCancel').onclick = () => { $('#importBox').hidden = true; $('#importText').value = ''; };

// v2rayN-style HTTP proxy share link (`http://[b64creds@]host:port#name`): no
// path, no query. Everything else that starts with http(s):// is a subscription.
// The userinfo is either a standard-alphabet base64 blob (which may contain '/')
// or a plain `user:pass`; the host never contains a '/', so a subscription URL
// with an '@' in its path still fails to match.
// Keep in sync with HTTP_PROXY_LINK in src/main/parser.js.
const HTTP_PROXY_LINK = /^http:\/\/(?:(?:[A-Za-z0-9+/=]+|[^/?#\s@]+)@)?[^/?#\s@]+:\d{1,5}(?:#\S*)?$/i;

/**
 * Text that opens like a JSON document: an object, or an array of them. Only a
 * routing hint — whether it is a config at all is parseMany's call (main side),
 * which also reads a WireGuard `[Interface]` blob first (smartImport checks that
 * before this, so an `[` here is never a .conf).
 */
function looksLikeJsonText(text) {
  // \x7b is "{" — an escape, so the tests that cut functions out of this file by counting braces keep their count
  return /^\s*[\[\x7b]/.test(String(text || ''));
}

/** The first import error's reason, short enough for a toast ('' when there is none). */
function importErrorReason(errors) {
  const e = (errors || [])[0];
  let why = e ? String((e && e.error) || (typeof e === 'string' ? e : '')) : '';
  // a link refused by name (parser.js linkError) carries its i18n key: said in the user's language
  if (e && typeof e === 'object' && e.key && t(e.key) !== e.key) {
    why = Object.entries(e.vars || {}).reduce((s, [k, v]) => s.split('{' + k + '}').join(String(v)), t(e.key));
  }
  return why.length > 140 ? why.slice(0, 137) + '…' : why;
}

/**
 * Smart import: figures out what was pasted and routes it correctly.
 *  - http(s) lines  -> added & fetched as subscriptions (auto-update capable)
 *  - vless/vmess/…  -> imported as servers
 *  - http proxy link -> imported as a server (see HTTP_PROXY_LINK above)
 *  - base64 blob    -> decoded & imported as servers (handled by parseMany)
 *  - JSON config(s) -> sent whole to parseMany (one server per config, or per balancer outbound)
 *  - irnetfree://routing/… -> a routing profile's or a chain's share link: its own preview, then import
 * Mixed input works too (URLs become subs, the rest become servers).
 */
async function smartImport(text, subName = '') {
  text = String(text || '').trim();
  if (!text) return;
  // A routing or chain share link carries servers, chains and a profile in one
  // line: nothing is written before its preview has been seen and accepted.
  if (/^irnetfree:\/\/routing\//i.test(text)) return openRoutingImport(text);
  // A pasted WireGuard .conf is one multi-line config, not a list of links —
  // hand the whole blob to parseMany (main-side) before the per-line split.
  if (/^\s*\[interface\]/im.test(text) && /^\s*\[peer\]/im.test(text)) {
    const res = await window.api.importServers(text);
    state.servers = res.servers;
    if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
    renderServers(); renderPicker(); renderChains(); renderPool();
    const failed = (res.errors || []).length;
    toast(failed ? `${t('t.failed')}: ${res.errors[0].error}` : t('t.wgAdded'), failed ? 'err' : 'ok');
    return;
  }
  // Pasted JSON — one Xray / sing-box config, or an array of them — is one
  // document: it goes to the main process exactly as typed, never split into
  // lines (parseMany reads it before it looks for links).
  if (looksLikeJsonText(text)) {
    const res = await window.api.importServers(text);
    state.servers = res.servers;
    if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
    renderServers(); renderPicker(); renderChains(); renderPool();
    const errCount = (res.errors || []).length;
    const why = importErrorReason(res.errors);
    const added = res.added || 0;
    toast(added ? `${added} ${t('t.serversAdded')}` + (errCount ? ` (${errCount} ${t('t.errors')}${why ? ': ' + why : ''})` : '')
      : (why ? `${t('t.failed')}: ${why}` : t('t.nothingFound')), added ? 'ok' : 'err');
    return;
  }
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const isSubUrl = (l) => /^https?:\/\//i.test(l) && !HTTP_PROXY_LINK.test(l);
  const urlLines = lines.filter(isSubUrl);
  const configText = lines.filter(l => !isSubUrl(l)).join('\n');

  let subCount = 0, subAdded = 0, srvAdded = 0, errCount = 0, firstWhy = '';

  for (const url of urlLines) {
    try { const res = await window.api.addSub(url, subName); subCount++; subAdded += res.added || 0; }
    catch (e) { errCount++; }
  }
  if (urlLines.length) {
    // two reads that do not wait on each other: one round trip instead of two (a router's page)
    const [subs, servers] = await Promise.all([window.api.listSubs(), window.api.listServers()]);
    state.subscriptions = subs;
    state.servers = servers;
  }
  if (configText && /\S/.test(configText)) {
    const res = await window.api.importServers(configText);
    state.servers = res.servers;
    srvAdded = res.added || 0;
    errCount += (res.errors || []).length;
    firstWhy = importErrorReason(res.errors);
  }

  if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
  renderServers(); renderPicker(); renderSubs(); renderChains(); renderPool();

  const parts = [];
  if (subCount) parts.push(`${subCount} ${t('t.subAddedShort')} • ${subAdded} ${t('sub.servers')}`);
  if (srvAdded || (configText && !subCount)) parts.push(`${srvAdded} ${t('t.serversAdded')}`);
  const ok = subCount || srvAdded;
  // the first error's reason rides along: "Clash YAML is not supported — use the
  // subscription link" is the whole point of that refusal
  const msg = (parts.join(' • ') || t('t.nothingFound')) + (errCount ? ` (${errCount} ${t('t.errors')}${firstWhy ? ': ' + firstWhy : ''})` : '');
  toast(msg, ok ? 'ok' : 'err');
  return { subCount, subAdded, srvAdded, errCount };
}

$('#btnImport').onclick = async () => {
  const text = $('#importText').value.trim();
  if (!text) return;
  $('#importHint').textContent = t('t.fetching');
  await smartImport(text);
  $('#importHint').textContent = '';
  $('#importText').value = '';
  $('#importBox').hidden = true;
};

/* Global paste (Ctrl+V) anywhere outside a text field — instantly add whatever
   is on the clipboard (config link OR subscription URL). Makes adding faster. */
document.addEventListener('paste', (e) => {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
  const cd = e.clipboardData || window.clipboardData;
  const text = cd && cd.getData('text');
  if (!text || !text.trim()) return;
  // ignore unrelated clipboard text; a .conf blob counts as importable too, and
  // so does a routing / chain share link (smartImport opens its preview)
  const looksImportable = /^(https?:\/\/|vless:\/\/|vmess:\/\/|trojan:\/\/|ss:\/\/|socks:\/\/|socks5:\/\/|wireguard:\/\/|wg:\/\/|tuic:\/\/|anytls:\/\/|hysteria2:\/\/|hy2:\/\/|irnetfree:\/\/routing\/)/im.test(text.trim())
    || /[A-Za-z0-9+/=]{24,}/.test(text.trim())
    || (/^\s*\[interface\]/im.test(text) && /^\s*\[peer\]/im.test(text))
    || (looksLikeJsonText(text) && text.includes('"outbounds"'));   // an Xray / sing-box config
  if (!looksImportable) return;
  e.preventDefault();
  toast(t('t.pasteDetected'));
  smartImport(text.trim());
});

/*
 * A link opened with the app (src/main/deepLink.js). Anyone can make a browser
 * open one, so each is asked about first, and it never connects. A routing share
 * link has its own preview, which is that question.
 */
async function offerDeepLink(link) {
  if (link.kind === 'routing') return openRoutingImport(link.text);
  const what = link.kind === 'sub' ? link.host : [link.scheme, link.name].filter(Boolean).join(' — ');
  if (!window.confirm(t(link.kind === 'sub' ? 'link.confirmSub' : 'link.confirmConfig').replace('{what}', () => what))) return;
  showView(link.kind === 'sub' ? 'subs' : 'servers');
  await smartImport(link.text, link.kind === 'sub' ? link.name : '');
}
async function takeDeepLinks() {
  if (!window.api.takeDeepLinks) return;
  for (const link of (await window.api.takeDeepLinks()) || []) await offerDeepLink(link);
}

async function deleteServer(id) {
  const index = state.servers.findIndex(s => s.id === id);
  const undo = { record: state.servers[index], index, pings: state.pings[id], selected: state.selectedServerId === id,
    hops: state.chains.map(c => [c.id, (c.members || []).indexOf(id)]).filter(([, at]) => at !== -1) };
  state.servers = await window.api.deleteServer(id);
  delete state.pings[id];
  // the picker falls back to the live connection, the last one made, then the first server (keepSelectionValid)
  if (state.selectedServerId === id) state.selectedServerId = null;
  // prune the deleted server from any named chains
  const inAnyChain = state.chains.some(c => (c.members || []).includes(id));
  if (inAnyChain) {
    state.chains = state.chains.map(c => ({ ...c, members: (c.members || []).filter(x => x !== id) }));
    await window.api.setChains(state.chains);
  }
  renderServers(); renderAdvanced();
  renderPicker();
  renderChains();
  renderPool();
  if (undo.record && window.api.restoreServer) {
    toastAction(t('t.serverDeleted').replace('{name}', () => undo.record.name), t('btn.undo'), () => undoDeleteServer(undo), 'ok');
  }
}

/** The server back where it stood, in the chains it was in, and selected if it was. */
async function undoDeleteServer({ record, index, pings, selected, hops }) {
  // its subscription went in those seconds: it comes back as a config of its own, not one no refresh would ever reach
  const orphan = record.subId && !(state.subscriptions || []).some(s => s.id === record.subId);
  state.servers = await window.api.restoreServer(orphan ? Object.assign({}, record, { subId: undefined }) : record, index);
  if (pings) state.pings[record.id] = pings;
  if (hops.length) {
    state.chains = state.chains.map((c) => {
      const hop = hops.find(([id]) => id === c.id);
      if (!hop || (c.members || []).includes(record.id)) return c;
      const members = (c.members || []).slice();
      members.splice(Math.min(hop[1], members.length), 0, record.id);
      return { ...c, members };
    });
    await window.api.setChains(state.chains);
  }
  if (selected) state.selectedServerId = record.id;
  renderServers(); renderAdvanced();
  renderPicker();
  renderChains();
  renderPool();
}

$('#btnClearServers').onclick = async () => {
  if (!state.servers.length) return;
  if (!window.confirm(t('confirm.clearServers').replace('{n}', () => state.servers.length))) return;
  state.servers = await window.api.clearServers();
  state.pings = {};
  state.selectedServerId = null;
  state.chains = state.chains.map(c => ({ ...c, members: [] }));
  await window.api.setChains(state.chains);
  renderServers();
  renderPicker();
  renderChains();
  renderPool();
  renderAdvanced();   // every target is gone: the rules and the flow tree say so
  toast(t('t.allServersDeleted'));
};

/* ----------------------------- ping ----------------------------- */
// A config's TCP ping can be open even when the config is dead; the REAL delay
// actually dials through the config (a throwaway xray) and times a request — so
// a real-delay number is proof the config truly works. We measure & show BOTH
// everywhere (server cards, picker rows, chain cards).
function setPingPending(id) {
  pingBusy.set(String(id), new Set(['tcp', 'real', 'upload']));
  paintPingsSoon(id);
}

// Mark ONLY the cell of the phase currently being measured, so it's obvious
// whether the download (⏱/↓) or the upload (↑) test is running right now.
function setPhasePending(id, attr) {
  const kind = { 'data-ping': 'tcp', 'data-ping-real': 'real', 'data-ping-up': 'upload' }[attr];
  if (!kind) return;
  const key = String(id);
  if (!pingBusy.has(key)) pingBusy.set(key, new Set());
  pingBusy.get(key).add(kind);
  paintPingsSoon(id);
}

/** Ping ONE target: TCP, then real DOWNLOAD delay, then UPLOAD delay. */
async function pingServer(id) {
  setPingPending(id);
  const tcp = await window.api.pingTcp(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp });
  applyPingDisplays(id);
  setPhasePending(id, 'data-ping-real');           // ← testing download now
  const real = await window.api.pingReal(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  setPhasePending(id, 'data-ping-up');             // ← testing upload now
  const upload = await window.api.pingUpload(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { upload });
  applyPingDisplays(id);
  if (id === state.selectedServerId) renderPicker();
  return { tcp, real, upload };
}

async function pingTcpOnly(id) {
  const tcp = await window.api.pingTcp(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp });
  applyPingDisplays(id);
  return tcp;
}
async function pingRealOnly(id) {
  const real = await window.api.pingReal(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  return real;
}

/** Ping many: TCP for all in parallel, then real delay for all through ONE
 * throwaway core per engine (see ping:realMany). Falls back to one core per
 * target when the backend is older than this renderer. */
async function pingMany(ids) {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return;
  toast(t('t.pingingAll'));
  ids.forEach(setPingPending);
  await Promise.all(ids.map(pingTcpOnly));
  ids.forEach((id) => setPhasePending(id, 'data-ping-real'));
  if (window.api.pingRealMany) {
    const res = await window.api.pingRealMany(ids);
    for (const id of ids) {
      state.pings[id] = Object.assign(state.pings[id] || {}, { real: (res && res[id]) || { ok: false, error: 'no result' } });
      pingAt[id] = Date.now();
      applyPingDisplays(id);
    }
  } else {
    for (const id of ids) await pingRealOnly(id);
  }
  renderPicker();
  // the list moves once, when the results are all in: not under the pointer while they arrive
  if (state.sortByPing) { rememberPingOrder(); renderServers(); }
  toast(t('t.testDone'), 'ok');
}

$('#btnPingAll').onclick = () => pingMany(state.servers.map(s => s.id));
function paintSortToggle() { $('#btnSortPing').setAttribute('aria-pressed', String(state.sortByPing)); }
$('#btnSortPing').onclick = () => {
  state.sortByPing = !state.sortByPing;
  try { localStorage.setItem('irnf.srvSort', state.sortByPing ? 'ping' : 'list'); } catch { /* only costs the choice */ }
  paintSortToggle();
  rememberPingOrder();
  renderServers();
};
$('#btnClearUsage').onclick = () => clearUsageFor(null);

/* quick ping (home) — fills the TCP ping + Real delay cards for one target */
async function quickPing(id) {
  if (!id || id === ADV_ID || id === POOL_ID || String(id).startsWith(ADV_ID + ':')) return;
  $('#statTcp').textContent = '...';
  $('#statReal').textContent = '...';
  const tcp = await window.api.pingTcp(id);
  $('#statTcp').textContent = tcp.ok ? tcp.ms + 'ms' : (tcp.na ? '—' : t('t.error'));
  const real = await window.api.pingReal(id);
  $('#statReal').textContent = real.ok ? real.ms + 'ms' : t('t.error');
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp, real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  renderPicker();
}
$('#btnQuickPing').onclick = () => {
  const id = state.selectedServerId;
  if (!id) return toast(t('t.noServerSel'), 'err');
  quickPing(id);
};

/* IP check + geo description. `retries` re-tries on failure because a freshly
   connected proxy/chain may need a moment before traffic flows. */
async function checkIp(retries = 0, quiet = false) {
  $('#statIp').textContent = '...';
  let info = { ok: false };
  for (let i = 0; i <= retries; i++) {
    info = await window.api.checkIp(state.connected);
    if (info.ok) break;
    if (i < retries) await new Promise(r => setTimeout(r, 1300));
  }
  if (info.ok) {
    const flag = flagEmoji(info.countryCode);
    $('#statIp').textContent = `${flag} ${info.ip}`;
    showGeo(info);
    if (!quiet) toast(`IP: ${info.ip} — ${info.country || ''} (${info.isp || ''})`, 'ok');
  } else {
    $('#statIp').textContent = t('t.error');
    hideGeo();
    if (!quiet) toast(t('t.ipFailed') + ': ' + (info.error || ''), 'err');
  }
  return info;
}
$('#btnDiagnostics').onclick = () => window.IRNFDiagnostics.open();
$('#btnCheckIp').onclick = () => checkIp(1);

function showGeo(info) {
  const box = $('#connGeo');
  const parts = [info.country, info.city, info.isp].filter(Boolean);
  $('#geoFlag').textContent = flagEmoji(info.countryCode);
  $('#geoText').textContent = parts.length ? parts.join(' • ') : t('geo.unknown');
  box.hidden = false;
}
function hideGeo() { $('#connGeo').hidden = true; }

/* ----------------------------- connect / disconnect ----------------------------- */
// The connect this window is waiting on, and the last one the user cancelled:
// a cancelled connect that then fails has failed because of the cancel, and
// is no error to show.
let connectSeq = 0;
let cancelledSeq = 0;

async function connect(id) {
  // A connect in flight (or a rebuild): every control that would start one is
  // its Cancel. It used to do nothing here, so a connect that hung — a dead
  // server, no network — could only be waited out.
  if (state.connecting) return cancelConnect();
  if (state.connected && state.activeServerId === id) return disconnect();
  // TUN wanted but not elevated (Windows): offer to relaunch as admin first.
  if (state.settings.tunMode && state.tunAvailable && !state.elevated && state.platform === 'win32') {
    if (await promptRelaunchAdmin()) return;
  }
  // SNI spoof on this config (its extension installed): the forged packet needs the same rights as TUN —
  // asked the same way; refused by the back end (sniSpoof.sniSpoofError 'admin') when declined
  if (serverSpoofsSni(id) && !state.elevated && state.platform === 'win32') {
    if (await promptRelaunchAdmin('sniSpoof.relaunchConfirm')) return;
  }
  // the user's own connect starts the round of "try the next config" over; that button's goes on with it
  if (state.nextRun) state.nextRun = false; else state.triedIds = new Set();
  state.failedId = null;
  selectServer(id);
  const seq = ++connectSeq;
  state.connecting = true;
  setConnUI('connecting', id);
  try {
    await window.api.connect(id);
  } catch (e) {
    if (seq <= cancelledSeq) return;   // the 'disconnected' the Cancel brought is the last word
    state.connecting = false;
    state.failedId = id;
    setConnUI('error');
    toast(t('t.connectFailed') + ': ' + e.message, 'err');
    // the official core refused a plaintext config and the fork is not installed
    if (/Xray-PattN/.test(e.message) && !(state.assets && state.assets['xray-pattn'])) openFilesModal(['xray-pattn']);
    // a spoofing config (or a TUIC / AnyTLS one) and sing-box is not installed: the dialog that downloads it
    else if (/sing-box/.test(e.message) && !(state.assets && state.assets['sing-box'])) openFilesModal(['sing-box']);
  }
}

/**
 * Does connecting `id` spoof the SNI (src/main/sniSpoof.js): a single server
 * (not a group, chain or pool) with the switch on and a name, and the
 * extension installed? The back end decides the same way; this only knows to
 * ask for the rights first.
 */
function serverSpoofsSni(id) {
  const M = window.IRNF_MODULES;
  if (!M || !M.isOn(state.settings, 'sniSpoof')) return false;
  const s = (state.servers || []).find((x) => x && x.id === id);
  if (!s || s.sniSpoof !== true) return false;
  return [].concat(s.sniSpoofNames || []).some((n) => String(n || '').trim());
}

/**
 * The SNI spoof extension just installed: it runs on sing-box 1.14 or newer
 * alone — missing, the Required files dialog opens on sing-box; older, the
 * version picker's dialog with the version said (both download the suggested
 * one). `before`: the extensions installed before this change.
 */
function afterSniSpoofInstalled(before, modules) {
  if (!modules || modules.sniSpoof !== true || (before && before.sniSpoof === true)) return;
  const have = !!(state.assets && state.assets['sing-box']);
  const v = (state.coreVersions || {})['sing-box'] || '';
  if (!have) { toast(t('sniSpoof.needSingbox'), 'warn'); openFilesModal(['sing-box']); return; }
  if (v && !singboxSpoofsVersion(v)) { toast(t('sniSpoof.oldSingbox').replace('{v}', v), 'warn'); openFilesModal(['sing-box']); }
}
/** Does a sing-box of this version have tls.spoof (1.14.0 and newer — src/main/sniSpoof.js singboxSpoofs)? */
function singboxSpoofsVersion(v) {
  const m = /(\d+)\.(\d+)\.\d+/.exec(String(v || ''));
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 14));
}

async function disconnect() {
  try { await window.api.disconnect(); } catch (e) { toast(e.message, 'err'); }
}

/**
 * Stop the connect in flight. It is a disconnect: main's (or the service's)
 * disconnect overtakes the connect, which gives way at its next step and
 * undoes whatever it started after the teardown, and the 'disconnected' status
 * brings every window — and every browser on the router — back.
 */
function cancelConnect() {
  cancelledSeq = connectSeq;
  $('#connState').textContent = t('state.cancelling');
  return disconnect();
}

$('#powerBtn').onclick = () => {
  if (state.connecting) return cancelConnect();
  if (state.connected) return disconnect();
  const id = state.selectedServerId || state.activeServerId || (state.servers[0] && state.servers[0].id);
  if (!id) return toast(t('t.addServerFirst'), 'err');
  connect(id);
};

/**
 * Which server to try after `id` failed: of the same subscription first, then
 * the others, each the fastest measured, then untested in list order from where
 * `id` stands, and those that failed their test last. Never one of `tried`. null
 * when `id` is no plain server (a chain, a routing profile) or nothing is left.
 */
function nextConfigAfter(id, tried, servers, pings) {
  const at = servers.findIndex(s => s.id === id);
  if (at === -1) return null;
  const sub = servers[at].subId || null;
  const ordered = servers.slice(at + 1).concat(servers.slice(0, at)).filter(s => !tried.has(s.id));
  const scored = ordered.map((s, i) => ({ s, i, other: (s.subId || null) === sub ? 0 : 1, r: pingRank(pings[s.id]) }));
  scored.sort((a, b) => a.other - b.other || a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.i - b.i);
  return scored.length ? scored[0].s : null;
}

/** The button under a connect that failed: while that server is still the selected one, and something is left to try. */
function renderTryNext() {
  const btn = $('#btnTryNext');
  if (!btn) return;
  const id = state.failedId;
  const next = id && !state.connecting && !state.connected && state.selectedServerId === id
    ? nextConfigAfter(id, state.triedIds, state.servers, state.pings) : null;
  btn.hidden = !next;
  if (!next) return;
  btn.textContent = t('conn.tryNext').replace('{name}', () => next.name);
  btn.dataset.next = next.id;
}
$('#btnTryNext').onclick = () => {
  const from = state.failedId, next = $('#btnTryNext').dataset.next;
  if (!from || !next) return;
  state.triedIds.add(from);
  state.nextRun = true;
  connect(next);
};

function refreshConnLabels() {
  setConnUI(state.connected ? 'connected' : (state.connecting ? 'connecting' : 'disconnected'),
    state.activeServerId || state.selectedServerId);
}

function setConnUI(stateStr, id) {
  const power = $('#powerBtn');
  const pill = $('#connPill');
  const pillText = $('#connPillText');
  const cs = $('#connState');
  const srv = $('#connServer');

  power.classList.remove('connecting', 'connected');
  pill.classList.remove('on');

  const effId = id || state.activeServerId || state.selectedServerId;
  const effChain = chainById(effId);
  if (effChain) {
    const names = chainMembers(effChain).map(s => (s.protocol === 'group' ? '⧉ ' : '') + s.name);
    srv.textContent = '⛓ ' + effChain.name + (names.length ? ' (' + names.join(' ' + flowArrow() + ' ') + ')' : '');
  } else if (effId === ADV_ID || String(effId).startsWith(ADV_ID + ':')) {
    srv.textContent = '🧭 ' + advSelName(effId);
  } else if (effId === POOL_ID) {
    const list = poolEnabledValid();
    srv.textContent = '🧩 ' + t('picker.pool') + ' — ' +
      (list.map(e => `${e.name}:${e.socksPort}`).join(' · ') || '—');
  } else if ((state.groups || []).some(g => g && g.id === effId)) {
    // a group (v1.27): its name, how many of its configs are here and how it spreads the connections
    srv.textContent = grpConnText(effId);
  } else {
    const server = state.servers.find(s => s.id === effId);
    srv.textContent = server ? `${server.name} — ${server.address}:${server.port}` : t('conn.noServer');
  }

  // which of the two Xray cores (or sing-box) the live tunnel actually runs on —
  // the backend may have fallen back to the fork for a plaintext config
  if (stateStr === 'connected' && state.activeEngine) {
    srv.textContent += ` · ${t('conn.engine')}: ${state.activeEngine === 'xray-pattn' ? t('engine.pattn') : state.activeEngine === 'sing-box' ? 'sing-box' : t('engine.official')}`;
  }

  if (stateStr === 'connecting') {
    power.classList.add('connecting');
    cs.textContent = t('state.connecting');
    pillText.textContent = t('pill.connecting');
  } else if (stateStr === 'connected') {
    power.classList.add('connected');
    cs.textContent = t('state.connected');
    pill.classList.add('on');
    pillText.textContent = t('pill.connected');
  } else if (stateStr === 'error') {
    cs.textContent = t('state.error');
    pillText.textContent = t('pill.error');
  } else {
    cs.textContent = t('state.disconnected');
    pillText.textContent = t('pill.disconnected');
  }

  // tint the titlebar + logo badge by connection state
  const tb = $('#titlebar');
  if (tb) {
    tb.classList.toggle('conn-on', stateStr === 'connected');
    tb.classList.toggle('conn-wait', stateStr === 'connecting');
    tb.classList.toggle('conn-off', stateStr !== 'connected' && stateStr !== 'connecting');
  }
  // Reconnect only makes sense over a live tunnel — there is nothing to
  // rebuild otherwise, and the IPC would refuse it anyway.
  const rc = $('#btnReconnect');
  if (rc) rc.hidden = stateStr !== 'connected';
  const tbState = $('#tbState');
  if (tbState) {
    tbState.textContent = stateStr === 'connected' ? t('tb.online')
      : stateStr === 'connecting' ? t('tb.wait') : t('tb.offline');
  }
  startUptime(stateStr === 'connected');
  renderTrafficPath(stateStr);
  renderInspector();
  renderTryNext();
  renderConnIssues(stateStr);
  refreshConnectControls();
}

/**
 * While a connect is in flight every control that would start one says what it
 * does now: Cancel (see connect()). The power button's tooltip and accessible
 * name, the ▶ of each server and chain, the pool's connect button and the
 * picker's Auto row — rewritten where they exist; the ones built later ask
 * connectGlyph() themselves.
 */
function refreshConnectControls() {
  const busy = !!state.connecting;
  const hint = t(busy ? 'power.cancelHint' : state.connected ? 'power.disconnect' : 'power.connect');
  const power = $('#powerBtn');
  power.title = hint;
  power.setAttribute('aria-label', hint);
  $$('.connect-srv, .ch-connect').forEach((b) => connectGlyph(b));
  refreshRpStart();
  const pool = $('#btnPoolConnect');
  if (pool) pool.textContent = t(busy ? 'power.cancel' : 'pool.connect');
  const auto = $('#pickerMenu .picker-auto .pi-name');
  if (auto) auto.textContent = t(busy ? 'power.cancelHint' : 'picker.auto');
}

/** A ▶ button: play while idle, stop (the connect's Cancel) while one is in flight. */
function connectGlyph(btn) {
  const busy = !!state.connecting;
  btn.textContent = busy ? '■' : '▶';
  btn.title = t(busy ? 'power.cancel' : 'power.connect');
  btn.setAttribute('aria-label', btn.title);
  return btn;
}

/* ------------------------- title-bar uptime clock ------------------------- */

/**
 * How long the tunnel has been up. One setInterval that only formats a number
 * — it starts when the tunnel comes up and is cleared the moment it goes down,
 * so a disconnected app has no timer running at all.
 */
let uptimeTimer = null;
let uptimeFrom = 0;
/** `from`: when the service says the tunnel came up (a snapshot) — else now. */
function startUptime(on, from) {
  const el = $('#tbUptime');
  const meta = $('#connMeta');
  if (!on) {
    if (uptimeTimer) { clearInterval(uptimeTimer); uptimeTimer = null; }
    uptimeFrom = 0;
    if (el) el.textContent = '';
    if (meta) meta.textContent = state.xrayVersion ? 'core ' + state.xrayVersion : '';
    return;
  }
  if (uptimeTimer) {                    // already counting this connection
    if (from) uptimeFrom = from;        // …but the service knows better when it came up
    return;
  }
  uptimeFrom = from || Date.now();
  const tick = () => {
    const s = Math.max(0, Math.floor((Date.now() - uptimeFrom) / 1000));
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    const clock = `${hh}:${mm}:${ss}`;
    if (el) el.textContent = clock;
    if (meta) meta.textContent = (state.xrayVersion ? 'core ' + state.xrayVersion + '\n' : '') + 'uptime ' + clock;
  };
  tick();
  uptimeTimer = setInterval(tick, 1000);
}

/* ---------------------- the connection as one fact (snapshot) ---------------------- */

/**
 * What the service says the connection IS — app:init.conn on every page load
 * and the first event of every events (re)connect (web-api.js). Applied
 * idempotently: no toast, no log line, the uptime from the service's `since`.
 * A phone that reloads a background tab used to see "disconnected" while the
 * tunnel was up, with no event ever coming to correct it (v1.16 S1).
 */
function applyConnSnapshot(conn) {
  if (!conn || !conn.state) return;
  const id = conn.serverId || null;
  state.wasReconnecting = false;
  if (conn.state === 'connected') {
    state.connected = true;
    state.connecting = false;
    state.activeServerId = id;
    state.activeEngine = conn.engine || '';
    state.routeIssue = conn.routeNotice || null;
    setConnUI('connected', id);
    startUptime(true, conn.since || null);
  } else if (conn.state === 'connecting') {
    state.connected = false;
    state.connecting = true;
    setConnUI('connecting', id || state.activeServerId);
  } else if (conn.state === 'reconnecting' || conn.state === 'waiting') {
    state.connected = false;
    state.connecting = true;
    state.wasReconnecting = conn.state === 'reconnecting';
    state.reconnectReason = conn.reason || '';
    setConnUI('connecting', id || state.activeServerId);
    $('#connState').textContent = attemptText(conn.state, conn.attempt);
  } else if (conn.state === 'error') {
    state.connected = false;
    state.connecting = false;
    state.activeServerId = null;
    state.activeEngine = '';
    setConnUI('error');
    showErrorReason(conn.reason);
  } else {
    state.connected = false;
    state.connecting = false;
    state.activeServerId = null;
    state.activeEngine = '';
    setConnUI('disconnected');
  }
  applyKillSwitchState(conn.killSwitch);
  // the live card says so in place: a phone whose events stream comes back
  // (a snapshot each time) used to rebuild both lists, 23,500 elements at 500 servers
  refreshActive();
  renderPicker();
}

/**
 * The router's error state with its reason, as LuCI's badge says it
 * ("Error: …"): a connect the router made on its own (at boot, in a
 * recovery) that the core refused — a finalmask server with no Xray-PattN —
 * has no click waiting for a toast, and a bare "Error" said nothing.
 */
function showErrorReason(reason) {
  if (state.flavor === 'openwrt' && reason) $('#connState').textContent = t('state.error') + ': ' + reason;
}

/* ------------- what the connection did not do, and what this PC does to it (v1.16.3) ------------- */

/**
 * The lines Home keeps under the connection state while it is up: failures of
 * THIS connection that were only ever a log line — TUN was asked for and the
 * tunnel did not come up (the connect went on proxy-only), or the tunnel came
 * up and the leak guard did not (the adapters kept their own resolvers, so
 * names can leave outside it). A guardError with no tunnel is the proxy mode's
 * UDP block, not the guard: not said here.
 */
function connIssuesFrom(d) {
  const out = [];
  if (!d) return out;
  if (d.tunError) out.push({ id: 'proxyOnly', reason: String(d.tunError) });
  if (d.tun && d.guardError) out.push({ id: 'guardFailed', reason: String(d.guardError) });
  return out;
}

/**
 * A notice in the user's language: 'notice.<id>' with each {field} filled in
 * from the notice, literally. A field main cannot say in the user's language —
 * a record's group "added by hand" — comes as { t: <i18n key> } and is this
 * window's own string.
 */
function noticeText(n) {
  if (!n || !n.id) return '';
  return t('notice.' + n.id).replace(/\{(\w+)\}/g, (m, k) => {
    const v = n[k];
    if (v == null) return m;
    if (typeof v === 'object') return typeof v.t === 'string' ? t(v.t) : m;
    return String(v);
  });
}

/** Those lines: shown while connected, gone with the connection; repainted by setConnUI (a language switch too). */
function renderConnIssues(stateStr) {
  const box = $('#connIssues');
  if (!box) return;
  const list = stateStr === 'connected' ? [...(state.connIssues || []), ...(state.routeIssue ? [state.routeIssue] : [])] : [];
  box.textContent = '';
  for (const n of list) {
    const line = document.createElement('div');
    line.className = 'conn-issue';
    line.textContent = noticeText(n);
    box.appendChild(line);
  }
  box.hidden = !list.length;
}

/**
 * What a 'connected' status says in toasts, in order: the failures above (the
 * tunError toast, now saying what it means), the missing geo files as before,
 * then what main found (Windows only: a WireGuard identity stored twice, a LAN
 * that holds what a routed tunnel needs, managed DNS off for a corporate
 * resolver), each with what to do. A recovery that finds the same thing again
 * never repeats it. This PC's findings come back with the next connection (its
 * network may have changed); a WireGuard identity stored twice is a fact about
 * the store, the same on every connect — said once per run.
 */
function connectToasts(d) {
  const out = connIssuesFrom(d).map(n => ({ msg: noticeText(n), kind: 'err', ms: 9000 }));
  if (d && d.geoWarn) out.push({ msg: d.geoWarn, kind: 'warn', ms: 2600 });
  if (!state.noticesToasted) state.noticesToasted = new Set();
  if (!state.noticesOnce) state.noticesOnce = new Set();
  const listed = new Set();
  for (const n of (d && Array.isArray(d.notices)) ? d.notices : []) {
    if (!n || !n.id) continue;
    const key = JSON.stringify(n);
    // wgSharedKey / wgSharedAddress and their …Sub forms (the twin in a subscription): the store's, once per run
    const said = /^wgShared(Key|Address)(Sub)?$/.test(n.id) ? state.noticesOnce : state.noticesToasted;
    if (said.has(key) || listed.has(key)) continue;
    listed.add(key);
    // said once it is on screen: a series cut short (the connection went) leaves it to the next connection
    out.push({ msg: noticeText(n), kind: 'warn', ms: 12000, shown: () => said.add(key) });
  }
  return out;
}

/**
 * Toasts one after another: there is one toast element, and a second toast()
 * replaces the first unread. One series at a time — a new one ends the last,
 * and so does the connection going (cancelToastSeries); an item's `shown` runs
 * once it is actually on screen.
 */
function toastSeries(items) {
  cancelToastSeries();
  const list = (items || []).filter(i => i && i.msg);
  const next = () => {
    toastSeries._t = null;
    const it = list.shift();
    if (!it) return;
    toast(it.msg, it.kind, it.ms);
    if (typeof it.shown === 'function') it.shown();
    if (list.length) toastSeries._t = setTimeout(next, it.ms + 300);
  };
  next();
}

/** The rest of a series, not shown yet, goes with its connection (a disconnect, a switch, a rebuild). */
function cancelToastSeries() {
  clearTimeout(toastSeries._t);
  toastSeries._t = null;
}

/* ------------- Windows: the logon task starts another copy (v1.16.3, L1) ------------- */

/**
 * Asked once the window has loaded — main only READS the task: a logon task
 * that starts ANOTHER copy of the app (an old build from before the v1.14 DNS
 * fix, a portable that was moved) gets a banner whose button points it at this
 * one. Silent everywhere else: off Windows, on the router's page (its web api
 * has no such call), and where the task is this copy, absent or unreadable.
 */
async function checkAutostart() {
  if (state.platform !== 'win32' || !window.api.autostartCheck) return;
  let r = null;
  try { r = await window.api.autostartCheck(); } catch { return; }
  state.autostartStale = (r && r.stale) ? { task: r.taskExe, current: r.currentExe } : null;
  renderAutostartBanner();
}

function renderAutostartBanner() {
  const banner = $('#autostartBanner');
  if (!banner) return;
  const s = state.autostartStale;
  banner.hidden = !s;
  if (s) $('#autostartBannerText').textContent = noticeText(Object.assign({ id: 'autostartStale' }, s));
}

/** The banner's button — the one write of this check, and only on this click. */
async function repointAutostart() {
  let r = null;
  try { r = await window.api.autostartRepoint(); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
  if (r && r.ok) {
    state.autostartStale = null;
    renderAutostartBanner();
    toast(t('notice.autostartFixed'), 'ok');
  } else {
    toast(noticeText({ id: 'autostartFixFailed', error: (r && r.error) || '' }), 'err', 8000);
  }
}

/** "Reconnecting… (attempt n)" / "Waiting for internet… (attempt n)" — the router's two in-between states. */
function attemptText(kind, n) {
  return t(kind === 'waiting' ? 'state.waiting' : 'state.reconnectingN').replace('{n}', String(n || 1));
}

/**
 * The router's kill switch, from a snapshot or a killswitch event:
 * {enabled, armed, blocking} — the banner shows while it blocks the LAN
 * (the tunnel is down and the VPN is meant to be on; "Turn the VPN off" =
 * disconnect, which disarms it).
 */
function applyKillSwitchState(ks) {
  if (!ks || typeof ks !== 'object' || state.flavor !== 'openwrt') return;
  state.killSwitch = ks;
  state.killEngaged = !!ks.blocking;
  const banner = $('#killBanner');
  if (banner) banner.hidden = !ks.blocking;
  if (typeof updateKillStatus === 'function') updateKillStatus();
}

/* status events from main */
// The recovery reasons main.js and the router call a drop (DROP_REASONS there) rather than
// the network moving: the window says which of the two it was.
const DROP_REASONS = ['core-exited', 'tunnel-exited', 'reload-failed', 'gateway-failed', 'tunnel-stalled'];
function reconnectingKey() {
  return DROP_REASONS.includes(state.reconnectReason) ? 'state.reconnectingDrop' : 'state.reconnecting';
}
/** What a give-up says: a cancelled shutdown, a drop, or the network moving. */
function failedKey(reason) {
  if (reason === 'shutdown-cancelled') return 'net.shutdownCancelled';
  if (reason === 'shutdown-cancelled-partial') return 'net.shutdownCancelledPartial';
  if (reason === 'verify-failed') return 'net.verifyFailed';   // rebuilt, and the way out does not answer (main.js hardReconnect)
  return DROP_REASONS.includes(reason) ? 'net.dropFailed' : 'net.failed';
}
if (window.api.onRouteHealth) window.api.onRouteHealth((d) => {
  state.routeIssue = (state.connected && d && d.notice) || null;
  renderConnIssues(state.connected ? 'connected' : '');
  if (state.routeIssue) toast(noticeText(state.routeIssue), 'warn', 12000);
});
window.api.onStatus((d) => {
  // "Give my internet back" belongs to a give-up with the guard held, and to
  // nothing after it: a reconnect that came back (or is being built) owns the
  // guard again, and its button would put every adapter on the ISP's resolvers
  // under a live tunnel. A failed teardown is no new state: it leaves it be.
  const gb = $('#guardBanner');
  // …and not beside the kill banner: a block kept after a failed reconnect has
  // its own Retry and Unblock, and its Unblock (a disconnect) gives the resolvers back too.
  if (gb && d.state !== 'cleanup-failed') gb.hidden = !(d.state === 'reconnect-failed' && d.guardHeld) || !!state.killEngaged;
  // the last connection's toasts not shown yet go with it ('connected' starts its own series)
  if (d.state !== 'connected' && d.state !== 'cleanup-failed') cancelToastSeries();
  if (d.state === 'connected') {
    state.connected = true;
    state.connecting = false;
    state.failedId = null;
    state.triedIds = new Set();
    state.activeServerId = d.serverId;
    state.lastServerId = d.serverId;   // main's lastServerId moved with it
    state.lan = d.lan || null;
    // a fresh connect is built from the current settings — nothing is stale
    setPending(d.pendingReconnect || []);
    state.activeEngine = d.engine || '';
    // what this connection did not do stays under the state while it is up (setConnUI paints it)
    state.connIssues = connIssuesFrom(d);
    state.routeIssue = null;
    setConnUI('connected', d.serverId);
    // only say "reconnected" when we actually were recovering from a network change
    if (state.wasReconnecting) { toast(t('net.reconnected'), 'ok'); state.wasReconnecting = false; }
    setModeWidget();
    updateLanInfo();
    refreshActive();
    renderPicker();
    if (d.tunError) {
      updateAdminBtn(true);
    } else if (state.settings.tunMode && d.tun) {
      updateAdminBtn(false);
    }
    // proxy only / the leak guard, the geo files, main's notices about this PC — one after another
    toastSeries(connectToasts(d));
    setTimeout(() => checkIp(3, true), 1200);
    // auto-measure TCP ping + real delay for the active config so the home
    // cards show real numbers (real delay = proof the config actually works)
    // — not on a router: a test core beside the live one on every connect
    // (and every recovery) is memory a 512 MB box does not have (S6); the
    // ⚡ button still measures on request
    if (state.flavor !== 'openwrt') setTimeout(() => quickPing(d.serverId), 700);
  } else if (d.state === 'connecting') {
    state.connecting = true;
    setConnUI('connecting', d.serverId);
    // the rebuild reapplyConnection() runs is still part of the recovery — keep
    // saying so instead of flashing a bare "Connecting…"
    if (state.wasReconnecting) $('#connState').textContent = t(reconnectingKey());
  } else if (d.state === 'disconnected') {
    state.connected = false;
    state.connecting = false;
    state.wasReconnecting = false;   // no live tunnel left to recover
    state.lan = null;
    state.activeEngine = '';
    state.connIssues = [];
    state.noticesToasted = new Set();   // the next connection says its notices again
    setPending([]);          // nothing live to be out of sync with
    setConnUI('disconnected');
    $('#statIp').textContent = '—';
    hideGeo();
    resetTraffic();
    setModeWidget();
    updateLanInfo();
    refreshActive();
    renderPicker();
  } else if (d.state === 'reconnecting') {
    // the machine's network moved under the tunnel; main is rebuilding it
    // There is no tunnel right now — the rebuild tore it down. Leaving
    // `connected` true made the power button offer "disconnect" and the pill say
    // connected while the pill text said reconnecting; the two must agree.
    state.connected = false;
    state.connecting = true;
    state.wasReconnecting = true;
    state.reconnectReason = d.reason || '';
    setConnUI('connecting', d.serverId || state.activeServerId);
    // the router says which attempt this is, and keeps saying so through the
    // backoff (S4); the desktop keeps its own wording
    $('#connState').textContent = state.flavor === 'openwrt' && d.attempt ? attemptText('reconnecting', d.attempt) : t(reconnectingKey());
  } else if (d.state === 'waiting') {
    // the router's boot connect waiting for the WAN (B3): between its
    // retries, and during one — never "error" until it comes up
    state.connected = false;
    state.connecting = true;
    state.wasReconnecting = false;
    setConnUI('connecting', d.serverId || state.activeServerId);
    $('#connState').textContent = attemptText('waiting', d.attempt);
  } else if (d.state === 'reconnect-failed') {
    // every retry is spent — the user has to act
    state.connecting = false;
    state.wasReconnecting = false;
    // The guard was HELD across every attempt so the ISP never answered a
    // lookup, and it is still holding. Nothing leaks, but nothing resolves
    // either — say so and offer the way out (#guardBanner, shown above when
    // d.guardHeld), or a leak has been traded for a mystery.
    if (d.proxyUp) {
      // The tunnel itself came back and only TUN did not: xray is running and the
      // proxy ports work, so the red error state would be wrong. Stay connected
      // and say what is actually missing.
      state.connected = true;
      state.connIssues = [{ id: 'proxyOnly', reason: d.tunError || '—' }];
      setConnUI('connected', state.activeServerId);
      toast(t('net.tunFailed'), 'warn', 8000);
      if (d.tunError) appendLog('Reconnect gave up on TUN: ' + d.tunError, 'warn');
      updateAdminBtn(true);
    } else {
      state.connected = false;
      // what failed is the connection, which the picker may have moved on from: then there is nothing to offer
      state.failedId = d.serverId || state.activeServerId || state.selectedServerId;
      setConnUI('error');
      toast(t(failedKey(d.reason)), 'err', 8000);
    }
  } else if (d.state === 'cleanup-failed') {
    // The state IS the code; `d.error` carries it too, for a headless consumer.
    toast(t('net.cleanupFailed'), 'err');
  } else if (d.state === 'error') {
    // e.g. a settings reconnect whose new config the core rejected
    state.connected = false;
    state.connecting = false;
    state.failedId = d.serverId || state.activeServerId || state.selectedServerId;
    setConnUI('error');
    showErrorReason(d.message);
    renderPendingBanner();
    refreshActive();
    renderPicker();
  }
});

window.api.onXrayStatus((d) => {
  // `rebuilding`: the core died under a live connection and the service is
  // about to rebuild it — its "reconnecting" follows at once; painting
  // "disconnected" with a red toast here was the whole backoff's display (S4)
  if (d.state === 'stopped' && state.connected && !d.rebuilding) {
    state.connected = false;
    cancelToastSeries();
    setConnUI('disconnected');
    renderPendingBanner();
    refreshActive();
    renderPicker();
    toast(t('t.disconnected'), 'err');
  }
});

/* ----------------------------- saved data ----------------------------- */
/**
 * The store file holds every server, subscription and chain, so a read or write
 * failure is never just a log line — it is shown, and kept on screen long enough
 * to actually read. Main writes the details (including where the unreadable file
 * was preserved) to the log, which is why these point at the Logs page.
 */
function reportStoreError(d) {
  if (!d) return;
  if (d.kind === 'save') {
    appendLog('Could not write saved data to disk: ' + (d.reason || ''), 'error');
    return toast(t('store.saveFailed'), 'err', 9000);
  }
  // A load error happens before this window exists, so main's own log line was
  // emitted with nobody listening — write the details here instead, otherwise
  // the toast would point at a Logs page that never got them.
  appendLog('Saved data could not be read: ' + (d.reason || ''), 'error');
  if (d.backup) appendLog('The unreadable file was kept at: ' + d.backup, 'warn');
  if (d.recovered) appendLog('Recovered from the unsaved copy (store.json.tmp)', 'warn');
  toast(d.recovered ? t('store.recovered') : t('store.lost'), 'err', 12000);
}
window.api.onStoreError(reportStoreError);
// the headless server replays the connection as the first event of every
// events (re)connect; the desktop bridge has no such channel (app:init is enough there)
if (window.api.onConnSnapshot) window.api.onConnSnapshot(applyConnSnapshot);

/* ----------------------------- kill switch ----------------------------- */
window.api.onKillSwitch((d) => {
  const wasEngaged = state.killEngaged;
  state.killEngaged = !!(d && d.engaged);
  const banner = $('#killBanner');
  // A rebuild's own block (`pending`: main.js hardReconnect) lasts seconds and
  // lifts itself: no banner and no toast for it — only when it stays, after a failure.
  const pending = !!(d && d.pending);
  if (banner) banner.hidden = !state.killEngaged || pending;
  // the router's switch carries its whole state (armed, blocking): the status
  // line follows it, and the toast says what it blocks — the LAN
  if (d && d.router) {
    applyKillSwitchState(d);
    if (state.killEngaged && !wasEngaged) toast(t('kill.routerBlocked'), 'err');
    return;
  }
  // which block it is: one kept after a reconnect that failed (so nothing leaks), or the kill switch's own
  const text = $('#killBanner .kill-banner-text');
  const key = d && d.why === 'reconnect' ? 'kill.reconnectHold' : 'kill.blocked';
  if (text && state.killEngaged) { text.setAttribute('data-i18n', key); text.textContent = t(key); }
  const gb = $('#guardBanner');
  if (gb && state.killEngaged && !pending) gb.hidden = true;   // one way out on screen, not two (see onStatus)
  // on the way in only: a second drop under a switch already closed is not news
  if (state.killEngaged && !wasEngaged && !pending) toast(t('kill.blocked'), 'err');
});
$('#killDisarm').onclick = async () => {
  // full teardown so the machine returns to normal direct internet
  // (removes the firewall block AND any leftover TUN routes / system proxy)
  await window.api.disconnect();
  state.killEngaged = false;
  $('#killBanner').hidden = true;
  toast(t('kill.opened'), 'ok');
};
/**
 * Reconnect: the SAME leak-free rebuild the network-change recovery uses, so the
 * guard is held across the gap rather than released. Disconnecting and
 * connecting again would open exactly the window this exists to close.
 */
async function doReconnect() {
  const btn = $('#btnReconnect');
  if (btn) btn.disabled = true;
  toast(t('t.reconnecting'));
  try {
    const r = await window.api.reconnect();
    if (r && r.ok === false && r.error) toast(r.error, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}
$('#btnReconnect').onclick = doReconnect;

$('#guardRetry').onclick = async () => {
  $('#guardBanner').hidden = true;
  await doReconnect();
};
/**
 * The guard banner's "give my internet back". Deliberate: puts the adapters'
 * own resolvers back, and from here on the machine resolves through its ISP
 * again — which is why it takes an explicit click. Main refuses while a
 * connection uses the guard (`refused`): said in the user's language.
 */
async function giveInternetBack() {
  const r = await window.api.releaseGuard();
  $('#guardBanner').hidden = true;
  if (r && r.refused) return toast(t('guard.releaseRefused'), 'err');
  toast(r && r.ok === false ? (r.error || 'failed') : t('t.guardReleased'), r && r.ok === false ? 'err' : 'ok');
}
$('#guardRelease').onclick = giveInternetBack;

$('#killReconnect').onclick = async () => {
  // The hard reconnect, UNDER the block (main.js hardReconnect): a disconnect
  // first would lift it — the very gap it is holding shut. Only a host with
  // nothing to rebuild ("not connected") takes the old way below.
  let r = null;
  try { r = await window.api.reconnect(); } catch { r = null; }
  if (r && (r.ok || r.stale || r.error !== 'not connected')) {
    if (r.ok === false && r.error && !r.stale) toast(r.error, 'err');
    return;
  }
  const id = state.activeServerId || state.selectedServerId || (state.servers[0] && state.servers[0].id);
  await window.api.disconnect();
  state.killEngaged = false;
  $('#killBanner').hidden = true;
  if (id) connect(id);
};

/* ----------------------------- logs ----------------------------- */
const MAX_LOG_LINES = 500;
/*
 * Lines come in bursts (a connect writes dozens): each is queued and the queue
 * is written once per frame — one fragment, one trim, one scroll — where every
 * line used to force a layout, on a Logs page nobody was looking at too. The
 * box follows the newest line while it is shown and was at its end; someone
 * reading older lines is not pulled away (logFollow, kept by the box's scroll).
 */
const logQueue = [];
let logFrame = 0;
let logFollow = true;
function appendLog(text, level = 'log') {
  logQueue.push([text, level]);
  if (logQueue.length > MAX_LOG_LINES) logQueue.splice(0, logQueue.length - MAX_LOG_LINES);
  if (!logFrame) logFrame = requestAnimationFrame(flushLog);
}
function flushLog() {
  logFrame = 0;
  const box = $('#logBox');
  if (!box || !logQueue.length) return;
  const lines = document.createDocumentFragment();
  for (const [text, level] of logQueue.splice(0)) {
    const line = document.createElement('div');
    line.className = 'log-' + level;
    line.textContent = text;
    lines.appendChild(line);
  }
  box.appendChild(lines);
  for (let extra = box.childNodes.length - MAX_LOG_LINES; extra > 0; extra--) box.removeChild(box.firstChild);
  followLog();
}
/** The log on screen at its newest line — unless its reader scrolled up. */
function followLog() {
  const box = $('#logBox');
  if (!box || !logFollow || box.hidden || !$('#view-logs').classList.contains('active')) return;
  box.scrollTop = box.scrollHeight;
}
$('#logBox').addEventListener('scroll', () => {
  const box = $('#logBox');
  logFollow = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
});
/**
 * The tail of the same log, on the home screen. Four lines, no scrolling, no
 * second buffer — it mirrors what appendLog just wrote and drops the oldest.
 */
const HOME_LOG_LINES = 4;
function appendHomeLog(text, level) {
  const box = $('#homeLog');
  if (!box) return;
  const line = document.createElement('span');
  line.className = 'll';
  const lv = document.createElement('span');
  lv.className = 'lv' + (level === 'warn' || level === 'error' ? ' ' + level : '');
  lv.textContent = level + ' ';
  line.appendChild(lv);
  line.appendChild(document.createTextNode(text));
  box.appendChild(line);
  while (box.childNodes.length > HOME_LOG_LINES) box.removeChild(box.firstChild);
}

window.api.onLog((d) => {
  appendLog(d.line, d.level || 'log');
  appendHomeLog(d.line, d.level || 'log');
});
$('#btnClearLogs').onclick = () => { logQueue.length = 0; $('#logBox').innerHTML = ''; logFollow = true; };

/* ----------------------------- subscriptions ----------------------------- */
function renderSubs() {
  const list = $('#subList');
  list.innerHTML = '';
  $('#subEmpty').hidden = state.subscriptions.length > 0;

  for (const sub of state.subscriptions) {
    const card = document.createElement('div');
    card.className = 'sub-card';
    card.innerHTML = `
      <div class="sub-ico">🔗</div>
      <div class="sub-info">
        <div class="sub-name">${escapeHtml(sub.name)}</div>
        <div class="sub-url">${escapeHtml(sub.url)}</div>
        <div class="sub-meta">${escapeHtml(sub.serverCount || 0)} ${escapeHtml(t('sub.servers'))} • ${escapeHtml(t('sub.lastUpdate'))}: ${escapeHtml(timeAgo(sub.lastUpdated))}</div>
        ${subUsageHtml(sub)}
      </div>
      <div class="sub-actions">
        <label class="switch" data-i18n-title="autoupdate.title" title="${escapeHtml(t('autoupdate.title'))}">
          <input type="checkbox" class="sub-auto" ${sub.autoUpdate ? 'checked' : ''} /><span class="slider"></span>
        </label>
        <button class="icon-btn sub-refresh" title="${escapeHtml(t('srv.subRefresh'))}">⟳</button>
        <button class="icon-btn del-srv sub-del" title="${escapeHtml(t('sub.delete'))}">🗑</button>
      </div>`;

    card.querySelector('.sub-refresh').onclick = () => refreshSub(sub.id);
    card.querySelector('.sub-del').onclick = () => removeSub(sub.id);
    card.querySelector('.sub-auto').onchange = (e) => window.api.setSubAutoUpdate(sub.id, e.target.checked);
    list.appendChild(card);
  }
}

$('#btnSubAddOpen').onclick = () => { $('#subAddBox').hidden = !$('#subAddBox').hidden; };
$('#btnSubAddCancel').onclick = () => { $('#subAddBox').hidden = true; $('#subUrl').value = ''; $('#subName').value = ''; };

$('#btnSubAdd').onclick = async () => {
  const url = $('#subUrl').value.trim();
  if (!url) return toast(t('t.subUrl'), 'err');
  $('#subAddHint').textContent = t('t.fetching');
  try {
    const res = await window.api.addSub(url, $('#subName').value.trim());
    state.subscriptions = await window.api.listSubs();
    state.servers = res.servers;
    if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
    renderSubs(); renderServers(); renderPicker(); renderChains(); renderPool();
    $('#subUrl').value = ''; $('#subName').value = '';
    $('#subAddBox').hidden = true;
    $('#subAddHint').textContent = '';
    toast(`${t('t.subAdded')} — ${res.added} ${t('sub.servers')}`, 'ok');
  } catch (e) {
    $('#subAddHint').textContent = '';
    toast(t('t.failed') + ': ' + e.message, 'err');
  }
};

async function refreshSub(id) {
  toast(t('t.updating'));
  try {
    const res = await window.api.refreshSub(id);
    state.subscriptions = res.subs;
    takeRefreshedServers(res.servers);
    renderSubs(); renderServers(); renderPicker(); renderChains(); renderPool();
    toast(`${t('t.updated')} — ${res.added} ${t('sub.servers')}`, 'ok');
  } catch (e) {
    toast(t('t.failed') + ': ' + e.message, 'err');
  }
}

async function removeSub(id) {
  const sub = state.subscriptions.find(s => s.id === id);
  const question = t('confirm.removeSub').replace('{name}', () => (sub && sub.name) || '').replace('{n}', () => state.servers.filter(s => s.subId === id).length);
  if (!window.confirm(question)) return;
  const res = await window.api.removeSub(id);
  state.subscriptions = res.subs;
  state.servers = res.servers;
  renderSubs(); renderServers(); renderPicker(); renderChains(); renderPool();
  toast(t('t.subRemoved'));
}

$('#btnRefreshAll').onclick = async () => {
  if (!state.subscriptions.length) return toast(t('t.noSubs'), 'err');
  toast(t('t.updating'));
  const res = await window.api.refreshAllSubs();
  state.subscriptions = res.subs;
  takeRefreshedServers(res.servers);
  renderSubs(); renderServers(); renderPicker(); renderChains(); renderPool();
  const okCount = res.results.filter(r => r.ok).length;
  toast(`${okCount}/${res.results.length} ${t('t.updated')}`, 'ok');
};

$('#optAutoUpdate').onchange = () => saveSettings({ autoUpdateSubs: $('#optAutoUpdate').checked });
$('#autoInterval').onchange = () => {
  const v = Math.max(5, parseInt($('#autoInterval').value, 10) || 60);
  $('#autoInterval').value = v;
  saveSettings({ autoUpdateInterval: v });
};

window.api.onSubsUpdated((d) => {
  state.subscriptions = d.subs;
  takeRefreshedServers(d.servers);
  renderSubs(); renderServers(); renderPicker(); renderChains(); renderPool();
  // a refresh that dropped a server a routing profile uses: its rule and its tree say so
  if (Array.isArray(state.profiles)) renderAdvanced();
});

/* ----------------------------- live traffic stats ----------------------------- */
// Lifetime totals arrive every few seconds — the per-second figures ride the
// stats event, so this one does not need that resolution. Rewrite the spans
// that show them; the list itself is left standing (a rebuild every five
// seconds under a 200-server subscription reset the scroll and cost 1,400
// handler bindings for a number in a corner).
if (window.api.onUsage) {
  window.api.onUsage((d) => {
    state.usage = (d && d.totals) || {};
    applyUsageDisplays();
  });
}

window.api.onStats((s) => {
  $('#downSpeed').textContent = fmtSpeed(s.downSpeed);
  $('#upSpeed').textContent = fmtSpeed(s.upSpeed);
  pushHist(s.downSpeed, s.upSpeed);
  drawSpark();
  $('#downTotal').textContent = fmtBytes(s.totalDown);
  $('#upTotal').textContent = fmtBytes(s.totalUp);
  // session totals (cumulative since xray started for this connection)
  $('#sessDown').textContent = fmtBytes(s.totalDown);
  $('#sessUp').textContent = fmtBytes(s.totalUp);
  $('#sessSum').textContent = fmtBytes((Number(s.totalDown) || 0) + (Number(s.totalUp) || 0));
  // each internet's share and its period's bytes, while several carry the connection (multiWan.js)
  if (window.multiWanCard) window.multiWanCard.live(state.connected ? s.multiWan : null);
  // each user's rate and usage, and while the Users page is open a quiet read of who is online (lanUsers.js)
  if (window.lanUsersPage) window.lanUsersPage.tick(state.connected ? s.lanUsers : null);
  // the throughput caption floating over the path's first link. One textContent
  // write per second onto a node the path already built — the diagram itself is
  // never rebuilt here.
  const cap = $('#pathCapIn');
  if (cap) cap.textContent = `↓${fmtSpeed(s.downSpeed)}\n↑${fmtSpeed(s.upSpeed)}`;
  // and each hop's own figures, so the path answers "how much went through
  // THIS config" instead of showing one total for everything at once
  if (s.per) applyPathTraffic(s.per);
  // …and each branch of the routing page's flow tree, while its profile is the one up
  if (s.per) applyFlowTraffic(s.per);
  // a running group's members (v1.28, design §3): its card's rows, the flows' share bars and their box
  gmOnStats(s);
});

function resetTraffic() {
  $('#downSpeed').textContent = '0 B/s';
  $('#upSpeed').textContent = '0 B/s';
  $('#downTotal').textContent = '0 B';
  $('#upTotal').textContent = '0 B';
  $('#sessDown').textContent = '0 B';
  $('#sessUp').textContent = '0 B';
  $('#sessSum').textContent = '0 B';
  hist.down.length = 0; hist.up.length = 0; hist.time.length = 0;
  drawSpark();
}
function setModeWidget() {
  const card = $('#modeCard');
  if (state.flavor === 'openwrt') {
    // A router has one mode — the whole network through the tunnel — so the
    // card names it and never offers Proxy ("Proxy" there meant a LAN going
    // direct while the UI said connected). It is not a dead control either:
    // its tooltip is the gateway's own explanation and a click opens the one
    // router choice, which devices go direct (openModeModal).
    $('#modeIco').textContent = '🛡';
    $('#modeLabel').textContent = t('mode.router');
    $('#modeSub').textContent = t('mode.routerSub');
    if (card) card.title = t('gw.insHint');
    return;
  }
  // Reflect the CHOSEN mode (so users see/can change it before connecting).
  const wantTun = !!state.settings.tunMode;
  $('#modeIco').textContent = wantTun ? '🛡' : '⚡';
  $('#modeLabel').textContent = wantTun ? t('mode.tun') : t('mode.proxy');
  $('#modeSub').textContent = wantTun ? t('mode.tunSub') : t('mode.proxySub');
  if (card) card.title = t('mode.pick');
}

/* ----------------------------- connection-mode modal ----------------------------- */
function renderModeOptions() {
  const wantTun = !!state.settings.tunMode;
  $$('#modeModal .mode-option').forEach(opt => {
    const isTun = opt.dataset.mode === 'tun';
    opt.classList.toggle('active', isTun === wantTun);
    if (isTun) opt.classList.toggle('disabled', !state.tunAvailable);
  });
  const note = $('#modeNote');
  const fix = $('#modeGetFiles');
  if (!note) return;
  // TUN is the default now, so "the backend is missing" is the FIRST thing a
  // fresh install meets. Saying it in a grey line and connecting proxy-only is
  // how that became "it says connected but only the browser is tunnelled":
  // say it as a warning, and put the fix one click away.
  note.classList.toggle('bad', !state.tunAvailable);
  if (fix) fix.hidden = state.tunAvailable;
  if (!state.tunAvailable) note.textContent = t('tun.unavailable');
  else if (state.settings.tunMode && !state.elevated) note.textContent = t('tun.needAdmin');
  else note.textContent = '';
}
function openModeModal() {
  // one mode on a router, nothing to pick: the card opens the device list instead (setModeWidget)
  if (state.flavor === 'openwrt') { openSettingAt('#gwRow'); return; }
  renderModeOptions();
  $('#modeModal').hidden = false;
}
function closeModeModal() { $('#modeModal').hidden = true; }
$('#modeCard').onclick = openModeModal;
// straight to the place the missing backend is downloaded from
$('#modeGetFiles').onclick = () => {
  closeModeModal();
  showView('settings');
  const c = $('#compList');
  if (c) c.scrollIntoView({ block: 'center' });
};
$('#modeClose').onclick = closeModeModal;
$('#modeModal').onclick = (e) => { if (e.target === $('#modeModal')) closeModeModal(); };
$$('#modeModal .mode-option').forEach(opt => {
  opt.onclick = async () => {
    const wantTun = opt.dataset.mode === 'tun';
    if (wantTun && !state.tunAvailable) { toast(t('t.tunNeedFiles'), 'err'); return; }
    $('#optTun').checked = wantTun;
    // silent: the admin relaunch question comes first (it restarts the app), and
    // this modal has to close before the apply dialog opens on top of it
    await saveSettings({ tunMode: wantTun }, { silent: true });
    setModeWidget();
    updateTunStatus();
    renderModeOptions();
    toast(wantTun ? t('mode.tun') : t('mode.proxy'), 'ok');
    if (wantTun && state.tunAvailable && !state.elevated && state.platform === 'win32') {
      closeModeModal();
      if (await promptRelaunchAdmin()) return;
    }
    closeModeModal();
    if (state.pendingReconnect.length) await promptApplySettings();
  };
});

try { state.sortByPing = localStorage.getItem('irnf.srvSort') === 'ping'; } catch { /* the panel's order */ }
paintSortToggle();
// A link opened with the app waits in main until the page is up to ask about it.
init().then(() => {
  if (window.api.onDeepLink) window.api.onDeepLink(takeDeepLinks);
  return takeDeepLinks();
});

// The OS reconnected an adapter — nudge main to re-check the tunnel. This page
// is shared with the headless panel, where "online" means the OPERATOR'S laptop
// came back and says nothing about the server's network; service.js deliberately
// makes its net:online handler a no-op for that reason.
window.addEventListener('online', () => { try { window.api.netOnline(); } catch {} });
