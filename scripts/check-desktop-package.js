'use strict';
/**
 * What a desktop package carries, read out of electron-builder's output before
 * anything is uploaded (plan 07 of the 2026-12-03 audit: B4, B15, B16a).
 *
 *   node scripts/check-desktop-package.js <distDir> <win|mac|linux> [repoDir]
 *
 * Fails (exit 1, an `::error::` annotation each) when a package:
 *   - lacks a file of the checkout's src/ or assets/ (the app's code: the
 *     routing builders, src/main/host/*, the renderer, the icons), or
 *     package.json — a packaging filter must never drop what the app loads;
 *   - carries src/server/ on Windows or macOS (the router's and the headless
 *     service's code: no desktop file requires it), or anything at the top of
 *     app.asar other than src/, assets/, package.json and node_modules/;
 *   - on Windows: lacks tun2socks.exe, wintun.dll or their licences in
 *     resources/bin, carries anything else there, or carries a tun2socks.exe
 *     or wintun.dll that is not the pinned one (scripts/fetch-win-tun.js);
 *   - on macOS or Linux: carries resources/bin at all (until v1.48.0 every such
 *     package carried the 11 MB of Windows TUN binaries);
 *   - keeps no English locale pack (Chromium's own strings).
 * Warns when a Persian locale pack is gone or when more locale packs than
 * English and Persian are left (build.electronLanguages did not take).
 * Always says, as a notice, what each installer and the app weigh.
 *
 * app.asar is read here without @electron/asar (the format is a Chromium
 * pickle holding a JSON header); when that package can be found next to the
 * checkout, as in CI after `npm ci`, both readers must list the same files.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PINS: WIN_PINS } = require('./fetch-win-tun');

const PLATFORMS = ['win', 'mac', 'linux'];
const INSTALLERS = { win: /\.exe$/i, mac: /\.(dmg|zip)$/i, linux: /\.(AppImage|deb)$/i };
const ASAR_TOP = new Set(['src', 'assets', 'package.json', 'node_modules']);
const WIN_BIN = ['LICENSE-tun2socks.txt', 'LICENSE-wintun.txt', 'tun2socks.exe', 'wintun.dll'];
const ENGLISH = ['en-US', 'en', 'en_US', 'en-GB', 'en_GB'];

/**
 * The files of an asar archive, from its header: [{ path, size }] with POSIX
 * paths relative to the archive's root. Layout (@electron/asar disk.js): a
 * pickle of one uint32, the header pickle's size; then the header pickle,
 * whose payload is one string — the JSON tree ({ files: { name: node } },
 * a node being a directory { files }, a link { link } or a file { size }).
 */
function asarFiles(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    if (fs.readSync(fd, head, 0, 16, 0) !== 16) throw new Error(`${file}: too short to be an asar archive`);
    const headerSize = head.readUInt32LE(4);
    const length = head.readUInt32LE(12);
    if (head.readUInt32LE(0) !== 4 || length + 8 > headerSize) throw new Error(`${file}: no asar header`);
    const json = Buffer.alloc(length);
    if (fs.readSync(fd, json, 0, length, 16) !== length) throw new Error(`${file}: the asar header is cut short`);
    const out = [];
    (function walk(node, at) {
      for (const [name, child] of Object.entries(node.files || {})) {
        const p = at ? `${at}/${name}` : name;
        if (child && child.files) walk(child, p);
        else out.push({ path: p, size: child && typeof child.size === 'number' ? child.size : 0 });
      }
    })(JSON.parse(json.toString('utf8')), '');
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** Every file under `dir`, POSIX paths relative to `base`. */
function walkFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(abs, base));
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

/** Bytes under `p` (a file or a directory, symlinks not followed). */
function bytesOf(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return 0; }
  if (st.isSymbolicLink()) return 0;
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const name of fs.readdirSync(p)) n += bytesOf(path.join(p, name));
  return n;
}

