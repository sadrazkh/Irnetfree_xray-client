'use strict';
/**
 * v1.51.0: the editor's dialMode card (src/renderer/dialModeCard.js) — a
 * dialMode chosen part by part, the text beside it, one's own names and
 * ready-made values, "find a way that works" — and the channel that measures
 * one dialMode for the server being edited (src/main/dialModeTry.js). The
 * card runs in a vm over a fake page; no core starts and no socket opens.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const SF = require('../src/renderer/serverFields');
const DM = require('../src/renderer/dialMode');
const { parseLink } = require('../src/main/parser');
const { tryDialMode, tryRecord } = require('../src/main/dialModeTry');
const rendererSource = require('./rendererSource');
const { fakeEl, all, one, hasClass } = require('./fakeDom');

const R = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const fnSource = (name) => rendererSource.fn(name, { cut: 'column0' });
const UUID = '00000000-0000-4000-8000-0000000000d3';
const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = () => new Promise((r) => setImmediate(r));

const TR = (() => {
  const ctx = { window: {}, document: { documentElement: {}, querySelectorAll: () => [] } };
  vm.runInNewContext(R('src', 'renderer', 'i18n.js'), ctx);
  return (lang, key) => { ctx.window.i18n.applyI18n(lang); return ctx.window.i18n.t(key); };
})();
const en = (k) => TR('en', k);

/** The card over a draft: `settings` the window's, `tryIt` the host's answer to dialmode:try. */
function harness({ dialMode = '', settings = {}, platform = 'linux', tryIt, draft = {}, isNew = false, problem = null } = {}) {
  const calls = { saved: [], tries: [], toasts: [], problems: [] };
  const ctx = vm.createContext({
    window: { ServerFields: SF, DialMode: DM, api: { tryDialMode: async (req) => { calls.tries.push(plain(req)); return tryIt ? tryIt(req) : { ok: true, ms: 100 }; } } },
    document: { createElement: fakeEl }, state: { settings, platform, editingId: 'srv1' },
    t: en, toast: (m, k) => calls.toasts.push([m, k]), renderEditTabs() {}, absorbSimple() { calls.absorbed = true; }, draftProblem: () => problem,
    showDraftProblem: (p) => calls.problems.push(p),
    saveSettings: async (partial, opts) => { calls.saved.push([plain(partial), plain(opts || null)]); Object.assign(ctx.state.settings, plain(partial)); },
    crypto: crypto.webcrypto, JSON, String, Array, Object, Number, Math, Set, Promise
  });
  vm.runInContext([
    `let editView = 'pro'; let editNew = ${!!isNew}; let editBad = null;`,
    ...['sfTable', 'appendSome', 'edNode', 'draftCtx', 'masqueWarpOn', 'fieldLabel', 'fieldHint', 'dialModeChips', 'draftFields'].map(fnSource),
    rendererSource.file('dialModeCard.js'),
    'function draw() { return dialModeCard(window.ServerFields.FIELDS.find((f) => f.id === "dialMode")); }'
  ].join('\n'), Object.assign(ctx, { editDraft: null }));
  vm.runInContext('editDraft = ' + JSON.stringify(Object.assign({ protocol: 'vless', network: 'ws', security: 'tls', address: 'a.example', port: '443', dialMode }, draft)), ctx);
  let card = ctx.draw();
  const at = (key) => all(card, (e) => e.dataset.dm === key)[0] || null;
  return {
    ctx, calls, card: () => card, at,
    redraw: () => { card = ctx.draw(); return card; },
    text: () => vm.runInContext('editDraft.dialMode', ctx),
    click: (key) => { const b = at(key); assert.ok(b, 'no control ' + key); return b.onclick(); },
    type: (key, v) => { const i = at(key); assert.ok(i, 'no input ' + key); i.value = v; i.oninput(); },
    chips: () => (all(card, (e) => hasClass(e, 'ed-dm-read'))[0] || { children: [] }).children.map((c) => [hasClass(c, 'bad') ? 'bad' : (hasClass(c, 'pq') ? 'pq' : ''), c.textContent]),
    rows: () => all(card, (e) => hasClass(e, 'ed-dm-row')).map((r) => [r.children[0].textContent, r.children[1].textContent, r.children[2].textContent])
  };
}

