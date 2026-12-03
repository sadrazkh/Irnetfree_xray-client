'use strict';
/**
 * One policy for "how often is a connection rebuilt by itself" (plan 01
 * TWIN-15; the reconnect plan's H3 and D6): src/main/host/rebuildPolicy.js.
 *
 * TWIN-15 asked for both hosts' policies written down as tables before one
 * object replaced them. These are the tables: the desktop's sliding budget
 * (dropBudget.js), the service's crash window with its backoff, and the stall
 * gap both now share — each host's old behaviour, from the one object with
 * that host's numbers. Then: both hosts use it, and nothing of the two old
 * mechanisms is left beside it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRebuildPolicy, POLICIES, STALLED, STALL_GAP_MS } = require('../src/main/host/rebuildPolicy');
const { verifyTunnel, dohIpsOf, dialScope } = require('../src/main/host/reconnect');
const { text } = require('./hostSource');

function clock() { let t = 1000000; return { now: () => t, advance: (ms) => { t += ms; } }; }
const SEC = 1000, MIN = 60 * SEC;

test('the desktop’s table: three drops in five minutes are rebuilt at once, the fourth is given up on; the window slides; a rebuild that held changes nothing', () => {
  const c = clock();
  const p = createRebuildPolicy(POLICIES.desktop, c);
  // | drop # | at     | answer                 |
  const table = [
    [1, 0, { action: 'rebuild', attempt: 0 }],
    [2, 10 * SEC, { action: 'rebuild', attempt: 0 }],
    [3, 20 * SEC, { action: 'rebuild', attempt: 0 }],
    [4, 30 * SEC, { action: 'give-up', why: 'budget' }],
    [5, 40 * SEC, { action: 'give-up', why: 'budget' }]
  ];
  let at = 0;
  for (const [n, when, want] of table) {
    c.advance(when - at); at = when;
    const got = p.onDrop();
    assert.deepEqual({ action: got.action, attempt: got.attempt, why: got.why }, { action: want.action, attempt: want.attempt, why: want.why }, `drop ${n}`);
    p.rebuilt(0);   // every rebuild "held" (the core came up): the desktop never waits for that (crashWindowMs 0)
  }
  c.advance(5 * MIN);
  assert.equal(p.take(), true, 'five quiet minutes: the old drops stop counting');
  assert.deepEqual([p.backoffAfter(0), p.backoffAfter(1), p.backoffAfter(2), p.backoffAfter(3)], [2000, 5000, 15000, null], 'a failed attempt: 2/5/15 s, then give up');
  p.take(); p.take(); p.take();
  assert.equal(p.take(), false);
  p.reset();
  assert.equal(p.take(), true, 'the user’s own connect or disconnect starts it over');
});

test('the service’s table (off a router): a drop soon after a rebuild that held continues that rebuild’s backoff; past the last wait it gives up; a quiet spell starts over', () => {
  const c = clock();
  const p = createRebuildPolicy(POLICIES.server, c);
  assert.deepEqual(p.onDrop(), { action: 'rebuild', attempt: 0, sinceMs: Infinity }, 'the first drop: at once');
  // | the rebuild held on attempt | the next drop comes after | answer |
  const table = [
    [0, 5 * SEC, { action: 'wait', waitMs: 2000, attempt: 1 }],
    [1, 5 * SEC, { action: 'wait', waitMs: 5000, attempt: 2 }],
    [2, 5 * SEC, { action: 'wait', waitMs: 15000, attempt: 3 }],
    [3, 5 * SEC, { action: 'give-up', why: 'crash-loop' }],
    [3, 121 * SEC, { action: 'rebuild', attempt: 0 }],
    [0, 119 * SEC, { action: 'wait', waitMs: 2000, attempt: 1 }]
  ];
  for (const [held, after, want] of table) {
    p.rebuilt(held);
    c.advance(after);
    const got = p.onDrop();
    assert.deepEqual({ action: got.action, waitMs: got.waitMs, attempt: got.attempt, why: got.why }, { action: want.action, waitMs: want.waitMs, attempt: want.attempt, why: want.why }, `held on ${held}, dropped ${after / SEC}s later`);
    assert.equal(got.sinceMs, after);
  }
  p.forget();
  assert.equal(p.onDrop().action, 'rebuild', 'a connection made afresh has no crash history');
  // never the desktop's budget: drops are not counted here
  for (let i = 0; i < 20; i++) { c.advance(3 * MIN); assert.equal(p.onDrop().action, 'rebuild'); p.rebuilt(0); }
});

test('the router’s table: the same crash window, and a backoff that never ends — it stays at the last wait', () => {
  const c = clock();
  const p = createRebuildPolicy(POLICIES.router, c);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 50].map((i) => p.backoffAfter(i)), [2000, 5000, 15000, 30000, 60000, 60000, 60000]);
  p.rebuilt(9);
  c.advance(SEC);
  assert.deepEqual(p.onDrop(), { action: 'wait', waitMs: 60000, attempt: 10, sinceMs: SEC }, 'nobody is there to press a button: never a give-up');
  // crashWindowMs 0 (the tests' timing): every drop is rebuilt at once
  const z = createRebuildPolicy(Object.assign({}, POLICIES.router, { crashWindowMs: 0 }), c);
  z.rebuilt(3);
  assert.equal(z.onDrop().action, 'rebuild');
});

test('the stall gap, for both hosts (D6: the router’s limits): one rebuild of a tunnel that does not answer per ten minutes; a Reconnect by hand starts it over', () => {
  assert.equal(STALL_GAP_MS, 600000);
  for (const host of ['desktop', 'server', 'router']) {
    assert.equal(POLICIES[host].stallGapMs, 600000, host);
    const c = clock();
    const p = createRebuildPolicy(POLICIES[host], c);
    assert.equal(p.takeStall().ok, true, host);
    c.advance(9 * MIN + 59 * SEC);
    const again = p.takeStall();
    assert.deepEqual(again, { ok: false, sinceMs: 9 * MIN + 59 * SEC }, host);
    c.advance(SEC);
    assert.equal(p.takeStall().ok, true, host);
    assert.equal(p.takeStall().ok, false, host);
    p.resetStall();
    assert.equal(p.takeStall().ok, true, host);
    p.forget();
    assert.equal(p.takeStall().ok, false, `${host}: a connect made afresh forgets the crash history, not the stall gap`);
  }
});

test('a rebuild that comes up and does not answer: retried through the backoff — never a stall’s own rebuild, and on a router not past its table', () => {
  const desktop = createRebuildPolicy(POLICIES.desktop);
  const router = createRebuildPolicy(POLICIES.router);
  assert.equal(STALLED, 'tunnel-stalled');
  for (const p of [desktop, router]) assert.equal(p.retryVerifyMiss(STALLED, 0), false, 'no worse than what it replaced: the stall gap decides the next one');
  assert.deepEqual([0, 1, 2, 3, 9].map((a) => desktop.retryVerifyMiss('wan-changed', a)), [true, true, true, true, true], 'the desktop’s backoff ends by itself (give up, the block stays)');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((a) => router.retryVerifyMiss('core-exited', a)), [true, true, true, true, false, false], 'a router’s never ends: past its table the connection is kept as built, for the watchdog');
});

test('both hosts use the one policy — and nothing of the two old mechanisms is left beside it', () => {
  const MAIN = text('main');
  const SVC = text('service');
  assert.match(MAIN, /^const drops = createRebuildPolicy\(POLICIES\.desktop\);$/m);
  assert.doesNotMatch(MAIN, /new DropBudget\(|require\('\.\/dropBudget'\)/, 'the budget lives inside the policy now');
  assert.match(MAIN, /const delay = RECOVER_BACKOFF_MS\[attempt\];/);
  assert.match(MAIN, /^const RECOVER_BACKOFF_MS = POLICIES\.desktop\.backoffMs;$/m);
  assert.match(SVC, /const policy = createRebuildPolicy\(\{\n\s*backoffMs: OPENWRT \? T\.routerBackoffMs : RECOVER_BACKOFF_MS, endless: OPENWRT,\n\s*dropLimit: Infinity, crashWindowMs: T\.crashWindowMs, stallGapMs: T\.tunnelRebuildGapMs\n\s*\}\);/);
  for (const gone of [/\blet lastRebuilt\b/, /\blastRebuilt = /, /\blet tunnelWatchRebuiltAt\b/, /tunnelWatchRebuiltAt = /, /function backoffAfter\(/]) assert.doesNotMatch(SVC, gone);
  assert.match(SVC, /const verdict = policy\.onDrop\(\);/);
  assert.match(SVC, /policy\.rebuilt\(attempt\);/);
  assert.match(SVC, /const gap = policy\.takeStall\(\);/);
  // the service's defaults are the policy's own tables
  assert.match(SVC, /routerBackoffMs: \[2000, 5000, 15000, 30000, 60000\],/);
  assert.match(SVC, /recoverBackoffMs: \[2000, 5000, 15000\],/);
  assert.match(SVC, /crashWindowMs: 120000,/);
  assert.match(SVC, /tunnelRebuildGapMs: 600000,/);
  // H3: off a router the route watch's stall goes to the same drop recovery, under the same gap
  assert.match(SVC, /function onRouteStalled\(\) \{\n\s*if \(OPENWRT \|\| /);
  assert.match(SVC, /if \(!policy\.takeStall\(\)\.ok\) return;[^\n]*\n[^\n]*\n\s*recoverFromDrop\(STALLED\);/);
});

/* ------------------------------ the verify, the block's holes ------------------------------ */

