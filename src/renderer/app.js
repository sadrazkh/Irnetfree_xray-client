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
  if (document.body?.dataset?.city === 'windows' && document.body.dataset.uiMode !== 'advanced') return;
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
  if (view !== 'home' && document.body.dataset.uiMode === 'mini') windowCity.expand();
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
  const desktopCity = !state.flavor && window.api.setMini && ['win32', 'darwin', 'linux'].includes(state.platform);
  if (window.api.cityArt && (desktopCity || data.cityAvailable === true)) {
    windowCity.install(!!desktopCity && state.platform === 'win32');
  }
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
  if (windowCity.enabled && state.connected) windowCity.schedule();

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
    // the official core refused a plaintext config and the fork is not installed — or the installed one is too old
    // for what the server asks of it ("Xray-PattN 26.11.30 does not know dialMode Decoy222 …", host/refusal.js):
    // the dialog downloads the suggested one
    // A Decoy222 refusal that names no version (the platform, a combination, a typo) is not one PattN fixes.
    const pattnVer = /Xray-PattN \d+\.\d+\.\d+ /.test(e.message);
    if (/Xray-PattN/.test(e.message) && (!(state.assets && state.assets['xray-pattn']) || pattnVer) && !(/Decoy222/.test(e.message) && !pattnVer)) openFilesModal(['xray-pattn']);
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
  if (windowCity.enabled) windowCity.status(stateStr, id);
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
/**
 * The core line under the power button: the version of the core this connection runs on —
 * beside "core: Xray-PattN" the official core's number was read as PattN's — and with
 * nothing connected the Xray core's. '' while that core has not said one.
 */
function homeCoreText() {
  const v = state.activeEngine ? (state.coreVersions || {})[state.activeEngine] : state.xrayVersion;
  return v ? 'core ' + v : '';
}
let uptimeFrom = 0;
/** `from`: when the service says the tunnel came up (a snapshot) — else now. */
function startUptime(on, from) {
  const el = $('#tbUptime');
  const meta = $('#connMeta');
  if (!on) {
    if (uptimeTimer) { clearInterval(uptimeTimer); uptimeTimer = null; }
    uptimeFrom = 0;
    if (el) el.textContent = '';
    if (meta) meta.textContent = homeCoreText();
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
    const core = homeCoreText();
    if (meta) meta.textContent = (core ? core + '\n' : '') + 'uptime ' + clock;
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
    if (windowCity.enabled) windowCity.schedule();
    else setTimeout(() => checkIp(3, true), 1200);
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
    // built from a fixed list, the stored id only compared (subAgentOptions)
    const agentOptions = subAgentOptions(sub.userAgent);
    card.innerHTML = `
      <div class="sub-ico">🔗</div>
      <div class="sub-info">
        <div class="sub-name">${escapeHtml(sub.name)}</div>
        <div class="sub-url">${escapeHtml(sub.url)}</div>
        <div class="sub-meta">${escapeHtml(sub.serverCount || 0)} ${escapeHtml(t('sub.servers'))} • ${escapeHtml(t('sub.lastUpdate'))}: ${escapeHtml(timeAgo(sub.lastUpdated))}</div>
        ${subUsageHtml(sub)}
        <div class="sub-meta">${escapeHtml(t('sub.ua'))}
          <select class="select sub-ua" title="${escapeHtml(t('sub.uaTitle'))}" aria-label="${escapeHtml(t('sub.uaTitle'))}">${agentOptions}</select>
        </div>
      </div>
      <div class="sub-actions">
        <label class="switch" data-i18n-title="autoupdate.title" title="${escapeHtml(t('autoupdate.title'))}">
          <input type="checkbox" class="sub-auto" ${sub.autoUpdate !== false ? 'checked' : ''} /><span class="slider"></span>
        </label>
        <button class="icon-btn sub-refresh" title="${escapeHtml(t('srv.subRefresh'))}">⟳</button>
        <button class="icon-btn del-srv sub-del" title="${escapeHtml(t('sub.delete'))}">🗑</button>
      </div>`;

    card.querySelector('.sub-refresh').onclick = () => refreshSub(sub.id);
    card.querySelector('.sub-del').onclick = () => removeSub(sub.id);
    card.querySelector('.sub-auto').onchange = (e) => window.api.setSubAutoUpdate(sub.id, e.target.checked);
    card.querySelector('.sub-ua').onchange = async (e) => {
      try {
        state.subscriptions = await window.api.setSubUserAgent(sub.id, e.target.value);
        toast(t('sub.uaSaved'), 'ok');
      } catch (err) { toast(t('t.failed') + ': ' + err.message, 'err'); renderSubs(); }
    };
    list.appendChild(card);
  }
}

/**
 * The User-Agents a subscription can be fetched with (subscription.js
 * USER_AGENTS, plan 06 I1): v2rayNG, the default, which common panels answer
 * with links; XrayClient, which some panels answer with full Xray configs. A
 * record without one is fetched as v2rayNG.
 */
const SUB_AGENTS = [['v2rayng', 'v2rayNG'], ['xrayclient', 'XrayClient (JSON)']];
function subAgentOptions(current) {
  const at = SUB_AGENTS.some(([v]) => v === current) ? current : 'v2rayng';
  return SUB_AGENTS.map(([v, label]) => `<option value="${v}"${v === at ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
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
