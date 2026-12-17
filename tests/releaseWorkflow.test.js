'use strict';
/**
 * The release workflow's Checksums step, run the way GitHub runs a `bash`
 * step (bash --noprofile --norc -eo pipefail, a script file).
 *
 * v1.5.0 shipped without any Windows installer: the step called the perl
 * `shasum`, which the Windows runner's profile-less bash does not have on its
 * PATH, so the step failed and the upload and publish steps were skipped.
 * These tests pin three things: the step succeeds with `shasum` absent (and,
 * for macOS, with `sha256sum` absent), its output is what
 * src/main/appUpdate.js parses, and it can never block publishing again.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseSha256Sums, sha256File } = require('../src/main/appUpdate');

const YML = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
// The desktop build: release.yml's `build` job calls this workflow (since v1.48.0, B15).
const PACKAGE_YML = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'package.yml'), 'utf8');

/** The `- name: Checksums` step of the desktop build: its keys and its `run: |` script. */
function checksumStep() {
  const lines = PACKAGE_YML.split(/\r?\n/);
  const start = lines.findIndex(l => /^ {6}- name: Checksums\s*$/.test(l));
  assert.ok(start >= 0, 'package.yml has a "Checksums" step');
  const keys = {};
  const run = [];
  let inRun = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^ {6}- /.test(l) || /^ {0,5}\S/.test(l)) break;       // next step / next job
    if (inRun) {
      if (l.trim() === '' || /^ {10}/.test(l)) { run.push(l.slice(10)); continue; }
      inRun = false;
    }
    const m = /^ {8}([\w-]+):\s*(.*)$/.exec(l);
    if (!m) continue;
    keys[m[1]] = m[2];
    if (m[1] === 'run') assert.equal(m[2], '|', 'run is a literal block');
    inRun = m[1] === 'run';
  }
  return { keys, script: run.join('\n').trim() + '\n' };
}

/** Git's bash on Windows (the one GitHub's windows runner uses), plain bash elsewhere. */
function findBash() {
  const candidates = process.platform === 'win32'
    ? [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'bash.exe'),
      'bash'
    ]
    : ['bash'];
  for (const b of candidates) {
    const r = spawnSync(b, ['--noprofile', '--norc', '-c', 'echo "$BASH_VERSION"'], { encoding: 'utf8' });
    if (r.status === 0 && /^\d/.test(String(r.stdout).trim())) return b;
  }
  return null;
}

/**
 * Runs the step in a scratch checkout whose dist/ holds `files`, with the
 * named commands made to fail like "command not found" (exit 127) — a shell
 * function shadows a PATH lookup, so this works on every platform.
 */
function runStep(bash, matrixOs, files, missing) {
  const { keys, script } = checksumStep();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-rel-'));
  const cleanup = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} };
  fs.mkdirSync(path.join(root, 'dist'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, 'dist', name), body);
  const prelude = missing.map(c => `${c}() { echo "${c}: command not found" >&2; return 127; }`).join('\n');
  const body = script.split('${{ matrix.os }}').join(matrixOs);
  const file = path.join(root, 'step.sh');
  fs.writeFileSync(file, `${prelude}\n${body}`);
  const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], { cwd: root, encoding: 'utf8' });
  const sumsFile = path.join(root, 'dist', `SHA256SUMS-${matrixOs}.txt`);
  const sums = fs.existsSync(sumsFile) ? parseSha256Sums(fs.readFileSync(sumsFile, 'utf8')) : null;
  return { keys, status: r.status, stdout: r.stdout, stderr: r.stderr, sums, dir: path.join(root, 'dist'), cleanup };
}

test('Checksums step: bash, and it never blocks the installers from being published', () => {
  const { keys } = checksumStep();
  assert.equal(keys.shell, 'bash');
  assert.equal(keys['continue-on-error'], 'true', 'a checksum hiccup must not skip the upload/publish steps');
});

test('Checksums step: Windows — no perl shasum on the runner; every installer is listed and verifiable', async (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash on this machine');
  const files = {
    'IRNetFree-Setup-9.9.9.exe': 'setup bytes\n',
    'IRNetFree-Portable-9.9.9.exe': 'portable bytes\n',
    'builder-debug.yml': 'not an installer'
  };
  const r = runStep(bash, 'windows-latest', files, ['shasum']);
  try {
    assert.equal(r.status, 0, `step failed:\n${r.stdout}\n${r.stderr}`);
    assert.ok(r.sums, 'SHA256SUMS-windows-latest.txt was written');
    assert.deepEqual(Object.keys(r.sums).sort(), ['IRNetFree-Portable-9.9.9.exe', 'IRNetFree-Setup-9.9.9.exe']);
    for (const name of Object.keys(r.sums)) {
      assert.equal(r.sums[name], await sha256File(path.join(r.dir, name)), `${name} hashes to what the app computes`);
    }
  } finally {
    r.cleanup();
  }
});

test('Checksums step: macOS — no coreutils sha256sum; shasum is the fallback', async (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash on this machine');
  const has = spawnSync(bash, ['--noprofile', '--norc', '-c', 'command -v shasum'], { encoding: 'utf8' });
  if (has.status !== 0) return t.skip('no shasum on this machine to fall back to');
  const files = { 'IRNetFree-9.9.9-arm64.dmg': 'dmg\n', 'IRNetFree-9.9.9-mac.zip': 'zip\n' };
  const r = runStep(bash, 'macos-latest', files, ['sha256sum']);
  try {
    assert.equal(r.status, 0, `step failed:\n${r.stdout}\n${r.stderr}`);
    assert.deepEqual(Object.keys(r.sums).sort(), ['IRNetFree-9.9.9-arm64.dmg', 'IRNetFree-9.9.9-mac.zip']);
    assert.equal(r.sums['IRNetFree-9.9.9-mac.zip'], await sha256File(path.join(r.dir, 'IRNetFree-9.9.9-mac.zip')));
  } finally {
    r.cleanup();
  }
});

test('Checksums step: with nothing to hash the file is still written, empty', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash on this machine');
  const r = runStep(bash, 'ubuntu-latest', { 'builder-debug.yml': 'x' }, []);
  try {
    assert.equal(r.status, 0, `step failed:\n${r.stdout}\n${r.stderr}`);
    assert.deepEqual(r.sums, {});
  } finally {
    r.cleanup();
  }
});

/* --------------------------- the Android SDK step --------------------------- */

/**
 * Both workflows must name the SDK packages they want.
 *
 * `android-actions/setup-android`'s default is `tools platform-tools`, and on
 * 2026-09-16 Google removed the deprecated `tools` package from the SDK
 * repository (the action's issues #537 and #538). Every Android job failed at
 * SDK setup, before a line of this repo was read, and v1.7.5 shipped without
 * an APK. An explicit list is the fix; the Gradle build fetches the platform
 * and build-tools it needs by itself.
 */
