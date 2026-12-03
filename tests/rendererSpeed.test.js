'use strict';
/**
 * Plan 03 Part A (docs/superpowers/plans/2026-12-03-audit-03-renderer.md):
 * the renderer stops rebuilding what did not change, and stops working for
 * pages nobody is looking at. Each in-place update here is checked against
 * what a whole redraw draws: the page must end the same either way.
 *
 *   U1  the pages that poll stop while the window or the tab is hidden
 *   U3  the Home picker's menu is built only while it is open
 *   U5  a status event moves one class instead of rebuilding both lists
 *   U4  ping results painted in one pass per frame
 *   U8  a lighter server card: its words once per language, one listener for
 *       the list, one menu for every card, a long list built a slice a frame
 *   U10 log lines written once per frame
 *   U11 the sparkline measures nothing a tick
 *   U15 every key the renderer sets on `state` is declared
 *   U17 the list reads after a subscription add go out together
 *
 * app.js reaches into the DOM at load, so — like desktopUx.test.js — its own
 * functions are cut out (tests/rendererSource.js) and run in a vm over fakes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const rendererSource = require('./rendererSource');

const fnSource = (name, opts) => rendererSource.fn(name, opts);
const APP = rendererSource.file('app.js');

function compile(names, globals, prelude = '') {
  const ctx = vm.createContext(globals);
  vm.runInContext(prelude + '\n' + names.map((n) => fnSource(n)).join('\n'), ctx);
  return ctx;
}

/** Just enough of an element: children, attributes, classes, a dataset, a click. */
function fakeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, dataset: {}, hidden: false, disabled: false,
    textContent: '', title: '', className: '', type: '', id: '', value: '', placeholder: '', onclick: null, html: '',
    classList: {
      toggle(c, on) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c);
        el.className = [...set].join(' ');
      },
      contains: (c) => el.className.split(/\s+/).includes(c),
      add: (c) => el.classList.toggle(c, true),
      remove: (c) => el.classList.toggle(c, false)
    },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    get firstChild() { return el.children[0] || null; },
    focus() { el.focused = true; },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    parts: {},
    querySelector(sel) { return el.parts[sel] || (el.parts[sel] = fakeEl('span')); },
    set innerHTML(v) { el.html = v; if (v === '') el.children.length = 0; },
    get innerHTML() { return el.html; }
  };
  return el;
}
const classes = (el) => [...new Set(String(el.className).split(/\s+/).filter(Boolean))].sort();
/** A list of one frame's callbacks, run when the test says the frame came. */
function fakeFrames() {
  const queue = [];
  let n = 0;
  return {
    requestAnimationFrame: (fn) => { queue.push(fn); return ++n; },
    pending: () => queue.length,
    run() { const now = queue.splice(0); for (const fn of now) fn(); return now.length; }
  };
}

/* ------------------------------------ U1 ------------------------------------ */

test('U1: the three polling hooks are false while the document is hidden; shown again, the page on screen reads at once', () => {
  const mounts = fnSource('mountConns') + fnSource('mountLanUsers');
  assert.match(mounts, /visible: \(\) => logsTabNow === 'conns' && \$\('#view-logs'\)\.classList\.contains\('active'\) && !document\.hidden,/);
  assert.match(mounts, /visible: \(\) => logsTabNow === 'sites' && \$\('#view-logs'\)\.classList\.contains\('active'\) && !document\.hidden,/);
  assert.match(mounts, /visible: \(\) => \$\('#view-users'\)\.classList\.contains\('active'\) && !document\.hidden,/);

  const listener = rendererSource.sliceBetween("document.addEventListener('visibilitychange', () => {", '\n});');
  const calls = [];
  const views = { logs: false, users: false };
  const handlers = {};
  const document = { hidden: true, addEventListener: (type, fn) => { handlers[type] = fn; } };
  const view = (id) => ({ classList: { contains: () => views[id.replace('#view-', '')] } });
  const ctx = vm.createContext({
    document, $: view, drawSpark: () => calls.push('spark'),
    window: {
      connsPage: { open: () => calls.push('conns') },
      sitesPage: { open: () => calls.push('sites') },
      lanUsersPage: { refresh: (o) => calls.push(['users', o]) }
    }
  });
  vm.runInContext('var logsTabNow = "conns";\n' + listener, ctx);
  handlers.visibilitychange();
  assert.deepEqual(calls, [], 'hidden: nothing');
  document.hidden = false;
  handlers.visibilitychange();
  assert.deepEqual(calls, ['spark'], 'shown on another page: only the sparkline (Home draws it when it is on screen)');
  calls.length = 0;
  views.logs = true;
  handlers.visibilitychange();
  assert.deepEqual(calls, ['spark', 'conns']);
  calls.length = 0;
  vm.runInContext('logsTabNow = "sites"', ctx);
  handlers.visibilitychange();
  assert.deepEqual(calls, ['spark', 'sites']);
  calls.length = 0;
  views.logs = false;
  views.users = true;
  handlers.visibilitychange();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), ['spark', ['users', { quiet: true }]]);
});