test('model and compose: a dialMode in the builder’s parts and back; what the parts cannot say is "custom", kept as it is', () => {
  const base = { kind: 'decoy', method: 'hello', drop: 'auto', ttl: '', name: 'chatgpt.com', hex: '', cut: '', strict: false, transmitFile: false };
  for (const [v, m, back] of [
    ['', { kind: 'off' }, ''], ['  ', { kind: 'off' }, ''],
    ['oob.0,_,8', { kind: 'oob', list: '0,_,8' }], ['ttl.1,10', { kind: 'ttl', list: '1,10' }],
    ['Decoy222.auto.chatgpt.com', base], ['Decoy222.chatgpt.com', base, 'Decoy222.auto.chatgpt.com'],
    ['Decoy222.strict.transmitfile.cut3.17.chatgpt.com', Object.assign({}, base, { drop: 'ttl', ttl: '17', cut: 'cut3', strict: true, transmitFile: true })],
    ['Decoy222.swap.md5.chatgpt.com', Object.assign({}, base, { method: 'swap', drop: 'md5' })],
    ['Decoy222.hostname.auto-ipopt.chatgpt.com', Object.assign({}, base, { method: 'swap' }), 'Decoy222.swap.auto.chatgpt.com'],
    ['Decoy222.cut4.hex.0x1603010001AB', Object.assign({}, base, { method: 'hex', name: '', hex: '1603010001ab', cut: 'cut4' }), 'Decoy222.cut4.hex.auto.1603010001ab'],
    ['oob4.0', { kind: 'custom', text: 'oob4.0' }], ['oob.0;ttl.1', { kind: 'custom', text: 'oob.0;ttl.1' }], ['nope', { kind: 'custom', text: 'nope' }]
  ]) {
    assert.deepEqual(DM.model(v), m, v);
    assert.equal(DM.compose(DM.model(v)), back === undefined ? v : back, v);
  }
  // what does not go together is left out; what is missing stays in the text for the core's own reason
  const c = (o) => DM.compose(Object.assign({}, base, o));
  assert.equal(c({ method: 'swap', cut: 'cut3' }), 'Decoy222.swap.auto.chatgpt.com', 'a cut goes with hello or hex only');
  assert.equal(c({ method: 'embed', drop: 'md5' }), 'Decoy222.embed.auto.chatgpt.com', 'embed: auto or a TTL');
  assert.equal(c({ method: 'embed', drop: 'ttl', ttl: '3' }), 'Decoy222.embed.3.chatgpt.com');
  for (const bad of [c({ name: '' }), c({ drop: 'ttl', ttl: '' }), c({ drop: 'ttl', ttl: '300' }), c({ method: 'hex', hex: '16' }), DM.compose({ kind: 'oob', list: '' })]) assert.ok((DM.parse(bad) || {}).bad, bad);
  // every way the builder can write is one the newest core reads as it was meant
  for (const method of DM.METHODS) for (const drop of ['auto', 'ipopt', 'md5', 'ttl']) for (const cut of ['', 'cut3', 'cut4']) for (const on of [false, true]) {
    const m = Object.assign({}, base, { method, drop, ttl: '9', cut, strict: on, transmitFile: on, name: 'cut4.strict.example', hex: '1603010001ab' });
    const d = DM.parse(DM.compose(m)).decoy;
    assert.deepEqual([d.method, d.strict, d.transmitFile, d.name || d.hex], [method, on, on, method === 'hex' ? m.hex : m.name], DM.compose(m));
    assert.equal(d.cut, DM.CUT_METHODS.includes(method) ? cut : '');
    assert.equal(d.drop, method === 'embed' && drop !== 'ttl' ? 'auto' : drop);
  }
});

