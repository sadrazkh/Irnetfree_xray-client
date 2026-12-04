'use strict';
/**
 * How a subscription is fetched and auto-updated, on the desktop and the router
 * service, held to the fixture Android's tests read too
 * (tests/fixtures/subscription/http-policy.json; plan 06 I1 and I9):
 *
 *  - the User-Agent: each subscription picks one (the owner's OQ-27, D-044);
 *    v2rayNG for a new one and for a record without the key; the desktop's
 *    records from before keep XrayClient, given it once by migrateStoredSub;
 *  - auto-update: a missing switch is on, as on Android, and the desktop's old
 *    records keep the value they were read as; a refresh that failed waits out
 *    the interval before the next, as Android's SubRefresh.due (OQ-23, D-038).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');

const S = require('../src/main/subscription');
const { createStoreView } = require('../src/main/host/storeView');
const { DEFAULT_SETTINGS } = require('../src/main/host/defaultSettings');
const { withShared, text } = require('./hostSource');

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/subscription/http-policy.json'), 'utf8'));
const LINK = 'vless://11111111-2222-3333-4444-555555555555@a.example.com:443?security=tls&sni=a.example.com#A';

function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${srv.address().port}`,
      close: () => new Promise((r) => srv.close(() => r()))
    }));
  });
}

function manager(subs, fetch) {
  const store = { subs, servers: [] };
  const mgr = new S.SubscriptionManager({
    getSubs: () => JSON.parse(JSON.stringify(store.subs)),
    setSubs: (a) => { store.subs = a; },
    getServers: () => JSON.parse(JSON.stringify(store.servers)),
    setServers: (a) => { store.servers = a; },
    fetch
  });
  return { store, mgr };
}

/* ------------------------------ the User-Agent (I1) ------------------------------ */

test('the User-Agents and the default are the shared fixture’s, which Android’s test reads too', () => {
  assert.deepEqual({ ...S.USER_AGENTS }, FX.userAgents);
  assert.equal(S.DEFAULT_USER_AGENT, FX.defaultUserAgent);
  for (const [id, header] of Object.entries(FX.userAgents)) assert.equal(S.userAgentOf(id), header);
  assert.equal(S.userAgentOf(undefined), FX.userAgents[FX.defaultUserAgent], 'none: the default');
  assert.equal(S.userAgentOf(FX.unknownUserAgent.id), FX.unknownUserAgent.header, 'an id this version does not know: the default');
  assert.equal(S.userAgentOf('__proto__'), FX.userAgents[FX.defaultUserAgent]);
});

test('a fetch sends the subscription’s own User-Agent, and v2rayNG without one', async () => {
  const seen = [];
  const s = await serve((req, res) => { seen.push(req.headers['user-agent']); res.writeHead(200); res.end(LINK); });
  try {
    await S.fetchSubscription(s.url + '/s', 'sub1');
    await S.fetchSubscription(s.url + '/s', 'sub1', { userAgent: 'xrayclient' });
    await S.fetchSubscription(s.url + '/s', 'sub1', { userAgent: 'v2rayng' });
    assert.deepEqual(seen, ['v2rayNG/1.9.5', 'XrayClient/1.0 (subscription)', 'v2rayNG/1.9.5']);
  } finally { await s.close(); }
});

test('a refresh asks with the agent its record names; a new subscription is v2rayNG and auto-updated', async () => {
  const asked = [];
  const { store, mgr } = manager([{ id: 'old', url: 'https://a.example/s', autoUpdate: true, userAgent: 'xrayclient' }], async (url, subId, opts) => {
    asked.push([subId, opts && opts.userAgent]);
    const { servers, errors } = require('../src/main/parser').parseMany(LINK);
    for (const x of servers) x.subId = subId;
    return { servers, errors, usage: null };
  });
  await mgr.refresh('old');
  const { sub } = await mgr.add('https://b.example/s', 'B');
  assert.equal(sub.userAgent, 'v2rayng');
  assert.equal(sub.autoUpdate, true);
  assert.deepEqual(asked, [['old', 'xrayclient'], [sub.id, 'v2rayng']]);
  // chosen on the card: kept, and used from the next refresh
  mgr.setUserAgent(sub.id, 'xrayclient');
  assert.equal(store.subs.find((x) => x.id === sub.id).userAgent, 'xrayclient');
  assert.throws(() => mgr.setUserAgent(sub.id, 'curl/8'), /unknown User-Agent/);
  assert.equal(store.subs.find((x) => x.id === sub.id).userAgent, 'xrayclient', 'a refused id changes nothing');
});

/* ------------------------------ the store's old records ------------------------------ */

test('migrateStoredSub: a record from before keeps what it ran with — XrayClient, and auto-update as the desktop read it', () => {
  assert.deepEqual(S.migrateStoredSub({ id: 'a', url: 'u' }), { id: 'a', url: 'u', autoUpdate: false, userAgent: 'xrayclient' });
  assert.deepEqual(S.migrateStoredSub({ id: 'a', url: 'u', autoUpdate: true }), { id: 'a', url: 'u', autoUpdate: true, userAgent: 'xrayclient' });
  assert.deepEqual(S.migrateStoredSub({ id: 'a', url: 'u', autoUpdate: 1 }), { id: 'a', url: 'u', autoUpdate: true, userAgent: 'xrayclient' }, 'startAuto read a truthy value as on');
  assert.deepEqual(S.migrateStoredSub({ id: 'a', url: 'u', autoUpdate: null }), { id: 'a', url: 'u', autoUpdate: false, userAgent: 'xrayclient' });
  const done = { id: 'a', url: 'u', autoUpdate: false, userAgent: 'v2rayng' };
  assert.equal(S.migrateStoredSub(done), done, 'nothing to do: the very same object');
  const future = { id: 'a', url: 'u', autoUpdate: true, userAgent: 'some-future-agent' };
  assert.equal(S.migrateStoredSub(future), future, 'an id a newer version wrote is left as it is');
});

