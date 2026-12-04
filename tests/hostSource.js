'use strict';
/**
 * The two hosts as text, for the tests that cut a piece out of them.
 *
 * `src/main/main.js` needs Electron at load, and `src/server/service.js` keeps
 * its functions inside `createService`, so about forty test files read them as
 * text, cut a function out by name or between two markers, and match it or
 * compile it against fakes. Each used to carry its own cutter. Plan 01 Part B
 * moves these functions into `src/main/host/*.js`: with one reader, a move
 * changes this file instead of every test that reads the function.
 *
 *   text(file)                          a host file's text: 'main' | 'service' |
 *                                       'host/<name>.js' ('main.js', 'service.js'
 *                                       and the repo paths work too)
 *   withShared(file)                    that host file's text, then every src/main/host/*.js:
 *                                       what one host runs, for a pattern that may sit in
 *                                       either since Part B moved it
 *   read(rel)                           any repo file, the same way (LF, cached)
 *   hostFiles()                         main.js, service.js, then src/main/host/*.js
 *   sourceOf(name, opts)                a named function, cut by counting braces
 *   sliceBetween(fileOrText, a, b, o)   from marker `a` to the first `b` after it
 *   blockAt(fileOrText, a, opts)        from marker `a` through the block its
 *                                       first `{` opens
 *
 * Where a file is named and the marker or the function is not in it, the
 * search goes on in `src/main/host/*.js`, where Part B moves the shared code.
 * A test that needs one host's copy says which (`{ file: 'service' }`).
 *
 * Every text is LF: a Windows checkout with core.autocrlf hands the files back
 * with CRLF, and every pattern the tests match is written with \n.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const HOST_DIR = 'src/main/host';
const FILES = { main: 'src/main/main.js', service: 'src/server/service.js' };
const ALIASES = {
  main: 'main', 'main.js': 'main', 'src/main/main.js': 'main',
  service: 'service', 'service.js': 'service', 'src/server/service.js': 'service'
};

const cache = new Map();
/** A repo file's text with LF line ends (`rel` from the repo root, / or \ separated). */
function read(rel) {
  const key = rel.replace(/\\/g, '/');
  if (!cache.has(key)) cache.set(key, fs.readFileSync(path.join(ROOT, key), 'utf8').replace(/\r\n/g, '\n'));
  return cache.get(key);
}

/** The host/*.js file names, sorted; none while the folder does not exist (before Part B). */
function hostDirFiles() {
  try {
    return fs.readdirSync(path.join(ROOT, HOST_DIR)).filter((f) => f.endsWith('.js')).sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

/** 'main' | 'service' | 'host/<name>.js' for a name a caller may use; null for anything else (a text). */
function keyOf(name) {
  if (typeof name !== 'string') return null;
  if (ALIASES[name]) return ALIASES[name];
  const m = /^(?:src\/main\/)?(host\/[\w.-]+\.js)$/.exec(name.replace(/\\/g, '/'));
  return m ? m[1] : null;
}

/** { key, label, rel } of one host file by its key. */
function fileOf(key) {
  if (FILES[key]) return { key, label: key + '.js', rel: FILES[key] };
  return { key, label: key, rel: 'src/main/' + key };
}

/** Every host file, in search order: main.js, service.js, then src/main/host/*.js. */
function hostFiles() {
  return ['main', 'service', ...hostDirFiles().map((f) => 'host/' + f)].map((key) => {
    const f = fileOf(key);
    return Object.assign(f, { text: read(f.rel) });
  });
}

/** A host file's text by name ('main', 'service.js', 'host/connect.js', …). */
function text(file) {
  const key = keyOf(file);
  assert.ok(key, `not a host file: ${file}`);
  return read(fileOf(key).rel);
}

/** A host file's text followed by every src/main/host/*.js, one newline apart (see withShared above). */
function withShared(file) {
  return [text(file), ...hostDirFiles().map((f) => read(HOST_DIR + '/' + f))].join('\n');
}

/**
 * The files to look in for `file`: that one, then — for main.js and service.js,
 * whose shared code Part B moves out — every src/main/host/*.js.
 */
function searchOrder(file) {
  const key = keyOf(file);
  assert.ok(key, `not a host file: ${file}`);
  const own = fileOf(key);
  const rest = FILES[key] ? hostDirFiles().map((f) => fileOf('host/' + f)) : [];
  return [own, ...rest].map((f) => Object.assign(f, { text: read(f.rel) }));
}

/** Where the brace count of a block that starts at `from` ends: the index of its closing `}`. */
function closeOf(src, open) {
  let depth = 0, j = open;
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) break;
  }
  return j;
}

