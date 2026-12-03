'use strict';
/**
 * Phase 3R on the desktop (docs/superpowers/plans/2026-12-03-reconnect-
 * without-leaks.md): the hard reconnect — block → tear down → rebuild →
 * verify → lift — and its Windows firewall block, from main.js's own source
 * (read through tests/hostSource.js) over fakes. Nothing here runs netsh: the
 * rules are the argument lists main.js would hand it, recorded as text.
 *
 *   H1  one function for the Reconnect button, a settings apply and every
 *       recovery; the order; a hung recovery cleared by hand; the gates.
 *   H2  the block the core can work under (scoped), and its fallback (the
 *       blanket rule, lifted once the tunnel is up, verified after).
 *   H3  a tunnel that is up and passes nothing is rebuilt, within the policy.
 *   H4  a failure keeps the block and says so.
 *
 * And the owner's standing rule: the hard reconnect calls the existing
 * connect unchanged — it hands the builder nothing of its own.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { text, sliceBetween } = require('./hostSource');
const { createRebuildPolicy, POLICIES, STALLED } = require('../src/main/host/rebuildPolicy');
const reconnect = require('../src/main/host/reconnect');
const killWin = require('../src/main/killSwitchWin');
const { deadRouteNotice, createRouteWatch } = require('../src/main/routeWatch');

const MAIN = text('main');
const fn = (head) => sliceBetween('main', head, '\n}');
const SINGLE = { mode: 'single', server: { id: 'srv1', name: 'one', outbound: {} } };

/**
 * hardReconnect() with everything it reaches from main.js's own source —
 * reapplyConnection, the kill-switch functions, blockHeldForReconnect — over
 * a fake netsh (a set of rule names; `refuse(args)` makes an add fail), a
 * fake teardown and a fake connect. `calls` is what happened, in order.
 */
