'use strict';
/**
 * Update installs SUGGESTED and nothing newer (D-048). A core picked by hand ABOVE SUGGESTED must not be moved
 * down by pressing Update: keepsNewerCore says so, and both Update handlers (main.js, service.js) ask it first.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { keepsNewerCore, SUGGESTED, CORE_IDS } = require('../src/main/coreVersions');

const bump = (v) => { const [a, b, c] = v.split('.').map(Number); return `${a}.${b}.${c + 1}`; };
const drop = (v) => { const [a, b, c] = v.split('.').map(Number); return c > 0 ? `${a}.${b}.${c - 1}` : `${a}.${b - 1}.99`; };

test('a core newer than the suggested one is kept, with a line that says why', async () => {
  for (const id of CORE_IDS) {
    const msg = await keepsNewerCore(id, async () => `Xray ${bump(SUGGESTED[id])} (Xray, Penetrates Everything.)`);
    assert.match(msg, new RegExp(`${bump(SUGGESTED[id]).replace(/\./g, '\\.')} is newer than ${SUGGESTED[id].replace(/\./g, '\\.')}`), id);
  }
});

test('the suggested version, an older one, an unreadable one, or no core at all: Update may run', async () => {
  for (const id of CORE_IDS) {
    assert.equal(await keepsNewerCore(id, async () => SUGGESTED[id]), '', `${id} at the suggested version`);
    assert.equal(await keepsNewerCore(id, async () => drop(SUGGESTED[id])), '', `${id} older`);
    assert.equal(await keepsNewerCore(id, async () => ''), '', `${id} unreadable`);
    assert.equal(await keepsNewerCore(id, async () => { throw new Error('no binary'); }), '', `${id} missing`);
  }
  assert.equal(await keepsNewerCore('geo', async () => '99.0.0'), '', 'not a core');
  assert.equal(await keepsNewerCore('xray'), '', 'no way to ask the core');
});

test('both Update handlers ask keepsNewerCore before downloading', () => {
  for (const f of ['src/main/main.js', 'src/server/service.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const at = src.indexOf("'assets:download'");
    assert.ok(at > 0, f);
    const body = src.slice(at, at + 600);
    assert.ok(body.indexOf('keepsNewerCore(') > 0 && body.indexOf('keepsNewerCore(') < body.indexOf('downloader.download('), `${f}: the guard runs before the download`);
  }
});
