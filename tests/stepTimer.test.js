'use strict';
/**
 * The connect path's timing line (plan 02 task W0): src/main/stepTimer.js on a
 * fake clock; both hosts' marks in connectOnce and doDisconnect, read as text
 * (main.js needs Electron); and the router's service driven for real against
 * its fakes, at log level debug and at the default.
 */
process.env.IRNETFREE_PLATFORM = 'openwrt';   // the service harness's flavour, read at load
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepTimer } = require('../src/main/stepTimer');
const { sliceBetween } = require('./hostSource');
const H = require('./serviceHarness');

test.after(() => H.cleanupDirs());

/** A clock that reads `t` and moves only when told. */
function fakeClock(t = 1000) {
  const clock = () => t;
  clock.add = (ms) => { t += ms; };
  return clock;
}

/* ------------------------------ the timer ------------------------------ */

test('each step runs from its mark to the next; the steps add up to the total; the line says each once, in order', () => {
  const clock = fakeClock();
  const timing = stepTimer('start', clock);
  clock.add(3);
  timing.step('hello');
  clock.add(812);
  timing.step('pins');
  timing.step('core');
  clock.add(5600);
  const { steps, total } = timing.read();
  assert.deepEqual(steps, [['start', 3], ['hello', 812], ['pins', 0], ['core', 5600]]);
  assert.equal(total, 6415);
  assert.equal(steps.reduce((s, [, ms]) => s + ms, 0), total);
  assert.equal(timing.line('connect timings'), 'connect timings: start 3ms, hello 812ms, pins 0ms, core 5600ms, total 6.4s');
});

test('a step marked again adds to its first entry; the open step keeps counting between reads', () => {
  const clock = fakeClock();
  const timing = stepTimer('a', clock);
  clock.add(10);
  timing.step('b');
  clock.add(20);
  timing.step('a');
  clock.add(5);
  assert.deepEqual(timing.read().steps, [['a', 15], ['b', 20]]);
  clock.add(7);
  assert.deepEqual(timing.read(), { steps: [['a', 22], ['b', 20]], total: 42 });
});

test('with no first step the time before the first mark is in the total only', () => {
  const clock = fakeClock();
  const timing = stepTimer(undefined, clock);
  clock.add(50);
  timing.step('x');
  clock.add(1);
  assert.deepEqual(timing.read(), { steps: [['x', 1]], total: 51 });
  assert.equal(timing.line('t'), 't: x 1ms, total 0.1s');
});

test('the real clock by default', () => {
  const { steps, total } = stepTimer('only').read();
  assert.equal(steps.length, 1);
  assert.ok(total >= 0 && steps[0][1] === total);
});

/* ------------------------------ the hosts, as text ------------------------------ */

const CONNECT = {
  main: sliceBetween('main', 'async function connectOnce(serverId, opts = {}) {', '\n  return { ok: true, tunError };\n}'),
  service: sliceBetween('service', 'async function connectOnce(serverId, opts = {}) {', '\n    return { ok: true, tunError };\n  }')
};
const DISCONNECT = {
  main: sliceBetween('main', 'async function doDisconnect() {', '\n}\n'),
  service: sliceBetween('service', 'async function doDisconnect() {', '\n  }\n')
};
const marks = (body) => [...body.matchAll(/timing\.step\('(\w+)'\)/g)].map((m) => m[1]);

test('both connects mark the same steps in the same order, where the step exists on both', () => {
  // main.js: the leftover kill-switch rule goes before anything else; the LAN
  // firewall and a server switch's own block are desktop steps. The router arms
  // its kill switch once the intent is written.
  assert.deepEqual(marks(CONNECT.main), ['killswitch', 'settings', 'guard', 'hello', 'pins', 'lookups', 'mux', 'prepare', 'nic', 'build', 'check', 'core', 'store', 'proxy', 'tunnel', 'lan', 'switch', 'finish']);
  assert.deepEqual(marks(CONNECT.service), ['settings', 'guard', 'hello', 'pins', 'lookups', 'mux', 'prepare', 'nic', 'build', 'check', 'core', 'store', 'killswitch', 'proxy', 'tunnel', 'finish']);
  assert.deepEqual(marks(DISCONNECT.main), ['guard', 'tunnel', 'proxy', 'lan', 'killswitch', 'core', 'finish']);
  assert.deepEqual(marks(DISCONNECT.service), ['guard', 'tunnel', 'proxy', 'core', 'finish']);
});

