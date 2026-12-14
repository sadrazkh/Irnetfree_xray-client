'use strict';
/**
 * The test workflow's caches (plan 07 of the 2026-12-03 audit, B9).
 *
 * Six jobs fetch the suggested cores (and the sing-box lines of a matrix)
 * from GitHub's releases: 18 archives a push. Each now restores what it
 * unpacked from a cache and fetches only on a miss, saving right after the
 * fetch: a save at the end of the job would keep whatever a probe wrote beside
 * a core and hand it to the next run. A cache that outlived a version bump
 * would test the old core and call it the new one, so the key must change with
 * everything the fetch reads: src/main/coreVersions.js (every SUGGESTED
 * version) and the matrix's sing-box line. The fetch steps' own text is
 * unchanged (validateConfigs, multiWanProbe, sniSpoof, coreVersions and
 * lanUsersProbes pin it). The OpenWrt image is cached per release.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const YML = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');

/** test.yml's job `id` as text. */
function job(id) {
  const at = YML.indexOf(`\n  ${id}:\n`);
  assert.ok(at >= 0, `test.yml has a ${id} job`);
  const rest = YML.slice(at + 1);
  const end = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

/** The job's steps, each as its text from `      - ` to the next. */
const steps = (text) => text.split(/\n(?= {6}- )/).filter((s) => /^ {6}- /.test(s));

/** The `path:` block of a cache step. */
const pathsOf = (step) => /\n {10}path: [^\n]*(?:\n {12}[^\n]*)*/.exec(step)[0];

/** The fetch step's neighbours: the restore before it and the save after it. */
function around(all, at, what) {
  const restore = all[at - 1];
  const fetch = all[at];
  const save = all[at + 1];
  assert.match(restore, /\n {8}uses: actions\/cache\/restore@v4\n/, `${what}: the step before the fetch restores the cache`);
  const id = /\n {8}id: ([\w-]+)\n/.exec(restore);
  assert.ok(id, `${what}: the restore step has an id`);
  const miss = `\n        if: steps.${id[1]}.outputs.cache-hit != 'true'\n`;
  assert.ok(fetch.includes(miss), `${what}: the fetch runs only on a miss`);
  assert.match(save, /\n {8}uses: actions\/cache\/save@v4\n/, `${what}: the step after the fetch saves what it fetched`);
  assert.ok(save.includes(miss), `${what}: and only on a miss`);
  assert.ok(save.includes('key: ${{ steps.' + id[1] + '.outputs.cache-primary-key }}'), `${what}: under the key the restore looked for`);
  assert.equal(pathsOf(save), pathsOf(restore), `${what}: the same folders`);
  return { restore, fetch, save };
}

const FETCHING = ['cores', 'tun-dns', 'sni-spoof', 'decoy222', 'multiwan', 'lan-users'];

test('every job that fetches cores restores them from a cache keyed on the version table, fetches only on a miss and saves at once', () => {
  for (const id of FETCHING) {
    const all = steps(job(id));
    const at = all.findIndex((s) => /^ {6}- name: Fetch /.test(s));
    assert.ok(at > 0, `${id}: a fetch step`);
    const { restore, fetch } = around(all, at, id);
    // the key changes with every version the fetch reads
    const key = /\n {10}key: (.+)/.exec(restore)[1];
    assert.ok(key.includes("${{ hashFiles('src/main/coreVersions.js') }}"), `${id}: the key is made of coreVersions.js`);
    assert.ok(fetch.includes("require('./src/main/coreVersions')"), `${id}: the fetch reads its versions there`);
    if (fetch.includes('${{ matrix.singbox }}')) assert.ok(key.includes('${{ matrix.singbox }}'), `${id}: the key names the matrix's sing-box line`);
    assert.doesNotMatch(fetch, /releases\/download\/v\d|SV='\d/, `${id}: no version written into the fetch that the key would not see`);
    // the cache holds every folder the fetch fills, and only those
    const filled = [...new Set([...fetch.matchAll(/(?:-d|-C) "\$RUNNER_TEMP\/(\w+)"/g)].map((m) => m[1]))].sort();
    const cached = [...restore.matchAll(/\n {12}\$\{\{ runner\.temp \}\}\/(\w+)/g)].map((m) => m[1]).sort();
    assert.ok(filled.length > 0, `${id}: the fetch unpacks somewhere`);
    assert.deepEqual(cached, filled, `${id}: the cache restores exactly what the fetch unpacks`);
  }
});

test('no two jobs share a cache key, only the jobs that fetch have one, and nothing saves at the end of a job', () => {
  const keys = [...YML.matchAll(/uses: actions\/cache\/restore@v4\n {8}with:\n(?: {10}path:[^\n]*\n(?: {12}[^\n]*\n)*) {10}key: ([^\n]+)/g)].map((m) => m[1]);
  assert.equal(keys.length, FETCHING.length + 1, keys.join('\n'));
  assert.equal(new Set(keys).size, keys.length, keys.join('\n'));
  for (const id of ['test', 'changes', 'android-unit', 'android']) assert.doesNotMatch(job(id), /actions\/cache/, id);
  assert.doesNotMatch(YML, /uses: actions\/cache@/, 'restore and save only: actions/cache saves at the end of the job');
});

test('the OpenWrt image is fetched once per release, then restored', () => {
  const all = steps(job('openwrt'));
  const at = all.findIndex((s) => /^ {6}- name: Fetch the OpenWrt image\n/.test(s));
  assert.ok(at > 0);
  const { restore } = around(all, at, 'openwrt');
  assert.match(restore, /\n {10}path: \/tmp\/openwrt-kernel\.bin\n {10}key: openwrt-\$\{\{ matrix\.release \}\}-armsr-armv7-generic-initramfs-kernel/);
  // what the smoke boots is the file the cache restores
  assert.ok(all.some((s) => s.includes('qemu-smoke.js --kernel /tmp/openwrt-kernel.bin')));
});
