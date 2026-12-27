'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cityArt, resolveCity, windowModes } = require('../src/main/windowsCity');
const catalog = require('../assets/windows-city.json');
const { IP_SERVICES } = require('../src/main/netutils');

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

test('City: a borough or a suburb gets the picture of the city it is at, under its own name', async () => {
  const london = resolveCity('GB', 'London');
  for (const [cc, name, lat, lon, city] of [
    ['GB', 'Tooting', 51.43, -0.17, 'London'], ['JP', 'Minato', 35.66, 139.75, 'Tokyo'], ['US', 'Brooklyn', 40.65, -73.95, 'New York'],
    ['FR', 'Aubervilliers', 48.92, 2.38, 'Paris'], ['TW', 'Banqiao', 25.01, 121.46, 'Taipei'], ['DE', 'Potsdam', 52.40, 13.06, 'Berlin'], ['AU', 'Parramatta', -33.81, 151.00, 'Sydney']
  ]) {
    const near = resolveCity(cc, name, lat, lon);
    assert.deepEqual(near.offsets, resolveCity(cc, city).offsets, name + ' is at ' + city);
    assert.equal(near.name, name);
    assert.equal(near.fa, '', 'not the other city\'s Persian name');
  }
  assert.equal((await cityArt('GB', 'Tooting', true, 51.43, -0.17)).image, (await cityArt('GB', 'London', true)).image);
  // the name goes first
  assert.equal(resolveCity('GB', 'London', 53.48, -2.24), london);
});

test('City: a town with no picture gets one of its own country, never a random one', async () => {
  const same = (args, city) => {
    const r = resolveCity(...args);
    assert.deepEqual(r.offsets, resolveCity(args[0], city).offsets, JSON.stringify(args) + ' is ' + city);
    assert.equal(r.country, args[0]);
    assert.equal(r.fa, '', 'not the other city\'s Persian name');
    return r;
  };
  // the nearest one, however far, and not one across the border (Basel is 6 km from Lörrach)
  for (const [cc, name, lat, lon, city] of [
    ['ES', 'Málaga', 36.72, -4.42, 'Seville'], ['ES', 'Zaragoza', 41.65, -0.89, 'Valencia'], ['ES', 'Las Palmas', 28.12, -15.43, 'Seville'], ['GB', 'Nottingham', 52.95, -1.15, 'Birmingham'],
    ['DE', 'Lörrach', 47.61, 7.66, 'Karlsruhe'], ['US', 'Paris', 33.66, -95.56, 'Dallas'], ['RU', 'Vladivostok', 43.12, 131.89, 'Moscow'], ['NZ', 'Dunedin', -45.87, 170.5, 'Auckland']
  ]) assert.equal(same([cc, name, lat, lon], city).name, name);
  // a town with no usable place, and an answer with no town (its place is the middle of the country): the country's first city
  for (const args of [['ES', 'Málaga'], ['ES', 'Málaga', null, null], ['ES', 'Málaga', '36.72', '-4.42'], ['ES', 'Málaga', NaN, 0], ['ES', 'Málaga', 0, Infinity]]) assert.equal(same(args, 'Madrid').name, 'Málaga');
  for (const args of [['US', '', 37.75, -97.82], ['US', 'unknown', 37.75, -97.82], ['US', 'N/A'], ['US', undefined], ['US', null, 37.75, -97.82]]) assert.equal(same(args, 'New York').name, '', 'the text names the country only');
  assert.equal((await cityArt('ES', 'Málaga', true, 36.72, -4.42)).image, (await cityArt('ES', 'Seville', true)).image);
  // a country with no city here, and no country: the general picture, the same one every time
  const general = catalog.filter((c) => !c.country).map((c) => String(c.offsets));
  for (const args of [['EG', 'Cairo', 30.04, 31.24], ['EG', 'Cairo'], ['EG', ''], ['XX', 'Málaga', 36.72, -4.42], ['', 'Málaga', 36.72, -4.42], [undefined, undefined, 51.5, -0.12]]) {
    assert.ok(general.includes(String(resolveCity(...args).offsets)), JSON.stringify(args));
    assert.deepEqual(resolveCity(...args), resolveCity(...args));
  }
});

test('City: every picture\'s place is on the map, and no two cities stand at one place', () => {
  const known = catalog.filter((c) => c.country);
  for (const c of known) assert.ok(c.at.length === 2 && Math.abs(c.at[0]) < 70 && Math.abs(c.at[1]) <= 180 && c.at.every(Number.isFinite), c.name);
  assert.equal(new Set(known.map((c) => String(c.at))).size, known.length);
  for (const c of known) assert.deepEqual(resolveCity(c.country, 'Somewhere', ...c.at).offsets, c.offsets, c.name + ' is nearest to itself');
});