test('verifyTunnel: the first answer wins; a miss needs every try; the gate ends it as nobody’s verdict', async () => {
  const run = async (answers, over = {}) => {
    let n = 0;
    const waits = [];
    const verdict = await verifyTunnel(Object.assign({ probe: async () => { const a = answers[n++]; if (a instanceof Error) throw a; return a; }, sleep: async (ms) => { waits.push(ms); } }, over));
    return { verdict, asked: n, waits };
  };
  assert.deepEqual(await run([true]), { verdict: 'ok', asked: 1, waits: [] });
  assert.deepEqual(await run([false, new Error('ECONNRESET'), true]), { verdict: 'ok', asked: 3, waits: [1500, 1500] });
  assert.deepEqual(await run([false, false, false, true]), { verdict: 'miss', asked: 3, waits: [1500, 1500] });
  assert.deepEqual(await run([false, false], { tries: 2, gapMs: 7 }), { verdict: 'miss', asked: 2, waits: [7] });
  let moved = false;
  assert.deepEqual(await run([false, true], { stale: () => moved, sleep: async () => { moved = true; } }), { verdict: 'stale', asked: 1, waits: [] });
  moved = false;
  assert.equal((await verifyTunnel({ probe: async () => { moved = true; return true; }, stale: () => moved })), 'stale', 'an answer for a connection that moved on is not a verdict');
});