test('the Android SDK step asks for an explicit package list, and never for `tools`', () => {
  for (const name of ['release.yml', 'test.yml']) {
    const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8');
    const lines = yml.split(/\r?\n/);
    const at = lines.findIndex(l => /uses: android-actions\/setup-android@/.test(l));
    assert.ok(at >= 0, `${name} has no setup-android step`);
    // its `with:` block: the indented lines that follow, comments aside
    const body = [];
    for (let i = at + 1; i < lines.length; i++) {
      if (/^\s*-\s/.test(lines[i]) || /^\S/.test(lines[i])) break;
      body.push(lines[i]);
    }
    const packages = body.find(l => /^\s+packages:/.test(l));
    assert.ok(packages, `${name}: the setup-android step must pass an explicit \`packages:\` — the default installs the removed \`tools\` package`);
    const value = packages.split(':').slice(1).join(':').trim().replace(/^['"]|['"]$/g, '');
    assert.ok(value.length, `${name}: \`packages:\` is empty`);
    assert.equal(value.split(/\s+/).includes('tools'), false, `${name}: \`tools\` no longer exists in the SDK repository`);
    assert.ok(value.split(/\s+/).includes('platform-tools'), `${name}: platform-tools is what the build needs installed`);
  }
});

/*
 * The APK a tag actually ships.
 *
 * v1.9.1's Android job reported success and attached a DEBUG APK: 2 GB of
 * Gradle heap was not enough for `collectReleaseDependencies`, assembleRelease
 * died of OutOfMemoryError, and `assembleDebug assembleRelease … || true`
 * swallowed it. The Collect step then found no release APK, silently fell back
 * to the debug one it had built first, and said so in a single line of a very
 * long log. The owner would have installed a debuggable build without knowing.
 *
 * The fallback itself is right — a tag with no APK at all is worse — so what is
 * pinned here is that it cannot be silent, and that the build is given enough
 * memory to not need it.
 */
test('a tag that ships the debug APK says so loudly', () => {
  const lines = YML.split(/\r?\n/);
  const at = lines.findIndex(l => /- name: Collect APK/.test(l));
  assert.ok(at >= 0, 'release.yml has no Collect APK step');
  const body = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s{6}-\s/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const script = body.join('\n');
  assert.match(script, /apk\/release/, 'the release variant must be preferred');
  assert.match(script, /apk\/debug/, 'and debug kept as a fallback, so a tag always has an installable APK');
  assert.match(script, /::error::/,
    'falling back to the debug APK must raise a workflow error annotation — it shipped once without one');
  assert.match(script, /GITHUB_STEP_SUMMARY/,
    'and say which variant shipped in the run summary, where it is read without opening the log');
});

test('Gradle gets more heap than the build that ran out of it', () => {
  const props = fs.readFileSync(path.join(__dirname, '..', 'android', 'gradle.properties'), 'utf8');
  const m = props.match(/^org\.gradle\.jvmargs=.*?-Xmx(\d+)([mg])/mi);
  assert.ok(m, 'android/gradle.properties sets no -Xmx');
  const mb = m[2].toLowerCase() === 'g' ? Number(m[1]) * 1024 : Number(m[1]);
  // 2048 MB is the value that failed collectReleaseDependencies on the v1.9.1 tag.
  assert.ok(mb >= 3072, `-Xmx${m[1]}${m[2]} is not more than the 2048m that ran out of heap`);
});

/** The text of the release workflow's job `id` (two-space key), up to the next job. */
function releaseJob(id) {
  const yml = YML.replace(/\r\n/g, '\n');   // the checkout may be CRLF on Windows
  const at = yml.indexOf(`\n  ${id}:\n`);
  assert.ok(at >= 0, `release.yml has a ${id} job`);
  const rest = yml.slice(at + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/**
 * The OpenWrt package rides the release (v1.13.0): its own job, the version
 * synced to the tag like the desktop build, the ipk and its checksum kept —
 * and, unlike the desktop artefacts, a MISSING ipk fails: there is nothing to
 * fall back to. Since v1.48.0 the publish job attaches it, with everything
 * else, once every build and the tests passed.
 */
test('installer defaults to Lite, retains Full and switches either way without a downgrade flag', t => {
  const bash = findBash();
  if (!bash) return t.skip('no bash on this machine');
  const src = fs.readFileSync(path.join(__dirname, '../openwrt/install.sh'), 'utf8');
  const setup = src.slice(src.indexOf('set -eu'), src.indexOf('say()'));
  const install = src.slice(src.indexOf('if [ -z "$IPK" ]'), src.indexOf('say "service"'));
  const script = [
    'say() { :; }',
    'wget() { case "$*" in *api.github*) echo "https://github.com/$REPO/releases/download/v1/irnetfree_1_full.ipk"; echo "https://github.com/$REPO/releases/download/v1/irnetfree_1_all.ipk";; esac; }',
    'opkg() { echo "opkg $*"; }',
    setup, install
  ].join('\n');
  for (const [present, requested, target, switchEdition] of [
    [false, '', 'all', false], [true, '', 'full', false],
    [false, '--full', 'full', true], [true, '--lite', 'all', true]
  ]) {
    const input = script.replace('[ -f /usr/lib/irnetfree/assets/windows-city.bin ]', present ? 'true' : 'false')
      .replace('[ -f /usr/lib/irnetfree/package.json ]', 'true');
    const r = spawnSync(bash, ['--noprofile', '--norc', '-c', input, 'installer', requested], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('/irnetfree_1_' + target + '.ipk'), r.stdout);
    assert.equal(r.stdout.includes('--force-reinstall'), switchEdition);
    assert.ok(!r.stdout.includes('--force-downgrade'));
  }
});

test('the release workflow builds and publishes the OpenWrt package', () => {
  const job = releaseJob('openwrt');
  assert.match(job, /name: Build OpenWrt package/);
  assert.match(job, /npm version --no-git-tag-version --allow-same-version "\$\{GITHUB_REF_NAME#v\}"/, 'the ipk carries the tag version');
  assert.match(job, /node openwrt\/build-ipk\.js dist/);
  assert.match(job, /node openwrt\/build-ipk\.js dist --full/);
  assert.match(job, /sha256sum irnetfree_\*_all\.ipk irnetfree_\*_full\.ipk irnetfree-tproxy_\*_addon\.ipk irnetfree-router-dns_\*_addon\.ipk > SHA256SUMS-openwrt\.txt/);
  assert.match(job, /dist\/irnetfree_\*_full\.ipk/);
  assert.match(job, /name: IRNetFree-OpenWrt\n[\s\S]*dist\/irnetfree_\*_all\.ipk[\s\S]*if-no-files-found: error/, 'no ipk, no green job');
  const publish = releaseJob('publish');
  assert.match(publish, /name: IRNetFree-OpenWrt\n/, 'the publish job takes the package');
  assert.match(publish, /release\/irnetfree_\*_all\.ipk/);
  assert.match(publish, /release\/irnetfree_\*_full\.ipk/);
  for (const addon of ['tproxy', 'router-dns']) {
    assert.ok(job.includes('node openwrt/' + addon + '/build.js dist'));
    const glob = 'irnetfree-' + addon + '_*_addon.ipk';
    assert.ok(job.includes('dist/' + glob));
    assert.ok(publish.includes('release/' + glob));
  }
  assert.ok(job.includes('${addon%_all.ipk}_addon.ipk'));
  assert.match(publish, /fail_on_unmatched_files: true/, 'no ipk, no release');
});

/** The openwrt job's `- name: Build ipk` step: its keys and its `run: |` script. */
function buildIpkStep() {
  const lines = YML.replace(/\r\n/g, '\n').split('\n');
  const job = lines.findIndex(l => l === '  openwrt:');
  assert.ok(job >= 0, 'release.yml has an openwrt job');
  const start = lines.findIndex((l, i) => i > job && /^ {6}- name: Build ipk\s*$/.test(l));
  assert.ok(start >= 0, 'the openwrt job has a "Build ipk" step');
  const keys = {};
  const run = [];
  let inRun = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^ {6}- /.test(l) || /^ {0,5}\S/.test(l)) break;
    if (inRun) {
      if (l.trim() === '' || /^ {10}/.test(l)) { run.push(l.slice(10)); continue; }
      inRun = false;
    }
    const m = /^ {8}([\w-]+):\s*(.*)$/.exec(l);
    if (!m) continue;
    keys[m[1]] = m[2];
    inRun = m[1] === 'run';
  }
  return { keys, script: run.join('\n').trim() + '\n' };
}

/*
 * The ipk's files carry the tagged commit's time. uhttpd serves a LuCI view
 * with its mtime as Last-Modified and no Cache-Control, and a browser keeps a
 * response fresh for a tenth of its age — stamped 1970 (build-ipk's old
 * default) that was years, so after an upgrade the owner kept the old views.
 * Run for real: the step's lines up to the build, in a scratch git repo whose
 * one commit has a known time, with `node` replaced by a function that records
 * the SOURCE_DATE_EPOCH it was handed.
 */
test('the OpenWrt release package is stamped with the tagged commit\'s time (SOURCE_DATE_EPOCH), not 1970', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash on this machine');
  const { keys, script } = buildIpkStep();
  assert.equal(keys.shell, 'bash');
  const lines = script.split('\n');
  const build = lines.findIndex(l => /^node openwrt\/build-ipk\.js dist$/.test(l.trim()));
  assert.ok(build >= 0, 'the step builds with node openwrt/build-ipk.js dist');
  assert.ok(lines.slice(0, build).some(l => /SOURCE_DATE_EPOCH/.test(l)), 'SOURCE_DATE_EPOCH is set before the build');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-rel-'));
  try {
    const git = (...a) => spawnSync('git', a, {
      cwd: root, encoding: 'utf8',
      env: Object.assign({}, process.env, { GIT_AUTHOR_DATE: '1790000000 +0000', GIT_COMMITTER_DATE: '1790000000 +0000' })
    });
    if (git('init', '-q').status !== 0) return t.skip('no git on this machine');
    const c = git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'tag');
    assert.equal(c.status, 0, c.stderr);
    const file = path.join(root, 'step.sh');
    fs.writeFileSync(file, [
      'node() { printf "%s" "${SOURCE_DATE_EPOCH-unset}" > seen.txt; }',
      ...lines.slice(0, build + 1)
    ].join('\n') + '\n');
    const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `step failed:\n${r.stdout}\n${r.stderr}`);
    assert.equal(fs.readFileSync(path.join(root, 'seen.txt'), 'utf8'), '1790000000', 'build-ipk is handed the commit\'s time, exported');
    // a step that cannot read the commit time must fail, not build a package stamped 1970 (or "now")
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    fs.rmSync(path.join(root, 'seen.txt'), { force: true });
    const r2 = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], { cwd: root, encoding: 'utf8', env: Object.assign({}, process.env, { GIT_CEILING_DIRECTORIES: path.dirname(root) }) });
    assert.notEqual(r2.status, 0, 'no commit time, no build');
    assert.equal(fs.existsSync(path.join(root, 'seen.txt')), false, 'build-ipk never ran');
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  }
});

