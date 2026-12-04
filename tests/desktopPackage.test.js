'use strict';
/**
 * What each desktop package carries (plan 07 of the 2026-12-03 audit: B4, B16a)
 * and scripts/check-desktop-package.js, which reads it in CI before anything is
 * uploaded (package.yml, which release.yml calls).
 *
 * Until v1.48.0 every macOS and Linux package carried bin/ — tun2socks.exe and
 * wintun.dll, 11 MB that only Windows can run — every installer carried the
 * router's and headless service's src/server, two helper scripts nothing
 * referenced, and every Chromium locale pack. The config is pinned here; the
 * checker is run over unpacked apps made of the checkout's own file list, with
 * an app.asar written in the archive's layout (a pickle, then the JSON header).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../scripts/check-desktop-package');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const noSecondReader = () => null;

test('package.json: the Windows TUN binaries ship in the Windows package only, src/server in none but Linux, two locale packs', () => {
  const b = PKG.build;
  assert.equal(b.extraResources, undefined, 'no extraResources for every platform: macOS and Linux would carry bin/ again');
  assert.equal(b.mac.extraResources, undefined);
  assert.equal(b.linux.extraResources, undefined);
  assert.equal(b.win.extraResources.length, 1);
  assert.equal(b.win.extraResources[0].from, 'bin');
  assert.equal(b.win.extraResources[0].to, 'bin');
  assert.deepEqual([...b.win.extraResources[0].filter].sort(), [...C.WIN_BIN].sort(), 'exactly the TUN binaries and their licences: no core a developer downloaded into bin/');
  // electron-builder 24 makes the top-level list a file set of its own and a platform's list a second one, and
  // copies both (app-builder-lib 24.13.3: normalizeFiles in out/util/config.js, getFileMatchers and
  // getMainFileMatchers in out/fileMatcher.js). A platform's list can add files but never take one away, and a
  // list of exclusions alone gets "**/*" put in front of it: win.files ["!src/server/**"] shipped the whole
  // checkout, src/server included (the first CI run of the branch, Desktop packages 47305283881). So src/server is
  // left out at the top, and Linux, which keeps it (plan 07 B16a names Windows and macOS only), adds it back.
  assert.deepEqual(b.files, ['src/**/*', 'assets/**/*', '!**/*.map', '!src/server/**']);
  assert.equal(b.win.files, undefined, 'win: nothing to add');
  assert.equal(b.mac.files, undefined, 'mac: nothing to add');
  assert.deepEqual(b.linux.files, ['src/server/**/*'], 'Linux adds src/server back');
  for (const p of ['win', 'mac', 'linux']) {
    const list = [].concat(b[p].files || []);
    assert.ok(list.length === 0 || list.some((f) => typeof f === 'string' && !f.startsWith('!')),
      `${p}: a platform list of exclusions only ships the whole checkout`);
  }
  assert.ok(b.electronLanguages.includes('en-US') && b.electronLanguages.includes('fa'), 'English (Chromium\'s fallback) and Persian');
  assert.ok(b.electronLanguages.includes('en'), 'macOS names its English pack en.lproj');
});

test('the two xray_no_window helpers are gone and nothing named them', () => {
  for (const f of ['xray_no_window.ps1', 'xray_no_window.vbs']) assert.equal(fs.existsSync(path.join(ROOT, 'bin', f)), false, f);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /xray_no_window/);
});