test('dohIpsOf: the addresses the connect’s lookups ask — the setting’s literal-IP https URLs, the defaults when it has none', () => {
  assert.deepEqual(dohIpsOf(undefined), ['1.1.1.1', '8.8.8.8']);
  assert.deepEqual(dohIpsOf([]), ['1.1.1.1', '8.8.8.8']);
  assert.deepEqual(dohIpsOf(['https://9.9.9.9/dns-query', 'https://[2620:fe::fe]/dns-query', 'https://dns.example/dns-query', 'http://8.8.4.4/x', 'junk']), ['9.9.9.9', '2620:fe::fe'], 'a named resolver is never asked (trustedDns.js), so it needs no hole');
  assert.deepEqual(dohIpsOf(['udp://1.2.3.4']), ['1.1.1.1', '8.8.8.8'], 'no https URL at all: resolveHost falls back to the defaults, and so does the block');
});

test('dialScope: the addresses stand; a name this connect pinned needs nothing; a name nobody resolved cannot be scoped', () => {
  assert.deepEqual(dialScope(['Edge.example.net', '203.0.113.7', '203.0.113.7', '2001:db8::1', '', null], ['edge.example.net']), { ips: ['203.0.113.7', '2001:db8::1'], unresolved: [] });
  assert.deepEqual(dialScope(['a.example.net', 'b.example.net', '198.51.100.4'], ['a.example.net']), { ips: ['198.51.100.4'], unresolved: ['b.example.net'] });
  assert.deepEqual(dialScope(undefined, undefined), { ips: [], unresolved: [] });
});
