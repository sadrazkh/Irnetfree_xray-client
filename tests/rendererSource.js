'use strict';
/**
 * The renderer's scripts as text, for the tests that cut a function or a
 * constant out of them and run it in a vm against fakes.
 *
 * About thirty test files read src/renderer/app.js, and fourteen carried their
 * own cutter, in four drifted versions. Plan 03 Part C splits app.js into
 * scripts loaded before it: the cuts here search every script index.html
 * loads, in its order, so a function that moves between them changes no test.
 *
 *   files()                    [{ name, text }] in index.html's <script> order
 *   text()                     their concatenation, one '\n' between files
 *   app()                      app.js with the scripts split out of it (Part C)
 *   file(name)                 one script ('app.js')
 *   fn(name, opts)             a top-level function (see below for the cuts)
 *   constOf(name, opts)        a top-level const
 *   handler(name)              a `window.api.onX((d) => {…});` body, as `var onX`
 *   sliceBetween(a, b, opts)   from marker `a` to the first `b` after it
 *
 * Every text is LF: a Windows checkout with core.autocrlf hands the files back
 * with CRLF, and every pattern the tests match is written with \n.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const DIR = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8').replace(/\r\n/g, '\n');

let cached = null;
/** The scripts index.html loads, in its order (the <head>'s too). */
function files() {
  if (!cached) {
    const html = read('index.html');
    const names = [...html.matchAll(/<script\s[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(names.includes('app.js'), 'index.html loads no app.js');
    cached = names.map((name) => ({ name, text: read(name) }));
  }
  return cached;
}

let joined = null;
/** Every script as one text: what the page has in scope once they have all run. */
function text() {
  if (joined === null) joined = files().map((f) => f.text).join('\n');
  return joined;
}

/**
 * The scripts split out of app.js by plan 03 Part C, and app.js: what was app.js
 * alone before the split. For the tests that scan everything app.js did (every
 * id it looks up, every class it builds), so a split step does not quietly
 * leave the moved code unchecked. A new split file joins this list.
 */
const APP_PARTS = ['ui.js', 'serverEditor.js', 'dialModeCard.js', 'addDialogs.js', 'routingPage.js', 'chainsGroups.js', 'homeFlow.js', 'settingsPage.js', 'serversPage.js', 'app.js'];
let appJoined = null;
/** app.js with the scripts split out of it, in index.html's order, one '\n' between files. */
function app() {
  if (appJoined === null) {
    const parts = files().filter((f) => APP_PARTS.includes(f.name));
    assert.equal(parts.length, APP_PARTS.length, `index.html loads ${parts.map((f) => f.name).join(', ')}, not all of ${APP_PARTS.join(', ')}`);
    appJoined = parts.map((f) => f.text).join('\n');
  }
  return appJoined;
}

/** One script's text by its path under src/renderer ('app.js', 'vendor/qrcode.js'). */
function file(name) {
  const f = files().find((x) => x.name === name);
  assert.ok(f, `index.html loads no ${name}`);
  return f.text;
}

/** The index of the `}` that closes the `{` at `open`, counting braces. */
function closeOf(src, open) {
  let depth = 0, j = open;
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) break;
  }
  return j;
}

/**
 * A top-level (async) function, as source: from the newline before
 * `function name(` — a plain function first, then an async one, column 0
 * only — to its end, cut one of two ways:
 *
 * opts.cut 'braces' (default): to the `}` that closes its body, by counting
 *          braces. A `{` in a string, a regex or a comment of that function
 *          throws the count off: app.js writes such a brace as `\x7b` where it
 *          can (looksLikeJsonText), and the tests of the functions where it
 *          cannot use 'column0'. Where the count starts (opts.open):
 *            'paren' (default)  the first `{` after the first `)`
 *            'head'             the first `{` after the name — a default
 *                               parameter or a destructured one is counted
 *            'body'             the `{` of the first `) {` — a default
 *                               argument may hold parentheses
 * opts.cut 'column0': a one-liner whole, else up to the first `}` in column 0
 *          after it — the function's own close in this code style, whatever
 *          its strings and regexes hold.
 * opts.from  start the cut at this marker instead, before the function
 *            (the constants it reads, say)
 */
function fn(name, opts = {}) {
  const src = text();
  let start = src.indexOf(`\nfunction ${name}(`);
  if (start === -1) start = src.indexOf(`\nasync function ${name}(`);
  assert.ok(start > -1, `the renderer has no function ${name}`);
  let from = start;
  if (opts.from) {
    from = src.indexOf(opts.from);
    assert.ok(from > -1 && from < start, `the renderer has no ${opts.from} before function ${name}`);
  }
  if (opts.cut === 'column0') {
    const eol = src.indexOf('\n', start + 1);
    if (/\}\s*$/.test(src.slice(start + 1, eol))) return src.slice(from, eol);
    const end = src.indexOf('\n}\n', eol);
    assert.ok(end > -1, `the renderer: ${name} does not end in column 0`);
    return src.slice(from, end + 2);
  }
  assert.ok(!opts.cut || opts.cut === 'braces', `no cut ${opts.cut}`);
  const open = opts.open === 'head' ? src.indexOf('{', start)
    : opts.open === 'body' ? src.indexOf(') {', start) + 2
      : src.indexOf('{', src.indexOf(')', start));
  return src.slice(from, closeOf(src, open) + 1);
}

/**
 * A top-level const, as source, from the newline before it:
 *   default         a one-line declaration, to its `;` and the newline after
 *   { block: true } an object or array literal opened on its line, to the
 *                   `}` or `]` in column 0 that closes it (and its `;`)
 */
function constOf(name, opts = {}) {
  const re = opts.block
    ? new RegExp(`\\nconst ${name} = [\\[{][\\s\\S]*?\\n[\\]}];`)
    : new RegExp(`\\nconst ${name} = [^\\n]*;\\n`);
  const m = text().match(re);
  assert.ok(m, `the renderer has no const ${name}`);
  return m[0];
}

/**
 * The body of a `window.api.onX((d) => { … });` handler, as a script that
 * declares it as `var onX = (d) => { … };` — `var`: a vm script's top-level
 * let/const never becomes a property of its context.
 */
function handler(name) {
  const head = `window.api.${name}((d) => {`;
  const body = sliceBetween(head, '\n});', { exclusive: true });
  return `var ${name} = (d) => {${body.slice(head.length)}\n};`;
}

/**
 * From the first `start` in the scripts to the first `end` after it, `end`
 * included (left out with { exclusive: true }). A marker that is not there
 * fails as "<start> is gone"; one with nothing after it as "nothing ends <start>".
 */
function sliceBetween(start, end, opts = {}) {
  const src = text();
  const a = src.indexOf(start);
  assert.notEqual(a, -1, `${start} is gone`);
  const b = src.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `nothing ends ${start}`);
  return src.slice(a, opts.exclusive ? b : b + end.length);
}

module.exports = { files, text, app, APP_PARTS, file, fn, constOf, handler, sliceBetween };