test('one’s own names and ready-made values are kept clean: host names with a dot, values the core takes, none twice', () => {
  assert.deepEqual(DM.ownNames(['A.Example', 'a.example ', 'chatgpt.com', 'nodot', '1.2.3.4', 'b_c.example', 7, 'b.example']), ['a.example', 'b.example']);
  assert.deepEqual(DM.ownNames(undefined), []);
  assert.equal(DM.ownNames(Array.from({ length: 90 }, (_, i) => `n${i}.example`)).length, DM.OWN_MAX);
  assert.deepEqual(DM.ownPresets([{ name: ' Home ', value: ' oob.0 ' }, { value: 'ttl.10' }, { name: 'x', value: 'oob.300' }, { name: 'again', value: 'oob.0' }, null, 'oob.0']),
    [{ name: 'Home', value: 'oob.0' }, { name: 'ttl.10', value: 'ttl.10' }]);
  for (const n of DM.NAMES) assert.ok(DM.validName(n), n);
});

test('the card: off shows only the kinds and the ready-made values; Decoy222 starts with a name and builds the text as its parts are picked', () => {
  const h = harness();
  assert.equal(h.at('raw'), null, 'off: no text to edit');
  assert.ok(h.at('p-Decoy222.auto.chatgpt.com') && h.at('p-oob.0'), 'PattNG’s ready-made ones');
  assert.equal(h.at('find'), null);
  h.click('kind:decoy');
  assert.equal(h.text(), 'Decoy222.auto.chatgpt.com');
  h.click('n-www.speedtest.net');
  assert.equal(h.text(), 'Decoy222.auto.www.speedtest.net');
  assert.equal(h.at('raw').value, h.text(), 'the text under the parts follows them');
  h.click('m-swap');
  h.click('drop:ttl');
  assert.equal(h.text(), 'Decoy222.swap.10.www.speedtest.net');
  h.type('ttl', '17');
  assert.equal(h.text(), 'Decoy222.swap.17.www.speedtest.net');
  assert.equal(h.at('cut:cut3'), null, 'swap takes no cut');
  h.click('m-hello');
  h.click('cut:cut3');
  h.at('strict').checked = true; h.at('strict').onchange();
  assert.equal(h.text(), 'Decoy222.strict.cut3.17.www.speedtest.net');
  assert.ok(h.chips().some((c) => c[1] === en('edit.dm.cutSince').replace('{cut}', 'cut3')));
  h.click('m-embed');
  assert.deepEqual([h.at('drop:md5'), h.at('drop:ipopt')], [null, null], 'embed: auto or a TTL');
  h.click('m-hex');
  assert.equal(h.at('name'), null, 'hex takes bytes, not a name');
  h.type('hex', '0x1603 010001 AB');
  assert.equal(h.text(), 'Decoy222.strict.cut3.hex.17.1603010001AB');
  // off, and back on: what was chosen is still there
  h.click('kind:off');
  assert.equal(h.text(), '');
  h.click('kind:decoy');
  assert.equal(h.text(), 'Decoy222.strict.cut3.hex.17.1603010001AB');
  h.click('kind:oob');
  h.type('list', '0, _, 8');
  assert.equal(h.text(), 'oob.0,_,8');
  h.click('kind:ttl');
  assert.equal(h.text(), 'ttl.10');
  h.click('kind:custom');
  h.type('raw', 'oob.0;ttl.1,10');
  assert.equal(h.text(), 'oob.0;ttl.1,10');
  h.redraw();
  assert.equal(h.at('kind:custom').attrs['aria-checked'], 'true', 'another tab and back: still custom');
});

test('the text is free to edit: the parts follow a value the core takes, wait while it is not one, and say why', () => {
  const h = harness({ dialMode: 'Decoy222.auto.chatgpt.com' });
  const raw = h.at('raw');
  h.type('raw', 'Decoy222.chatgpt');
  assert.deepEqual(h.chips(), [['bad', '✗ ' + en('edit.err.dialModeDecoy')]]);
  assert.equal(h.at('name').value, 'chatgpt.com', 'the parts wait');
  h.type('raw', 'Decoy222.post.a.example');
  assert.equal(h.at('raw'), raw, 'the input typed in is never replaced');
  assert.deepEqual([h.at('name').value, h.at('m-post').attrs['aria-checked']], ['a.example', 'true']);
  assert.equal(h.text(), 'Decoy222.post.a.example', 'as it was typed');
  h.type('raw', 'ttl.5');
  assert.equal(h.at('kind:ttl').attrs['aria-checked'], 'true');
  assert.equal(h.at('list').value, '5');
  h.type('raw', '');
  assert.ok(h.at('raw'), 'emptied to type another: still there');
  h.at('raw').onchange();
  assert.equal(h.at('kind:off').attrs['aria-checked'], 'true');
  // a name typed by hand
  const n = harness({ dialMode: 'Decoy222.auto.chatgpt.com' });
  n.type('name', '');
  assert.equal((DM.parse(n.text()) || {}).bad, 'decoy', 'no name: refused by name, not silently off');
  n.type('name', ' My.Example ');
  assert.equal(n.text(), 'Decoy222.auto.My.Example');
});

