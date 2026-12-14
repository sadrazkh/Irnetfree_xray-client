'use strict';
/**
 * Downloads the Xray-core release this version of the app was tested with
 * (SUGGESTED in src/main/coreVersions.js — the app's own choice,
 * Downloader.defaultRelease: never a newer release, D-048) into ./bin for the
 * current OS/arch. Run with: npm run get-xray
 *
 * No external deps — uses Node's https + the built-in zip extraction via PowerShell
 * (Windows) or `unzip` (mac/linux).
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { Downloader } = require('../src/main/downloader');

const BIN_DIR = path.join(__dirname, '..', 'bin');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'xray-client-downloader' } }, (res) => {
      if (res.statusCode >= 300 && res.headers.location) {
        return resolve(getJSON(res.headers.location));
      }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const req = (u) => https.get(u, { headers: { 'User-Agent': 'xray-client-downloader' } }, (res) => {
      if (res.statusCode >= 300 && res.headers.location) { req(res.headers.location); return; }
      if (res.statusCode !== 200) { reject(new Error('HTTP ' + res.statusCode)); return; }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(dest)));
    }).on('error', reject);
    req(url);
  });
}

/**
 * The release asset for this machine: the app's own map (Downloader.xrayAssetName),
 * so a 32-bit ARM server gets Xray-linux-arm32-v7a.zip. This script had its own
 * two-way map, and install.sh (which accepts armv7l) installed the x86-64 core
 * on such a server (KI-067; plan 07 of the 2026-12-03 audit, B6).
 */
function assetName(plat = os.platform(), arch = os.arch()) {
  return Downloader.prototype.xrayAssetName(plat, arch);
}

function unzip(zipPath, destDir) {
  if (os.platform() === 'win32') {
    execFileSync('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -Path '${zipPath}' -DestinationPath '${destDir}' -Force`], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-o', zipPath, '-d', destDir], { stdio: 'inherit' });
    const exe = path.join(destDir, 'xray');
    if (fs.existsSync(exe)) fs.chmodSync(exe, 0o755);
  }
}

async function main() {
  try {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    console.log('Fetching Xray-core release info…');
    // the release the app itself would install: the suggested one, asked by its tag
    const rel = await new Downloader({ destDir: BIN_DIR, fetchJSON: getJSON, onLog: (line) => console.log(line) }).defaultRelease('xray');
    const want = assetName();
    const asset = (rel.assets || []).find(a => a.name === want);
    if (!asset) {
      console.error('Could not find asset', want, 'in release', rel.tag_name);
      console.error('Available:', (rel.assets || []).map(a => a.name).join(', '));
      process.exit(1);
    }
    console.log(`Downloading ${asset.name} (${rel.tag_name})…`);
    const zipPath = path.join(BIN_DIR, asset.name);
    await download(asset.browser_download_url, zipPath);
    console.log('Extracting…');
    unzip(zipPath, BIN_DIR);
    fs.unlinkSync(zipPath);
    const exe = path.join(BIN_DIR, os.platform() === 'win32' ? 'xray.exe' : 'xray');
    console.log(fs.existsSync(exe) ? '✓ Xray ready: ' + exe : '⚠ Extracted but xray binary not found in ' + BIN_DIR);

    console.log('\nFor TUN mode (system-wide tunnel) you also need, in the bin/ folder:');
    console.log('  • tun2socks(.exe)  https://github.com/xjasonlyu/tun2socks/releases');
    console.log('  • wintun.dll (Windows only)  https://www.wintun.net/  (place next to tun2socks.exe)');
  } catch (e) {
    console.error('Failed:', e.message);
    console.error('You can manually download from https://github.com/XTLS/Xray-core/releases and place xray(.exe) in', BIN_DIR);
    process.exit(1);
  }
}

// run as a script (npm run get-xray, install.sh); required by a test, it only lends assetName
if (require.main === module) main();

module.exports = { assetName };
