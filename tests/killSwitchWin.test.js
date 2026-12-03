'use strict';
/**
 * The Windows kill switch's rules as text (the reconnect plan, H2; the
 * owner's D2): src/main/killSwitchWin.js. Nothing here runs netsh — these are
 * the argument lists main.js hands it, and the ranges are checked address by
 * address: a hole too many is a leak, a hole too few is a rebuild that cannot
 * reach its own server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { KILL_RULE, KILL_RULES, ALL_RULES, V6_ALL, MAX_RANGES, scopedBlock, addArgs, deleteArgs, showArgs } = require('../src/main/killSwitchWin');

const n = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
/** Is this address blocked by the list (inside one of its ranges)? */
const blocked = (remoteip, ip) => remoteip.split(',').some((r) => { const [a, b] = r.split('-').map(n); return n(ip) >= a && n(ip) <= b; });

test('the scoped block: everything but the holes — exactly the holes, and loopback', () => {
  const r = scopedBlock(['203.0.113.7', '1.1.1.1', '8.8.8.8', '203.0.113.7', '', null]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.holes, ['203.0.113.7', '1.1.1.1', '8.8.8.8']);
  assert.equal(r.remoteip, '0.0.0.0-1.1.1.0,1.1.1.2-8.8.8.7,8.8.8.9-126.255.255.255,128.0.0.0-203.0.113.6,203.0.113.8-255.255.255.255');
  for (const open of ['203.0.113.7', '1.1.1.1', '8.8.8.8', '127.0.0.1', '127.255.255.255']) assert.equal(blocked(r.remoteip, open), false, `${open} must stay reachable`);
  for (const shut of ['203.0.113.6', '203.0.113.8', '1.1.1.0', '1.1.1.2', '8.8.4.4', '9.9.9.9', '192.168.1.1', '10.0.0.1', '172.19.0.2', '0.0.0.0', '255.255.255.255', '126.255.255.255', '128.0.0.0', '198.51.100.4']) {
    assert.equal(blocked(r.remoteip, shut), true, `${shut} must be blocked`);
  }
  // the list is contiguous from the first address to the last: no gap but the holes
  const spans = r.remoteip.split(',').map((x) => x.split('-').map(n));
  assert.equal(spans[0][0], 0);
  assert.equal(spans.at(-1)[1], 4294967295);
  let open = 0;
  for (let i = 0; i + 1 < spans.length; i++) open += spans[i + 1][0] - spans[i][1] - 1;
  assert.equal(open, 3 + 16777216, 'three addresses and 127.0.0.0/8, not one more');
  // adjacent holes merge; the order handed in does not matter
  assert.equal(scopedBlock(['198.51.100.5', '198.51.100.4']).remoteip, '0.0.0.0-126.255.255.255,128.0.0.0-198.51.100.3,198.51.100.6-255.255.255.255');
  assert.equal(scopedBlock(['8.8.8.8', '1.1.1.1']).remoteip, scopedBlock(['1.1.1.1', '8.8.8.8']).remoteip);
});

test('the scoped block is refused — the caller falls back to the blanket rule — when a hole cannot be named', () => {
  assert.deepEqual(scopedBlock(null), { ok: false, reason: 'none' }, 'proxy mode: the core asks the system resolver, which no list covers');
  assert.deepEqual(scopedBlock([]), { ok: false, reason: 'none' }, 'never a block with no hole dressed up as a scoped one');
  assert.deepEqual(scopedBlock(['', null]), { ok: false, reason: 'none' });
  assert.deepEqual(scopedBlock(['1.1.1.1', '2001:db8::1']), { ok: false, reason: 'ipv6' }, 'IPv6 is blocked whole: a server there cannot be holed');
  assert.deepEqual(scopedBlock(['1.1.1.1', 'edge.example.net']), { ok: false, reason: 'name' });
  assert.deepEqual(scopedBlock(['1.1.1.1', '10.0.0.0/8']), { ok: false, reason: 'name' }, 'a range is not an address: nothing wider than a host is ever opened');
  assert.deepEqual(scopedBlock(['1.1.1.1; remoteip=any']), { ok: false, reason: 'name' }, 'nothing but a dotted quad reaches the command line');
  const many = Array.from({ length: MAX_RANGES + 5 }, (_, i) => `198.51.${i}.9`);
  assert.deepEqual(scopedBlock(many), { ok: false, reason: 'too-many' }, 'what netsh takes in one list is not documented: capped');
  assert.equal(scopedBlock(many.slice(0, 20)).ok, true);
});