test('under the text, what Xray-PattN reads of it and what this system makes of it', () => {
  const dec = en('edit.dm.decoy').replace('{name}', 'chatgpt.com');
  const on = (platform, dialMode) => harness({ platform, dialMode }).chips();
  assert.deepEqual(on('linux', 'oob.0;ttl.1,10'), [['', en('edit.dm.oob').replace('{n}', '1')], ['', en('edit.dm.ttl').replace('{n}', '2')]]);
  assert.deepEqual(on('linux', 'Decoy222.embed.chatgpt.com'), [['pq', dec], ['', en('edit.dm.needsNew')]]);
  assert.deepEqual(on('linux', 'Decoy222.hostname.auto.chatgpt.com'), [['pq', dec], ['', en('edit.dm.oldWords')]]);
  assert.deepEqual(on('linux', 'Decoy222.cut4.chatgpt.com'), [['pq', dec], ['', en('edit.dm.cutSince').replace('{cut}', 'cut4')]]);
  assert.deepEqual(on('darwin', 'Decoy222.chatgpt.com'), [['pq', dec], ['bad', en('edit.dm.macEmbed')]]);
  assert.deepEqual(on('darwin', 'Decoy222.embed.chatgpt.com'), [['pq', dec], ['', en('edit.dm.needsNew')]], 'embed runs on macOS');
  assert.deepEqual(on('win32', 'Decoy222.transmitfile.auto.chatgpt.com'), [['pq', dec], ['', en('edit.dm.winTransmit')]]);
  assert.deepEqual(on('win32', 'Decoy222.transmitfile.md5.chatgpt.com'), [['pq', dec], ['bad', en('edit.dm.winMd5')]]);
  assert.deepEqual(on('win32', 'Decoy222.auto.chatgpt.com'), [['pq', dec], ['', en('edit.dm.winDivert')]]);
  // the TransmitFile switch is Windows' own — and wherever a value already has it
  assert.equal(harness({ dialMode: 'Decoy222.auto.chatgpt.com' }).at('transmitFile'), null);
  assert.ok(harness({ dialMode: 'Decoy222.auto.chatgpt.com', platform: 'win32' }).at('transmitFile'));
  assert.ok(harness({ dialMode: 'Decoy222.transmitfile.auto.chatgpt.com' }).at('transmitFile'));
});

test('one’s own: a name kept and taken off, a value saved under a name and picked again — in the settings, silently', async () => {
  const h = harness({ dialMode: 'Decoy222.auto.chatgpt.com', settings: { dialModeNames: ['old.example'] } });
  assert.equal(h.at('keep').disabled, true, 'a name already offered is not kept again');
  h.type('name', 'mine.example');
  assert.equal(h.at('keep').disabled, false);
  h.click('keep');
  await tick();
  assert.deepEqual(h.calls.saved.pop(), [{ dialModeNames: ['mine.example', 'old.example'] }, { silent: true }]);
  assert.ok(h.at('n-mine.example') && h.at('x-n-mine.example'), 'offered now, with its ×');
  assert.equal(h.at('x-n-chatgpt.com'), null, 'the built-in ones stay');
  h.click('x-n-old.example');
  await tick();
  assert.deepEqual(h.calls.saved.pop()[0], { dialModeNames: ['mine.example'] });
  h.click('save');
  h.type('presetName', 'Home');
  h.click('saveOk');
  await tick();
  assert.deepEqual(h.calls.saved.pop()[0], { dialModePresets: [{ name: 'Home', value: 'Decoy222.auto.mine.example' }] });
  h.click('p-oob.0');
  assert.equal(h.text(), 'oob.0');
  const mine = h.at('p-Decoy222.auto.mine.example');
  assert.equal(mine.textContent, 'Home');
  mine.onclick();
  assert.equal(h.text(), 'Decoy222.auto.mine.example');
  h.click('x-p-Decoy222.auto.mine.example');
  await tick();
  assert.deepEqual(h.calls.saved.pop()[0], { dialModePresets: [] });
  // a value the core refuses is not kept
  h.type('raw', 'Decoy222.x');
  h.click('save');
  assert.deepEqual(h.calls.toasts.pop(), [en('edit.err.dialModeDecoy'), 'err']);
  assert.equal(h.at('presetName'), null);
  // the first decoy a person picks starts with a name of their own
  const again = harness({ settings: { dialModeNames: ['mine.example'] } });
  again.click('kind:decoy');
  assert.equal(again.text(), 'Decoy222.auto.mine.example');
});

