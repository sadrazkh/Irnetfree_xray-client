'use strict';
/**
 * Phase 3R on the router's service (docs/superpowers/plans/2026-12-03-
 * reconnect-without-leaks.md), driven for real over the gateway fakes:
 *
 *   R-H1  a rebuild's own block: with the kill switch OFF in the settings the
 *         LAN is blocked for a Reconnect, an Apply and every recovery — the
 *         table, no boot snippet — and lifted once the tunnel is back and
 *         answers; with the switch ON nothing about its table changes.
 *   R-H2  the rebuild is verified with the watchdog's probe: a miss by hand
 *         goes to the recovery (the block stays), a miss in a recovery is a
 *         failed attempt, a stall's own rebuild is kept as built; a Reconnect
 *         by hand lets the next stall be rebuilt at once.
 *
 * And the owner's standing rule: the hard reconnect hands the builder what a
 * plain connect hands it — the same config for Single, Chain, Pool and
 * Advanced with and without a base.
 */
process.env.IRNETFREE_PLATFORM = 'openwrt';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('./serviceHarness');
const { makeProxyServer } = require('../src/main/parser');
const { ksSnippet, createKillSwitch } = require('../src/main/killSwitchOpenwrt');

process.setMaxListeners(80);
test.after(() => H.cleanupDirs());
const { SERVER, SERVER_B, start, until, sleep, connectedCount } = H;
const SERVER_C = Object.assign(makeProxyServer({ type: 'socks', address: '192.0.2.12', port: 1080, name: 'third' }), { id: 'srv-3' });

const timing = (over = {}) => Object.assign({}, H.fakes.deps(H.fakes.makeState()).timing, { routerBackoffMs: [30, 30, 30], crashWindowMs: 0, verifyTries: 2, verifyGapMs: 5 }, over);
/** A router whose tunnel answers the verify with `answers` in turn (the last one repeats). */
function router(store, answers, over = {}) {
  let s;
  const probeTunnel = async () => answers[Math.min(s.probes++, answers.length - 1)];
  s = Object.assign(start(store, Object.assign({ probeTunnel, timing: timing(over.timing) }, over.deps || {})), { probes: 0 });
  return s;
}
const nft = (s) => s.state.commands.filter((c) => /^nft /.test(c));
const loads = (s) => nft(s).filter((c) => c === 'nft -f /tmp/irnetfree-ks.nft').length;
const deletes = (s) => nft(s).filter((c) => c === 'nft delete table inet irnetfree_ks').length;
const ks = (s) => s.service.connSnapshot().killSwitch;
const said = (s, re) => s.logs.some((l) => re.test(l.line));

/* ------------------------------ the module: persist ------------------------------ */