/**
 * Where `function name(` starts in `src` (the index of the newline before it),
 * or -1. `topLevel`: column 0 only, a plain function first and then an async
 * one — main.js's own functions. Otherwise the first `function name(` or
 * `async function name(` at any indentation (the service's sit inside
 * createService), its match taking in the blank space before it.
 */
function headOf(src, name, topLevel) {
  if (topLevel) {
    const at = src.indexOf(`\nfunction ${name}(`);
    return at !== -1 ? at : src.indexOf(`\nasync function ${name}(`);
  }
  return src.search(new RegExp(`\\n\\s*(async )?function ${name}\\(`));
}

/**
 * A named function of the hosts, as source: from the newline before
 * `function name(` to the `}` that closes the `{` after the first `)` — the
 * cut every host test used. It counts braces, so a `{` in a string or a
 * comment of that function throws the count off.
 *
 * opts.file      'main' | 'service' | 'host/<name>.js': that file (then host/*.js).
 *                Without it every host file is searched, and a name found in
 *                more than one is refused — say which copy you mean.
 * opts.topLevel  column 0 only (see headOf)
 */
function sourceOf(name, opts = {}) {
  const files = opts.file ? searchOrder(opts.file) : hostFiles();
  const found = [];
  for (const f of files) {
    const start = headOf(f.text, name, !!opts.topLevel);
    if (start === -1) continue;
    found.push({ f, start });
    if (opts.file) break;
  }
  const where = opts.file ? fileOf(keyOf(opts.file)).label : 'the host files';
  assert.ok(found.length, `${where} has no function ${name}`);
  assert.equal(found.length, 1, `function ${name} is in ${found.map((x) => x.f.label).join(' and ')}: pass { file } to say which`);
  const { f: { text: src }, start } = found[0];
  return src.slice(start, closeOf(src, src.indexOf('{', src.indexOf(')', start))) + 1);
}

/**
 * The text to cut and its label. A host file's name gives the first of the
 * search order whose text holds `marker` (its own when none does, so the
 * failure names it); anything else is a text already read, labelled by
 * opts.label alone.
 */
function source(fileOrText, marker, opts) {
  const key = keyOf(fileOrText);
  if (!key) return { src: fileOrText, label: opts.label };
  const files = searchOrder(key);
  const f = files.find((x) => x.text.includes(marker)) || files[0];
  return { src: f.text, label: opts.label || f.label };
}

/**
 * From the first `start` (the last with { last: true }) to the first `end`
 * after it, `end` included — or left out with { exclusive: true }.
 * `end === null` runs to the end of the text. A marker that is not there fails
 * as "<label>: <start> is gone"; one with nothing after it as
 * "<label>: nothing ends <start>".
 */
function sliceBetween(fileOrText, start, end, opts = {}) {
  const { src, label } = source(fileOrText, start, opts);
  const said = label ? `${label}: ` : '';
  const a = opts.last ? src.lastIndexOf(start) : src.indexOf(start);
  assert.notEqual(a, -1, `${said}${start} is gone`);
  if (end === null) return src.slice(a);
  const b = src.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `${said}nothing ends ${start}`);
  return src.slice(a, opts.exclusive ? b : b + end.length);
}

/** From `start` through the `}` that closes the first `{` at or after it. */
function blockAt(fileOrText, start, opts = {}) {
  const { src, label } = source(fileOrText, start, opts);
  const a = src.indexOf(start);
  assert.notEqual(a, -1, `${label ? `${label}: ` : ''}${start} is gone`);
  return src.slice(a, closeOf(src, src.indexOf('{', a)) + 1);
}

module.exports = { ROOT, read, text, withShared, hostFiles, sourceOf, sliceBetween, blockAt };