/* ------------------------------------ U3 ------------------------------------ */

const srv = (id, subId) => Object.assign({ id, name: id.toUpperCase(), protocol: 'vless', address: '192.0.2.1', port: 443 }, subId ? { subId } : {});
const SERVERS = [srv('m1'), srv('m2'), srv('a1', 'sa'), srv('a2', 'sa'), srv('b1', 'sb')];
const SUBS = [{ id: 'sa', name: 'Sub A' }, { id: 'sb', name: 'Sub B' }];

function pickerHarness({ hidden, selected = 'a1' }) {
  const calls = [];
  const els = new Map();
  const $ = (sel) => { if (!els.has(sel)) els.set(sel, fakeEl('div')); return els.get(sel); };
  const menu = $('#pickerMenu');
  menu.hidden = hidden;
  menu.querySelector = (sel) => (sel === '.picker-search' ? menu.children.find((c) => c.className.includes('picker-search')) || null : null);
  const document = { createElement: fakeEl, activeElement: null };
  const ctx = compile(['renderPicker', 'renderPickerMenu', 'openPicker', 'closePicker', 'isLiveSelection', 'serverGroups', 'groupKey', 'pileFolds', 'setPileFold', 'pileHead'], {
    state: { servers: SERVERS, subscriptions: SUBS, chains: [], pool: [], settings: {}, pings: {}, selectedServerId: selected, connecting: false, connected: false, pickerQuery: '' },
    $, document,
    window: { matchMedia: () => ({ matches: true }) },
    setTimeout: () => {},
    t: (k) => k, escapeHtml: (s) => String(s),
    keepSelectionValid: () => calls.push('keep'),
    chainById: () => undefined, anyChainReady: () => false, advancedReady: () => false, poolReady: () => false, poolEnabledValid: () => [],
    pingLabel: () => ({ txt: '—', cls: '' }), pingResultLabel: () => ({ txt: '—', cls: '' }),
    connectAuto: () => {}, selectServer: () => {}, pingServer: () => {}, pingAllVisible: () => {}, connect: () => {},
    localStorage: { getItem: () => null, setItem: () => {} }, JSON, Set
  }, "const ADV_ID = '__advanced__';\nconst POOL_ID = '__pool__';\nlet pickerStale = true;");
  return { ctx, menu, calls, $ };
}
/** The menu as it reads: each row's class and markup (a head, the search, a pile, a row). */
const menuShape = (menu) => menu.children.map((c) => [classes(c).join(' '), c.html, c.placeholder || '']);

