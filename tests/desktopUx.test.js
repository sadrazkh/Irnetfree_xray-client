'use strict';
/**
 * The renderer half of the v1.15 desktop round — the same renderer the
 * router's web UI serves:
 *
 *   D1  every connect control is the connect's Cancel while one is in flight;
 *   D2  the Servers page's groups fold, remember it, and carry their
 *       subscription's own refresh and quota;
 *   D3  the selected config survives a restart (main keeps it; the renderer
 *       resolves it against what can still be selected);
 *   D4  the app's version, small, under the logo.
 *
 * app.js reaches into the DOM at load, so — like renderer.test.js — its pure
 * pieces are compiled on their own in a vm, and its wiring is read as text.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// CRLF on a Windows checkout (core.autocrlf): the patterns below are written with \n.
const R = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = require('./rendererSource').app();   // app.js with the scripts split out of it (plan 03 Part C)
const HTML = R('src', 'renderer', 'index.html');
const I18N = R('src', 'renderer', 'i18n.js');
const CSS = ['styles.css', 'home.css', 'lists.css', 'routing.css', 'settings.css', 'skins.css'].map((f) => R('src', 'renderer', f)).join('\n');

const rendererSource = require('./rendererSource');
/** A top-level (async) function of the renderer scripts, as source, by counting braces (tests/rendererSource.js). */
const fnSource = (name) => rendererSource.fn(name);
/** Compile these app.js functions in a context of fakes; returns the context. */
function compile(names, globals, prelude = '') {
  const ctx = vm.createContext(globals);
  vm.runInContext(prelude + '\n' + names.map(fnSource).join('\n'), ctx);
  return ctx;
}
/** Each key defined exactly once in fa and once in en (that the file parses is syntax.test.js's). */
function assertTranslated(keys) {
  const bad = keys.filter((k) => (I18N.split(`'${k}':`).length - 1) !== 2);
  assert.deepEqual(bad, [], 'these keys are not defined exactly once in each of fa and en');
}

/* ------------------------------ D1: Cancel while connecting ------------------------------ */

function connectHarness() {
  const calls = [];
  const pending = [];
  const connState = { textContent: '' };
  // (serverSpoofsSni: the SNI spoof question before a connect — nothing here, with no registry in the window)
  const ctx = compile(['connect', 'disconnect', 'cancelConnect', 'serverSpoofsSni'], {
    state: { connecting: false, connected: false, activeServerId: null, settings: {}, assets: {}, platform: 'linux' },
    window: {
      api: {
        connect: (id) => new Promise((resolve, reject) => { calls.push('api.connect:' + id); pending.push({ resolve, reject }); }),
        disconnect: async () => { calls.push('api.disconnect'); }
      }
    },
    $: (sel) => (sel === '#connState' ? connState : { textContent: '' }),
    t: (k) => k,
    toast: (msg, kind) => calls.push('toast:' + (kind || '')),
    setConnUI: (s) => calls.push('ui:' + s),
    selectServer: () => {},
    promptRelaunchAdmin: async () => false,
    openFilesModal: () => {},
    assetsOk: true
  }, 'let connectSeq = 0;\nlet cancelledSeq = 0;');
  return { ctx, calls, pending, connState };
}

test('D1: while a connect is in flight, a connect control cancels it instead of doing nothing', async () => {
  const h = connectHarness();
  const first = h.ctx.connect('srv-a');
  assert.equal(h.ctx.state.connecting, true);
  assert.deepEqual(h.calls, ['ui:connecting', 'api.connect:srv-a']);
  // the same ▶, another server's ▶, the power button, the picker's Auto row: all the Cancel
  await h.ctx.connect('srv-b');
  assert.deepEqual(h.calls.slice(2), ['api.disconnect'], 'a disconnect, and no second connect');
  assert.equal(h.connState.textContent, 'state.cancelling', 'says so before the disconnect answers');
  // the connect in flight then fails because of the cancel: nothing to show
  h.pending[0].reject(new Error('xray exited on startup'));
  await first;
  assert.equal(h.calls.some((c) => c === 'ui:error' || c === 'toast:err'), false, 'no error painted over the Cancel');
  // a later connect that fails on its own is still an error
  h.ctx.state.connecting = false;             // the 'disconnected' status came in
  const later = h.ctx.connect('srv-a');
  h.pending[1].reject(new Error('Config error: bad'));
  await later;
  assert.deepEqual(h.calls.slice(-2), ['ui:error', 'toast:err']);
});

