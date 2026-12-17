'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// The manager destructures `spawn` at require time, so the stub has to be
// installed BEFORE it is loaded. Tests that need a child process set
// `fakeSpawn`; everything else falls through to the real spawn.
const cp = require('node:child_process');
const realSpawn = cp.spawn;
let fakeSpawn = null;
const spawns = [];
cp.spawn = (...args) => { spawns.push(args); return fakeSpawn ? fakeSpawn(...args) : realSpawn(...args); };

const { XrayManager, getFreePorts, PLAINTEXT_REJECT, usesEch, ECH_SINCE, MASQUE_SINCE, MASQUE_WARP_SINCE, usesMasque, usesMasqueWarp, floodGate, floodKey } = require('../src/main/xrayManager');
const { ENGINES } = require('../src/main/engines');

/** Stand-in for a spawned core, so no real binary has to exist / run. */
function stubChild() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.pid = 12345;
  p.kill = () => {};
  return p;
}

function withBin(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-xm-'));
  for (const f of files) fs.writeFileSync(path.join(dir, f), '');
  const logs = [];
  const xm = new XrayManager({ dataDir: dir, extraBinDirs: [dir], onLog: (l) => logs.push(l) });
  // never let the real bundled bin/ or XRAY_PATH leak into the test
  xm.binDirs = () => [dir];
  delete process.env.XRAY_PATH;
  const clean = () => fs.rmSync(dir, { recursive: true, force: true });
  let out;
  try { out = fn(xm, dir, logs); } catch (e) { clean(); throw e; }
  // An async body must FINISH before the fake bin/ is removed — otherwise the
  // dir is gone by the first await and resolveBin() stops seeing the cores.
  if (out && typeof out.then === 'function') return out.then(
    (v) => { clean(); return v; },
    (e) => { clean(); throw e; }
  );
  clean();
  return out;
}
const exe = (n) => process.platform === 'win32' ? n + '.exe' : n;

test('resolveEngine returns the requested core when installed', () => {
  withBin([exe('xray'), exe('xray-pattn')], (xm) => {
    assert.equal(xm.resolveEngine('xray-pattn').id, 'xray-pattn');
    assert.equal(xm.resolveEngine('xray').id, 'xray');
    assert.equal(xm.resolveEngine(undefined).id, 'xray');
  });
});

test('resolveEngine falls back across Xray-format cores in both directions', () => {
  withBin([exe('xray-pattn')], (xm, dir, logs) => {
    const r = xm.resolveEngine('xray');
    assert.equal(r.id, 'xray-pattn');
    assert.equal(r.bin, path.join(dir, exe('xray-pattn')));
    assert.match(logs.at(-1), /not found.*using xray-pattn/);
  });
  withBin([exe('xray')], (xm) => {
    assert.equal(xm.resolveEngine('xray-pattn').id, 'xray');
    assert.equal(xm.resolveEngine('sing-box').id, 'xray', 'sing-box missing → default core');
  });
  withBin([], (xm) => assert.deepEqual(xm.resolveEngine('xray'), { id: 'xray', bin: null }));
});

test('resolveEngine can fall back silently, and anyBin() always does', () => {
  withBin([exe('xray-pattn')], (xm, dir, logs) => {
    const r = xm.resolveEngine('xray', { quiet: true });
    assert.deepEqual(r, { id: 'xray-pattn', bin: path.join(dir, exe('xray-pattn')) });
    assert.deepEqual(logs, [], 'a quiet lookup must not warn');

    // internal stats-binary lookup: runs on start, every connect, every config
    // rebuild and after each asset op — a fork-only user must not be spammed
    assert.equal(xm.anyBin(), path.join(dir, exe('xray-pattn')));
    assert.deepEqual(logs, [], 'anyBin() must not warn');

    // the connect path still says which core actually ran
    assert.equal(xm.resolveEngine('xray').id, 'xray-pattn');
    assert.match(logs.at(-1), /not found.*using xray-pattn/);
    assert.equal(logs.length, 1);
  });
  withBin([], (xm, dir, logs) => {
    assert.equal(xm.anyBin(), null);
    assert.deepEqual(logs, []);
  });
});

test('binExists: any Xray core, or a specific one', () => {
  withBin([exe('xray-pattn')], (xm) => {
    assert.equal(xm.binExists(), true);
    assert.equal(xm.binExists('xray'), false);
    assert.equal(xm.binExists('xray-pattn'), true);
  });
});

test('validateWithFallback retries a plaintext-rejected config on the fork', async () => {
  const rejectMsg = 'vless without TLS or other encryption is prohibited unless the server address is a private IP or domain';
  assert.match(rejectMsg, PLAINTEXT_REJECT);
  await withBin([exe('xray'), exe('xray-pattn')], async (xm, dir, logs) => {
    const calls = [];
    xm.validate = async (cfg, id) => { calls.push(id); return id === 'xray' ? { ok: false, error: rejectMsg } : { ok: true }; };
    const r = await xm.validateWithFallback({}, 'xray');
    assert.deepEqual(r, { ok: true, engine: 'xray-pattn', fellBack: true });
    assert.deepEqual(calls, ['xray', 'xray-pattn']);
    assert.match(logs.at(-1), /Xray-PattN/);
  });
});

test('validateWithFallback reports a plaintext rejection when the fork is not installed', async () => {
  await withBin([exe('xray')], async (xm) => {
    xm.validate = async () => ({ ok: false, error: 'trojan without TLS is prohibited unless the server address is a private IP or domain' });
    const r = await xm.validateWithFallback({}, 'xray');
    assert.equal(r.ok, false);
    assert.equal(r.engine, 'xray');
    assert.equal(r.plaintextRejected, true);
  });
});

// A patterniha subscription server: its ClientHello fragmenter lives in the
// fork's `finalmask`, which the official 26.3.27 refuses — measured on all 44
// of the owner's finalmask servers (field report S1, fix 20).
const FINALMASK_CFG = {
  inbounds: [],
  outbounds: [{ tag: 'proxy', protocol: 'vless', streamSettings: { network: 'tcp', finalmask: { tcp: [{ type: 'fragment', settings: { packets: 'tlshello', length: '0-0' } }] } } }, { tag: 'direct', protocol: 'freedom' }]
};
const LENGTH_MIN = 'infra/conf: LengthMin can\'t be 0';

test('validateWithFallback: a finalmask config goes to the fork FIRST when it is installed — the official core is not asked', async () => {
  // Asked first, an official core older than 26.3.27 (the 23.05 feed's
  // 24.12.31) passes it — Xray ignores keys it does not know — and runs the
  // server with its mask silently dropped; a 26.3.27 refuses it, and that
  // failing -test (geo files loaded, on a Cortex-A7) was paid on every connect
  // (review of v1.16.1). README: such a config must run on PattN.
  await withBin([exe('xray'), exe('xray-pattn')], async (xm, dir, logs) => {
    const calls = [];
    xm.validate = async (cfg, id) => { calls.push(id); return { ok: true }; };   // an official core that would have passed it too
    const r = await xm.validateWithFallback(FINALMASK_CFG, 'xray');
    assert.deepEqual(r, { ok: true, engine: 'xray-pattn', fellBack: true });
    assert.deepEqual(calls, ['xray-pattn']);
    assert.match(logs.at(-1), /finalmask.*Xray-PattN/);
  });
});

test('validateWithFallback: …and what the fork refuses is the fork’s error (the official core knows even less)', async () => {
  await withBin([exe('xray'), exe('xray-pattn')], async (xm) => {
    const calls = [];
    xm.validate = async (cfg, id) => { calls.push(id); return { ok: false, error: 'infra/conf: bad finalmask' }; };
    assert.deepEqual(await xm.validateWithFallback(FINALMASK_CFG, 'xray'), { ok: false, engine: 'xray-pattn', error: 'infra/conf: bad finalmask', plaintextRejected: false });
    assert.deepEqual(calls, ['xray-pattn']);
  });
});

/**
 * A fake official core behind spawn(): `version` names `ver`, and `run -test`
 * says "Configuration OK." to ANY config — what a real Xray older than 26.3.27
 * does with a finalmask, a key it does not know (checked by the reviewer with
 * an unknown streamSettings key on 26.3.27 itself).
 */
function acceptingCore(ver, spawned) {
  return (bin, args) => {
    spawned.push([path.basename(bin), args.join(' ')]);
    const child = stubChild();
    const out = args.includes('version')
      ? `Xray ${ver} (Xray, Penetrates Everything.) Custom (go1.23.4 linux/arm)\nA unified platform for anti-censorship.\n`
      : `Xray ${ver} (Xray, Penetrates Everything.)\nConfiguration OK.\n`;
    setImmediate(() => { child.stdout.emit('data', Buffer.from(out)); child.emit('exit', 0); child.emit('close', 0); });
    return child;
  };
}