test('U3: closed, the picker draws its button and builds no row — the menu is built as it opens, the same as a menu drawn while open', () => {
  const closed = pickerHarness({ hidden: true });
  closed.ctx.renderPicker();
  closed.ctx.renderPicker();
  assert.deepEqual(closed.calls, ['keep', 'keep'], 'the selection is still kept valid every time');
  assert.equal(closed.$('#pickerName').textContent, 'A1', 'the button is drawn');
  assert.equal(closed.menu.children.length, 0, 'no row built for a closed menu');
  closed.ctx.openPicker();
  assert.equal(closed.menu.hidden, false);
  const open = pickerHarness({ hidden: false });
  open.ctx.renderPicker();
  assert.ok(open.menu.children.length > 5);
  assert.deepEqual(menuShape(closed.menu), menuShape(open.menu), 'opened, it is what a draw while open builds');
  // open: a change draws it again at once; closed again, a change only marks it
  closed.ctx.state.selectedServerId = 'b1';
  closed.ctx.renderPicker();
  open.ctx.state.selectedServerId = 'b1';
  open.ctx.renderPicker();
  assert.deepEqual(menuShape(closed.menu), menuShape(open.menu));
  closed.ctx.closePicker();
  const before = closed.menu.children.slice();
  closed.ctx.state.selectedServerId = 'm2';
  closed.ctx.renderPicker();
  assert.ok(closed.menu.children.every((c, i) => c === before[i]), 'closed: the rows are left as they were');
  closed.ctx.openPicker();
  open.ctx.state.selectedServerId = 'm2';
  open.ctx.renderPicker();
  assert.deepEqual(menuShape(closed.menu), menuShape(open.menu), 'and built from the state as it is now when it opens');
  // a row's click closes the menu before it selects: the selection then draws the button alone
  assert.match(fnSource('renderPickerMenu'), /row\.onclick = \(\) => \{ closePicker\(\); selectServer\(id\); \};/);
});

/* ------------------------------------ U5 ------------------------------------ */

/** serverCard's own harness: its class and its dataset are set on the element, not through markup. */
function cardHarness(state) {
  return compile(['serverCard', 'cardWords', 'refreshActive', 'srvTags', 'escapeHtml'], {
    state, document: { createElement: fakeEl }, window: {},
    t: (k) => k, sfTable: () => ({ masqueHttpOf: () => 'h3' }), pingResultLabel: () => ({ txt: '—', cls: '' }), usageLabel: () => '',
    connectGlyph: (b) => b, Object, String
  });
}

test('U5: refreshActive marks the live card in place — the same classes a whole redraw gives, through connect, a move and a disconnect', () => {
  const state = { servers: SERVERS, pings: {}, selectedServerId: 'a1', activeServerId: null, connected: false };
  const ctx = cardHarness(state);
  const cards = SERVERS.map((s) => ctx.serverCard(s));
  ctx.$$ = (sel) => (sel === '#serverList .server-card[data-srv-id]' ? cards : []);
  for (const [connected, active] of [[true, 'a1'], [true, 'b1'], [false, 'b1'], [false, null], [true, 'chain-x'], [true, null]]) {
    state.connected = connected;
    state.activeServerId = active;
    ctx.refreshActive();
    const redrawn = SERVERS.map((s) => ctx.serverCard(s));
    assert.deepEqual(cards.map(classes), redrawn.map(classes), `${connected} ${active}`);
  }
  // the status events and the snapshot no longer rebuild the list for it
  const status = rendererSource.handler('onStatus');
  assert.doesNotMatch(status, /renderServers\(\)/);
  assert.equal((status.match(/refreshActive\(\);\n\s*renderPicker\(\);/g) || []).length, 3, 'connected, disconnected, error');
  assert.doesNotMatch(fnSource('applyConnSnapshot'), /renderServers\(\)/);
  assert.match(fnSource('applyConnSnapshot'), /refreshActive\(\);\n\s*renderPicker\(\);\n\}$/);
  assert.doesNotMatch(rendererSource.handler('onXrayStatus'), /renderServers\(\)/);
});

/* ------------------------------------ U4 ------------------------------------ */

function pingHarness() {
  const frames = fakeFrames();
  const scans = [];
  const cells = [];
  const cell = (attr, id, pbase) => {
    const el = fakeEl('b');
    el.dataset[attr] = id;
    if (pbase) el.dataset.pbase = pbase;
    cells.push(el);
    return el;
  };
  // a server's card and its picker row (the same id twice), and a chain's card
  for (const id of ['s1', 's1', 's2']) cells.push(...[]), ['ping', 'pingReal', 'pingUp'].forEach((a) => cell(a, id, 'stat-v')), cell('pingDot', id);
  cell('ping', 'c1', 'chain-ping'); cell('pingReal', 'c1', 'chain-ping');
  const state = { pings: {} };
  const ctx = compile(['paintPings', 'flushPings', 'paintPingsSoon', 'applyPingDisplays', 'setPingPending', 'setPhasePending', 'pingResultLabel', 'fmtMs', 'pingClass'], {
    state, requestAnimationFrame: frames.requestAnimationFrame,
    $$: (sel) => { scans.push(sel); return cells; },
    Number, String, Set, Map
  }, "const PING_CELLS = { ping: 'tcp', pingReal: 'real', pingUp: 'upload' };\nconst pingBusy = new Map();\nconst pingDirty = new Set();\nlet pingFrame = 0;");
  return { ctx, frames, scans, cells, state };
}
/** What serverCard / the picker / a chain card draw for a cell from state.pings: [text, classes]. */
function drawnCell(ctx, el) {
  const d = el.dataset;
  const key = d.ping != null ? 'ping' : d.pingReal != null ? 'pingReal' : d.pingUp != null ? 'pingUp' : 'pingDot';
  const p = ctx.state.pings[d[key]] || {};
  const l = ctx.pingResultLabel(key === 'ping' || key === 'pingDot' ? p.tcp : key === 'pingReal' ? p.real : p.upload);
  if (key === 'pingDot') return ['', classes({ className: 'q-dot ' + l.cls })];
  return [l.txt, classes({ className: (d.pbase || 'srv-ping') + ' ' + l.cls })];
}