test('the test workflow boots OpenWrt in QEMU and runs the smoke', () => {
  const tests = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  const at = tests.indexOf('\n  openwrt:\n');
  assert.ok(at >= 0, 'test.yml has an openwrt job');
  const job = tests.slice(at);
  assert.match(job, /qemu-system-arm/);
  // both feeds' nodes: 24.10 (node 20) and 23.05 (node 18, the owner's router)
  assert.match(job, /release: \['24\.10\.2', '23\.05\.5'\]/);
  assert.match(job, /openwrt-\$\{\{ matrix\.release \}\}-armsr-armv7-generic-initramfs-kernel\.bin/);
  assert.match(job, /fail-fast: false/, 'one release failing must not hide the other');
  assert.match(job, /if: matrix\.release == '24\.10\.2'\s*\n\s*uses: actions\/upload-artifact@v4/, 'one artifact, not one per release');
  assert.match(job, /node openwrt\/build-ipk\.js dist/);
  assert.match(job, /node openwrt\/ci\/qemu-smoke\.js --kernel \/tmp\/openwrt-kernel\.bin --ipk/);
  assert.match(job, /timeout-minutes: \d+/, 'TCG is slow; a hang must not run for six hours');
  // a testable package from every push, not only from a tag
  assert.match(job, /uses: actions\/upload-artifact@v4[\s\S]*name: IRNetFree-OpenWrt-dev[\s\S]*path: dist\/irnetfree_\*_all\.ipk/);
});

/** The `run: |` script and the env keys of the android job's step named `name`. */
function androidStep(name) {
  const lines = YML.split(/\r?\n/);
  const at = lines.findIndex(l => l.trim() === '- name: ' + name);
  assert.ok(at >= 0, 'release.yml has a "' + name + '" step');
  const body = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s{6}-\s/.test(lines[i]) || /^\s{2}\S/.test(lines[i])) break;
    body.push(lines[i]);
  }
  const text = body.join('\n');
  const runAt = body.findIndex(l => /^\s+run: \|\s*$/.test(l));
  const run = runAt < 0 ? '' : body.slice(runAt + 1).map(l => l.replace(/^ {10}/, '')).join('\n');
  return { text, run };
}

/*
 * Every release before v1.16.3 was signed with the runner's throwaway debug key
 * (no keystore secret), so each version carried a different certificate and a
 * phone with an older copy refused the update: "App not installed as package
 * appears to be invalid". The real key is four secrets; with one missing Gradle
 * falls back to that debug key without a word.
 */
test('a release key is all four secrets or none — a partial set fails the build', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const { run } = androidStep('Decode release keystore (if configured)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-ks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'step.sh');
  fs.writeFileSync(file, run);
  const go = (env) => {
    const out = path.join(dir, 'out-' + Object.keys(env).join('-'));
    fs.writeFileSync(out, '');
    const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { RUNNER_TEMP: dir, GITHUB_OUTPUT: out, KS_B64: '', KS_PASS: '', KS_ALIAS: '', KS_KEY_PASS: '' }, env)
    });
    return { status: r.status, text: r.stdout + r.stderr, output: fs.readFileSync(out, 'utf8') };
  };
  const b64 = Buffer.from('not really a keystore').toString('base64');
  const none = go({});
  assert.equal(none.status, 0, 'no key at all: a fork still builds (debug-signed)');
  assert.match(none.text, /No keystore secret/);
  for (const missing of ['KS_PASS', 'KS_ALIAS', 'KS_KEY_PASS']) {
    const env = { KS_B64: b64, KS_PASS: 'p', KS_ALIAS: 'irnetfree', KS_KEY_PASS: 'p' };
    env[missing] = '';
    const r = go(env);
    assert.notEqual(r.status, 0, 'the keystore with ' + missing + ' empty must fail the step');
    assert.match(r.text, /::error::/);
    assert.doesNotMatch(r.output, /path=/, 'and hand Gradle no keystore');
  }
  const all = go({ KS_B64: b64, KS_PASS: 'p', KS_ALIAS: 'irnetfree', KS_KEY_PASS: 'p' });
  assert.equal(all.status, 0, all.text);
  assert.match(all.output, /^path=.*release\.keystore$/m);
});

