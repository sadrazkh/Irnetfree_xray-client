'use strict';
/**
 * host/refusal.js — what a connect says when the core did not pass its config
 * (plan 01 A7): one text for the desktop and the service. The desktop had lost
 * two of the service's cases: a server that needs Xray-PattN fell through to
 * the core's bare error (and the window offered no download when the words did
 * not name it), and a check the kernel killed read as a config error.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refusalOf } = require('../src/main/host/refusal');
const { text } = require('./hostSource');

const FINALMASK = { ok: false, engine: 'xray', pattnNeeded: true, finalmaskIgnored: true, coreVersion: '24.12.31', error: 'xray 24.12.31 does not know finalmask (26.3.27 and newer do) — it would run this server without its mask' };

// [what, check, lang, { killed, refused, message }]
const CASES = [
  ['a check the kernel killed', { ok: false, killed: true, error: 'signal: killed' }, 'en',
    { killed: true, refused: false, message: 'The config check did not finish: signal: killed' }],
  ['…in Persian', { ok: false, killed: true, error: 'signal: killed' }, 'fa',
    { killed: true, refused: false, message: 'بررسی کانفیگ تمام نشد: signal: killed' }],
  ['finalmask on an official core too old to know it', FINALMASK, 'en',
    { killed: false, refused: true, message: 'This server needs Xray-PattN — install it under Settings → Required files (the official core 24.12.31 does not know finalmask and would run it without its mask)' }],
  ['…in Persian', FINALMASK, 'fa',
    { killed: false, refused: true, message: 'این سرور به Xray-PattN نیاز دارد — از تنظیمات ← فایل‌های موردنیاز نصبش کن (هستهٔ رسمی 24.12.31 finalmask را نمی‌شناسد و آن را بدون ماسکش اجرا می‌کرد)' }],
  ['finalmask the official core refuses', { ok: false, pattnNeeded: true, error: "infra/conf: LengthMin can't be 0" }, 'en',
    { killed: false, refused: true, message: "This server needs Xray-PattN — install it under Settings → Required files (the official core refuses it: infra/conf: LengthMin can't be 0)" }],
  ['a plain error', { ok: false, error: 'infra/conf: failed to build outbound' }, 'en',
    { killed: false, refused: true, message: 'Config error: infra/conf: failed to build outbound' }],
  ['…in Persian', { ok: false, error: 'infra/conf: failed to build outbound' }, 'fa',
    { killed: false, refused: true, message: 'خطای کانفیگ: infra/conf: failed to build outbound' }],
  ['plaintext the official core refuses', { ok: false, plaintextRejected: true, error: 'VLESS without TLS is prohibited' }, 'en',
    { killed: false, refused: true, message: 'Config error: VLESS without TLS is prohibited — this config has no TLS; the official core refuses it. Install Xray-PattN under Settings → Required files.' }],
  ['a check that never ran (no binary, no memory): no refusal, it comes back by itself', { ok: false, error: 'spawn /usr/bin/xray ENOENT' }, 'en',
    { killed: false, refused: false, message: 'Config error: spawn /usr/bin/xray ENOENT' }],
  ['…the binary not found', { ok: false, error: 'xray binary not found' }, 'en',
    { killed: false, refused: false, message: 'Config error: xray binary not found' }],
  ['dialMode with no Xray-PattN', { ok: false, pattnOob: ['dialMode'], need: '26.10.27', error: 'x' }, 'en',
    { killed: false, refused: true, message: 'This server’s dialMode oob needs Xray-PattN 26.10.27 or newer (the official core would dial without it) — install it under Settings → Required files' }],
  ['the merge mask on an Xray-PattN too old', { ok: false, pattnOob: ['merge'], pattnOutdated: true, coreVersion: '26.9.1', need: '26.10.27', error: 'x' }, 'fa',
    { killed: false, refused: true, message: 'Xray-PattN 26.9.1 ماسک merge را نمی‌شناسد (از 26.10.27 به بعد می‌شناسد) — از تنظیمات ← فایل‌های موردنیاز به‌روزش کن' }]
];

test('refusalOf: the words, whether the check gave a verdict, and whether the router may retry it soon — case by case', () => {
  for (const [what, check, lang, want] of CASES) assert.deepEqual(refusalOf(check, lang), want, what);
});

test('refusalOf: the order — a killed check first, the core-version refusals before "needs Xray-PattN", that before the generic error', () => {
  assert.equal(refusalOf({ killed: true, echUnsupported: true, pattnNeeded: true, error: 'e' }, 'en').killed, true);
  assert.match(refusalOf({ echUnsupported: true, pattnNeeded: true, coreVersion: '25.1.30', error: 'e' }, 'en').message, /^This server uses ECH/);
  assert.match(refusalOf({ masqueUnsupported: true, pattnNeeded: true, need: '26.9.30', error: 'e' }, 'en').message, /^This MASQUE server/);
  assert.match(refusalOf({ pattnNeeded: true, plaintextRejected: true, error: 'e' }, 'en').message, /^This server needs Xray-PattN/);
  // anything not 'en' is Persian, as everywhere in the app
  assert.match(refusalOf({ error: 'e' }, undefined).message, /^خطای کانفیگ: /);
});

test('refusalOf: every case that wants Xray-PattN names it in both languages — the window offers the download on that word', () => {
  for (const [what, check, lang, want] of CASES) {
    if (check.pattnNeeded || check.plaintextRejected || check.pattnOob) assert.match(want.message, /Xray-PattN/, `${what} (${lang})`);
  }
  // the renderer's offer still keys on it
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8'), /if \(\/Xray-PattN\/\.test\(e\.message\)/);
});

test('both hosts say what refusalOf answers — the desktop now with the service’s two cases', () => {
  for (const host of ['main', 'service']) {
    const src = text(host);
    assert.equal(src.split('refusalOf(check, ').length - 1, 1, `${host}: one place asks`);
    assert.match(src, /if \(said\.killed\) \{\n\s*send\('log', \{ line: 'The config check did not finish: ' \+ check\.error, level: 'error' \}\);\n\s*throw new Error\(said\.message\);\n\s*\}/, host);
    // no copy of the words left behind in a host
    for (const gone of ['This server needs Xray-PattN', 'check.pattnNeeded', 'check.echUnsupported', 'check.killed']) assert.ok(!src.includes(gone), `${host}: ${gone}`);
  }
});