test('D1: the power button, the pool’s button and the picker’s Auto row are the Cancel too', () => {
  const power = APP.slice(APP.indexOf("$('#powerBtn').onclick = () => {"));
  assert.match(power, /^\$\('#powerBtn'\)\.onclick = \(\) => \{\n\s*if \(state\.connecting\) return cancelConnect\(\);\n\s*if \(state\.connected\) return disconnect\(\);/);
  const pool = APP.slice(APP.indexOf("$('#btnPoolConnect').onclick = () => {"));
  assert.match(pool, /^\$\('#btnPoolConnect'\)\.onclick = \(\) => \{\n\s*if \(state\.connecting\) return cancelConnect\(\);/);
  // the picker's Auto row (no scope) — a group's ⚡ keeps its label and only says a connect is in flight (groupFastest.test.js)
  assert.match(fnSource('connectAuto'), /^\nasync function connectAuto\(scope\) \{\n\s*if \(state\.connecting\) \{\n(?:\s*\/\/[^\n]*\n)*\s*if \(!scope\) return cancelConnect\(\);\n\s*return toast\(t\('t\.autoGroupBusy'\), 'warn'\);/);
  assert.match(fnSource('connect'), /^\nasync function connect\(id\) \{\n(?:\s*\/\/[^\n]*\n)*\s*if \(state\.connecting\) return cancelConnect\(\);/);
  // every ▶ is drawn by connectGlyph, and every state change redraws them
  // (a server card's ▶ is drawn by connectGlyph; its click is the list's one listener, plan 03 U8)
  assert.match(fnSource('serverCard'), /connectGlyph\(card\.querySelector\('\.connect-srv'\)\);/);
  assert.match(fnSource('onServerListClick'), /if \(at\('\.connect-srv'\)\) \{ e\.stopPropagation\(\); connect\(id\); return; \}/);
  assert.match(APP, /connectGlyph\(card\.querySelector\('\.ch-connect'\)\)\.onclick = /);
  assert.match(fnSource('setConnUI'), /refreshConnectControls\(\);\n\}$/);
});

test('D1: the controls say Cancel while connecting — the power button’s word, tooltip and accessible name, every ▶', () => {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, { id, title: '', textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
    return els.get(id);
  };
  const plays = [el('play1'), el('play2')];
  const ctx = compile(['refreshConnectControls', 'connectGlyph'], {
    state: { connecting: true, connected: false },
    t: (k) => k,
    refreshRpStart: () => {},
    $: (sel) => (sel === '#powerBtn' ? el('power') : sel === '#btnPoolConnect' ? el('pool') : sel === '#pickerMenu .picker-auto .pi-name' ? el('auto') : null),
    $$: (sel) => (sel === '.connect-srv, .ch-connect' ? plays : [])
  });
  ctx.refreshConnectControls();
  assert.equal(el('power').title, 'power.cancelHint');
  assert.equal(el('power').attrs['aria-label'], 'power.cancelHint');
  assert.deepEqual(plays.map((b) => [b.textContent, b.title]), [['■', 'power.cancel'], ['■', 'power.cancel']]);
  assert.equal(el('pool').textContent, 'power.cancel');
  assert.equal(el('auto').textContent, 'power.cancelHint');
  ctx.state.connecting = false;
  ctx.state.connected = true;
  ctx.refreshConnectControls();
  assert.equal(el('power').title, 'power.disconnect');
  assert.deepEqual(plays.map((b) => b.textContent), ['▶', '▶']);
  assert.equal(el('pool').textContent, 'pool.connect');
  assert.equal(el('auto').textContent, 'picker.auto');
  ctx.state.connected = false;
  ctx.refreshConnectControls();
  assert.equal(el('power').attrs['aria-label'], 'power.connect');

  // the visible word lives in the button and shows only while connecting
  const btn = HTML.slice(HTML.indexOf('id="powerBtn"'), HTML.indexOf('</button>', HTML.indexOf('id="powerBtn"')));
  assert.match(btn, /<span class="power-cancel" data-i18n="power\.cancel">لغو<\/span>/);
  assert.match(CSS, /\.power-cancel \{\n\s*display: none;/);
  assert.match(CSS, /\.power-btn\.connecting \.power-cancel \{ display: block; \}/);
  assertTranslated(['power.connect', 'power.disconnect', 'power.cancel', 'power.cancelHint', 'state.cancelling']);
});

/* --------------------------- D3: the selection survives a restart --------------------------- */

test('D3: the stored selection wins while it can still be connected; then the live one, the last one, the first server', () => {
  const { resolveSelection } = compile(['resolveSelection'], {});
  const servers = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
  const valid = (id) => ['s1', 's2', 's3', 'chain-ok', '__pool__'].includes(id);
  assert.equal(resolveSelection(['s3', null, 's2'], valid, servers), 's3', 'the choice itself — not the first server');
  assert.equal(resolveSelection(['gone', null, 's2'], valid, servers), 's2', 'deleted or dropped by a refresh: the last connection made');
  assert.equal(resolveSelection(['gone', null, 'also-gone'], valid, servers), 's1', 'then the first server');
  assert.equal(resolveSelection(['chain-ok'], valid, servers), 'chain-ok', 'a chain, advanced routing, the pool are selections too');
  assert.equal(resolveSelection(['chain-broken', '__pool__'], valid, servers), '__pool__');
  assert.equal(resolveSelection([null, undefined, ''], valid, []), null, 'nothing to select');
});

test('D3: whatever can be selected decides — a chain that lost a hop, advanced routing or the pool emptied fall back', () => {
  const ctx = compile(['selectable', 'chainById', 'isChainId', 'chainMembers', 'chainReady', 'srvById', 'poolTargetValid', 'poolEnabledValid', 'poolReady', 'advancedReady'], {
    state: {
      servers: [{ id: 's1' }, { id: 's2' }],
      chains: [{ id: 'c-ok', members: ['s1', 's2'] }, { id: 'c-short', members: ['s1', 'gone'] }],
      pool: [],
      settings: {}
    }
  }, "const ADV_ID = '__advanced__';\nconst POOL_ID = '__pool__';");
  assert.equal(ctx.selectable('s2'), true);
  assert.equal(ctx.selectable('gone'), false);
  assert.equal(ctx.selectable('c-ok'), true);
  assert.equal(ctx.selectable('c-short'), false, 'a chain with one hop left is no chain');
  assert.equal(ctx.selectable('__advanced__'), false);
  assert.equal(ctx.selectable('__pool__'), false);
  ctx.state.settings = { advancedRouting: true, routeRules: [{ type: 'domain', value: 'x', target: 's1' }] };
  ctx.state.pool = [{ id: 'p', enabled: true, socksPort: 60001, target: 's1' }];
  assert.equal(ctx.selectable('__advanced__'), true);
  assert.equal(ctx.selectable('__pool__'), true);
});

test('a selected server its panel dropped falls back to its own subscription, after the live connection', () => {
  const ctx = compile(['keepSelectionValid', 'resolveSelection'], {
    state: {
      servers: [{ id: 'm1' }, { id: 'a1', subId: 'A' }, { id: 'b1', subId: 'B' }, { id: 'b2', subId: 'B' }],
      selectedServerId: 'b2', savedSelection: 'b2', selectedSub: null, activeServerId: null, lastServerId: 'a1'
    },
    selectable: (id) => ctx.state.servers.some(s => s.id === id),
    refreshSelection: () => {},
    window: { api: { setSelection: async (id) => id } }
  });
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedServerId, 'b2');
  assert.equal(ctx.state.selectedSub, 'B');
  ctx.state.servers = ctx.state.servers.filter(s => s.id !== 'b2');
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedServerId, 'b1', 'another of B, not the last one connected and not the top of the list');
  ctx.state.activeServerId = 'a1';
  ctx.state.servers = ctx.state.servers.filter(s => s.id !== 'b1');
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedServerId, 'a1', 'the live connection goes first');
  // a chain or a profile selected since: no subscription of its own to fall back to
  ctx.state.servers = [{ id: 'm1' }, { id: 'a1', subId: 'A' }, { id: 'chain-1' }];
  ctx.state.selectedServerId = 'chain-1';
  ctx.state.activeServerId = null;
  ctx.state.lastServerId = null;
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedSub, null);
  ctx.state.servers = [{ id: 'm1' }, { id: 'a1', subId: 'A' }];
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedServerId, 'm1');
});