/** What app.asar must hold: the checkout's src/ and assets/ (no source maps) and package.json. */
function expectedAppFiles(repo, platform) {
  const want = [];
  for (const top of ['src', 'assets']) {
    for (const f of walkFiles(path.join(repo, top))) {
      const p = `${top}/${f}`;
      if (/\.map$/.test(p)) continue;
      if (platform !== 'linux' && p.startsWith('src/server/')) continue;
      want.push(p);
    }
  }
  want.push('package.json');
  return want;
}

/** The unpacked apps electron-builder left in `dist` for `platform`: [{ label, root, resources, localeDirs, ext }]. */
function unpackedApps(dist, platform) {
  if (platform === 'mac') {
    const apps = [];
    for (const d of fs.existsSync(dist) ? fs.readdirSync(dist) : []) {
      const app = path.join(dist, d, 'IRNetFree.app');
      if (!fs.existsSync(app)) continue;
      const res = path.join(app, 'Contents', 'Resources');
      apps.push({
        label: d, root: app, resources: res, ext: '.lproj',
        localeDirs: [res, path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources')]
      });
    }
    return apps;
  }
  const root = path.join(dist, `${platform}-unpacked`);
  if (!fs.existsSync(root)) return [];
  return [{ label: `${platform}-unpacked`, root, resources: path.join(root, 'resources'), ext: '.pak', localeDirs: [path.join(root, 'locales')] }];
}

/** A second reading of the archive by @electron/asar, when the checkout has it installed; else null. */
function electronAsarList(repo, asar) {
  let mod;
  try { mod = require(require.resolve('@electron/asar', { paths: [repo] })); } catch { return null; }
  return mod.listPackage(asar, { isPack: false }).map((p) => p.split(path.sep).join('/').replace(/^\//, ''));
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

/**
 * Reads the package(s) for `platform` in `dist` against the checkout at `repo`.
 * → { problems: [string], warnings: [string], notes: [string] }
 */
function checkPackage({ dist, platform, repo = process.cwd(), secondReader = electronAsarList, winPins = WIN_PINS }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`platform must be one of ${PLATFORMS.join(', ')}, not ${platform}`);
  const problems = [];
  const warnings = [];
  const notes = [];
  const installers = (fs.existsSync(dist) ? fs.readdirSync(dist) : []).filter((f) => INSTALLERS[platform].test(f)).sort();
  if (!installers.length) problems.push(`no ${platform} installer in ${dist}`);
  for (const f of installers) notes.push(`${f}: ${fs.statSync(path.join(dist, f)).size} bytes (${mb(fs.statSync(path.join(dist, f)).size)})`);
  const apps = unpackedApps(dist, platform);
  if (!apps.length) problems.push(`no unpacked ${platform} app in ${dist}`);
  const want = expectedAppFiles(repo, platform);
  for (const app of apps) {
    const tag = `${app.label}:`;
    // app.asar: the app's own files
    const asar = path.join(app.resources, 'app.asar');
    if (!fs.existsSync(asar)) { problems.push(`${tag} no resources/app.asar`); continue; }
    const files = asarFiles(asar);
    const have = new Set(files.map((f) => f.path));
    const missing = want.filter((p) => !have.has(p));
    if (missing.length) problems.push(`${tag} app.asar lacks ${missing.length} file(s) of the checkout: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', …' : ''}`);
    const server = files.filter((f) => f.path.startsWith('src/server/'));
    if (platform !== 'linux' && server.length) problems.push(`${tag} app.asar carries src/server (${server.length} files): the router's and the headless service's code, which no desktop file requires`);
    const tops = [...new Set(files.map((f) => f.path.split('/')[0]))].filter((t) => !ASAR_TOP.has(t)).sort();
    if (tops.length) problems.push(`${tag} app.asar carries ${tops.join(', ')} at its top: only src/, assets/ and package.json belong there`);
    const other = secondReader(repo, asar);
    if (other) {
      const theirs = new Set(other);
      const unseen = files.filter((f) => !theirs.has(f.path)).map((f) => f.path);
      if (unseen.length) problems.push(`${tag} this script and @electron/asar read app.asar differently: ${unseen.slice(0, 10).join(', ')}`);
    }
    // resources/bin: the Windows TUN binaries, on Windows only
    const binDir = path.join(app.resources, 'bin');
    const bin = fs.existsSync(binDir) ? fs.readdirSync(binDir).sort() : null;
    if (platform === 'win') {
      const lacks = WIN_BIN.filter((n) => !(bin || []).includes(n));
      if (lacks.length) problems.push(`${tag} resources/bin lacks ${lacks.join(', ')}`);
      const extra = (bin || []).filter((n) => !WIN_BIN.includes(n));
      if (extra.length) problems.push(`${tag} resources/bin carries ${extra.join(', ')}: only ${WIN_BIN.join(', ')} belong there`);
      // the bytes fetched at build time (plan 07 B14): the pinned ones, nothing else
      for (const [name, pin] of Object.entries(winPins)) {
        if (!(bin || []).includes(name)) continue;
        const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(binDir, name))).digest('hex');
        if (got !== pin.sha256) problems.push(`${tag} resources/bin/${name} has SHA-256 ${got}, not the pinned ${pin.sha256}`);
      }
    } else if (bin) {
      problems.push(`${tag} resources/bin is there (${bin.join(', ') || 'empty'}): the Windows TUN binaries ship in the Windows package only`);
    }
    // the locale packs Chromium's own strings come from
    const locales = [];
    for (const d of app.localeDirs) {
      for (const n of fs.existsSync(d) ? fs.readdirSync(d) : []) if (n.endsWith(app.ext)) locales.push({ dir: d, name: n.slice(0, -app.ext.length), bytes: bytesOf(path.join(d, n)) });
    }
    const names = [...new Set(locales.map((l) => l.name))].sort();
    if (!names.some((n) => ENGLISH.includes(n))) problems.push(`${tag} no English locale pack is left (${names.join(', ') || 'none'})`);
    if (!names.includes('fa')) warnings.push(`${tag} no Persian locale pack (fa): Chromium's own menus fall back to English`);
    const extra = names.filter((n) => n !== 'fa' && !ENGLISH.includes(n));
    if (extra.length) warnings.push(`${tag} ${extra.length} locale packs beyond English and Persian are left (build.electronLanguages did not take): ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? ', …' : ''}`);
    const asarBytes = fs.statSync(asar).size;
    notes.push(`${tag} ${mb(bytesOf(app.root))} unpacked; app.asar ${mb(asarBytes)} (${files.length} files${platform === 'linux' ? '' : ', no src/server'}); ` +
      `resources/bin ${bin ? `${bin.length} files, ${mb(bytesOf(binDir))}` : 'absent'}; ` +
      `locales ${names.length} (${names.join(', ')}), ${mb(locales.reduce((n, l) => n + l.bytes, 0))}`);
  }
  return { problems, warnings, notes };
}

function main(argv) {
  const [dist, platform, repo] = argv;
  if (!dist || !platform) {
    console.error('usage: node scripts/check-desktop-package.js <distDir> <win|mac|linux> [repoDir]');
    return 2;
  }
  const r = checkPackage({ dist: path.resolve(dist), platform, repo: path.resolve(repo || process.cwd()) });
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
  for (const n of r.notes) console.log(n);
  console.log(`::notice title=${platform} package::${esc(r.notes.join('\n'))}`);
  for (const w of r.warnings) console.log(`::warning title=${platform} package::${esc(w)}`);
  for (const p of r.problems) console.log(`::error title=${platform} package::${esc(p)}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [`### What the ${platform} package carries`, '', ...r.notes.map((n) => `- ${n}`), ...r.warnings.map((w) => `- ⚠ ${w}`), ...r.problems.map((p) => `- ✖ ${p}`), ''];
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n'); } catch {}
  }
  console.log(r.problems.length ? `${r.problems.length} problem(s)` : 'the package carries what it should');
  return r.problems.length ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { asarFiles, expectedAppFiles, unpackedApps, checkPackage, WIN_BIN, main };
