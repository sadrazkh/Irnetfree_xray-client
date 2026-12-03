'use strict';
/**
 * The headless one-line installer (install.sh at the repository root).
 *
 * Until v1.48.0 it installed main's head. From then on main carries the next
 * release's work as each phase is merged (published only as pre-releases), so
 * a server set up with the one-liner would have run unreleased code under a
 * released version number. It now installs the latest published release, which
 * GitHub's releases/latest never names a pre-release for; `--ref <name>` installs
 * a branch or a tag on purpose (plan 07 of the 2026-12-03 audit, B5).
 *
 * The part that picks the source is run for real in bash, with curl, wget and
 * the helpers replaced by functions: nothing is downloaded.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'install.sh'), 'utf8').replace(/\r\n/g, '\n');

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

/** The lines that choose what to download: from `if [ -z "$REF" ]` to the TARURL line. */
function sourceBlock() {
  const start = SCRIPT.indexOf('if [ -z "$REF" ]; then');
  assert.ok(start >= 0, 'install.sh resolves an empty REF');
  const end = SCRIPT.indexOf('\n', SCRIPT.indexOf('TARURL=', start));
  assert.ok(end > start, 'install.sh sets TARURL after resolving REF');
  return SCRIPT.slice(start, end);
}

function pick(bash, t, { ref = '', answer }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-inst-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const node = process.execPath.replace(/\\/g, '/');
  const calls = path.join(dir, 'calls').replace(/\\/g, '/');
  const stub = [
    'set -euo pipefail',
    `REPO="sadrazkh/Irnetfree_xray-client"; REF=${JSON.stringify(ref)}; NODE=${JSON.stringify(node)}`,
    'say() { :; }',
    'err() { echo "ERROR: $*" >&2; exit 3; }',
    'have() { [ "$1" = curl ]; }',
    // the API answer, or a failed request when there is none
    `curl() { echo "$*" >> ${JSON.stringify(calls)}; ${answer == null ? 'return 22' : `printf '%s' ${JSON.stringify(answer)}`}; }`,
    'wget() { echo "wget $*" >> ' + JSON.stringify(calls) + '; return 1; }',
    'mktemp() { echo /nonexistent; }'
  ].join('\n');
  const file = path.join(dir, 'pick.sh');
  fs.writeFileSync(file, `${stub}\n${sourceBlock()}\necho "TARURL=$TARURL"\n`);
  const r = spawnSync(bash, ['--noprofile', '--norc', file], { encoding: 'utf8' });
  const asked = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '';
  return { status: r.status, out: String(r.stdout) + String(r.stderr), asked };
}

test('install.sh installs the latest release by default, never main\'s head', () => {
  assert.doesNotMatch(SCRIPT, /refs\/heads\/\$\{?BRANCH/, 'no branch is downloaded by default');
  assert.doesNotMatch(SCRIPT, /^BRANCH="main"/m);
  assert.match(SCRIPT, /^REF=""$/m, 'no ref given: the latest release');
  assert.match(SCRIPT, /api\.github\.com\/repos\/\$\{REPO\}\/releases\/latest/);
  assert.match(SCRIPT, /--ref\) REF="\$2"; shift ;;/, '--ref picks a branch or a tag on purpose');
});

test('install.sh parses', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-inst-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'install.sh');
  fs.writeFileSync(file, SCRIPT);
  const r = spawnSync(bash, ['--noprofile', '--norc', '-n', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('the latest release\'s tag is what is downloaded', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const r = pick(bash, t, { answer: JSON.stringify({ tag_name: 'v1.47.5', prerelease: false }) });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /TARURL=https:\/\/codeload\.github\.com\/sadrazkh\/Irnetfree_xray-client\/tar\.gz\/v1\.47\.5$/m);
  assert.match(r.asked, /releases\/latest/);
});

test('no release found: the install stops and says how to get the development branch', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  for (const answer of [null, '', '{"message":"Not Found"}', 'not json']) {
    const r = pick(bash, t, { answer });
    assert.notEqual(r.status, 0, `answer ${JSON.stringify(answer)} must stop the install`);
    assert.match(r.out, /could not find the latest release[\s\S]*--ref main/);
  }
});

test('--ref installs that branch or tag and asks GitHub nothing', (t) => {
  const bash = findBash();
  if (!bash) return t.skip('no bash here');
  const r = pick(bash, t, { ref: 'main', answer: null });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /TARURL=https:\/\/codeload\.github\.com\/sadrazkh\/Irnetfree_xray-client\/tar\.gz\/main$/m);
  assert.equal(r.asked, '', 'no API call');
});
