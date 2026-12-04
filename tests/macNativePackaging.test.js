'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const afterPack = require('../scripts/build-mac-native');
const { verify } = require('../scripts/verify-mac-native');

test('native packaging leaves non-Mac builders alone', async () => {
  await afterPack({ electronPlatformName: 'win32' });
  await afterPack({ electronPlatformName: 'linux' });
});

/**
 * The Swift daemon needs macOS 13, but the APP does not: Electron 31 runs on
 * 10.15+ and so does the compatibility backend. Setting LSMinimumSystemVersion
 * on the bundle would refuse to launch at all for everyone below 13 — the
 * version floor belongs to NativeMacTun.isAvailable(), not to the installer.
 */
test('the bundle does not raise the minimum macOS for the compatibility backend', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.build.mac.minimumSystemVersion, undefined);
});

test('app signing preserves the pinned native binaries and signs the containing app', () => {
  const app = path.resolve('IRNetFree.app');
  const options = afterPack.signingOptions({ app, ignore: (file) => file.endsWith('.kext'), optionsForFile: () => ({ entitlements: 'test.plist' }) });
  assert.equal(options.identity, '-');
  assert.equal(options.ignore(path.join(app, 'Contents/MacOS/IRNetFreeNative')), true);
  assert.equal(options.ignore(path.join(app, 'Contents/MacOS/IRNetFreeTunnelService')), true);
  assert.equal(options.ignore(path.join(app, 'Contents/Resources/native/sing-box')), true);
  assert.equal(options.ignore(path.join(app, 'Contents/MacOS/IRNetFreeNative-other')), false);
  assert.equal(options.ignore(app), false);
  assert.equal(options.ignore(path.join(app, 'Contents/Frameworks/Electron Framework.framework')), false);
  assert.equal(options.optionsForFile(app).entitlements, 'test.plist');
  assert.equal(options.optionsForFile(app).hardenedRuntime, false);
});

/**
 * build.electronLanguages leaves Chromium's locale packs in the Electron
 * framework on macOS (electron-builder 24 trims Contents/Resources only), so
 * afterPack trims them itself, before the signer re-signs the framework.
 */
test('afterPack keeps English and Persian of the Electron framework\'s locale packs, and nothing else goes', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'irnetfree-locales-'));
  try {
    const res = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources');
    for (const l of ['en', 'en_GB', 'fa', 'de', 'pt_BR', 'zh_TW', 'Base']) {
      fs.mkdirSync(path.join(res, `${l}.lproj`), { recursive: true });
      fs.writeFileSync(path.join(res, `${l}.lproj`, 'locale.pak'), l);
    }
    fs.writeFileSync(path.join(res, 'Info.plist'), 'plist');
    fs.writeFileSync(path.join(res, 'resources.pak'), 'pak');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const gone = afterPack.trimLocales(app, pkg.build.electronLanguages);
    assert.deepEqual(gone.sort(), ['de', 'en_GB', 'pt_BR', 'zh_TW']);
    assert.deepEqual(fs.readdirSync(res).sort(), ['Base.lproj', 'Info.plist', 'en.lproj', 'fa.lproj', 'resources.pak']);
    assert.deepEqual(afterPack.trimLocales(app, undefined), [], 'no electronLanguages: every pack stays');
    assert.deepEqual(afterPack.trimLocales(path.join(app, 'missing.app'), ['en']), [], 'no framework: nothing to do');
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
  // trimmed before the native build and its signing, never after
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-mac-native.js'), 'utf8');
  const body = src.slice(src.indexOf('async function afterPack('));
  assert.ok(body.indexOf('trimLocales(app') > 0 && body.indexOf('trimLocales(app') < body.indexOf('await buildNative('));
});

test('native packaging rejects unsupported build hosts', { skip: process.platform === 'darwin' }, async () => {
  await assert.rejects(afterPack.buildNative('unused.app', 'arm64'), /requires a Mac/);
});

test('package verification rejects core or bridge changed after hash pinning', { skip: process.platform === 'darwin' }, () => {
  // Pure verification on non-Mac hosts; Mac CI verifies actual Mach-O signatures.
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'irnetfree-package-test-'));
  const contents = path.join(app, 'Contents');
  try {
    const manifest = { architecture: 'arm64' };
    for (const [relative, key] of [
      ['MacOS/IRNetFreeNative', 'bridgeSHA256'],
      ['MacOS/IRNetFreeTunnelService', 'daemonSHA256'],
      ['Resources/native/sing-box', 'singBoxSHA256'],
    ]) {
      const file = path.join(contents, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, relative);
      manifest[key] = crypto.createHash('sha256').update(relative).digest('hex');
    }
    const plist = path.join(contents, 'Library/LaunchDaemons/com.irnetfree.client.tunnel.plist');
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '../native/macos/com.irnetfree.client.tunnel.plist'), plist);
    fs.writeFileSync(path.join(contents, 'Resources/native/build-manifest.json'), JSON.stringify(manifest));
    assert.equal(verify(app, 'arm64').architecture, 'arm64');
    assert.throws(() => verify(app, 'x64'), /architecture/);
    fs.appendFileSync(path.join(contents, 'Resources/native/sing-box'), 'modified');
    assert.throws(() => verify(app), /changed after pinning.*sing-box/);
    fs.writeFileSync(path.join(contents, 'Resources/native/sing-box'), 'Resources/native/sing-box');
    fs.appendFileSync(path.join(contents, 'MacOS/IRNetFreeNative'), 'modified');
    assert.throws(() => verify(app), /changed after pinning.*IRNetFreeNative/);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