test('the netsh argument lists: one outbound block per rule name, any protocol; IPv6 whole, as two halves', () => {
  assert.equal(KILL_RULE, 'IRNetFree KillSwitch', 'the name a crash repair, the exit hook and leakGuard.js know');
  assert.deepEqual(KILL_RULES, { blanket: 'IRNetFree KillSwitch', v4: ['IRNetFree KillSwitch v4a', 'IRNetFree KillSwitch v4b'], v6: 'IRNetFree KillSwitch v6' });
  assert.deepEqual(ALL_RULES, ['IRNetFree KillSwitch', 'IRNetFree KillSwitch v4a', 'IRNetFree KillSwitch v4b', 'IRNetFree KillSwitch v6']);
  assert.deepEqual(addArgs(KILL_RULE, 'any'), ['advfirewall', 'firewall', 'add', 'rule', 'name=IRNetFree KillSwitch', 'dir=out', 'action=block', 'protocol=any', 'remoteip=any'], 'the blanket rule, as it always was');
  assert.deepEqual(addArgs(KILL_RULES.v6, V6_ALL), ['advfirewall', 'firewall', 'add', 'rule', 'name=IRNetFree KillSwitch v6', 'dir=out', 'action=block', 'protocol=any', 'remoteip=::/1,8000::/1']);
  assert.deepEqual(deleteArgs(KILL_RULES.v4[1]), ['advfirewall', 'firewall', 'delete', 'rule', 'name=IRNetFree KillSwitch v4b']);
  assert.deepEqual(showArgs(KILL_RULES.v4[0]), ['advfirewall', 'firewall', 'show', 'rule', 'name=IRNetFree KillSwitch v4a']);
  const r = scopedBlock(['203.0.113.7']);
  const add = addArgs(KILL_RULES.v4[0], r.remoteip);
  assert.equal(add.at(-1), 'remoteip=0.0.0.0-126.255.255.255,128.0.0.0-203.0.113.6,203.0.113.8-255.255.255.255');
  for (const a of add) assert.doesNotMatch(a, /["&|;<>^%]/, 'handed to execFile as arguments, with nothing a shell would read');
});

test('main.js: every disarm sweeps the scoped names once per run (a crash can have left them), and the exit hook deletes them when they are in', () => {
  const { sliceBetween } = require('./hostSource');
  const disarm = sliceBetween('main', 'async function disarmKillSwitch() {', '\n}');
  assert.match(disarm, /const names = \(scoped \|\| !scopedSwept\) \? ALL_RULES : \[KILL_RULE\];\n\s*scopedSwept = true;\n\s*for \(const name of names\) \{ try \{ await netsh\(deleteArgs\(name\)\); \} catch \{\} \}/);
  assert.match(disarm, /killEngaged = false;\n\s*hardBlock = false;/);
  const exit = sliceBetween('main', 'function teardownSync(reason) {', '\n}');
  assert.match(exit, /if \(killScope\) \{\n\s*for \(const name of \[\.\.\.KILL_RULES\.v4, KILL_RULES\.v6\]\) \{\n\s*try \{ require\('child_process'\)\.execFileSync\('netsh', deleteArgs\(name\)/);
  // the scoped rule is added before the one it replaces is deleted
  const set = sliceBetween('main', 'async function setKillRules(remoteip) {', '\n}');
  assert.ok(set.indexOf('await netsh(addArgs(KILL_RULES.v4[slot], remoteip));') < set.indexOf('await netsh(deleteArgs(was ? KILL_RULES.v4[was.slot] : KILL_RULE))'));
});