test('find a way that works: the plain server first, then each way with strict asked and the person’s own form offered; Use puts it in the text', async () => {
  const h = harness({ dialMode: 'Decoy222.swap.auto.chatgpt.com', tryIt: (req) => (req.dialMode === '' ? { ok: false, error: 'timeout' } : req.dialMode.includes('.md5.') ? { ok: true, ms: 91.4 } : { ok: false, error: 'timeout' }) });
  await h.click('find');
  assert.deepEqual(h.calls.tries.map((r) => r.dialMode), ['', 'Decoy222.strict.swap.auto.chatgpt.com', 'Decoy222.strict.auto.chatgpt.com', 'Decoy222.strict.cut3.auto.chatgpt.com', 'Decoy222.strict.md5.chatgpt.com',
    'Decoy222.strict.ipopt.chatgpt.com', 'Decoy222.strict.get.auto.chatgpt.com', 'Decoy222.strict.post.auto.chatgpt.com', 'Decoy222.strict.embed.auto.chatgpt.com'], 'the one chosen now, not twice');
  assert.deepEqual([h.calls.tries[1].id, h.calls.tries[1].fields.address, h.calls.tries[1].fields._dm], ['srv1', 'a.example', undefined]);
  assert.deepEqual(h.rows()[0], [en('edit.dm.plain'), '—', en('edit.dm.noAnswer')]);
  assert.deepEqual(h.rows()[4], [en('edit.dm.w.md5'), 'Decoy222.md5.chatgpt.com', '91 ms']);
  assert.ok(h.card().textContent.includes(en('edit.dm.some').replace('{ok}', '1').replace('{n}', '8')));
  const use = all(h.card(), (e) => e.dataset.dm === 'use');
  assert.equal(use.length, 1);
  use[0].onclick();
  assert.equal(h.text(), 'Decoy222.md5.chatgpt.com');
  assert.equal(h.rows().length, 9, 'the results stay to compare');
  // the names, with the way chosen: the one typed, one's own, then the built-in ones
  const n = harness({ dialMode: 'Decoy222.strict.17.first.example', settings: { dialModeNames: ['mine.example'] } });
  await n.click('findNames');
  assert.deepEqual(n.calls.tries.map((r) => r.dialMode).slice(0, 4), ['', 'Decoy222.strict.17.first.example', 'Decoy222.strict.17.mine.example', 'Decoy222.strict.17.chatgpt.com']);
  assert.equal(n.rows()[2][1], 'Decoy222.strict.17.mine.example', 'the person’s own strict is kept');
  // macOS tries embed alone; TransmitFile has no md5
  const mac = harness({ platform: 'darwin', dialMode: 'Decoy222.embed.auto.chatgpt.com' });
  await mac.click('find');
  assert.equal(mac.calls.tries.length, 2);
  const tf = harness({ platform: 'win32', dialMode: 'Decoy222.transmitfile.auto.chatgpt.com' });
  await tf.click('find');
  assert.ok(!tf.calls.tries.some((r) => /md5/.test(r.dialMode)) && tf.calls.tries.slice(1).every((r) => /^Decoy222\.strict\.transmitfile\./.test(r.dialMode)));
});