test('validateWithFallback, with a real -test and version run: an official 24.12.31 that says "Configuration OK." to a finalmask config is not trusted with it — the fork is asked for', async () => {
  await withBin([exe('xray')], async (xm) => {
    const spawned = [];
    fakeSpawn = acceptingCore('24.12.31', spawned);
    try {
      const r = await xm.validateWithFallback(FINALMASK_CFG, 'xray');
      assert.equal(r.ok, false, 'never run a finalmask server with its mask silently dropped');
      assert.equal(r.pattnNeeded, true, 'the "needs Xray-PattN" message and the download prompt');
      assert.equal(r.finalmaskIgnored, true);
      assert.equal(r.coreVersion, '24.12.31');
      assert.deepEqual(spawned.map(([b, a]) => [b, /-test/.test(a) ? 'test' : a]), [[exe('xray'), 'test'], [exe('xray'), 'version']]);
      // the same core with a plain config is fine: the version is not the question then
      spawned.length = 0;
      const plain = { inbounds: [], outbounds: [{ tag: 'proxy', protocol: 'vless', streamSettings: { network: 'tcp' } }] };
      assert.deepEqual(await xm.validateWithFallback(plain, 'xray'), { ok: true, engine: 'xray' });
    } finally { fakeSpawn = null; }
  });
  // …and with the fork installed the official core is not even spawned for it
  await withBin([exe('xray'), exe('xray-pattn')], async (xm) => {
    const spawned = [];
    fakeSpawn = acceptingCore('24.12.31', spawned);
    try {
      assert.deepEqual(await xm.validateWithFallback(FINALMASK_CFG, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
      assert.deepEqual(spawned.map(([b]) => b), [exe('xray-pattn')]);
    } finally { fakeSpawn = null; }
  });
});

test('validateWithFallback: …and says the fork is needed when it is not', async () => {
  await withBin([exe('xray')], async (xm) => {
    xm.validate = async () => ({ ok: false, error: LENGTH_MIN });
    xm.version = async () => '26.3.27';
    const r = await xm.validateWithFallback(FINALMASK_CFG, 'xray');
    assert.deepEqual(r, { ok: false, engine: 'xray', error: LENGTH_MIN, plaintextRejected: false, pattnNeeded: true });
  });
});

test('validateWithFallback: with no fork, an official core older than 26.3.27 that PASSES a finalmask config still needs the fork — it would drop the mask', async () => {
  await withBin([exe('xray')], async (xm) => {
    const calls = [];
    xm.validate = async (cfg, id) => { calls.push(id); return { ok: true }; };   // unknown keys are ignored: "Configuration OK."
    xm.version = async () => '24.12.31';
    const r = await xm.validateWithFallback(FINALMASK_CFG, 'xray');
    assert.equal(r.ok, false);
    assert.equal(r.engine, 'xray');
    assert.equal(r.pattnNeeded, true);
    assert.equal(r.finalmaskIgnored, true);
    assert.equal(r.coreVersion, '24.12.31');
    assert.match(r.error, /xray 24\.12\.31 does not know finalmask \(26\.3\.27 and newer do\)/);
  });
});

test('validateWithFallback: with no fork, an official core from 26.3.27 that accepts the finalmask runs it — and a config with none never asks the version', async () => {
  await withBin([exe('xray')], async (xm) => {
    let asked = 0;
    xm.validate = async () => ({ ok: true });
    xm.version = async () => { asked++; return '26.3.27'; };
    assert.deepEqual(await xm.validateWithFallback(FINALMASK_CFG, 'xray'), { ok: true, engine: 'xray' });
    assert.equal(asked, 1);
    const plain = { inbounds: [], outbounds: [{ tag: 'proxy', protocol: 'vless', streamSettings: { network: 'tcp' } }] };
    assert.deepEqual(await xm.validateWithFallback(plain, 'xray'), { ok: true, engine: 'xray' });
    assert.equal(asked, 1);
  });
});

test('validateWithFallback: the same words from a config with no finalmask are its own error (a freedom fragment), not a fork question', async () => {
  await withBin([exe('xray'), exe('xray-pattn')], async (xm) => {
    const calls = [];
    xm.validate = async (cfg, id) => { calls.push(id); return { ok: false, error: LENGTH_MIN }; };
    const plain = { inbounds: [], outbounds: [{ tag: 'proxy', protocol: 'vless', streamSettings: { network: 'tcp' } }] };
    assert.deepEqual(await xm.validateWithFallback(plain, 'xray'), { ok: false, engine: 'xray', error: LENGTH_MIN, plaintextRejected: false });
    assert.deepEqual(calls, ['xray']);
  });
});

test('validateWithFallback passes other errors through untouched', async () => {
  await withBin([exe('xray'), exe('xray-pattn')], async (xm) => {
    xm.validate = async () => ({ ok: false, error: 'infra/conf: unknown transport' });
    const r = await xm.validateWithFallback({}, 'xray');
    assert.deepEqual(r, { ok: false, engine: 'xray', error: 'infra/conf: unknown transport', plaintextRejected: false });
  });
});

test('validateWithFallback: a check that was killed stays flagged on every path — the caller must not take it for a verdict', async () => {
  const KILLED = { ok: false, killed: true, error: 'xray -test was killed (SIGKILL) — the config was not checked' };
  const PLAINTEXT = 'vless without TLS or other encryption is prohibited unless the server address is a private IP or domain';
  await withBin([exe('xray')], async (xm) => {
    xm.validate = async () => KILLED;
    assert.deepEqual(await xm.validateWithFallback({}, 'xray'), { ok: false, engine: 'xray', error: KILLED.error, plaintextRejected: false, killed: true });
    // a finalmask config on the official core, no fork: no "install Xray-PattN" either
    assert.deepEqual(await xm.validateWithFallback(FINALMASK_CFG, 'xray'), { ok: false, engine: 'xray', error: KILLED.error, plaintextRejected: false, killed: true });
  });
  await withBin([exe('xray'), exe('xray-pattn')], async (xm) => {
    xm.validate = async () => KILLED;
    assert.deepEqual(await xm.validateWithFallback(FINALMASK_CFG, 'xray'), { ok: false, engine: 'xray-pattn', error: KILLED.error, plaintextRejected: false, killed: true });
    // the official core refuses the plaintext, the fork's check is killed
    xm.validate = async (cfg, id) => (id === 'xray' ? { ok: false, error: PLAINTEXT } : KILLED);
    assert.deepEqual(await xm.validateWithFallback({}, 'xray'), { ok: false, engine: 'xray-pattn', error: KILLED.error, plaintextRejected: false, killed: true });
  });
});

/* -------------- v1.18: ECH asked of an official core too old to know it -------------- */

/**
 * A manager whose cores are stand-ins: `bins` are installed, `versions[id]` is
 * what `<core> version` says, and `-test` passes on the cores in `validOn`.
 * `calls` lists the cores each -test ran on; `logs` the log lines.
 */
function managerWith({ versions = {}, bins = [], validOn = [] } = {}) {
  const m = new XrayManager({ dataDir: os.tmpdir(), onLog: (line) => m.logs.push(line) });
  m.logs = [];
  m.calls = [];
  m.resolveBin = (id = 'xray') => (bins.includes(id) ? path.join(os.tmpdir(), exe(id)) : null);
  m.version = async (id = 'xray') => (versions[id] == null ? '' : versions[id]);
  m.validate = async (cfg, id) => { m.calls.push(id); return validOn.includes(id) ? { ok: true } : { ok: false, error: `infra/conf: refused by ${id}` }; };
  return m;
}

const ECH_CONFIG = { outbounds: [{ protocol: 'vless', streamSettings: { network: 'ws', security: 'tls',
  tlsSettings: { serverName: 'a.example', echConfigList: 'cloudflare-ech.com+udp://1.1.1.1' } } }] };

test('ECH on an official core older than 25.8.3 runs on Xray-PattN when it is installed', async () => {
  const m = managerWith({ versions: { xray: '25.1.30', 'xray-pattn': '26.9.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  const r = await m.validateWithFallback(ECH_CONFIG, 'xray');
  assert.deepEqual([r.ok, r.engine, r.fellBack], [true, 'xray-pattn', true]);
  assert.deepEqual(m.calls, ['xray-pattn'], 'the official core is not asked: it would pass the config and drop the ECH');
  assert.match(m.logs.at(-1), /uses ECH, which xray 25\.1\.30 does not know — running it on Xray-PattN/);
  // what the fork refuses is the fork's own error
  const n = managerWith({ versions: { xray: '25.1.30' }, bins: ['xray', 'xray-pattn'], validOn: [] });
  assert.deepEqual(await n.validateWithFallback(ECH_CONFIG, 'xray'), { ok: false, engine: 'xray-pattn', error: 'infra/conf: refused by xray-pattn', plaintextRejected: false });
});

test('ECH on an old official core with no fork is refused with the version in the answer', async () => {
  const m = managerWith({ versions: { xray: '25.1.30' }, bins: ['xray'], validOn: ['xray'] });
  const r = await m.validateWithFallback(ECH_CONFIG, 'xray');
  assert.equal(r.ok, false);
  assert.equal(r.echUnsupported, true);
  assert.equal(r.coreVersion, '25.1.30');
  assert.equal(r.engine, 'xray');
  assert.equal(r.plaintextRejected, false);
  assert.equal(r.error, 'xray 25.1.30 does not know ECH (25.8.3 and newer do) — it would connect without it');
  assert.deepEqual(m.calls, [], 'not even -test: that would say "Configuration OK."');
  // the router's opkg feed (24.12.31), and the release right before echSockopt
  for (const v of ['24.12.31', '25.8.2']) {
    const old = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.equal((await old.validateWithFallback(ECH_CONFIG, 'xray')).echUnsupported, true, v);
  }
});

test('ECH on 26.9.30, or on a core whose version cannot be read, takes the ordinary path', async () => {
  for (const v of ['26.9.30', '']) {
    const m = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    const r = await m.validateWithFallback(ECH_CONFIG, 'xray');
    assert.deepEqual([r.ok, r.engine], [true, 'xray']);
  }
  // 25.8.3 itself knows it
  const edge = managerWith({ versions: { xray: '25.8.3' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await edge.validateWithFallback(ECH_CONFIG, 'xray'), { ok: true, engine: 'xray' });
  assert.deepEqual(edge.calls, ['xray']);
  assert.equal(ECH_SINCE, '25.8.3');
});

test('ECH: a config without it is never asked the core’s version, and a config sent to Xray-PattN is the fork’s alone', async () => {
  const m = managerWith({ versions: { xray: '25.1.30', 'xray-pattn': '26.9.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  let asked = 0;
  m.version = async () => { asked++; return '25.1.30'; };
  const plain = { outbounds: [{ protocol: 'vless', streamSettings: { network: 'ws', security: 'tls', tlsSettings: { serverName: 'a.example' } } }] };
  assert.deepEqual(await m.validateWithFallback(plain, 'xray'), { ok: true, engine: 'xray' });
  assert.equal(asked, 0);
  assert.deepEqual(await m.validateWithFallback(ECH_CONFIG, 'xray-pattn'), { ok: true, engine: 'xray-pattn' });
  assert.equal(asked, 0);
});

test('usesEch: only a non-empty echConfigList counts', () => {
  assert.equal(usesEch(ECH_CONFIG), true);
  assert.equal(usesEch({ outbounds: [{ streamSettings: { tlsSettings: { echConfigList: '  ' } } }] }), false);
  assert.equal(usesEch({ outbounds: [{ streamSettings: { tlsSettings: {} } }] }), false);
  // the second hop of a chain carries it as much as the first; nothing at all is no ECH
  assert.equal(usesEch({ outbounds: [{ protocol: 'freedom' }, null, ECH_CONFIG.outbounds[0]] }), true);
  for (const none of [null, undefined, {}, { outbounds: null }, { outbounds: [{ streamSettings: { realitySettings: { serverName: 'r' } } }] }]) {
    assert.equal(usesEch(none), false, JSON.stringify(none));
  }
});

/* -------------- v1.25: MASQUE asked of a core too old to know it -------------- */

const MASQUE_OUT = { tag: 'proxy', protocol: 'masque', settings: { address: 'm.example', port: 443 },
  streamSettings: { network: 'masque', security: 'tls', tlsSettings: { serverName: 'm.example' }, masqueSettings: { user: 'u', pass: 'p' } } };
const MASQUE_CONFIG = { outbounds: [MASQUE_OUT, { tag: 'direct', protocol: 'freedom' }] };
const WARP_CONFIG = { outbounds: [Object.assign({}, MASQUE_OUT, { streamSettings: Object.assign({}, MASQUE_OUT.streamSettings, {
  masqueSettings: { warp: { privateKey: 'K', publicKey: 'P', address: ['172.16.0.2/32'] } } }) })] };

test('MASQUE on an official core older than 26.9.30, no other core: refused with the version it needs — not even -test, whose words name none', async () => {
  const m = managerWith({ versions: { xray: '26.3.27' }, bins: ['xray'], validOn: ['xray'] });
  const r = await m.validateWithFallback(MASQUE_CONFIG, 'xray');
  assert.deepEqual(r, { ok: false, engine: 'xray', masqueUnsupported: true, coreVersion: '26.3.27', need: '26.9.30', plaintextRejected: false,
    error: 'xray 26.3.27 does not know MASQUE (26.9.30 and newer do)' });
  assert.deepEqual(m.calls, []);
  // the router's opkg feed, and the release right before MASQUE
  for (const v of ['24.12.31', '25.1.30', '26.9.22']) {
    const old = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.equal((await old.validateWithFallback(MASQUE_CONFIG, 'xray')).masqueUnsupported, true, v);
  }
});

test('a WARP account needs 26.10.10: 26.9.30 would pass it (an unknown key) and dial WARP with no key — refused; a plain MASQUE server runs there', async () => {
  const m = managerWith({ versions: { xray: '26.9.30' }, bins: ['xray'], validOn: ['xray'] });
  const r = await m.validateWithFallback(WARP_CONFIG, 'xray');
  assert.deepEqual([r.ok, r.masqueUnsupported, r.coreVersion, r.need], [false, true, '26.9.30', '26.10.10']);
  assert.equal(r.error, 'xray 26.9.30 does not know MASQUE with a WARP account (26.10.10 and newer do)');
  assert.deepEqual(await m.validateWithFallback(MASQUE_CONFIG, 'xray'), { ok: true, engine: 'xray' });
  for (const v of ['26.10.10', '26.10.13', '27.1.1', '']) {
    const ok = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.deepEqual(await ok.validateWithFallback(WARP_CONFIG, 'xray'), { ok: true, engine: 'xray' }, v || 'a version that cannot be read: the ordinary path');
  }
  assert.deepEqual([MASQUE_SINCE, MASQUE_WARP_SINCE], ['26.9.30', '26.10.10']);
});

test('MASQUE on a core too old for it runs on the other Xray core when that one is new enough — either way round', async () => {
  const m = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.10.13' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await m.validateWithFallback(WARP_CONFIG, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
  assert.deepEqual(m.calls, ['xray-pattn']);
  assert.match(m.logs.at(-1), /needs Xray 26\.10\.10 or newer and Xray \(official\) is 26\.3\.27 — running it on Xray-PattN \(patterniha\) 26\.10\.13/);
  const p = managerWith({ versions: { xray: '26.10.10', 'xray-pattn': '26.9.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await p.validateWithFallback(MASQUE_CONFIG, 'xray-pattn'), { ok: true, engine: 'xray', fellBack: true });
  // what the other core refuses is its own error
  const n = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.10.13' }, bins: ['xray', 'xray-pattn'], validOn: [] });
  assert.deepEqual(await n.validateWithFallback(MASQUE_CONFIG, 'xray'), { ok: false, engine: 'xray-pattn', error: 'infra/conf: refused by xray-pattn', plaintextRejected: false });
  // the other one too old, or saying no version at all: refused, not tried
  for (const ov of ['26.9.22', '']) {
    const o = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': ov }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
    const r = await o.validateWithFallback(MASQUE_CONFIG, 'xray');
    assert.deepEqual([r.ok, r.engine, r.masqueUnsupported], [false, 'xray', true], ov);
    assert.deepEqual(o.calls, []);
  }
});

test('MASQUE’s own finalmask is the official core’s: it never sends the config to Xray-PattN — and a config without MASQUE never asks the version', async () => {
  const fm = { outbounds: [Object.assign({}, MASQUE_OUT, { streamSettings: Object.assign({}, MASQUE_OUT.streamSettings, { finalmask: { quicParams: { congestion: 'reno' } } }) })] };
  const m = managerWith({ versions: { xray: '26.10.10', 'xray-pattn': '26.10.13' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await m.validateWithFallback(fm, 'xray'), { ok: true, engine: 'xray' });
  assert.deepEqual(m.calls, ['xray']);
  let asked = 0;
  const q = managerWith({ versions: { xray: '26.3.27' }, bins: ['xray'], validOn: ['xray'] });
  q.version = async () => { asked++; return '26.3.27'; };
  assert.deepEqual(await q.validateWithFallback({ outbounds: [{ protocol: 'vless', streamSettings: { network: 'ws' } }] }, 'xray'), { ok: true, engine: 'xray' });
  assert.equal(asked, 0);
});

test('usesMasque / usesMasqueWarp: any MASQUE outbound, any WARP account on one', () => {
  assert.deepEqual([usesMasque(MASQUE_CONFIG), usesMasqueWarp(MASQUE_CONFIG)], [true, false]);
  assert.deepEqual([usesMasque(WARP_CONFIG), usesMasqueWarp(WARP_CONFIG)], [true, true]);
  // the second hop of a chain counts as much as the first
  assert.equal(usesMasqueWarp({ outbounds: [{ protocol: 'freedom' }, null, WARP_CONFIG.outbounds[0]] }), true);
  for (const none of [null, undefined, {}, { outbounds: null }, ECH_CONFIG]) {
    assert.deepEqual([usesMasque(none), usesMasqueWarp(none)], [false, false], JSON.stringify(none));
  }
});

test('startTest spawns the RESOLVED engine with that engine\'s own argv', async () => {
  // A temporary core with a DIFFERENT argv shape: the three real Xray-format
  // entries happen to share `run -c <cfg>`, so only this can tell a registry
  // lookup apart from a hardcoded argv.
  ENGINES['xray-argvprobe'] = {
    id: 'xray-argvprobe', label: 'argv probe', format: 'xray',
    exe: { win32: 'xray-argvprobe.exe', default: 'xray-argvprobe' },
    runArgs: (cfg) => ['serve', '--conf', cfg],
    testArgs: (cfg) => ['check', '--conf', cfg]
  };
  try {
    await withBin([exe('xray-argvprobe')], async (xm, dir) => {
      spawns.length = 0;
      fakeSpawn = () => stubChild();
      // 'xray' is not installed, so this resolves to the probe core
      const handle = await xm.startTest({ inbounds: [] }, 'xray');
      const [bin, args] = spawns[0];
      assert.equal(bin, path.join(dir, exe('xray-argvprobe')));
      assert.deepEqual(args.slice(0, 2), ['serve', '--conf']);
      assert.equal(path.dirname(args[2]), dir);
      assert.equal(fs.existsSync(args[2]), true, 'the temp config is written before the spawn');
      handle.cleanup();
      assert.equal(fs.existsSync(args[2]), false, 'cleanup removes the temp config');
    });
  } finally {
    delete ENGINES['xray-argvprobe'];
    fakeSpawn = null;
  }
});

test('startTest: cores started in the same millisecond get a config file each — one’s cleanup leaves the other’s', async () => {
  // The mux probes (mux.js) start up to three test cores at once: a shared
  // `test-<ms>.json` was overwritten by the next core's config before the
  // first core read it, and the first cleanup deleted the file of both.
  await withBin([exe('xray')], async (xm) => {
    spawns.length = 0;
    fakeSpawn = () => stubChild();
    const realNow = Date.now;
    Date.now = () => 1727000000000;
    try {
      const [a, b] = await Promise.all([xm.startTest({ inbounds: [{ port: 1 }] }, 'xray'), xm.startTest({ inbounds: [{ port: 2 }] }, 'xray')]);
      const [fa, fb] = spawns.map(([, args]) => args[args.length - 1]);
      assert.notEqual(fa, fb);
      assert.deepEqual([fa, fb].map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).inbounds[0].port), [1, 2], 'each core reads its own config');
      assert.match(path.basename(fa), /^test-[^/]+\.json$/, 'still a name the router’s orphan sweep knows as ours');
      a.cleanup();
      assert.equal(fs.existsSync(fb), true, 'the other core’s config is still there');
      b.cleanup();
      assert.equal(fs.existsSync(fb), false);
    } finally {
      Date.now = realNow;
      fakeSpawn = null;
    }
  });
});

test('startTest resolves quietly — a batch ping must not repeat the fallback warning', async () => {
  // Only the fork is installed, so every latency test on a default-'xray' setup
  // falls back. "Ping all" over 40 servers used to log 40 identical warnings.
  await withBin([exe('xray-pattn')], async (xm, dir, logs) => {
    fakeSpawn = () => stubChild();
    try {
      const a = await xm.startTest({ inbounds: [] }, 'xray');
      const b = await xm.startTest({ inbounds: [] }, 'xray');
      a.cleanup(); b.cleanup();
      assert.deepEqual(logs, [], 'the latency-test path must not warn, once per server or at all');

      // the connect path still tells the user which core actually ran
      assert.equal(xm.resolveEngine('xray').id, 'xray-pattn');
      assert.equal(logs.length, 1);
      assert.match(logs.at(-1), /not found.*using xray-pattn/);
    } finally {
      fakeSpawn = null;
    }
  });
});

test('version(): drain the banner after exit before choosing a SOCKS format', async () => {
  await withBin([exe('xray')], async (xm) => {
    const child = stubChild();
    fakeSpawn = () => child;
    try {
      const cfg = { outbounds: [{ protocol: 'socks', settings: { address: '192.0.2.5', port: 1081 } }] };
      const pending = xm.forCore(cfg, 'xray');
      child.emit('exit', 0);
      child.stdout.emit('data', Buffer.from('Xray 24.12.31 (linux/arm)\n'));
      child.emit('close', 0);
      const adapted = await pending;
      assert.equal(xm._versions.xray, '24.12.31');
      assert.deepEqual(adapted.outbounds[0].settings.servers, [{ address: '192.0.2.5', port: 1081 }]);
    } finally { fakeSpawn = null; }
  });
});

test('validate: a missing version and a legacy SOCKS rejection get one verified retry', async () => {
  await withBin([exe('xray')], async (xm) => {
    const cfg = { outbounds: [{ protocol: 'socks', settings: { address: '192.0.2.5', port: 1081 } }] };
    const probes = ['', '24.12.31'];
    const checks = [];
    xm.version = async (id) => (xm._versions[id] = probes.shift());
    xm._validate = async c => {
      checks.push(c);
      return c.outbounds[0].settings.servers ? { ok: true } : { ok: false, error: 'proxy/socks: 0 target server' };
    };
    assert.equal((await xm.validate(cfg, 'xray')).ok, true);
    assert.equal(checks.length, 2);
    assert.deepEqual(xm.forCoreNow(cfg, 'xray'), checks[1]);
    assert.equal(xm._versions.xray, '24.12.31');
  });
});

test('version(): a spawn error is final — the timeout can not overwrite it', async (t) => {
  await withBin([exe('xray')], async (xm) => {
    const child = stubChild();
    fakeSpawn = () => child;
    try {
      const p = xm.version('xray');
      child.emit('error', new Error('spawn ENOENT'));
      assert.equal(await p, '');
      // A delayed banner and close cannot override the spawn error.
      child.stdout.emit('data', Buffer.from('Xray 24.12.31'));
      child.emit('close', 0);
      assert.deepEqual(xm._versions, {}, 'nothing may be cached after an error');
    } finally {
      fakeSpawn = null;
    }
  });
});

/* --------------- a core that cannot be spawned must not kill us --------------- */

test('startTest rejects when the core cannot be spawned instead of crashing the app', async () => {
  // Reproduces the real failure: spawn() succeeds as a call, then the child
  // emits 'error' because the binary is missing or not executable. With no
  // listener Node re-throws that as an uncaught exception, which took the whole
  // process down — a latency test against a half-installed core was enough.
  await withBin([exe('xray')], async (xm) => {
    const child = stubChild();
    fakeSpawn = () => child;
    try {
      const p = xm.startTest({ inbounds: [], outbounds: [] }, 'xray');
      const err = Object.assign(new Error('spawn xray ENOENT'), { code: 'ENOENT' });
      setTimeout(() => child.emit('error', err), 10);
      await assert.rejects(() => p, /ENOENT/);
    } finally {
      fakeSpawn = null;
    }
  });
});

/* --------------------------- the validation cache --------------------------- */

const exit0 = () => { const p = stubChild(); setImmediate(() => p.emit('exit', 0)); return p; };

test('validate: an identical config on the same core is not spawned twice; forgetVersions() clears it', async () => {
  // A reconnect after a network change rebuilds the identical config, and
  // `-test` costs 1-6 s of the connect each time.
  await withBin([exe('xray')], async (xm) => {
    const before = spawns.length;
    fakeSpawn = exit0;
    try {
      const cfg = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true });
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true, cached: true });
      assert.equal(spawns.length - before, 1, 'one -test run for two identical validations');
      // a different config is a different fact
      await xm.validate(Object.assign({}, cfg, { log: { loglevel: 'warning' } }), 'xray');
      assert.equal(spawns.length - before, 2);
      xm.forgetVersions();
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true });
      assert.equal(spawns.length - before, 3, 'a re-downloaded core forgets every pass');
    } finally { fakeSpawn = null; }
  });
});

test('validate: a rejected config is never cached', async () => {
  await withBin([exe('xray')], async (xm) => {
    const before = spawns.length;
    fakeSpawn = () => { const p = stubChild(); setImmediate(() => { p.stderr.emit('data', Buffer.from('Failed to start: bad thing')); p.emit('exit', 1); }); return p; };
    try {
      const cfg = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };
      assert.equal((await xm.validate(cfg, 'xray')).ok, false);
      assert.equal((await xm.validate(cfg, 'xray')).ok, false);
      assert.equal(spawns.length - before, 2);
    } finally { fakeSpawn = null; }
  });
});

test('validate: an old core that does not know -test passes UNVERIFIED and is not cached', async () => {
  await withBin([exe('xray')], async (xm) => {
    const before = spawns.length;
    fakeSpawn = () => { const p = stubChild(); setImmediate(() => { p.stderr.emit('data', Buffer.from('flag provided but not defined: -test')); p.emit('exit', 2); }); return p; };
    try {
      const cfg = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true, unverified: true });
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true, unverified: true });
      assert.equal(spawns.length - before, 2);
    } finally { fakeSpawn = null; }
  });
});

test('validate: the -test deadline is the caller’s (6 s by default) — a run past it passes UNVERIFIED and says so at warn', async () => {
  // The router asks for ~30 s: on a Cortex-A7 a -test past 6 s counted as a
  // pass, and a config the core refuses then reached start() — whose 1.2 s
  // grace hides a slow refusal (field report S2, fix 20).
  assert.equal(new XrayManager({ dataDir: os.tmpdir() }).testTimeoutMs, 6000);
  assert.equal(new XrayManager({ dataDir: os.tmpdir(), testTimeoutMs: 30000 }).testTimeoutMs, 30000);
  await withBin([exe('xray')], async (xm) => {
    const logs = [];
    xm.onLog = (line, level) => logs.push([level, line]);
    xm.testTimeoutMs = 40;
    let killed = 0;
    fakeSpawn = () => { const p = stubChild(); p.kill = () => { killed++; }; return p; };   // never exits by itself
    try {
      const cfg = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };
      const t0 = Date.now();
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true, unverified: true });
      assert.ok(Date.now() - t0 < 3000, 'the deadline given, not the default');
      assert.equal(killed, 1, 'the run is ended');
      assert.ok(logs.some(([lvl, l]) => lvl === 'warn' && /did not finish its config check within 0\.04 s — the config was not verified/.test(l)), JSON.stringify(logs));
    } finally { fakeSpawn = null; }
  });
});

