'use strict';
/**
 * The Windows package's TUN binaries, fetched at build time and checked against
 * pinned SHA-256s (plan 07 of the 2026-12-03 audit, B14; OQ-26, answered
 * 2026-12-04), as scripts/build-mac-native.js fetches sing-box for macOS.
 *
 * Until v1.48.0 bin/tun2socks.exe and bin/wintun.dll were committed: 11.0 of
 * the 25.8 MB a checkout weighed, and a full clone took many minutes on the
 * owner's connection. They are no longer tracked. electron-builder runs this
 * before it packs (package.json build.beforePack), so `npm run dist:win` and
 * the release's Windows build put them into resources/bin as before; on any
 * other platform it does nothing. `npm run fetch-win-tun` fetches them for a
 * Windows checkout run with `npm start`.
 *
 * Each file is pinned twice: the archive upstream publishes, and the file
 * taken out of it. The files are byte for byte the ones the repository carried
 * (`git cat-file -p <commit>:bin/tun2socks.exe | sha256sum`), read on
 * 2026-12-04 from these very archives. A replaced archive or a different file
 * fails the build; nothing is ever run here. Only the one entry is read out of
 * each zip, by its central directory: no extraction tool, no other file written.
 *
 *   node scripts/fetch-win-tun.js [bin-dir]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const PINS = Object.freeze({
  'tun2socks.exe': Object.freeze({
    // xjasonlyu/tun2socks v2.6.0 (built from 4127937e, go1.23.1, GOAMD64=v1)
    url: 'https://github.com/xjasonlyu/tun2socks/releases/download/v2.6.0/tun2socks-windows-amd64.zip',
    archiveSha256: '1429e2e3b1ea09052da2c65e5005538b5730d63da37e304f4ad6fd2698a66695',
    entry: 'tun2socks-windows-amd64.exe',
    size: 10568192,
    sha256: 'a1f8ac84852ed9a9c7a50949cd0290b6f1594e118bf053416b9b55b7cd7ae414'
  }),
  'wintun.dll': Object.freeze({
    // WireGuard's Wintun 0.14.1, amd64 (the same archive src/main/downloader.js fetches)
    url: 'https://www.wintun.net/builds/wintun-0.14.1.zip',
    archiveSha256: '07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51',
    entry: 'wintun/bin/amd64/wintun.dll',
    size: 427552,
    sha256: 'e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce'
  })
});

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** One file out of a zip archive in memory, by its central directory entry. */
function readZipEntry(zip, name) {
  const EOCD = 0x06054b50;
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD) { end = i; break; }
  }
  if (end < 0) throw new Error('not a zip archive (no end of central directory)');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip\'s central directory is damaged');
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const entry = zip.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;
    if (entry !== name) continue;
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new Error(`${name}: a zip64 entry, which this reader does not read`);
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name}: no local header where the directory says`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    let out;
    if (method === 0) out = Buffer.from(data);
    else if (method === 8) out = zlib.inflateRawSync(data);
    else throw new Error(`${name}: compression method ${method}, which this reader does not read`);
    if (out.length !== size) throw new Error(`${name}: ${out.length} bytes unpacked, the directory says ${size}`);
    return out;
  }
  throw new Error(`${name} is not in the archive`);
}

/** The archive's bytes; three tries, three minutes each. */
async function download(url, { fetchImpl = globalThis.fetch, tries = 3 } = {}) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`could not download ${url}: ${last && last.message}`);
}

/**
 * Puts every pinned file into `binDir`. A file already there with the pinned
 * bytes is kept; any other is replaced. Throws, writing nothing, when an archive
 * or a file is not the pinned one.
 */
async function ensure(binDir, { pins = PINS, fetchImpl, log = console.log } = {}) {
  fs.mkdirSync(binDir, { recursive: true });
  const done = [];
  for (const [file, pin] of Object.entries(pins)) {
    const dest = path.join(binDir, file);
    if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === pin.sha256) {
      log(`${file}: already there, the pinned bytes`);
      done.push({ file, fetched: false });
      continue;
    }
    log(`${file}: fetching ${pin.url}`);
    const archive = await download(pin.url, { fetchImpl });
    const got = sha256(archive);
    if (got !== pin.archiveSha256) throw new Error(`${pin.url}: SHA-256 ${got}, pinned ${pin.archiveSha256}: not the archive this build was pinned to`);
    const bytes = readZipEntry(archive, pin.entry);
    const fileSha = sha256(bytes);
    if (bytes.length !== pin.size || fileSha !== pin.sha256) {
      throw new Error(`${pin.entry} in ${pin.url}: ${bytes.length} bytes, SHA-256 ${fileSha}; pinned ${pin.size} bytes, ${pin.sha256}`);
    }
    const tmp = dest + '.part';
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, dest);
    log(`${file}: ${bytes.length} bytes, SHA-256 ${fileSha} (pinned)`);
    done.push({ file, fetched: true });
  }
  return done;
}

/** electron-builder beforePack: the Windows package only. */
async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  await ensure(path.join(context.packager.projectDir, 'bin'));
}

module.exports = beforePack;
module.exports.PINS = PINS;
module.exports.ensure = ensure;
module.exports.readZipEntry = readZipEntry;
module.exports.download = download;

if (require.main === module) {
  ensure(path.resolve(process.argv[2] || path.join(__dirname, '..', 'bin'))).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