function harness({
  platform = 'win32', settings = {}, plan = SINGLE, live = true, probe = async () => true, connect = async () => ({ ok: true, tunError: null }),
  dials = { addrs: ['edge.example.net', '203.0.113.7'], pinned: ['edge.example.net'], tun: true }, refuse = () => false, lastIps = {}, excludeIps = ['203.0.113.7']
} = {}) {
  const calls = [];
  const sent = [];
  const rules = new Set();
  let clock = 0;
  const env = {
    calls, sent, rules, probe, connect, dials, plan,
    process: { platform },
    netsh: async (args) => {
      const [, , verb, , name, ...rest] = args;
      const rule = String(name).replace(/^name=/, '');
      if (verb === 'show') { if (!rules.has(rule)) throw new Error('No rules match the specified criteria.'); return 'ok'; }
      if (verb === 'delete') { calls.push('netsh delete ' + rule); if (!rules.delete(rule)) throw new Error('No rules match the specified criteria.'); return 'ok'; }
      const remote = rest.find((a) => a.startsWith('remoteip=')).slice('remoteip='.length);
      calls.push(`netsh add ${rule} ${remote}`);
      if (refuse(args)) throw new Error('A specified value is not valid.');
      rules.add(rule);
      return 'ok';
    },
    store: { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) },
    xray: { running: live, stop: async () => { calls.push('xray.stop'); env.xray.running = false; } },
    tun: { managesDns: true, active: false, excludeIps, isAvailable: () => true, isElevated: () => true },
    getSettings: () => Object.assign({ killSwitch: false, systemProxy: true, lang: 'en', tunMode: true, dnsRemote: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'] }, settings),
    send: (ch, p) => { sent.push([ch, p]); },
    drops: createRebuildPolicy(POLICIES.desktop, { now: () => clock }),
    lastEntryHostIps: new Map(Object.entries(lastIps)),
    stopAllTuns: async () => { calls.push('stopAllTuns'); },
    pathReadsHello: async () => { calls.push('hello?'); return null; },
    reported: [],
    killWin, reconnect, deadRouteNotice
  };
  const make = new Function('env', `
    const { process, netsh, store, xray, tun, getSettings, send, drops, lastEntryHostIps, stopAllTuns, pathReadsHello } = env;
    const { KILL_RULE, KILL_RULES, ALL_RULES, V6_ALL, scopedBlock, addArgs, deleteArgs, showArgs } = env.killWin;
    const { dohIpsOf, dialScope } = env.reconnect;
    const verifyTunnel = (o) => env.reconnect.verifyTunnel(Object.assign({}, o, { gapMs: 1 }));   // the real verify, without its waits
    const deadRouteNotice = env.deadRouteNotice;
    let killEngaged = false, killScope = null, scopeRefused = false, scopedSwept = true;
    let hardGen = 0, hardBlock = false, hardBlockWarned = false;
    let connGen = 1, disconnectGen = 0, recoverGen = 0, recovering = false, recoverTimer = null, recoverQueued = null;
    let xrayReloading = 0, appliedSettings = null, liveDiagnostics = null, pathCut = false, userDisconnecting = false, isQuitting = false;
    let netWatcher = { started: 0 };
    const startNetWatcher = () => { env.calls.push('netWatcher restarted'); netWatcher = { started: netWatcher.started + 1 }; };
    const stopProcWatcher = () => {}, stats = { stop() {} }, usage = null, usageStore = null, leakGuard = null;
    const tunPlatform = { resolveServerIps: async () => [] };
    const buildPlan = () => ({ entryAddrs: ['edge.example.net'], plan: env.plan });
    const wgEndpointHosts = () => [], lastWgEndpointIps = new Map(), getChains = () => [], rawServerOf = () => null, RAW_OPTS = {};
    const setSystemProxy = async (on) => { env.calls.push('setSystemProxy:' + on); };
    const removeLanFirewall = async () => {};
    const reportReconnectFailed = (reason, res) => { env.reported.push([reason, res]); send('status', { state: 'reconnect-failed', reason }); };
    const probeRoute = async (port) => { env.calls.push('probe:' + port); return env.probe(api); };
    // connectOnce, as far as a rebuild sees it: it takes the newest generation, tells its dials before the core starts, comes up
    async function doConnect(serverId, opts) {
      env.calls.push('doConnect ' + JSON.stringify({ serverId, keys: Object.keys(opts).sort(), holdKillSwitch: opts.holdKillSwitch, recovery: opts.recovery }));
      const gen = ++connGen;
      if (opts.onDials) await opts.onDials(env.dials);
      if (gen !== connGen) return { ok: false, stale: true };
      const r = await env.connect(opts);
      xray.running = true;
      liveDiagnostics = { plan: env.plan, socksPort: 10808 };
      return r;
    }
    ${fn('async function armKillSwitch() {')}
    ${fn('function killRulePresent() {')}
    ${fn('async function setKillRules(remoteip) {')}
    ${fn('async function armScopedBlock(allow) {')}
    ${fn('async function disarmKillSwitch() {')}
    ${fn('function blockHeldForReconnect() {')}
    ${fn('function endPendingRecovery() {')}
    ${fn('async function reapplyConnection(opts = {}) {')}
    ${fn('async function hardReconnect(reason, opts = {}) {')}
    const api = {
      hardReconnect, armKillSwitch, armScopedBlock, disarmKillSwitch, blockHeldForReconnect,
      state: () => ({ killEngaged, killScope, scopeRefused, hardBlock, recovering, recoverGen, recoverTimer, recoverQueued, connGen, hardGen, netWatcher }),
      hang: () => { recovering = true; recoverQueued = 'wan-changed'; recoverTimer = setTimeout(() => {}, 1e6); recoverTimer.unref(); },
      disconnect: () => { connGen++; disconnectGen = connGen; hardGen++; },
      newerConnect: () => { connGen++; },
      newerHard: () => { hardGen++; }
    };
    return api;
  `);
  const h = Object.assign(make(env), { env, calls, sent, rules });
  h.statuses = () => sent.filter(([c]) => c === 'status').map(([, p]) => p.state);
  h.kill = () => sent.filter(([c]) => c === 'killswitch').map(([, p]) => p);
  h.netsh = () => calls.filter((c) => c.startsWith('netsh'));
  h.advance = (ms) => { clock += ms; };
  return h;
}
const V4A = killWin.KILL_RULES.v4[0], V4B = killWin.KILL_RULES.v4[1], V6 = killWin.KILL_RULES.v6, BLANKET = killWin.KILL_RULE;
const remoteOf = (call) => call.split(' ').at(-1);
const holesOf = (remoteip) => {
  // the addresses a scoped list leaves open: the gaps between its ranges
  const n = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
  const ip = (x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255].join('.');
  const spans = remoteip.split(',').map((r) => r.split('-').map(n));
  const out = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    if (spans[i + 1][0] - spans[i][1] > 17) { out.push(ip(spans[i][1] + 1) + '…'); continue; }   // a range (loopback), not listed address by address
    for (let x = spans[i][1] + 1; x < spans[i + 1][0]; x++) out.push(ip(x));
  }
  return out;
};

/* ------------------------------ H1 + H2: the order ------------------------------ */

