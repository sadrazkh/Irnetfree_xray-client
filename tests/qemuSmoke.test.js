'use strict';
/**
 * openwrt/ci/qemu-smoke.js drives the OpenWrt QEMU job, and a release waits
 * for that job (D-033). It failed now and then on 24.10.2 (v1.48.0-beta.2's
 * release, 27199a7): the root@OpenWrt prompt came before netifd, the route
 * wait gave up, and its `false; break` reported success, so the run failed at
 * three downloads instead (KI-081). These pin what can run here without QEMU:
 * the marker read across split reads, a dead QEMU ending a wait with its
 * reason, the budgets against the job's limit, the retry of a boot (never of
 * the smoke), the guest's wait lines under a real POSIX sh, and the last lines
 * of the log.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const DRIVER = path.join(ROOT, 'openwrt', 'ci', 'qemu-smoke.js');
const SRC = fs.readFileSync(DRIVER, 'utf8');
// required, not run: the run sits behind require.main
const q = require(DRIVER);

/** A QEMU child as the Console sees it: what it prints is emitted by hand, what is typed is kept. */
function fakeQemu() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.stdin = Object.assign(new EventEmitter(), { typed: '', write(s) { this.typed += s; return true; } });
  p.say = (s) => p.stdout.emit('data', Buffer.from(s, 'utf8'));
  return p;
}

test('a marker is taken only once its line has ended: a read that stops inside "rc=127" is not 1', async () => {
  const p = fakeQemu();
  const echoed = [];
  const con = new q.Console(p, (s) => echoed.push(s));
  assert.equal(q.markerLine('true', 'IRNF_7_'), 'true; echo IRNF_7_rc=$?\n');
  const got = con.waitFor(q.markerRe('IRNF_7_'), 5000, 'the marker');
  p.say('true; echo IRNF_7_rc=$?\r\n');          // the typed line comes back first: no code in it
  p.say('IRNF_7_rc=1');                          // the read stops inside the code
  assert.equal(con.waiters.length, 1, 'not taken before the line ended');
  p.say('27\r\nroot@OpenWrt:~# ');
  assert.equal((await got)[1], '127');
  assert.equal(echoed.join(''), 'true; echo IRNF_7_rc=$?\r\nIRNF_7_rc=127\r\nroot@OpenWrt:~# ', 'everything the guest prints reaches the log');
  // the marker of command 1 is not the start of command 10's
  assert.equal(q.markerRe('IRNF_1_').exec('IRNF_10_rc=0\r\n'), null);
  // what the regex before this read from the same piece
  assert.equal(/IRNF_7_rc=(\d+)/.exec('IRNF_7_rc=1')[1], '1');
});

test('a QEMU that dies ends the wait at once with its reason; a write to it is no error', async () => {
  const p = fakeQemu();
  const con = new q.Console(p, null);
  const started = Date.now();
  const w = con.waitFor(/never/, 60000, 'the console');
  p.emit('close', null, 'SIGKILL');
  await assert.rejects(w, (e) => e.kind === 'gone' && e.message === 'QEMU exited (signal SIGKILL) while waiting for the console');
  assert.ok(Date.now() - started < 5000, 'not after its own 60 s');
  await assert.rejects(con.waitFor(/x/, 60000, 'the prompt'), /^Error: QEMU exited \(signal SIGKILL\) before the prompt$/);
  con.send('poweroff\n');
  assert.equal(p.stdin.typed, '', 'nothing is written to a gone QEMU');
  assert.equal(await con.closed(10), true);
  // one that never started says so
  const p2 = fakeQemu();
  const con2 = new q.Console(p2, null);
  const w2 = con2.waitFor(/x/, 60000, 'the console');
  p2.emit('error', new Error('spawn qemu-system-arm ENOENT'));
  await assert.rejects(w2, /QEMU could not start: spawn qemu-system-arm ENOENT while waiting for the console/);
  assert.equal(p2.stdin.listenerCount('error'), 1, 'an EPIPE on stdin is handled, never an unhandled error event');
});