test('U4: a whole test of many targets is painted in one pass per frame, and the cells end as a redraw draws them', () => {
  const h = pingHarness();
  const ids = ['s1', 's2', 'c1'];
  ids.forEach((id) => h.ctx.setPingPending(id));
  assert.equal(h.scans.length, 0, 'nothing scanned before the frame');
  assert.equal(h.frames.run(), 1);
  assert.deepEqual(h.scans, ['[data-ping],[data-ping-real],[data-ping-up],[data-ping-dot]'], 'one pass for all of them');
  for (const el of h.cells.filter((c) => c.dataset.pingDot == null)) assert.equal(el.textContent, '...');
  // the TCP results come in one by one, then every real delay is being measured: still one pass in that frame
  h.state.pings.s1 = { tcp: { ok: true, ms: 120 } };
  h.ctx.applyPingDisplays('s1');
  h.state.pings.s2 = { tcp: { ok: false } };
  h.ctx.applyPingDisplays('s2');
  h.state.pings.c1 = { tcp: { ok: true, ms: 700 } };
  h.ctx.applyPingDisplays('c1');
  ids.forEach((id) => h.ctx.setPhasePending(id, 'data-ping-real'));
  assert.equal(h.frames.run(), 1);
  assert.equal(h.scans.length, 2);
  const s1 = h.cells.filter((c) => c.dataset.ping === 's1' || c.dataset.pingReal === 's1');
  assert.deepEqual(s1.map((c) => c.textContent), ['120', '...', '120', '...'], 'TCP painted, the phase being measured says so — in the card and the picker row alike');
  // the real delays, all at once (ping:realMany): one pass; every cell as a redraw would draw it
  h.state.pings.s1.real = { ok: true, ms: 300 };
  h.state.pings.s2.real = { ok: false };
  h.state.pings.c1.real = { ok: true, ms: 90 };
  h.state.pings.s1.upload = { ok: true, ms: 650 };
  ids.forEach((id) => h.ctx.applyPingDisplays(id));
  assert.equal(h.frames.run(), 1);
  assert.equal(h.scans.length, 3);
  for (const el of h.cells) assert.deepEqual([el.dataset.pingDot != null ? '' : el.textContent, classes(el)], drawnCell(h.ctx, el), JSON.stringify(el.dataset));
  // a frame with nothing to paint scans nothing
  assert.equal(h.frames.run(), 0);
  assert.equal(h.scans.length, 3);
  // pingMany keeps its shape: pending marks, the TCP calls, the phase, the results (tests/groupFastest.test.js runs it)
  assert.match(fnSource('pingMany'), /ids\.forEach\(setPingPending\);\n\s*await Promise\.all\(ids\.map\(pingTcpOnly\)\);\n\s*ids\.forEach\(\(id\) => setPhasePending\(id, 'data-ping-real'\)\);/);
});

/* ------------------------------------ U8 ------------------------------------ */

