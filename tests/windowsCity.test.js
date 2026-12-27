'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cityArt, resolveCity, windowModes } = require('../src/main/windowsCity');
const catalog = require('../assets/windows-city.json');

test('City: every Android city and alias has a decodable day and night scene', async () => {
  const known = catalog.filter(c => c.country);
  assert.equal(known.length, 200);
  assert.equal(new Set(known.map(c => c.country)).size, 58);
  const pictures = new Set();
  for (const item of known) {
    for (const label of [item.name, item.fa, ...item.aliases]) {
      assert.equal(resolveCity(item.country.toLowerCase(), label), item);
    }
    for (const night of [false, true]) {
      const result = await cityArt(item.country, item.name, night);
      const svg = Buffer.from(result.image.split(',')[1], 'base64').toString();
      assert.match(svg, /^<svg .*<\/svg>$/);
      assert.doesNotMatch(svg, /<script|<foreignObject|href=|NaN/);
      pictures.add(require('node:crypto').createHash('sha256').update(svg).digest('hex'));
    }
  }
  assert.equal(pictures.size, 400);
});

test('City: the name an IP database gives for a part of a city, or for its authority, is that city', () => {
  for (const name of ['City of London', 'the City of London', 'CITY OF WESTMINSTER', 'Greater London', 'Central London', 'Inner London', 'Tower Hamlets', 'Camden Town']) {
    assert.equal(resolveCity('GB', name).name, 'London', name);
  }
  assert.equal(resolveCity('GB', 'Greater Manchester').name, 'Manchester');
  // the country still decides, an exact name goes first, and a name nobody knows stays as it was given
  assert.equal(resolveCity('CA', 'City of London').name, 'City of London');
  assert.equal(resolveCity('HK', 'Central').name, 'Hong Kong');
  assert.equal(resolveCity('US', 'City of Industry').name, 'City of Industry');
  assert.equal(resolveCity('GB', 'City of').name, 'City of');
});

test('City: the desktop knows every city by the names the phone does', () => {
  const kt = require('node:fs').readFileSync(require('node:path').join(__dirname, '../android/app/src/main/java/com/irnetfree/vpn/ui/city/CityAtlas.kt'), 'utf8');
  const rows = kt.split('"""')[1].trim().split(/\r?\n/).map((r) => { const [country, name, fa, , ...aliases] = r.split('|'); return { country, name, fa, aliases }; });
  assert.deepEqual(catalog.filter((c) => c.country).map(({ country, name, fa, aliases }) => ({ country, name, fa, aliases })), rows);
});

test('City: unknown locations are local, country-qualified and never part of the SVG', async () => {
  assert.notDeepEqual(resolveCity('US', 'Paris').offsets, resolveCity('FR', 'Paris').offsets);
  assert.equal(resolveCity('DE', 'MUNCHEN').name, 'Munich');
  assert.equal(resolveCity('IT', 'Milano').name, 'Milan');
  const odd = await cityArt('..', '../<script>bad</script>', true);
  assert.equal(odd.country, '');
  assert.doesNotMatch(Buffer.from(odd.image.split(',')[1], 'base64').toString(), /script/);
  assert.deepEqual((await cityArt('NL', 'Delft', true)).image, (await cityArt('nl', 'DELFT', true)).image);
});

test('Mini restores the last full window and never drifts on a redundant update', () => {
  const normal = { x: 100, y: 80, width: 1080, height: 720 };
  let bounds = normal, max = true, minim, canMax = true;
  let area = { x: 0, y: 0, width: 1600, height: 900 };
  const setMini = windowModes({
    getBounds: () => bounds, getNormalBounds: () => bounds, isMaximized: () => max,
    unmaximize() { max = false; }, maximize() { max = true; },
    setMinimumSize(w, h) { minim = [w, h]; }, setMaximizable(v) { canMax = v; }, setBounds(b) { bounds = b; }
  }, { getDisplayMatching: () => ({ workArea: area }) });
  setMini(true);
  assert.equal(max, false);
  assert.equal(canMax, false);
  assert.deepEqual(bounds, { x: 450, y: 136, width: 380, height: 609 });
  setMini(true);
  setMini(false);
  assert.deepEqual(bounds, normal);
  assert.deepEqual(minim, [900, 600]);
  assert.equal(max && canMax, true);
  setMini(true);
  area = { x: -1280, y: 0, width: 1280, height: 800 };
  setMini(false);
  assert.equal(bounds.x, -1080);
});