test('D3: a selection that is gone falls back when the picker is drawn, and main hears of a choice only when it moved', () => {
  const stored = [];
  const ctx = compile(['keepSelectionValid', 'resolveSelection'], {
    state: { servers: [{ id: 's1' }, { id: 's2' }], selectedServerId: 's2', savedSelection: 's2', activeServerId: null, lastServerId: 's1' },
    selectable: (id) => ['s1', 's2'].includes(id),
    refreshSelection: () => stored.push('refresh'),
    window: { api: { setSelection: async (id) => { stored.push(id); return id; } } }
  });
  ctx.keepSelectionValid();
  assert.deepEqual(stored, [], 'nothing moved, nothing written');
  ctx.state.servers = [{ id: 's1' }];                 // s2 deleted, or dropped by a subscription refresh
  ctx.selectable = (id) => id === 's1';
  ctx.keepSelectionValid();
  assert.equal(ctx.state.selectedServerId, 's1');
  assert.deepEqual(stored, ['refresh', 's1'], 'the cards follow, and main keeps the new choice');
  ctx.keepSelectionValid();
  assert.deepEqual(stored, ['refresh', 's1'], 'once');

  // at launch: the stored choice, the live connection, the last one made — resolved after the chains and the pool are in
  const init = fnSource('init');
  assert.match(init, /state\.savedSelection = data\.selectedServerId \|\| null;\n\s*state\.selectedServerId = resolveSelection\(\[data\.selectedServerId, data\.activeServerId, data\.lastServerId\], selectable, state\.servers\);/);
  assert.ok(init.indexOf('resolveSelection(') > init.indexOf('state.pool = '), 'the chains, the pool and the settings decide what is selectable');
  assert.doesNotMatch(init, /state\.selectedServerId = data\.activeServerId \|\|/, 'the v1.14 line that lost the choice at every restart');
  assert.match(fnSource('renderPicker'), /\n\s*keepSelectionValid\(\);\n/);
  assert.match(fnSource('deleteServer'), /if \(state\.selectedServerId === id\) state\.selectedServerId = null;/);
});

/* --------------------------- D2: the Servers page's groups fold --------------------------- */

/** Just enough of an element for serverGroup(): children, attributes, classes, a click. */
function fakeEl(tag) {
  const el = {
    tagName: tag.toUpperCase(), children: [], attrs: {}, dataset: {}, hidden: false, disabled: false,
    textContent: '', title: '', className: '', type: '', id: '', dir: '', onclick: null, html: '',
    classList: {
      toggle(c, on) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c);
        el.className = [...set].join(' ');
      },
      contains: (c) => el.className.split(/\s+/).includes(c)
    },
    appendChild(c) { el.children.push(c); return c; },
    get firstChild() { return el.children[0] || null; },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    // innerHTML is only ever a template here; the parts it names are looked up by class
    parts: {},
    querySelector(sel) { return el.parts[sel] || (el.parts[sel] = fakeEl('span')); },
    set innerHTML(v) { el.html = v; },
    get innerHTML() { return el.html; }
  };
  return el;
}
const byClass = (el, cls) => (el.className.split(/\s+/).includes(cls) ? [el] : []).concat(...el.children.map((c) => byClass(c, cls)));