test('U8: a card asks t() for its words once per language, not a dozen times per card; it carries no handler and no menu of its own', () => {
  const asked = [];
  const ctx = compile(['serverCard', 'cardWords', 'srvTags', 'escapeHtml'], {
    state: { pings: {}, selectedServerId: null, activeServerId: null, connected: false },
    document: { createElement: fakeEl }, window: { i18n: { lang: 'en' } },
    t: (k) => { asked.push(k); return k + '!'; }, sfTable: () => ({}), pingResultLabel: () => ({ txt: '—', cls: '' }), usageLabel: () => '',
    connectGlyph: (b) => b, Object, String
  });
  const cards = SERVERS.map((s) => ctx.serverCard(s));
  assert.equal(asked.length, 11, 'the words of the first card, and no more for the next four');
  ctx.window.i18n.lang = 'fa';
  ctx.serverCard(SERVERS[0]);
  assert.equal(asked.length, 22, 'another language: asked again, once');
  const html = cards[0].innerHTML;
  assert.match(html, /title="btn\.quickPing!">⚡<\/button>/);
  assert.match(html, /<span class="stat" title="ping\.tcp!">/);
  assert.match(html, /aria-controls="srvMenu" data-i18n-title="srv\.more" title="srv\.more!">⋯<\/button>/);
  assert.doesNotMatch(html, /srv-menu|edit-srv|del-srv|copy-srv|qr-srv/, 'no menu of its own');
  assert.equal((html.match(/<(span|div|b|i|button)\b/g) || []).length, 21, 'twenty-one elements in the card besides itself (thirty-one before)');
  assert.ok(cards.every((c) => c.onclick === null && Object.values(c.parts).every((p) => p.onclick === null)), 'no handler on a card or its parts');
});

test('U8: one listener answers every card by what was clicked; the shared menu does its four on the server it opened for', () => {
  const calls = [];
  const ctx = compile(['onServerListClick'], {
    selectServer: (id) => calls.push(['select', id]), pingServer: (id) => calls.push(['ping', id]), connect: (id) => calls.push(['connect', id]),
    clearUsageFor: (id) => calls.push(['clearUsage', id])
  });
  /** A click on the part matching `hit` (and what contains it) of card `id`. */
  const click = (id, ...hits) => {
    const card = { dataset: { srvId: id } };
    let stopped = false;
    ctx.onServerListClick({
      target: { closest: (sel) => (sel === '.server-card[data-srv-id]' ? card : hits.includes(sel) ? {} : null) },
      stopPropagation: () => { stopped = true; }
    });
    return stopped;
  };
  assert.equal(click('a', '.srv-info'), false);
  assert.equal(click('b', '.proto-badge'), false);
  assert.equal(click('c', '.ping-srv'), true);
  assert.equal(click('d', '.connect-srv'), true);
  assert.equal(click('e', '.srv-usage'), true);
  assert.equal(click('f', '.srv-more-btn'), false, 'the ⋯ is the document’s (openMoreMenu)');
  assert.equal(click('g', '.stat-group'), false, 'a figure does nothing');
  ctx.onServerListClick({ target: { closest: () => null } });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['select', 'a'], ['select', 'b'], ['ping', 'c'], ['connect', 'd'], ['clearUsage', 'e']]);
  // the shared menu: its items by class, on the id it was filled with
  const wiring = rendererSource.sliceBetween("$('#srvMenu').addEventListener('click', (e) => {", '\n});');
  for (const [cls, fn] of [['edit-srv', 'openEdit'], ['copy-srv', 'copyServerLink'], ['qr-srv', 'showServerQr'], ['del-srv', 'deleteServer']]) {
    assert.ok(wiring.includes(`if (item.classList.contains('${cls}')) ${fn}(id);`), cls);
  }
  assert.match(fnSource('renderServers'), /closeSrvMenu\(\);/, 'a redraw closes it with its card');
});