test('H1/H2: a Reconnect under TUN — the scoped block first, then the teardown, the connect (its dials re-scope the block), the verify under the block, and only then the lift', async () => {
  const h = harness({ lastIps: { 'edge.example.net': ['203.0.113.7'] }, dials: { addrs: ['edge.example.net', '203.0.113.9'], pinned: ['edge.example.net'], tun: true } });
  const r = await h.hardReconnect('user', { byHand: true });
  assert.deepEqual(r, { ok: true, tunError: null });
  const order = (x) => h.calls.findIndex((c) => c.startsWith(x));
  assert.ok(order('netsh add ' + V4A) !== -1 && order('netsh add ' + V4A) < order('stopAllTuns'), 'blocked before anything is torn down: ' + h.calls.join(' | '));
  assert.ok(order('stopAllTuns') < order('xray.stop') && order('xray.stop') < order('doConnect'), 'the existing teardown, then the existing connect');
  assert.ok(order('doConnect') < order('probe:10808'), 'verified after the connect');
  const lastDelete = h.calls.lastIndexOf('netsh delete ' + V6);
  assert.ok(order('probe:10808') < lastDelete, 'lifted only after the tunnel answered');
  assert.equal(h.rules.size, 0, 'nothing of the block is left: ' + [...h.rules]);
  assert.deepEqual(h.state().killEngaged, false);
  // the first scope: DoH (so the lookups are fresh) and what the last connect pinned — the block's complement, as text
  const first = remoteOf(h.calls.find((c) => c.startsWith('netsh add ' + V4A)));
  assert.deepEqual(holesOf(first).filter((ip) => !ip.startsWith('127.')), ['1.1.1.1', '8.8.8.8', '203.0.113.7']);
  assert.match(first, /^0\.0\.0\.0-1\.1\.1\.0,1\.1\.1\.2-8\.8\.8\.7,8\.8\.8\.9-126\.255\.255\.255,128\.0\.0\.0-203\.0\.113\.6,203\.0\.113\.8-255\.255\.255\.255$/);
  // IPv6 is blocked whole beside it
  assert.ok(h.calls.includes(`netsh add ${V6} ::/1,8000::/1`));
  // the connect's own dials replace the scope — the new rule goes in BEFORE the old one goes (never a moment without a block)
  const b = h.calls.findIndex((c) => c.startsWith('netsh add ' + V4B));
  assert.ok(b !== -1 && b < h.calls.indexOf('netsh delete ' + V4A, b), 'added, then the old slot deleted');
  assert.deepEqual(holesOf(remoteOf(h.calls[b])).filter((ip) => !ip.startsWith('127.')), ['1.1.1.1', '8.8.8.8', '203.0.113.9'], 'the address this connect resolved, not the last one');
  // the window: no banner for a rebuild's own short block, then lifted
  assert.deepEqual(h.kill().map((p) => [p.engaged, !!p.pending]), [[true, true], [false, false]]);
  assert.equal(h.kill()[0].why, 'reconnect');
  // by hand the hello cut is asked again, between the teardown and the connect
  assert.ok(order('xray.stop') < order('hello?') && order('hello?') < order('doConnect'));
});

test('H1: the hard reconnect hands the connect nothing but the server id, the hold, the recovery flag and its hook — whatever the kill-switch setting says (D1)', async () => {
  for (const killSwitch of [false, true]) {
    const h = harness({ settings: { killSwitch } });
    await h.hardReconnect('user', { byHand: true });
    const c = h.calls.find((x) => x.startsWith('doConnect '));
    assert.deepEqual(JSON.parse(c.slice('doConnect '.length)), { serverId: 'srv1', keys: ['holdKillSwitch', 'onDials', 'recovery'], holdKillSwitch: true, recovery: false });
    assert.ok(h.netsh().some((x) => x.startsWith('netsh add ')), 'blocked with the setting ' + (killSwitch ? 'on' : 'off'));
  }
  const rec = harness();
  await rec.hardReconnect('wan-changed', { recovery: true, attempt: 0 });
  assert.match(rec.calls.find((x) => x.startsWith('doConnect ')), /"recovery":true/);
  assert.ok(!rec.calls.includes('hello?'), 'a recovery has no time for the hello question');
});