test('with the release key configured, a tag never ships the debug APK', () => {
  const { text, run } = androidStep('Collect APK');
  assert.match(text, /KEYSTORE_PATH: \$\{\{ steps\.keystore\.outputs\.path \}\}/, 'the step knows whether a real key was configured');
  const refuse = run.indexOf('refusing to publish the debug build');
  const warn = run.indexOf('this release carries the DEBUG build');
  assert.ok(refuse > 0 && warn > refuse, 'the refusal comes before the old warn-and-ship path');
  assert.match(run.slice(0, warn), /KEYSTORE_PATH[\s\S]*GITHUB_REF_TYPE[\s\S]*exit 1/);
});

test("the APK's certificate is pinned to IRNetFree's release key", () => {
  const { text, run } = androidStep("Verify the APK's certificate (release key)");
  assert.match(text, /if: steps\.keystore\.outputs\.path != ''/, 'only where the real key was used (a fork without it still builds)');
  assert.match(text, /EXPECTED_CERT_SHA256: aabda682057fde3ea565c0d972ea103eed0d6c9ee20232bee98f0b6fc8ce3fc6/);
  // every APK of the split, each read on its own (plan 07 B16b)
  assert.match(text, /APKS: \$\{\{ steps\.apk\.outputs\.apks \}\}/);
  assert.match(run, /for pair in \$APKS; do\n\s+apk="\$\{pair#\*:\}"\n\s+out="\$\("\$apksigner" verify --print-certs "\$GITHUB_WORKSPACE\/\$apk" 2>&1\)"/);
  // The runner's apksigner (build-tools 36) says "V2 Signer: certificate SHA-256 digest: …";
  // older ones "Signer #1 certificate …" or "Signer (minSdkVersion=…) certificate …". Every
  // signer is read, a source stamp's certificate set aside, and all must be the one key.
  assert.ok(run.includes("grep -v -i 'source stamp' | sed -n 's/^.*certificate SHA-256 digest: *//p'"),
    'reads every signer line, whatever apksigner calls it, except a source stamp');
  assert.match(run, /sort -u\)"/, 'two different certificates can never pass as one');
  assert.match(run, /^\s*echo "\$out"\s*$/m, 'apksigner\'s whole answer is in the log');
  assert.match(run, /exit 1/);
  assertBeforeUploadAndPublish("- name: Verify the APK's certificate");
});

/**
 * A check of the APK counts only if nothing leaves the android job before it:
 * the APK is uploaded after it, and the publish job (the only one that
 * publishes, since v1.48.0) takes the APK from that upload and waits for the job.
 */
function assertBeforeUploadAndPublish(stepLine) {
  const android = releaseJob('android');
  const verify = android.indexOf(stepLine);
  const upload = android.indexOf('- name: Upload APK artifact');
  assert.ok(verify > 0 && upload > verify, 'checked before the APK is uploaded');
  assert.doesNotMatch(android, /action-gh-release/, 'the android job publishes nothing itself');
  const publish = releaseJob('publish');
  assert.match(publish, /needs: \[[^\]]*\bandroid\b[^\]]*\]/, 'the publish job waits for the android job');
  assert.match(publish, /name: IRNetFree-Android\n/, 'and publishes the APK that was uploaded after the checks');
}

/*
 * The APK's versionCode.
 *
 * Android refuses an APK whose versionCode is lower than the installed one, and all the phone
 * says is "App not installed as package appears to be invalid". Until v1.47.2 the code was the
 * release workflow's run number. The repository was recreated on 2026-11-08, the number began
 * again at 1, and v1.47.1 and v1.47.2 went out as 11 and 12 to phones that held up to 155.
 *
 * Now android/app/build.gradle.kts makes the code of the version (1.47.3 -> 1047003) and
 * android/scripts/check-version-code.sh reads the built APK against that rule in both
 * workflows. Gradle cannot run here, so the rule's text is pinned; the checker is run for
 * real, over a stand-in for aapt2 that answers what an APK would.
 */
const GRADLE = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'build.gradle.kts'), 'utf8');
const CHECK_VERSION_CODE = path.join(__dirname, '..', 'android', 'scripts', 'check-version-code.sh');

test("the APK's versionCode is made of the version, never handed in by a workflow", () => {
  assert.match(GRADLE, /versionCode = versionCodeOf\(appVersionName\)/);
  assert.match(GRADLE, /versionName = appVersionName/);
  assert.match(GRADLE, /return major \* 1_000_000 \+ minor \* 1_000 \+ patch/, '1.47.3 -> 1047003');
  assert.doesNotMatch(GRADLE, /getenv\("VERSION_CODE"\)/, 'a code from outside is how a run number got in');
  for (const name of ['release.yml', 'test.yml']) {
    const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8');
    assert.doesNotMatch(yml, /VERSION_CODE/, `${name} hands the build a versionCode: a run number begins again at 1 in a new repository`);
  }
});

test('the Android build and package.json name the same version', () => {
  const m = /getenv\("VERSION_NAME"\)\?\.takeIf \{ it\.isNotBlank\(\) \} \?: "([^"]+)"/.exec(GRADLE);
  assert.ok(m, 'build.gradle.kts has a default version name');
  assert.equal(m[1], require('../package.json').version, 'a build without VERSION_NAME (the test workflow, a local build) is this version');
});

/** Runs check-version-code.sh over an "APK" whose aapt2 answer carries `code` and `name`. */
function checkVersionCode(bash, t, { code, name, want, noAapt2 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-vc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tools = path.join(dir, 'sdk', 'build-tools', '35.0.0');
  fs.mkdirSync(tools, { recursive: true });
  if (!noAapt2) {
    fs.writeFileSync(path.join(tools, 'aapt2'), [
      '#!/bin/sh',
      `echo "package: name='com.irnetfree.vpn' versionCode='${code}' versionName='${name}' platformBuildVersionName='14' platformBuildVersionCode='34'"`,
      'echo "sdkVersion:\'26\'"',
      ''
    ].join('\n'), { mode: 0o755 });
  }
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, 'not really an APK');
  const script = path.join(dir, 'check.sh');
  fs.writeFileSync(script, fs.readFileSync(CHECK_VERSION_CODE, 'utf8').replace(/\r\n/g, '\n'));
  const unix = p => p.replace(/\\/g, '/');
  const env = Object.assign({}, process.env, { ANDROID_HOME: unix(path.join(dir, 'sdk')), ANDROID_SDK_ROOT: '' });
  delete env.GITHUB_STEP_SUMMARY;
  const r = spawnSync(bash, ['--noprofile', '--norc', unix(script), unix(apk), want || ''], { encoding: 'utf8', env });
  return { status: r.status, text: String(r.stdout) + String(r.stderr) };
}