test('City: the page asks for the picture with the place of the check, and again when only the place moved', async () => {
  const els = new Map(), asked = [];
  const el = (s) => { if (!els.has(s)) els.set(s, { textContent: '', title: '', hidden: false, classList: { toggle() {} } }); return els.get(s); };
  const ctx = require('node:vm').createContext({
    document: { body: { dataset: { uiMode: 'simple' } }, documentElement: { dataset: { theme: 'dark' } } }, $: el, $$: () => [], t: (k) => k, state: { connected: true, settings: {} },
    flagEmoji: (c) => '[' + c + ']', Intl, setTimeout, clearTimeout, queueMicrotask,
    window: { i18n: { lang: 'en' }, api: { cityArt: async (...args) => { asked.push(args); return cityArt(...args); } } }
  });
  require('node:vm').runInContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/renderer/windowsCity.js'), 'utf8') + '\nthis.city = windowCity;', ctx);
  const show = async (info) => { ctx.city.show(info); await new Promise((r) => setTimeout(r, 60)); };
  await show({ ip: '203.0.113.1', city: 'Tooting', country: 'United Kingdom', countryCode: 'GB', lat: 51.43, lon: -0.17 });
  assert.deepEqual(asked, [['GB', 'Tooting', true, 51.43, -0.17]]);
  assert.equal(el('#cityPicture').src, (await cityArt('GB', 'London', true)).image);
  assert.equal(el('#geoText').textContent, 'Tooting · United Kingdom', 'the text says what the service said');
  await show({ ip: '203.0.113.2', city: 'Tooting', country: 'United Kingdom', countryCode: 'GB', lat: 53.48, lon: -2.24 });
  assert.equal(asked.length, 2);
  assert.equal(el('#cityPicture').src, (await cityArt('GB', 'Manchester', true)).image);
  // the country alone: its first city's picture, and the text names no city
  await show({ ip: '203.0.113.3', city: '', country: 'Spain', countryCode: 'ES' });
  assert.equal(el('#cityPicture').src, (await cityArt('ES', 'Madrid', true)).image);
  assert.equal(el('#geoText').textContent, 'Spain');
});

test('IP check: every service hands its place on as two numbers, and none when it has none', () => {
  const by = Object.fromEntries(IP_SERVICES.map((s) => [s.host, s]));
  const geo = ({ lat, lon }) => [lat, lon];
  assert.deepEqual(geo(by['ip-api.com'].map({ status: 'success', query: '203.0.113.1', city: 'Tooting', lat: 51.43, lon: -0.17 })), [51.43, -0.17]);
  assert.deepEqual(geo(by['ipwho.is'].map({ success: true, ip: '203.0.113.1', latitude: 51.43, longitude: -0.17 })), [51.43, -0.17]);
  assert.deepEqual(geo(by['ipinfo.io'].map({ ip: '203.0.113.1', loc: '51.43,-0.17' })), [51.43, -0.17]);
  for (const [host, j] of [['ip-api.com', { lat: '51', lon: null }], ['ipwho.is', {}], ['ipinfo.io', {}], ['ipinfo.io', { loc: 'x,y' }], ['ipinfo.io', { loc: '51.4' }]]) {
    assert.equal('lat' in by[host].map(j), false, host + JSON.stringify(j));
  }
  // asked for by name, where the service sends only what is asked
  assert.match(by['ip-api.com'].path, /\blat,lon\b/);
  assert.match(by['ipwho.is'].path, /\blatitude,longitude\b/);
});

test('City: the desktop knows every city by the names and at the place the phone does', () => {
  const kt = require('node:fs').readFileSync(require('node:path').join(__dirname, '../android/app/src/main/java/com/irnetfree/vpn/ui/city/CityAtlas.kt'), 'utf8');
  const rows = kt.split('"""')[1].trim().split(/\r?\n/).map((r) => { const [country, name, fa, , at, ...aliases] = r.split('|'); return { country, name, fa, aliases, at: at.split(',').map(Number) }; });
  assert.deepEqual(catalog.filter((c) => c.country).map(({ country, name, fa, aliases, at }) => ({ country, name, fa, aliases, at })), rows);
});

test('City: unknown locations are local, country-qualified and never part of the SVG', async () => {
  assert.notDeepEqual(resolveCity('US', 'Paris').offsets, resolveCity('FR', 'Paris').offsets);
  assert.equal(resolveCity('DE', 'MUNCHEN').name, 'Munich');
  assert.equal(resolveCity('IT', 'Milano').name, 'Milan');
  const odd = await cityArt('..', '../<script>bad</script>', true);
  assert.equal(odd.country, '');
  assert.doesNotMatch(Buffer.from(odd.image.split(',')[1], 'base64').toString(), /script/);
  assert.deepEqual((await cityArt('EG', 'Cairo', true)).image, (await cityArt('eg', 'CAIRO', true)).image);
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