test('validate: an old core that does not know -test passes UNVERIFIED with a warn line too', async () => {
  await withBin([exe('xray')], async (xm) => {
    const logs = [];
    xm.onLog = (line, level) => logs.push([level, line]);
    fakeSpawn = () => { const p = stubChild(); setImmediate(() => { p.stderr.emit('data', Buffer.from('flag provided but not defined: -test')); p.emit('exit', 2); }); return p; };
    try {
      assert.deepEqual(await xm.validate({ inbounds: [] }, 'xray'), { ok: true, unverified: true });
      assert.ok(logs.some(([lvl, l]) => lvl === 'warn' && /does not know -test — the config was not verified/.test(l)), JSON.stringify(logs));
    } finally { fakeSpawn = null; }
  });
});

test('validate: the key follows the core file — a replaced binary is checked again', async () => {
  await withBin([exe('xray')], async (xm, dir) => {
    const before = spawns.length;
    fakeSpawn = exit0;
    try {
      const cfg = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };
      await xm.validate(cfg, 'xray');
      const bin = path.join(dir, exe('xray'));
      const t = new Date(Date.now() + 5000);
      fs.utimesSync(bin, t, t);                       // "re-downloaded": a new mtime
      assert.deepEqual(await xm.validate(cfg, 'xray'), { ok: true });
      assert.equal(spawns.length - before, 2);
    } finally { fakeSpawn = null; }
  });
});