test('U8: a long list is built a slice now and a slice a frame — in order, all of it; a reveal builds the rest at once; a redraw drops the old slices', () => {
  const frames = fakeFrames();
  const built = [];
  const ctx = compile(['appendCards', 'nextCardSlice', 'flushCards'], {
    requestAnimationFrame: frames.requestAnimationFrame,
    serverCard: (s) => { built.push(s.id); return { id: s.id }; }
  }, rendererSource.constOf('CARD_SLICE') + 'var cardSlices = []; var cardFrame = 0;');
  const items = Array.from({ length: 150 }, (_, i) => ({ id: 's' + i }));
  const box = fakeEl('div');
  ctx.appendCards(box, items);
  assert.equal(box.children.length, 60, 'a window’s worth and more, at once');
  frames.run();
  assert.equal(box.children.length, 120);
  frames.run();
  assert.equal(box.children.length, 150);
  assert.deepEqual(box.children.map((c) => c.id), items.map((s) => s.id), 'every card once, in the list’s order');
  assert.equal(frames.pending(), 0);
  // a reveal while slices are still to come: built now
  const other = fakeEl('div');
  ctx.appendCards(other, items);
  ctx.flushCards();
  assert.equal(other.children.length, 150);
  frames.run();
  assert.equal(other.children.length, 150, 'and not twice');
  // a short list is whole at once, with no frame asked for
  const small = fakeEl('div');
  ctx.appendCards(small, items.slice(0, 7));
  assert.equal(small.children.length, 7);
  assert.equal(frames.pending(), 0);
  // a redraw empties the queue (renderServers: cardSlices.length = 0): the old box gets nothing more
  const old = fakeEl('div');
  ctx.appendCards(old, items);
  vm.runInContext('cardSlices.length = 0;', ctx);
  frames.run();
  assert.equal(old.children.length, 60);
  assert.match(fnSource('renderServers'), /cardSlices\.length = 0;/);
  assert.match(fnSource('revealServer'), /flushCards\(\);[^\n]*\n\s*flashInto\(/);
});

/* ------------------------------------ U10 ------------------------------------ */

function logHarness() {
  const frames = fakeFrames();
  const box = fakeEl('pre');
  box.childNodes = box.children;
  box.scrollTop = 0; box.clientHeight = 100;
  Object.defineProperty(box, 'scrollHeight', { get: () => box.children.length * 10 });
  box.removeChild = (c) => { box.children.splice(box.children.indexOf(c), 1); };
  const fragAppend = box.appendChild;
  box.appendChild = (c) => { if (c.isFragment) { for (const x of c.children) fragAppend(x); } else fragAppend(c); return c; };
  const logs = { classList: { contains: () => logs.active } , active: true };
  const ctx = compile(['appendLog', 'flushLog', 'followLog'], {
    requestAnimationFrame: frames.requestAnimationFrame,
    $: (sel) => (sel === '#logBox' ? box : sel === '#view-logs' ? logs : null),
    document: { createElement: fakeEl, createDocumentFragment: () => Object.assign(fakeEl('#fragment'), { isFragment: true }) }
  }, 'const MAX_LOG_LINES = 500;\nvar logQueue = [];\nvar logFrame = 0;\nvar logFollow = true;');
  return { ctx, frames, box, logs };
}

test('U10: a burst of log lines is one write per frame — trimmed to the cap, at the newest line only while shown and followed', () => {
  const h = logHarness();
  for (let i = 0; i < 40; i++) h.ctx.appendLog('line ' + i, i % 2 ? 'warn' : 'log');
  assert.equal(h.box.children.length, 0, 'nothing written before the frame');
  assert.equal(h.frames.pending(), 1, 'one frame for the burst');
  h.frames.run();
  assert.deepEqual(h.box.children.map((c) => [c.className, c.textContent]).slice(0, 2), [['log-log', 'line 0'], ['log-warn', 'line 1']]);
  assert.equal(h.box.children.length, 40);
  assert.equal(h.box.scrollTop, 400, 'followed: at the newest line');
  // over the cap in one burst: the newest MAX_LOG_LINES, as line-by-line trimming kept
  for (let i = 0; i < 1200; i++) h.ctx.appendLog('more ' + i);
  h.frames.run();
  assert.equal(h.box.children.length, 500);
  assert.equal(h.box.children.at(-1).textContent, 'more 1199');
  assert.equal(h.box.children[0].textContent, 'more 700');
  // a reader who scrolled up is not pulled away; the Logs page not shown is not scrolled
  vm.runInContext('logFollow = false', h.ctx);
  h.box.scrollTop = 120;
  h.ctx.appendLog('x');
  h.frames.run();
  assert.equal(h.box.scrollTop, 120);
  vm.runInContext('logFollow = true', h.ctx);
  h.logs.active = false;
  h.ctx.appendLog('y');
  h.frames.run();
  assert.equal(h.box.scrollTop, 120);
  assert.equal(h.box.children.at(-1).textContent, 'y', 'written all the same');
  // Clear drops what waits for the frame too
  assert.match(APP, /\$\('#btnClearLogs'\)\.onclick = \(\) => \{ logQueue\.length = 0; \$\('#logBox'\)\.innerHTML = ''; logFollow = true; \};/);
});

/* ------------------------------------ U11 ------------------------------------ */

test('U11: the sparkline measures its canvas once, keeps its bitmap, reads the colours once per theme — and draws nothing for nobody', () => {
  const counts = { rect: 0, style: 0, width: 0, clear: 0 };
  let w = 360, h = 112;
  const ctx2d = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === 'clearRect' ? () => { counts.clear++; } : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  let cw = 0, ch = 0;
  const canvas = {
    getContext: () => ctx2d,
    getBoundingClientRect: () => { counts.rect++; return { width: w, height: h }; },
    get width() { return cw; }, set width(v) { counts.width++; cw = v; },
    get height() { return ch; }, set height(v) { ch = v; }
  };
  const home = { active: true, classList: { contains: () => home.active } };
  const document = { hidden: false, documentElement: {} };
  const ctx = compile(['drawSpark', 'sparkTokens', 'fmtSpeed', 'fmtBytes'], {
    $: (sel) => (sel === '#speedSpark' ? canvas : sel === '#view-home' ? home : { textContent: '' }),
    document, window: { devicePixelRatio: 2 },
    getComputedStyle: () => { counts.style++; return { getPropertyValue: (k) => ({ '--line': '#333', '--accent': '#09f', '--ok': '#0c6' })[k] || '' }; },
    Math, Date, Number
  }, 'var hist = { down: [1000, 5000], up: [200, 300], time: [Date.now() - 2000, Date.now()] };\nvar spark = { w: 0, h: 0, colors: null };');
  for (let i = 0; i < 5; i++) ctx.drawSpark();
  assert.deepEqual([counts.rect, counts.style, counts.width, counts.clear], [1, 1, 1, 5], 'five ticks: one measure, one style read, one bitmap, cleared each time');
  assert.deepEqual([cw, ch], [720, 224]);
  ctx.sparkTokens();   // the theme or the skin changed
  ctx.drawSpark();
  assert.equal(counts.style, 2);
  vm.runInContext('spark.w = 0', ctx);   // the observer: a new size
  w = 300;
  ctx.drawSpark();
  assert.deepEqual([counts.rect, counts.width, cw], [2, 2, 600]);
  // hidden, or Home not on screen: not even measured
  document.hidden = true;
  ctx.drawSpark();
  document.hidden = false;
  home.active = false;
  ctx.drawSpark();
  assert.deepEqual([counts.rect, counts.clear], [2, 7]);
  assert.match(APP, /new ResizeObserver\(\(\) => \{ spark\.w = 0; drawSpark\(\); \}\)\.observe\(\$\('#speedSpark'\)\);/);
  for (const f of ['applyTheme', 'applySkin']) assert.match(fnSource(f), /sparkTokens\(\);\n\s*drawSpark\(\);/, f);
});

/* ------------------------------------ U15 / U17 ------------------------------------ */

test('U15: every key the renderer sets on `state` is declared in its literal', () => {
  const at = APP.indexOf('\nconst state = {');
  assert.ok(at > -1);
  const literal = APP.slice(at, APP.indexOf('\n};', at));
  const declared = new Set([...literal.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]));
  const assigned = new Set([...APP.matchAll(/\bstate\.(\w+)\s*(?:=(?!=)|\+\+|--|\+=|-=)/g)].map((m) => m[1]));
  assert.ok(assigned.size > 30, `found ${assigned.size}`);
  assert.deepEqual([...assigned].filter((k) => !declared.has(k)), [], 'assigned but not declared');
});

test('U17: after subscriptions are added, the two lists are read together, not one after the other; the core versions at once off the router', () => {
  assert.match(fnSource('smartImport'), /const \[subs, servers\] = await Promise\.all\(\[window\.api\.listSubs\(\), window\.api\.listServers\(\)\]\);/);
  assert.match(fnSource('refreshXrayVersion'), /if \(state\.flavor === 'openwrt'\) \{ for \(const id of CORE_KEYS\) await ask\(id\); \}\n\s*else await Promise\.all\(CORE_KEYS\.map\(ask\)\);/);
});