test("the versionCode check passes an APK that carries its version's code, and refuses one that carries a counter", (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const good = checkVersionCode(bash, t, { code: 1047003, name: '1.47.3', want: '1.47.3' });
  assert.equal(good.status, 0, good.text);
  assert.match(good.text, /versionCode 1047003 is the one made of version 1\.47\.3/);
  // what v1.47.2 shipped: the release workflow's twelfth run
  const counter = checkVersionCode(bash, t, { code: 12, name: '1.47.2', want: '1.47.2' });
  assert.notEqual(counter.status, 0, 'a run number as the code must fail the build');
  assert.match(counter.text, /::error::the APK's versionCode is 12, and version 1\.47\.2 must carry 1047002/);
  // a later version is a higher code, across the third, the second and the first number
  for (const [name, code] of [['1.47.10', 1047010], ['1.48.0', 1048000], ['2.0.0', 2000000]]) {
    const r = checkVersionCode(bash, t, { code, name, want: name });
    assert.equal(r.status, 0, r.text);
  }
  // a pre-release carries its version's code (the suffix is not part of it)
  const beta = checkVersionCode(bash, t, { code: 1048000, name: '1.48.0-beta.1', want: '1.48.0-beta.1' });
  assert.equal(beta.status, 0, beta.text);
  // a build off a tag names no version to expect: the code must still be the one of its own name
  const offTag = checkVersionCode(bash, t, { code: 9000, name: '0.9.0' });
  assert.equal(offTag.status, 0, offTag.text);
  const offTagCounter = checkVersionCode(bash, t, { code: 13, name: '0.9.0' });
  assert.notEqual(offTagCounter.status, 0);
});

test('the versionCode check refuses an APK of another version, a name it cannot read and a missing aapt2', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const other = checkVersionCode(bash, t, { code: 1047003, name: '1.47.3', want: '1.47.4' });
  assert.notEqual(other.status, 0, 'a tag must ship its own version');
  assert.match(other.text, /::error::the APK says it is version 1\.47\.3, not 1\.47\.4/);
  const odd = checkVersionCode(bash, t, { code: 5, name: 'nightly' });
  assert.notEqual(odd.status, 0);
  assert.match(odd.text, /::error::versionName nightly does not begin with x\.y\.z/);
  const none = checkVersionCode(bash, t, { code: 1, name: '1.0.0', noAapt2: true });
  assert.notEqual(none.status, 0, 'no aapt2 is a failure, not a pass');
  assert.match(none.text, /::error::aapt2 not found/);
});

test("both workflows read the built APK's versionCode, the release before it uploads or publishes", () => {
  const { text, run } = androidStep("Verify the APK's versionCode");
  assert.match(run, /if \[ "\$\{GITHUB_REF_TYPE:-\}" = "tag" \]; then want="\$\{GITHUB_REF_NAME#v\}"; fi/, "a tag's APK must be the tag's version");
  // every APK that is published is the one read: the universal one and each ABI's (plan 07 B16b)
  assert.match(text, /APKS: \$\{\{ steps\.apk\.outputs\.apks \}\}/);
  assert.ok(run.includes('for pair in $APKS; do\n  bash scripts/check-version-code.sh "$GITHUB_WORKSPACE/${pair#*:}" "$want"\ndone'), 'each APK that is published is read');
  assertBeforeUploadAndPublish("- name: Verify the APK's versionCode");
  // the test workflow is the only place Gradle runs before a tag: the release variant, against package.json
  const tests = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(tests.includes([
    '          want="$(node -p "require(\'../package.json\').version")"',
    '          for split in universal arm64-v8a armeabi-v7a x86_64; do',
    '            bash scripts/check-version-code.sh "app/build/outputs/apk/release/app-$split-release.apk" "$want"',
    '          done'
  ].join('\n')), 'test.yml checks every release APK it built against package.json\'s version');
});

/*
 * The release is whole or not at all, and only after the tests (v1.48.0; plan 07
 * of the 2026-12-03 audit, B3 and B13; KI-065).
 *
 * Until then each build job published its own files as it finished, a tag never
 * ran test.yml, and v1.47.5 went out with the Android unit tests failing. Now one
 * job publishes everything, after the whole test workflow and every build passed,
 * and it is the only job that can write to the repository.
 */