// What `xray run -test` prints before it loads the geo files (checked on a local
// xray 26.3.27 by the v1.16.1 re-review). A check killed after it leaves only
// this, and its last line — the one extractXrayError picks — is no verdict.
const TEST_BANNER = 'Xray 26.3.27 (Xray, Penetrates Everything.) Custom (go1.26.1 linux/arm)\n'
  + 'A unified platform for anti-censorship.\n'
  + '[Info] infra/conf/serial: Reading config: &{Name:/etc/irnetfree/test-cfg-1.json Format:json}\n';
/** A -test that prints `out` (on stdout, or the stream named) and then ends with (code, signal). */
const endsWith = (out, code, signal, stream = 'stdout') => () => {
  const p = stubChild();
  setImmediate(() => { p[stream].emit('data', Buffer.from(out)); p.emit('exit', code, signal); });
  return p;
};
const TEST_CFG = { log: { loglevel: 'none' }, inbounds: [], outbounds: [] };

test('validate: a -test killed by a signal after its banner (the kernel\'s OOM killer on a 512 MB router) is no verdict — it says it was killed, is flagged, and is not cached', async () => {
  // was: { ok:false, error:'[Info] infra/conf/serial: Reading config: …' }, which the
  // router's service took for the core refusing the config and waited 10 minutes on
  await withBin([exe('xray')], async (xm) => {
    const before = spawns.length;
    fakeSpawn = endsWith(TEST_BANNER, null, 'SIGKILL');
    try {
      const r = await xm.validate(TEST_CFG, 'xray');
      assert.equal(r.ok, false);
      assert.equal(r.killed, true);
      assert.match(r.error, /^xray(\.exe)? -test was killed \(SIGKILL\) — the config was not checked$/);
      assert.equal((await xm.validate(TEST_CFG, 'xray')).killed, true);
      assert.equal(spawns.length - before, 2, 'never cached');
    } finally { fakeSpawn = null; }
  });
});

