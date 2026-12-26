'use strict';
/**
 * The cores this release runs, pinned in one fixture (tests/fixtures/pins.json,
 * plan 06 task F4) and held against every place that names them: the desktop's
 * ⭐ versions (SUGGESTED in src/main/coreVersions.js), the tags the APK is built
 * with (android/scripts/fetch-libs.sh) and the sing-box lines CI runs on a real
 * TUN (.github/workflows/test.yml). A core bumped on one side only fails here.
 * A difference that is meant (or not yet decided) is a waiver in the fixture,
 * with its reason and both values — none today (KI-008 was the last, until v1.51.0).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./hostSource');
const { SUGGESTED } = require('../src/main/coreVersions');

const PINS = JSON.parse(read('tests/fixtures/pins.json'));
const FETCH = read('android/scripts/fetch-libs.sh');
const WORKFLOW = read('.github/workflows/test.yml');

/** A `NAME="${NAME_OVERRIDE:-default}"` default from fetch-libs.sh. */
function shDefault(name, override) {
  const m = new RegExp(`^${name}="\\$\\{${override}:-([^}]+)\\}"$`, 'm').exec(FETCH);
  assert.ok(m, `fetch-libs.sh no longer sets ${name} from ${override}`);
  return m[1];
}

test('the desktop suggests the pinned cores', () => {
  assert.equal(SUGGESTED.xray, PINS.xray);
  assert.equal(SUGGESTED['xray-pattn'], PINS['xray-pattn']);
  assert.equal(SUGGESTED['sing-box'], PINS['sing-box']);
});

test('the APK is built with the pinned Xray and Xray-PattN, exactly', () => {
  // AndroidLibXrayLite tags its releases with the Xray-core version they carry
  assert.equal(shDefault('TAG', 'LIBV2RAY_TAG'), 'v' + PINS.xray);
  assert.equal(shDefault('PATTN_TAG', 'PATTN_TAG'), 'v' + PINS['xray-pattn']);
});

test('the APK bundles the pinned geo data', () => {
  assert.equal(shDefault('GEO_TAG', 'GEO_TAG'), PINS.geoTag);
});

/**
 * The owner's OQ-30 (plan 06 G1, D-045): the geo tag is bumped every release,
 * and there is no in-app updater — so a release whose APK would carry old geo
 * data fails here. Measured against the newest release line of
 * docs/CHANGELOG.md, never the clock: the same tree passes or fails the same
 * way on any day, online or not.
 */
test('the APK geo data is no more than geoMaxAgeDays older than the newest release (OQ-30: bumped every release)', () => {
  const tag = shDefault('GEO_TAG', 'GEO_TAG');
  const g = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(tag);
  assert.ok(g, `GEO_TAG ${tag} is not a Loyalsoldier/v2ray-rules-dat date tag (YYYYMMDDhhmm)`);
  const geoDay = Date.UTC(Number(g[1]), Number(g[2]) - 1, Number(g[3]));
  const log = read('docs/CHANGELOG.md');
  const releases = log.slice(log.indexOf('\n## Releases'));
  const r = /^- (v\S+) \((\d{4})-(\d{2})-(\d{2})/m.exec(releases);
  assert.ok(r, 'docs/CHANGELOG.md has no release line under ## Releases');
  const releaseDay = Date.UTC(Number(r[2]), Number(r[3]) - 1, Number(r[4]));
  const max = PINS.geoMaxAgeDays;
  assert.ok(Number.isInteger(max) && max > 0 && max <= 365, 'pins.json geoMaxAgeDays: a whole number of days');
  const days = Math.round((releaseDay - geoDay) / 86400000);
  assert.ok(days <= max,
    `GEO_TAG ${tag} is ${days} days older than ${r[1]} (more than ${max}): bump it in android/scripts/fetch-libs.sh and tests/fixtures/pins.json to a current Loyalsoldier/v2ray-rules-dat release`);
});

test('sing-box: the APK bundles the pinned version, or the waiver holds both sides where they differ (KI-008)', () => {
  const android = shDefault('SINGBOX_TAG', 'SINGBOX_TAG');
  const waiver = PINS.waivers && PINS.waivers['sing-box-android'];
  if (!waiver) {
    assert.equal(android, 'v' + PINS['sing-box'], 'Android and the desktop run the same sing-box');
    return;
  }
  assert.ok(waiver.reason && waiver.ki, 'a waiver says why, and where it is logged');
  assert.equal(waiver.desktop, PINS['sing-box'], 'the waiver names the pinned desktop version');
  assert.equal(SUGGESTED['sing-box'], waiver.desktop, 'the desktop moved: update or drop the waiver');
  assert.equal(android, 'v' + waiver.android, 'Android moved: update or drop the waiver');
  assert.notEqual(waiver.android, waiver.desktop, 'both sides agree now: drop the waiver');
});

test('CI runs the real-TUN jobs on both sing-box lines the apps ship, and its one-run steps name one of them', () => {
  const matrices = [...WORKFLOW.matchAll(/^\s*singbox: \[([^\]]*)\]\s*$/gm)]
    .map((m) => ({ at: m.index, list: m[1].split(',').map((v) => v.trim().replace(/^'|'$/g, '')) }));
  assert.ok(matrices.length > 0, 'test.yml has no sing-box matrix any more');
  const waiver = PINS.waivers && PINS.waivers['sing-box-android'];
  const shipped = [PINS['sing-box'], waiver ? waiver.android : PINS['sing-box']];
  for (const { list } of matrices) {
    for (const v of shipped) assert.ok(list.includes(v), `a sing-box matrix [${list.join(', ')}] leaves out ${v}`);
  }
  // `if: matrix.singbox == '…'` runs a step on one line of its job's matrix (the
  // last one above it): a version that matrix no longer has would skip it silently
  for (const m of WORKFLOW.matchAll(/matrix\.singbox == '([^']+)'/g)) {
    const own = matrices.filter((x) => x.at < m.index).pop();
    assert.ok(own && own.list.includes(m[1]), `a step runs only on sing-box ${m[1]}, which its matrix does not run`);
  }
});
