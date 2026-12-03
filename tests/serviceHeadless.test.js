'use strict';
/**
 * The headless service OFF a router (a Linux server, a desktop running the
 * service): what a drop and a Reconnect do there, where the desktop app is the
 * model (plan 01 Part A: A3, A8, A9). The same service the router tests drive,
 * with the cores faked (tests/gatewayFakes.js) — and in proxy mode (tunMode
 * off): nothing here may touch this machine's network. The system proxy is a
 * fake that records what it was told.
 */
delete process.env.IRNETFREE_PLATFORM;
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createService } = require('../src/server/service');
const { isOpenwrt } = require('../src/main/openwrtNet');
const fakes = require('./gatewayFakes');
const { SERVER, PORTS, until, sleep, connectedCount } = require('./serviceHarness');

process.setMaxListeners(60);
const ON_ROUTER = isOpenwrt() && 'this machine is a router';

const HEADLESS = Object.assign({
  autoUpdateSubs: false, autoUpdateAssets: 'off', autoConnect: false, tunMode: false, systemProxy: true,
  lang: 'en', routingMode: 'global', blockAds: false, autoReconnectOnNetworkChange: true
}, PORTS);

const dirs = [];
const started = [];
test.afterEach(async () => { for (const s of started.splice(0)) await s.service.shutdown().catch(() => {}); });
test.after(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

/** A non-router service on a fresh data dir; statuses, logs and the system proxy's story recorded. */
function start(settings = {}, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-headless-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ servers: [SERVER], settings: Object.assign({}, HEADLESS, settings) }));
  const state = fakes.makeState();
  const proxy = [];
  const service = createService({ dataDir: dir, deps: fakes.deps(state, Object.assign({ setSystemProxy: async (on) => { proxy.push(on); } }, extra)) });
  const statuses = [];
  const logs = [];
  const xrayStatus = [];
  service.onEvent((ch, p) => {
    if (ch === 'status') statuses.push(p);
    if (ch === 'log') logs.push(p);
    if (ch === 'xray-status') xrayStatus.push(p);
  });
  const s = { service, state, statuses, logs, xrayStatus, proxy, dir };
  started.push(s);
  return s;
}
const lines = (s) => s.logs.map((l) => l.line).join('\n');

/* ------------- A3: a drop with automatic reconnect off is not ignored (OQ-21: as the desktop) ------------- */

test('A3: automatic reconnect off — a core that dies is disconnected, not left under the proxy that points at it', { skip: ON_ROUTER }, async () => {
  // It was ignored: the clients said "disconnected" while the activeServerId,
  // the system proxy (and under TUN the tunnel and the DNS override) all still
  // pointed at a core that was gone — nothing reached the network until
  // someone acted by hand. The desktop disconnects (main.js onConnectionDrop).
  const s = start({ autoReconnectOnNetworkChange: false });
  await s.service.invoke('connect', SERVER.id);
  assert.deepEqual(s.proxy, [true]);
  s.state.xray.crash();
  await until(() => s.statuses.some((x) => x.state === 'disconnected'), 'the disconnect');
  assert.equal((await s.service.invoke('app:init')).activeServerId, null, 'no intent left for a later retry to take up');
  assert.deepEqual(s.proxy, [true, false], 'the system proxy is no longer aimed at the dead core');
  assert.match(lines(s), /The connection dropped \(core-exited\) and automatic reconnect is off — disconnecting/);
  assert.doesNotMatch(lines(s), /rebuilding the connection/, 'no rebuild is promised');
  assert.equal(s.xrayStatus.at(-1).rebuilding, false, 'the window is not told to wait for one either');
  await sleep(50);
  assert.equal(s.state.xray.starts.length, 1, 'and none is made');
  assert.ok(!s.statuses.some((x) => x.state === 'reconnecting'));
});

test('A3: …with it on, the same drop is rebuilt as before', { skip: ON_ROUTER }, async () => {
  const s = start();
  await s.service.invoke('connect', SERVER.id);
  s.state.xray.crash();
  await until(() => connectedCount(s) === 2, 'the rebuild');
  assert.equal(s.state.xray.starts.length, 2);
  assert.ok(!s.statuses.some((x) => x.state === 'disconnected'));
});

test('A3: a stop of a core already replaced (the connection whole again) is not disconnected', { skip: ON_ROUTER }, async () => {
  const s = start({ autoReconnectOnNetworkChange: false });
  await s.service.invoke('connect', SERVER.id);
  const own = s.state.xray.proc;
  s.state.xray.crash();
  // a late "stopped" of an older core: the live one runs (the real XrayManager never clears it for that)
  s.state.xray.running = true;
  s.state.xray.proc = own;
  await sleep(50);
  assert.ok(!s.statuses.some((x) => x.state === 'disconnected'), JSON.stringify(s.statuses.map((x) => x.state)));
  assert.equal((await s.service.invoke('app:init')).activeServerId, SERVER.id);
});

/* ------------------- A8: Retry after a give-up builds the connection again ------------------- */

/** A service whose recovery waits 20 ms between attempts, and so gives up fast. */
const fastGiveUp = (settings = {}) => startWith(settings, { recoverBackoffMs: [20, 20, 20] });
function startWith(settings, timing, extra = {}) {
  const s = start(settings, Object.assign({ timing: Object.assign({}, fakes.deps(fakes.makeState()).timing, timing) }, extra));
  return s;
}

