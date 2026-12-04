'use strict';
/**
 * IP and port rule values a core cannot read (plan 06 O5): left out of the
 * config, said in the rule editor and at connect — as Android's RuleValues
 * does. One value like `example.com` in an IP rule made the desktop's core
 * refuse the WHOLE config, while the same routing profile connected on the
 * phone.
 *
 * tests/fixtures/routing/rule-values.json is the table both sides read
 * (android/.../core/RuleValuesTest.kt is to read it too);
 * tests/fixtures/routing/rule-values-configs.json holds configs built BEFORE
 * this change, with every value valid: nothing to leave out, nothing changes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const RV = require('../src/renderer/ruleValues');
const { buildConfig, unreadableRuleNote } = require('../src/main/configBuilder');
const { text } = require('./hostSource');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'routing', name), 'utf8'));
const TABLE = fixture('rule-values.json');
const GOLDEN = fixture('rule-values-configs.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b, what) => assert.equal(JSON.stringify(a), JSON.stringify(b), what);

test('the shared table: what a core reads of an IP and a port value', () => {
  for (const v of TABLE.ip.ok) assert.equal(RV.isIp(v), true, `ip ok: ${JSON.stringify(v)}`);
  for (const v of TABLE.ip.bad) assert.equal(RV.isIp(v), false, `ip bad: ${JSON.stringify(v)}`);
  for (const v of TABLE.port.ok) assert.equal(RV.isPort(v), true, `port ok: ${JSON.stringify(v)}`);
  for (const v of TABLE.port.bad) assert.equal(RV.isPort(v), false, `port bad: ${JSON.stringify(v)}`);
  for (const c of TABLE.usable) {
    assert.deepEqual(RV.usable(c.type, c.value), c.usable, `usable ${c.type} ${c.value}`);
    assert.deepEqual(RV.unusable(c.type, c.value), c.unusable, `unusable ${c.type} ${c.value}`);
  }
});

test('every value valid: the config is byte for byte the one built before — advanced routing with a chain target, a target through the base, and the custom rules', () => {
  assert.ok(GOLDEN.cases.length >= 2);
  for (const c of GOLDEN.cases) same(buildConfig(clone(c.plan), c.settings), c.expect, c.name);
  // what the advanced case covers
  const adv = GOLDEN.cases[0];
  const tags = adv.expect.outbounds.map((o) => o.tag);
  for (const tag of ['out-chain-c1', 'out-sv-b@sv-a', 'out-chain-c1@sv-a', 'out-sv-c@sv-a', 'base-sv-a']) assert.ok(tags.includes(tag), tag);
});

/** `c` with values a core cannot read added to its rules (each rule keeps the ones it had). */
function withJunk(c) {
  const k = clone(c);
  if (k.plan.mode === 'advanced') {
    for (const r of k.plan.rules) {
      if (r.type === 'ip') r.value += ', example.com|192.0.2.4/33';
      if (r.type === 'port') r.value += ',80-|70000';
    }
    // a rule with nothing a core reads at all, to a target that exists: left out whole
    k.plan.rules.splice(1, 0, { type: 'ip', value: 'intranet.example', target: 'sv-b' }, { type: 'port', value: 'https', target: 'chain:c1' });
  } else {
    for (const r of k.settings.customRules) {
      if (r.ip) r.ip = r.ip.concat(['example.com']);
      if (r.port) r.port = r.port + '|99999';
    }
    k.settings.customRules.push({ ip: ['intranet.example'], outboundTag: 'proxy' }, { port: '80-', outboundTag: 'block' });
  }
  return k;
}

test('a value a core cannot read is left out — the rest of its rule, and every other rule, as they were; a rule with none left goes whole', () => {
  for (const c of GOLDEN.cases) {
    const k = withJunk(c);
    same(buildConfig(clone(k.plan), k.settings), c.expect, c.name);
  }
});

