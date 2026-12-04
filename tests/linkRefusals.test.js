'use strict';
/**
 * Share links the desktop refuses as the phone does (plan 06 I7): a port past
 * 65535, and a VLESS or Trojan link with no `@`. The desktop imported such a
 * line with port 99999 or an empty user id, and the core then refused the
 * WHOLE config at load — every server of a group, a pool or a profile with it.
 * Now that one line is refused, by name, and the rest import.
 *
 * tests/fixtures/links/cases.json is the table both parsers are held to
 * (LinkParserParityTest.kt is to read it too).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseMany, parseLink } = require('../src/main/parser');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'links', 'cases.json'), 'utf8'));

test('each refused link: refused on its own line, with the phone’s words and the key the window says it by', () => {
  for (const c of CASES.refused) {
    const r = parseMany(c.link);
    assert.deepEqual(r.servers, [], c.link);
    assert.equal(r.errors.length, 1, c.link);
    assert.equal(r.errors[0].line, c.link);
    assert.equal(r.errors[0].error, c.error, c.link);
    assert.equal(r.errors[0].key, c.key, c.link);
    assert.throws(() => parseLink(c.link), (e) => e.message === c.error && e.key === c.key);
  }
});

test('the boundary: 65535 and a zero-padded port import; no port, or 0, is the scheme’s default; a hopping list reads its first port', () => {
  for (const c of CASES.accepted) {
    const r = parseMany(c.link);
    assert.deepEqual(r.errors, [], c.link);
    assert.equal(r.servers[0].port, c.port, c.link);
  }
});

test('one bad line among good ones: only it is refused — the rest import', () => {
  const good = CASES.accepted.map((c) => c.link);
  const bad = CASES.refused.map((c) => c.link);
  const r = parseMany([good[0], bad[0], good[3], bad[2], good[5]].join('\n'));
  assert.equal(r.servers.length, 3);
  assert.deepEqual(r.errors.map((e) => e.key), ['imp.vlessNoId', 'imp.badPort']);
  // an error with no key (any other refusal) keeps its old shape
  const other = parseMany('ss://bm90LWEtcGFpcg@h.example:8388#s');
  assert.deepEqual(Object.keys(other.errors[0]), ['line', 'error']);
});

test('the window says each refusal in the user’s language, through its key', () => {
  const R = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8').replace(/\r\n/g, '\n');
  const I18N = R('i18n.js');
  for (const key of new Set(CASES.refused.map((c) => c.key))) {
    const said = [...I18N.matchAll(new RegExp(`'${key.replace('.', '\\.')}': '([^']*)'`, 'g'))].map((m) => m[1]);
    assert.equal(said.length, 2, `${key}: one fa and one en string`);
  }
  // the English one is the parser's own words, with the port filled in
  const en = (key) => [...I18N.matchAll(new RegExp(`'${key.replace('.', '\\.')}': '([^']*)'`, 'g'))].map((m) => m[1])[1];
  for (const c of CASES.refused) {
    const port = (/port (\d+) is out/.exec(c.error) || [])[1];
    assert.equal(en(c.key).replace('{port}', port), c.error, c.link);
  }
  const app = require('./rendererSource').app();   // app.js with the scripts split out of it (plan 03 Part C)
  const reason = app.slice(app.indexOf('function importErrorReason(errors) {'), app.indexOf('\n}\n', app.indexOf('function importErrorReason(errors) {')));
  assert.match(reason, /if \(e && typeof e === 'object' && e\.key && t\(e\.key\) !== e\.key\) \{/);
  // run as the window runs it, in Persian
  const fa = { 'imp.badPort': 'پورت {port} خارج از بازهٔ مجاز است (1 تا 65535)' };
  const importErrorReason = new Function('t', `${reason}\n}\nreturn importErrorReason;`)((k) => fa[k] || k);
  assert.equal(importErrorReason([{ line: 'x', error: 'port 70000 is out of range (1–65535)', key: 'imp.badPort', vars: { port: '70000' } }]), 'پورت 70000 خارج از بازهٔ مجاز است (1 تا 65535)');
  assert.equal(importErrorReason([{ line: 'x', error: 'VMess: invalid base64/JSON' }]), 'VMess: invalid base64/JSON', 'no key: the words as before');
});