test('A8: Reconnect after a give-up connects again — it answered "not connected" off a router', { skip: ON_ROUTER }, async () => {
  const s = fastGiveUp();
  await s.service.invoke('connect', SERVER.id);
  s.state.xrayFails = true;   // every rebuild's core dies on startup
  s.state.xray.crash();
  await until(() => s.statuses.some((x) => x.state === 'reconnect-failed'), 'the give-up', 10000);
  assert.equal(s.state.xray.running, false);
  s.state.xrayFails = false;  // the core can start again: the banner's Retry
  const r = await s.service.invoke('vpn:reconnect');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.state.xray.running, true);
  assert.equal(s.statuses.at(-1).state, 'connected');
  // a Retry that fails says so to every client (the 'connecting' went out)
  await s.service.invoke('disconnect');
  const t = fastGiveUp();
  await t.service.invoke('connect', SERVER.id);
  t.state.xrayFails = true;
  t.state.xray.crash();
  await until(() => t.statuses.some((x) => x.state === 'reconnect-failed'), 'the give-up', 10000);
  const failed = await t.service.invoke('vpn:reconnect');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /xray exited on startup/);
  assert.equal(t.statuses.at(-1).state, 'error');
});

/* ------------------- A9: the leak guard after a give-up, as the desktop ------------------- */

test('A9: the give-up says whether the guard still holds the adapters (the banner that gives them back)', { skip: ON_ROUTER }, async () => {
  const s = fastGiveUp();
  await s.service.invoke('connect', SERVER.id);
  s.state.xrayFails = true;
  s.state.xray.crash();
  await until(() => s.statuses.some((x) => x.state === 'reconnect-failed'), 'the give-up', 10000);
  const gave = s.statuses.find((x) => x.state === 'reconnect-failed');
  assert.equal(gave.guardHeld, false, 'nothing held here (no guard in proxy mode) — but said');
  assert.equal(gave.proxyUp, false);
});

test('A9: guard:release is refused while a connect is being built (its guard receipt), given otherwise', { skip: ON_ROUTER }, async () => {
  let ask = null;
  const held = new Promise((r) => { ask = r; });
  // the connect's question about the way out, held: a connect in flight
  const s = start({}, { pathReadsHello: () => held });
  const connecting = s.service.invoke('connect', SERVER.id);
  await sleep(10);
  const refused = await s.service.invoke('guard:release');
  assert.equal(refused.ok, false);
  assert.equal(refused.refused, 'connected');
  assert.match(refused.error, /disconnect/);
  assert.match(lines(s), /Not giving the adapters their own DNS back/);
  ask(null);
  await connecting;
  // proxy mode: no tunnel, so no guard of a connection's — the release goes ahead
  assert.deepEqual(await s.service.invoke('guard:release'), { ok: true });
});

test('A9: the service’s guard helpers are the desktop’s, body for body', () => {
  const { sourceOf } = require('./hostSource');
  const level = (src) => src.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join('\n');
  for (const name of ['reportReconnectFailed', 'guardInUse', 'releaseGuardOnRequest', 'releaseGuardAfterFailedConnect']) {
    assert.equal(level(sourceOf(name, { file: 'service' })), level(sourceOf(name, { file: 'main', topLevel: true })), name);
  }
  const SVC = require('./hostSource').text('service');
  assert.match(SVC, /'guard:release': \(\) => releaseGuardOnRequest\(\),/);
  assert.match(SVC, /if \(!\(opts && opts\.recovery\)\) p\.catch\(\(\) => releaseGuardAfterFailedConnect\(\)\.catch\(\(\) => \{\}\)\);/);
  assert.equal(SVC.split("send('status', { state: 'reconnect-failed'").length - 1, 1, 'every give-up says it through reportReconnectFailed');
  assert.ok(sourceOf('reportReconnectFailed', { file: 'service' }).includes("send('status', { state: 'reconnect-failed'"));
});

/* ------------- A10: a test under our own tunnel cuts the hello, off a router as on the desktop ------------- */

test('A10: the service’s tests cut TLS hellos as the desktop’s do under its own TUN — a router keeps the path’s answer alone', () => {
  const { sliceBetween, text } = require('./hostSource');
  const main = sliceBetween('main', 'const testsCutHello = () => ', ';\n');
  const svc = sliceBetween('service', 'const testsCutHello = () => ', ';\n');
  assert.equal(main, 'const testsCutHello = () => pathCut || !!(tun && tun.active);\n');
  assert.equal(svc, 'const testsCutHello = () => pathCut || (!OPENWRT && !!(tun && tun.active));\n', 'the desktop’s, with the router left as it was');
  const ask = new Function('pathCut', 'OPENWRT', 'tun', `${svc} return testsCutHello();`);
  assert.equal(ask(false, false, { active: true }), true, 'a headless desktop under its own TUN: cut');
  assert.equal(ask(false, true, { active: true }), false, 'a router under its gateway: as before');
  assert.equal(ask(true, true, { active: false }), true, 'the path reads names: cut everywhere');
  assert.equal(ask(false, false, { active: false }), false);
  // every test the service runs asks it: the ping's options and the batched real test
  const SVC = text('service');
  assert.match(sliceBetween('service', 'function latencyOpts() {', '\n  }\n'), /cutHello: testsCutHello\(\)/);
  assert.match(SVC, /buildMultiTestConfig\(batch\.map\(b => b\.target\), ports, \{ cutHello: testsCutHello\(\) \}\)/);
  assert.doesNotMatch(SVC, /buildMultiTestConfig\([^\n]*cutHello: pathCut/);
});
