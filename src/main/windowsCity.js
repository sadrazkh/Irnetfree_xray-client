'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { brotliDecompress } = require('node:zlib');
const unpack = require('node:util').promisify(brotliDecompress);

const root = path.join(__dirname, '../../assets');
let catalog;
const archive = path.join(root, 'windows-city.bin');
function key(name) {
  return name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/ø/g, 'o').replace(/ł/g, 'l');
}
// An IP database may name the authority, not the city: "City of London", "Greater Manchester" (CityAtlas.kt).
const AUTHORITY = /^(?:the\s+)?(?:city\s+of|greater|central|inner)\s+(?=\S)/i;
function km(lat, lon, at) {
  const rad = Math.PI / 180;
  const a = Math.sin((at[0] - lat) * rad / 2);
  const b = Math.sin((at[1] - lon) * rad / 2);
  const h = a * a + Math.cos(lat * rad) * Math.cos(at[0] * rad) * b * b;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
/**
 * The picture for a checked address: the city by name, else the nearest city of the
 * same country to where the service places it, else (no town, or no place, in the
 * answer) the country's first city in the list — each under the name the service gave.
 * The general horizons are for a country with no city here. The phone does the same (CityAtlas.kt).
 */
function resolveCity(code, name, lat, lon) {
  if (!catalog) {
    const entries = require('../../assets/windows-city.json');
    const index = new Map();
    for (const item of entries) {
      if (!item.country) continue;
      for (const label of [item.name, item.fa, ...item.aliases]) index.set(item.country + '/' + key(label), item);
    }
    catalog = { index, cities: entries.filter(x => x.country), fallback: entries.filter(x => !x.country) };
  }
  const cc = typeof code === 'string' && /^[a-z]{2}$/i.test(code) ? code.toUpperCase() : '';
  const clean = typeof name === 'string' ? name.slice(0, 96).replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '';
  const location = cc + '/' + key(clean);
  const item = catalog.index.get(location) || catalog.index.get(cc + '/' + key(clean.replace(AUTHORITY, '')));
  if (item) return item;
  const named = /^(null|unknown|undefined|n\/?a)$/i.test(clean) ? '' : clean;
  const own = catalog.cities.filter(x => x.country === cc);
  if (own.length) {
    // With no town in the answer its place is the middle of the country, not where the IP is.
    const placed = named && Number.isFinite(lat) && Number.isFinite(lon);
    const city = placed ? own.reduce((a, b) => (km(lat, lon, b.at) < km(lat, lon, a.at) ? b : a)) : own[0];
    return { ...city, name: named, fa: '' };
  }
  let hash = 0;
  for (const c of location) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
  return { ...catalog.fallback[hash % catalog.fallback.length], country: cc, name: named };
}

// Only pre-rendered SVGs from the package can reach the image. Never build a
// path, SVG or HTML from provider text. Read one frame even on small routers.
let desktopBytes;
async function readFrame(offset, end) {
  // Electron's archive supports readFile directly. Avoid extracting it to disk.
  if (process.versions.electron) {
    if (!desktopBytes) desktopBytes = fs.promises.readFile(archive).catch(e => { desktopBytes = null; throw e; });
    return (await desktopBytes).subarray(offset, end);
  }
  const frame = Buffer.alloc(end - offset);
  const handle = await fs.promises.open(archive, 'r');
  try {
    let pos = 0;
    while (pos < frame.length) {
      const { bytesRead } = await handle.read(frame, pos, frame.length - pos, offset + pos);
      if (!bytesRead) throw new Error('Incomplete City archive');
      pos += bytesRead;
    }
  } finally { await handle.close(); }
  return frame;
}
async function cityArt(code, name, night, lat, lon) {
  const item = resolveCity(code, name, lat, lon);
  const i = night ? 1 : 0;
  const frame = await readFrame(item.offsets[i], item.offsets[i + 1]);
  const svg = await unpack(frame, { maxOutputLength: 512 * 1024 });
  return { country: item.country, name: item.name, fa: item.fa, image: 'data:image/svg+xml;base64,' + svg.toString('base64') };
}

// Electron uses device-independent pixels. Remember normal bounds separately
// from maximization. A monitor can disappear while the compact window is open.
function fit(bounds, area) {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  return { x, y, width, height };
}
function windowModes(win, screen) {
  let saved = null;
  return function setMini(enabled) {
    if (enabled === !!saved) return;
    if (enabled) {
      const normal = win.getNormalBounds();
      saved = { normal, maximized: win.isMaximized() };
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      if (saved.maximized) win.unmaximize();
      const bounds = fit({ x: normal.x + Math.round((normal.width - 380) / 2),
        y: normal.y + Math.round((normal.height - 609) / 2), width: 380, height: 609 }, area);
      win.setMinimumSize(Math.min(354, bounds.width), Math.min(480, bounds.height));
      win.setMaximizable(false);
      win.setBounds(bounds);
    } else {
      const area = screen.getDisplayMatching(saved.normal).workArea;
      win.setMaximizable(true);
      win.setMinimumSize(900, 600);
      win.setBounds(fit(saved.normal, area));
      if (saved.maximized) win.maximize();
      saved = null;
    }
  };
}

module.exports = { resolveCity, cityArt, windowModes };