test('a custom rule whose IP or port field loses every value goes whole — its other field alone would match more', () => {
  const plan = clone(GOLDEN.cases[1].plan);
  const base = { routingMode: 'global', blockAds: false };
  const plain = buildConfig(clone(plan), Object.assign({}, base, { customRules: [{ domain: ['example.org'], outboundTag: 'direct' }] }));
  const mixed = buildConfig(clone(plan), Object.assign({}, base, { customRules: [{ domain: ['example.org'], outboundTag: 'direct' }, { domain: ['example.net'], ip: ['not-an-ip'], outboundTag: 'block' }] }));
  same(mixed, plain);
  // a port written as typed when the core reads all of it; rewritten only when something goes
  const port = (p) => buildConfig(clone(plan), Object.assign({}, base, { customRules: [{ port: p, outboundTag: 'direct' }] })).routing.rules.filter((r) => r.outboundTag === 'direct' && r.port && r.port !== '53').map((r) => r.port);
  assert.deepEqual(port('8443'), ['8443']);
  assert.deepEqual(port('8443|9443'), ['8443|9443'], 'as written (byte for byte before)');
  assert.deepEqual(port('8443|99999|9443'), ['8443,9443']);
  assert.deepEqual(port('abc'), []);
});

test('the connect says what was left out — the advanced rules for an advanced plan, the custom rules otherwise — and nothing when all reads', () => {
  for (const c of GOLDEN.cases) assert.equal(unreadableRuleNote(c.plan, c.settings), null, c.name);
  const adv = withJunk(GOLDEN.cases[0]);
  const note = unreadableRuleNote(adv.plan, adv.settings);
  assert.equal(note.level, 'warn');
  assert.equal(note.line, 'Routing: 6 value(s) in your rules are not an IP or a port a core can read, and are left out: example.com, 192.0.2.4/33, intranet.example, https, 80-, … — fix them in the rule editor');
  const simple = withJunk(GOLDEN.cases[1]);
  assert.match(unreadableRuleNote(simple.plan, simple.settings).line, /^Routing: 4 value\(s\) [^:]*: example\.com, 99999, intranet\.example, 80- — fix them in the rule editor$/);
  // a pool uses neither kind of rule
  assert.equal(unreadableRuleNote({ mode: 'pool', entries: [] }, simple.settings), null);
  // both hosts say it at connect, unless the server runs its own JSON config as written
  for (const host of ['main', 'service']) {
    assert.match(text(host), /const unread = rawServerOf\(plan, settings, RAW_OPTS\) \? null : unreadableRuleNote\(plan, settings\);\n\s*if \(unread\) send\('log', unread\);/, host);
  }
});

test('the rule editor says it under the rule as it is typed, and under the custom rules’ box — in both languages', () => {
  const R = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8').replace(/\r\n/g, '\n');
  const html = R('index.html');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.indexOf('ruleValues.js') !== -1 && scripts.indexOf('ruleValues.js') < scripts.indexOf('app.js'), scripts.join(', '));
  assert.match(html, /<textarea id="customRules"[\s\S]*?<\/textarea>\n\s*<div class="adv-warn" id="customRulesBad" hidden><\/div>/);
  const app = require('./rendererSource').app();   // app.js with the scripts split out of it (plan 03 Part C)
  assert.match(app, /else valEl\.oninput = \(e\) => \{ rules\[idx\]\.value = e\.target\.value; sayUnreadable\(\);/);
  assert.match(app, /RuleValues\.unusable\(rules\[idx\]\.type, rules\[idx\]\.value\)/);
  assert.match(app, /\$\('#customRules'\)\.addEventListener\('input', sayCustomRulesUnreadable\);/);
  const I18N = R('i18n.js');
  for (const key of ['adv.badIps', 'adv.badPorts']) {
    const said = [...I18N.matchAll(new RegExp(`'${key.replace('.', '\\.')}': '([^']*)'`, 'g'))].map((m) => m[1]);
    assert.equal(said.length, 2, `${key}: one fa and one en string`);
    for (const s of said) assert.match(s, /\{list\}/, key);
  }
  // the window loads it as the browser does: a global, no require
  const sandbox = {};
  new Function('self', R('ruleValues.js'))(sandbox);
  assert.deepEqual(sandbox.RuleValues.unusable('ip', '192.0.2.4,example.com'), ['example.com']);
});
