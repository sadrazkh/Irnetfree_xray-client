'use strict';
/**
 * The Android app's icons (plan 07 of the 2026-12-03 audit, B16c (a)).
 *
 * The app drew 32 Material icons and depended on material-icons-extended for
 * them; with R8 off (KI-022) that put the library's whole icon set into every
 * APK. It now depends on material-icons-core, and the 13 icons core lacks are
 * copied from icons-extended 1.6.8 into ui/ExtendedIcons.kt. No JDK runs here,
 * so this reads the sources: an icon used but defined nowhere fails here, not
 * first in CI's Gradle build.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'android', 'app');
const SRC = path.join(APP, 'src', 'main', 'java');
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const GRADLE = read(path.join(APP, 'build.gradle.kts'));
const OWN = read(path.join(SRC, 'com', 'irnetfree', 'vpn', 'ui', 'ExtendedIcons.kt'));

// The Filled icons of androidx.compose.material:material-icons-core 1.6.8 (the
// version compose-bom 2024.06.00 pins), as its sources jar lists them.
const CORE = new Set(('AccountBox AccountCircle Add AddCircle ArrowBack ArrowDropDown ArrowForward Build Call Check ' +
  'CheckCircle Clear Close Create DateRange Delete Done Edit Email ExitToApp Face Favorite FavoriteBorder Home Info ' +
  'KeyboardArrowDown KeyboardArrowLeft KeyboardArrowRight KeyboardArrowUp List LocationOn Lock MailOutline Menu MoreVert ' +
  'Notifications Person Phone Place PlayArrow Refresh Search Send Settings Share ShoppingCart Star ThumbUp Warning').split(' '));

function kotlinFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...kotlinFiles(p));
    else if (e.name.endsWith('.kt')) out.push(p);
  }
  return out;
}

test('the app depends on icons-core, not icons-extended', () => {
  assert.match(GRADLE, /^\s*implementation\("androidx\.compose\.material:material-icons-core"\)/m);
  assert.doesNotMatch(GRADLE, /material-icons-extended/);
});

test('every icon the app draws is in icons-core or in ui/ExtendedIcons.kt, and nothing there is unused or duplicated', () => {
  const own = [...OWN.matchAll(/^internal val Icons\.Filled\.(\w+): ImageVector$/gm)].map((m) => m[1]);
  assert.equal(new Set(own).size, own.length, 'each icon defined once');
  const used = new Set();
  for (const f of kotlinFiles(SRC)) {
    if (f.endsWith('ExtendedIcons.kt')) continue;
    const text = read(f);
    for (const m of text.matchAll(/\bIcons\.(\w+)\.(\w+)/g)) {
      assert.equal(m[1], 'Filled', `${path.basename(f)}: Icons.${m[1]}.${m[2]} (only Filled is copied or in core)`);
      used.add(m[2]);
    }
    // an explicit import of an icon that core lacks would name the library that is gone
    for (const m of text.matchAll(/^import androidx\.compose\.material\.icons\.filled\.(\w+)$/gm)) {
      assert.ok(CORE.has(m[1]), `${path.basename(f)} imports ${m[1]} from the library, which only icons-extended had`);
    }
  }
  const missing = [...used].filter((n) => !CORE.has(n) && !own.includes(n));
  assert.deepEqual(missing, [], 'used, but neither in icons-core nor copied');
  assert.deepEqual(own.filter((n) => !used.has(n)), [], 'copied, but drawn nowhere');
  assert.deepEqual(own.filter((n) => CORE.has(n)), [], 'copied, though core has it: two definitions, one ambiguous call');
  // The City controls use their own paths for five former Material icons.
  assert.equal(own.length, 13);
  assert.equal(used.size, 27);
});

test('the copies are the library\'s, built the library\'s way', () => {
  assert.match(OWN, /^package com\.irnetfree\.vpn\.ui$/m);
  assert.match(OWN, /material-icons-extended 1\.6\.8/);
  assert.match(OWN, /Licensed under the Apache License, Version 2\.0/);
  const icons = [...OWN.matchAll(/^internal val Icons\.Filled\.(\w+): ImageVector\n([\s\S]*?)\nprivate var _(\w+): ImageVector\? = null$/gm)];
  assert.equal(icons.length, 13);
  for (const [, name, body, cache] of icons) {
    assert.equal(cache, name[0].toLowerCase() + name.slice(1), name);
    assert.ok(body.includes(`materialIcon(name = "Filled.${name}") {`), `${name}: materialIcon, 24 dp on a 24 viewport`);
    assert.match(body, /materialPath \{\n/, name);
    assert.doesNotMatch(body, /autoMirror/, `${name}: drawn as before, not mirrored in Persian`);
  }
  assert.doesNotMatch(OWN, /Deprecated/);
});

test('the baseline profile covers the whole app; R8 stays off until a device has run it', () => {
  const prof = read(path.join(APP, 'src', 'main', 'baseline-prof.txt')).split('\n').filter(Boolean);
  assert.deepEqual(prof, ['HSPLcom/irnetfree/vpn/**;->**(**)**', 'Lcom/irnetfree/vpn/**;']);
  assert.match(GRADLE, /^\s*isMinifyEnabled = false$/m, 'KI-037: libv2ray is called by reflection');
});