test('R-H1: arm({ persist: false }) loads the same table and writes no boot snippet — one already there goes; setBypassMacs and ensure keep it that way', async () => {
  const files = new Map();
  const mem = {
    writeFileSync: (p, text) => files.set(p, String(text)), unlinkSync: (p) => { if (!files.delete(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    mkdirSync: () => {}
  };
  const ran = [];
  let gone = false;
  const run = async (cmd, args) => { ran.push([cmd, ...args].join(' ')); if (gone && args[0] === 'list') throw new Error('No such file or directory'); return ''; };
  const k = createKillSwitch({ run, dataDir: '/etc/irnetfree', fs: mem, tmpDir: '/tmp' });
  await k.arm({ bypassMacs: ['aa:bb:cc:dd:ee:01'], persist: false });
  assert.deepEqual(ran, ['nft -c -f /tmp/irnetfree-ks.nft', 'nft -f /tmp/irnetfree-ks.nft'], 'validated, then loaded — as the switch itself');
  assert.equal(files.get('/tmp/irnetfree-ks.nft'), ksSnippet({ bypassMacs: ['aa:bb:cc:dd:ee:01'] }), 'the very same table');
  assert.equal(files.has(k.snippetPath), false, 'no boot snippet: it never outlives a reboot');
  assert.equal(k.isArmed(), true);
  assert.equal(k.isPersistent(), false);
  await k.setBypassMacs(['aa:bb:cc:dd:ee:02']);
  assert.equal(files.has(k.snippetPath), false, 'a change of the excluded devices writes none either');
  gone = true;
  assert.equal(await k.ensure(), true);
  assert.equal(files.has(k.snippetPath), false, '…nor does a re-arm after a firewall flush');
  gone = false;
  // the switch comes on: the snippet is owed; and off again under a rebuild: it goes, the table stays
  await k.arm({ bypassMacs: [], persist: true });
  assert.equal(files.has(k.snippetPath), true);
  assert.equal(k.isPersistent(), true);
  await k.arm({ bypassMacs: [], persist: false });
  assert.equal(files.has(k.snippetPath), false);
  assert.equal(k.isArmed(), true);
  await k.disarm();
  assert.equal(k.isPersistent(), false);
  // the default is the switch's own: with its snippet
  await k.arm({});
  assert.equal(files.has(k.snippetPath), true);
});

/* ------------------------------ R-H1 / R-H2 by hand ------------------------------ */

test('R-H1 + R-H2: a Reconnect with the kill switch off blocks the LAN for the rebuild, asks the rebuilt tunnel, and lifts the block once it answers — no boot snippet at any point', async (t) => {
  const s = router({}, [true]);
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', SERVER.id);
  assert.equal(loads(s), 0, 'a plain connect with the switch off arms nothing');
  assert.deepEqual(ks(s), { enabled: false, armed: false, blocking: false });
  const snippet = require('node:path').join(s.dir, 'killswitch.nft');
  const before = s.state.commands.length;
  const r = await s.service.invoke('vpn:reconnect');
  assert.equal(r.ok, true);
  const cmds = s.state.commands.slice(before);
  const load = cmds.indexOf('nft -f /tmp/irnetfree-ks.nft');
  const del = cmds.lastIndexOf('nft delete table inet irnetfree_ks');
  assert.ok(load !== -1 && del > load, 'loaded for the rebuild, deleted after it: ' + cmds.join(' | '));
  assert.equal(s.probes, 1, 'the rebuilt tunnel was asked');
  assert.equal(connectedCount(s), 2);
  assert.deepEqual(ks(s), { enabled: false, armed: false, blocking: false });
  assert.equal(fs.existsSync(snippet), false, 'never a boot snippet for a rebuild’s own block');
  assert.ok(said(s, /LAN internet is blocked for the rebuild \(the kill switch is off in the settings/), 'said');
  // the block was in before the old gateway went: the table's load precedes the rebuild's 'connecting'
  const events = s.events.map(([ch, p]) => (ch === 'killswitch' ? 'ks:' + p.armed : ch === 'status' ? p.state : null)).filter(Boolean);
  const armedAt = events.indexOf('ks:true');
  assert.ok(armedAt !== -1 && armedAt < events.lastIndexOf('connecting'), events.join(', '));
  assert.equal(events.at(-1) === 'ks:false' || events.lastIndexOf('ks:false') > events.lastIndexOf('connected'), true, 'lifted after "connected" — after the verify');
});

test('R-H1: with the kill switch ON a Reconnect leaves its table and its snippet exactly as they were', async (t) => {
  const s = router({ settings: { killSwitch: true } }, [true]);
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', SERVER.id);
  const n = loads(s);
  const d = deletes(s);   // (the start's own sweep, before there was an intent)
  assert.equal(n >= 1, true);
  const r = await s.service.invoke('vpn:reconnect');
  assert.equal(r.ok, true);
  assert.equal(loads(s), n, 'not loaded again');
  assert.equal(deletes(s), d, 'and not lifted: the switch itself still wants it');
  assert.deepEqual(ks(s), { enabled: true, armed: true, blocking: false });
  assert.equal(s.probes, 1, 'verified all the same');
});

test('R-H2: a rebuild by hand that comes up and does not answer keeps the LAN blocked and goes to the recovery, which rebuilds until it answers', async (t) => {
  // by hand: two asks, both missed; the recovery's rebuild answers
  const s = router({}, [false, false, true]);
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', SERVER.id);
  const r = await s.service.invoke('vpn:reconnect');
  assert.equal(r.ok, false);
  assert.equal(r.verifyFailed, true);
  assert.match(r.error, /does not answer/);
  assert.equal(ks(s).armed, true, 'the block stays (the owner’s D3)');
  assert.ok(said(s, /The connection was rebuilt but the tunnel does not answer — LAN internet stays blocked/));
  const rec = s.statuses.filter((x) => x.state === 'reconnecting').at(-1);
  assert.deepEqual([rec.reason, rec.attempt], ['gateway-failed', 2], 'the recovery takes it over from its second attempt, after the first wait');
  await until(() => said(s, /^Connection restored$/), 'the recovery’s rebuild answering', 8000);
  await until(() => !ks(s).armed, 'the block lifted once it answers');
  assert.equal(connectedCount(s), 3, 'the connect, the Reconnect, the recovery’s rebuild');
  assert.equal(s.probes, 3);
});

test('R-H2: in a recovery a rebuild that does not answer is a failed attempt — through the backoff table, then kept as built and left to the watchdog; the block lifts with it', async (t) => {
  const s = router({}, [false], { timing: { routerBackoffMs: [20, 20, 20] } });
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', SERVER.id);
  s.state.xray.crash();   // a drop: the recovery rebuilds
  await until(() => said(s, /kept as built; not rebuilt again for a while/), 'the policy’s end of the retries', 10000);
  assert.equal(s.logs.filter((l) => l.line === 'The connection was rebuilt but the tunnel does not answer').length, 2, 'attempts 1 and 2 are retried (a table of three waits)');
  await until(() => !ks(s).armed, 'the block goes with the connection that is kept');
  assert.equal(s.service.connSnapshot().state, 'connected');
  assert.ok(!said(s, /^Connection restored/), 'and nobody calls it restored');
  await sleep(120);
  assert.equal(connectedCount(s), 4, 'the connect, then three rebuilds — and no fourth');
});

test('R-H2: a plan the route watch would not judge is never verified (an advanced plan with a direct default)', async (t) => {
  const s = router({ settings: { advancedRouting: true, routeDefault: 'direct', routeRules: [{ type: 'domain', value: 'a.example', target: SERVER.id }] } }, [false]);
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', '__advanced__');
  const r = await s.service.invoke('vpn:reconnect');
  assert.equal(r.ok, true, 'not judged: it could never answer');
  assert.equal(s.probes, 0);
  assert.equal(ks(s).armed, false, 'and the rebuild’s block is lifted');
});

test('R-H1: a disconnect during a held block lifts it; so does a shutdown — nothing is left blocking a LAN with the VPN off', async (t) => {
  const s = router({}, [false, false, false, false, false, false]);
  await s.service.invoke('connect', SERVER.id);
  await s.service.invoke('vpn:reconnect');
  assert.equal(ks(s).armed, true);
  const d = deletes(s);
  await s.service.invoke('disconnect');
  assert.equal(ks(s).armed, false);
  assert.equal(deletes(s), d + 1, 'the table is deleted with the user’s disconnect');
  await s.service.shutdown();
  // a shutdown with the block held
  const q = router({}, [false]);
  await q.service.invoke('connect', SERVER.id);
  await q.service.invoke('vpn:reconnect');
  assert.equal(ks(q).armed, true);
  const dq = deletes(q);
  await q.service.shutdown();
  assert.equal(deletes(q), dq + 1, 'it has no boot snippet and nobody left to lift it');
  void t;
});

/* ------------------------------ the standing rule ------------------------------ */

/** Every leaf where two configs differ, as paths. */
function diff(a, b, at = '', out = []) {
  if (a === b) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], at + '/' + k, out);
    return out;
  }
  out.push(at);
  return out;
}

test('the hard reconnect hands the builder what the connect handed it: the same config for Single, Chain, Pool and Advanced with and without a base', async (t) => {
  const acme = { id: 'acme', name: 'Acme Chain', members: [SERVER.id, SERVER_B.id] };
  const rules = [{ type: 'domain', value: 'a.example', target: SERVER_B.id }, { type: 'ip', value: '10.0.0.0/8', target: 'chain:acme' }];
  const adv = { advancedRouting: true, routeDefault: SERVER.id, routeRules: rules };
  const based = { id: 'rp-work', name: 'Work', rules: [{ type: 'domain', value: 'b.example', target: SERVER_B.id }, { type: 'ip', value: '10.0.0.0/8', target: 'chain:acme' }], def: SERVER_C.id, defVia: 'none', useMode: false, base: SERVER.id };
  const servers = [SERVER, SERVER_B, SERVER_C];
  const cases = [
    ['single', SERVER.id, { servers }],
    ['chain', 'acme', { servers, chains: [acme] }],
    ['pool', '__pool__', { servers, chains: [acme], pool: [{ id: 'p1', name: 'one', target: SERVER.id, socksPort: 47811, enabled: true }, { id: 'p2', name: 'two', target: 'chain:acme', socksPort: 47812, enabled: true }] }],
    ['advanced', '__advanced__', { servers, chains: [acme], settings: adv }],
    ['advanced with a base', '__advanced__:rp-work', { servers, chains: [acme], routingProfiles: [based], settings: adv }]
  ];
  for (const [what, target, store] of cases) {
    const s = router(store, [true]);
    t.after(() => s.service.shutdown());
    await s.service.invoke('connect', target);
    const r = await s.service.invoke('vpn:reconnect');
    assert.equal(r.ok, true, what);
    const starts = s.state.xray.starts;
    assert.equal(starts.length, 2, what);
    assert.equal(starts[0].engine, starts[1].engine, what);
    // Two things are picked afresh by every connect, hard or not: the two free
    // loopback ports (the core's control API, the chain relay). Nothing else may differ.
    const paths = diff(starts[0].config, starts[1].config);
    for (const p of paths) assert.match(p, /\/(port|listen|address)$|\/servers\/\d+\/port$/, `${what}: ${p} differs between the connect and the hard reconnect`);
    const ports = (cfg) => JSON.stringify(cfg).match(/\b(4[0-9]{4}|[1-6][0-9]{4})\b/g) || [];
    assert.equal(ports(starts[0].config).length, ports(starts[1].config).length, what);
    assert.ok(paths.length <= 8, `${what}: only the free ports differ, not ${paths.join(', ')}`);
    // …and the plan the gateway was built from: the same bypass, the same exclusions
    const gws = s.state.inners.filter((i) => i.bypass);
    if (gws.length >= 2) assert.deepEqual(gws.at(-1).bypass, gws[0].bypass, what);
    // the verify ran only where the route watch would watch (never the pool)
    assert.equal(s.probes, what === 'pool' ? 0 : 1, `${what}: verified ${s.probes} time(s)`);
  }
});

/* ------------------------------ the stall gap ------------------------------ */

test('R-H2: a Reconnect by hand lets the next stall be rebuilt at once (the watchdog’s ten-minute gap starts over)', async (t) => {
  // the watchdog: misses twice → rebuilds as tunnel-stalled; a second stall inside the gap is not rebuilt…
  let answer = false;
  let s;
  const probeTunnel = async () => { s.probes++; return answer; };
  s = Object.assign(start({}, { probeTunnel, timing: timing({ tunnelWatchMs: 40, tunnelRecheckMs: 20, tunnelRebuildGapMs: 600000 }) }), { probes: 0 });
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', SERVER.id);
  await until(() => said(s, /Tunnel watchdog: the tunnel did not answer twice in a row — the gateway is up but nothing passes/), 'the first stall rebuild', 8000);
  await until(() => said(s, /kept as built; not rebuilt again for a while/), 'a stall’s own rebuild is kept as built (no retry loop)', 8000);
  assert.equal(ks(s).armed, false, 'and its block lifted');
  await until(() => said(s, /not rebuilt again, the last watchdog rebuild was/), 'the gap holding the second stall', 8000);
  const rebuilds = () => s.logs.filter((l) => /Tunnel watchdog: the tunnel did not answer twice in a row — the gateway is up/.test(l.line)).length;
  assert.equal(rebuilds(), 1);
  // …until the user reconnects by hand (the tunnel answers that one's verify, then stalls again)
  answer = true;
  assert.equal((await s.service.invoke('vpn:reconnect')).ok, true);
  answer = false;
  await until(() => rebuilds() === 2, 'the next stall rebuilt at once after the Reconnect', 8000);
});