test('validate: …and so is a -test that Go\'s own runtime ended out of memory (exit 2) — either form the runtime prints', async () => {
  const heap = 'fatal error: runtime: out of memory\n\nruntime stack:\nruntime.throw({0x1c2d4f3, 0x16})\n\t/usr/local/go/src/runtime/panic.go:1023 +0x4c\n\ngoroutine 1 [running]:\nmain.main()\n';
  const block = 'runtime: out of memory: cannot allocate 4194304-byte block (3866624 in use)\nfatal error: out of memory\n\ngoroutine 1 [running]:\nruntime.throw({0x1c2d4f3, 0xd})\n\t/usr/local/go/src/runtime/panic.go:1023 +0x4c\n';
  await withBin([exe('xray')], async (xm) => {
    try {
      for (const tail of [heap, block]) {
        fakeSpawn = endsWith(TEST_BANNER + tail, 2, null, 'stderr');
        const r = await xm.validate(TEST_CFG, 'xray');
        assert.equal(r.ok, false);
        assert.equal(r.killed, true, tail);
        assert.match(r.error, /^xray(\.exe)? -test ran out of memory \(.*out of memory.*\) — the config was not checked$/);
      }
      // the core's own verdict after the same banner stays one: "Failed to start", exit 23
      fakeSpawn = endsWith(TEST_BANNER + 'Failed to start: main: failed to load config files: [/etc/irnetfree/test-cfg-1.json] > infra/conf: unknown transport protocol: foo\n', 23, null);
      const refused = await xm.validate(TEST_CFG, 'xray');
      assert.deepEqual(refused, { ok: false, error: 'infra/conf: unknown transport protocol: foo' });
    } finally { fakeSpawn = null; }
  });
});

test('getFreePorts hands out n distinct loopback ports', async () => {
  const ports = await getFreePorts(5);
  assert.equal(ports.length, 5);
  assert.equal(new Set(ports).size, 5, 'distinct: ' + ports.join(','));
  for (const p of ports) assert.ok(p > 0 && p < 65536);
  assert.deepEqual(await getFreePorts(0), []);
});

test('binDirs never yields a relative directory outside Electron', () => {
  // process.resourcesPath is undefined in plain Node; the old
  // path.join(undefined || '', 'bin') was the relative `bin`, which resolved
  // against the spawned child's cwd and made every headless latency test ENOENT.
  const saved = process.resourcesPath;
  delete process.resourcesPath;
  try {
    const xm = new XrayManager({ dataDir: os.tmpdir() });
    for (const d of xm.binDirs()) assert.ok(path.isAbsolute(d), 'relative bin dir: ' + d);
    assert.ok(xm.binDirs().some(d => d === path.join(__dirname, '..', 'bin')), 'the bundled bin/ is still there');
  } finally {
    if (saved !== undefined) process.resourcesPath = saved;
  }
});

test('a late exit or error from an old core cannot stop its replacement', async () => {
  await withBin([exe('xray')], async xm => {
    const old = stubChild();
    const current = stubChild();
    const statuses = [];
    xm.onStatus = status => statuses.push(status);
    fakeSpawn = () => old;
    try {
      const starting = xm.start({ inbounds: [], outbounds: [] }, 'xray');
      // Reproduce the state after bounded stop and replacement, without
      // waiting for a real process to ignore a termination request.
      xm.proc = current;
      old.emit('exit', 0);
      await assert.rejects(starting, /startup/);
      old.emit('error', new Error('late old error'));
      assert.equal(xm.proc, current);
      assert.equal(xm.running, true);
      assert.deepEqual(statuses, [], 'the replacement must not be reported stopped');
    } finally { fakeSpawn = null; }
  });
});

test('recentLines: the last lines the core that was started last printed — for a core that dies after its grace period', async () => {
  // The router's connect waits ~9 s for the SOCKS port after start() returned;
  // a core that dies in that window must be reported with its own words
  // (field report fix 20), not as "has not opened … starting the gateway anyway".
  await withBin([exe('xray')], async (xm) => {
    const first = stubChild();
    const second = stubChild();
    let n = 0;
    fakeSpawn = () => (n++ === 0 ? first : second);
    try {
      assert.deepEqual(xm.recentLines(), [], 'nothing started yet');
      const a = xm.start({ inbounds: [] }, 'xray');
      first.stdout.emit('data', Buffer.from('Xray 26.3.27 started\n'));
      await a;
      first.stderr.emit('data', Buffer.from('\n  line one  \r\nline two\nline three\n'));
      assert.deepEqual(xm.recentLines(2), ['line two', 'line three']);
      first.emit('exit', 2, null);
      assert.deepEqual(xm.recentLines(), ['Xray 26.3.27 started', 'line one', 'line two', 'line three'], 'still there once it has exited');
      const b = xm.start({ inbounds: [] }, 'xray');
      first.stdout.emit('data', Buffer.from('a late line from the old core\n'));
      await b;
      assert.deepEqual(xm.recentLines(), [], 'a new start begins empty, and the old core’s late output is not mixed in');
    } finally { fakeSpawn = null; }
  });
});

test('start rejects a spawn failure promptly and does not keep the failed child', async () => {
  await withBin([exe('xray')], async xm => {
    const child = stubChild();
    fakeSpawn = () => child;
    try {
      const starting = xm.start({ inbounds: [], outbounds: [] }, 'xray');
      child.emit('error', new Error('spawn ENOENT'));
      await assert.rejects(starting, /ENOENT/);
      assert.equal(xm.proc, null);
      assert.equal(xm.running, false);
    } finally { fakeSpawn = null; }
  });
});

/* ------------------- core log flood control (v1.18, spec §4) ------------------- */
// The router's field report: hundreds of identical WebSocket dial errors in the
// same milliseconds, each one a line through syslog and the window's log on a
// slow CPU. A repeated core line (timestamp and connection id aside) is
// forwarded at most 5 times per 10 s; the rest become one "×N more" line.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// what Xray prints: a timestamp, the level, the connection id, the message
const DIAL_EOF = (ts, id) => `2026/10/05 12:00:${ts} [Warning] [${id}] app/proxyman/outbound: failed to process outbound traffic > proxy/vless/outbound: failed to find an available destination > transport/internet/websocket: failed to dial WebSocket > EOF`;
const DIAL_KEY = '[Warning] app/proxyman/outbound: failed to process outbound traffic > proxy/vless/outbound: failed to find an available destination > transport/internet/websocket: failed to dial WebSocket > EOF';

test('floodKey: the timestamp and the [connection id] are not part of what is compared', () => {
  assert.equal(floodKey(DIAL_EOF('01.123456', 2394738294)), DIAL_KEY);
  assert.equal(floodKey(DIAL_EOF('59.000001', 17)), DIAL_KEY);
  assert.equal(floodKey('2026/10/05 12:00:01 [Info] [42] proxy/vless/outbound: tunneling request to tcp:a.example:443 via 93.184.216.18:2087'),
    '[Info] proxy/vless/outbound: tunneling request to tcp:a.example:443 via 93.184.216.18:2087');
  // the rest of the line stays: another destination is another line, an address in brackets is not an id
  assert.notEqual(floodKey('2026/10/05 12:00:01 [Info] [1] dial tcp:a.example:443'), floodKey('2026/10/05 12:00:01 [Info] [1] dial tcp:b.example:443'));
  assert.equal(floodKey('[2001:db8::1]:443 refused'), '[2001:db8::1]:443 refused');
  assert.equal(floodKey('  plain line  '), 'plain line');
});

test('floodGate: six identical lines in the window — five forwarded, then one "×1 more" line when the window closes', async () => {
  const out = [];
  const gate = floodGate((line, level) => out.push([level, line]), { windowMs: 80 });
  for (let i = 0; i < 6; i++) gate.line(DIAL_EOF('0' + i + '.000001', 1000 + i), 'log');
  assert.deepEqual(out.map(([, l]) => l), [0, 1, 2, 3, 4].map((i) => DIAL_EOF('0' + i + '.000001', 1000 + i)), 'the first five as the core wrote them');
  await sleep(160);
  assert.deepEqual(out.at(-1), ['log', '×1 more: ' + DIAL_KEY]);
  assert.equal(out.length, 6);
  // a new window: the line is forwarded again
  gate.line(DIAL_EOF('09.000001', 99), 'log');
  assert.equal(out.length, 7);
  assert.equal(out.at(-1)[1], DIAL_EOF('09.000001', 99));
});