test('find: Stop, a closed editor and a missing Xray-PattN end it; the reason is said once; another field’s mistake is shown first', async () => {
  let release;
  const h = harness({ dialMode: 'Decoy222.auto.chatgpt.com', tryIt: () => new Promise((r) => { release = r; }) });
  const run = h.click('find');
  await tick();
  assert.deepEqual([h.at('find').hidden, h.at('stop').hidden], [true, false]);
  h.redraw();
  assert.equal(h.rows()[0][2], en('edit.dm.running'), 'another tab and back: the run is still shown');
  h.click('stop');
  release({ ok: true, ms: 50 });
  await run;
  assert.equal(h.calls.tries.length, 1);
  assert.deepEqual([h.at('find').hidden, h.at('stop').hidden], [false, true]);
  assert.equal(h.rows()[1][2], '—');
  const closed = harness({ dialMode: 'Decoy222.auto.chatgpt.com', tryIt: () => { vm.runInContext('editDraft = null', closed.ctx); return { ok: true, ms: 1 }; } });
  await closed.click('find');
  assert.equal(closed.calls.tries.length, 1);
  const none = harness({ dialMode: 'Decoy222.auto.chatgpt.com', tryIt: (r) => (r.dialMode ? { ok: false, why: 'noPattn' } : { ok: false, error: 'timeout' }) });
  await none.click('find');
  assert.equal(none.calls.tries.length, 2, 'none of the others would say anything else');
  assert.ok(none.card().textContent.includes(en('edit.dm.noPattn')));
  const plainOk = harness({ dialMode: 'Decoy222.auto.chatgpt.com', tryIt: (r) => (r.dialMode ? { ok: false, error: 'timeout' } : { ok: true, ms: 80 }) });
  await plainOk.click('find');
  assert.ok(plainOk.card().textContent.includes(en('edit.dm.noneButPlain')));
  const wrong = harness({ dialMode: 'Decoy222.auto.chatgpt.com', problem: { id: 'port', tab: 'basics', why: 'edit.err.number' } });
  await wrong.click('find');
  assert.deepEqual([wrong.calls.tries.length, wrong.calls.problems.length], [0, 1]);
  // a server not saved yet goes as a new one
  const fresh = harness({ dialMode: 'Decoy222.auto.chatgpt.com', isNew: true });
  await fresh.click('find');
  assert.deepEqual([fresh.calls.tries[0].id, fresh.calls.tries[0].fields.protocol], ['', 'vless']);
});

test('dialmode:try measures the stored server with the form’s fields and that dialMode, saves nothing, and never lets another core answer for Xray-PattN', async () => {
  const link = `vless://${UUID}@s.example.com:443?type=ws&security=tls&sni=s.example.com&path=%2Fw#S`;
  const server = Object.assign(parseLink(link), { id: 's1' });
  const before = JSON.stringify(server);
  const seen = [];
  const deps = (version, answer) => ({ servers: [server], platform: 'win32', pattnVersion: async () => version, measure: async (rec) => { seen.push(rec); return answer || { ok: true, ms: 42 }; } });
  const ask = (dialMode, more) => Object.assign({ id: 's1', fields: { address: 'edited.example' }, dialMode }, more);
  assert.deepEqual(await tryDialMode(ask('Decoy222.strict.auto.a.example'), deps('26.12.25')), { ok: true, ms: 42, error: '' });
  const rec = seen.pop();
  assert.deepEqual([rec.address, rec.outbound.streamSettings.sockopt.dialMode], ['edited.example', 'Decoy222.strict.auto.a.example']);
  assert.equal(JSON.stringify(server), before, 'the stored record is not touched');
  assert.deepEqual(await tryDialMode(ask(''), deps('')), { ok: true, ms: 42, error: '' }, 'the plain server needs no Xray-PattN');
  assert.equal((seen.pop().outbound.streamSettings.sockopt || {}).dialMode, undefined);
  assert.equal((await tryDialMode(ask('Decoy222.auto.a.example'), deps(''))).why, 'noPattn');
  const old = await tryDialMode(ask('Decoy222.auto.a.example'), deps('26.12.15'));
  assert.deepEqual([old.why, old.need, old.version], ['old', '26.12.20', '26.12.15'], 'Windows needs 26.12.20');
  assert.equal((await tryDialMode(ask('Decoy222.nope'), deps('26.12.25'))).why, 'bad');
  assert.equal(seen.length, 0, 'none of these was measured');
  assert.deepEqual(await tryDialMode(ask('oob.0'), deps('26.12.25', { ok: false, ms: -1, error: 'timeout' })), { ok: false, ms: null, error: 'timeout' });
  assert.equal((await tryDialMode({ id: 'gone', fields: {}, dialMode: '' }, deps('26.12.25'))).why, 'record');
  assert.equal((await tryDialMode({ id: '', fields: { protocol: 'vless' }, dialMode: '' }, deps('26.12.25'))).why, 'record', 'a new one with no address');
  const made = tryRecord({ id: '', fields: { protocol: 'vless', address: 'n.example', port: '443', uuid: UUID, network: 'ws', security: 'tls', sni: 'n.example' }, dialMode: 'ttl.10' }, []);
  assert.equal(made.outbound.streamSettings.sockopt.dialMode, 'ttl.10');
});

