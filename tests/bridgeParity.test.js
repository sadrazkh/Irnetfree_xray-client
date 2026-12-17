'use strict';
/**
 * One renderer, two bridges: the desktop window gets `window.api` from
 * src/preload/preload.js (Electron IPC), a browser on the router or the
 * headless service from src/server/web-api.js (HTTP + SSE). A method added to
 * one and forgotten in the other is a button that does nothing on that side,
 * and nothing else says so (plan 03 task U14).
 *
 * The two method lists are read from the text of each file and checked against
 * what each file really exposes when it runs against fakes. Their difference
 * must be exactly the allow-list below, each entry with its reason.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { read } = require('./hostSource');

const PRELOAD = read('src/preload/preload.js');
const WEB = read('src/server/web-api.js');

/** Methods the desktop bridge alone has. The renderer guards each one (`if (window.api.x)`). */
const PRELOAD_ONLY = {
  cityArt: 'Only the Windows app reads its local city archive',
  setMini: 'Only Electron owns a resizable desktop window',
  takeDeepLinks: 'irnetfree:// links reach the desktop app from the OS; a browser page is never handed one',
  onDeepLink: 'the same: the event that a link has arrived',
  autostartCheck: 'the Windows logon task that starts the desktop app; a router has none',
  autostartRepoint: 'the same task pointed at this copy of the app (the banner’s button)'
};
/** Methods the web bridge alone has. */
const WEB_ONLY = {
  lanDevices: 'the devices on the router’s LAN; the desktop app is not a gateway',
  onConnSnapshot: 'the connection state sent first on every SSE (re)connect; the desktop window keeps its IPC open'
};

/**
 * The property names of the object literal whose `{` is at `open`, read at its
 * own depth only: strings, comments and nested brackets are stepped over.
 */
function objectKeys(src, open) {
  assert.equal(src[open], '{');
  const keys = [];
  let depth = 0;
  let expectKey = false;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i === -1) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      expectKey = false;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') { depth++; if (depth === 1) expectKey = true; continue; }
    if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) return keys; continue; }
    if (depth !== 1) continue;
    if (c === ',') { expectKey = true; continue; }
    if (/\s/.test(c)) continue;
    if (expectKey) {
      const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(src.slice(i));
      assert.ok(m, `not a "name:" property at …${src.slice(i, i + 40)}`);
      keys.push(m[1]);
      i += m[0].length - 1;
      expectKey = false;
    }
  }
  assert.fail('the object never closes');
}

function preloadText() {
  const at = PRELOAD.indexOf("contextBridge.exposeInMainWorld('api', {");
  assert.notEqual(at, -1, 'preload.js no longer exposes window.api');
  return objectKeys(PRELOAD, PRELOAD.indexOf('{', at));
}
function webText() {
  const at = WEB.indexOf('window.api = {');
  assert.notEqual(at, -1, 'web-api.js no longer sets window.api');
  return objectKeys(WEB, WEB.indexOf('{', at));
}

/** What each bridge really exposes, run against fakes: no Electron, no page, no network. */
function preloadRun() {
  let api = null;
  const electron = { contextBridge: { exposeInMainWorld: (name, obj) => { if (name === 'api') api = obj; } }, ipcRenderer: {} };
  vm.runInNewContext(PRELOAD, { require: (m) => { assert.equal(m, 'electron'); return electron; } });
  return Object.keys(api);
}
function webRun() {
  // no EventSource in the context: the bridge opens no event stream
  const window = {};
  vm.runInNewContext(WEB, { window, location: { search: '' }, URLSearchParams });
  return Object.keys(window.api);
}

test('the method lists read from the two files are what each bridge really exposes', () => {
  const preload = preloadText();
  const web = webText();
  assert.deepEqual(preload, preloadRun());
  assert.deepEqual(web, webRun());
  assert.equal(new Set(preload).size, preload.length, 'preload.js names a method twice');
  assert.equal(new Set(web).size, web.length, 'web-api.js names a method twice');
  assert.ok(preload.length > 100 && web.length > 100, `read ${preload.length} and ${web.length} methods`);
});

test('the two bridges expose the same methods, but for the allow-list', () => {
  const preload = new Set(preloadText());
  const web = new Set(webText());
  const sorted = (a) => [...a].sort();
  assert.deepEqual(sorted([...preload].filter((k) => !web.has(k))), sorted(Object.keys(PRELOAD_ONLY)),
    'a method only the desktop bridge has (add it to web-api.js, or to PRELOAD_ONLY with its reason)');
  assert.deepEqual(sorted([...web].filter((k) => !preload.has(k))), sorted(Object.keys(WEB_ONLY)),
    'a method only the web bridge has (add it to preload.js, or to WEB_ONLY with its reason)');
});
