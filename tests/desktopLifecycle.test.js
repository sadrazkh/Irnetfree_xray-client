'use strict';
/**
 * The desktop main process's lifecycle wiring: single instance, what runs at
 * launch, what runs on the way out, and how a dropped connection is handled.
 *
 * main.js requires Electron at load, so — like serviceOpenwrt.test.js and
 * networkRepair.test.js — these read it as text. Every behaviour that CAN run
 * without Electron lives in a module of its own with a behavioural test; what
 * is pinned here is only the order and the wiring, which is exactly the part
 * that silently rots.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Read and cut through tests/hostSource.js (LF text: the patterns below are written with \n).
const { text, sliceBetween } = require('./hostSource');
const MAIN = text('main');
/** main.js from `start` up to the first `end` after it. */
const slice = (start, end) => sliceBetween('main', start, end);

const WHEN_READY = slice('app.whenReady().then(() => {', '\n});');

/* ------------------------------ W1: one instance ------------------------------ */

test('the single-instance lock is taken at load, before anything launch-time can run', () => {
  const lock = MAIN.indexOf('app.requestSingleInstanceLock()');
  assert.notEqual(lock, -1, 'nothing asks for the single-instance lock');
  assert.equal(MAIN.indexOf('app.requestSingleInstanceLock()', lock + 1), -1, 'asked for once');
  assert.ok(lock < MAIN.indexOf('app.whenReady()'), 'the lock must be requested before the ready handler is even registered');
  // top level, not inside a function: the line starts at column 0
  assert.match(MAIN, /^const primaryInstance = app\.requestSingleInstanceLock\(\);$/m);
  assert.match(MAIN, /^if \(!primaryInstance\) app\.quit\(\);$/m, 'a second instance leaves at once');
});

