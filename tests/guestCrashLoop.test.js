'use strict';
/**
 * The OpenWrt smoke's crash loop (openwrt/ci/guest-smoke.sh): the core is
 * killed three times, each as soon as the gateway is back, and the waits the
 * service logs before each rebuild must grow. Since D-037 a rebuild is checked
 * before it counts as held, so a kill inside that check is a failed attempt,
 * logged as "Reconnect failed — retrying in Ns" and not as "dropped again …
 * waiting Ns". The check read only the second words: it saw "5 15" where the
 * service had waited 5, 15 and 30 s, and failed phase 3R's CI and phase 5's
 * (KI-087). These run the script's own lines under a real POSIX sh, with
 * logread replaced by the log lines below.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GUEST = fs.readFileSync(path.join(__dirname, '..', 'openwrt', 'ci', 'guest-smoke.sh'), 'utf8').replace(/\r\n/g, '\n');

function findSh() {
  if (process.platform !== 'win32') return '/bin/sh';
  for (const p of ['C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) if (fs.existsSync(p)) return p;
  return null;
}
const SH = findSh();

/** The script's lines from WAITS= to the verdict, as they run in the guest. */
function crashLoopCheck() {
  const from = GUEST.indexOf('WAITS="$(logread | ');
  const verdict = '|| { echo "the waits did not grow across the crash loop"; exit 1; }';
  const to = GUEST.indexOf(verdict, from);
  assert.ok(from > 0 && to > from, 'guest-smoke.sh still has the crash-loop check');
  return GUEST.slice(from, to + verdict.length);
}

const MARK = 'irnf-smoke-loop-4242';
const at = (t, s) => `Thu Dec  3 19:48:${t} 2026 daemon.err node[3819]: irnetfree: ${s}`;
const BEFORE = [
  // the kill before the loop: not one of its waits
  at('18', '[warn] The connection dropped again 0s after it was rebuilt (core-exited) — waiting 2s before the next rebuild mem: avail=505912kB rss node=44272kB'),
  `Thu Dec  3 19:48:23 2026 user.notice irnf-smoke: ${MARK}`
];
const DROP = (t, w) => at(t, `[warn] The connection dropped again 1s after it was rebuilt (core-exited) — waiting ${w}s before the next rebuild mem: avail=505912kB rss node=44400kB sing-box=29936kB`);
const FAILED = (t, w) => at(t, `[warn] Reconnect failed — retrying in ${w}s`);
const NOISE = [
  at('29', '[warn] The connection dropped (core-exited) — rebuilding the connection'),
  at('30', '[warn] Kill switch: the tunnel is down — LAN internet is blocked until it is back (excluded devices and the router itself are not)'),
  'Thu Dec  3 19:48:31 2026 daemon.info node[3819]: irnetfree: connected — ci-upstream, gateway up'
];

function run(lines) {
  const log = lines.join('\n') + '\n';
  const script = `logread() { cat <<'IRNF_LOG'\n${log}IRNF_LOG\n}\nLOOP='${MARK}'\n${crashLoopCheck()}\necho "rc=0"\n`;
  return spawnSync(SH, ['-c', script], { encoding: 'utf8' });
}

test('the crash loop counts both of the service\'s words for a wait: 5, 15, then 30 after a kill inside the check', (t) => {
  if (!SH) return t.skip('no POSIX sh here');
  // the run that failed phase 3R's CI and phase 5's (19:48 on 2026-12-03, both releases)
  const r = run([...BEFORE, DROP('24', 5), ...NOISE, DROP('33', 15), ...NOISE, FAILED('54', 30), ...NOISE]);
  assert.match(r.stdout, /^waits before each rebuild \(s\): 5 15 30 $/m, r.stdout + r.stderr);
  assert.match(r.stdout, /^rc=0$/m, r.stdout + r.stderr);
});

test('only the loop\'s waits count, and three of them must grow', (t) => {
  if (!SH) return t.skip('no POSIX sh here');
  const all = run([...BEFORE, DROP('24', 5), DROP('33', 15), DROP('50', 30)]);
  assert.match(all.stdout, /: 5 15 30 $/m, 'the 2 s before the mark is not counted');
  assert.match(all.stdout, /^rc=0$/m);

  const two = run([...BEFORE, DROP('24', 5), DROP('33', 15)]);
  assert.match(two.stdout, /the waits did not grow across the crash loop/, 'fewer than three is a failure');
  assert.notEqual(two.status, 0);

  const flat = run([...BEFORE, DROP('24', 5), FAILED('33', 5), DROP('50', 15)]);
  assert.match(flat.stdout, /: 5 5 15 $/m);
  assert.match(flat.stdout, /the waits did not grow across the crash loop/, 'a wait that does not grow is a failure, in either words');
  assert.notEqual(flat.status, 0);
});

test('the script says why it counts both, and names the decision and the issue', () => {
  const at = GUEST.indexOf('WAITS="$(logread | ');
  const comment = GUEST.slice(GUEST.lastIndexOf('\ndone\n', at) + '\ndone\n'.length, at);
  assert.match(comment, /^(# .*\n)+$/, 'the comment right above the line');
  assert.match(comment, /D-037/);
  assert.match(comment, /KI-087/);
});