function groupHarness(stored) {
  const storage = new Map(stored === undefined ? [] : [['irnetfree.foldedGroups', stored]]);
  const built = [];
  const refreshed = [];
  const ctx = compile(['serverGroup', 'appendCards', 'groupKey', 'setGroupFolded', 'loadFoldedGroups', 'subUsageBrief', 'fmtBytes', 'fmtDuration'], {
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) },
    document: { createElement: fakeEl },
    t: (k) => k,
    timeAgo: () => '5 min',
    refreshSub: async (id) => { refreshed.push(id); },
    serverCard: (s) => { built.push(s.id); const c = fakeEl('div'); c.className = 'server-card'; return c; },
    Date, Math, JSON, Set, Array, String, Infinity
  }, "const FOLDED_KEY = 'irnetfree.foldedGroups';\nconst foldedGroups = loadFoldedGroups();\n" + rendererSource.constOf('CARD_SLICE') + 'const cardSlices = []; let cardFrame = 0;');
  return { ctx, storage, built, refreshed };
}
const HOUR = 3600;
const SUB = { id: 'sub1', name: 'Sub one', lastUpdated: 1, usage: { upload: 0, download: 40 * 2 ** 30, total: 50 * 2 ** 30, expire: Date.now() / 1000 + 12.5 * 24 * HOUR } };

test('D2: a group’s head is a button that folds it — aria-expanded, the count in it, remembered, cards built only when open', async () => {
  const h = groupHarness();
  const g = { id: 'sub1', name: 'Sub one', sub: SUB, items: [{ id: 'a' }, { id: 'b' }] };
  const wrap = h.ctx.serverGroup(g, 3);
  const [toggle] = byClass(wrap, 'srv-group-toggle');
  const [body] = byClass(wrap, 'srv-group-body');
  assert.equal(toggle.tagName, 'BUTTON');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'open unless folded by hand');
  assert.equal(toggle.getAttribute('aria-controls'), body.id);
  assert.equal(body.id, 'srvGroup3');
  assert.equal(toggle.querySelector('.srv-group-count').textContent, '2', 'the count is part of the head, so it shows folded too');
  assert.equal(toggle.querySelector('.srv-group-name').textContent, 'Sub one');
  assert.equal(wrap.dataset.group, 'sub:sub1');
  assert.deepEqual(h.built, ['a', 'b']);

  toggle.onclick();                                    // fold
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(body.hidden, true);
  assert.equal(wrap.classList.contains('folded'), true);
  assert.deepEqual(JSON.parse(h.storage.get('irnetfree.foldedGroups')), ['sub:sub1'], 'remembered across restarts');
  toggle.onclick();                                    // and open again
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(body.hidden, false);
  assert.deepEqual(h.built, ['a', 'b'], 'the cards it had are kept, not built twice');
  assert.deepEqual(JSON.parse(h.storage.get('irnetfree.foldedGroups')), []);
});

test('D2: a group folded last time opens folded and builds no card until it is opened', () => {
  const h = groupHarness(JSON.stringify(['manual']));
  const manual = h.ctx.serverGroup({ id: '', name: 'srv.manual', sub: null, items: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] }, 0);
  const [toggle] = byClass(manual, 'srv-group-toggle');
  const [body] = byClass(manual, 'srv-group-body');
  assert.equal(manual.dataset.group, 'manual');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(body.hidden, true);
  assert.deepEqual(h.built, [], 'a folded 300-server subscription costs one row');
  assert.deepEqual(byClass(manual, 'srv-group-refresh'), [], 'the hand-added pile has no subscription to refresh');
  toggle.onclick();
  assert.deepEqual(h.built, ['m1', 'm2', 'm3']);
  // storage that is not ours, or not there at all, only costs remembering
  assert.equal(groupHarness('{not json').ctx.loadFoldedGroups().size, 0);
  assert.equal(groupHarness(JSON.stringify({ a: 1 })).ctx.loadFoldedGroups().size, 0);
  assert.deepEqual([...groupHarness(JSON.stringify(['sub:x', 7, null])).ctx.loadFoldedGroups()], ['sub:x']);
});

test('D2: a subscription’s head carries its own refresh, and its quota and time left in its bars’ colours', async () => {
  const h = groupHarness();
  const wrap = h.ctx.serverGroup({ id: 'sub1', name: 'Sub one', sub: SUB, items: [{ id: 'a' }] }, 0);
  const [refresh] = byClass(wrap, 'srv-group-refresh');
  assert.equal(refresh.tagName, 'BUTTON');
  assert.equal(refresh.getAttribute('aria-label'), 'srv.subRefresh');
  refresh.onclick();
  assert.equal(refresh.disabled, true, 'one refresh at a time');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.refreshed, ['sub1']);
  assert.equal(refresh.disabled, false);
  const [meta] = byClass(wrap, 'srv-group-meta');
  assert.equal(meta.className, 'srv-group-meta mid', '80% of the quota used');
  assert.deepEqual(meta.children.map((c) => [c.textContent, c.dir]), [['40.0 GB / 50.0 GB', 'ltr'], ['12 sub.days sub.left', '']]);
  assert.equal(meta.title, 'sub.lastUpdate: 5 min');

  const brief = (usage) => ({ ...h.ctx.subUsageBrief({ usage }) });   // out of the vm's realm, for deepEqual
  const now = Date.now() / 1000;
  assert.deepEqual(brief(undefined), { data: '', time: '', level: '' }, 'a subscription that reports nothing shows nothing');
  assert.equal(brief({ upload: 95, download: 0, total: 100 }).level, 'bad');
  assert.equal(brief({ upload: 10, download: 0, total: 100 }).level, '');
  assert.equal(brief({ total: 0, expire: now + 2 * 24 * HOUR }).level, 'bad', 'two days left');
  assert.equal(brief({ total: 0, expire: now + 5 * 24 * HOUR }).level, 'mid');
  assert.deepEqual(brief({ total: 0, expire: now - 10 }), { data: '', time: 'sub.expired', level: 'bad' });
  assert.equal(brief({ upload: 2048, download: 0 }).data, '2.0 KB / ∞', 'figures only: this part is set left-to-right in both languages');
});

