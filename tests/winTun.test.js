'use strict';
/**
 * The Windows TUN binaries, fetched at build time against pinned SHA-256s
 * (scripts/fetch-win-tun.js; plan 07 of the 2026-12-03 audit, B14; OQ-26).
 *
 * bin/tun2socks.exe and bin/wintun.dll are no longer committed. electron-builder
 * fetches them before it packs a Windows build, and nothing but the pinned
 * bytes may reach resources/bin (scripts/check-desktop-package.js reads them
 * again in CI). No network here: the archives are zips written by this test,
 * and fetch is a stand-in.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const W = require('../scripts/fetch-win-tun');

const ROOT = path.join(__dirname, '..');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A zip of `entries` ([{ name, data, method: 0 stored | 8 deflated }]), as zip tools write one. */
function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const packed = e.method === 8 ? zlib.deflateRawSync(e.data) : e.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(e.method, 10);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(e.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(dir, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const EXE = Buffer.from('MZ a stand-in for tun2socks '.repeat(400));
const DLL = Buffer.from('MZ a stand-in for wintun '.repeat(300));
const T2S_ZIP = makeZip([{ name: 'README.md', data: Buffer.from('readme'), method: 8 }, { name: 'tun2socks-windows-amd64.exe', data: EXE, method: 8 }]);
const WINTUN_ZIP = makeZip([{ name: 'wintun/bin/arm64/wintun.dll', data: Buffer.from('another arch'), method: 0 }, { name: 'wintun/bin/amd64/wintun.dll', data: DLL, method: 0 }]);
const URLS = { t2s: 'https://example.test/t2s.zip', wintun: 'https://example.test/wintun.zip' };
const PINS = {
  'tun2socks.exe': { url: URLS.t2s, archiveSha256: sha(T2S_ZIP), entry: 'tun2socks-windows-amd64.exe', size: EXE.length, sha256: sha(EXE) },
  'wintun.dll': { url: URLS.wintun, archiveSha256: sha(WINTUN_ZIP), entry: 'wintun/bin/amd64/wintun.dll', size: DLL.length, sha256: sha(DLL) }
};

/** A fetch that serves `files` (url → Buffer, or a number: that HTTP status) and counts its calls. */
function fakeFetch(files) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const body = files[url];
    if (typeof body === 'number') return { ok: false, status: body };
    if (!body) throw new Error('no route to ' + url);
    return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  return { fetchImpl, calls };
}

function tmpBin(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-wintun-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'bin');
}
const quiet = () => {};

test('readZipEntry takes one file out of a zip, stored or deflated, and nothing else', () => {
  assert.deepEqual(W.readZipEntry(T2S_ZIP, 'tun2socks-windows-amd64.exe'), EXE);
  assert.deepEqual(W.readZipEntry(WINTUN_ZIP, 'wintun/bin/amd64/wintun.dll'), DLL);
  assert.deepEqual(W.readZipEntry(WINTUN_ZIP, 'wintun/bin/arm64/wintun.dll'), Buffer.from('another arch'));
  assert.throws(() => W.readZipEntry(T2S_ZIP, 'tun2socks.exe'), /tun2socks\.exe is not in the archive/);
  assert.throws(() => W.readZipEntry(Buffer.from('<html>a mirror\'s error page</html>'), 'x'), /not a zip archive/);
});

test('ensure fetches each archive, checks it and the file in it, and writes the pinned bytes', async (t) => {
  const bin = tmpBin(t);
  const { fetchImpl, calls } = fakeFetch({ [URLS.t2s]: T2S_ZIP, [URLS.wintun]: WINTUN_ZIP });
  const done = await W.ensure(bin, { pins: PINS, fetchImpl, log: quiet });
  assert.deepEqual(done, [{ file: 'tun2socks.exe', fetched: true }, { file: 'wintun.dll', fetched: true }]);
  assert.deepEqual(fs.readFileSync(path.join(bin, 'tun2socks.exe')), EXE);
  assert.deepEqual(fs.readFileSync(path.join(bin, 'wintun.dll')), DLL);
  assert.deepEqual(fs.readdirSync(bin).sort(), ['tun2socks.exe', 'wintun.dll'], 'nothing else written: no .part left, no other entry');
  assert.deepEqual(calls, [URLS.t2s, URLS.wintun]);
  // a second build finds them in place and fetches nothing
  const again = fakeFetch({});
  assert.deepEqual(await W.ensure(bin, { pins: PINS, fetchImpl: again.fetchImpl, log: quiet }), [{ file: 'tun2socks.exe', fetched: false }, { file: 'wintun.dll', fetched: false }]);
  assert.deepEqual(again.calls, []);
  // a different file in bin/ is replaced by the pinned one
  fs.writeFileSync(path.join(bin, 'wintun.dll'), 'some other wintun');
  const third = fakeFetch({ [URLS.wintun]: WINTUN_ZIP });
  await W.ensure(bin, { pins: PINS, fetchImpl: third.fetchImpl, log: quiet });
  assert.deepEqual(third.calls, [URLS.wintun]);
  assert.deepEqual(fs.readFileSync(path.join(bin, 'wintun.dll')), DLL);
});