test('wired: both hosts serve dialmode:try with their own measure, both bridges carry it, the card is in both views, and its words are in both languages', () => {
  for (const [file, by] of [[R('src', 'main', 'main.js'), /ipcMain\.handle\('dialmode:try', \(e, req\) => tryDialMode\(req, \{/], [R('src', 'server', 'service.js'), /'dialmode:try': \(req\) => tryDialMode\(req, \{/]]) {
    assert.match(file, by);
    assert.match(file, /servers: store\.get\('servers', \[\]\), measure: testRecordDelay,/);
    assert.match(file, /xray\.resolveBin\('xray-pattn'\) \? \(await xray\.version\('xray-pattn'\)\) \|\| 'installed' : ''/);
  }
  assert.match(R('src', 'preload', 'preload.js'), /tryDialMode: \(req\) => ipcRenderer\.invoke\('dialmode:try', req\)/);
  assert.match(R('src', 'server', 'web-api.js'), /tryDialMode: \(req\) => invoke\('dialmode:try', req\)/);
  assert.match(fnSource('fieldNode'), /if \(fld\.id === 'dialMode'\) return dialModeCard\(fld\);/);
  assert.match(fnSource('renderSimpleExtras'), /appendSome\(dm, dialModeCard\(fld\)\)/);
  assert.match(R('src', 'renderer', 'index.html'), /<div class="ed-simple-dial" id="edSimpleDial" hidden><\/div>/);
  const { DEFAULT_SETTINGS } = require('../src/main/host/defaultSettings');
  assert.deepEqual([DEFAULT_SETTINGS.dialModeNames, DEFAULT_SETTINGS.dialModePresets], [[], []]);
  const { RECONNECT_KEYS } = require('../src/main/settingsMeta');
  assert.ok(!RECONNECT_KEYS.includes('dialModeNames') && !RECONNECT_KEYS.includes('dialModePresets'), 'only offered in the editor');
  const src = R('src', 'renderer', 'dialModeCard.js');
  const keys = new Set(['cutSince', 'oob', 'ttl', 'decoy', 'macEmbed', 'winDivert', 'winTransmit', 'winMd5', 'oldWords', 'needsNew', 'cut.none', 'cut.hint', 'oobList', 'ttlList', 'oobList.hint', 'ttlList.hint',
    'strict.hint', 'transmitFile.hint', 'drop.auto.embed', 'drop.ttl', ...DM.DROPS.map((d) => 'drop.' + d), ...DM.METHODS.map((m) => 'm.' + m), ...DM.ways({ name: 'a.example' }).map((w) => 'w.' + w.id)]);
  for (const k of ['off', 'decoy', 'oob', 'ttl', 'custom']) { keys.add('kind.' + k); keys.add('what.' + k); }
  for (const m of src.matchAll(/(?:dmText|label|toggle|hint\(dmText)\('([\w.]+)'/g)) if (!m[1].endsWith('.')) keys.add(m[1]);
  for (const k of keys) {
    const key = 'edit.dm.' + k;
    for (const lang of ['fa', 'en']) assert.notEqual(TR(lang, key), key, `${lang} has no '${key}'`);
    assert.doesNotMatch(TR('en', key), /[؀-ۿ]/, `en '${key}' is Persian`);
  }
});