test('the store migration writes once, and a launch after it writes nothing', () => {
  const data = { subscriptions: [{ id: 'a', url: 'u1' }, { id: 'b', url: 'u2', autoUpdate: true, userAgent: 'v2rayng' }] };
  let writes = 0;
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { writes++; data[k] = v; }, setLazy: () => {} };
  const view = createStoreView({ store: () => store, defaults: DEFAULT_SETTINGS, send: () => {}, pendingKeys: () => [] });
  view.migrateSubscriptions();
  assert.equal(writes, 1);
  assert.deepEqual(data.subscriptions, [
    { id: 'a', url: 'u1', autoUpdate: false, userAgent: 'xrayclient' },
    { id: 'b', url: 'u2', autoUpdate: true, userAgent: 'v2rayng' }
  ]);
  view.migrateSubscriptions();
  assert.equal(writes, 1, 'the second launch has nothing to do');
});

test('both hosts migrate the subscriptions at start and after a backup restore', () => {
  for (const host of ['main', 'service']) {
    const src = text(host);
    assert.match(src, /migrateServers\(\);\n\s*migrateSubscriptions\(\);/, `${host}: at start, after the servers`);
    assert.match(src, /subscriptions: r\.next\.subscriptions\.map\(migrateStoredSub\)/, `${host}: a restored backup`);
    assert.match(src, /'subs:userAgent'/, `${host}: the card's choice reaches the manager`);
  }
  assert.match(withShared('main'), /function migrateSubscriptions\(\)/);
});

/* ------------------------------ auto-update and its back-off (I9) ------------------------------ */

test('autoUpdateDue follows the shared cases Android’s SubRefresh.due is held to', () => {
  assert.equal(FX.autoUpdateMissing, true);
  for (const c of FX.due) assert.equal(S.autoUpdateDue(c.sub, c.now, c.maxAgeMs), c.due, c.why);
});

test('a failed automatic refresh is not fetched again until the interval has passed; a good one neither', async () => {
  let calls = 0;
  const { store, mgr } = manager([
    { id: 'bad', url: 'https://bad.example/s', autoUpdate: true, userAgent: 'v2rayng' },
    { id: 'good', url: 'https://good.example/s', autoUpdate: true, userAgent: 'v2rayng' },
    { id: 'off', url: 'https://off.example/s', autoUpdate: false, userAgent: 'v2rayng' }
  ], async (url, subId) => {
    calls++;
    if (subId === 'bad') throw new Error('timeout');
    const { servers, errors } = require('../src/main/parser').parseMany(LINK);
    for (const x of servers) x.subId = subId;
    return { servers, errors, usage: null };
  });
  const errors = [];
  mgr.opts.onError = (s, e) => errors.push([s.id, e.message]);
  const hour = 60 * 60 * 1000;
  assert.deepEqual(mgr.autoTick(hour), ['bad', 'good'], 'never fetched: both due; the switched-off one never');
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
  assert.deepEqual(errors, [['bad', 'timeout']]);
  const bad = store.subs.find((x) => x.id === 'bad');
  assert.ok(bad.lastTried > 0 && bad.lastError === 'timeout', 'the failure is remembered');
  assert.ok(!store.subs.find((x) => x.id === 'good').lastError);
  // five minutes later (the next tick): neither is due — the failed one waits too
  assert.deepEqual(mgr.autoTick(hour, Date.now() + 5 * 60 * 1000), []);
  // an hour later both are
  assert.deepEqual(mgr.autoTick(hour, Date.now() + hour + 1000), ['bad', 'good']);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
});

test('a subscription still being fetched is not started again by the next tick', async () => {
  let release;
  const { mgr } = manager([{ id: 'slow', url: 'https://s.example/s', autoUpdate: true }], () => new Promise((r) => { release = r; }));
  assert.deepEqual(mgr.autoTick(60000), ['slow']);
  assert.deepEqual(mgr.autoTick(60000, Date.now() + 10 * 60000), [], 'in flight');
  release({ servers: [], errors: [], usage: null });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(mgr.inFlight.size, 0);
});

test('the timer looks every five minutes at most, and an interval under five minutes is five', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ticks = [];
  const { mgr } = manager([], async () => ({ servers: [], errors: [] }));
  mgr.autoTick = (maxAge) => { ticks.push(maxAge); return []; };
  mgr.startAuto(60);
  t.mock.timers.tick(S.AUTO_TICK_MS);
  assert.deepEqual(ticks, [60 * 60000], 'one look after five minutes, for an hour’s interval');
  mgr.startAuto(1);
  t.mock.timers.tick(5 * 60000);
  assert.deepEqual(ticks, [60 * 60000, 5 * 60000]);
  mgr.stopAuto();
});