test('H1: by hand a hung recovery is cleared — its lock, its pending retry, its queued trigger — the watcher starts afresh and the budget is full again', async () => {
  const h = harness();
  h.hang();
  h.env.drops.take(); h.env.drops.take(); h.env.drops.take();
  assert.equal(h.env.drops.take(), false, 'the budget was spent');
  h.env.drops.takeStall();
  const before = h.state();
  await h.hardReconnect('user', { byHand: true });
  const after = h.state();
  assert.equal(after.recovering, false, 'the lock has no timeout: a stuck PowerShell held it for good');
  assert.equal(after.recoverGen, before.recoverGen + 1, 'the hung recovery no longer owns it');
  assert.equal(after.recoverTimer, null);
  assert.equal(after.recoverQueued, null);
  assert.equal(after.netWatcher.started, 1);
  assert.equal(h.env.drops.take(), true, 'a full budget again');
  assert.equal(h.env.drops.takeStall().ok, true, 'and the next stall may be rebuilt at once');
  // a recovery's own hard reconnect touches none of that
  const r = harness();
  r.hang();
  await r.hardReconnect('wan-changed', { recovery: true });
  assert.equal(r.state().recovering, true);
  assert.ok(!r.calls.includes('netWatcher restarted'));
});

test('H1: a settings apply needs a core to rebuild ("not connected", nothing touched); a Reconnect rebuilds over one that is gone', async () => {
  const apply = harness({ live: false });
  apply.hang();
  assert.deepEqual(await apply.hardReconnect('settings', { byHand: true, needCore: true }), { ok: false, error: 'not connected' });
  assert.deepEqual(apply.calls, [], 'nothing blocked, nothing torn down');
  assert.equal(apply.state().recovering, true, 'and the pending retry — what brings that one back — is left alone');
  const retry = harness({ live: false });
  assert.equal((await retry.hardReconnect('user', { byHand: true })).ok, true);
  assert.ok(retry.calls.some((c) => c.startsWith('doConnect ')));
  assert.equal(retry.rules.size, 0);
});

/* ------------------------------ H4: a failure keeps the block ------------------------------ */

test('H4: rebuilt, but the way out does not answer — the block stays, the window is told (reconnect-failed, the banner), nothing is lifted', async () => {
  const h = harness({ probe: async () => false });
  const r = await h.hardReconnect('user', { byHand: true });
  assert.equal(r.ok, false);
  assert.equal(r.verifyFailed, true);
  assert.equal(r.blockHeld, true);
  assert.match(r.error, /does not answer/);
  assert.equal(h.calls.filter((c) => c === 'probe:10808').length, 3, 'asked three times before it is called dead');
  assert.deepEqual([...h.rules].sort(), [V4A, V6].sort(), 'the scoped block is still in (this connect dialled what the last one did: the same scope, not re-added)');
  assert.equal(h.blockHeldForReconnect(), true);
  assert.deepEqual(h.env.reported, [['verify-failed', { ok: false }]]);
  assert.deepEqual(h.kill().at(-1), { engaged: true, why: 'reconnect', pending: false }, 'the banner: Retry, Unblock');
  // the banner's Retry is the same function, under the same block: nothing is lifted in between
  h.calls.length = 0;
  h.env.probe = async () => true;
  assert.equal((await h.hardReconnect('user', { byHand: true })).ok, true);
  assert.deepEqual(h.calls.slice(0, h.calls.indexOf('probe:10808')).filter((c) => c.startsWith('netsh')), [], 'the block already in is the block: nothing deleted or added before the tunnel answers');
  assert.equal(h.rules.size, 0, 'lifted once it answers');
});

