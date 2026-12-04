'use strict';
/**
 * A fake page for the renderer tests that build a dialog in a vm and read
 * back what it made (plan 07 of the 2026-12-03 audit, B17).
 *
 * Nine test files carry a fakeEl, in eight different bodies: each fakes only
 * what its own code under test touches, and its assertions lean on that (a
 * missing method throws, an unread property stays undefined). Only bodies that
 * were identical live here; a superset fake would quietly accept calls a test
 * meant to refuse. masqueUi.test.js and warpWgUi.test.js use it.
 *
 *   fakeEl(tag)               an element: children, classList, dataset, attributes,
 *                             textContent / innerHTML, querySelector (a stub span per selector)
 *   all(el, pred)             every element under `el`, itself included, that `pred` accepts
 *   one(el, pred, what)       the first of them; fails the test naming `what` if none
 *   hasClass(el, c)
 */
const assert = require('node:assert/strict');

const camel = (s) => s.replace(/-([a-z])/g, (m, c) => c.toUpperCase());

/** Enough of an element for edNode / appendSome and the code that reads back what they made. */
function fakeEl(tag) {
  const cls = new Set();
  const parts = {};
  const el = {
    tagName: String(tag || 'div').toUpperCase(), children: [], attrs: {}, dataset: {}, style: {},
    hidden: false, disabled: false, checked: false, value: '', id: '', title: '', html: '', _text: '',
    onclick: null, onchange: null, oninput: null,
    get className() { return [...cls].join(' '); },
    set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
    classList: {
      add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)), contains: (c) => cls.has(c),
      toggle: (c, on) => { const v = on === undefined ? !cls.has(c) : !!on; if (v) cls.add(c); else cls.delete(c); return v; }
    },
    get textContent() { return el._text + el.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
    set textContent(v) { el._text = String(v == null ? '' : v); el.children = []; },
    set innerHTML(v) { el.html = String(v); el.children = []; },
    get innerHTML() { return el.html; },
    setAttribute(k, v) {
      el.attrs[k] = String(v);
      if (k === 'disabled') el.disabled = true;
      if (k === 'id') el.id = String(v);
      if (k.startsWith('data-')) el.dataset[camel(k.slice(5))] = String(v);
    },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    appendChild(c) { el.children.push(c); return c; },
    append(...cs) { el.children.push(...cs.map((c) => (c && typeof c === 'object' ? c : String(c)))); },
    querySelector(sel) { return parts[sel] || (parts[sel] = fakeEl('span')); },
    remove() {}, scrollIntoView(o) { el.scrolled = o || true; }
  };
  return el;
}

/** Every element under `el` (itself included) that `pred` says yes to. */
function all(el, pred, out = []) {
  if (!el || typeof el !== 'object') return out;
  if (pred(el)) out.push(el);
  for (const c of el.children) all(c, pred, out);
  return out;
}
const one = (el, pred, what) => { const f = all(el, pred); assert.ok(f.length, `nothing found: ${what}`); return f[0]; };
const hasClass = (el, c) => el.className.split(/\s+/).includes(c);

module.exports = { fakeEl, all, one, hasClass };