test('a wait names what it waited for and how long, and which budget cut it short', async () => {
  const con = new q.Console(fakeQemu(), null);
  await assert.rejects(con.waitFor(/x/, 30, 'the LAN to come up (netifd)'),
    (e) => e.kind === 'timeout' && e.message === 'timed out after 0 s waiting for the LAN to come up (netifd)');
  con.deadlines = [{ at: Date.now() + 40, why: "boot attempt 1's 9 min" }, { at: Date.now() + 60000, why: "this run's 38-min budget" }];
  await assert.rejects(con.waitFor(/x/, 60000, 'the root@OpenWrt prompt'),
    (e) => e.kind === 'budget' && /^timed out after 0 s waiting for the root@OpenWrt prompt: boot attempt 1's 9 min ran out$/.test(e.message));
  const p = fakeQemu();
  const con2 = new q.Console(p, null);
  p.say('BusyBox\r\nroot@(none):~# \r\n\r\n');
  assert.equal(con2.lastLine(), 'root@(none):~#', 'the line an error about a missing prompt quotes');
  // the pure parts
  assert.deepEqual(q.capWait(5000, 1000, []), { ms: 5000, why: null });
  assert.deepEqual(q.capWait(5000, 1000, [{ at: 3000, why: 'a' }, { at: 2000, why: 'b' }]), { ms: 1000, why: 'b' });
  assert.deepEqual(q.capWait(5000, 9000, [{ at: 3000, why: 'a' }]), { ms: 0, why: 'a' });
  assert.equal(q.secs(95000), '95 s');
  assert.equal(q.secs(754000), '12 min 34 s');
});

test('mute: the guest\'s shutdown chatter stays out of the log\'s last lines', () => {
  const p = fakeQemu();
  const out = [];
  const con = new q.Console(p, (s) => out.push(s));
  p.say('a');
  con.mute();
  p.say('[  173.414371] reboot: Power down\r\n');
  assert.deepEqual(out, ['a']);
  assert.match(con.buf, /Power down/, 'still read, only not echoed');
});

test('a boot that fails before guest-smoke.sh is booted once more, and says so; two failures fail with both reasons', async () => {
  const log = [];
  let calls = 0;
  const vm = await q.bootWithRetry(async (a) => { calls++; if (a === 1) throw new Error('timed out after 6 min 0 s waiting for the LAN to come up (netifd)'); return { attempt: a }; }, 2, (s) => log.push(s));
  assert.deepEqual(vm, { attempt: 2 });
  assert.equal(calls, 2);
  assert.match(log.join('\n'), /QEMU-SMOKE: boot attempt 1 of 2 failed before guest-smoke\.sh started: timed out after 6 min 0 s waiting for the LAN/);
  assert.match(log.join('\n'), /QEMU-SMOKE: booting a fresh QEMU \(attempt 2 of 2\); a failure inside guest-smoke\.sh is never retried/);

  const quiet = [];
  assert.deepEqual(await q.bootWithRetry(async (a) => ({ attempt: a }), 2, (s) => quiet.push(s)), { attempt: 1 });
  assert.deepEqual(quiet, [], 'a first boot that works says nothing of retries');

  const twice = [];
  await assert.rejects(q.bootWithRetry(async (a) => { throw new Error(`reason ${a}`); }, 2, (s) => twice.push(s)), (e) => {
    assert.equal(e.message, 'no boot reached guest-smoke.sh: all 2 failed before it started');
    assert.deepEqual(e.details, ['boot attempt 1 of 2: reason 1', 'boot attempt 2 of 2: reason 2']);
    return true;
  });
  assert.equal(twice.filter((l) => /booting a fresh QEMU/.test(l)).length, 1, 'once, not after the last');
  assert.equal(q.BOOT_ATTEMPTS, 2, 'one retry: a third boot would not fit the job\'s limit');
});

test('guest-smoke.sh runs once, outside the retry: a failure inside it is the test', () => {
  assert.equal(SRC.split("'sh /tmp/guest-smoke.sh 2>&1'").length, 2, 'one place starts the guest script');
  const main = SRC.slice(SRC.indexOf('async function main()'));
  assert.ok(main.indexOf('await bootWithRetry(') >= 0 && main.indexOf('await bootWithRetry(') < main.indexOf("'sh /tmp/guest-smoke.sh 2>&1'"), 'booted (and retried) first, then the script');
  const prep = SRC.slice(SRC.indexOf('async function prepare('), SRC.indexOf('\n}\n', SRC.indexOf('async function prepare(')));
  assert.doesNotMatch(prep, /guest-smoke\.sh 2>&1/);
  // the wait for the LAN comes before the route, and nothing waits by a count of tries ending in `false; break`
  assert.ok(prep.indexOf('lanUpCommand(') > 0 && prep.indexOf('lanUpCommand(') < prep.indexOf('routeCommand('));
  for (const line of [q.lanUpCommand(300), q.routeCommand('192.168.1.2', '192.168.1.3', 90)]) assert.doesNotMatch(line, /false; break/);
});

test('the budgets fit the job: the run ends by itself before the job\'s limit, and two boots leave the slowest smoke its time', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = yml.slice(yml.indexOf('\n  openwrt:\n'));
  const limit = Number(/timeout-minutes: (\d+)/.exec(job)[1]);
  // the steps before this one took 23 s to about 70 s (2026-12-03)
  assert.ok(q.RUN_BUDGET_MS <= (limit - 1) * 60000, `the run's ${q.RUN_BUDGET_MS / 60000} min leave the steps before it under a minute of the job's ${limit}`);
  // 23.05.5's whole step took 21 min on 2026-12-03, boot included: 18 min for the smoke and the LuCI check
  assert.ok(q.BOOT_ATTEMPTS * q.BOOT_BUDGET_MS + 18 * 60000 <= q.RUN_BUDGET_MS, 'two boots that use all their time, then the slowest smoke seen');
  assert.ok(q.SMOKE_LIMIT_MS <= q.RUN_BUDGET_MS);
  assert.ok(q.LAN_LIMIT_S * 1000 < q.BOOT_BUDGET_MS, 'the LAN wait fits inside one boot');
  // beta.2's LAN came 165 s into the boot: the wait must outlast that from the prompt
  assert.ok(q.LAN_LIMIT_S >= 165);
});