test('a replaced archive, or a different file in the pinned one, fails the build and writes nothing', async (t) => {
  const replaced = makeZip([{ name: 'tun2socks-windows-amd64.exe', data: Buffer.from('MZ something else'), method: 8 }]);
  const bin = tmpBin(t);
  await assert.rejects(W.ensure(bin, { pins: PINS, fetchImpl: fakeFetch({ [URLS.t2s]: replaced }).fetchImpl, log: quiet }),
    new RegExp(`SHA-256 ${sha(replaced)}, pinned ${PINS['tun2socks.exe'].archiveSha256}: not the archive this build was pinned to`));
  assert.deepEqual(fs.readdirSync(bin), []);
  // the archive's hash pinned to the replaced one, the file's to the real one: the file is read, and refused
  const pins = { 'tun2socks.exe': { ...PINS['tun2socks.exe'], archiveSha256: sha(replaced) } };
  await assert.rejects(W.ensure(bin, { pins, fetchImpl: fakeFetch({ [URLS.t2s]: replaced }).fetchImpl, log: quiet }),
    /tun2socks-windows-amd64\.exe in https:\/\/example\.test\/t2s\.zip: 17 bytes, SHA-256 [0-9a-f]{64}; pinned \d+ bytes/);
  assert.deepEqual(fs.readdirSync(bin), []);
});

test('a download that keeps failing is tried three times, then fails the build', async (t) => {
  const { fetchImpl, calls } = fakeFetch({ [URLS.t2s]: 503 });
  await assert.rejects(W.ensure(tmpBin(t), { pins: { 'tun2socks.exe': PINS['tun2socks.exe'] }, fetchImpl, log: quiet }), /could not download https:\/\/example\.test\/t2s\.zip: HTTP 503/);
  assert.equal(calls.length, 3);
});

test('electron-builder runs it before packing Windows only', async (t) => {
  const project = path.dirname(tmpBin(t));
  for (const electronPlatformName of ['darwin', 'linux']) {
    await W({ electronPlatformName, packager: { projectDir: project } });
    assert.equal(fs.existsSync(path.join(project, 'bin')), false, `${electronPlatformName}: nothing fetched, nothing written`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build.beforePack, 'scripts/fetch-win-tun.js');
  assert.equal(pkg.scripts['fetch-win-tun'], 'node scripts/fetch-win-tun.js', 'for a Windows checkout run with npm start');
  const filter = pkg.build.win.extraResources[0].filter;
  assert.ok(filter.includes('tun2socks.exe') && filter.includes('wintun.dll'), 'and the Windows package still carries both');
});

test('the pins: upstream\'s own archives, and the bytes the repository carried until v1.48.0', () => {
  const t2s = W.PINS['tun2socks.exe'];
  assert.equal(t2s.url, 'https://github.com/xjasonlyu/tun2socks/releases/download/v2.6.0/tun2socks-windows-amd64.zip');
  assert.equal(t2s.entry, 'tun2socks-windows-amd64.exe');
  // git cat-file -p 53000c2:bin/tun2socks.exe | sha256sum
  assert.equal(t2s.sha256, 'a1f8ac84852ed9a9c7a50949cd0290b6f1594e118bf053416b9b55b7cd7ae414');
  assert.equal(t2s.size, 10568192);
  const wintun = W.PINS['wintun.dll'];
  // the archive the app's own downloader fetches
  const downloader = fs.readFileSync(path.join(ROOT, 'src', 'main', 'downloader.js'), 'utf8');
  assert.ok(downloader.includes(`const WINTUN_URL = '${wintun.url}';`));
  assert.equal(wintun.entry, 'wintun/bin/amd64/wintun.dll');
  assert.equal(wintun.sha256, 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce');
  assert.equal(wintun.size, 427552);
  for (const pin of Object.values(W.PINS)) {
    assert.match(pin.url, /^https:\/\//);
    assert.match(pin.archiveSha256, /^[0-9a-f]{64}$/);
    assert.ok(Object.isFrozen(pin));
  }
});

test('the two binaries are ignored by git, their licences are not', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').replace(/\r\n/g, '\n').split('\n');
  for (const f of ['bin/tun2socks.exe', 'bin/wintun.dll', 'bin/*.part']) assert.ok(ignore.includes(f), f);
  assert.ok(!ignore.some((l) => /LICENSE-(tun2socks|wintun)/.test(l) && !l.startsWith('#')));
  for (const f of ['LICENSE-tun2socks.txt', 'LICENSE-wintun.txt']) assert.ok(fs.existsSync(path.join(ROOT, 'bin', f)), f);
});
