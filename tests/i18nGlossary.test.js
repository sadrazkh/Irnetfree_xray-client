'use strict';
/**
 * The shared glossary (plan 06 O15): the words both apps call the same thing
 * by, from tests/fixtures/i18n/glossary.json, held against both tables — the
 * desktop's src/renderer/i18n.js and Android's I18nWords.kt (read as text, as
 * I18nTest.kt reads the same file on the JVM). Offline, no Gradle.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { constOf } = require('./rendererSource');

const ROOT = path.join(__dirname, '..');
const GLOSSARY = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'i18n', 'glossary.json'), 'utf8'));

function desktopTable() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(constOf('I18N', { block: true }).replace('const I18N', 'var I18N'), ctx);
  return JSON.parse(JSON.stringify(ctx.I18N));
}

/** One `arrayOf(` block of I18nWords.kt: key, word, key, word … as a map. Comment lines are skipped. */
function kotlinArray(src, name) {
  const at = src.search(new RegExp(`val ${name}\\b[^\\n]*arrayOf\\(`));
  assert.ok(at > -1, `I18nWords.kt has no ${name}`);
  const end = src.indexOf('\n    )', at);
  assert.ok(end > at, `I18nWords.kt: ${name} does not end`);
  const body = src.slice(src.indexOf('\n', at), end).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const lits = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse('"' + m[1].replace(/\\\$/g, '$') + '"'));
  assert.equal(lits.length % 2, 0, `I18nWords.kt: ${name} is not key, word pairs`);
  const out = {};
  for (let i = 0; i < lits.length; i += 2) out[lits[i]] = lits[i + 1];
  return out;
}

function androidTable() {
  const src = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'irnetfree', 'vpn', 'core', 'I18nWords.kt'), 'utf8').replace(/\r\n/g, '\n');
  return { fa: kotlinArray(src, 'FA'), en: kotlinArray(src, 'EN') };
}

const TABLES = { desktop: desktopTable(), android: androidTable() };

test('the glossary is well formed', () => {
  assert.ok(Array.isArray(GLOSSARY.terms) && GLOSSARY.terms.length > 0);
  const seen = new Set();
  for (const t of GLOSSARY.terms) {
    assert.ok(t.term && !seen.has(t.term), `term ${t.term}`);
    seen.add(t.term);
    assert.ok(typeof t.fa === 'string' && t.fa && typeof t.en === 'string' && t.en, t.term);
    assert.ok(Array.isArray(t.desktop) && Array.isArray(t.android) && t.desktop.length + t.android.length > 0, t.term);
  }
});

test('each side names a term with the glossary\'s word, in both languages', () => {
  for (const t of GLOSSARY.terms) {
    for (const side of ['desktop', 'android']) {
      const table = TABLES[side];
      for (const key of t[side]) {
        assert.ok(key in table.fa && key in table.en, `${side} has no ${key}`);
        assert.ok(table.fa[key].includes(t.fa), `${side} ${key}: «${table.fa[key]}» does not say «${t.fa}» (${t.term})`);
        assert.ok(table.en[key].toLowerCase().includes(t.en.toLowerCase()), `${side} ${key}: "${table.en[key]}" does not say "${t.en}" (${t.term})`);
      }
    }
  }
});

test('a word the glossary sets aside is in neither Persian table', () => {
  for (const t of GLOSSARY.terms) {
    for (const bad of t.notFa || []) {
      for (const side of ['desktop', 'android']) {
        const hits = Object.entries(TABLES[side].fa).filter(([, v]) => v.includes(bad)).map(([k]) => k);
        assert.deepEqual(hits, [], `${side}: «${bad}» for ${t.term} — the glossary says «${t.fa}»`);
      }
    }
  }
});

test('the Kotlin reader reads the whole table: every key in both languages', () => {
  const a = TABLES.android;
  assert.ok(Object.keys(a.fa).length > 500, 'the Persian table was read');
  assert.deepEqual(Object.keys(a.en).filter((k) => !(k in a.fa)), []);
  assert.equal(a.en['btn.cancel'], 'Cancel');
});
