'use strict';
/**
 * The OpenWrt smoke's package feeds (openwrt/ci/guest-smoke.sh, KI-088):
 * downloads.openwrt.org fails now and then for minutes ("wget returned 8")
 * after the smoke's first check of it passed, inside the installer's own
 * opkg update or while the test tools install, and a release waits for this
 * job (D-033). Any such failure moves every feed to archive.openwrt.org once,
 * for the rest of the run, and a failed installer runs once more from there,
 * but only when its failure was a feed download. These run the script's own
 * lines under a real POSIX sh, with opkg and the installer replaced.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const GUEST = fs.readFileSync(path.join(__dirname, '..', 'openwrt', 'ci', 'guest-smoke.sh'), 'utf8').replace(/\r\n/g, '\n');

// Not on macOS: its /bin/sh is bash 3.2 over BSD tools, further from the guest's busybox than GNU's or Git's,
// and these failed there twice (runs 47315253544 and 47318979022, a bare `sed -i` shimmed in between) while
// passing on Linux and Windows; the job's log, which would say why, needs a sign-in. Linux CI runs them.
function findSh() {
  if (process.platform === 'darwin') return null;
  if (process.platform !== 'win32') return '/bin/sh';
  for (const p of ['C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) if (fs.existsSync(p)) return p;
  return null;
}
const SH = findSh();
const NO_SH = process.platform === 'darwin' ? 'not on macOS: its sh and tools are not the guest\'s (see findSh)' : 'no POSIX sh here';

function slice(from, to) {
  const a = GUEST.indexOf(from);
  const b = GUEST.indexOf(to, a);
  assert.ok(a > 0 && b > a, `guest-smoke.sh still has ${JSON.stringify(from)}`);
  return GUEST.slice(a, b + to.length);
}
const fnText = () => slice('feeds_to_archive() {\n', '\n}\n');
const installerText = () => slice('rc=0\nsh /tmp/install.sh', '\nfi\n');

const DOWNLOADS = [
  'src/gz openwrt_core https://downloads.openwrt.org/releases/23.05.5/targets/armsr/armv7/packages',
  'src/gz openwrt_base https://downloads.openwrt.org/releases/23.05.5/packages/arm_cortex-a15_neon-vfpv4/base',
  ''
].join('\n');

function tmpdir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-feeds-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
const shPath = (p) => p.replace(/\\/g, '/');

function run(t, body, feeds = DOWNLOADS) {
  const d = tmpdir(t);
  fs.writeFileSync(path.join(d, 'distfeeds.conf'), feeds);
  const script = [
    'set -eu',
    `opkg() { echo "opkg $*" >> '${shPath(path.join(d, 'opkg.calls'))}'; }`,
    fnText().replace('feeds_to_archive() {', `FEEDS='${shPath(path.join(d, 'distfeeds.conf'))}'\nfeeds_to_archive() {`),
    body(shPath(d)),
    'echo "rc=0"',
    ''
  ].join('\n');
  const r = spawnSync(SH, ['-c', script], { encoding: 'utf8' });
  const read = (f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return ''; } };
  return { ...r, feeds: read('distfeeds.conf'), opkg: read('opkg.calls'), installs: read('install.calls') };
}

test('a feed failure moves every feed to the archive host once, and says so', (t) => {
  if (!SH) return t.skip(NO_SH);
  const r = run(t, () => 'feeds_to_archive; echo "first ok"; if feeds_to_archive; then echo "second moved"; else echo "second: already there"; fi');
  assert.match(r.stdout, /downloads\.openwrt\.org failed: the feeds use archive\.openwrt\.org for the rest of this run \(KI-088\)/, r.stderr);
  assert.match(r.stdout, /^first ok$/m);
  assert.match(r.stdout, /^second: already there$/m, 'the second call changes nothing and says false');
  assert.doesNotMatch(r.feeds, /downloads\.openwrt\.org/);
  assert.equal((r.feeds.match(/https:\/\/archive\.openwrt\.org\/releases\/23\.05\.5\//g) || []).length, 2);
  assert.equal(r.opkg.trim(), 'opkg update', 'the feed lists are fetched again from the archive host, once');
});

/** The installer stand-in: each call prints and returns the next of `answers`. */
function installer(answers) {
  return (d) => [
    `sh() { n=$(($(cat '${d}/install.calls' 2>/dev/null | wc -l))); echo "call $n: $*" >> '${d}/install.calls'; case $n in`,
    ...answers.map((a, i) => `  ${i}) printf '%s\\n' '${a.out}'; return ${a.rc} ;;`),
    '  *) echo "too many calls"; return 99 ;;',
    'esac; }',
    installerText().replace(/\/tmp\/irnf-install\.log/g, `${d}/install.log`)
  ].join('\n');
}
const FEED_FAIL = { out: ' * opkg_download: Failed to download https://downloads.openwrt.org/releases/23.05.5/x.ipk, wget returned 8.', rc: 6 };

test('an installer that failed on a feed download runs once more, from the archive host', (t) => {
  if (!SH) return t.skip(NO_SH);
  const r = run(t, installer([FEED_FAIL, { out: 'IRNetFree is installed and running.', rc: 0 }]));
  assert.match(r.stdout, /wget returned 8/, 'the first run\'s output is shown');
  assert.match(r.stdout, /the installer again, from the archive host/);
  assert.match(r.stdout, /^rc=0$/m, r.stdout + r.stderr);
  assert.equal(r.installs.trim().split('\n').length, 2);
  assert.doesNotMatch(r.feeds, /downloads\.openwrt\.org/);
});

test('any other installer failure stays a failure, with its own exit code and no second run', (t) => {
  if (!SH) return t.skip(NO_SH);
  const r = run(t, installer([{ out: 'postinst did not finish', rc: 3 }]));
  assert.match(r.stdout, /the installer failed \(exit 3\)/);
  assert.equal(r.status, 3);
  assert.doesNotMatch(r.stdout, /^rc=0$/m);
  assert.equal(r.installs.trim().split('\n').length, 1);
  assert.match(r.feeds, /downloads\.openwrt\.org/, 'the feeds are left alone');
});

test('a feed failure when the feeds are already on the archive host fails the run', (t) => {
  if (!SH) return t.skip(NO_SH);
  const archive = DOWNLOADS.replace(/downloads\.openwrt\.org/g, 'archive.openwrt.org');
  const r = run(t, installer([FEED_FAIL]), archive);
  assert.match(r.stdout, /the installer failed \(exit 6\)/);
  assert.equal(r.status, 6);
  assert.equal(r.installs.trim().split('\n').length, 1);
});

test('the two retry loops move the feeds before asking again', () => {
  const loops = GUEST.split('\n').filter((l) => /^\s*until opkg install /.test(l));
  assert.equal(loops.length, 2, 'the test tools and LuCI');
  for (const l of loops) assert.match(l, /sleep 3; feeds_to_archive \|\| opkg update >\/dev\/null 2>&1 \|\| true; done$/);
});