test('floodGate: …or as soon as the next different line arrives, before that line', () => {
  const out = [];
  const gate = floodGate((line, level) => out.push([level, line]), { windowMs: 60000 });
  for (let i = 0; i < 8; i++) gate.line(DIAL_EOF('01.0', i), 'warn');
  gate.line('2026/10/05 12:00:02 [Info] [77] something else', 'log');
  assert.deepEqual(out.slice(5), [['warn', '×3 more: ' + DIAL_KEY], ['log', '2026/10/05 12:00:02 [Info] [77] something else']]);
  gate.flush();
  assert.equal(out.length, 7, 'nothing left to say');
});

test('floodGate: two lines storming together are each held, and each said once the window closes', async () => {
  const out = [];
  const gate = floodGate((line) => out.push(line), { windowMs: 80 });
  const pipe = (id) => `2026/10/05 12:00:01.5 [Warning] [${id}] transport/internet/websocket: failed to dial WebSocket > write: broken pipe`;
  for (let i = 0; i < 20; i++) { gate.line(DIAL_EOF('01.0', i), 'log'); gate.line(pipe(i), 'log'); }
  assert.equal(out.length, 10, 'five of each');
  await sleep(160);
  assert.deepEqual(out.slice(10).sort(), ['×15 more: ' + DIAL_KEY, '×15 more: [Warning] transport/internet/websocket: failed to dial WebSocket > write: broken pipe'].sort());
});

test('the running core’s output goes through the gate: five of a storm, the count, then the next line — the crash report keeps every line', async () => {
  await withBin([exe('xray')], async (xm) => {
    const child = stubChild();
    fakeSpawn = () => child;
    const logs = [];
    xm.onLog = (line, level) => logs.push([level, line]);
    try {
      const started = xm.start({ inbounds: [] }, 'xray');
      child.stdout.emit('data', Buffer.from([0, 1, 2, 3, 4, 5].map((i) => DIAL_EOF('01.00000' + i, 500 + i)).join('\n') + '\n'));
      child.stdout.emit('data', Buffer.from('2026/10/05 12:00:02.000001 [Info] [9] proxy/vless/outbound: tunneling request to tcp:b.example:443\n'));
      await started;
      const core = logs.filter(([, l]) => !/^Starting /.test(l));
      assert.equal(core.length, 7);
      assert.deepEqual(core.slice(5), [['log', '×1 more: ' + DIAL_KEY], ['log', '2026/10/05 12:00:02.000001 [Info] [9] proxy/vless/outbound: tunneling request to tcp:b.example:443']]);
      assert.equal(xm.recentLines(10).filter((l) => l.endsWith('> EOF')).length, 6, 'a crash is still reported with the core’s own lines');
    } finally { fakeSpawn = null; }
  });
});

test('what was held is said before the core’s exit is', async () => {
  await withBin([exe('xray')], async (xm) => {
    const child = stubChild();
    fakeSpawn = () => child;
    const logs = [];
    xm.onLog = (line) => logs.push(line);
    try {
      const started = xm.start({ inbounds: [] }, 'xray');
      await started.catch(() => {}).then(() => {});   // past the grace: a running core
      child.stdout.emit('data', Buffer.from([0, 1, 2, 3, 4, 5, 6].map((i) => DIAL_EOF('03.0', i)).join('\n')));
      child.emit('exit', 1, null);
      const tail = logs.slice(-2);
      assert.deepEqual(tail, ['×2 more: ' + DIAL_KEY, 'xray exited (code=1 signal=-)']);
    } finally { fakeSpawn = null; }
  });
});

/* ------- v1.31: an ECH outbound asked of a core too old to hand it the query's host ------- */

const { ECH_OUTBOUND_SINCE, usesEchOutbound } = require('../src/main/xrayManager');
const ECH_OUT_CONFIG = { outbounds: [
  { tag: 'proxy', protocol: 'vless', streamSettings: { network: 'ws', security: 'tls',
    tlsSettings: { serverName: 'a.example', echConfigList: 'cloudflare-ech.com+h2c://1.1.1.1/dns-query', echSockopt: { dialerProxy: 'ech-1' } } } },
  { tag: 'ech-1', protocol: 'direct', settings: { redirect: '1.1.1.1:443' }, streamSettings: { security: 'tls', tlsSettings: { serverName: 'www.microsoft.com' } } }
] };

test('an ECH outbound on an official core older than 26.10.10, no other core: refused with the version it needs', async () => {
  assert.equal(ECH_OUTBOUND_SINCE, '26.10.10');
  for (const v of ['26.3.27', '26.9.30']) {
    const m = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    const r = await m.validateWithFallback(ECH_OUT_CONFIG, 'xray');
    assert.deepEqual(r, { ok: false, engine: 'xray', echOutboundUnsupported: true, coreVersion: v, need: '26.10.10', plaintextRejected: false,
      error: `xray ${v} cannot dial the ECH query through its own outbound (26.10.10 and newer can)` });
    assert.deepEqual(m.calls, []);
  }
  for (const v of ['26.10.10', '26.10.17', '']) {
    const ok = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.deepEqual(await ok.validateWithFallback(ECH_OUT_CONFIG, 'xray'), { ok: true, engine: 'xray' }, v || 'no version read: the ordinary path');
  }
});