test('the last lines say how the run ended, what it waited for and how long', () => {
  const lines = q.finalLines({ reason: 'no boot reached guest-smoke.sh: all 2 failed before it started',
    details: ['boot attempt 1 of 2: a', 'boot attempt 2 of 2: b'], attempts: 2, elapsedMs: 754000 });
  assert.deepEqual(lines, ['', 'QEMU-SMOKE FAILED: no boot reached guest-smoke.sh: all 2 failed before it started',
    '  boot attempt 1 of 2: a', '  boot attempt 2 of 2: b', '  (12 min 34 s into the run)']);
  assert.deepEqual(q.finalLines({ reason: 'guest-smoke.sh exited 1: x', attempt: 2, attempts: 2, elapsedMs: 95000 }),
    ['', 'QEMU-SMOKE FAILED: guest-smoke.sh exited 1: x', '  (boot attempt 2 of 2, 95 s into the run)']);
  assert.deepEqual(q.finalLines({ ok: true, attempt: 1, attempts: 2, elapsedMs: 878000 }), ['', 'QEMU-SMOKE OK (boot attempt 1 of 2, 14 min 38 s into the run)']);
  // and they are written after QEMU is stopped and muted, as the last thing main does
  const main = SRC.slice(SRC.indexOf('async function main()'), SRC.indexOf('module.exports'));
  assert.ok(main.indexOf('await stopVm(vm, true)') < main.indexOf('finalLines('));
  assert.doesNotMatch(main.slice(main.indexOf('finalLines(')), /console\.(log|error)\((?!line\))/, 'nothing printed after them');
});

/* ------------------------------ the guest's lines, under a real POSIX sh ------------------------------ */

function findSh() {
  if (process.platform !== 'win32') return '/bin/sh';
  for (const p of ['C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) if (fs.existsSync(p)) return p;
  return null;
}
const SH = findSh();

test('sh -n: the LAN and route lines parse as typed (with their marker)', (t) => {
  if (!SH) return t.skip('no POSIX sh here');
  const lan = q.lanUpCommand(300);
  const route = q.routeCommand('192.168.1.2', '192.168.1.3', 90);
  for (const line of [lan, route]) {
    const r = spawnSync(SH, ['-n', '-c', q.markerLine(line, 'IRNF_1_')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${line}\n${r.stderr}`);
  }
  assert.match(lan, /ubus call network\.interface\.lan status 2>\/dev\/null \| jsonfilter -e '@\.up' 2>\/dev\/null \| grep -qx true/);
  assert.match(lan, /ps w \| grep -v '\\\]\$'/, 'what the boot is still running, without the kernel threads');
  assert.match(route, /uci commit network && \{ \/etc\/init\.d\/network reload; t0=\$\(date \+%s\);/, 'the reload, then a wait by the clock');
  assert.match(route, /grep -q 'via 192\.168\.1\.2'/);
  assert.match(route, /; \} && echo nameserver 192\.168\.1\.3 > \/etc\/resolv\.conf$/, 'no resolver before the route');
});

test('a guest wait leaves $? non-zero when its condition never held, and 0 when it came', (t) => {
  if (!SH) return t.skip('no POSIX sh here');
  // the idiom it replaced, for the record: `break` exits 0, whatever ran before it
  const old = spawnSync(SH, ['-c', 'i=0; until false; do i=$((i+1)); [ $i -lt 2 ] || { false; break; }; done; echo "rc=$?"'], { encoding: 'utf8' });
  assert.match(old.stdout, /rc=0/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-qemu-wait-'));
  try {
    const flag = path.join(dir, 'up').replace(/\\/g, '/');
    const run = (pre, limit) => spawnSync(SH, ['-c', `${pre}${q.guestWait(`[ -e '${flag}' ]`, limit, 'the flag', 'echo DIAG')}; echo "rc=$?"`],
      { encoding: 'utf8', timeout: 30000 });
    let r = run('', 2);
    assert.match(r.stdout, /^the flag: not within 2 s\nDIAG\nrc=1\n$/, r.stdout + r.stderr);
    // it comes while the wait runs (the seconds are not pinned: a fork under load
    // can take one, so the clock may tick anywhere in between)
    r = run(`( sleep 2; : > '${flag}' ) & `, 15);
    assert.match(r.stdout, /^the flag: yes, after \d+ s\nrc=0\n$/, r.stdout + r.stderr);
    // already there
    r = run('', 2);
    assert.match(r.stdout, /^the flag: yes, after [01] s\nrc=0\n$/, r.stdout + r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