test('a second instance runs no launch repair and writes no store', () => {
  // The very first statement of the ready handler is the refusal.
  assert.match(WHEN_READY, /^app\.whenReady\(\)\.then\(\(\) => \{\n {2}\/\/[^\n]*\n(?: {2}\/\/[^\n]*\n)* {2}if \(!primaryInstance\) return;\n/,
    'the ready handler must bail out before anything else when this is not the primary instance');
  const refusal = WHEN_READY.indexOf('if (!primaryInstance) return;');
  for (const after of ['new Store(', 'disarmKillSwitch()', 'repairAtLaunch()', 'createWindow()']) {
    const at = WHEN_READY.indexOf(after);
    assert.notEqual(at, -1, `ready handler: ${after} is gone`);
    assert.ok(refusal < at, `${after} runs before the single-instance refusal`);
  }
});

test('the ways out of a second instance touch nothing of the first one’s session', () => {
  // before-quit would run teardownForQuit (proxy, guard, kill switch, core);
  // the exit hook the synchronous half of it. Both belong to the lock holder.
  const beforeQuit = slice("app.on('before-quit', (e) => {", '\n});');
  assert.match(beforeQuit, /^app\.on\('before-quit', \(e\) => \{\n {2}if \(!primaryInstance\) return;/,
    'before-quit must return first thing in a second instance');
  const sync = slice('function teardownSync(', '\n}');
  assert.match(sync, /if \(!primaryInstance\b[^)]*\) return;/, 'the synchronous teardown belongs to the lock holder only');
  assert.match(MAIN, /process\.on\('exit', \(\) => teardownSync\([^)]*\)\);/);
});

test('a second launch brings the running window forward instead', () => {
  const handler = slice("app.on('second-instance'", '\n});');
  assert.match(handler, /focusWindow\(\)/);
  const focus = slice('function focusWindow()', '\n}');
  assert.match(focus, /mainWindow\.show\(\)/);
  assert.match(focus, /mainWindow\.focus\(\)/);
  assert.match(focus, /isMinimized\(\)\) mainWindow\.restore\(\)/);
  // the logon task starts us with --hidden: a running app stays in the tray
  assert.match(handler, /argv[^\n]*includes\('--hidden'\)[^\n]*return/);
});

test('the elevated relaunch hands the lock over before the new instance can ask for it', () => {
  const relaunch = slice("ipcMain.handle('app:relaunchAdmin'", '\n  });');
  const release = relaunch.indexOf('app.releaseSingleInstanceLock()');
  assert.notEqual(release, -1, 'the elevated copy would find the lock held and quit — no app at all');
  // the copy is started by the elevated helper only once this process has
  // exited (relaunch.js), so releasing just before the quit is in time
  assert.ok(release < relaunch.indexOf('app.quit()'), 'released before this instance quits');
});

/* --------------------- W2 / W11 / M2: the system proxy journal --------------------- */

test('the proxy journal is configured and a dead session’s proxy repaired at launch, before any connect', () => {
  const use = WHEN_READY.indexOf("useProxyJournal(path.join(dir, 'proxy-journal.json'))");
  const repair = WHEN_READY.indexOf('repairSystemProxy({ legacyServer: `127.0.0.1:${getSettings().httpPort}` })');
  assert.notEqual(use, -1, 'the desktop app must journal the proxy it sets (sysproxy.useProxyJournal)');
  assert.notEqual(repair, -1, 'nothing repairs a proxy left aimed at 127.0.0.1 after a crash or the update installer — and only OUR port counts as ours');
  assert.ok(WHEN_READY.indexOf('if (!primaryInstance) return;') < use, 'never in a second instance — it would undo the first one’s proxy');
  assert.ok(WHEN_READY.indexOf('new Store(') < repair, 'the settings (our HTTP port) are read from the store');
  assert.ok(use < repair && repair < WHEN_READY.indexOf('createWindow()'), 'before the window, so before any connect');
});

test('the exit hook restores the journal instead of blindly switching the proxy off', () => {
  const sync = slice('function teardownSync(', '\n}');
  assert.match(sync, /restoreSystemProxySync\(\)/);
  assert.ok(sync.indexOf('restoreSystemProxySync()') < sync.indexOf('leakGuard.releaseSync()'),
    'the proxy first: the fastest step and the one every browser depends on');
  assert.doesNotMatch(MAIN, /'ProxyEnable'/, 'no raw ProxyEnable=0 left anywhere in main.js — that killed corporate proxies');
});

test('quitting restores the proxy (and on macOS stops the core) before the steps that need a password', () => {
  const quit = slice('async function teardownForQuit() {', '\n}');
  const proxy = quit.indexOf('await setSystemProxy(false, {})');
  const mac = quit.indexOf("if (process.platform === 'darwin') {\n    try { await stopAllTuns();");
  assert.ok(proxy !== -1 && mac !== -1, quit);
  assert.ok(proxy < mac, 'a 20 s cap on an unanswered password prompt must not leave the proxy aimed at a dead port');
  const macCore = quit.indexOf("if (process.platform === 'darwin') { try { if (xray) await xray.stop(); } catch {} }");
  assert.ok(macCore !== -1 && macCore < mac, 'macOS: the core stops before the privileged steps too');
});

/* ------------------ W7: shutdown, restart or log-off while connected ------------------ */

test('a Windows session end and a macOS/Linux shutdown run the synchronous teardown', () => {
  // Electron emits no before-quit for a Windows shutdown / restart / log-off:
  // the static DNS on the tunnel peer, the strict firewall group and the proxy
  // all survived the reboot.
  const win = slice('function createWindow() {', '\n}');
  assert.match(win, /mainWindow\.on\('session-end', \(\) => teardownSync\('session-end'\)\);/);
  assert.match(WHEN_READY, /powerMonitor\.on\('shutdown', \(\) => \{\n\s*teardownSync\('session-end'\);/);
});

test('the synchronous teardown runs once, says it is quitting first, and covers the tunnel and the kill switch', () => {
  const sync = slice('function teardownSync(reason) {', '\n}');
  assert.match(sync, /if \(!primaryInstance \|\| syncTeardownDone\) return;\n\s*syncTeardownDone = true;/, 'session-end and then exit: once');
  const quitting = sync.indexOf('isQuitting = true;');
  const disc = sync.indexOf('userDisconnecting = true;');
  assert.ok(quitting !== -1 && disc !== -1, 'a tunnel killed on the way out must not be reported as a drop to recover');
  for (const step of ['restoreSystemProxySync()', 'leakGuard.releaseSync()', 'cleanupAllTunsSync()', 'name=${KILL_RULE}']) {
    const at = sync.indexOf(step);
    assert.notEqual(at, -1, `teardownSync: ${step} is gone`);
    assert.ok(quitting < at && disc < at, `${step} runs before the quitting flags are up`);
  }
  // the exit hook keeps its old platform gate for the tunnels; a session end sweeps them everywhere
  assert.match(sync, /if \(process\.platform !== 'win32' && reason === 'exit'\) return;\n\s*cleanupAllTunsSync\(\);/);
  assert.match(MAIN, /process\.on\('exit', \(\) => teardownSync\('exit'\)\);/);
});

test('a quit during a connect or a recovery leaves nothing of theirs running: the generations move first, the exit hook ends the core', () => {
  // A recovery's connect still in flight when the user quits went on past the
  // teardown's xray.stop() — it started its core again, and nothing stopped
  // that one: an orphan holding the SOCKS port the next launch needs.
  const quit = slice('async function teardownForQuit() {', '\n}');
  const firstAwait = quit.indexOf('await ');
  for (const bump of ['connGen++;', 'recoverGen++;']) {
    const at = quit.indexOf(bump);
    assert.ok(at !== -1 && at < firstAwait, `teardownForQuit: ${bump} before the first await — ${quit}`);
  }
  const sync = slice('function teardownSync(reason) {', '\n}');
  const kill = sync.indexOf('try { if (xray && xray.proc) xray.proc.kill(); } catch {}');
  assert.notEqual(kill, -1, 'the exit hook ends the core, as the headless service’s does');
  assert.ok(sync.indexOf('isQuitting = true;') < kill && sync.indexOf('userDisconnecting = true;') < kill, 'its stop is no drop to recover');
  assert.ok(kill < sync.indexOf("if (process.platform !== 'win32' && reason === 'exit') return;"), 'on every platform');
});

/* ------------------------- stale activeServerId at launch ------------------------- */

test('a launch clears the activeServerId a crash or a kill left, and connect-on-launch still has lastServerId', () => {
  const clear = WHEN_READY.indexOf("store.set('activeServerId', null)");
  assert.notEqual(clear, -1, 'a new process has no live connection; the tray marked it and a network change "recovered" it');
  assert.ok(WHEN_READY.indexOf('new Store(') < clear);
  for (const later of ['registerIpc()', 'createTray()', 'createWindow()']) {
    assert.ok(clear < WHEN_READY.indexOf(later), `${later} must already see it cleared`);
  }
  assert.match(WHEN_READY, /const lastId = store\.get\('lastServerId', null\);/, 'connect-on-launch reads lastServerId');
});

/** The ready-to-show handler (connect on launch) against fakes: what it connects to, and what it says. */
/**
 * The ready-to-show handler (connect on launch) against fakes. Its timer is
 * held: `fire()` runs it; before that, `state` is what the user did meanwhile
 * (bootCancelled — a connect or a disconnect by hand —, isQuitting, a live activeServerId).
 */
function launchConnect({ lastId, servers = [], build = () => ({}), fire = true }) {
  const out = { connects: [], logs: [], state: { bootCancelled: false, isQuitting: false, activeServerId: null } };
  let timer = null;
  const make = new Function('env', `
    const { getSettings, buildPlan, doConnect, send, updateOverlay } = env;
    const store = { get: (k, d) => (k === 'activeServerId' ? env.state.activeServerId : env.get(k, d)) };
    const setTimeout = (fn) => { env.hold(fn); };
    const mainWindow = { once: (ev, fn) => fn() };
    const flags = () => { bootCancelled = env.state.bootCancelled; isQuitting = env.state.isQuitting; };
    let bootCancelled = false, isQuitting = false;
    ${slice("mainWindow.once('ready-to-show', () => {", '\n  });')}
    return flags;
  `);
  const flags = make({
    state: out.state,
    get: (k, d) => (k === 'lastServerId' ? lastId : k === 'servers' ? servers : d),
    hold: (fn) => { timer = fn; },
    getSettings: () => ({ autoConnect: true, lang: 'en' }),
    buildPlan: build,
    doConnect: async (id) => { out.connects.push(id); },
    send: (ch, p) => { if (ch === 'log') out.logs.push(p.line); },
    updateOverlay: () => {}
  });
  out.fire = () => { flags(); if (timer) timer(); };
  if (fire) out.fire();
  return out;
}

test('connect on launch resumes any target a connect takes — advanced routing, a chain, the pool — not only a server', () => {
  // The owner's own selection is advanced routing: `servers.some(s => s.id === lastId)`
  // never matched '__advanced__', so connect-on-launch silently did nothing.
  for (const id of ['__advanced__', 'chain:c1', '__pool__', 'sv-1']) {
    assert.deepEqual(launchConnect({ lastId: id, servers: [{ id: 'sv-1' }] }).connects, [id], id);
  }
  // one that cannot be built any more is said, not silently skipped (service.js says the same)
  const gone = launchConnect({ lastId: 'sv-gone', build: () => { throw new Error('Server not found'); } });
  assert.deepEqual(gone.connects, []);
  assert.deepEqual(gone.logs, ['Auto-connect: the last connection (sv-gone) cannot be built any more — Server not found']);
  assert.deepEqual(launchConnect({ lastId: null }).connects, []);
});

test('a connect or a disconnect by hand in the launch connect’s second is not overtaken by it', () => {
  // The timer called doConnect(lastId) with no second look: a Connect clicked in
  // that second was overtaken silently (its call came back stale, no status)
  // and the app landed on the last connection instead — service.js's
  // autoConnectAtLaunch asks first.
  for (const [what, set] of [
    ['a connect or a disconnect by hand', (s) => { s.bootCancelled = true; }],
    ['a quit', (s) => { s.isQuitting = true; }],
    ['a connection already up', (s) => { s.activeServerId = 'sv-2'; }]
  ]) {
    const l = launchConnect({ lastId: '__advanced__', fire: false });
    set(l.state);
    l.fire();
    assert.deepEqual(l.connects, [], what);
  }
  // the flag is set by every connect and disconnect by hand, before it starts
  const handler = (name) => slice(`ipcMain.handle('${name}', `, '\n');
  assert.match(handler('connect'), /\{ bootCancelled = true; drops\.reset\(\); endPendingRecovery\(\); return doConnect\(id\); \}/);
  assert.match(handler('disconnect'), /\{ bootCancelled = true; return doDisconnect\(\); \}/);
  const tray = slice('function trayMenuTemplate() {', '\n}');
  assert.match(tray, /click: \(\) => \{ bootCancelled = true; drops\.reset\(\); endPendingRecovery\(\); doConnect\(it\.id\)/);
  assert.match(tray, /click: \(\) => \{ bootCancelled = true; doDisconnect\(\); \}/);
  assert.match(MAIN, /^let bootCancelled = false;/m);
});

/* ----------------------------- S5: navigation guards ----------------------------- */

test('the window navigates only to its own page and opens nothing itself; open:external takes web links only', () => {
  const win = slice('function createWindow() {', '\n}');
  assert.match(win, /webContents\.on\('will-navigate', \(e, url\) => \{\n\s*if \(!isAppPage\(url, APP_PAGE\)\) e\.preventDefault\(\);/);
  assert.match(win, /webContents\.setWindowOpenHandler\(\(\{ url \}\) => \{\n\s*if \(isWebUrl\(url\)\) shell\.openExternal\(url\);\n\s*return \{ action: 'deny' \};/);
  assert.match(win, /mainWindow\.loadFile\(APP_PAGE\);/, 'the page the guard allows is the page that is loaded');
  assert.match(MAIN, /ipcMain\.on\('open:external', \(e, url\) => \{\n\s*if \(isWebUrl\(url\)\) shell\.openExternal\(url\);/);
  assert.doesNotMatch(MAIN, /ipcMain\.on\('open:external', \(e, url\) => shell\.openExternal\(url\)\);/);
});

/* --------------------------- W12: Allow LAN firewall scope --------------------------- */

test('the Allow LAN rules open the no-auth proxy to the local subnet on private networks only', () => {
  const add = slice('async function addLanFirewall(socksPort, httpPort) {', '\n}');
  const rules = add.match(/netsh\(\['advfirewall', 'firewall', 'add', 'rule'[^\]]*\]\)/g) || [];
  assert.equal(rules.length, 2, add);
  for (const r of rules) {
    assert.match(r, /'profile=private,domain'/, 'never on a public network (café, airport)');
    assert.match(r, /'remoteip=localsubnet'/, 'never from beyond the LAN');
  }
});

/* ------------------------- W5: a connection that drops ------------------------- */

/** The drop handler's source — read per test, so a missing one fails that test, not the file. */
const dropSrc = () => slice('async function onConnectionDrop(reason) {', '\n}');

test('an unexpected core exit is a drop: the kill switch, then the recovery — not just an overlay', () => {
  const DROP = dropSrc();
  const onStatus = slice('onStatus: (state, info) => {', "send('xray-status', { state, info });");
  assert.match(onStatus, /if \(xrayReloading && state === 'stopped'\) return;/, 'a reload still swallows its own stop');
  assert.match(onStatus, /state === 'stopped' && !userDisconnecting && store\.get\('activeServerId', null\)[^\n]*\n\s*onConnectionDrop\('core-exited'\)/,
    'an exit nobody asked for must start the drop handling');
  assert.doesNotMatch(onStatus, /armKillSwitch/, 'the kill switch is armed by the drop handler, in order, before the recovery');
  const arm = DROP.indexOf('await armKillSwitch()');
  const recover = DROP.indexOf('await recoverFromNetworkChange(reason)');
  assert.ok(arm !== -1 && recover !== -1 && arm < recover, 'the block goes in (awaited) before the rebuild reads killEngaged');
  assert.match(DROP, /if \(s\.killSwitch\) \{/);
});

test('a connection that keeps dropping is given up on through the same reconnect-failed the recovery uses', () => {
  const DROP = dropSrc();
  const budget = DROP.indexOf('drops.take()');
  assert.notEqual(budget, -1, 'nothing bounds a core that starts, survives the grace and dies again');
  assert.ok(budget < DROP.lastIndexOf('await recoverFromNetworkChange(reason)'), 'the budget is spent before a rebuild of its own starts');
  assert.match(DROP, /if \(!drops\.take\(\)\) \{[\s\S]*?reportReconnectFailed\(reason,/);
  const give = slice('function reportReconnectFailed(reason, res) {', '\n}');
  assert.match(give, /state: 'reconnect-failed'/);
  assert.match(slice('async function runRecovery(reason, attempt) {', '\n}'), /reportReconnectFailed\(reason, res\);/,
    'the network-change recovery gives up through the same function');
  // the user's own connect / disconnect starts the count over
  assert.match(slice('async function doDisconnect() {', '\n}'), /drops\.reset\(\);/);
  assert.match(MAIN, /ipcMain\.handle\('connect', \(e, id\) => \{ bootCancelled = true; drops\.reset\(\); endPendingRecovery\(\); return doConnect\(id\); \}\);/);
});

test('giving up on a connection that keeps dropping leaves no tunnel or proxy aimed at the dead core', () => {
  const DROP = dropSrc();
  const give = DROP.slice(DROP.indexOf('if (!drops.take()) {'));
  assert.match(give, /if \(!\(xray && xray\.running\)\) \{\n(?:\s*if \(gen !== connGen\) return;\n)?\s*try \{ await stopAllTuns\(\); \}[^\n]*\n(?:\s*if \(gen !== connGen\) return;\n)?\s*try \{ await setSystemProxy\(false, \{\}\); \}/);
  assert.ok(give.indexOf('stopAllTuns') < give.indexOf('reportReconnectFailed'), 'torn down before the UI is told');
  assert.doesNotMatch(give.slice(0, give.indexOf('reportReconnectFailed')), /leakGuard\.release|disarmKillSwitch/,
    'the guard stays held and the kill switch stays as it is — the banners offer both back');
});

test('a recovery that cannot resolve the WireGuard endpoint uses the address of the last connect', () => {
  // The owner's corporate chain: vpn.acme.example is a NAME. A recovery rebuilds
  // under the armed kill switch and the held guard, where nothing resolves, and
  // a name left to the official core has taken the whole core down before.
  const wg = slice('async function withWgEndpointIps(serverId, settings) {', '\n}');
  assert.match(wg, /const last = lastWgEndpointIps\.get\(h\);\n\s*if \(last\) \{\n\s*map\[h\] = last;/);
  assert.match(wg, /map\[h\] = r\.ips\[0\];\n\s*lastWgEndpointIps\.set\(h, r\.ips\[0\]\);/, 'every fresh answer is remembered');
  assert.match(MAIN, /^const lastWgEndpointIps = new Map\(\);/m);
});

test('with automatic reconnect off, a dead core is torn down instead of left under the TUN, DNS and proxy', () => {
  const DROP = dropSrc();
  const at = DROP.indexOf('if (!s.autoReconnectOnNetworkChange)');
  assert.notEqual(at, -1);
  assert.match(DROP.slice(at), /reason !== 'tunnel-exited' && !s\.killSwitch[\s\S]*?await doDisconnect\(\)/,
    'nothing will rebuild it: make the "Disconnected" the UI shows true');
  // a drop the user already answered is not handled twice
  assert.match(DROP, /^async function onConnectionDrop\(reason\) \{\n {2}if \(userDisconnecting \|\| isQuitting \|\| !store\.get\('activeServerId', null\)\) return;/);
});

test('a connect whose core died while the tunnel was being built fails instead of reporting "connected"', () => {
  // The core only has to survive start()'s 1.2 s grace; the TUN and the guard
  // take seconds more. Reporting connected over a dead core told a recovery it
  // was done — and it lifted the kill switch over nothing.
  const body = slice('async function connectOnce(serverId, opts = {}) {', "send('status', {\n    state: 'connected'");
  const gate = body.lastIndexOf('if (stale()) return abandoned;');
  const dead = body.indexOf('if (!xray.running) throw new Error(');
  assert.ok(dead !== -1 && gate < dead, 'the dead-core check is the last gate before the watchers and the status');
  // (phase 3R, H1: the recovery's block is the hard reconnect's — never lifted for a rebuild that failed or abandoned itself)
  const hard = slice('async function hardReconnect(reason, opts = {}) {', '\n}');
  const firstLift = hard.indexOf('await lift(');
  for (const gate of ['if (res && res.stale) return res;', "if (!res || !res.ok) return Object.assign({ ok: false }, res, { blockHeld: blockHeldForReconnect() });"]) {
    assert.ok(hard.indexOf(gate) !== -1 && hard.indexOf(gate) < firstLift, 'the block is lifted only over a connection that came back: ' + gate);
  }
});

test('a drop waits for a connect in flight, joins a recovery in flight, and only then spends the budget', () => {
  assert.match(MAIN, /^const connectsInFlight = new Set\(\);$/m);
  assert.match(slice('function doConnect(serverId, opts) {', '\n}'), /connectOnce\(serverId, opts\)[\s\S]*connectsInFlight\.add\(p\)/);
  const DROP = dropSrc();
  const wait = DROP.indexOf('await Promise.allSettled([...connectsInFlight])');
  const join = DROP.indexOf('if (recovering) {');
  const budget = DROP.indexOf('drops.take()');
  assert.ok(wait !== -1 && join !== -1 && wait < join && join < budget, DROP);
  // a user connect that settled with a running core healed the drop: no budget, no rebuild
  const healedCheck = DROP.indexOf('if (healed() && !recovering) return liftOwnBlock();');
  assert.ok(healedCheck !== -1 && wait < healedCheck && healedCheck < budget, 'healed() is asked right after the connects in flight settle');
});

test('giving up cancels the pending retry and says nothing when the user acted meanwhile; proxyUp is false under the kill switch', () => {
  const DROP = dropSrc();
  const give = DROP.slice(DROP.indexOf('if (!drops.take()) {'));
  assert.match(give, /clearTimeout\(recoverTimer\);\s*recoverTimer = null;\s*recoverQueued = null;/);
  assert.match(give, /const gen = connGen;[\s\S]*if \(gen !== connGen\) return;[\s\S]*reportReconnectFailed/);
  assert.match(DROP, /const proxyUp = \(\) => !!\(xray && xray\.running\) && !killEngaged;/);
  assert.doesNotMatch(DROP, /\{ ok: !!\(xray && xray\.running\) \}/);
});

test('with automatic reconnect off, a drop that is not torn down still tells the UI the truth', () => {
  const DROP = dropSrc();
  const off = DROP.slice(DROP.indexOf('if (!s.autoReconnectOnNetworkChange)'), DROP.indexOf('if (recovering)'));
  assert.match(off, /reportReconnectFailed\(reason, \{ ok: proxyUp\(\)/, 'a reload that left no core, or a dead TUN, must not stay "connected"');
});

test('the kill switch is not re-armed over itself (a delete-then-add left a gap with the tunnel down)', () => {
  const arm = slice('async function armKillSwitch() {', '\n}');
  assert.match(arm, /if \(process\.platform !== 'win32'\) return \{ ok: false, error: 'windows only' \};\n(?:\s*\/\/[^\n]*\n)*\s*if \(killEngaged && await killRulePresent\(\)\) return \{ ok: true, added: false \};/);
});

test('a Retry that fails says so, instead of leaving the window on "Connecting"', () => {
  const retry = slice("ipcMain.handle('vpn:reconnect'", '\n  });');
  assert.match(retry, /catch \(e\) \{[\s\S]*send\('status', \{ state: 'error', message: e\.message \}\)/);
  // (phase 3R, H1: the Retry is the hard reconnect; a failure it reports itself keeps the block — hardReconnect.test.js)
  assert.match(retry, /return await hardReconnect\('user', \{ byHand: true \}\);/);
});

test('the elevated relaunch tears this instance down BEFORE it hands over the lock and quits', () => {
  const relaunch = slice("ipcMain.handle('app:relaunchAdmin'", '\n  });');
  const down = relaunch.indexOf('await Promise.race([teardownForQuit()');
  const release = relaunch.indexOf('app.releaseSingleInstanceLock()');
  const quit = relaunch.indexOf('app.quit()');
  assert.ok(down !== -1 && down < release && release < quit,
    'the copy repairs the same userData files and binds the same ports the moment it starts');
  assert.match(relaunch, /quitTeardown = 'done';/, 'and the quit that follows does not tear down a second time');
});

/* ------------------------------- second review ------------------------------- */

test('the give-up teardown checks, before EACH step, that no connect or disconnect took over', () => {
  const DROP = dropSrc();
  const give = DROP.slice(DROP.indexOf('if (!drops.take()) {'));
  assert.match(give, /if \(gen !== connGen\) return;\n\s*try \{ await stopAllTuns\(\); \}[^\n]*\n\s*if \(gen !== connGen\) return;\n\s*try \{ await setSystemProxy\(false, \{\}\); \}/, give);
});

test('a drop that lands during a recovery waits for it and rebuilds only if that recovery left it unhealed', () => {
  const DROP = dropSrc();
  assert.doesNotMatch(DROP, /if \(recovering\) \{ await recoverFromNetworkChange\(reason\); return; \}/, 'joining queued a second full rebuild');
  assert.match(DROP, /if \(recovering\) \{\n[\s\S]*?await \(recoveryRun \|\| Promise\.resolve\(\)\)\.catch\(\(\) => \{\}\);[\s\S]*?if \(recoverTimer \|\| recovering\) return;[\s\S]*?if \(healed\(\)\) return liftOwnBlock\(\);/);
  assert.match(DROP, /const healed = \(\) => \(reason === 'tunnel-exited' \? !!\(tun && tun\.active\) : !!\(xray && xray\.running\)\);/);
  assert.match(slice('async function recoverFromNetworkChange(reason, attempt = 0) {', '\n}'), /recoveryRun = runRecovery\(reason, attempt\);\n\s*await recoveryRun;/);
});

test('the kill switch trusts killEngaged only when the rule is really there; a drop’s arm is undone if the user disconnected meanwhile', () => {
  const arm = slice('async function armKillSwitch() {', '\n}');
  assert.match(arm, /if \(killEngaged && await killRulePresent\(\)\) return \{ ok: true, added: false \};/);
  // (phase 3R, H2: the rule asked for is the one in place — the blanket rule, or the scoped block's IPv4 rule)
  // (plan 02 W12: a read, so bounded — one that runs out answers "not there" and the caller arms again)
  assert.match(slice('function killRulePresent() {', '\n}'), /netsh\(showArgs\(killScope \? KILL_RULES\.v4\[killScope\.slot\] : KILL_RULE\), \{ timeout: tunPlatform\.READ_TIMEOUT_MS \}\)\.then\(\(\) => true, \(\) => false\)/);
  assert.match(slice('function netsh(args, { timeout = 0 } = {}) {', '\n}'), /execFile\('netsh', args, \{ windowsHide: true, timeout \}/, 'every other netsh (an add, a delete) has no limit');
  const DROP = dropSrc();
  assert.match(DROP, /armedHere = !!\(r && r\.ok && r\.added\);/);
  assert.match(DROP, /if \(armedHere\) \{\n\s*send\('log', \{ line: 'Kill switch engaged/, 'said once, not on every drop');
  assert.match(DROP, /if \(armedHere && \(userDisconnecting \|\| isQuitting \|\| !store\.get\('activeServerId', null\)\)\) \{\n\s*await disarmKillSwitch\(\);/);
});

test('a macOS/Linux shutdown that gets cancelled does not leave the app deaf for good', () => {
  assert.match(WHEN_READY, /powerMonitor\.on\('shutdown', \(\) => \{\n\s*teardownSync\('session-end'\);\n\s*scheduleShutdownCancelCheck\(\);/);
  const check = slice('function scheduleShutdownCancelCheck() {', '\n}');
  assert.match(check, /isQuitting = false;/);
  assert.match(check, /userDisconnecting = false;/);
  assert.match(check, /syncTeardownDone = false;/);
  // no automatic rebuild: on a macOS TUN that is a password prompt in the middle of a slow logout
  assert.doesNotMatch(check, /recoverFromNetworkChange/);
  assert.match(check, /reportReconnectFailed\(partial \? 'shutdown-cancelled-partial' : 'shutdown-cancelled', \{ ok: false \}\)/, 'the user (or the network watcher) rebuilds');
  assert.match(check, /\.unref\(\)/, 'never what keeps a quitting process alive');
});

test('the elevated relaunch tears nothing down until the UAC prompt was accepted', () => {
  const relaunch = slice("ipcMain.handle('app:relaunchAdmin'", '\n  });');
  const ask = relaunch.indexOf('await runElevatedRelaunch(');
  const down = relaunch.indexOf('await Promise.race([teardownForQuit()');
  assert.ok(ask !== -1 && down !== -1 && ask < down, relaunch);
  assert.match(relaunch, /catch \(e\) \{[\s\S]*return \{ ok: false, error: /, 'a cancelled prompt leaves this instance running, connected, and says so');
  assert.doesNotMatch(relaunch, /spawn\('powershell'/, 'the copy is started by the elevated helper once this instance is gone');
  // in this instance’s working directory — which only the dev relaunch (`electron .`) needs;
  // an installed build passes none (a mapped drive is invisible to the elevated token)
  assert.match(relaunch, /runElevatedRelaunch\(\{[^}]*cwd: app\.isPackaged \? null : process\.cwd\(\) \}\)/);
});

test('the window says a DROP when it was one, and says the kill switch closed the internet once', () => {
  const R = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8').replace(/\r\n/g, '\n');
  const APP = R('app.js');
  const I18N = R('i18n.js');
  // the reasons main.js calls a drop (DROP_REASONS) are the ones the window knows
  // — and the router's (service.js), whose web UI is the same window
  const SVC = text('service');
  const reasons = (src, re) => (re.exec(src) || [, ''])[1].split(',').map((x) => x.trim()).filter(Boolean);
  const inApp = reasons(APP, /const DROP_REASONS = \[([^\]]*)\];/);
  for (const r of [...reasons(MAIN, /const DROP_REASONS = new Set\(\[([^\]]*)\]\)/), ...reasons(SVC, /const DROP_REASONS = new Set\(\[([^\]]*)\]\)/)]) {
    assert.ok(inApp.includes(r), `the window knows ${r} as a drop`);
  }
  assert.match(APP, /toast\(t\(failedKey\(d\.reason\)\), 'err', 8000\);/);
  assert.match(APP, /function failedKey\(reason\) \{\n\s*if \(reason === 'shutdown-cancelled'\) return 'net\.shutdownCancelled';\n\s*if \(reason === 'shutdown-cancelled-partial'\) return 'net\.shutdownCancelledPartial';\n\s*if \(reason === 'verify-failed'\) return 'net\.verifyFailed';[^\n]*\n\s*return DROP_REASONS\.includes\(reason\) \? 'net\.dropFailed' : 'net\.failed';/);
  assert.match(APP, /DROP_REASONS\.includes\(state\.reconnectReason\) \? 'state\.reconnectingDrop' : 'state\.reconnecting'/);
  for (const key of ['net.dropFailed', 'state.reconnectingDrop', 'net.shutdownCancelled']) {
    assert.equal((I18N.match(new RegExp(`'${key.replace('.', '\\.')}':`, 'g')) || []).length, 2, `${key}: one fa and one en string`);
  }
  // the kill-switch toast on the way IN only — a second drop under an engaged switch is not news
  assert.match(APP, /const wasEngaged = state\.killEngaged;[\s\S]*?if \(state\.killEngaged && !wasEngaged && !pending\) toast\(t\('kill\.blocked'\), 'err'\);/);   // (phase 3R, H4: not for a rebuild's own short block)
});

test('a tunnel backend dying and a reload that leaves no core take the same path', () => {
  const mk = slice('function makeTun(settings', '\n}');
  assert.match(mk, /onConnectionDrop\('tunnel-exited'\)/);
  const reload = slice('async function rebuildActiveConfig(why) {', '\n}');
  assert.match(reload, /catch \(e\) \{[\s\S]*?lostCore = !xray\.running;[\s\S]*?throw e;/, 'a failed start() leaves no core — say so');
  assert.match(reload, /finally \{\n\s*xrayReloading--;\n\s*if \(lostCore\) onConnectionDrop\('reload-failed'\)/,
    'and only after the reload flag is down, so the drop is not swallowed like the stop was');
});

/**
 * rebuildActiveConfig() and the core manager's onStatus, both from main.js's
 * own source, over a fake core manager: its config check is held by the test
 * (`checking()` / `release()`), `die()` is the live core exiting by itself.
 * As XrayManager does, start() stops the running core first — and reports
 * that stop — before the new one runs. `holdStart`: the new one is spawned
 * only at `oldCoreExited()`, the point the real start() waits at; a stop()
 * asked meanwhile waits for that same exit and comes back with the new core
 * already up. `disconnect()` / `newerConnect()` move the generations the way
 * doDisconnect() and connectOnce() do before their first await.
 */
function reloadHarness({ holdStart = false } = {}) {
  const drops = [];
  let release = null;
  let exited = null;
  const env = {
    store: { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) },
    getSettings: () => ({ lang: 'en' }),
    effectiveSettings: async (id, base) => Object.assign({}, base),
    getFreePorts: async (n) => Array.from({ length: n }, (_, i) => 41000 + i),
    buildActive: () => ({ plan: {}, config: { outbounds: [] }, engine: 'xray' }),
    send: () => {},
    onConnectionDrop: async (reason) => { drops.push(reason); },
    xray: {
      running: true,
      starts: 0,
      stops: 0,
      validateWithFallback: () => new Promise((r) => { release = () => r({ ok: true, engine: 'xray' }); }),
      async start() {
        if (env.xray.running) { env.xray.running = false; h.onStatus('stopped', { code: 0, signal: 'SIGTERM' }); }
        if (holdStart) await new Promise((r) => { exited = r; });
        env.xray.starts++;
        env.xray.running = true;
        return true;
      },
      async stop() {
        if (!env.xray.running) return;
        env.xray.stops++;
        env.xray.running = false;
        h.onStatus('stopped', { code: 0, signal: 'SIGTERM' });
      },
      anyBin: () => '/fake/xray'
    }
  };
  const make = new Function('env', `
    let xrayReloading = 0, connGen = 0, disconnectGen = 0, userDisconnecting = false, recovering = false;
    let appliedSettings = null, liveApi = null, liveAppRoutes = null, liveDirectInterface = null, livePins = null,
        liveMux = null, liveDiagnostics = null, liveMwSplit = null;
    const mwQuota = null, lanUsers = null, usage = null;
    const { store, xray, getSettings, effectiveSettings, getFreePorts, buildActive, send, onConnectionDrop } = env;
    const groupEvict = { skip: () => [] };
    const perAppStep = { forReload: () => null };
    const lanUsersBuildInput = () => ({});
    const watchWgSilence = () => {};
    const wgHops = { reset() {} };
    const stats = { groupMap: null, setBin() {} };
    const groupHealth = { reset() {} };
    const core = { ${slice('onStatus: (state, info) => {', "send('xray-status', { state, info });")} } };
    ${slice('async function rebuildActiveConfig(why) {', '\n}')}
    const disconnect = () => { connGen++; disconnectGen = connGen; };
    const newerConnect = () => { ++connGen; };
    return { rebuildActiveConfig, onStatus: core.onStatus, disconnect, newerConnect };
  `);
  const h = make(env);
  return Object.assign(h, {
    env, drops,
    checking: () => !!release,
    release: () => release(),
    inStart: () => !!exited,
    oldCoreExited: () => exited(),
    die() { env.xray.running = false; h.onStatus('stopped', { code: null, signal: 'SIGKILL' }); }
  });
}

/** `h`'s reload, run up to the point where its start() waits for the old core's exit → { done }: the reload's own promise (boxed: an async function would wait for it). */
async function reloadUpToStart(h) {
  const reload = h.rebuildActiveConfig('test');
  while (!h.checking()) await new Promise((r) => setImmediate(r));
  h.release();
  while (!h.inStart()) await new Promise((r) => setImmediate(r));
  return { done: reload };
}

test('a reload caught restarting the core when a Disconnect comes ends the core it then starts — a newer connect’s is left alone', async () => {
  // KI-047: rebuildActiveConfig had no gate after its start(). The Disconnect's
  // stop ended the old core only; the reload's new one stayed up behind a
  // window that said disconnected, its SOCKS and HTTP ports still open, until
  // the next connect or the quit.
  const h = reloadHarness({ holdStart: true });
  const reload = (await reloadUpToStart(h)).done;
  h.disconnect();                 // its stop() waits for the old core's exit…
  h.oldCoreExited();              // …and comes back with the reload's new core already spawned
  assert.equal(await reload, false, 'nothing was reloaded');
  assert.equal(h.env.xray.starts, 1, 'the new core did start, after the disconnect');
  assert.equal(h.env.xray.running, false, 'and the reload that started it stopped it again');
  assert.deepEqual(h.drops, [], 'its own stop: no drop, no kill switch, no recovery');

  // Only for a disconnect with nothing after it (as connectOnce's giveWay): a
  // connect made since owns the core it finds — its own start() stops ours.
  // A quit is the same to this gate: teardownForQuit moves connGen alone, and
  // the core is ended by the exit hook (teardownSync).
  for (const after of [(c) => { c.disconnect(); c.newerConnect(); }, (c) => c.newerConnect()]) {
    const c = reloadHarness({ holdStart: true });
    const run = (await reloadUpToStart(c)).done;
    after(c);
    c.oldCoreExited();
    await run;
    assert.equal(c.env.xray.stops, 0, 'not stopped by the reload');
    assert.equal(c.env.xray.running, true);
    assert.deepEqual(c.drops, []);
  }

  // the same gate in the headless service (run there against the gateway fakes: serviceGateway.test.js)
  for (const [name, src] of [['main.js', slice('async function rebuildActiveConfig(why) {', '\n}')], ['service.js', sliceBetween('service', 'async function rebuildActiveConfig(why) {', 'function queueReload(why) {', { exclusive: true })]]) {
    assert.match(src, /const overtaken = \(\) => gen !== connGen && connGen === disconnectGen;/, name);
    const start = src.indexOf('await xray.start(config, check.engine)');
    const gate = src.indexOf('if (overtaken()) {', start);
    assert.ok(start !== -1 && gate !== -1 && gate < src.indexOf('liveApi = ', start), `${name}: the gate comes right after start(), before anything is written`);
  }
});

test('a core that dies while a reload is still checking its new config is a drop — the reload swallows only the stop it causes itself', async () => {
  // xrayReloading went up before the check (a process of its own, seconds
  // long): a live core that died by itself meanwhile was swallowed as the
  // reload's own stop — no kill switch, no recovery, no 'xray-status' — and
  // the reload then stood down on "no core running": the TUN, the DNS
  // override and the proxy all aimed at nothing under a window that said
  // connected, with nothing left to notice (the desktop has no tunnel watchdog).
  const h = reloadHarness();
  const reload = h.rebuildActiveConfig('test');
  while (!h.checking()) await new Promise((r) => setImmediate(r));
  h.die();
  assert.deepEqual(h.drops, ['core-exited'], 'the death inside the check is taken up as the drop it is');
  h.release();
  assert.equal(await reload, false, 'and the reload gives way to its rebuild');
  assert.equal(h.env.xray.starts, 0, 'nothing started beside the recovery');
  assert.deepEqual(h.drops, ['core-exited'], 'once: no second take-up as reload-failed');

  // a reload nothing interrupts: the old core's stop inside start() is its own, not a drop
  const ok = reloadHarness();
  const run = ok.rebuildActiveConfig('test');
  while (!ok.checking()) await new Promise((r) => setImmediate(r));
  ok.release();
  assert.equal(await run, true);
  assert.equal(ok.env.xray.starts, 1);
  assert.deepEqual(ok.drops, []);

  // the same order in the headless service (run there against the gateway fakes: serviceGateway.test.js)
  for (const [name, src] of [['main.js', slice('async function rebuildActiveConfig(why) {', '\n}')], ['service.js', sliceBetween('service', 'async function rebuildActiveConfig(why) {', 'function queueReload(why) {', { exclusive: true })]]) {
    const check = src.indexOf('await xray.validateWithFallback(config, engine)');
    const flag = src.indexOf('xrayReloading++;');
    const start = src.indexOf('await xray.start(config, check.engine)');
    assert.ok(check !== -1 && flag !== -1 && start !== -1, name);
    assert.ok(check < flag && flag < start, `${name}: the reload flag goes up after the check and before start()`);
    assert.equal(src.indexOf('xrayReloading++;', flag + 1), -1, `${name}: raised once`);
  }
});

test('the DNS guard watch re-applies the override only while the core is actually running', () => {
  const watch = slice('dnsGuardWatch = new DnsGuardWatch({', '\n  });');
  assert.match(watch, /isActive: \(\) => [^\n]*!!xray\?\.running/);
});

test('Retry after a give-up rebuilds a core that is gone instead of answering "not connected"', () => {
  const retry = slice("ipcMain.handle('vpn:reconnect'", '\n  });');
  // (phase 3R, H1: the hard reconnect rebuilds over a core that is gone too — its reapply no longer answers "not connected" then)
  assert.match(retry, /return await hardReconnect\('user', \{ byHand: true \}\);/);
  assert.match(slice('async function reapplyConnection(opts = {}) {', '\n}'), /if \(!serverId \|\| !xray \|\| \(!xray\.running && !opts\.hard\)\) return \{ ok: false, error: 'not connected' \};/);
  assert.match(slice('async function hardReconnect(reason, opts = {}) {', '\n}'), /if \(!serverId \|\| !xray \|\| \(opts\.needCore && !xray\.running\)\) return \{ ok: false, error: 'not connected' \};/);
});

/* ------------------------------- post-merge ------------------------------- */

/**
 * onConnectionDrop() itself, run against fakes: main.js needs Electron, so the
 * function's own source is compiled with everything it reaches passed in. The
 * kill switch is a flag the fakes flip — no netsh, no firewall.
 */
function dropHarness({ settings = {}, xrayRunning = false, killEngaged = false, ruleMissing = false } = {}) {
  const sent = [];
  const calls = [];
  const env = {
    ruleMissing,
    store: { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) },
    xray: { running: xrayRunning },
    tun: { active: false },
    send: (channel, payload) => sent.push([channel, payload]),
    notify: () => {},
    isEn: () => true,
    updateOverlay: () => {},
    getSettings: () => Object.assign({ killSwitch: true, autoReconnectOnNetworkChange: true }, settings),
    connectsInFlight: new Set(),
    drops: { take: () => true },
    doDisconnect: async () => { calls.push('doDisconnect'); },
    reportReconnectFailed: () => { calls.push('reportReconnectFailed'); },
    recoverFromNetworkChange: async (reason) => { calls.push('recover:' + reason); },
    stopAllTuns: async () => {},
    setSystemProxy: async () => {},
    // the mux verdicts of the dropped connection (v1.18): counted apart, `calls` is the kill switch's story
    marked: 0,
    recheckLiveMux: () => { env.marked++; },
    killEngaged
  };
  const make = new Function('env', `
    let userDisconnecting = false, isQuitting = false, recovering = false, recoveryRun = null,
        recoverTimer = null, recoverQueued = null, connGen = 0;
    let killEngaged = env.killEngaged;
    const { store, xray, tun, send, notify, isEn, updateOverlay, getSettings, connectsInFlight, drops,
            doDisconnect, reportReconnectFailed, recoverFromNetworkChange, stopAllTuns, setSystemProxy, recheckLiveMux } = env;
    // the real one: { ok, added } — added is whether THIS call put the rule in
    // (the belief killEngaged is re-checked against the rule: ruleMissing)
    async function armKillSwitch() {
      env.calls.push('arm');
      const added = !killEngaged || env.ruleMissing;
      killEngaged = true;
      return { ok: true, added };
    }
    async function disarmKillSwitch() { env.calls.push('disarm'); killEngaged = false; }
    ${dropSrc()}
    // a recovery in flight: the drop waits on recoveryRun; finish() is its end
    function startRecovery() {
      let done;
      recovering = true;
      recoveryRun = new Promise((r) => { done = r; });
      return (healedIt) => { if (healedIt) xray.running = true; recovering = false; done(); };
    }
    return { onConnectionDrop, startRecovery, killEngaged: () => killEngaged };
  `);
  env.calls = calls;
  const h = Object.assign(make(env), { env, sent, calls });
  /** A connect in flight, the way doConnect() tracks one: `settle(r)` ends it. */
  h.connect = () => {
    let settle;
    const p = new Promise((r) => { settle = r; });
    env.connectsInFlight.add(p);
    const gone = () => env.connectsInFlight.delete(p);
    p.then(gone, gone);
    return settle;
  };
  return h;
}

test('killSwitch ON: a drop that lands inside the user’s connect lifts ITS block when that connect comes up', async () => {
  // The core died while the user's connect was still building the tunnel. The
  // drop arms the switch, waits for the connect — which settles with a running
  // core — and returns at healed(). Its block stayed: "connected" with the
  // internet blocked.
  const h = dropHarness();
  const settle = h.connect();
  const drop = h.onConnectionDrop('core-exited');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.killEngaged(), true, 'the gap is closed while the connect is still building');
  h.env.xray.running = true;   // the user's connect came up
  settle({ ok: true });
  await drop;
  assert.equal(h.killEngaged(), false, 'connected, and the block this drop put in is gone');
  assert.deepEqual(h.calls, ['arm', 'disarm'], 'no rebuild, no budget, no give-up');
  const ks = h.sent.filter(([c]) => c === 'killswitch').map(([, p]) => p.engaged);
  assert.deepEqual(ks, [true, false], 'and the window is told it was lifted');
});

test('killSwitch ON: a drop that found the block already in place leaves it to whoever armed it', async () => {
  // A settings reapply (or a recovery holding a block from an earlier drop)
  // armed it and lifts it itself once its tunnel is up — not this drop.
  const h = dropHarness({ killEngaged: true });
  h.connect()({ ok: true });
  h.env.xray.running = true;
  await h.onConnectionDrop('core-exited');
  assert.equal(h.killEngaged(), true);
  assert.deepEqual(h.calls, ['arm']);
});

test('a drop marks the mux verdicts of the connection it ended for a re-test — whether anything rebuilds it or not (v1.18)', async () => {
  // rebuilt: the recovery's connect muxes them as before (it never tests)
  const rebuilt = dropHarness({ settings: { killSwitch: false } });
  await rebuilt.onConnectionDrop('core-exited');
  assert.equal(rebuilt.env.marked, 1);
  assert.deepEqual(rebuilt.calls, ['recover:core-exited']);
  // automatic reconnect off: nothing rebuilds it — the next connect, by hand, tests them again
  const byHand = dropHarness({ settings: { killSwitch: false, autoReconnectOnNetworkChange: false } });
  await byHand.onConnectionDrop('core-exited');
  assert.equal(byHand.env.marked, 1);
  assert.deepEqual(byHand.calls, ['doDisconnect']);
});

/* ------------------------------- final wave F4 ------------------------------- */

test('killSwitch ON: a rebuild that started while the drop waited is waited for too — its core is up, its tunnel is still being swapped', async () => {
  // The snapshot of the connects in flight was taken before a recovery's own
  // connect began: the drop saw the first one settle, found the new core
  // running, called it healed and lifted the block while the TUN was still
  // being swapped — the gap the block is there for.
  const h = dropHarness();
  const settleFirst = h.connect();
  const drop = h.onConnectionDrop('core-exited');
  await new Promise((r) => setImmediate(r));
  const settleRebuild = h.connect();   // a recovery's connect, begun meanwhile
  h.env.xray.running = true;           // …whose core is already up
  settleFirst({ ok: false });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(h.killEngaged(), true, 'nothing is lifted while a rebuild is still in flight');
  settleRebuild({ ok: true });
  await drop;
  assert.equal(h.killEngaged(), false, 'lifted once every connect has settled over a running core');
  assert.deepEqual(h.calls, ['arm', 'disarm']);
});

test('killSwitch ON: a drop that lands while a recovery is swapping the tunnel over a core already up lifts nothing early', async () => {
  // xray.running already true is not "healed" while `recovering`: the rebuild
  // is still between its core and its tunnel. The drop joins it instead.
  const h = dropHarness({ xrayRunning: true });
  const finish = h.startRecovery();
  const drop = h.onConnectionDrop('core-exited');
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(h.killEngaged(), true, 'the recovery still swapping the tunnel runs under the block');
  finish(true);
  await drop;
  assert.equal(h.killEngaged(), false);
  assert.deepEqual(h.calls, ['arm', 'disarm'], 'joined, not a second rebuild');
});

test('killSwitch ON: a block the drop had to put back (the belief said engaged, the rule was gone) is the drop’s own to lift', async () => {
  // A disarm racing it deleted the rule: armKillSwitch re-added it — so this
  // drop put the block in, whatever killEngaged claimed a moment before.
  const h = dropHarness({ killEngaged: true, ruleMissing: true });
  const settle = h.connect();
  const drop = h.onConnectionDrop('core-exited');
  await new Promise((r) => setImmediate(r));
  h.env.xray.running = true;
  settle({ ok: true });
  await drop;
  assert.deepEqual(h.calls, ['arm', 'disarm']);
  assert.equal(h.killEngaged(), false);
});

test('killSwitch ON: a server switch under TUN seals its own stop→start gap, and lifts that block the way a reapply does', () => {
  // A settings reapply armed the block for the gap between the old tunnel and
  // the new one; a server switch — the same stop and start, inside the connect
  // — did not, and every app off the proxy went direct until the new tunnel was up.
  const body = slice('async function connectOnce(serverId, opts = {}) {', '\n  return { ok: true, tunError };\n}');
  const rebuild = body.indexOf('if (myTun.active) {');
  assert.notEqual(rebuild, -1);
  const arm = body.indexOf('if (settings.killSwitch && !opts.holdKillSwitch) {', rebuild);
  const hold = body.indexOf('leakGuard.holdForReconnect(', rebuild);
  const stop = body.indexOf('myTun.stop(', rebuild);
  assert.ok(arm !== -1 && arm < hold && arm < stop, 'armed before the old tunnel goes (a reapply or a recovery holding its own block arms nothing here)');
  assert.match(body.slice(arm), /^if \(settings\.killSwitch && !opts\.holdKillSwitch\) \{\n\s*const r = await armKillSwitch\(\);\n\s*switchArmed = !!\(r && r\.ok && r\.added\);/);
  // lifted once the connect stands: after the new tunnel, over a running core, before the last gate
  const lift = body.indexOf('if (switchArmed && !stale() && xray.running) {\n');
  const start = body.indexOf('await myTun.start(');
  // the last gate gives way (an overtaken connect undoes what it started — see cancelConnect.test.js)
  const lastGate = body.lastIndexOf('if (stale()) {\n');
  assert.ok(lift !== -1 && start < lift && lift < lastGate, 'lifted after the new tunnel, and nothing awaits past the last gate');
  assert.match(body.slice(lift), /^if \(switchArmed && !stale\(\) && xray\.running\) \{\n\s*await disarmKillSwitch\(\);\n\s*send\('killswitch', \{ engaged: false \}\);/);
  assert.ok(lastGate < body.indexOf('if (!xray.running) throw new Error('), 'a core that died keeps the block: its drop rebuilds under it');
});

test('armKillSwitch says whether it put the rule in', () => {
  const arm = slice('async function armKillSwitch() {', '\n}');
  assert.match(arm, /if \(killEngaged && await killRulePresent\(\)\) return \{ ok: true, added: false \};/);
  assert.match(arm, /killEngaged = true;\n\s*return \{ ok: true, added: true \};/);
  const DROP = dropSrc();
  assert.doesNotMatch(DROP, /wasEngaged/, 'the belief is not what says whose block it is');
  assert.match(DROP, /armedHere = !!\(r && r\.ok && r\.added\);/);
  assert.match(DROP, /while \(connectsInFlight\.size\) await Promise\.allSettled\(\[\.\.\.connectsInFlight\]\);/);
  assert.match(DROP, /if \(healed\(\) && !recovering\) return liftOwnBlock\(\);/);
});

test('killSwitch ON: a drop that no connect healed keeps its block for the rebuild', async () => {
  const h = dropHarness();
  await h.onConnectionDrop('core-exited');
  assert.equal(h.killEngaged(), true, 'the recovery rebuilds under the block');
  assert.deepEqual(h.calls, ['arm', 'recover:core-exited']);
});

/**
 * reapplyConnection() against fakes: the calls it makes, in order. `connect`
 * is what doConnect() does (resolve, or throw).
 */
function reapplyHarness({ settings = {}, connect = async () => ({ ok: true }), over = {} } = {}) {
  const calls = [];
  const env = Object.assign({
    calls,
    store: { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) },
    xray: { running: true, stop: async () => { calls.push('xray.stop'); env.xray.running = false; } },
    getSettings: () => Object.assign({ killSwitch: false, systemProxy: true, lang: 'en' }, settings),
    send: () => {},
    stats: { stop() {} },
    usage: null,
    usageStore: null,
    leakGuard: null,
    tun: { managesDns: true },
    tunPlatform: { resolveServerIps: async () => [] },
    buildPlan: () => ({ entryAddrs: [] }),
    lastEntryHostIps: new Map(),
    stopAllTuns: async () => { calls.push('stopAllTuns'); },
    setSystemProxy: async (on) => { calls.push('setSystemProxy:' + on); },
    removeLanFirewall: async () => {},
    doConnect: async (...a) => { calls.push('doConnect'); const r = await connect(...a); env.xray.running = true; return r; }
  }, over);
  const make = new Function('env', `
    let xrayReloading = false, connGen = 0, disconnectGen = 0, appliedSettings = {}, killEngaged = false;
    const { store, xray, getSettings, send, stats, usage, usageStore, leakGuard, tun, tunPlatform,
            buildPlan, lastEntryHostIps, stopAllTuns, setSystemProxy, removeLanFirewall, doConnect } = env;
    const stopProcWatcher = () => {};
    async function armKillSwitch() { env.calls.push('arm'); killEngaged = true; return { ok: true }; }
    async function disarmKillSwitch() { env.calls.push('disarm'); killEngaged = false; }
    ${slice('async function reapplyConnection(opts = {}) {', '\n}')}
    return reapplyConnection;
  `);
  return { reapply: make(env), calls, env };
}

test('a recovery’s reapply tells its connect it will be retried; a settings apply or a Retry does not', async () => {
  // A connect that knows a recovery will retry its tunnel keeps the held guard
  // over a failed TUN start (the give-up's banner offers it back); any other
  // connect gives it back at once (see connectOnce).
  const seen = [];
  const h = reapplyHarness({ connect: async (id, o) => { seen.push(o); return { ok: true }; } });
  await h.reapply({ recovery: true });
  await h.reapply();
  assert.deepEqual(seen.map(o => !!o.recovery), [true, false]);
  assert.equal(seen[0].holdKillSwitch, false, 'the kill-switch hold still travels beside it');
});

test('a settings reapply keeps the journaled system proxy through the rebuild instead of switching it off and on', async () => {
  // Switched off, the machine's own (or no) proxy was live for the whole
  // rebuild: every browser went direct — a leak — and the journal was spent
  // and taken again. Kept, the proxy points at our port while the core
  // restarts (closed, not open), and the connect sets it again.
  const on = reapplyHarness();
  assert.equal((await on.reapply()).ok, true);
  assert.deepEqual(on.calls.filter(c => c.startsWith('setSystemProxy')), [], on.calls.join(', '));
  // the proxy switched OFF in the settings (which is why this reapply runs): restored, before the rebuild
  const off = reapplyHarness({ settings: { systemProxy: false } });
  await off.reapply();
  assert.ok(off.calls.indexOf('setSystemProxy:false') !== -1 && off.calls.indexOf('setSystemProxy:false') < off.calls.indexOf('doConnect'), off.calls.join(', '));
  // a rebuild that failed leaves no proxy aimed at a core that is gone
  const failed = reapplyHarness({ connect: async () => { throw new Error('xray exited on startup'); } });
  const r = await failed.reapply();
  assert.equal(r.ok, false);
  assert.ok(failed.calls.indexOf('setSystemProxy:false') > failed.calls.indexOf('doConnect'), failed.calls.join(', '));
});

/** A reapply over a held guard at `level`: the names it asked of the OS, and the excludes it held. */
async function reapplyLookups({ strict, entryAddrs, pinned = {} }) {
  const asked = [];
  const held = [];
  const h = reapplyHarness({
    over: {
      tun: { managesDns: false },
      leakGuard: {
        readState: () => ({ peer4: '172.19.0.2', strict }),
        holdForReconnect: async ({ excludes }) => { held.push(excludes); return { held: true }; }
      },
      tunPlatform: {
        resolveServerIps: async (list) => {
          for (const a of list) if (!/^[\d.:a-f]+$/i.test(a)) asked.push(a);
          return list.filter(a => /^[\d.:a-f]+$/i.test(a));
        }
      },
      buildPlan: () => ({ entryAddrs }),
      lastEntryHostIps: new Map(Object.entries(pinned))
    }
  });
  assert.equal((await h.reapply()).ok, true);
  return { asked, held };
}

test('a reapply over a held guard asks the OS for no name — at the standard level nothing is looked up at all', async () => {
  // Every recovery is a reapply, on a network that just died: a lookup there
  // took seconds per attempt, for firewall holes only the strict level has.
  const std = await reapplyLookups({ strict: false, entryAddrs: ['edge.example.net', '198.51.100.4'], pinned: { 'edge.example.net': ['203.0.113.30'] } });
  assert.deepEqual(std.asked, []);
  assert.deepEqual(std.held, [[]], 'nothing to widen: the override is the whole guard there');
  // strict: the addresses of the last connect stand in for the names it pinned
  const strict = await reapplyLookups({ strict: true, entryAddrs: ['edge.example.net', '198.51.100.4'], pinned: { 'edge.example.net': ['203.0.113.30'] } });
  assert.deepEqual(strict.asked, []);
  assert.deepEqual(strict.held, [['203.0.113.30', '198.51.100.4']]);
  // a name the last connect never pinned (new with this apply) is still looked up, at strict only
  const fresh = await reapplyLookups({ strict: true, entryAddrs: ['new.example.net'] });
  assert.deepEqual(fresh.asked, ['new.example.net']);
});

test('service.js holds the guard across a reapply the same way', () => {
  const hold = (label) => {
    const body = sliceBetween(label, 'async function reapplyConnection(opts = {}) {', null);
    const a = body.indexOf('let hold = null;');
    const b = body.indexOf('await stopAllTuns({ keepDns');
    assert.ok(a !== -1 && b > a, label);
    return body.slice(a, b).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//')).join('\n');
  };
  assert.equal(hold('service.js'), hold('main.js'));
});

/** scheduleShutdownCancelCheck() run at once on a given platform/uid; what it logs and reports. */
function shutdownCancelled({ platform, uid }) {
  const out = { logs: [], reported: [] };
  const make = new Function('process', 'setTimeout', 'env', `
    let quitTeardown = null, isQuitting = true, userDisconnecting = true, syncTeardownDone = true;
    const store = { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) };
    const send = (ch, p) => { if (ch === 'log') env.logs.push(p.line); };
    const reportReconnectFailed = (reason, res) => env.reported.push(reason);
    ${slice('function scheduleShutdownCancelCheck() {', '\n}')}
    return scheduleShutdownCancelCheck;
  `);
  const proc = { platform, getuid: uid == null ? undefined : () => uid };
  make(proc, (fn) => { fn(); return { unref() {} }; }, out)();
  return out;
}

test('a cancelled shutdown on macOS as non-root does not claim the connection was taken down', () => {
  // As non-root the exit teardown could run nothing privileged: the sing-box
  // TUN and the core are still up — only the system proxy may have been put back.
  const mac = shutdownCancelled({ platform: 'darwin', uid: 501 });
  assert.equal(mac.logs.length, 1);
  assert.doesNotMatch(mac.logs[0], /taken down/);
  assert.match(mac.logs[0], /may be only partly up/);
  assert.deepEqual(mac.reported, ['shutdown-cancelled-partial']);
  for (const [platform, uid] of [['win32', null], ['darwin', 0], ['linux', 1000]]) {
    const other = shutdownCancelled({ platform, uid });
    assert.match(other.logs[0], /taken down for it/, platform);
    assert.deepEqual(other.reported, ['shutdown-cancelled'], platform);
  }
  const R = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8').replace(/\r\n/g, '\n');
  assert.match(R('app.js'), /if \(reason === 'shutdown-cancelled-partial'\) return 'net\.shutdownCancelledPartial';/);
  const I18N = R('i18n.js');
  const strings = [...I18N.matchAll(/'net\.shutdownCancelledPartial': '([^']*)'/g)].map(m => m[1]);
  assert.equal(strings.length, 2, 'one fa and one en string');
  for (const s of strings) assert.doesNotMatch(s, /taken down|قطع شده بود/);
});

test('killSwitch ON: a drop that joins a recovery which brings the core back lifts its own block too', async () => {
  // runRecovery's doConnect captured "not held" before this drop's rule went in,
  // so it lifts nothing itself once its tunnel is up.
  const h = dropHarness();
  const finish = h.startRecovery();
  const drop = h.onConnectionDrop('core-exited');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.killEngaged(), true);
  finish(true);
  await drop;
  assert.equal(h.killEngaged(), false);
  assert.deepEqual(h.calls, ['arm', 'disarm'], 'joined, not a second rebuild');
});

test('killSwitch ON: a drop that joins a recovery which did NOT bring it back keeps its block', async () => {
  const h = dropHarness();
  const finish = h.startRecovery();
  const drop = h.onConnectionDrop('core-exited');
  await new Promise((r) => setImmediate(r));
  finish(false);
  await drop;
  assert.equal(h.killEngaged(), true, 'the rebuild this drop starts runs under it');
  assert.deepEqual(h.calls, ['arm', 'recover:core-exited']);
});

/* ------------------------ plan 01 Part A: the desktop's recovery ------------------------ */

/**
 * runRecovery() and the IPC handlers that connect or rebuild by hand, from
 * main.js's own source, over fakes and a held clock: `advance(ms)` fires the
 * timers that are due. `rebuild()` is what the recovery's (and the hand's)
 * reapplyConnection() / doConnect() answer.
 */
function recoveryHarness({ rebuild = async () => { throw new Error('xray exited on startup'); }, xrayRunning = false, lang = 'en' } = {}) {
  const out = { sent: [], recovers: [], connects: [], reapplies: [], timers: [], now: 0, gaveUp: [] };
  const env = {
    store: { get: (k, d) => (k === 'activeServerId' ? 'srv1' : d) },
    getSettings: () => ({ lang }),
    send: (ch, p) => out.sent.push([ch, p]),
    notify: () => {},
    isEn: () => lang === 'en',
    xray: { running: xrayRunning },
    tun: { isAvailable: () => true, isElevated: () => true },
    // as the real one: nothing to rebuild around without a core — unless the hard
    // reconnect asks (phase 3R, H1), which then builds it again (its connect is
    // recorded as one); a connect that throws is the reapply's { ok: false }
    reapplyConnection: async (o) => {
      out.reapplies.push(o || {});
      if (!env.xray.running && !(o && o.hard)) return { ok: false, error: 'not connected' };
      if (!env.xray.running) out.connects.push(['srv1', { recovery: !!(o && o.recovery) }]);
      try { return await rebuild(); } catch (e) { return { ok: false, error: 'Reconnect failed: ' + e.message }; }
    },
    doConnect: async (id, o) => { out.connects.push([id, o || {}]); return rebuild(); },
    disarmKillSwitch: async () => {},
    reportReconnectFailed: (reason, res) => { out.gaveUp.push([reason, res]); },
    recoverFromNetworkChange: (reason, attempt) => { out.recovers.push([reason, attempt]); return env.recoverAnswer || Promise.resolve(); },
    drops: { reset() {}, retryVerifyMiss: () => true },
    setTimeout: (fn, ms) => { const t = { fn, at: out.now + ms, unref() {} }; out.timers.push(t); return t; },
    clearTimeout: (t) => { const i = out.timers.indexOf(t); if (i !== -1) out.timers.splice(i, 1); }
  };
  const make = new Function('env', `
    let recoverTimer = null, recoverQueued = null, bootCancelled = false, killEngaged = false;
    const { store, getSettings, send, notify, isEn, xray, tun, reapplyConnection, doConnect, disarmKillSwitch,
            reportReconnectFailed, recoverFromNetworkChange, drops, setTimeout, clearTimeout } = env;
    const RECOVER_BACKOFF_MS = [2000, 5000, 15000];
    // what hardReconnect reaches (phase 3R, H1): no block here (not Windows, as far as these fakes go), nothing to verify
    let hardGen = 0, recoverGen = 0, recovering = false, connGen = 0, disconnectGen = 0, hardBlock = false, killScope = null,
        scopeRefused = false, pathCut = false, userDisconnecting = false, isQuitting = false, netWatcher = null,
        liveDiagnostics = null, appliedSettings = null;
    const startNetWatcher = () => {}, dohIpsOf = () => [], dialScope = () => ({ ips: [], unresolved: [] });
    const buildPlan = () => ({ entryAddrs: [], plan: {} }), wgEndpointHosts = () => [];
    const lastEntryHostIps = new Map(), lastWgEndpointIps = new Map();
    const blockHeldForReconnect = () => false, armScopedBlock = async () => ({ ok: false }), armKillSwitch = async () => ({ ok: false });
    const pathReadsHello = async () => null, rawServerOf = () => null, RAW_OPTS = {}, deadRouteNotice = () => null, getChains = () => [];
    const verifyTunnel = async () => 'ok', probeRoute = async () => true;
    ${slice('async function hardReconnect(reason, opts = {}) {', '\n}')}
    ${slice('const DROP_REASONS = new Set(', '\n')}
    ${slice('async function runRecovery(reason, attempt) {', '\n}')}
    ${slice('function endPendingRecovery() {', '\n}')}
    const handlers = {};
    const ipcMain = { handle: (name, fn) => { handlers[name] = fn; } };
    ${slice("ipcMain.handle('connect', ", '\n')}
    ${slice("ipcMain.handle('settings:apply', ", '\n  });')}
    ${slice("ipcMain.handle('vpn:reconnect'", '\n  });')}
    return { runRecovery, handlers, timer: () => recoverTimer, queue: (r) => { recoverQueued = r; }, queued: () => recoverQueued };
  `);
  const h = Object.assign(make(env), { env, out });
  /** The clock moves on `ms`: every timer due by then fires, in order. */
  h.advance = (ms) => {
    out.now += ms;
    for (;;) {
      const due = out.timers.filter((t) => t.at <= out.now).sort((a, b) => a.at - b.at)[0];
      if (!due) return;
      out.timers.splice(out.timers.indexOf(due), 1);
      due.fn();
    }
  };
  return h;
}

test('A1: a Connect by hand ends a failed recovery attempt’s pending retry — it no longer fires into the new connection', async () => {
  // The retry is armed after an attempt fails (2/5/15 s); Connect pressed in
  // that wait connected — and then the timer tore that connection down to
  // rebuild it. The service ends it (endPendingRecovery, its review I5).
  const control = recoveryHarness();
  await control.runRecovery('core-exited', 0);
  assert.equal(control.out.timers.length, 1, 'a failed attempt arms its retry');
  control.advance(20000);
  assert.deepEqual(control.out.recovers, [['core-exited', 1]], 'left alone, the retry fires');

  let n = 0;   // the recovery's attempt fails; the Connect comes up
  const h = recoveryHarness({ rebuild: async () => { if (n++ === 0) throw new Error('xray exited on startup'); return { ok: true, tunError: null }; } });
  await h.runRecovery('core-exited', 0);
  h.queue('wan-changed');
  assert.deepEqual(await h.handlers.connect({}, 'srv2'), { ok: true, tunError: null });
  h.advance(20000);
  assert.deepEqual(h.out.recovers, [], 'the retry is gone with the Connect');
  assert.equal(h.timer(), null);
  assert.equal(h.queued(), null, 'and a trigger queued behind the overtaken recovery too');
  assert.deepEqual(h.out.connects.map((c) => c[0]), ['srv1', 'srv2'], 'the recovery’s attempt, then the Connect');
});

test('A1: Reconnect and Apply by hand end it too — Apply only over a core it can rebuild; the tray’s Connect as the window’s', async () => {
  for (const [what, call, running] of [
    ['vpn:reconnect over a dead core', (h) => h.handlers['vpn:reconnect']({}), false],
    ['vpn:reconnect over a live core', (h) => h.handlers['vpn:reconnect']({}), true],
    ['settings:apply over a live core', (h) => h.handlers['settings:apply']({}), true]
  ]) {
    const h = recoveryHarness({ rebuild: async () => ({ ok: true, tunError: 'the tunnel did not come up' }), xrayRunning: running });
    await h.runRecovery('changed-during-connect', 0);
    assert.equal(h.out.timers.length, 1, `${what}: a TUN that could come up is retried`);
    await call(h);
    h.advance(20000);
    assert.deepEqual(h.out.recovers, [], what);
  }
  // Apply over no core builds nothing ("not connected"): the retry is what brings the connection back
  const h = recoveryHarness({ xrayRunning: false });
  await h.runRecovery('core-exited', 0);
  assert.deepEqual(await h.handlers['settings:apply']({}), { ok: false, error: 'not connected' });
  h.advance(20000);
  assert.deepEqual(h.out.recovers, [['core-exited', 1]], 'kept');
  assert.match(slice('function trayMenuTemplate() {', '\n}'), /click: \(\) => \{ bootCancelled = true; drops\.reset\(\); endPendingRecovery\(\); doConnect\(it\.id\)/);
});

test('A5: one canReload() with the service’s terms — a pending retry or a quit holds a reload too — at every reload gate', () => {
  const ask = new Function('s', `
    const { xray, connectsInFlight, recovering, recoverTimer, userDisconnecting, isQuitting } = s;
    ${slice('function canReload() {', '\n}')}
    return canReload();
  `);
  const quiet = { xray: { running: true }, connectsInFlight: new Set(), recovering: false, recoverTimer: null, userDisconnecting: false, isQuitting: false };
  assert.equal(ask(quiet), true);
  for (const [k, v] of [['recoverTimer', {}], ['isQuitting', true], ['recovering', true], ['userDisconnecting', true], ['connectsInFlight', new Set([1])], ['xray', { running: false }], ['xray', null]]) {
    assert.equal(ask(Object.assign({}, quiet, { [k]: v })), false, k);
  }
  // the group set-aside, the users' reload and the multi-internet caps all ask it — and nothing else
  const tick = slice('function groupEvictTick() {', '\n}');
  assert.equal(tick.split('if (!canReload()) return;').length - 1, 3, tick);
  assert.doesNotMatch(tick, /const quiet = /);
  assert.match(slice('lanUsers = registerLanUsers({', '\n  });'), /\n\s*canReload,/);
  assert.match(slice('mwQuota = createMultiWanQuota({', '\n  });'), /\n\s*canReload,/);
  assert.doesNotMatch(MAIN, /canReload: \(\) =>/);
  // …the same terms as every one of the service's
  const terms = (src) => src.replace(/!!\(xray && xray\.running\)|xray\.running/, 'RUNNING').replace(/\s+/g, ' ').trim();
  const mine = terms(/return ([^;]+);/.exec(slice('function canReload() {', '\n}'))[1]);
  const SVC = text('service');
  const theirs = [...SVC.matchAll(/canReload: \(\) => ([^,\n]+),\n/g), ...SVC.matchAll(/const quiet = \(\) => ([^;]+);/g)].map((m) => terms(m[1]));
  assert.ok(theirs.length >= 3, theirs.join('\n'));
  for (const t of theirs) assert.equal(t, mine);
});

test('A6: a recovery says "reconnecting" through its wait, with the attempt and when — never "error" between two attempts', async () => {
  // main.js sent no status for the wait, and a rebuild that threw said
  // "error" inside the recovery (reapplyConnection): the window flashed red
  // between attempts and a Connect pressed then raced the retry (A1).
  const h = recoveryHarness({ xrayRunning: true, rebuild: async () => ({ ok: false, error: 'Reconnect failed: xray exited on startup' }) });
  await h.runRecovery('wan-changed', 0);
  const said = h.out.sent.filter(([c]) => c === 'status').map(([, p]) => p);
  assert.deepEqual(said, [
    { state: 'reconnecting', reason: 'wan-changed', attempt: 1, retryInMs: 0 },
    { state: 'reconnecting', reason: 'wan-changed', attempt: 2, retryInMs: 2000 }
  ]);
  // the reapply a recovery runs keeps its failure off the window; one by hand says it
  const statuses = [];
  const over = { send: (ch, p) => { if (ch === 'status') statuses.push(p.state); } };
  const failing = reapplyHarness({ connect: async () => { throw new Error('xray exited on startup'); }, over });
  assert.equal((await failing.reapply({ recovery: true })).ok, false);
  assert.deepEqual(statuses, ['connecting'], 'no error inside the recovery');
  await reapplyHarness({ connect: async () => { throw new Error('xray exited on startup'); }, over }).reapply();
  assert.deepEqual(statuses.slice(1), ['connecting', 'error'], 'a rebuild by hand says it');
});

test('A13: the retry lets go of its handle as it fires, says a failure instead of dropping it, and calls a drop a drop', async () => {
  const h = recoveryHarness();
  await h.runRecovery('core-exited', 0);
  let failed = null;
  h.env.recoverAnswer = new Promise((r, j) => { failed = j; });
  h.advance(2000);
  assert.equal(h.timer(), null, 'fired: no retry left to come, whatever the call does');
  failed(new Error('boom'));
  await new Promise((r) => setImmediate(r));
  assert.ok(h.out.sent.some(([c, p]) => c === 'log' && p.line === 'Network recovery failed: boom' && p.level === 'error'), 'said, not an unhandled rejection');
  // every arm of the desktop's recovery timer lets go of the handle as it fires (as the service's)
  assert.equal(MAIN.split('recoverTimer = setTimeout(').length - 1, 1, 'runRecovery’s is the one arm');
  assert.match(slice('async function runRecovery(reason, attempt) {', '\n}'), /recoverTimer = setTimeout\(\(\) => \{\n(?:\s*\/\/[^\n]*\n)*\s*recoverTimer = null;\n\s*recoverFromNetworkChange\(reason, attempt \+ 1\)\.catch\(/);
  // restored: a drop is no network change
  for (const [reason, line] of [['core-exited', 'Connection restored'], ['wan-changed', 'Connection restored after the network change']]) {
    const ok = recoveryHarness({ rebuild: async () => ({ ok: true, tunError: null }) });
    await ok.runRecovery(reason, 0);
    assert.ok(ok.out.sent.some(([c, p]) => c === 'log' && p.line === line), `${reason}: ${line}`);
  }
});

test('A14: the SNI-spoof refusals are the same on both hosts (Windows on ARM too), and the missing geo files are logged by both', () => {
  const build = (host) => (host === 'main' ? slice('function buildActive(serverId, settings) {', '\n}') : sliceBetween('service', 'function buildActive(serverId, settings) {', '\n  }\n'));
  const kinds = (src) => [...src.matchAll(/sniSpoofError\(spoofing, '(\w+)'/g)].map((m) => m[1]);
  const mine = kinds(build('main'));
  assert.deepEqual(mine, ['missing', 'version', 'old', 'arm64', 'admin', 'carry']);
  // the router refuses first (its sing-box configs run on Xray), then the desktop's own, in the desktop's order
  assert.deepEqual(kinds(build('service')), ['router', ...mine]);
  for (const host of ['main', 'service']) {
    assert.match(build(host), /if \(process\.platform === 'win32' && process\.arch === 'arm64'\) throw new Error\(sniSpoofError\(spoofing, 'arm64', settings\.lang\)\);/, host);
    const geo = build(host);
    assert.ok(geo.indexOf("geoWarn = settings.lang === 'en'") < geo.indexOf("send('log', { line: geoWarn, level: 'warn' });"), `${host}: the geo warning is logged`);
  }
});

test('plan 02 W12: the in-app update check reads GitHub through the strict reader — a time limit, a size cap', () => {
  const check = slice("ipcMain.handle('app:checkUpdate', async () => {", '\n  });');
  assert.match(check, /const rel = await fetchJSON\(`https:\/\/api\.github\.com\/repos\/\$\{GITHUB_REPO\}\/releases\/latest`\);/);
  assert.doesNotMatch(MAIN, /function getJSON\(/, 'the reader with neither is gone');
});