test('an ECH outbound on a core too old for it runs on the other Xray core when that one is new enough', async () => {
  const m = managerWith({ versions: { xray: '26.9.30', 'xray-pattn': '26.10.13' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await m.validateWithFallback(ECH_OUT_CONFIG, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
  assert.match(m.logs.at(-1), /ECH outbound needs Xray 26\.10\.10 or newer and Xray \(official\) is 26\.9\.30 — running it on Xray-PattN \(patterniha\) 26\.10\.13/);
  const o = managerWith({ versions: { xray: '26.9.30', 'xray-pattn': '26.9.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.equal((await o.validateWithFallback(ECH_OUT_CONFIG, 'xray')).echOutboundUnsupported, true);
});

test('usesEchOutbound: only an echSockopt that dials through an outbound counts', () => {
  assert.equal(usesEchOutbound(ECH_OUT_CONFIG), true);
  assert.equal(usesEchOutbound(ECH_CONFIG), false);
  assert.equal(usesEchOutbound({ outbounds: [{ streamSettings: { tlsSettings: { echSockopt: { interface: 'Wi-Fi' } } } }] }), false);
  for (const none of [null, undefined, {}, { outbounds: null }]) assert.equal(usesEchOutbound(none), false);
});

/* ------- a group asked of a core whose loopback still copies through a pipe of its own (before 26.4.25) ------- */

const { GROUP_LOOPBACK_SINCE, runsGroup } = require('../src/main/xrayManager');
/** A config that runs a group: the builder's map beside it, never in what is written (configBuilder.expandGroups). */
function groupConfig(extra = {}) {
  const cfg = { inbounds: [], outbounds: [{ tag: 'proxy', protocol: 'loopback', settings: { inboundTag: 'proxy~in' } },
    { tag: 'proxy~gm0', protocol: 'vless', streamSettings: { network: 'ws', security: 'tls' } }, { tag: 'direct', protocol: 'freedom' }], ...extra };
  Object.defineProperty(cfg, 'groupTags', { value: [{ tag: 'proxy', groupId: 'grp-g', name: 'G', members: [{ id: 'a' }] }], enumerable: false });
  return cfg;
}
const OLD_GROUP = (v) => ({ ok: true, engine: 'xray', groupCoreOld: true, coreVersion: v, need: '26.4.25' });

test('a group on an official core older than 26.4.25, no other core: it runs there, and the answer says which version it needs', async () => {
  assert.equal(GROUP_LOOPBACK_SINCE, '26.4.25');
  for (const v of ['26.3.27', '25.1.30', '24.12.31']) {
    const m = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.deepEqual(await m.validateWithFallback(groupConfig(), 'xray'), OLD_GROUP(v), v);
    assert.deepEqual(m.calls, ['xray'], 'checked on the core it runs on — a group is no refusal');
  }
  for (const v of ['26.4.25', '26.10.21', '']) {
    const ok = managerWith({ versions: { xray: v }, bins: ['xray'], validOn: ['xray'] });
    assert.deepEqual(await ok.validateWithFallback(groupConfig(), 'xray'), { ok: true, engine: 'xray' }, v || 'no version read: the ordinary path');
  }
  // no group, the same old core: nothing to say
  const plain = managerWith({ versions: { xray: '26.3.27' }, bins: ['xray'], validOn: ['xray'] });
  assert.deepEqual(await plain.validateWithFallback({ outbounds: [{ tag: 'proxy', protocol: 'vless' }] }, 'xray'), { ok: true, engine: 'xray' });
  // a refusal stays the refusal it was
  const no = managerWith({ versions: { xray: '26.3.27' }, bins: ['xray'], validOn: [] });
  assert.deepEqual(await no.validateWithFallback(groupConfig(), 'xray'), { ok: false, engine: 'xray', error: 'infra/conf: refused by xray', plaintextRejected: false });
});

test('a group on a core too old for it runs on the other Xray core when that one is new enough, said in the log', async () => {
  const m = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.10.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await m.validateWithFallback(groupConfig(), 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
  assert.deepEqual(m.calls, ['xray-pattn']);
  assert.match(m.logs.at(-1), /runs a group, and Xray \(official\) 26\.3\.27 can cut short the end of a download through it \(fixed in Xray 26\.4\.25\) — running it on Xray-PattN \(patterniha\) 26\.10\.22/);
  // the other one as old: stays, said
  const o = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.3.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await o.validateWithFallback(groupConfig(), 'xray'), OLD_GROUP('26.3.27'));
  assert.deepEqual(o.calls, ['xray']);
  // the other one refuses the config: the old core runs it rather than nothing
  const r = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.10.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray'] });
  assert.deepEqual(await r.validateWithFallback(groupConfig(), 'xray'), OLD_GROUP('26.3.27'));
  assert.deepEqual(r.calls, ['xray-pattn', 'xray']);
  // the other one installed with no version read: not moved
  const u = managerWith({ versions: { xray: '26.3.27' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await u.validateWithFallback(groupConfig(), 'xray'), OLD_GROUP('26.3.27'));
});

test('a group on an old Xray-PattN moves to a new official core — but never a config carrying the fork’s finalmask', async () => {
  const m = managerWith({ versions: { xray: '26.10.21', 'xray-pattn': '26.3.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await m.validateWithFallback(groupConfig(), 'xray-pattn'), { ok: true, engine: 'xray', fellBack: true });
  const fm = groupConfig({ outbounds: [...groupConfig().outbounds, FINALMASK_CFG.outbounds[0]] });
  const f = managerWith({ versions: { xray: '26.10.21', 'xray-pattn': '26.3.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await f.validateWithFallback(fm, 'xray-pattn'), { ok: true, engine: 'xray-pattn', groupCoreOld: true, coreVersion: '26.3.1', need: '26.4.25' });
  assert.deepEqual(f.calls, ['xray-pattn'], 'the official core is not asked: it refuses the fork’s values');
});

test('the core another gate moved the run to is the one a group is judged on', async () => {
  // the plaintext server the official core refuses runs on the fork: judged by the fork's version
  const m = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.3.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray-pattn'] });
  m.validate = async (cfg, id) => { m.calls.push(id); return id === 'xray' ? { ok: false, error: 'VLESS without TLS is prohibited' } : { ok: true }; };
  assert.deepEqual(await m.validateWithFallback(groupConfig(), 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true, groupCoreOld: true, coreVersion: '26.3.1', need: '26.4.25' });
  // an ECH outbound moved it to a fork new enough for both: nothing to say
  const n = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.10.22' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await n.validateWithFallback(groupConfig({ outbounds: [...groupConfig().outbounds, ...ECH_OUT_CONFIG.outbounds] }), 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
  assert.match(n.logs.at(-1), /ECH outbound needs Xray 26\.10\.10/);
});

test('runsGroup: only the builder’s map of groups counts', () => {
  assert.equal(runsGroup(groupConfig()), true);
  for (const none of [null, undefined, {}, { groupTags: null }, { groupTags: [] }, { outbounds: [{ protocol: 'loopback' }] }]) assert.equal(runsGroup(none), false);
});

/* ------- v1.41: Xray-PattN's dialMode (OOB bytes) and merge mask — only PattN 26.10.27 and newer run them ------- */

const { PATTN_OOB_SINCE, pattnOobNeeds, pattnOobWhat } = require('../src/main/xrayManager');
const oobConfig = (sockopt, finalmask) => ({ inbounds: [], outbounds: [
  { tag: 'proxy', protocol: 'vless', streamSettings: Object.assign({ network: 'ws', security: 'tls' }, sockopt ? { sockopt } : {}, finalmask ? { finalmask } : {}) },
  { tag: 'direct', protocol: 'freedom' }] });
const DIAL_CFG = oobConfig({ dialMode: 'oob.0' });
const MERGE_CFG = oobConfig(null, { tcp: [{ type: 'merge', settings: { times: 100, delayMs: 30, maxBytes: 16384 } }] });

test('pattnOobNeeds: a non-empty sockopt.dialMode on any outbound, a merge TCP mask — in that order; nothing else counts', () => {
  assert.equal(PATTN_OOB_SINCE, '26.10.27');
  assert.deepEqual(pattnOobNeeds(DIAL_CFG), ['dialMode']);
  assert.deepEqual(pattnOobNeeds(MERGE_CFG), ['merge']);
  assert.deepEqual(pattnOobNeeds(oobConfig({ dialMode: 'oob.0,32', tcpFastOpen: true }, { tcp: [{ type: 'fragment' }, { type: 'merge' }] })), ['dialMode', 'merge']);
  // a chain's hop (or any outbound) carrying it: the config's all the same
  assert.deepEqual(pattnOobNeeds({ outbounds: [{ tag: 'proxy', protocol: 'vless' }, { tag: 'proxy~hop1', protocol: 'trojan', streamSettings: { sockopt: { dialMode: 'oob.1', dialerProxy: 'x' } } }] }), ['dialMode']);
  for (const none of [null, undefined, {}, { outbounds: null }, { outbounds: [null, { streamSettings: null }] }, FINALMASK_CFG, oobConfig({ dialMode: '' }), oobConfig({ dialMode: '  ' }),
    oobConfig({ tcpFastOpen: true }), oobConfig(null, { udp: [{ type: 'merge' }] }), oobConfig(null, { tcp: [{ type: 'fragment' }] })]) {
    assert.deepEqual(pattnOobNeeds(none), [], JSON.stringify(none));
  }
  assert.equal(pattnOobWhat(['dialMode']), 'dialMode oob');
  assert.equal(pattnOobWhat(['merge']), 'the merge mask');
  assert.equal(pattnOobWhat(['dialMode', 'merge']), 'dialMode oob and the merge mask');
  assert.equal(pattnOobWhat(['dialMode', 'merge'], 'fa'), 'dialMode oob و ماسک merge');
});

test('dialMode / the merge mask asked of the official core: run on Xray-PattN 26.10.27+ — the official core never asked (it would dial without them) — and on PattN when asked of it', async () => {
  for (const [cfg, what] of [[DIAL_CFG, 'dialMode oob'], [MERGE_CFG, 'the merge mask']]) {
    for (const v of ['26.10.27', '26.11.1', '']) {
      const m = managerWith({ versions: { xray: '26.10.31', 'xray-pattn': v }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
      assert.deepEqual(await m.validateWithFallback(cfg, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true }, v || 'no version read: the fork’s -test decides');
      assert.deepEqual(m.calls, ['xray-pattn']);
      assert.equal(m.logs.at(-1), `This config carries ${what} (Xray-PattN's own) — running it on Xray-PattN (patterniha)`);
      const p = managerWith({ versions: { 'xray-pattn': v }, bins: ['xray', 'xray-pattn'], validOn: ['xray-pattn'] });
      assert.deepEqual(await p.validateWithFallback(cfg, 'xray-pattn'), { ok: true, engine: 'xray-pattn' });
      assert.deepEqual([p.calls, p.logs], [['xray-pattn'], []]);
    }
  }
  // what the fork refuses is its own error
  const n = managerWith({ versions: { 'xray-pattn': '26.11.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray'] });
  assert.deepEqual(await n.validateWithFallback(DIAL_CFG, 'xray'), { ok: false, engine: 'xray-pattn', error: 'infra/conf: refused by xray-pattn', plaintextRejected: false });
  // a group of such servers, on an old official core: the fork it moved to stays (it is newer than every other need)
  const g = managerWith({ versions: { xray: '26.3.27', 'xray-pattn': '26.11.1' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  const grouped = groupConfig();
  grouped.outbounds[1].streamSettings.sockopt = { dialMode: 'oob.0' };
  assert.deepEqual(await g.validateWithFallback(grouped, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true });
  // sing-box: no such key in its config, no question
  const sb = managerWith({ bins: ['xray', 'sing-box'], validOn: ['sing-box'] });
  assert.deepEqual(await sb.validateWithFallback(DIAL_CFG, 'sing-box'), { ok: true, engine: 'sing-box' });
});

test('dialMode / the merge mask on a Xray-PattN older than 26.10.27: refused in plain words — update it — never -tested (it passes there and fails every dial)', async () => {
  for (const asked of ['xray', 'xray-pattn']) {
    for (const v of ['26.10.22', '26.9.1']) {
      const m = managerWith({ versions: { xray: '26.10.31', 'xray-pattn': v }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
      assert.deepEqual(await m.validateWithFallback(DIAL_CFG, asked), { ok: false, engine: 'xray-pattn', pattnOutdated: true, pattnOob: ['dialMode'], coreVersion: v, need: '26.10.27',
        plaintextRejected: false, error: `Xray-PattN ${v} does not know dialMode oob (26.10.27 and newer do) — update it under Required files` }, `${asked} ${v}`);
      assert.deepEqual(m.calls, []);
      const both = oobConfig({ dialMode: 'oob.0' }, MERGE_CFG.outbounds[0].streamSettings.finalmask);
      assert.match((await m.validateWithFallback(both, asked)).error, /^Xray-PattN 2\S+ does not know dialMode oob and the merge mask \(26\.10\.27 and newer do\)/);
    }
  }
});

test('dialMode / the merge mask with no Xray-PattN installed: pattnNeeded — install it — the official core never asked', async () => {
  const m = managerWith({ versions: { xray: '26.10.31' }, bins: ['xray'], validOn: ['xray'] });
  assert.deepEqual(await m.validateWithFallback(DIAL_CFG, 'xray'), { ok: false, engine: 'xray', pattnNeeded: true, pattnOob: ['dialMode'], need: '26.10.27', plaintextRejected: false,
    error: "this server's dialMode oob is Xray-PattN's (26.10.27 and newer) — the official core ignores dialMode and would dial without it; install Xray-PattN under Required files" });
  const r = await m.validateWithFallback(MERGE_CFG, 'xray-pattn');   // asked of PattN, not there: the official core is what resolves
  assert.deepEqual([r.ok, r.engine, r.pattnNeeded, r.pattnOob], [false, 'xray', true, ['merge']]);
  assert.match(r.error, /the merge mask is Xray-PattN's \(26\.10\.27 and newer\) — the official core does not know it; install Xray-PattN/);
  assert.deepEqual(m.calls, []);
  // the same core with neither: the ordinary path
  assert.deepEqual(await m.validateWithFallback(oobConfig({ tcpFastOpen: true }), 'xray'), { ok: true, engine: 'xray' });
});

/* ------------- plan 02 W10: the start grace ends when the core says it started ------------- */

const { START_GRACE_MS, STARTED_LINE, socksInboundOf, untilListening } = require('../src/main/xrayManager');

test('W10: the core’s "started" line ends the 1.2 s grace; with none the full grace stands; a crash inside it is still the start’s error', async () => {
  assert.equal(START_GRACE_MS, 1200, 'the cap is the old window');
  for (const line of ['2026/12/03 10:00:00.123456 [Warning] core: Xray 26.3.27 started', 'Xray 25.8.3 started', 'INFO[0000] sing-box started (0.12s)']) {
    assert.ok(STARTED_LINE.test(line), line);
  }
  for (const line of ['Xray 26.3.27 (Xray, Penetrates Everything.) 2ad3b3e (go1.24.4 windows/amd64)', 'A unified platform for anti-censorship.',
    'Starting xray.exe with config.json', '[Warning] core: Xray 26.3.27 is starting', 'Failed to start: main: failed to load config files']) {
    assert.ok(!STARTED_LINE.test(line), line);
  }
  await withBin([exe('xray')], async (xm) => {
    const statuses = [];
    xm.onStatus = (s) => statuses.push(s);
    // said at 30 ms: the start is over then, not at 1.2 s
    let child = stubChild();
    fakeSpawn = () => child;
    try {
      let t0 = Date.now();
      const quick = xm.start({ inbounds: [] }, 'xray');
      setTimeout(() => child.stdout.emit('data', Buffer.from('Xray 26.3.27 (Xray, Penetrates Everything.)\n2026/12/03 10:00:00 [Warning] core: Xray 26.3.27 started\n')), 30);
      assert.equal(await quick, true);
      assert.ok(Date.now() - t0 < 900, `took ${Date.now() - t0} ms`);
      assert.deepEqual(statuses, ['running']);
      // after it, an exit is a drop like any other — not the start's error
      child.emit('exit', 1, null);
      assert.deepEqual(statuses, ['running', 'stopped']);
      // a core that says nothing (log level error / none): the whole window
      child = stubChild();
      t0 = Date.now();
      assert.equal(await xm.start({ inbounds: [] }, 'xray'), true);
      assert.ok(Date.now() - t0 >= START_GRACE_MS - 50, `took ${Date.now() - t0} ms`);
      child.emit('exit', 0, null);
      // a crash before the line: the core's own words, as before
      child = stubChild();
      const bad = xm.start({ inbounds: [] }, 'xray');
      setTimeout(() => { child.stdout.emit('data', Buffer.from('Failed to start: app/proxyman/inbound: failed to listen TCP on 10808 > bind: address already in use\n')); child.emit('exit', 255, null); }, 20);
      await assert.rejects(bad, /address already in use/);
    } finally { fakeSpawn = null; }
  });
});

test('W10: a test core is measured once its SOCKS port answers, not after a fixed 500 ms', async () => {
  assert.deepEqual(socksInboundOf({ inbounds: [{ tag: 'http-in', protocol: 'http', port: 2 }, { tag: 'x', protocol: 'socks', port: 3 }, { tag: 'socks-in', protocol: 'socks', port: 4 }] }), { port: 4 });
  assert.deepEqual(socksInboundOf({ inbounds: [{ protocol: 'socks', port: 7 }] }), { port: 7 });
  assert.equal(socksInboundOf({ inbounds: [{ port: 1 }] }), null);
  assert.equal(socksInboundOf({}), null);
  const net = require('node:net');
  const [port] = await getFreePorts(1);
  // nothing listening: the cap
  let t0 = Date.now();
  assert.equal(await untilListening(port, 150), false);
  assert.ok(Date.now() - t0 >= 140);
  // a listener that comes up at 80 ms is seen within a poll or two, not at the cap
  const srv = net.createServer((s) => s.destroy());
  setTimeout(() => srv.listen(port, '127.0.0.1'), 80);
  t0 = Date.now();
  try {
    assert.equal(await untilListening(port, 3000), true);
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  } finally { srv.close(); }
});

/* ------------- plan 02 W5: the connect's loopback ports kept while they are free ------------- */

test('W5: portKeeper hands back the last pair while both are free, a new pair when either is taken', async () => {
  const { portKeeper, portIsFree } = require('../src/main/xrayManager');
  let fresh = 0;
  const taken = new Set();
  const k = portKeeper({ fresh: async (n) => { fresh++; return Array.from({ length: n }, (_, i) => 40000 + fresh * 10 + i); }, isFree: async (p) => !taken.has(p) });
  const a = await k.take(2);
  assert.deepEqual(a, [40010, 40011]);
  assert.deepEqual(await k.take(2), a, 'free: the same two');
  assert.equal(fresh, 1);
  taken.add(40011);   // the old core still holds one (a server switch over a live core)
  const b = await k.take(2);
  assert.deepEqual(b, [40020, 40021]);
  taken.clear();
  assert.deepEqual(await k.take(2), b, 'the new pair is the one kept from then on');
  assert.deepEqual(await k.take(3), [40030, 40031, 40032], 'another count: fresh');
  const broken = portKeeper({ fresh: async () => [1, 2], isFree: async () => { throw new Error('x'); } });
  await broken.take(2);
  assert.deepEqual(await broken.take(2), [1, 2]);
  // the real check: a listening port is not free, a closed one is
  const net = require('node:net');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  assert.equal(await portIsFree(port), false);
  await new Promise((r) => srv.close(r));
  assert.equal(await portIsFree(port), true);
});

/* ------------- v1.48.1: every config is written for the core that runs it (coreCompat.js) ------------- */

test('start, a latency test and a config check hand the core the outbound form ITS version takes — flat with multiplex on 26.12.15, nested on a 2025 core — and say a Mux it cannot have', async () => {
  const nested = () => ({ inbounds: [], outbounds: [
    { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'a.example.com', port: 443, users: [{ id: 'uuid-a', encryption: 'none' }] }] }, streamSettings: { network: 'ws' }, mux: { enabled: true, concurrency: 8 } },
    { tag: 'out-b', protocol: 'trojan', settings: { servers: [{ address: 'b.example.com', port: 443, password: 'pw' }] }, mux: { enabled: true, concurrency: 8 } },
    { tag: 'direct', protocol: 'freedom', settings: {} }
  ] });
  const said = 'Xray 26.12.15 (Xray, Penetrates Everything.)\n2026/12/14 10:00:00 [Warning] core: Xray 26.12.15 started\n';
  await withBin([exe('xray')], async (xm, dir, logs) => {
    let child = stubChild();
    const written = [];
    fakeSpawn = (bin, args) => { const f = args.find((a) => /\.json$/.test(a)); if (f) written.push(JSON.parse(fs.readFileSync(f, 'utf8'))); return child; };
    try {
      // the version already known (every start but the first after a launch): no turn of the event loop before the spawn
      xm._versions.xray = '26.12.15';
      const cfg = nested();
      const before = JSON.stringify(cfg);
      const n = spawns.length;
      const started = xm.start(cfg, 'xray');
      assert.equal(spawns.length, n + 1, 'spawned in the tick start() was called in');
      setTimeout(() => child.stdout.emit('data', Buffer.from(said)), 10);
      assert.equal(await started, true);
      assert.equal(JSON.stringify(cfg), before, 'the caller’s config is not changed: the app goes on reading it nested');
      const [vless, trojan] = written.at(-1).outbounds;
      assert.deepEqual(vless.settings, { address: 'a.example.com', port: 443, id: 'uuid-a', encryption: 'none', multiplex: { concurrency: 8, maxInnerConns: 8 } });
      assert.deepEqual(trojan.settings, { address: 'b.example.com', port: 443, password: 'pw' });
      assert.ok(!('mux' in vless) && !('mux' in trojan));
      assert.deepEqual(JSON.parse(fs.readFileSync(xm.currentConfigPath, 'utf8')), written.at(-1), 'the file the core runs');
      assert.equal(logs.filter((l) => /^Mux is left off for out-b \(trojan\): this core 26\.12\.15 has Mux for VLESS and VMess only/.test(l)).length, 1, JSON.stringify(logs));
      child.emit('exit', 0, null);

      // a latency test's throwaway core: the same form, and no line in the log (a ping-all would say it per server)
      child = stubChild();
      const lines = logs.length;
      const t = await xm.startTest(nested(), 'xray');
      assert.deepEqual(written.at(-1).outbounds[0].settings.multiplex, { concurrency: 8, maxInnerConns: 8 });
      assert.equal(logs.slice(lines).filter((l) => /Mux is left off/.test(l)).length, 0);
      t.cleanup();

      // a core from before the flat form: the nested one, the outbound's own mux
      child = stubChild();
      xm._versions.xray = '25.9.11';
      const old = xm.start(nested(), 'xray');
      setTimeout(() => child.stdout.emit('data', Buffer.from(said.replace(/26\.12\.15/g, '25.9.11'))), 10);
      assert.equal(await old, true);
      assert.deepEqual(written.at(-1), nested());
      child.emit('exit', 0, null);
    } finally { fakeSpawn = null; }
  });
});