test('the marks change no await: each sits at the function’s own level, never between an await and its gate', () => {
  for (const [label, body, indent] of [
    ['main.js connectOnce', CONNECT.main, '  '], ['service.js connectOnce', CONNECT.service, '    '],
    ['main.js doDisconnect', DISCONNECT.main, '    '], ['service.js doDisconnect', DISCONNECT.service, '      ']
  ]) {
    for (const m of body.matchAll(/^( *)timing\.step\(/gm)) assert.equal(m[1], indent, `${label}: a mark inside a branch is not a step of every connect`);
    assert.doesNotMatch(body, /await [^\n]*\n\s*timing\.step\([^\n]*\n\s*if \(stale\(\)\)/, `${label}: a mark between an await and its gate`);
  }
  assert.match(CONNECT.main, /const abandoned = \{ ok: false, stale: true \};\n(\s*\/\/[^\n]*\n)*\s*const timing = stepTimer\('start'\);/);
  assert.match(CONNECT.service, /const abandoned = \{ ok: false, stale: true \};\n(\s*\/\/[^\n]*\n)*\s*const timing = stepTimer\('start'\);/);
});

test('the line is said once, after the connected status, and only at log level debug — the default log is unchanged', () => {
  for (const [label, body, status] of [['main.js', CONNECT.main, /notices\.filter\(\(n\) => !needsTun\(n\)\)\n\s*\}\);\n/], ['service.js', CONNECT.service, /pendingReconnect: pendingKeys\(\), cause\n\s*\}\);\n/]]) {
    assert.equal(body.split('timing.line(').length, 2, `${label}: one line per connect`);
    const said = /\n\s*if \(settings\.logLevel === 'debug'\) send\('log', \{ line: timing\.line\('connect timings'\), level: 'info' \}\);\n/;
    assert.match(body, new RegExp(status.source + said.source.slice(2)), `${label}: right after the connected status`);
  }
  for (const [label, body] of Object.entries(DISCONNECT)) {
    assert.equal(body.split('timing.line(').length, 2, `${label}: one line per disconnect`);
    assert.match(body, /send\('status', \{ state: 'disconnected'[^\n]*\}\);\n\s*if \(getSettings\(\)\.logLevel === 'debug'\) send\('log', \{ line: timing\.line\('disconnect timings'\), level: 'info' \}\);\n/, label);
  }
});

/* ------------------------------ the router's service, for real ------------------------------ */

const STEPS = (line, prefix) => {
  const m = new RegExp(`^${prefix}: (.*), total (\\d+\\.\\d)s$`).exec(line);
  assert.ok(m, line);
  const steps = m[1].split(', ').map((s) => { const [, name, ms] = /^(\w+) (\d+)ms$/.exec(s); return [name, Number(ms)]; });
  return { names: steps.map(([n]) => n), sum: steps.reduce((s, [, ms]) => s + ms, 0), total: Number(m[2]) };
};

test('at log level debug the router says one connect line and one disconnect line, every step once, adding up to the total', async (t) => {
  const s = H.start({ settings: { logLevel: 'debug' } });
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', H.SERVER.id);
  assert.equal(H.connectedCount(s), 1);
  const connect = s.logs.filter((l) => /^connect timings: /.test(l.line));
  assert.equal(connect.length, 1, 'one line per connect');
  assert.equal(connect[0].level, 'info');
  const c = STEPS(connect[0].line, 'connect timings');
  assert.deepEqual(c.names, ['start', ...marks(CONNECT.service)]);
  assert.ok(Math.abs(c.sum / 1000 - c.total) <= 0.05, `${c.sum}ms against ${c.total}s`);
  await s.service.invoke('disconnect');
  const disconnect = s.logs.filter((l) => /^disconnect timings: /.test(l.line));
  assert.equal(disconnect.length, 1, 'one line per disconnect');
  assert.deepEqual(STEPS(disconnect[0].line, 'disconnect timings').names, ['stop', ...marks(DISCONNECT.service)]);
});

test('at the default log level nothing is said', async (t) => {
  const s = H.start();
  t.after(() => s.service.shutdown());
  await s.service.invoke('connect', H.SERVER.id);
  await s.service.invoke('disconnect');
  assert.equal(H.connectedCount(s), 1);
  assert.deepEqual(s.logs.filter((l) => /timings: /.test(l.line)), []);
});
