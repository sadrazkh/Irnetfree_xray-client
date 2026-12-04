'use strict';
/**
 * ui.js (plan 03 Part C step C1, UI-13): the renderer's shared helpers, loaded
 * right after i18n.js, before every other script. Run here in a vm over a
 * small fake page, as the page runs it: a classic script whose top-level names
 * every later script shares, and window.IRNF_UI for the modules that keep
 * their own scope.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const rendererSource = require('./rendererSource');

function page() {
  const made = [];
  const node = (tag) => {
    const n = { tag, className: '', textContent: '', attrs: {}, children: [], type: '' };
    n.setAttribute = (k, v) => { n.attrs[k] = String(v); };
    n.append = (...c) => { n.children.push(...c); };
    return n;
  };
  const toastEl = node('div');
  const ctx = {
    document: {
      documentElement: { lang: 'en' },
      createElement: (tag) => { const n = node(tag); made.push(n); return n; },
      querySelector: (sel) => (sel === '#toast' ? toastEl : null),
      querySelectorAll: () => []
    },
    setTimeout: () => 1, clearTimeout: () => {}, made, toastEl
  };
  ctx.window = ctx;
  ctx.i18n = { lang: 'en', t: (k) => ({ 'sub.days': 'days', 'sub.hours': 'hours', 'sub.mins': 'min' })[k] || k };
  vm.createContext(ctx);
  vm.runInContext(rendererSource.file('ui.js'), ctx, { filename: 'ui.js' });
  return ctx;
}

test('index.html loads ui.js right after i18n.js, before every other script but the theme boot', () => {
  const names = rendererSource.files().map((f) => f.name);
  assert.deepEqual(names.slice(0, 3), ['theme-boot.js', 'i18n.js', 'ui.js'], names.join(', '));
  assert.equal(names[names.length - 1], 'app.js');
});

test('bytesText: binary units with one decimal, up to PB — 2**50 bytes is 1.0 PB, not 1024.0 TB', () => {
  const { IRNF_UI } = page();
  assert.equal(IRNF_UI.bytesText(2 ** 50), '1.0 PB');
  assert.equal(IRNF_UI.bytesText(2 ** 40), '1.0 TB');
  assert.equal(IRNF_UI.bytesText(1023), '1023 B');
  assert.equal(IRNF_UI.bytesText(1536), '1.5 KB');
  assert.equal(IRNF_UI.bytesText('junk'), '0 B');
  assert.equal(IRNF_UI.rateText(2048), '2.0 KB/s');
});

test('the page’s globals and window.IRNF_UI are the same functions', () => {
  const ctx = page();
  const g = (name) => vm.runInContext(name, ctx);
  assert.equal(ctx.IRNF_UI.bytesText, g('fmtBytes'));
  assert.equal(ctx.IRNF_UI.rateText, g('fmtSpeed'));
  assert.equal(ctx.IRNF_UI.escapeHtml, g('escapeHtml'));
  assert.equal(ctx.IRNF_UI.t, g('t'));
  assert.ok(Object.isFrozen(ctx.IRNF_UI));
  for (const name of ['$', '$$', 't', 'toast', 'toastAction', 'pingClass', 'fmtBytes', 'fmtSpeed', 'fmtDuration', 'subUsageHtml', 'timeAgo', 'flagEmoji', 'escapeHtml']) {
    assert.equal(typeof g(name), 'function', name);
  }
});

test('the other helpers: fill, lang, el, button, ltr, escapeHtml, t', () => {
  const ctx = page();
  const UI = ctx.IRNF_UI;
  assert.equal(UI.fill('{a} of {b}, {c}', { a: 1, b: 'two' }), '1 of two, {c}');
  assert.equal(UI.lang(), 'en');
  const n = UI.el('span', 'pill', 0);
  assert.deepEqual([n.tag, n.className, n.textContent], ['span', 'pill', '0']);
  assert.equal(UI.el('div', null, '').textContent, '');
  const b = UI.button('btn small', 'Go');
  assert.deepEqual([b.tag, b.type, b.className, b.textContent], ['button', 'button', 'btn small', 'Go']);
  assert.equal(UI.ltr(n).attrs.dir, 'ltr');
  assert.equal(UI.escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(UI.t('sub.days'), 'days');
  assert.equal(vm.runInContext('fmtDuration(2 * 86400)', ctx), '2 days');
});

test('toast writes the message into #toast and shows it', () => {
  const ctx = page();
  vm.runInContext("toast('saved', 'ok')", ctx);
  assert.equal(ctx.toastEl.textContent, 'saved');
  assert.equal(ctx.toastEl.className, 'toast show ok');
});

/**
 * The modules converted to ui.js's helpers (one per commit, plan 03 U13): no
 * byte formatter of their own (theirs stopped at TB), the shared one instead.
 */
const CONVERTED = ['connections.js', 'multiWan.js', 'siteUsage.js', 'lanUsers.js'];
test('the converted modules take their helpers from window.IRNF_UI and keep no byte formatter of their own', () => {
  for (const name of CONVERTED) {
    const src = rendererSource.file(name);
    assert.match(src, /= window\.IRNF_UI;/, name);
    assert.doesNotMatch(src, /const units = \[/, `${name} formats bytes itself again`);
    assert.doesNotMatch(src, /function bytesText\(/, name);
    const names = rendererSource.files().map((f) => f.name);
    assert.ok(names.indexOf('ui.js') < names.indexOf(name), `${name} loads after ui.js`);
  }
});