test('one job publishes the release, after the tests and every build, and only it can write', () => {
  const yml = YML.replace(/\r\n/g, '\n');
  assert.match(yml, /^permissions:\n {2}contents: read\n/m, 'read-only by default');
  const tests = releaseJob('tests');
  assert.match(tests, /uses: \.\/\.github\/workflows\/test\.yml/, 'a tag runs the whole test workflow');
  const testYml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(testYml, /^ {2}workflow_call:/m, 'test.yml can be called by the release');
  const publish = releaseJob('publish');
  assert.match(publish, /needs: \[tests, build, android, openwrt\]/);
  assert.match(publish, /if: startsWith\(github\.ref, 'refs\/tags\/'\)/);
  assert.match(publish, /permissions:\n {6}contents: write/);
  assert.match(publish, /prerelease: \$\{\{ contains\(github\.ref_name, '-'\) \}\}/, 'a tag with a suffix stays a pre-release');
  assert.match(publish, /fail_on_unmatched_files: true/, 'every kind of file, or no release');
  for (const glob of ['*.exe', '*.dmg', '*.zip', '*.AppImage', '*.deb', 'IRNetFree-*.apk', 'irnetfree_*_all.ipk', 'SHA256SUMS-*.txt']) {
    assert.ok(publish.includes('release/' + glob), `the release carries ${glob}`);
  }
  // by name: the test workflow's own untagged package must never ride along
  for (const name of ['IRNetFree-windows-latest', 'IRNetFree-macos-latest', 'IRNetFree-ubuntu-latest', 'IRNetFree-Android', 'IRNetFree-OpenWrt']) {
    assert.match(publish, new RegExp(`name: ${name}\\n`), `the publish job downloads ${name}`);
  }
  assert.doesNotMatch(publish, /^ +pattern:/m, 'no download by pattern');
  // nothing else publishes or writes
  assert.equal((yml.match(/action-gh-release/g) || []).length, 1, 'one publishing step in the whole workflow');
  assert.equal((yml.match(/contents: write/g) || []).length, 1, 'one job with write access');
  for (const job of ['android', 'openwrt']) {
    assert.match(releaseJob(job), /if-no-files-found: error/, `${job}: a job that built nothing fails, instead of leaving its files out`);
  }
  // the desktop installers: package.yml, called, and it can neither publish nor write
  assert.match(releaseJob('build'), /^ {4}uses: \.\/\.github\/workflows\/package\.yml$/m);
  const pkg = PACKAGE_YML.replace(/\r\n/g, '\n');
  assert.match(pkg, /^ {2}workflow_call:/m, 'package.yml can be called by the release');
  assert.match(pkg, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(pkg, /action-gh-release|contents: write|--publish (?!never)/, 'package.yml publishes nothing');
  assert.match(pkg, /name: IRNetFree-\$\{\{ matrix\.os \}\}\n[\s\S]*if-no-files-found: error/, 'a leg that built nothing fails, instead of leaving its files out');
  for (const os of ['windows-latest', 'macos-latest', 'ubuntu-latest']) {
    assert.match(pkg, new RegExp(`- os: ${os}\\n`), `package.yml builds on ${os}, whose artifact the publish job takes by name`);
  }
});

/*
 * Packaging runs before a tag (v1.48.0; plan 07 B15). Until then electron-builder
 * ran only in release.yml, on a tag: a broken package was first seen in a release
 * run. Now package.yml builds and reads all three on a push that touches what the
 * packaging reads, and the release builds by calling it, so the two cannot drift.
 */
test('the desktop packages are built and read before any tag, by the same workflow the release calls', () => {
  const pkg = PACKAGE_YML.replace(/\r\n/g, '\n');
  const on = pkg.slice(pkg.indexOf('\non:\n'), pkg.indexOf('\npermissions:'));
  assert.match(on, /^ {2}push:\n {4}branches: \['\*\*'\]\n {4}paths:\n/m, 'every branch, never a tag (the release calls it on a tag)');
  for (const p of ['package.json', 'package-lock.json', 'bin/**', 'assets/**', 'native/macos/**', 'scripts/build-mac-native.js',
    'scripts/verify-mac-native.js', 'scripts/gen-icons.js', 'scripts/check-desktop-package.js', 'scripts/fetch-win-tun.js', '.github/workflows/package.yml']) {
    assert.ok(on.includes(`      - '${p}'\n`), `a change to ${p} builds the packages`);
  }
  assert.match(on, /^ {2}workflow_dispatch:/m);
  // exactly the lock's packages, with npm's download cache
  assert.match(pkg, /run: npm ci\n/);
  assert.doesNotMatch(pkg, /run: npm install/);
  assert.match(pkg, /uses: actions\/setup-node@v4\n {8}with:\n {10}node-version: '\d+'\n(?: {10}#[^\n]*\n)* {10}cache: npm\n/);
  // the contents are read before anything is uploaded
  const check = pkg.indexOf('run: node scripts/check-desktop-package.js dist ${{ matrix.platform }}');
  const build = pkg.indexOf('run: ${{ matrix.build }}');
  const upload = pkg.indexOf('- name: Upload build artifacts');
  assert.ok(build > 0 && check > build && upload > check, 'built, then read, then uploaded');
  for (const [os, platform, flag] of [['windows-latest', 'win', 'win'], ['macos-latest', 'mac', 'mac'], ['ubuntu-latest', 'linux', 'linux']]) {
    assert.match(pkg, new RegExp(`- os: ${os}\\n {12}platform: ${platform}\\n {12}build: npx electron-builder --${flag} --publish never\\n`));
  }
  // and the release has no electron-builder of its own any more
  assert.doesNotMatch(YML, /electron-builder/);
});

test('the build logs stay with the run, and the APK has a checksum file', () => {
  const android = releaseJob('android');
  assert.match(android, /name: android-build-logs\n[\s\S]*android\/build-log\.txt[\s\S]*android\/hev-build\.txt/);
  assert.match(android, /sha256sum IRNetFree-\*\.apk > SHA256SUMS-android\.txt/);
  assert.match(android, /path: \|\n\s+android\/IRNetFree-\*\.apk\n\s+android\/SHA256SUMS-android\.txt/);
});

test('no checkout leaves the token behind, and the signing job runs third-party actions by commit', () => {
  const yml = YML.replace(/\r\n/g, '\n');
  // release.yml and the desktop build it calls (package.yml)
  for (const [name, text] of [['release.yml', yml], ['package.yml', PACKAGE_YML.replace(/\r\n/g, '\n')]]) {
    const checkouts = text.split('uses: actions/checkout@').length - 1;
    const kept = (text.match(/uses: actions\/checkout@v4\n {8}with:\n(?: {10}#[^\n]*\n)* {10}persist-credentials: false/g) || []).length;
    assert.ok(checkouts > 0, `${name} checks out`);
    assert.equal(kept, checkouts, `${name}: every checkout says persist-credentials: false`);
  }
  const android = releaseJob('android');
  for (const action of ['android-actions/setup-android', 'gradle/actions/setup-gradle', 'nttld/setup-ndk']) {
    assert.match(android, new RegExp(`uses: ${action.replace(/\//g, '\\/')}@[0-9a-f]{40} # v\\d`), `${action} is pinned to a commit in the job that holds the release key`);
  }
  assert.match(releaseJob('publish'), /uses: softprops\/action-gh-release@[0-9a-f]{40} # v2/);
});

test('every job has a time limit (a hang once ran for an hour)', () => {
  for (const name of ['release.yml', 'test.yml', 'native-macos.yml', 'package.yml']) {
    const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');
    const jobs = yml.slice(yml.indexOf('\njobs:\n') + 7).split(/\n(?= {2}[\w-]+:\n)/);
    for (const job of jobs) {
      const id = job.trim().split(':')[0];
      if (/^ {4}uses: \.\//m.test(job)) continue;   // a call of another workflow: its own jobs carry the limits
      assert.match(job, /^ {4}timeout-minutes: \d+$/m, `${name}: job ${id} has no timeout-minutes`);
    }
  }
});

test('the tests cancel a superseded run, except on main', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(yml, /^concurrency:\n {2}group: tests-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/main' \}\}$/m);
});

/*
 * The long jobs run only when what they test changed; a tag runs them all.
 * Run for real: the "what changed" step's script, with `gh` replaced by a
 * function that answers the changed files.
 */
function changesStep() {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  const lines = yml.split('\n');
  const start = lines.findIndex(l => /^ {6}- name: Changed paths$/.test(l));
  assert.ok(start >= 0, 'test.yml has a "Changed paths" step');
  const run = [];
  let inRun = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^ {6}- /.test(l) || /^ {0,5}\S/.test(l)) break;
    if (inRun) {
      if (l.trim() === '' || /^ {10}/.test(l)) { run.push(l.slice(10)); continue; }
      inRun = false;
    }
    if (/^ {8}run: \|$/.test(l)) inRun = true;
  }
  return run.join('\n');
}

function runChanges(bash, t, env, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-chg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out');
  fs.writeFileSync(out, '');
  const asked = path.join(dir, 'asked');
  const record = `echo "$*" >> '${asked.replace(/\\/g, '/')}'`;
  const prelude = files === null
    ? `gh() { ${record}; return 1; }`
    : `gh() { ${record}; printf '%s\\n' ` + files.map(f => `'${f}'`).join(' ') + '; }';
  const file = path.join(dir, 'step.sh');
  fs.writeFileSync(file, prelude + '\n' + changesStep());
  const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', file], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { GITHUB_OUTPUT: out, REPO: 'o/r', SHA: 'b'.repeat(40), PR: '', BEFORE: '', EVENT: 'push', REF: 'refs/heads/x', DEFAULT: 'main' }, env)
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const got = {};
  for (const l of fs.readFileSync(out, 'utf8').split(/\r?\n/)) {
    const m = /^(\w+)=(\w+)$/.exec(l);
    if (m) got[m[1]] = m[2];
  }
  Object.defineProperty(got, 'asked', { value: fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8') : '', enumerable: false });
  return got;
}

test('a docs change runs the unit tests only; a tag, a new branch or an unreadable list runs everything', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const push = { EVENT: 'push', BEFORE: 'a'.repeat(40) };
  const none = { android: 'false', cores: 'false', openwrt: 'false' };
  const all = { android: 'true', cores: 'true', openwrt: 'true' };
  assert.deepEqual(runChanges(bash, t, push, ['docs/ROADMAP.md', 'README.md']), none);
  assert.deepEqual(runChanges(bash, t, push, ['android/app/src/main/java/com/irnetfree/vpn/core/Store.kt']), { android: 'true', cores: 'false', openwrt: 'false' });
  assert.deepEqual(runChanges(bash, t, push, ['src/main/configBuilder.js']), { android: 'false', cores: 'true', openwrt: 'true' });
  assert.deepEqual(runChanges(bash, t, push, ['tests/fixtures/json/a.json']), { android: 'true', cores: 'true', openwrt: 'false' });
  assert.deepEqual(runChanges(bash, t, push, ['openwrt/files/irnetfree.init']), { android: 'false', cores: 'false', openwrt: 'true' });
  assert.deepEqual(runChanges(bash, t, push, ['.github/workflows/test.yml']), all);
  assert.deepEqual(runChanges(bash, t, push, ['package.json']), all);
  assert.deepEqual(runChanges(bash, t, { REF: 'refs/tags/v1.48.0-beta.1' }, ['docs/x.md']), all, 'a tag runs everything');
  assert.deepEqual(runChanges(bash, t, { EVENT: 'workflow_dispatch' }, ['docs/x.md']), all);
  assert.deepEqual(runChanges(bash, t, push, null), all, 'an API error runs everything');
  assert.deepEqual(runChanges(bash, t, { EVENT: 'pull_request', PR: '7' }, ['docs/a.md']), none);
  // A branch is compared with main, not with the push before: a newer push cancels
  // the older run, and the older push's changes must still be tested by the newer one.
  const branch = runChanges(bash, t, push, ['docs/x.md']);
  assert.match(branch.asked, /compare\/main\.\.\.b{40}/, 'a branch push lists what the branch changed since main');
  const fresh = runChanges(bash, t, { EVENT: 'push', BEFORE: '0'.repeat(40) }, ['docs/x.md']);
  assert.deepEqual(fresh, none, 'a new branch is compared with main too');
  // main itself: no run there is cancelled, so this push's own commits are what is new
  const onMain = runChanges(bash, t, { EVENT: 'push', REF: 'refs/heads/main', BEFORE: 'a'.repeat(40) }, ['docs/x.md']);
  assert.deepEqual(onMain, none);
  assert.match(onMain.asked, /compare\/a{40}\.\.\.b{40}/);
  assert.deepEqual(runChanges(bash, t, { EVENT: 'push', REF: 'refs/heads/main', BEFORE: '0'.repeat(40) }, ['docs/x.md']), all);
});

test('every long job waits for "what changed" and runs only when its part changed', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = (id) => {
    const at = yml.indexOf(`\n  ${id}:\n`);
    assert.ok(at >= 0, `test.yml has a ${id} job`);
    const rest = yml.slice(at + 1);
    const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const want = { cores: 'cores', 'tun-dns': 'cores', 'sni-spoof': 'cores', decoy222: 'cores', multiwan: 'cores', 'lan-users': 'cores', 'android-unit': 'android', android: 'android', openwrt: 'openwrt' };
  for (const [id, part] of Object.entries(want)) {
    const text = job(id);
    assert.match(text, /^ {4}needs: changes$/m, `${id} waits for the change list`);
    assert.match(text, new RegExp(`^ {4}if: needs\\.changes\\.outputs\\.${part} == 'true'$`, 'm'), `${id} runs when ${part} changed`);
  }
  assert.doesNotMatch(job('test'), /needs: changes/, 'the unit tests always run');
});

/*
 * KI-020: an APK without its tunnel. android/scripts/check-apk-contents.sh reads
 * the built APK; run here over a stand-in for `unzip` that lists what a "file"
 * holds (each file's content is its own listing).
 */
const CHECK_APK = path.join(__dirname, '..', 'android', 'scripts', 'check-apk-contents.sh');
const FULL_APK = [
  'AndroidManifest.xml', 'classes.dex', 'assets/geoip.dat', 'assets/geosite.dat',
  'lib/arm64-v8a/libhev-socks5-tunnel.so', 'lib/armeabi-v7a/libhev-socks5-tunnel.so', 'lib/x86_64/libhev-socks5-tunnel.so',
  'lib/arm64-v8a/libsingbox.so', 'lib/arm64-v8a/libxraypattn.so',
  'lib/arm64-v8a/libgojni.so', 'lib/armeabi-v7a/libgojni.so', 'lib/x86_64/libgojni.so'
];
const AAR = ['AndroidManifest.xml', 'classes.jar', 'jni/arm64-v8a/libgojni.so', 'jni/armeabi-v7a/libgojni.so', 'jni/x86/libgojni.so', 'jni/x86_64/libgojni.so'];

function checkApk(bash, t, { apk, aar, mode, split }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-apk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const unix = p => p.replace(/\\/g, '/');
  const unzip = path.join(dir, 'unzip');
  fs.writeFileSync(unzip, '#!/bin/sh\n[ "$1" = "-Z1" ] && cat "$2"\n', { mode: 0o755 });
  const apkFile = path.join(dir, 'app.apk');
  fs.writeFileSync(apkFile, apk.join('\n') + '\n');
  const aarFile = path.join(dir, 'libv2ray.aar');
  if (aar) fs.writeFileSync(aarFile, aar.join('\n') + '\n');
  const script = path.join(dir, 'check.sh');
  fs.writeFileSync(script, fs.readFileSync(CHECK_APK, 'utf8').replace(/\r\n/g, '\n'));
  const env = Object.assign({}, process.env, { UNZIP: unix(unzip) });
  delete env.GITHUB_STEP_SUMMARY;
  const args = [unix(script), unix(apkFile), unix(aarFile), mode || ''];
  if (split) args.push(split);
  const r = spawnSync(bash, ['--noprofile', '--norc', ...args], { encoding: 'utf8', env });
  return { status: r.status, text: String(r.stdout) + String(r.stderr) };
}

test('a tag refuses an APK that lacks its tunnel, a core or the geo files', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const whole = checkApk(bash, t, { apk: FULL_APK, aar: AAR, mode: 'tag' });
  assert.equal(whole.status, 0, whole.text);
  assert.match(whole.text, /carries all 10 native pieces/, 'x86 in the aar is not asked for: the APK is not built for it');
  for (const gone of ['lib/armeabi-v7a/libhev-socks5-tunnel.so', 'assets/geosite.dat', 'lib/arm64-v8a/libsingbox.so', 'lib/x86_64/libgojni.so']) {
    const r = checkApk(bash, t, { apk: FULL_APK.filter(f => f !== gone), aar: AAR, mode: 'tag' });
    assert.notEqual(r.status, 0, `a tag with ${gone} missing must fail`);
    assert.match(r.text, new RegExp(`::error::the APK lacks 1 native piece\\(s\\): ${gone.replace(/\./g, '\\.')}`));
    const off = checkApk(bash, t, { apk: FULL_APK.filter(f => f !== gone), aar: AAR });
    assert.equal(off.status, 0, 'off a tag it is a warning');
    assert.match(off.text, /::warning::/);
  }
  const noCore = checkApk(bash, t, { apk: FULL_APK, aar: null, mode: 'tag' });
  assert.notEqual(noCore.status, 0, 'no libv2ray.aar fetched: the tunnel has no core');
  assert.match(noCore.text, /libv2ray\.aar was not fetched/);
});

/*
 * One APK per ABI and the universal one (OQ-25, answered 2026-12-04; plan 07 B16b).
 * Each split APK carries its own ABI's pieces and no other ABI's code; the
 * universal one all three, as the one APK did.
 */
const ONLY = (abi) => FULL_APK.filter((f) => !f.startsWith('lib/') || f.startsWith(`lib/${abi}/`));

test('each ABI\'s APK carries its own pieces and no other ABI\'s code', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const arm64 = checkApk(bash, t, { apk: ONLY('arm64-v8a'), aar: AAR, mode: 'tag', split: 'arm64-v8a' });
  assert.equal(arm64.status, 0, arm64.text);
  assert.match(arm64.text, /The arm64-v8a APK carries all 6 native pieces, and native code for arm64-v8a only/, 'geo ×2, hev, sing-box, PattN, the core');
  for (const abi of ['armeabi-v7a', 'x86_64']) {
    const r = checkApk(bash, t, { apk: ONLY(abi), aar: AAR, mode: 'tag', split: abi });
    assert.equal(r.status, 0, r.text);
    assert.match(r.text, new RegExp(`The ${abi} APK carries all 4 native pieces`), 'no sing-box or PattN asked of a phone that cannot run them');
  }
  // the arm64 APK still needs the arm64-only cores
  const noSingbox = checkApk(bash, t, { apk: ONLY('arm64-v8a').filter((f) => f !== 'lib/arm64-v8a/libsingbox.so'), aar: AAR, mode: 'tag', split: 'arm64-v8a' });
  assert.notEqual(noSingbox.status, 0);
  assert.match(noSingbox.text, /::error::the APK lacks 1 native piece\(s\): lib\/arm64-v8a\/libsingbox\.so/);
  // a split that carries another ABI's code is refused on a tag, a warning off one
  const fat = checkApk(bash, t, { apk: [...ONLY('armeabi-v7a'), 'lib/arm64-v8a/libsingbox.so'], aar: AAR, mode: 'tag', split: 'armeabi-v7a' });
  assert.notEqual(fat.status, 0);
  assert.match(fat.text, /no lib\/arm64-v8a\/ \(the armeabi-v7a APK is not built for arm64-v8a\)/);
  const fatOff = checkApk(bash, t, { apk: [...ONLY('armeabi-v7a'), 'lib/arm64-v8a/libsingbox.so'], aar: AAR, split: 'armeabi-v7a' });
  assert.equal(fatOff.status, 0);
  assert.match(fatOff.text, /::warning::/);
  // the universal APK: all three, and the aar's x86 kept out (build.gradle.kts packaging excludes)
  const x86 = checkApk(bash, t, { apk: [...FULL_APK, 'lib/x86/libgojni.so'], aar: AAR, mode: 'tag' });
  assert.notEqual(x86.status, 0);
  assert.match(x86.text, /no lib\/x86\/ \(the universal APK is not built for x86\)/);
  const named = checkApk(bash, t, { apk: FULL_APK, aar: AAR, mode: 'tag', split: 'universal' });
  assert.equal(named.status, 0, named.text);
  const odd = checkApk(bash, t, { apk: FULL_APK, aar: AAR, mode: 'tag', split: 'x86' });
  assert.notEqual(odd.status, 0);
  assert.match(odd.text, /::error::no APK is built for the ABI "x86"/);
});

test('the release collects every APK of the split, the universal one under the name installed apps look for', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const { text, run } = androidStep('Collect APK');
  assert.doesNotMatch(run, /\$\{\{/, 'the step runs as it is written');
  const go = (files, env) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-apks-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const f of files) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), f);
    }
    const out = path.join(dir, 'github-output');
    const summary = path.join(dir, 'summary');
    fs.writeFileSync(out, '');
    fs.writeFileSync(path.join(dir, 'step.sh'), run);
    const r = spawnSync(bash, ['--noprofile', '--norc', '-e', 'step.sh'], {
      cwd: dir, encoding: 'utf8',
      env: Object.assign({}, process.env, { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary, KEYSTORE_PATH: '/k', GITHUB_REF_NAME: 'v1.48.0', GITHUB_REF_TYPE: 'tag' }, env)
    });
    return { status: r.status, text: r.stdout + r.stderr, output: fs.readFileSync(out, 'utf8'), files: fs.readdirSync(dir).filter((f) => f.endsWith('.apk')) };
  };
  const SPLITS = ['universal', 'arm64-v8a', 'armeabi-v7a', 'x86_64'];
  const release = SPLITS.map((s) => `app/build/outputs/apk/release/app-${s}-release.apk`);
  const r = go(release, {});
  assert.equal(r.status, 0, r.text);
  assert.match(r.output, /^apks=universal:android\/IRNetFree-1\.48\.0\.apk arm64-v8a:android\/IRNetFree-arm64-v8a-1\.48\.0\.apk armeabi-v7a:android\/IRNetFree-armeabi-v7a-1\.48\.0\.apk x86_64:android\/IRNetFree-x86_64-1\.48\.0\.apk$/m);
  assert.match(r.output, /^variant=release$/m);
  // each file is the one Gradle built for its split
  for (const s of SPLITS) {
    const name = s === 'universal' ? 'IRNetFree-1.48.0.apk' : `IRNetFree-${s}-1.48.0.apk`;
    assert.ok(r.files.includes(name), name);
  }
  // GitHub lists a release's files by name, case aside, and an app installed before the
  // split takes the first .apk (core/UpdateCheck.kt until v1.48.0): the universal one
  // (as v1.48.0-beta.6 was listed: ...-x86_64.AppImage, ....apk, IRNetFree-Portable-..., irnetfree_..._all.ipk)
  const byName = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1);
  const listed = [...r.files, 'IRNetFree-1.48.0-x86_64.AppImage', 'IRNetFree-Portable-1.48.0.exe', 'irnetfree_1.48.0_all.ipk'].sort(byName);
  assert.equal(listed.find((n) => n.endsWith('.apk')), 'IRNetFree-1.48.0.apk');
  // a split missing is no release: every APK, or none
  const short = go(release.filter((f) => !f.includes('armeabi-v7a')), {});
  assert.notEqual(short.status, 0);
  assert.match(short.text, /::error::the build produced no armeabi-v7a APK \(release\)/);
  // off a tag the files are named ci, as the one APK was
  const ci = go(release, { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' });
  assert.equal(ci.status, 0, ci.text);
  assert.ok(ci.files.includes('IRNetFree-ci.apk') && ci.files.includes('IRNetFree-arm64-v8a-ci.apk'));
  // with the release key configured, a tag never ships the debug build, split or not
  const debug = go(SPLITS.map((s) => `app/build/outputs/apk/debug/app-${s}-debug.apk`), {});
  assert.notEqual(debug.status, 0);
  assert.match(debug.text, /refusing to publish the debug build/);
  assert.match(text, /KEYSTORE_PATH: \$\{\{ steps\.keystore\.outputs\.path \}\}/);
});

test('the release reads every APK it built before anything leaves the job', () => {
  const { text, run } = androidStep('Verify the APK carries its tunnel');
  assert.match(text, /APKS: \$\{\{ steps\.apk\.outputs\.apks \}\}/);
  assert.ok(run.includes('bash scripts/check-apk-contents.sh "$GITHUB_WORKSPACE/${pair#*:}" app/libs/libv2ray.aar "${GITHUB_REF_TYPE:-}" "${pair%%:*}" || rc=1'));
  assert.match(run, /^exit \$rc$/m, 'every APK is read, then the step fails if one failed');
  assertBeforeUploadAndPublish('- name: Verify the APK carries its tunnel');
  // and what is uploaded and published is every APK collected
  assert.match(releaseJob('android'), /path: \|\n\s+android\/IRNetFree-\*\.apk\n/);
  assert.ok(releaseJob('publish').includes('release/IRNetFree-*.apk'));
});

test('test.yml builds the split and reads each APK\'s ABIs before any tag', () => {
  const tests = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(tests, /- name: Each APK carries its own ABI's code, the universal one all three\n/);
  assert.ok(tests.includes('test "$(ls app/build/outputs/apk/release/*.apk | wc -l)" -eq 4'));
  assert.ok(tests.includes('[ "$got" = "$want" ] || { echo "::error::$apk carries native code for \'$got\', not \'$want\'"; exit 1; }'));
  const gradle = GRADLE.replace(/\r\n/g, '\n');
  assert.match(gradle, /splits \{\n\s+abi \{\n\s+isEnable = true\n\s+reset\(\)\n\s+include\("arm64-v8a", "armeabi-v7a", "x86_64"\)\n\s+isUniversalApk = true\n/);
  assert.doesNotMatch(gradle, /abiFilters \+=/, 'AGP refuses ndk.abiFilters beside an ABI split');
  assert.match(gradle, /excludes \+= listOf\("\*\*\/x86\/\*\*", "\*\*\/armeabi\/\*\*"/, 'the universal APK keeps the dependencies\' other ABIs out');
  assert.doesNotMatch(gradle, /versionCodeOverride|abiCodes/, 'D-031: one versionCode for every APK');
});