test('D2: the list is flat when there is nothing to tell apart, a folded group says it holds the selection, and it is styled both ways', () => {
  const render = fnSource('renderServers');
  // (the cards through appendCards: a slice now, the rest frame by frame — plan 03 U8)
  assert.match(render, /if \(!labelled\) \{\n\s*for \(const g of groups\) appendCards\(list, g\.items\);\n\s*return;/);
  assert.match(render, /groups\.forEach\(\(g, n\) => list\.appendChild\(serverGroup\(g, n\)\)\);\n\s*refreshSelection\(\);/);
  assert.match(fnSource('refreshSelection'), /g\.classList\.toggle\('has-sel', g\.dataset\.group === selGroup\)/);
  assert.match(fnSource('serverGroups'), /sub: sub \|\| null/);
  assert.match(CSS, /\.srv-group\.folded \.srv-group-chev \{ transform: rotate\(-90deg\); \}/);
  assert.match(CSS, /\.srv-group-chev \{\n\s*display: inline-block;/, 'a transform does nothing to an inline box (seen in the browser: the chevron never turned)');
  assert.match(CSS, /\[dir="rtl"\] \.srv-group\.folded \.srv-group-chev \{ transform: rotate\(90deg\); \}/, 'folded, it points along a Persian line too');
  assert.match(CSS, /\.srv-group-body \{ display: flex; flex-direction: column; gap: 10px; \}/);
  assert.match(CSS, /\.srv-group\.folded\.has-sel \.srv-group-count \{/);
  // the Subscriptions page keeps adding and editing: nothing of it moved
  for (const id of ['btnSubAddOpen', 'btnSubAdd', 'subList', 'btnRefreshAll']) assert.match(HTML, new RegExp(`id="${id}"`));
  assertTranslated(['srv.groupToggle', 'srv.subRefresh']);
});

/* --------------------------- D4: the version under the logo --------------------------- */

test('D4: the app’s version sits small under the logo, from app:init, left-to-right in both languages', () => {
  const left = HTML.slice(HTML.indexOf('<div class="tb-left">'), HTML.indexOf('<span class="tb-title">'));
  assert.match(left, /<span class="tb-brand">\n\s*<span class="tb-logo-wrap">[\s\S]*?<\/span>\n\s*<\/span>\n\s*<span class="tb-ver" id="tbVersion" dir="ltr" data-i18n-title="about\.version"><\/span>\n\s*<\/span>/,
    'the logo (and its state badge) first, the version under it, one column');
  // app:init answers `version` on both: app.getVersion() on the desktop, package.json in the service
  assert.match(R('src', 'main', 'main.js'), /version: app\.getVersion\(\),/);
  assert.match(R('src', 'server', 'service.js'), /require\(path\.join\(__dirname, '\.\.', '\.\.', 'package\.json'\)\)\.version/);
  assert.match(fnSource('init'), /\$\('#tbVersion'\)\.textContent = state\.version \? 'v' \+ state\.version : '';/);
  // small and muted, and no taller than the bar: 18px logo + 2 + 9px text in a 46px bar
  const rule = CSS.slice(CSS.indexOf('.tb-ver {'), CSS.indexOf('}', CSS.indexOf('.tb-ver {')));
  assert.match(rule, /font-size: 9px;/);
  assert.match(rule, /line-height: 1;/);
  assert.match(rule, /color: var\(--ink3\);/);
  assert.match(CSS, /\.tb-brand \{ display: inline-flex; flex-direction: column; align-items: center; gap: 2px; \}/);
  assert.match(CSS, /\.tb-ver:empty \{ display: none; \}/, 'nothing reserved before app:init answers');
  assert.match(CSS, /\.tb-logo \{ width: 18px; height: 18px;/);
});

/* --------------------------- the apply-now dialog asks about this save --------------------------- */

test('a save asks to apply now only for what IT changed — after “Later” the theme, the skin or the language do not ask again', async () => {
  const applied = { mux: 'off', routingMode: 'global', theme: 'light' };
  const RECONNECT = ['mux', 'routingMode'];
  let current = Object.assign({}, applied);
  const asked = [];
  const ctx = compile(['saveSettings', 'setPending'], {
    state: { connected: true, connecting: false, settings: Object.assign({}, current), pendingReconnect: [], pendingDismissed: false },
    window: {
      api: {
        // main's answer: the settings, and which reconnect keys now differ from what the tunnel was built from
        setSettings: async (partial) => {
          current = Object.assign({}, current, partial);
          return { settings: Object.assign({}, current), pendingReconnect: RECONNECT.filter((k) => current[k] !== applied[k]) };
        }
      }
    },
    renderPendingBanner() {}, renderTrafficPath() {}, renderInspector() {},
    promptApplySettings: async () => { asked.push([...ctx.state.pendingReconnect]); return false; },
    JSON, Object, Array
  });
  await ctx.saveSettings({ mux: 'on' });
  assert.deepEqual(asked, [['mux']], 'a key it made pending: asked');
  // “Later”: the key stays pending, and unrelated saves follow
  await ctx.saveSettings({ theme: 'dark' });
  await ctx.saveSettings({ skin: 'ocean' });
  await ctx.saveSettings({ lang: 'en' });
  assert.equal(asked.length, 1, 'the theme, the skin and the language do not bring the dialog back');
  assert.deepEqual([...ctx.state.pendingReconnect], ['mux'], 'the banner still knows');
  // the same pending key changed again (the tunnel has neither value): asked
  await ctx.saveSettings({ mux: 'xudp' });
  assert.deepEqual(asked[1], ['mux']);
  // the whole form saved with that key as it is: not asked; a second key made pending: asked, both listed
  await ctx.saveSettings({ mux: 'xudp', theme: 'dark' });
  assert.equal(asked.length, 2);
  await ctx.saveSettings({ routingMode: 'bypass' });
  assert.deepEqual(asked[2], ['mux', 'routingMode']);
  // silent: never asks (the caller shows its own), the pending state is still kept
  await ctx.saveSettings({ routingMode: 'rule' }, { silent: true });
  assert.equal(asked.length, 3);
  // back to what is live: nothing pending is new — not asked
  await ctx.saveSettings({ routingMode: 'global' });
  assert.equal(asked.length, 3);
  assert.deepEqual([...ctx.state.pendingReconnect], ['mux']);
});


/* ------------------------------ the v1.45 round ------------------------------ */

const srv = (id, subId, extra) => Object.assign({ id, subId, name: id, address: id + '.example', port: 443 }, extra);
const ok = (ms) => ({ ok: true, ms });
const dead = { ok: false };

test('sort by ping: real delay, then TCP, then untested in their order, then what failed; the stored order is left alone', () => {
  const ctx = compile(['pingRank', 'sortByPing'], {});
  const items = [srv('dead'), srv('tcp200'), srv('new1'), srv('real300'), srv('real100'), srv('new2'), srv('deadReal')];
  const pings = {
    dead: { tcp: dead }, tcp200: { tcp: ok(200) }, real300: { tcp: ok(5), real: ok(300) }, real100: { tcp: ok(90), real: ok(100) },
    deadReal: { tcp: dead, real: dead }
  };
  const before = items.map((s) => s.id);
  assert.deepEqual(ctx.sortByPing(items, pings).map((s) => s.id), ['real100', 'real300', 'tcp200', 'new1', 'new2', 'dead', 'deadReal']);
  assert.deepEqual(items.map((s) => s.id), before, 'a view: the list itself does not move');
  // a UDP-only server has no TCP to measure: that is not a failure
  assert.deepEqual(Array.from(ctx.pingRank({ tcp: { na: true } })), [2, 0]);
  assert.deepEqual(Array.from(ctx.pingRank({ tcp: { na: true }, real: ok(70) })), [0, 70]);
  // it moves once the results are in, not under the pointer while they arrive
  assert.match(fnSource('pingMany'), /if \(state\.sortByPing\) \{ rememberPingOrder\(\); renderServers\(\); \}\n\s*toast\(t\('t\.testDone'\), 'ok'\);/);
  assert.match(fnSource('renderServers'), /state\.sortByPing \? Object\.assign\(\{\}, g, \{ items: inPingOrder\(g\.items\) \}\) : g/);
});

test('the order is taken when asked for: a row’s own test, or a connect, moves nothing under the pointer', () => {
  const ctx = compile(['pingRank', 'sortByPing', 'rememberPingOrder', 'inPingOrder'], {
    state: { servers: [srv('a'), srv('b'), srv('c')], pings: { a: { real: ok(300) }, b: { real: ok(100) } }, pingOrder: null }
  });
  const ids = (l) => Array.from(l).map((s) => s.id);
  assert.deepEqual(ids(ctx.inPingOrder(ctx.state.servers)), ['a', 'b', 'c'], 'nothing taken yet: as they are');
  ctx.rememberPingOrder();
  assert.deepEqual(ids(ctx.inPingOrder(ctx.state.servers)), ['b', 'a', 'c']);
  ctx.state.pings.c = { real: ok(10) };   // one row's ⚡
  assert.deepEqual(ids(ctx.inPingOrder(ctx.state.servers)), ['b', 'a', 'c'], 'it holds until the next time it is asked for');
  ctx.rememberPingOrder();
  assert.deepEqual(ids(ctx.inPingOrder(ctx.state.servers)), ['c', 'b', 'a']);
  // a server a refresh just added goes after them, in its place in the list
  assert.deepEqual(ids(ctx.inPingOrder([srv('new1'), srv('a'), srv('new2'), srv('c')])), ['c', 'a', 'new1', 'new2']);
});

test('a refresh that moved a server drops its old test; one that did not keeps it', () => {
  const ctx = compile(['movedServerIds', 'takeRefreshedServers'], {
    state: { servers: [srv('same'), srv('moved')], pings: { same: { tcp: ok(10) }, moved: { tcp: ok(20) } } },
    pingAt: { same: 1, moved: 2 },
    renderTryNext() {}
  });
  ctx.takeRefreshedServers([srv('same'), srv('moved', undefined, { address: 'rotated.example' }), srv('new')]);
  assert.deepEqual(Object.keys(ctx.state.pings), ['same']);
  assert.deepEqual(Object.keys(ctx.pingAt), ['same']);
  assert.equal(ctx.state.servers.length, 3);
  assert.deepEqual(Array.from(ctx.movedServerIds([srv('a')], [srv('a', undefined, { port: 8443 })])), ['a'], 'a port is a move too');
  for (const fn of ['refreshSub']) assert.match(fnSource(fn), /takeRefreshedServers\(res\.servers\)/);
  assert.match(APP, /window\.api\.onSubsUpdated\(\(d\) => \{\n\s*state\.subscriptions = d\.subs;\n\s*takeRefreshedServers\(d\.servers\);/);
});

test('the next config after a failed connect: its own subscription first, the fastest measured, never one already tried', () => {
  const ctx = compile(['pingRank', 'nextConfigAfter'], {});
  const servers = [srv('m1'), srv('a1', 'A'), srv('a2', 'A'), srv('a3', 'A'), srv('b1', 'B')];
  const none = new Set();
  const name = (s) => (s ? s.id : null);
  // nothing measured: the next in its list, and round to the start of it
  assert.equal(name(ctx.nextConfigAfter('a1', none, servers, {})), 'a2');
  assert.equal(name(ctx.nextConfigAfter('a3', none, servers, {})), 'a1');
  // measured: the fastest of the subscription, even past one nearer in the list
  const pings = { a2: { real: ok(400) }, a3: { real: ok(90) }, b1: { real: ok(10) } };
  assert.equal(name(ctx.nextConfigAfter('a1', none, servers, pings)), 'a3');
  // one that failed its test comes after one nobody tested
  assert.equal(name(ctx.nextConfigAfter('a1', none, servers, { a2: { real: dead } })), 'a3');
  // the round goes on: tried ones are skipped, then other subscriptions, then nothing
  assert.equal(name(ctx.nextConfigAfter('a2', new Set(['a1', 'a3']), servers, {})), 'b1');
  assert.equal(name(ctx.nextConfigAfter('a1', new Set(['a2', 'a3', 'b1', 'm1']), servers, {})), null);
  // a chain, a routing profile, the pool: nothing to step through
  assert.equal(ctx.nextConfigAfter('chain-1', none, servers, {}), null);
});

test('the button: under a failed connect, only while that server is selected; its own connect keeps the round, any other starts over', () => {
  const button = { hidden: true, textContent: '', dataset: {} };
  const ctx = compile(['pingRank', 'nextConfigAfter', 'renderTryNext'], {
    state: { failedId: 'a', selectedServerId: 'a', connecting: false, connected: false, triedIds: new Set(), pings: {}, servers: [srv('a', 'S'), srv('b', 'S')] },
    $: () => button,
    t: () => 'next: {name}'
  });
  ctx.renderTryNext();
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'next: b');
  assert.equal(button.dataset.next, 'b');
  for (const change of [{ selectedServerId: 'b' }, { connecting: true }, { connected: true }, { failedId: null }]) {
    const keep = Object.assign({}, ctx.state);
    Object.assign(ctx.state, change);
    ctx.renderTryNext();
    assert.equal(button.hidden, true, JSON.stringify(change));
    Object.assign(ctx.state, keep);
  }
  assert.match(fnSource('connect'), /if \(state\.nextRun\) state\.nextRun = false; else state\.triedIds = new Set\(\);/);
  assert.match(fnSource('connect'), /state\.failedId = id;\n\s*setConnUI\('error'\);/);
  // what failed is the connection: the selection may have moved on since, and then nothing is offered
  assert.equal((APP.match(/state\.failedId = d\.serverId \|\| state\.activeServerId \|\| state\.selectedServerId;/g) || []).length, 2);
  assert.match(fnSource('takeRefreshedServers'), /renderTryNext\(\);/, 'the config it offers may be one the panel just dropped');
  assert.match(fnSource('setConnUI'), /renderTryNext\(\);/);
  assert.match(HTML, /id="btnTryNext" hidden/);
  assert.match(CSS, /\.try-next\[hidden\] \{ display: none; \}/, 'a .btn sets its own display: hidden needs saying');
});

test('delete: said at once with an Undo that puts back the server, its place in a chain and the selection', async () => {
  const stored = [srv('a'), srv('b')];
  const calls = [];
  let undo = null;
  const ctx = compile(['deleteServer', 'undoDeleteServer'], {
    state: { servers: stored.slice(), pings: { b: { tcp: ok(5) } }, selectedServerId: 'b', chains: [{ id: 'c', members: ['a', 'b'] }, { id: 'd', members: ['a'] }] },
    window: { api: {
      deleteServer: async (id) => stored.filter((s) => s.id !== id),
      restoreServer: async (server, index) => { calls.push(['restore', server.id, index]); return stored.slice(); },
      setChains: async (c) => { calls.push(['chains', c.map((x) => x.members.join())]); }
    } },
    toastAction: (msg, label, run) => { undo = run; calls.push(['toast', msg, label]); },
    t: (k) => (k === 't.serverDeleted' ? 'gone {name}' : k),
    renderServers() {}, renderAdvanced() {}, renderPicker() {}, renderChains() {}, renderPool() {}
  });
  await ctx.deleteServer('b');
  assert.equal(ctx.state.servers.length, 1);
  assert.equal(ctx.state.selectedServerId, null);
  assert.deepEqual(Array.from(ctx.state.chains[0].members), ['a']);
  assert.deepEqual(calls.find((c) => c[0] === 'toast'), ['toast', 'gone b', 'btn.undo']);
  await undo();
  assert.deepEqual(calls.find((c) => c[0] === 'restore'), ['restore', 'b', 1]);
  assert.deepEqual(Array.from(ctx.state.chains[0].members), ['a', 'b'], 'where it stood');
  assert.deepEqual(Array.from(ctx.state.chains[1].members), ['a'], 'a chain it was not in stays as it is');
  assert.equal(ctx.state.selectedServerId, 'b');
  assert.ok(ctx.state.pings.b);
});

test('Undo after its subscription was removed brings the server back as a config of its own', async () => {
  let restored = null;
  const ctx = compile(['undoDeleteServer'], {
    state: { servers: [], pings: {}, chains: [], subscriptions: [{ id: 'other' }] },
    window: { api: { restoreServer: async (server) => { restored = server; return [server]; }, setChains: async () => {} } },
    renderServers() {}, renderAdvanced() {}, renderPicker() {}, renderChains() {}, renderPool() {}
  });
  await ctx.undoDeleteServer({ record: srv('a', 'gone'), index: 0, hops: [] });
  assert.equal(restored.subId, undefined);
  await ctx.undoDeleteServer({ record: srv('b', 'other'), index: 0, hops: [] });
  assert.equal(restored.subId, 'other', 'one whose subscription is still here keeps it');
});

test('delete all and removing a subscription ask first; restoring is on both back ends and never doubles a server', () => {
  const clear = APP.slice(APP.indexOf("$('#btnClearServers').onclick"), APP.indexOf('/* ----------------------------- ping'));
  assert.ok(clear.indexOf('window.confirm') > 0 && clear.indexOf('window.confirm') < clear.indexOf('clearServers()'));
  assert.ok(fnSource('removeSub').indexOf('window.confirm') < fnSource('removeSub').indexOf('window.api.removeSub'));
  for (const f of [R('src', 'main', 'main.js'), R('src', 'server', 'service.js')]) {
    assert.match(f, /servers:restore/);
    assert.match(f, /servers\.some\(s => s\.id === server\.id\)\) return servers;/);
  }
  assert.match(R('src', 'preload', 'preload.js'), /restoreServer: \(server, index\) => ipcRenderer\.invoke\('servers:restore', \{ server, index \}\)/);
  assert.match(R('src', 'server', 'web-api.js'), /restoreServer: \(server, index\) => invoke\('servers:restore', \{ server, index \}\)/);
});

test('the row: test and connect in plain sight, the rest in its menu; delete all is in the toolbar’s', () => {
  // plan 03 U8: the menu is one #srvMenu every card's ⋯ opens (filled for its server), not eight nodes a card
  const card = fnSource('serverCard');
  assert.equal(card.indexOf('class="srv-menu"'), -1, 'no menu of its own in a card');
  const menu = HTML.slice(HTML.indexOf('<div class="srv-menu srv-row-menu" id="srvMenu" role="menu" hidden>'));
  const menuEnd = menu.indexOf('</div>');
  assert.ok(menuEnd > 0, 'index.html has the shared #srvMenu');
  for (const cls of ['edit-srv', 'copy-srv', 'qr-srv', 'del-srv']) {
    assert.ok(menu.indexOf(`icon-btn ${cls}`) > 0 && menu.indexOf(`icon-btn ${cls}`) < menuEnd, cls + ' is in the menu');
    assert.equal(card.indexOf(`icon-btn ${cls}`), -1, cls + ' is not in the card');
  }
  for (const cls of ['ping-srv', 'connect-srv', 'srv-more-btn']) assert.ok(card.indexOf(`icon-btn ${cls}`) > 0, cls + ' is in the card');
  assert.match(HTML, /<div class="srv-menu" role="menu" hidden>\s*<button class="btn ghost" id="btnClearUsage"[^\n]*\n\s*<button class="btn ghost srv-menu-danger" id="btnClearServers"/);
  assert.match(CSS, /\.srv-menu\[hidden\] \{ display: none; \}/);
  // the menus close under a button that stops its click from bubbling: the listener runs on the way down
  assert.match(APP, /if \(btn && !wasOpen\) openMoreMenu\(btn\);\n\}, true\);/);
});

test('an empty Home says what to do; the two buttons go where adding happens', () => {
  assert.match(HTML, /id="homeEmpty" hidden/);
  assert.match(fnSource('renderPicker'), /homeEmpty\.hidden = !!hasAny;/);
  assert.match(CSS, /#view-home\.home-none \.connect-hero \{ display: none; \}/);
  assert.match(APP, /\$\('#btnHomeAdd'\)\.onclick = \(\) => \{ showView\('servers'\); \$\('#importBox'\)\.hidden = false;/);
  assert.match(APP, /\$\('#btnHomeSub'\)\.onclick = \(\) => \{ showView\('subs'\); \$\('#subAddBox'\)\.hidden = false;/);
});

test('Persian stays joined: labels that track in English sit tight in Persian, and --mono takes a Persian font ahead of a monospaced one', () => {
  const stack = /--mono: ([^;]+);/.exec(CSS)[1];
  assert.ok(stack.indexOf('"Segoe UI"') > stack.indexOf('Consolas'), 'Latin stays monospaced');
  assert.ok(stack.indexOf('"Segoe UI"') < stack.indexOf('"Cascadia Mono"'), 'Persian never reaches a monospaced face');
  for (const sel of ['.sec-label', '.session-title', '.sel-badge', '.picker-head-label', '.tb-mode']) assert.ok(CSS.includes(`html[lang="fa"] ${sel}`), sel);
  // one kind of digit: the Persian strings carry none of their own
  const fa = I18N.slice(0, I18N.indexOf("'chart.history': \"Last 60 seconds\""));
  assert.doesNotMatch(fa, /[۰-۹]/);
});