test('no desktop file requires src/server: leaving it out of the Windows and macOS packages drops nothing they load', () => {
  const offenders = [];
  for (const top of ['src/main', 'src/renderer', 'src/preload', 'src/modules']) {
    for (const f of C.expectedAppFiles(ROOT, 'linux').filter((p) => p.startsWith(top + '/') && p.endsWith('.js'))) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      if (/require\(\s*['"][^'"]*\/server\//.test(text) || /require\(\s*['"]\.\.\/server['"]/.test(text)) offenders.push(f);
    }
  }
  assert.deepEqual(offenders, []);
  // the router package and the headless install take src/ from the checkout, never from electron-builder
  assert.match(fs.readFileSync(path.join(ROOT, 'openwrt', 'build-ipk.js'), 'utf8'), /for \(const top of \['src', 'assets'\]\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8'), /codeload\.github\.com/);
});

/** An asar archive holding `paths` (empty files), in @electron/asar's layout. */
function writeAsar(file, paths) {
  const root = { files: {} };
  for (const p of paths) {
    const parts = p.split('/');
    let node = root;
    for (const d of parts.slice(0, -1)) node = (node.files[d] = node.files[d] || { files: {} });
    node.files[parts[parts.length - 1]] = { size: 7, offset: '0' };
  }
  const json = Buffer.from(JSON.stringify(root), 'utf8');
  const pad = (4 - (json.length % 4)) % 4;
  const header = Buffer.alloc(8 + json.length + pad);
  header.writeUInt32LE(4 + json.length + pad, 0);   // the header pickle's payload size
  header.writeUInt32LE(json.length, 4);             // its one string's length
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([size, header]));
}

function touch(file, body = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

/** A dist/ as electron-builder leaves it for `platform`, built of the checkout; `edit` changes the parts first. */
function fakeDist(t, platform, edit = (x) => x) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-pkg-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  const parts = edit({
    files: C.expectedAppFiles(ROOT, platform),
    bin: platform === 'win' ? [...C.WIN_BIN] : null,
    locales: platform === 'mac' ? ['en', 'fa'] : ['en-US', 'fa']
  });
  const apps = platform === 'mac'
    ? ['mac', 'mac-arm64'].map((d) => ({ res: path.join(dist, d, 'IRNetFree.app', 'Contents', 'Resources'), fw: path.join(dist, d, 'IRNetFree.app', 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources') }))
    : [{ res: path.join(dist, `${platform}-unpacked`, 'resources'), loc: path.join(dist, `${platform}-unpacked`, 'locales') }];
  for (const a of apps) {
    writeAsar(path.join(a.res, 'app.asar'), parts.files);
    for (const n of parts.bin || []) touch(path.join(a.res, 'bin', n), `fake ${n}`);
    for (const l of parts.locales) {
      if (platform === 'mac') touch(path.join(a.fw, `${l}.lproj`, 'locale.pak'), 'pak');
      else touch(path.join(a.loc, `${l}.pak`), 'pak');
    }
  }
  const installers = { win: ['IRNetFree-Setup-9.9.9.exe', 'IRNetFree-Portable-9.9.9.exe'], mac: ['IRNetFree-9.9.9-arm64.dmg', 'IRNetFree-9.9.9-mac.zip'], linux: ['IRNetFree-9.9.9-x86_64.AppImage', 'IRNetFree-9.9.9-amd64.deb'] }[platform];
  for (const n of installers) touch(path.join(dist, n), 'installer bytes');
  return dist;
}

// the fake binaries' own hashes stand in for the pinned ones (scripts/fetch-win-tun.js)
const sha = (s) => require('node:crypto').createHash('sha256').update(s).digest('hex');
const FAKE_PINS = { 'tun2socks.exe': { sha256: sha('fake tun2socks.exe') }, 'wintun.dll': { sha256: sha('fake wintun.dll') } };
const check = (dist, platform) => C.checkPackage({ dist, platform, repo: ROOT, secondReader: noSecondReader, winPins: FAKE_PINS });

test('asarFiles reads the archive\'s header: every file, nested, with its size', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-asar-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'app.asar');
  writeAsar(file, ['package.json', 'src/main/main.js', 'src/main/host/refusal.js', 'assets/icon.png']);
  assert.deepEqual(C.asarFiles(file).map((f) => f.path).sort(), ['assets/icon.png', 'package.json', 'src/main/host/refusal.js', 'src/main/main.js']);
  assert.ok(C.asarFiles(file).every((f) => f.size === 7));
  fs.writeFileSync(file, 'not an archive at all');
  assert.throws(() => C.asarFiles(file), /no asar header/);
});

test('the packages as they should be pass, and say what they weigh', (t) => {
  for (const platform of ['win', 'mac', 'linux']) {
    const r = check(fakeDist(t, platform), platform);
    assert.deepEqual(r.problems, [], platform);
    assert.deepEqual(r.warnings, [], platform);
    assert.ok(r.notes.some((n) => /installer bytes|\d+ bytes/.test(n)), platform);
    assert.ok(r.notes.some((n) => /app\.asar .*files/.test(n)), platform);
  }
  // macOS: both apps (x64 and arm64) are read
  assert.equal(check(fakeDist(t, 'mac'), 'mac').notes.filter((n) => /^mac(-arm64)?:/.test(n)).length, 2);
});

test('a package that lacks a file of the app fails by name: the routing code and src/main/host can never be filtered out unseen', (t) => {
  for (const gone of ['src/main/host/refusal.js', 'src/main/configBuilder.js', 'src/main/routingProfiles.js', 'src/renderer/index.html', 'assets/tray.png', 'package.json']) {
    const r = check(fakeDist(t, 'win', (p) => ({ ...p, files: p.files.filter((f) => f !== gone) })), 'win');
    assert.equal(r.problems.length, 1, gone);
    assert.match(r.problems[0], new RegExp(`app\\.asar lacks 1 file\\(s\\) of the checkout: ${gone.replace(/\./g, '\\.')}`));
  }
});

test('src/server is refused on Windows and macOS, and required on Linux', (t) => {
  const server = C.expectedAppFiles(ROOT, 'linux').filter((f) => f.startsWith('src/server/'));
  assert.ok(server.includes('src/server/server.js') && server.includes('src/server/service.js'));
  for (const platform of ['win', 'mac']) {
    const r = check(fakeDist(t, platform, (p) => ({ ...p, files: [...p.files, ...server] })), platform);
    assert.ok(r.problems.some((m) => /carries src\/server/.test(m)), platform);
  }
  const linux = check(fakeDist(t, 'linux', (p) => ({ ...p, files: p.files.filter((f) => !f.startsWith('src/server/')) })), 'linux');
  assert.ok(linux.problems.some((m) => /lacks \d+ file\(s\) of the checkout: src\/server\//.test(m)));
});

test('anything else at the top of app.asar fails', (t) => {
  const r = check(fakeDist(t, 'linux', (p) => ({ ...p, files: [...p.files, 'tests/x.test.js', 'bin/xray'] })), 'linux');
  assert.ok(r.problems.some((m) => /carries bin, tests at its top/.test(m)), r.problems.join('\n'));
});

test('resources/bin: the four Windows files on Windows, exactly; nothing at all on macOS and Linux', (t) => {
  const lacking = check(fakeDist(t, 'win', (p) => ({ ...p, bin: p.bin.filter((n) => n !== 'wintun.dll') })), 'win');
  assert.ok(lacking.problems.some((m) => /resources\/bin lacks wintun\.dll/.test(m)));
  const extra = check(fakeDist(t, 'win', (p) => ({ ...p, bin: [...p.bin, 'xray_no_window.ps1', 'xray.exe'] })), 'win');
  assert.ok(extra.problems.some((m) => /resources\/bin carries xray\.exe, xray_no_window\.ps1/.test(m)), extra.problems.join('\n'));
  for (const platform of ['mac', 'linux']) {
    const r = check(fakeDist(t, platform, (p) => ({ ...p, bin: ['tun2socks.exe', 'wintun.dll'] })), platform);
    assert.ok(r.problems.some((m) => /resources\/bin is there \(tun2socks\.exe, wintun\.dll\)/.test(m)), platform);
  }
});

test('the Windows binaries in the package are the pinned bytes, and only those (plan 07 B14)', (t) => {
  const dist = fakeDist(t, 'win');
  fs.writeFileSync(path.join(dist, 'win-unpacked', 'resources', 'bin', 'tun2socks.exe'), 'another build of tun2socks');
  const r = check(dist, 'win');
  assert.equal(r.problems.length, 1, r.problems.join('\n'));
  assert.ok(r.problems[0].endsWith(`resources/bin/tun2socks.exe has SHA-256 ${sha('another build of tun2socks')}, not the pinned ${FAKE_PINS['tun2socks.exe'].sha256}`), r.problems[0]);
  // by default the pins are the ones scripts/fetch-win-tun.js fetches against
  const real = C.checkPackage({ dist: fakeDist(t, 'win'), platform: 'win', repo: ROOT, secondReader: noSecondReader });
  assert.equal(real.problems.length, 2, 'fake bytes are not the pinned ones');
  assert.ok(real.problems.some((m) => m.endsWith('not the pinned a1f8ac84852ed9a9c7a50949cd0290b6f1594e118bf053416b9b55b7cd7ae414')), real.problems.join('\n'));
  assert.ok(real.problems.some((m) => m.endsWith('not the pinned e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce')), real.problems.join('\n'));
});

test('locale packs: no English is a failure; no Persian, or packs left over, a warning', (t) => {
  for (const platform of ['win', 'mac']) {
    const noEn = check(fakeDist(t, platform, (p) => ({ ...p, locales: ['fa', 'de'] })), platform);
    assert.ok(noEn.problems.some((m) => /no English locale pack/.test(m)), platform);
    const noFa = check(fakeDist(t, platform, (p) => ({ ...p, locales: p.locales.filter((l) => l !== 'fa') })), platform);
    assert.deepEqual(noFa.problems, []);
    assert.ok(noFa.warnings.some((w) => /no Persian locale pack/.test(w)));
    const all = check(fakeDist(t, platform, (p) => ({ ...p, locales: [...p.locales, 'de', 'ja', 'zh-CN'] })), platform);
    assert.deepEqual(all.problems, []);
    assert.ok(all.warnings.some((w) => /3 locale packs beyond English and Persian are left/.test(w)));
  }
});

test('no installer or no unpacked app is a failure', (t) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-pkg-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  const r = check(dist, 'win');
  assert.ok(r.problems.some((m) => /no win installer/.test(m)));
  assert.ok(r.problems.some((m) => /no unpacked win app/.test(m)));
  assert.throws(() => check(dist, 'android'), /platform must be one of/);
});

test('the command: annotations, and exit 1 on a problem', (t) => {
  const good = fakeDist(t, 'linux');
  const run = (dist) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-desktop-package.js'), dist, 'linux', ROOT], {
    encoding: 'utf8', env: Object.assign({}, process.env, { GITHUB_STEP_SUMMARY: '' })
  });
  const ok = run(good);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^::notice title=linux package::/m);
  assert.doesNotMatch(ok.stdout, /::error/);
  const bad = fakeDist(t, 'linux', (p) => ({ ...p, bin: ['tun2socks.exe'] }));
  const no = run(bad);
  assert.equal(no.status, 1);
  assert.match(no.stdout, /^::error title=linux package::.*resources\/bin is there/m);
});
