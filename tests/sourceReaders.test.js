'use strict';
/**
 * The two shared readers the text tests cut source with: tests/hostSource.js
 * (main.js, service.js, src/main/host/*.js) and tests/rendererSource.js (the
 * scripts index.html loads). What their cuts promise, so a later change to a
 * reader cannot quietly change what forty test files read.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const host = require('./hostSource');
const renderer = require('./rendererSource');

test('hostSource: a name in both hosts must say which copy; a named file is searched alone', () => {
  assert.throws(() => host.sourceOf('connectOnce'), /function connectOnce is in main\.js and service\.js: pass \{ file \}/);
  const main = host.sourceOf('connectOnce', { file: 'main' });
  const service = host.sourceOf('connectOnce', { file: 'service.js' });
  assert.match(main, /^\nasync function connectOnce\(serverId, opts = \{\}\) \{/);
  assert.match(service, /^\n\s+async function connectOnce\(serverId, opts = \{\}\) \{/, 'any indentation: the service’s sit inside createService');
  assert.ok(main.endsWith('\n}') && service.endsWith('\n  }'), 'to the brace that closes it');
  assert.throws(() => host.sourceOf('noSuchFunctionAnywhere', { file: 'main' }), /main\.js has no function noSuchFunctionAnywhere/);
  // column 0 only: a function nested in another is not a top-level one
  assert.throws(() => host.sourceOf('connectOnce', { file: 'service', topLevel: true }), /service\.js has no function connectOnce/);
});

test('hostSource: the marker cuts say what is gone, in the host’s name', () => {
  assert.throws(() => host.sliceBetween('main', 'function noSuchMarker(', '\n}'), /^AssertionError.*main\.js: function noSuchMarker\( is gone/s);
  assert.throws(() => host.sliceBetween('service', 'async function doDisconnect() {', '\u0000never'), /service\.js: nothing ends async function doDisconnect\(\) \{/);
  assert.throws(() => host.sliceBetween('some text', 'other', 'x'), (e) => e.message === 'other is gone', 'a text has no label of its own');
  const text = 'a [one] b [two] c';
  assert.equal(host.sliceBetween(text, '[', ']'), '[one]');
  assert.equal(host.sliceBetween(text, '[', ']', { exclusive: true }), '[one');
  assert.equal(host.sliceBetween(text, '[', ']', { last: true }), '[two]');
  assert.equal(host.sliceBetween(text, 'b ', null), 'b [two] c');
  assert.equal(host.blockAt('x if (a) { b({ c }); } y', 'if (a)'), 'if (a) { b({ c }); }');
});

test('hostSource: LF text, one name for each host; anything else is refused', () => {
  for (const name of ['main', 'main.js', 'src/main/main.js']) assert.equal(host.text(name), host.text('main'));
  assert.ok(!host.text('service').includes('\r'));
  assert.throws(() => host.text('src/main/configBuilder.js'), /not a host file/);
  assert.deepEqual(host.hostFiles().slice(0, 2).map((f) => f.label), ['main.js', 'service.js']);
});

test('rendererSource: the scripts in index.html’s order, app.js last', () => {
  const names = renderer.files().map((f) => f.name);
  assert.equal(names[names.length - 1], 'app.js');
  assert.ok(names.indexOf('i18n.js') < names.indexOf('app.js'));
  assert.equal(renderer.text(), renderer.files().map((f) => f.text).join('\n'));
  assert.throws(() => renderer.fn('noSuchFunctionAnywhere'), /the renderer has no function noSuchFunctionAnywhere/);
});

test('rendererSource: the two cuts agree but where a brace in the text throws the count off (app.js looksLikeJsonText)', () => {
  // app.js writes such a brace as \x7b where it can; this function's comment
  // names the brace itself, so only the column-0 cut keeps to the function
  const col0 = renderer.fn('looksLikeJsonText', { cut: 'column0' });
  assert.match(col0, /^\nfunction looksLikeJsonText\(text\) \{[\s\S]*\n\}$/);
  assert.equal(col0.split('\nfunction ').length, 2, 'one function');
  assert.ok(renderer.fn('looksLikeJsonText').length > col0.length, 'counting braces runs on past it');
  for (const name of ['escapeHtml', 'renderComponents', 'fitNav']) assert.equal(renderer.fn(name), renderer.fn(name, { cut: 'column0' }), name);
  assert.match(renderer.constOf('NAV_MIN_ZOOM'), /^\nconst NAV_MIN_ZOOM = [^\n]*;\n$/);
  assert.match(renderer.fn('fitNav', { from: 'const NAV_MIN_ZOOM', open: 'head' }), /^const NAV_MIN_ZOOM = [\s\S]*\nfunction fitNav\(\) \{[\s\S]*\n\}$/);
});