test('H4: a connect that fails by hand keeps the block and says the error; in a recovery it says nothing itself and the banner waits for the give-up', async () => {
  const boom = async () => { throw new Error('xray exited on startup'); };
  const h = harness({ connect: boom });
  const r = await h.hardReconnect('user', { byHand: true });
  assert.equal(r.ok, false);
  assert.equal(r.blockHeld, true);
  assert.match(r.error, /Reconnect failed: xray exited on startup/);
  assert.deepEqual(h.statuses(), ['connecting', 'error']);
  assert.ok(h.rules.has(V6), 'still blocked');
  assert.deepEqual(h.kill().at(-1), { engaged: true, why: 'reconnect', pending: false });
  assert.ok(!h.calls.some((c) => c.startsWith('probe')), 'nothing to verify');
  const rec = harness({ connect: boom });
  const rr = await rec.hardReconnect('core-exited', { recovery: true, attempt: 0 });
  assert.equal(rr.blockHeld, true);
  assert.deepEqual(rec.statuses(), ['connecting'], 'runRecovery says "reconnecting" with the next wait');
  assert.equal(rec.kill().at(-1).pending, true);
  assert.ok(rec.rules.has(V6), 'blocked through the wait before the next attempt');
  // H4: while that block stands a failed connect does not give the leak guard back
  assert.match(fn('async function releaseGuardAfterFailedConnect() {'), /^async function releaseGuardAfterFailedConnect\(\) \{\n\s*if \(blockHeldForReconnect\(\)\) return null;/);
  // …and the give-up raises the banner that was held back
  assert.match(fn('async function runRecovery(reason, attempt) {'), /if \(blockHeldForReconnect\(\)\) send\('killswitch', \{ engaged: true, why: 'reconnect' \}\);\n\s*reportReconnectFailed\(reason, res\);/);
});

test('H1: a recovery whose rebuild does not answer is a failed attempt under the block — except a stall’s own rebuild, which is kept as built and unblocked', async () => {
  const miss = harness({ probe: async () => false });
  const r = await miss.hardReconnect('wan-changed', { recovery: true, attempt: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.verifyFailed, true);
  assert.deepEqual(miss.env.reported, [], 'not the last word: the backoff retries it');
  assert.ok(miss.rules.has(V6));
  const stall = harness({ probe: async () => false });
  const s = await stall.hardReconnect(STALLED, { recovery: true, attempt: 0 });
  assert.deepEqual(s, { ok: true, tunError: null, unverified: true });
  assert.equal(stall.rules.size, 0, 'the tunnel is up: nothing leaves around it, and the stall gap decides the next rebuild');
});

/* ------------------------------ H2: the fallback ------------------------------ */

test('H2 fallback: proxy mode — the blanket rule, lifted once the connect stands, verified after; a miss puts it back', async () => {
  const h = harness({ settings: { tunMode: false }, dials: { addrs: ['edge.example.net'], pinned: [], tun: false } });
  assert.equal((await h.hardReconnect('user', { byHand: true })).ok, true);
  assert.deepEqual(h.netsh(), [`netsh delete ${BLANKET}`, `netsh add ${BLANKET} any`, `netsh delete ${BLANKET}`], 'the core asks the system resolver for its server: no list covers that');
  assert.ok(h.calls.lastIndexOf(`netsh delete ${BLANKET}`) < h.calls.indexOf('probe:10808'), 'lifted BEFORE the verify: the core cannot reach its server under it');
  const miss = harness({ settings: { tunMode: false }, dials: { addrs: ['edge.example.net'], pinned: [], tun: false }, probe: async () => false });
  const r = await miss.hardReconnect('user', { byHand: true });
  assert.equal(r.verifyFailed, true);
  assert.equal(r.blockHeld, true);
  assert.deepEqual([...miss.rules], [BLANKET], 'blocked again');
  assert.deepEqual(miss.kill().map((p) => p.engaged), [true, false, true]);
});

test('H2 fallback: a list netsh refuses, an IPv6 server, a name nobody resolved, the hidden switch — each ends on the blanket rule, never on no block', async () => {
  // netsh refuses the scoped list
  const refused = harness({ refuse: (args) => args.some((a) => a.startsWith('name=' + V4A)) });
  assert.equal((await refused.hardReconnect('user', { byHand: true })).ok, true);
  assert.ok(refused.calls.includes(`netsh add ${BLANKET} any`));
  assert.equal(refused.state().scopeRefused, true, 'not asked again this run');
  assert.ok(refused.sent.some(([c, p]) => c === 'log' && /did not take the scoped block/.test(p.line)));
  assert.ok(refused.calls.lastIndexOf(`netsh delete ${BLANKET}`) < refused.calls.indexOf('probe:10808'));
  assert.equal(refused.rules.size, 0);
  // an IPv6 server among the dials: the scoped rule in place gives way to the blanket one — added first, then the scoped ones go
  const v6 = harness({ dials: { addrs: ['2001:db8::1'], pinned: [], tun: true } });
  assert.equal((await v6.hardReconnect('user', { byHand: true })).ok, true);
  const add = v6.calls.indexOf(`netsh add ${BLANKET} any`);
  assert.ok(add !== -1 && add < v6.calls.indexOf(`netsh delete ${V4A}`, add), v6.calls.join(' | '));
  assert.equal(v6.rules.size, 0);
  // a name the connect could not resolve (left to the core)
  const name = harness({ dials: { addrs: ['unresolved.example.net'], pinned: [], tun: true } });
  await name.hardReconnect('user', { byHand: true });
  assert.ok(name.calls.includes(`netsh add ${BLANKET} any`));
  // the hidden switch
  const off = harness({ settings: { reconnectBlock: 'blanket' } });
  await off.hardReconnect('user', { byHand: true });
  assert.ok(off.netsh().every((c) => c.endsWith(BLANKET) || c.endsWith(' any')), off.netsh().join(' | '));
  // a firewall that takes nothing (not elevated): no block, and the rebuild goes on as it always did
  const none = harness({ refuse: () => true });
  assert.equal((await none.hardReconnect('user', { byHand: true })).ok, true);
  assert.match(none.calls.find((x) => x.startsWith('doConnect ')), /"holdKillSwitch":false/);
  assert.equal(none.rules.size, 0);
});

test('H2: a drop’s blanket rule becomes the rebuild’s scoped one with no moment open, and a drop landing under a scoped block leaves it alone', async () => {
  const h = harness();
  assert.deepEqual(await h.armKillSwitch(), { ok: true, added: true });
  h.calls.length = 0;
  const r = await h.armScopedBlock(['203.0.113.7', '1.1.1.1']);
  assert.deepEqual(r, { ok: true, added: false, scoped: true });
  assert.ok(h.calls.indexOf(`netsh add ${V6} ::/1,8000::/1`) < h.calls.indexOf(`netsh delete ${BLANKET}`), 'the scoped rules are in before the blanket one goes');
  h.calls.length = 0;
  assert.deepEqual(await h.armKillSwitch(), { ok: true, added: false }, 'already blocked: a drop adds nothing over a scoped block');
  assert.deepEqual(h.netsh(), []);
  await h.disarmKillSwitch();
  assert.equal(h.rules.size, 0);
});

test('H2: not Windows — no firewall call at all; the rebuild and its verify run as they are', async () => {
  const h = harness({ platform: 'darwin', probe: async () => false });
  const r = await h.hardReconnect('user', { byHand: true });
  assert.deepEqual(h.netsh(), []);
  assert.equal(r.verifyFailed, true);
  assert.equal(r.blockHeld, false);
  assert.deepEqual(h.kill().filter((p) => p.engaged), [], 'no banner for a block that is not there');
});

/* ------------------------------ the gates ------------------------------ */

test('H1 staleness: a disconnect, a newer connect or a newer hard reconnect during the verify owns the block and the last word', async () => {
  for (const [what, overtake, lifted] of [['disconnect', (api) => api.disconnect(), false], ['a newer connect', (api) => api.newerConnect(), false], ['a newer hard reconnect', (api) => api.newerHard(), false]]) {
    const h = harness({ probe: async (api) => { overtake(api); return true; } });
    const r = await h.hardReconnect('user', { byHand: true });
    assert.deepEqual(r, { ok: false, stale: true }, what);
    assert.equal(h.rules.size > 0, !lifted, `${what}: the block is the newer operation's to lift`);
    assert.deepEqual(h.env.reported, [], what);
    assert.deepEqual(h.kill().filter((p) => p.engaged === false), [], what);
  }
  // overtaken inside the connect: the connect's own gate answers, and nothing after it runs
  const inConnect = harness({ connect: async () => ({ ok: false, stale: true }) });
  assert.deepEqual(await inConnect.hardReconnect('user', { byHand: true }), { ok: false, stale: true });
  assert.ok(!inConnect.calls.some((c) => c.startsWith('probe')));
  // every await of hardReconnect is followed by its gate before anything is lifted or said
  const body = fn('async function hardReconnect(reason, opts = {}) {');
  assert.match(body, /const res = await reapplyConnection\([^\n]*\n\s*if \(res && res\.stale\) return res;\n\s*if \(hg !== hardGen\) return \{ ok: false, stale: true \};/);
  assert.match(body, /const verdict = await verifyTunnel\(\{ probe: \(\) => probeRoute\(live\.socksPort\), stale: moved \}\);\n\s*if \(verdict === 'stale'\) return \{ ok: false, stale: true \};/);
  assert.match(body, /const moved = \(\) => hg !== hardGen \|\| built !== connGen \|\| userDisconnecting \|\| isQuitting;/);
  assert.match(fn('async function doDisconnect() {'), /recoverGen\+\+;\n\s*recovering = false;\n\s*hardGen\+\+;/);
  // …and connectOnce gates its hook like every other await
  assert.match(MAIN, /if \(opts\.onDials\) \{\n\s*await opts\.onDials\(\{[\s\S]*?\}\);\n\s*if \(stale\(\)\) return abandoned;\n\s*\}/);
});

test('the verify is plan-aware: a plan the route watch would not watch is never judged — and unblocked as soon as it is up', async () => {
  const plans = {
    'advanced, direct default': { mode: 'advanced', def: 'direct', serversById: {} },
    'advanced, block default': { mode: 'advanced', def: 'block', serversById: {} },
    pool: { mode: 'pool', entries: [] }
  };
  for (const [what, plan] of Object.entries(plans)) {
    const h = harness({ plan, probe: async () => false });
    assert.deepEqual(await h.hardReconnect('user', { byHand: true }), { ok: true, tunError: null }, what);
    assert.ok(!h.calls.some((c) => c.startsWith('probe')), what);
    assert.equal(h.rules.size, 0, what);
  }
  // a TUN that did not come up is the connect's one soft failure: nothing to verify, proxy only as before
  const soft = harness({ connect: async () => ({ ok: true, tunError: 'wintun missing' }), probe: async () => false });
  assert.deepEqual(await soft.hardReconnect('user', { byHand: true }), { ok: true, tunError: 'wintun missing' });
  assert.equal(soft.rules.size, 0);
});

/* ------------------------------ the standing rule, as text ------------------------------ */

test('the hard reconnect calls the existing connect unchanged: it builds nothing, and its hook changes nothing a connect builds', () => {
  const hard = fn('async function hardReconnect(reason, opts = {}) {');
  for (const builder of ['buildActive(', 'buildConfig(', 'effectiveSettings(', 'buildRawConfig(']) assert.ok(!hard.includes(builder), `hardReconnect calls ${builder}`);
  // its one read of the plan is for the block's first holes (the entry addresses), never handed on
  assert.equal(hard.split('buildPlan(').length - 1, 1);
  assert.match(hard, /const built = buildPlan\(serverId, s\);\n\s*names = \[\.\.\.\(built\.entryAddrs \|\| \[\]\), \.\.\.wgEndpointHosts\(built\.plan\)\];/);
  const reapply = fn('async function reapplyConnection(opts = {}) {');
  assert.match(reapply, /r = await doConnect\(serverId, Object\.assign\(\{ holdKillSwitch: armed, recovery: !!opts\.recovery \}, opts\.hard \? \{ onDials: opts\.hard\.onDials \} : \{\}\)\);/);
  // connectOnce reads three options, as before plus the hook — and the hook sits after the build, assigning nothing
  const connect = sliceBetween('main', 'async function connectOnce(serverId, opts = {}) {', '\n  return { ok: true, tunError };\n}');
  assert.deepEqual([...new Set([...connect.matchAll(/opts\.(\w+)/g)].map((m) => m[1]))].sort(), ['holdKillSwitch', 'onDials', 'recovery']);
  const build = connect.indexOf('buildActive(serverId, settings);');
  const hook = connect.indexOf('if (opts.onDials) {');
  assert.ok(build !== -1 && hook > build, 'told after the config is built');
  const block = connect.slice(hook, connect.indexOf('if (stale()) return abandoned;', hook));
  assert.doesNotMatch(block, /settings = |config\.[\w.]+ = |plan\.[\w.]+ = /, 'the hook reads; it writes nothing');
  assert.equal(connect.split('opts.onDials').length - 1, 2, 'used in that one place');
  // every by-hand and automatic rebuild is this one function
  assert.match(MAIN, /ipcMain\.handle\('settings:apply', \(\) => hardReconnect\('settings', \{ byHand: true, needCore: true \}\)\);/);
  assert.match(sliceBetween('main', "ipcMain.handle('vpn:reconnect'", '\n  });'), /return await hardReconnect\('user', \{ byHand: true \}\);/);
  assert.match(fn('async function runRecovery(reason, attempt) {'), /res = await hardReconnect\(reason, \{ recovery: true, attempt \}\);/);
  assert.equal(MAIN.split('await reapplyConnection(').length - 1, 1, 'reapplyConnection has one caller: the hard reconnect');
});

/* ------------------------------ H3: the stall ------------------------------ */

test('H3: the route watch says a stall at every second miss in a row, after its notice — and never while it answers', async () => {
  const said = [];
  let answer = false;
  const w = createRouteWatch({ probe: async () => answer, onChange: (n) => said.push(n ? 'dead' : 'back'), onStall: () => said.push('stall'), timing: { firstMs: 1, everyMs: 3, recheckMs: 1 } });
  w.start({ id: 'serverDead', name: 'x' }, 1);
  const until = async (pred) => { for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 2)); assert.ok(pred(), said.join(',')); };
  await until(() => said.filter((x) => x === 'stall').length >= 3);
  assert.deepEqual(said.slice(0, 2), ['dead', 'stall'], 'the notice first, then the hand-over');
  assert.equal(said.filter((x) => x === 'dead').length, 1, 'the notice is said once');
  answer = true;
  await until(() => said.includes('back'));
  const n = said.length;
  await new Promise((r) => setTimeout(r, 30));
  w.stop();
  assert.equal(said.length, n, 'a way out that answers stalls nothing');
});

/** onRouteStalled() from main.js's own source, over the real policy and a held clock. */
function stallHarness({ auto = true } = {}) {
  let clock = 0;
  const env = {
    drops: createRebuildPolicy(POLICIES.desktop, { now: () => clock }),
    recovers: [], logs: [], state: { reload: true, conn: 'connected' },
    getSettings: () => ({ autoReconnectOnNetworkChange: auto })
  };
  const make = new Function('env', 'STALLED', `
    const { drops, getSettings } = env;
    const canReload = () => env.state.reload;
    const conn = { get state() { return env.state.conn; } };
    const store = { get: () => 'srv1' };
    const send = (ch, p) => { if (ch === 'log') env.logs.push(p.line); };
    const recoverFromNetworkChange = async (reason) => { env.recovers.push(reason); };
    ${fn('function onRouteStalled() {')}
    return onRouteStalled;
  `);
  return Object.assign(env, { stalled: make(env, STALLED), advance: (ms) => { clock += ms; } });
}

test('H3: a stall is rebuilt by the recovery as tunnel-stalled — at most one per ten minutes, inside the drops’ budget, only with automatic reconnect on, never beside a rebuild', () => {
  const h = stallHarness();
  h.stalled();
  assert.deepEqual(h.recovers, [STALLED]);
  h.advance(9 * 60 * 1000);
  h.stalled();
  assert.deepEqual(h.recovers, [STALLED], 'not again inside the gap (the owner’s D6: the router’s limits)');
  h.advance(60 * 1000);
  h.stalled();
  assert.equal(h.recovers.length, 2, 'ten minutes on, it may');
  // the same budget a drop spends: no third policy
  const b = stallHarness();
  b.drops.take(); b.drops.take(); b.drops.take();
  b.stalled();
  assert.deepEqual(b.recovers, []);
  assert.match(b.logs.at(-1), /rebuilt too often lately/);
  // automatic reconnect off, a rebuild in flight, not connected: nothing
  const off = stallHarness({ auto: false });
  off.stalled();
  assert.deepEqual(off.recovers, []);
  for (const state of [{ reload: false, conn: 'connected' }, { reload: true, conn: 'reconnecting' }]) {
    const busy = stallHarness();
    busy.state = state;
    busy.stalled();
    assert.deepEqual(busy.recovers, []);
    assert.equal(busy.drops.takeStall().ok, true, 'and the gap is not spent on it');
  }
  // wired: the watch's stall, after the hello-cut reload had its turn; a stall is a drop for the recovery and the window
  assert.match(MAIN, /onStall: \(\) => \{ if \(stallSkip\) \{ stallSkip = false; return; \} onRouteStalled\(\); \},/);
  assert.match(MAIN, /const DROP_REASONS = new Set\(\['core-exited', 'tunnel-exited', 'reload-failed', 'tunnel-stalled'\]\);/);
});

/* ------------------------------ the window ------------------------------ */

test('H4 in the window: no banner for a rebuild’s own block, the reconnect’s own words when it stays, one way out on screen, and Retry reconnects under the block', () => {
  const { read } = require('./hostSource');
  const APP = read('src/renderer/app.js');
  const I18N = read('src/renderer/i18n.js');
  for (const key of ['kill.reconnectHold', 'net.verifyFailed']) assert.equal(I18N.split(`'${key}':`).length - 1, 2, `${key}: one fa and one en string`);
  assert.match(APP, /const pending = !!\(d && d\.pending\);\n\s*if \(banner\) banner\.hidden = !state\.killEngaged \|\| pending;/);
  assert.match(APP, /const key = d && d\.why === 'reconnect' \? 'kill\.reconnectHold' : 'kill\.blocked';/);
  assert.match(APP, /gb\.hidden = !\(d\.state === 'reconnect-failed' && d\.guardHeld\) \|\| !!state\.killEngaged;/);
  const retry = APP.slice(APP.indexOf("$('#killReconnect').onclick"));
  assert.ok(retry.indexOf('window.api.reconnect()') !== -1 && retry.indexOf('window.api.reconnect()') < retry.indexOf('window.api.disconnect()'), 'a disconnect first would lift the block it is holding');
  assert.match(APP, /if \(reason === 'verify-failed'\) return 'net\.verifyFailed';/);
});
