'use strict';
/**
 * scripts/download-xray.js, the headless installer's core fetch (install.sh runs
 * it). It had a two-way map of its own, so a 32-bit ARM server got the x86-64
 * core; it now asks the app's Downloader (KI-067; plan 07 of the 2026-12-03
 * audit, B6). Required here, it downloads nothing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { assetName } = require('../scripts/download-xray');
const { Downloader } = require('../src/main/downloader');

test('the headless script picks the asset the app picks, ARMv7 included', () => {
  assert.equal(assetName('linux', 'arm'), 'Xray-linux-arm32-v7a.zip');
  assert.equal(assetName('linux', 'arm64'), 'Xray-linux-arm64-v8a.zip');
  assert.equal(assetName('linux', 'x64'), 'Xray-linux-64.zip');
  assert.equal(assetName('win32', 'x64'), 'Xray-windows-64.zip');
  assert.equal(assetName('darwin', 'arm64'), 'Xray-macos-arm64-v8a.zip');
  for (const [p, a] of [['linux', 'arm'], ['linux', 'mipsel'], ['win32', 'arm64'], ['darwin', 'x64']]) {
    assert.equal(assetName(p, a), Downloader.prototype.xrayAssetName(p, a));
  }
});

test('the headless script installs what the app installs: the suggested Xray by its tag (Downloader.defaultRelease), never GitHub’s latest on its own (D-048)', () => {
  const src = require('node:fs').readFileSync(require.resolve('../scripts/download-xray'), 'utf8');
  assert.match(src, /new Downloader\(\{[^}]*fetchJSON: getJSON[^}]*\}\)\.defaultRelease\('xray'\)/);
  assert.doesNotMatch(src, /releases\/latest/);
});
