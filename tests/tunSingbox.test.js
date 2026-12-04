'use strict';
/**
 * The sing-box TUN backend. Nothing here starts a TUN: the child process and
 * every shell command are stubbed (the xrayManager.test.js pattern), so the
 * tests pin the config sing-box is handed, the argv it is spawned with, the
 * netsh/networksetup lines around it, and the macOS scripts nobody can run
 * on this machine.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// Both modules destructure child_process at require time, so the stubs go in
// first. `fakeSpawn` stands in for sing-box / taskkill; `answer` for every
// execFile-based helper (powershell, netsh, route, networksetup).
const cp = require('node:child_process');
const realSpawn = cp.spawn;
const realExecFile = cp.execFile;
let fakeSpawn = null;
const spawns = [];
cp.spawn = (...args) => { spawns.push(args); return fakeSpawn ? fakeSpawn(...args) : realSpawn(...args); };
const execs = [];
let answer = null;
cp.execFile = (cmd, args, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = undefined; }
  if (!answer) return realExecFile(cmd, args, opts, cb);
  execs.push([cmd, args]);
  let out;
  try { out = answer(cmd, args); } catch (e) { return process.nextTick(() => cb(e, '', e.message)); }
  process.nextTick(() => cb(null, out, ''));
};

const {
  TunSingbox, buildTunConfig, buildMacSetupScript, buildMacTeardownScript,
  TUN_IF, TUN_PEER4, TUN_PEER6
} = require('../src/main/tunSingbox');
const { isOwnTunInterface } = require('../src/main/tunPlatform');

function stubChild() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.pid = 4242;
  p.kill = () => {};
  return p;
}

/** A fake spawn: the first child is "sing-box"; a later `taskkill` spawn makes it exit. */
function killable() {
  let child = null;
  return (cmd) => {
    const c = stubChild();
    if (!child) child = c;
    else if (cmd === 'taskkill') process.nextTick(() => child.emit('exit', null, 'SIGKILL'));
    return c;
  };
}

function canned(table) {
  execs.length = 0;
  spawns.length = 0;
  answer = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    for (const [re, out] of table) if (re.test(line)) return out;
    return '';
  };
}
const execLines = () => execs.map(([c, a]) => [c, ...a].join(' '));
/** The adapter-DNS netsh lines per family, each in the order it ran (the families run side by side: W6). */
const netshByFamily = () => {
  const netsh = execs.filter(([c]) => c === 'netsh').map(([, a]) => a);
  return { ip: netsh.filter((a) => a[1] === 'ip'), ipv6: netsh.filter((a) => a[1] === 'ipv6') };
};

/** A fake bin dir with the given files, removed after the (async) body. */
async function withBin(files, platform, fn) {
  spawns.length = 0;
  execs.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-test-'));
  for (const f of files) fs.writeFileSync(path.join(dir, f), '');
  const logs = [];
  const tun = new TunSingbox({ extraDirs: [dir], onLog: (line, level) => logs.push([level, line]), platform, lang: 'en' });
  tun.dirs = () => [dir];
  // The adapter wait reads Node's interface list first (plan 02 W6). Never this
  // machine's — the owner's live IRNetFree adapter would answer for the fake —
  // and the PowerShell poll at once, so the tests below see it run as before.
  tun.listInterfaces = () => ({});
  tun.adapterFallbackMs = 0;
  try { return await fn(tun, dir, logs); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); fakeSpawn = null; answer = null; }
}

/* ------------------------------ buildTunConfig ------------------------------ */

test('buildTunConfig: the shape that passed `sing-box check`, byte-stable', () => {
  const cfg = buildTunConfig({ socksPort: 10808 });
  assert.equal(JSON.stringify(cfg), JSON.stringify({
    log: { level: 'warn', timestamp: false },
    inbounds: [{
      type: 'tun', tag: 'tun-in', interface_name: 'IRNetFree',
      address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      mtu: 1500, auto_route: true, strict_route: false, stack: 'system',
      route_exclude_address: []
    }],
    outbounds: [{ type: 'socks', tag: 'socks-out', server: '127.0.0.1', server_port: 10808, version: '5' }],
    route: { final: 'socks-out', auto_detect_interface: true }
  }));
  assert.equal(TUN_IF, 'IRNetFree');
  assert.equal(TUN_PEER4, '172.19.0.2');
  assert.equal(TUN_PEER6, 'fdfe:dcba:9876::2');
});

test('buildTunConfig: strict_route follows `strict`; socks port lands on socks-out', () => {
  assert.equal(buildTunConfig({ socksPort: 1 }).inbounds[0].strict_route, false);
  assert.equal(buildTunConfig({ socksPort: 1, strict: true }).inbounds[0].strict_route, true);
  assert.equal(buildTunConfig({ socksPort: 61080 }).outbounds[0].server_port, 61080);
});

test('buildTunConfig: route_exclude_address gets /32 for v4, /128 for v6, CIDRs untouched', () => {
  const cfg = buildTunConfig({ socksPort: 1, excludeIps: ['1.2.3.4', '2001:db8::1', '5.6.7.0/24', ' 9.9.9.9 '] });
  assert.deepEqual(cfg.inbounds[0].route_exclude_address, ['1.2.3.4/32', '2001:db8::1/128', '5.6.7.0/24', '9.9.9.9/32']);
});

test('buildTunConfig: the v6 address stays even with ipv6:false — v6 must never bypass the TUN', () => {
  for (const ipv6 of [false, true]) {
    const inb = buildTunConfig({ socksPort: 1, ipv6 }).inbounds[0];
    assert.deepEqual(inb.address, ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'], `ipv6:${ipv6}`);
  }
});

test('buildTunConfig: stack and mtu are tunable; the matrix ipv6 × strict × exclude is 8 distinct configs', () => {
  const inb = buildTunConfig({ socksPort: 1, stack: 'gvisor', mtu: 9000 }).inbounds[0];
  assert.equal(inb.stack, 'gvisor');
  assert.equal(inb.mtu, 9000);
  const seen = new Set();
  for (const ipv6 of [false, true]) for (const strict of [false, true]) for (const excludeIps of [[], ['1.2.3.4', '2001:db8::1']]) {
    seen.add(JSON.stringify(buildTunConfig({ socksPort: 10808, ipv6, strict, excludeIps })));
  }
  assert.equal(seen.size, 4, 'ipv6 changes nothing in the sing-box config (Xray answers no AAAA instead)');
});

test('buildTunConfig: without an interface name the key is omitted (darwin: sing-tun only accepts utunN)', () => {
  const inb = buildTunConfig({ socksPort: 1, interfaceName: null }).inbounds[0];
  assert.equal('interface_name' in inb, false);
  assert.deepEqual(Object.keys(inb), ['type', 'tag', 'address', 'mtu', 'auto_route', 'strict_route', 'stack', 'route_exclude_address']);
});

/* ------------------------------ buildTunConfig: apps (task 10a) ------------------------------ */

test('buildTunConfig: apps off — null, mode neither exclude/only, or no usable name — is byte-stable with today\'s output', () => {
  const base = JSON.stringify(buildTunConfig({ socksPort: 10808 }));
  assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: null })), base, 'apps: null');
  assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: [] } })), base, 'no names');
  assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['', '  '] } })), base, 'only blank names');
  assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode: 'off', names: ['x.exe'] } })), base, 'unknown mode');
});

test('buildTunConfig: apps exclude — trims/dedupes names keeping first occurrence and order, DNS rule ahead of it', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['Telegram.exe', ' steam.exe ', 'Telegram.exe'] } });
  assert.deepEqual(cfg.route.rules, [
    { port: 53, outbound: 'socks-out' },
    { process_name: ['Telegram.exe', 'steam.exe'], outbound: 'direct' }
  ]);
  assert.equal(cfg.route.final, 'socks-out');
  assert.deepEqual(cfg.outbounds.map(o => o.tag), ['socks-out', 'direct']);
});

test('buildTunConfig: a name that is not a string is dropped, never stringified into the rule', () => {
  // '[object Object]' / '42' would be a rule matching nothing while the log says
  // per-app routing is on — the builder drops them instead of coercing them.
  const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: [{}, 42, 'chrome.exe'] } });
  assert.deepEqual(cfg.route.rules[1].process_name, ['chrome.exe']);
});

test('buildTunConfig: apps only — the named apps are the only ones sent into the tunnel', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'only', names: ['chrome.exe'] } });
  assert.deepEqual(cfg.route.rules, [
    { port: 53, outbound: 'socks-out' },
    { process_name: ['chrome.exe'], outbound: 'socks-out' }
  ]);
  assert.equal(cfg.route.final, 'direct');
  assert.deepEqual(cfg.outbounds.map(o => o.tag), ['socks-out', 'direct']);
});

test('buildTunConfig: with apps active, route key order is final, auto_detect_interface, rules', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['chrome.exe'] } });
  assert.deepEqual(Object.keys(cfg.route), ['final', 'auto_detect_interface', 'rules']);
});

test('writeConfig: opts.apps rides into buildTunConfig — rules present when set, absent when not', () => {
  const tun = new TunSingbox({ extraDirs: [], onLog: () => {} });
  const { cfgFile: withAppsFile } = tun.writeConfig(10808, [], { apps: { mode: 'exclude', names: ['chrome.exe'] } }, 'IRNetFree');
  const withApps = JSON.parse(fs.readFileSync(withAppsFile, 'utf8'));
  assert.deepEqual(withApps.route.rules, [
    { port: 53, outbound: 'socks-out' },
    { process_name: ['chrome.exe'], outbound: 'direct' }
  ]);
  tun.removeWork();

  const { cfgFile: noAppsFile } = tun.writeConfig(10808, [], {}, 'IRNetFree');
  const noApps = JSON.parse(fs.readFileSync(noAppsFile, 'utf8'));
  assert.equal('rules' in noApps.route, false, 'no apps opt → no rules');
  tun.removeWork();
});

/* ------------------------------ buildTunConfig: per-app configs (tunAppTargets.js) ------------------------------ */

const PER_APP = {
  mode: 'exclude',
  names: ['Telegram.exe', 'chrome.exe', 'steam.exe', 'firefox.exe', 'code.exe', 'Discord.exe'],
  to: { 'Telegram.exe': 'pa-0', 'steam.exe': 'block', 'firefox.exe': 'pa-1', 'code.exe': 'tunnel', 'Discord.exe': 'pa-0' },
  loopbacks: [{ tag: 'pa-0', port: 41300 }, { tag: 'pa-1', port: 41301 }]
};

test('buildTunConfig: per-app configs — DNS first, then one rule per route in the order the apps first reach it', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: PER_APP });
  assert.deepEqual(cfg.route.rules, [
    // every app's lookup still goes to the tunnel's resolver first — the adapter's resolver is the peer
    { port: 53, outbound: 'socks-out' },
    { process_name: ['Telegram.exe', 'Discord.exe'], outbound: 'pa-0' },
    { process_name: ['chrome.exe'], outbound: 'direct' },          // not in `to`: exclude's own route
    { process_name: ['steam.exe'], action: 'reject' },
    { process_name: ['firefox.exe'], outbound: 'pa-1' },
    { process_name: ['code.exe'], outbound: 'socks-out' }
  ]);
  assert.equal(cfg.route.final, 'socks-out', 'every unlisted app rides the connection');
  // each loopback once, after direct, pointing at its port; nothing else
  assert.deepEqual(cfg.outbounds, [
    { type: 'socks', tag: 'socks-out', server: '127.0.0.1', server_port: 10808, version: '5' },
    { type: 'direct', tag: 'direct' },
    { type: 'socks', tag: 'pa-0', server: '127.0.0.1', server_port: 41300, version: '5' },
    { type: 'socks', tag: 'pa-1', server: '127.0.0.1', server_port: 41301, version: '5' }
  ]);
});

test('buildTunConfig: per-app in "only" mode — an app the map does not name rides the connection; the rest goes direct', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'only', names: ['a.exe', 'b.exe', 'c.exe'], to: { 'b.exe': 'pa-0', 'c.exe': 'direct' }, loopbacks: [{ tag: 'pa-0', port: 41300 }] } });
  assert.deepEqual(cfg.route.rules, [
    { port: 53, outbound: 'socks-out' },
    { process_name: ['a.exe'], outbound: 'socks-out' },
    { process_name: ['b.exe'], outbound: 'pa-0' },
    { process_name: ['c.exe'], outbound: 'direct' }
  ]);
  assert.equal(cfg.route.final, 'direct');
});

test('buildTunConfig: a `pa-<n>` with no usable loopback is blocked — never the connection, never a port nobody named', () => {
  for (const loopbacks of [undefined, [], [{ tag: 'pa-1', port: 41301 }], [{ tag: 'pa-0', port: 0 }], [{ tag: 'pa-0', port: '41300' }], [{ tag: 'lu-tp-0', port: 41300 }], 'pa-0']) {
    const cfg = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['a.exe'], to: { 'a.exe': 'pa-0' }, loopbacks } });
    assert.deepEqual(cfg.route.rules[1], { process_name: ['a.exe'], action: 'reject' }, JSON.stringify(loopbacks));
    assert.ok(!cfg.outbounds.some(o => o.tag === 'pa-0'), JSON.stringify(loopbacks));
  }
  // a route word the builder does not know is blocked the same way
  const odd = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['a.exe'], to: { 'a.exe': 'srv-1' } } });
  assert.deepEqual(odd.route.rules[1], { process_name: ['a.exe'], action: 'reject' });
});

test('buildTunConfig: legacyBlock (a sing-box older than 1.11) blocks with the `block` outbound instead of the reject action', () => {
  const cfg = buildTunConfig({ socksPort: 10808, apps: PER_APP, legacyBlock: true });
  assert.deepEqual(cfg.route.rules[3], { process_name: ['steam.exe'], outbound: 'block' });
  assert.deepEqual(cfg.outbounds[cfg.outbounds.length - 1], { type: 'block', tag: 'block' });
  // without a blocked app there is no block outbound at all
  const none = buildTunConfig({ socksPort: 10808, apps: { mode: 'exclude', names: ['a.exe'], to: { 'a.exe': 'tunnel' } }, legacyBlock: true });
  assert.ok(!none.outbounds.some(o => o.type === 'block'));
});

test('buildTunConfig: `to` absent — the per-app output of before, byte for byte, whatever loopbacks or legacyBlock say', () => {
  for (const mode of ['exclude', 'only']) {
    const before = JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode, names: ['chrome.exe', 'Telegram.exe'] } }));
    assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode, names: ['chrome.exe', 'Telegram.exe'], loopbacks: [{ tag: 'pa-0', port: 41300 }] }, legacyBlock: true })), before, mode);
    for (const to of [null, [], 'pa-0']) {
      assert.equal(JSON.stringify(buildTunConfig({ socksPort: 10808, apps: { mode, names: ['chrome.exe', 'Telegram.exe'], to } })), before, `${mode} to=${JSON.stringify(to)}`);
    }
  }
});

test('singboxVersionOf: no binary, or one that is not there, is no version', () => {
  const { singboxVersionOf } = require('../src/main/tunSingbox');
  assert.equal(singboxVersionOf(''), '');
  assert.equal(singboxVersionOf(null), '');
  assert.equal(singboxVersionOf(path.join(os.tmpdir(), 'irnf-no-such-sing-box-' + process.pid)), '');
});

test('singboxBefore: only a version read off the binary and older than the mark is "before"', () => {
  const { singboxBefore } = require('../src/main/tunSingbox');
  assert.equal(singboxBefore('1.10.7', [1, 11]), true);
  assert.equal(singboxBefore('sing-box version 1.9.0', [1, 11]), true);
  assert.equal(singboxBefore('0.9.9', [1, 11]), true);
  for (const v of ['1.11.0', '1.13.14', '1.14.4', '2.0.0', '1.15.0-alpha.10']) assert.equal(singboxBefore(v, [1, 11]), false, v);
  for (const v of ['', null, undefined, 'unknown']) assert.equal(singboxBefore(v, [1, 11]), false, String(v));
});

test('writeConfig: per-app routes ride into the config; the binary is asked its version only when there are any', () => {
  const tun = new TunSingbox({ extraDirs: [], onLog: () => {} });
  const asked = [];
  tun.singboxVersion = (bin) => { asked.push(bin); return '1.14.4'; };
  const { cfgFile } = tun.writeConfig(10808, [], { apps: PER_APP }, 'IRNetFree');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.deepEqual(cfg.route.rules[3], { process_name: ['steam.exe'], action: 'reject' });
  assert.ok(cfg.outbounds.some(o => o.tag === 'pa-1' && o.server_port === 41301));
  tun.removeWork();
  const n = asked.length;
  tun.writeConfig(10808, [], { apps: { mode: 'exclude', names: ['a.exe'] } }, 'IRNetFree');
  tun.removeWork();
  // dnsModeFor asks once per config; the per-app part asks nothing more without routes
  assert.equal(asked.length - n, 1);
  tun.singboxVersion = () => '1.10.7';
  const { cfgFile: oldFile } = tun.writeConfig(10808, [], { apps: PER_APP }, 'IRNetFree');
  assert.deepEqual(JSON.parse(fs.readFileSync(oldFile, 'utf8')).route.rules[3], { process_name: ['steam.exe'], outbound: 'block' });
  tun.removeWork();
});

/* ------------------------------ udp_timeout: the router's UDP session lifetime (v1.16.2) ------------------------------ */

test('buildTunConfig: udpTimeout (whole seconds) becomes the TUN inbound\'s udp_timeout, a JSON number, after every other key', () => {
  const inb = buildTunConfig({ socksPort: 30808, udpTimeout: 120 }).inbounds[0];
  assert.equal(inb.udp_timeout, 120);
  assert.equal(typeof inb.udp_timeout, 'number', 'a number: every sing-box from 1.7.8 to 1.14 reads it as seconds (UDPTimeoutCompat)');
  assert.deepEqual(Object.keys(inb), ['type', 'tag', 'interface_name', 'address', 'mtu', 'auto_route', 'strict_route', 'stack', 'route_exclude_address', 'udp_timeout']);
});

test('buildTunConfig: without a usable udpTimeout the output is byte-stable with v1.16.1 (no key)', () => {
  const base = JSON.stringify(buildTunConfig({ socksPort: 10808 }));
  for (const v of [undefined, null, 0, -5, 1.5, '120', '2m', NaN, Infinity, true]) {
    const cfg = buildTunConfig({ socksPort: 10808, udpTimeout: v });
    assert.equal('udp_timeout' in cfg.inbounds[0], false, String(v));
    assert.equal(JSON.stringify(cfg), base, String(v));
  }
});

test('writeConfig: udpTimeout reaches the config only when the router composes this backend — a desktop caller cannot set it', () => {
  const desk = new TunSingbox({ extraDirs: [], onLog: () => {} });
  const { cfgFile: deskFile } = desk.writeConfig(10808, [], { udpTimeout: 120 }, 'IRNetFree');
  assert.equal('udp_timeout' in JSON.parse(fs.readFileSync(deskFile, 'utf8')).inbounds[0], false, 'composedBy null: ignored');
  desk.removeWork();
  const router = new TunSingbox({ extraDirs: [], onLog: () => {}, composedBy: 'openwrt' });
  const { cfgFile: routerFile } = router.writeConfig(30808, [], { udpTimeout: 120 }, 'IRNetFree');
  assert.equal(JSON.parse(fs.readFileSync(routerFile, 'utf8')).inbounds[0].udp_timeout, 120);
  router.removeWork();
  const { cfgFile: plainFile } = router.writeConfig(30808, [], {}, 'IRNetFree');
  assert.equal('udp_timeout' in JSON.parse(fs.readFileSync(plainFile, 'utf8')).inbounds[0], false, 'the router passes it; none given, none written');
  router.removeWork();
});

/* ------------------------------ surface ------------------------------ */

test('the surface task 2 wires in', () => {
  const tun = new TunSingbox({ extraDirs: [], onLog: () => {}, lang: 'fa' });
  assert.equal(tun.backendId, 'sing-box');
  assert.equal(tun.interfaceName, 'IRNetFree');
  assert.equal(tun.dnsPeer, '172.19.0.2');
  assert.equal(tun.dnsPeer6, 'fdfe:dcba:9876::2');
  assert.equal(tun.active, false);
  assert.deepEqual(tun.excludeIps, [], 'the resolved bypass list, for the firewall excludes (task 3b)');
  assert.equal(tun.msg('فا', 'en'), 'فا');
  tun.lang = 'en';
  assert.equal(tun.msg('فا', 'en'), 'en');
  for (const m of ['dirs', 'isAvailable', 'isElevated', 'start', 'stop', 'cleanupSync', 'physicalInterface']) {
    assert.equal(typeof tun[m], 'function', m);
  }
});

test('isAvailable: win32 needs sing-box.exe and a wintun.dll it can put beside it; darwin only the binary', async () => {
  await withBin(['sing-box.exe'], 'win32', (tun) => assert.equal(tun.isAvailable(), false, 'no wintun anywhere'));
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', (tun) => assert.equal(tun.isAvailable(), true));
  await withBin(['sing-box', 'wintun.dll'], 'win32', (tun) => assert.equal(tun.isAvailable(), false, 'win32 wants the .exe'));
  await withBin(['sing-box'], 'darwin', (tun) => assert.equal(tun.isAvailable(), true));
  await withBin(['sing-box.exe'], 'darwin', (tun) => assert.equal(tun.isAvailable(), false));
  await withBin([], 'linux', (tun) => assert.equal(tun.isAvailable(), false));
  // wintun in ANOTHER known dir counts: start() copies it beside sing-box. That
  // is the layout every install with a downloaded sing-box (userData/bin) and
  // the bundled wintun (resources/bin, beside tun2socks) has — v1.7.1 and
  // earlier read it as "sing-box not installed" and ran tun2socks instead,
  // whatever the setting said.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-other-'));
  fs.writeFileSync(path.join(other, 'wintun.dll'), 'dll');
  try {
    await withBin(['sing-box.exe'], 'win32', (tun, dir, logs) => {
      tun.dirs = () => [dir, other];
      assert.equal(tun.isAvailable(), true);
      assert.equal(tun.wintunSource(), path.join(other, 'wintun.dll'));
      assert.equal(fs.existsSync(path.join(dir, 'wintun.dll')), false, 'isAvailable() only looks');
      assert.equal(tun.ensureWintun(), path.join(dir, 'wintun.dll'));
      assert.equal(fs.readFileSync(path.join(dir, 'wintun.dll'), 'utf8'), 'dll', 'copied beside the binary');
      assert.equal(tun.wintunSource(), path.join(dir, 'wintun.dll'), 'beside wins from now on');
      assert.ok(logs.some(([, l]) => /wintun\.dll copied beside sing-box/.test(l)));
    });
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});

test('ensureWintun: a no-op beside the binary, nothing to do off Windows, a clear error with no wintun anywhere', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', (tun, dir, logs) => {
    assert.equal(tun.ensureWintun(), path.join(dir, 'wintun.dll'));
    assert.equal(logs.length, 0, 'nothing copied, nothing logged');
  });
  await withBin(['sing-box'], 'darwin', (tun) => assert.equal(tun.ensureWintun(), null));
  await withBin(['sing-box.exe'], 'win32', (tun) => assert.throws(() => tun.ensureWintun(), /wintun\.dll is not next to sing-box\.exe/));
});

test('win32 start: a wintun.dll from another known dir is copied beside sing-box before the spawn', async () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-other-'));
  fs.writeFileSync(path.join(other, 'wintun.dll'), 'dll');
  try {
    await withBin(['sing-box.exe'], 'win32', async (tun, dir) => {
      tun.dirs = () => [dir, other];
      tun.isElevated = () => true;
      fakeSpawn = () => stubChild();
      canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
      await tun.start(10808, [], ['172.19.0.2'], {});
      assert.equal(tun.active, true);
      assert.equal(fs.readFileSync(path.join(dir, 'wintun.dll'), 'utf8'), 'dll');
      assert.equal(spawns[0][0], path.join(dir, 'sing-box.exe'));
      assert.deepEqual(spawns[0][2], { cwd: dir, windowsHide: true });
    });
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});

test('isOwnTunInterface recognises the sing-box adapter', () => {
  assert.equal(isOwnTunInterface('IRNetFree'), true);
});

test('physicalInterface delegates to the shared helper for the instance platform', async () => {
  canned([[/Get-NetRoute -DestinationPrefix/, JSON.stringify([{ nextHop: '10.0.0.1', ifIndex: 7, alias: 'Ethernet 2', routeMetric: 0, ifMetric: 25, state: 'Connected' }]) + '\r\n'],
    [/Get-NetAdapter -InterfaceIndex 7/, 'Ethernet 2\r\n']]);
  const tun = new TunSingbox({ extraDirs: [], platform: 'win32' });
  assert.deepEqual(await tun.physicalInterface(), { name: 'Ethernet 2', ifIndex: '7', gateway: '10.0.0.1' });
  answer = null;
});

/* ------------------------------ Windows ------------------------------ */

test('win32 start: spawns `sing-box run -c <cfg>` from its own dir, waits for the adapter, sets adapter DNS', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    let child = null;
    fakeSpawn = () => { const c = stubChild(); if (!child) child = c; return c; };
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);

    await tun.start(10808, ['1.2.3.4', '2001:db8::1', '1.2.3.4'], ['172.19.0.2'], { ipv6: true, strict: true });

    assert.equal(tun.active, true);
    const [bin, args, opts] = spawns[0];
    assert.equal(bin, path.join(dir, 'sing-box.exe'));
    assert.deepEqual(args.slice(0, 2), ['run', '-c']);
    assert.deepEqual(opts, { cwd: dir, windowsHide: true });
    const cfgFile = args[2];
    assert.equal(path.basename(cfgFile), 'sing-box.json');
    assert.match(path.basename(path.dirname(cfgFile)), /^irnf-sb-/);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')),
      buildTunConfig({ socksPort: 10808, excludeIps: ['1.2.3.4', '2001:db8::1'], ipv6: true, strict: true }),
      'the config on disk is buildTunConfig of the resolved, de-duplicated bypass list');
    assert.deepEqual(tun.excludeIps, ['1.2.3.4', '2001:db8::1'], 'exposed for the firewall excludes');

    const lines = execLines();
    assert.ok(lines.some(l => /^powershell .*Get-NetAdapter -Name 'IRNetFree' -ErrorAction SilentlyContinue\)\.Status$/.test(l)), 'waited for the adapter');
    const netsh = execs.filter(([c]) => c === 'netsh').map(([, a]) => a);
    assert.deepEqual(netsh, [
      ['interface', 'ip', 'set', 'dnsservers', 'name=IRNetFree', 'static', '172.19.0.2', 'primary', 'validate=no'],
      ['interface', 'ipv6', 'set', 'dnsservers', 'name=IRNetFree', 'static', 'fdfe:dcba:9876::2', 'primary', 'validate=no']
    ]);
    assert.ok(!lines.some(l => /^route /.test(l)), 'no route commands — sing-box lays the routes');
    assert.ok(logs.some(([, l]) => /TUN mode active/.test(l)));

    // stop: taskkill /t /f, wait for the exit, config dir removed
    const stopping = tun.stop();
    const tk = spawns.find(([c]) => c === 'taskkill');
    assert.ok(tk, 'taskkill issued');
    assert.deepEqual(tk[1], ['/pid', '4242', '/t', '/f']);
    assert.deepEqual(tk[2], { windowsHide: true });
    child.emit('exit', null, 'SIGKILL');
    await stopping;
    assert.equal(tun.active, false);
    assert.equal(tun.proc, null);
    assert.deepEqual(tun.excludeIps, [], 'cleared on stop');
    assert.equal(fs.existsSync(path.dirname(cfgFile)), false, 'temp config dir removed on stop');
    assert.ok(!logs.some(([lvl, l]) => lvl === 'error' && /exited/.test(l)), 'an exit WE asked for is not an error');
  });
});

test('win32 start: two v4 servers → set + add index=2; the v6 side is loopback, not a resolver of ours', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['1.1.1.1', '8.8.8.8'], { ipv6: false });
    // the two families run side by side (plan 02 W6): each family's lines in order
    assert.deepEqual(netshByFamily(), {
      ip: [
        ['interface', 'ip', 'set', 'dnsservers', 'name=IRNetFree', 'static', '1.1.1.1', 'primary', 'validate=no'],
        ['interface', 'ip', 'add', 'dnsservers', 'name=IRNetFree', '8.8.8.8', 'index=2', 'validate=no']
      ],
      ipv6: [
        ['interface', 'ipv6', 'set', 'dnsservers', 'name=IRNetFree', 'static', '::1', 'primary', 'validate=no']
      ]
    });
    assert.equal(JSON.parse(fs.readFileSync(spawns[0][1][2], 'utf8')).inbounds[0].strict_route, false);
    await tun.stop();
    assert.equal(tun.proc, null);
  });
});

/**
 * The v6 half of the "smart multi-homed name resolution" leak.
 *
 * buildTunConfig keeps the v6 address (and therefore the v6 default route) even
 * with ipv6:false — the comment there says why: so v6 can never bypass the TUN.
 * But the adapter was then left with NO v6 resolver, which leaves the machine's
 * only IPv6 resolvers on the physical adapters: the ISP's. Windows asks every
 * adapter's resolvers in parallel, and an ISP resolver reached over a link-local
 * v6 address is on-link — it never meets the tunnel's default route at all.
 *
 * The peer answers on either family: scripts/probe-dns-leak.js shows the
 * port-53 hijack taking `[udp:[::1]:53]` and `[tcp:[::1]:53]` and answering
 * both, so pointing the adapter's v6 side at the peer costs nothing and closes
 * the family the leak guard's `peer6` does not cover while ipv6 is off.
 */
test('win32 start: the tunnel peer is the adapter resolver on BOTH families, ipv6 setting or not', async () => {
  for (const ipv6 of [false, true]) {
    await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
      tun.isElevated = () => true;
      fakeSpawn = killable();
      canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
      await tun.start(10808, ['1.2.3.4'], [TUN_PEER4], { ipv6 });
      const netsh = execs.filter(([c]) => c === 'netsh').map(([, a]) => a);
      assert.deepEqual(netsh, [
        ['interface', 'ip', 'set', 'dnsservers', 'name=IRNetFree', 'static', TUN_PEER4, 'primary', 'validate=no'],
        ['interface', 'ipv6', 'set', 'dnsservers', 'name=IRNetFree', 'static', TUN_PEER6, 'primary', 'validate=no']
      ], `ipv6:${ipv6}`);
      await tun.stop();
    });
  }
});

/**
 * The other way round: a config whose core has no port-53 hijack (managed DNS
 * off — the owner's own mode — or the sing-box format) gets plain public
 * resolvers instead of the peer, and then the peer is an address nothing
 * answers on. It is never offered as the v6 resolver — but sing-tun already put
 * it there itself (under auto_route it sets the address after the TUN's own on
 * both families), and leaving the v6 list alone left that dead resolver beside
 * the working v4 ones: lookups waiting on it. It is replaced by ::1, the same
 * hold the leak guard puts on the physical adapters: nothing listens there and
 * a query fails in milliseconds. Not a delete: an empty v6 list is one Windows
 * may fill with its fec0:0:0:ffff::1-3 placeholders, which would route into
 * the TUN and die exactly like the peer.
 */
test('win32 start: without the tunnel peer on v4 the v6 resolver sing-tun set is replaced by loopback, even with ipv6 on', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['1.1.1.1', '8.8.8.8'], { ipv6: true });
    const netsh = execs.filter(([c]) => c === 'netsh').map(([, a]) => a);
    assert.deepEqual(netshByFamily(), {
      ip: [
        ['interface', 'ip', 'set', 'dnsservers', 'name=IRNetFree', 'static', '1.1.1.1', 'primary', 'validate=no'],
        ['interface', 'ip', 'add', 'dnsservers', 'name=IRNetFree', '8.8.8.8', 'index=2', 'validate=no']
      ],
      ipv6: [
        ['interface', 'ipv6', 'set', 'dnsservers', 'name=IRNetFree', 'static', '::1', 'primary', 'validate=no']
      ]
    });
    assert.equal(netsh.some(a => a.includes(TUN_PEER6)), false, 'the dead peer is never written');
    await tun.stop();
  });
});

test('win32 start: replacing that v6 resolver failing is a warning, never a failed connect', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    const base = answer;
    answer = (cmd, args) => {
      if (/netsh interface ipv6 set dnsservers name=IRNetFree static ::1/.test([cmd, ...args].join(' '))) {
        throw new Error('The parameter is incorrect.');
      }
      return base(cmd, args);
    };
    await tun.start(10808, ['1.2.3.4'], ['1.1.1.1'], {});
    assert.equal(tun.active, true);
    assert.ok(logs.some(([level, line]) => level === 'warn' && /v6.*The parameter is incorrect/.test(line)), JSON.stringify(logs));
    await tun.stop();
  });
});

test('win32 start: no servers given → the tunnel peer; a v6 server given → used instead of the peer', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['2606:4700::1111'], { ipv6: true });
    const netsh = execs.filter(([c]) => c === 'netsh').map(([, a]) => a);
    assert.deepEqual(netsh, [
      ['interface', 'ip', 'set', 'dnsservers', 'name=IRNetFree', 'static', '172.19.0.2', 'primary', 'validate=no'],
      ['interface', 'ipv6', 'set', 'dnsservers', 'name=IRNetFree', 'static', '2606:4700::1111', 'primary', 'validate=no']
    ]);
    await tun.stop();
  });
});

test('win32 start: a process that dies inside the fail-fast window throws its last lines, active stays false', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    fakeSpawn = () => {
      const c = stubChild();
      setTimeout(() => {
        c.stderr.emit('data', Buffer.from('FATAL[0000] start service: initialize inbound/tun[tun-in]: configure tun interface: Access is denied.\n'));
        c.emit('exit', 1, null);
      }, 30);
      return c;
    };
    canned([]);
    let cfgDir = null;
    await assert.rejects(async () => {
      const p = tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
      await new Promise(r => setTimeout(r, 5));
      cfgDir = path.dirname(spawns[0][1][2]);
      await p;
    }, (e) => /sing-box exited immediately/.test(e.message) && /Access is denied/.test(e.message));
    assert.equal(tun.active, false);
    assert.equal(tun.proc, null);
    assert.equal(fs.existsSync(cfgDir), false, 'temp config dir removed on failure');
    assert.ok(!execs.some(([c]) => c === 'netsh'), 'no DNS written for a dead tunnel');
    assert.ok(logs.some(([lvl, l]) => lvl === 'warn' && /\[tun\] FATAL/.test(l)), 'stderr reaches the app log');
  });
});

test('win32 start: a sing-box that dies while the adapter DNS is being set is never marked active', async () => {
  // Its exit found `active` still false, so it said nothing — and the start
  // then marked a dead tunnel live: "TUN mode active" over nothing, the guard
  // engaged for it, and no drop for the recovery to rebuild.
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    const child = stubChild();
    fakeSpawn = () => child;
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    const base = answer;
    let died = false;
    answer = (cmd, args) => {
      if (cmd === 'netsh' && !died) { died = true; child.stderr.emit('data', Buffer.from('FATAL[0003] wintun: adapter removed\n')); child.emit('exit', 1, null); }
      return base(cmd, args);
    };
    await assert.rejects(() => tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}),
      (e) => /sing-box exited while the TUN adapter was being set up/.test(e.message) && /adapter removed/.test(e.message));
    assert.equal(died, true);
    assert.equal(tun.active, false);
    assert.equal(tun.proc, null);
    assert.ok(!logs.some(([, l]) => /TUN mode active/.test(l)), 'never announced');
  });
});

test('win32 start: adapter never comes Up → stop + throw', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Disconnected\r\n']]);
    const platform = require('../src/main/tunPlatform');
    const realWait = platform.waitForAdapter;
    platform.waitForAdapter = async (name, timeout) => { assert.equal(name, 'IRNetFree'); assert.equal(timeout, 12000); return false; };
    try {
      await assert.rejects(() => tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}), /did not become ready/);
    } finally { platform.waitForAdapter = realWait; }
    assert.equal(tun.active, false);
    assert.ok(spawns.some(([c]) => c === 'taskkill'), 'the half-started process is killed');
    assert.ok(!execs.some(([c]) => c === 'netsh'));
  });
});

test('win32 start (W6): an adapter Node already lists needs no PowerShell; the two DNS families are set side by side', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    fakeSpawn = killable();
    let looks = 0;
    tun.listInterfaces = () => (++looks < 3 ? {} : { IRNetFree: [{ address: '172.19.0.1', family: 'IPv4', internal: false }] });
    tun.adapterFallbackMs = 60000;   // never reached here
    canned([[/Get-NetAdapter/, 'Up\r\n']]);
    const t0 = Date.now();
    await tun.start(10808, ['1.2.3.4'], ['1.1.1.1', '8.8.8.8'], { ipv6: false });
    assert.equal(tun.active, true);
    assert.equal(looks, 3, 'looked every 100 ms until it was listed');
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(!execLines().some((l) => /^powershell /.test(l)), 'no PowerShell for the wait: ' + execLines().join(' | '));
    // the v6 set was asked before the v4 pair finished: side by side
    const order = execs.filter(([c]) => c === 'netsh').map(([, a]) => `${a[1]} ${a[2]}`);
    assert.deepEqual(order, ['ip set', 'ipv6 set', 'ip add']);
    await tun.stop();
  });
});

test('W6: Node never lists the adapter — the PowerShell poll joins after the fallback delay, with the rest of the time; a dead backend ends the wait', async () => {
  const platform = require('../src/main/tunPlatform');
  const asked = [];
  const slow = async (name, timeout, cancelled) => { asked.push([name, timeout, cancelled()]); return true; };
  assert.equal(await platform.waitForAdapterListed('IRNetFree', 12000, { list: () => ({}), fallbackAfterMs: 30, slow }), true);
  assert.deepEqual(asked, [['IRNetFree', 11970, false]]);
  // listed before the fallback is due: the PowerShell poll never starts
  asked.length = 0;
  assert.equal(await platform.waitForAdapterListed('IRNetFree', 12000, { list: () => ({ IRNetFree: [] }), fallbackAfterMs: 30, slow }), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(asked, []);
  // the PowerShell poll gave up: false
  assert.equal(await platform.waitForAdapterListed('IRNetFree', 12000, { list: () => ({}), fallbackAfterMs: 0, slow: async () => false }), false);
  // the backend died: false, at once
  let dead = false;
  setTimeout(() => { dead = true; }, 20);
  const t0 = Date.now();
  assert.equal(await platform.waitForAdapterListed('IRNetFree', 12000, { list: () => ({}), fallbackAfterMs: 60000, cancelled: () => dead }), false);
  assert.ok(Date.now() - t0 < 1000);
  // a list that throws is no answer: the slow way decides
  assert.equal(await platform.waitForAdapterListed('IRNetFree', 12000, { list: () => { throw new Error('x'); }, fallbackAfterMs: 0, slow: async () => true }), true);
});

test('win32 start: refuses without a wintun.dll anywhere, and without elevation', async () => {
  await withBin(['sing-box.exe'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    await assert.rejects(() => tun.start(1, [], [], {}), /wintun\.dll/);
    assert.equal(spawns.length, 0);
  });
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => false;
    await assert.rejects(() => tun.start(1, [], [], {}), /Administrator/);
    assert.equal(spawns.length, 0);
  });
  await withBin([], 'win32', async (tun) => {
    await assert.rejects(() => tun.start(1, [], [], {}), /sing-box\.exe not found/);
  });
});

test('win32: the process dying while active marks the tunnel dead and logs at error', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    const child = stubChild();
    fakeSpawn = () => child;
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
    assert.equal(tun.active, true);
    child.emit('exit', 2, null);
    assert.equal(tun.active, false);
    assert.equal(tun.proc, null);
    assert.ok(logs.some(([lvl, l]) => lvl === 'error' && /sing-box exited \(code=2/.test(l)));
    await tun.stop();   // no process left: nothing to kill, no throw
    assert.ok(!spawns.some(([c]) => c === 'taskkill'));
  });
});

/*
 * A live tunnel whose sing-box dies on its own leaves the machine's routes and
 * DNS pointing into an adapter that is gone: every app that is not using the
 * system proxy leaves through the physical NIC. Only the macOS health check
 * used to say so; the owner's recovery never heard about it on Windows or Linux.
 */
const flush = () => new Promise((r) => setImmediate(r));

test('a live tunnel whose sing-box exits on its own tells the owner — once, asynchronously — on Windows and Linux', async (t) => {
  const realGetuid = process.getuid;
  process.getuid = () => 0;   // startLinux wants root
  t.after(() => { process.getuid = realGetuid; });
  for (const [platform, files] of [['win32', ['sing-box.exe', 'wintun.dll']], ['linux', ['sing-box']]]) {
    await withBin(files, platform, async (tun) => {
      tun.isElevated = () => true;
      const lost = [];
      tun.onUnexpectedExit = (err) => { lost.push(err); };
      const child = stubChild();
      fakeSpawn = () => child;
      canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
      await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
      assert.equal(tun.active, true, platform);
      child.emit('exit', 2, null);
      assert.equal(tun.active, false);
      assert.deepEqual(lost, [], `${platform}: never from inside the child's own exit event`);
      await flush();
      assert.equal(lost.length, 1, `${platform}: the owner hears about the dead tunnel`);
      assert.match(lost[0].message, /sing-box exited \(code=2/);
      child.emit('error', new Error('late'));   // a trailing 'error' is not a second drop
      await flush();
      assert.equal(lost.length, 1);
    });
  }
});

test('Linux: the "set your resolver to the peer" advice is a desktop one — the router’s gateway composing this backend never says it', async (t) => {
  // On a router dnsmasq stays the LAN's resolver and every port-53 packet
  // already enters the tunnel; the line reached syslog as a warning on every
  // router connect, telling the owner to change something he must not
  // (field report G2/fix 7). A plain Linux machine still hears it.
  const realGetuid = process.getuid;
  process.getuid = () => 0;   // startLinux wants root
  t.after(() => { process.getuid = realGetuid; });
  for (const composedBy of [null, 'openwrt']) {
    await withBin(['sing-box'], 'linux', async (tun, dir, logs) => {
      tun.composedBy = composedBy;
      fakeSpawn = () => stubChild();
      canned([]);
      await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
      assert.equal(tun.active, true);
      const advice = logs.filter(([, l]) => /set your resolver/.test(l));
      if (composedBy) assert.deepEqual(advice, [], 'not a word about the resolver on a router: ' + JSON.stringify(logs));
      else assert.deepEqual(advice.map(([lvl]) => lvl), ['warn'], 'a desktop Linux keeps its advice');
      await tun.stop();
    });
  }
});

test('an exit we asked for, or a start that fails, is not a lost tunnel', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    const lost = [];
    tun.onUnexpectedExit = (err) => { lost.push(err); };
    fakeSpawn = killable();
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
    await tun.stop();
    await flush();
    assert.deepEqual(lost, [], 'a disconnect is not a drop');
  });
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    const lost = [];
    tun.onUnexpectedExit = (err) => { lost.push(err); };
    fakeSpawn = () => { const c = stubChild(); process.nextTick(() => c.emit('exit', 1, null)); return c; };
    canned([]);
    await assert.rejects(tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}), /exited immediately/);
    await flush();
    assert.deepEqual(lost, [], 'a start that fails reports itself through its own rejection');
  });
});

test('a failing recovery callback is logged, never thrown into the child\'s event', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun, dir, logs) => {
    tun.isElevated = () => true;
    tun.onUnexpectedExit = async () => { throw new Error('boom'); };
    const child = stubChild();
    fakeSpawn = () => child;
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
    assert.doesNotThrow(() => child.emit('exit', 1, null));
    await flush();
    assert.ok(logs.some(([lvl, l]) => lvl === 'error' && /TUN recovery callback: boom/.test(l)), JSON.stringify(logs));
  });
});

test('a late exit from a sing-box that was already replaced leaves the live tunnel alone', async () => {
  await withBin(['sing-box.exe', 'wintun.dll'], 'win32', async (tun) => {
    tun.isElevated = () => true;
    const lost = [];
    tun.onUnexpectedExit = (err) => { lost.push(err); };
    const old = stubChild();
    fakeSpawn = () => old;
    canned([[/Get-NetAdapter -Name 'IRNetFree'.*Status/, 'Up\r\n']]);
    await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {});
    const live = stubChild();
    tun.proc = live;               // a reconnect's newer sing-box, after the old one's bounded stop wait ran out
    old.emit('exit', 1, null);
    await flush();
    assert.equal(tun.active, true, 'the old process is not the tunnel any more');
    assert.equal(tun.proc, live);
    assert.deepEqual(lost, []);
  });
});

test('the default onUnexpectedExit is a harmless no-op (TunOpenwrt\'s inner passes none)', () => {
  const tun = new TunSingbox({});
  assert.equal(typeof tun.onUnexpectedExit, 'function');
  assert.doesNotThrow(() => tun.onUnexpectedExit(new Error('x')));
});

test('stop / cleanupSync are no-ops when nothing runs', async () => {
  await withBin([], 'win32', async (tun) => {
    canned([]);
    fakeSpawn = () => stubChild();
    await tun.stop();
    tun.cleanupSync();
    assert.equal(spawns.length, 0);
    assert.equal(execs.length, 0);
  });
});

/* ------------------------------ macOS (blind) ------------------------------ */

const macArgs = {
  bin: '/Users/a b/Library/Application Support/IRNetFree/bin/sing-box',
  cfgFile: '/tmp/irnf-sb-XyZ/sing-box.json',
  logFile: '/tmp/irnf-sb-XyZ/sing-box.log',
  pidFile: '/tmp/irnf-sb-XyZ/sing-box.pid',
  devFile: '/tmp/irnf-sb-XyZ/sing-box.dev',
  service: 'Wi-Fi',
  dnsServers: ['172.19.0.2', 'fdfe:dcba:9876::2']
};

test('macOS setup rolls back failures and identifies a new addressed utun before DNS', () => {
  const s = buildMacSetupScript(macArgs);
  assert.match(s, /trap rollback EXIT/);
  assert.match(s, /ps -ww -p "\$SBPID" -o lstart=/);
  assert.match(s, /count.*-eq 1/);
  assert.ok(s.includes('inet 172\\.19\\.0\\.1'));
  assert.match(s, /tail -c 4096/);
  assert.match(s, /networksetup -setdnsservers 'Wi-Fi' '172.19.0.2' 'fdfe:dcba:9876::2' \|\| exit 14/);
  assert.ok(!s.includes('nohup'));
  assert.ok(!/^\s*(route|ifconfig "\$ACTUAL")/m.test(s));
});

test('macOS setup script: no service → `true` instead of a DNS line; quotes in paths are escaped', () => {
  const s = buildMacSetupScript(Object.assign({}, macArgs, { service: null, bin: "/Users/o'brien/sing-box" }));
  assert.ok(!s.includes('networksetup'));
  assert.ok(s.split('\n').includes('true'));
  assert.ok(s.includes("BIN='/Users/o'\\''brien/sing-box'"));
});

test('macOS teardown verifies identity, escalates TERM to KILL, and fails when cleanup fails', () => {
  const s = buildMacTeardownScript({ ...macArgs, pid: 4242, savedDns: ['9.9.9.9'] });
  assert.match(s, /-o command=/);
  assert.match(s, /-o lstart=/);
  assert.match(s, /kill -TERM/);
  assert.match(s, /kill -KILL/);
  assert.match(s, /exit 23/);
  assert.match(s, /networksetup -setdnsservers 'Wi-Fi' '9.9.9.9' \|\| exit 25/);
  assert.ok(!s.includes('pkill'));
});

test('darwin start: config without interface_name, scripts through one privileged run, state and DNS restored on stop', async () => {
  await withBin(['sing-box'], 'darwin', async (tun, dir, logs) => {
    const scripts = [];
    const platform = require('../src/main/tunPlatform');
    const realPriv = platform.runScriptPrivileged;
    platform.runScriptPrivileged = async (p) => {
      const text = fs.readFileSync(p, 'utf8');
      scripts.push([path.basename(p), text]);
      if (path.basename(p) === 'setup.sh') {
        const work = path.dirname(p);
        fs.writeFileSync(path.join(work, 'sing-box.pid'), '31337\n');
        fs.writeFileSync(path.join(work, 'sing-box.dev'), 'utun9\n');
      }
      return '';
    };
    canned([
      [/^route -n get default$/, '   route to: default\n    gateway: 192.168.1.1\n  interface: en0\n'],
      [/networksetup -listnetworkserviceorder/, '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n'],
      [/networksetup -getdnsservers Wi-Fi/, '9.9.9.9\n']
    ]);
    try {
      await tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], { ipv6: false });
      assert.equal(tun.active, true);
      assert.equal(spawns.length, 0, 'nothing spawned directly — the script launches sing-box as root');
      const [setupName, setup] = scripts[0];
      assert.equal(setupName, 'setup.sh');
      const cfgFile = setup.match(/^CFG='(.*)'$/m)[1];
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      assert.equal('interface_name' in cfg.inbounds[0], false, 'darwin: sing-box names the utun');
      assert.deepEqual(cfg.inbounds[0].route_exclude_address, ['1.2.3.4/32']);
      assert.deepEqual(tun.excludeIps, ['1.2.3.4']);
      assert.ok(setup.includes(`BIN='${path.join(dir, 'sing-box')}'`));
      // Both families, ipv6:false and all: macOS resolves per network service,
      // so a service left with only a v4 tunnel resolver keeps asking its v6
      // ones — see adapterDns.
      assert.ok(setup.includes(`networksetup -setdnsservers 'Wi-Fi' '${TUN_PEER4}' '${TUN_PEER6}' || exit 14`));
      assert.equal(tun.macState.macPid, 31337);
      assert.equal(tun.macState.dev, 'utun9');
      assert.deepEqual(tun.macState.savedDns, ['9.9.9.9']);
      assert.ok(logs.some(([, l]) => /TUN device: utun9/.test(l)));

      const savedState = { ...tun.macState };
      await tun.stop();
      assert.equal(tun.active, false);
      assert.equal(tun.macState, null);
      assert.deepEqual(tun.excludeIps, []);
      const [downName, down] = scripts[1];
      assert.equal(downName, 'teardown.sh');
      assert.equal(down, buildMacTeardownScript({ ...savedState, pid: 31337 }));
      assert.equal(fs.existsSync(path.dirname(cfgFile)), false, 'work dir removed');
    } finally { platform.runScriptPrivileged = realPriv; }
  });
});

test('darwin start: a cancelled password prompt is its own message; a failed script prints the sing-box log tail', async () => {
  await withBin(['sing-box'], 'darwin', async (tun, dir, logs) => {
    const platform = require('../src/main/tunPlatform');
    const realPriv = platform.runScriptPrivileged;
    canned([
      [/^route -n get default$/, '    gateway: 192.168.1.1\n  interface: en0\n'],
      [/networksetup -listnetworkserviceorder/, '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n'],
      [/networksetup -getdnsservers/, "There aren't any DNS Servers set on Wi-Fi.\n"]
    ]);
    try {
      platform.runScriptPrivileged = async () => { throw new Error('execution error: User canceled. (-128)'); };
      await assert.rejects(() => tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}), /administrator password/);
      assert.equal(tun.active, false);

      platform.runScriptPrivileged = async (p) => {
        fs.writeFileSync(path.join(path.dirname(p), 'sing-box.log'), 'INFO[0000] starting\nFATAL[0000] start service: operation not permitted\n');
        throw new Error('ERR: sing-box did not create a utun device (11)');
      };
      await assert.rejects(() => tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}), /TUN setup failed: .*operation not permitted/);
      assert.ok(logs.some(([lvl, l]) => lvl === 'error' && /\[tun\] FATAL\[0000\] start service/.test(l)), 'log tail surfaced');
    } finally { platform.runScriptPrivileged = realPriv; }
  });
});

test('darwin start: no default route → a clear error before anything privileged runs', async () => {
  await withBin(['sing-box'], 'darwin', async (tun) => {
    const platform = require('../src/main/tunPlatform');
    const realPriv = platform.runScriptPrivileged;
    let ran = false;
    platform.runScriptPrivileged = async () => { ran = true; };
    canned([[/^route -n get default$/, '']]);
    try {
      await assert.rejects(() => tun.start(10808, ['1.2.3.4'], ['172.19.0.2'], {}), /gateway\/interface not found/);
    } finally { platform.runScriptPrivileged = realPriv; }
    assert.equal(ran, false);
  });
});

/* --------------------------- phase 3 review fixes --------------------------- */

// scripts/mac-selfcheck.sh carries a copy of this config so the owner can check
// it on a Mac with sing-box alone. A copy drifts; this is what notices.
test('the macOS self-check script checks the config this module actually builds', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'mac-selfcheck.sh'), 'utf8');
  const m = script.match(/cat > "\$CFG" <<'JSON'\n([\s\S]*?)\nJSON\n/);
  assert.ok(m, 'the heredoc that holds the config is gone — update this test with it');
  const embedded = JSON.parse(m[1]);
  // darwin gets no interface_name (sing-tun only accepts utun<N>, so the kernel
  // picks the unit) — the script says so in a comment, and buildTunConfig takes
  // null for exactly that case.
  const built = buildTunConfig({ socksPort: embedded.outbounds[0].server_port, interfaceName: null });
  assert.deepEqual(embedded, built);
});


test('macOS stop failure retains active state and journal; retry clears it only on success', async () => {
  const platform = require('../src/main/tunPlatform');
  const realPriv = platform.runScriptPrivileged;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-retry-'));
  const logs = [];
  const tun = new TunSingbox({ platform: 'darwin', onLog: m => logs.push(m) });
  tun.work = work;
  tun.macState = { work, bin: '/bin/sing-box', cfgFile: path.join(work, 'config'), savedDns: ['9.9.9.9'] };
  tun.saveMacSession(); tun.active = true; tun.excludeIps = ['1.2.3.4'];
  try {
    platform.runScriptPrivileged = async () => { throw new Error('User canceled'); };
    await assert.rejects(tun.stop(), /User canceled/);
    assert.equal(tun.active, true);
    assert.ok(tun.macState);
    assert.ok(fs.existsSync(path.join(work, 'session.json')));
    assert.deepEqual(tun.excludeIps, ['1.2.3.4']);
    assert.ok(!logs.some(l => /mode stopped/.test(l)));
    platform.runScriptPrivileged = async () => {};
    await tun.stop();
    assert.equal(tun.macState, null); assert.equal(tun.active, false);
    assert.equal(fs.existsSync(work), false);
  } finally { platform.runScriptPrivileged = realPriv; fs.rmSync(work, { recursive: true, force: true }); }
});

test('macOS log reads stay bounded on a large file and tolerate truncation', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-log-'));
  const log = path.join(work, 'log'); const tun = new TunSingbox({ platform: 'darwin' });
  try {
    fs.writeFileSync(log, 'a'.repeat(1024 * 1024));
    const chunk = tun.readMacLogChunk(log);
    assert.equal(chunk.text.length, 32768); assert.equal(chunk.pos, 1024 * 1024);
    fs.writeFileSync(log, 'new'); assert.equal(tun.readMacLogChunk(log, chunk.pos).text, 'new');
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('macOS recovery loads durable original DNS and removes only verified session', async () => {
  const platform = require('../src/main/tunPlatform'); const realPriv = platform.runScriptPrivileged;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-sb-recovery-'));
  const tun = new TunSingbox({ platform: 'darwin', userData });
  const { work, cfgFile } = tun.writeConfig(10808, [], {}, null);
  const st = { work, cfgFile, bin: '/bin/sing-box', savedDns: ['9.9.9.9'], service: 'Wi-Fi' };
  for (const key of ['logFile', 'pidFile', 'devFile', 'identityFile', 'dnsFile']) st[key] = path.join(work, key);
  tun.macState = st; tun.saveMacSession(); tun.macState = null;
  try {
    assert.equal(tun.hasPendingMacRecovery(), true);
    platform.runScriptPrivileged = async p => { assert.match(fs.readFileSync(p, 'utf8'), /'9.9.9.9'/); };
    assert.equal(await tun.recoverMacSessions(), 1);
    assert.equal(tun.hasPendingMacRecovery(), false);
  } finally { platform.runScriptPrivileged = realPriv; fs.rmSync(userData, { recursive: true, force: true }); }
});

test('macOS health loss notifies once and retains state for DNS recovery', async () => {
  const platform = require('../src/main/tunPlatform'); const realRun = platform.run;
  let calls = 0;
  const tun = new TunSingbox({ platform: 'darwin', onUnexpectedExit: () => calls++ });
  tun.macState = { macPid: 4242, bin: '/bin/sing-box', cfgFile: '/tmp/config' }; tun.active = true;
  try {
    platform.run = async () => { throw new Error('No process'); };
    await tun.checkMacHealth(); await Promise.resolve();
    await tun.checkMacHealth();
    assert.equal(calls, 1); assert.equal(tun.active, false); assert.ok(tun.macState);
  } finally { platform.run = realRun; }
});

/* ------------------------------ dns_mode (sing-box 1.14+) ------------------------------ */

const { tunDnsModeFor } = require('../src/main/tunSingbox');

test('tunDnsModeFor: "disabled" from sing-box 1.14 on (its default there hijacks the peer’s DNS); nothing before, nothing unreadable, nothing when DNS is left to sing-box', () => {
  for (const v of ['1.14.0', '1.14.3', 'sing-box version 1.14.3', '1.14.0-alpha.21', '1.15.0-alpha.11', '2.0.0']) assert.equal(tunDnsModeFor(v, 'app'), 'disabled', v);
  for (const v of ['1.13.14', '1.12.0', '1.7.8', 'sing-box version 1.13.14', '', null, undefined, 'junk']) assert.equal(tunDnsModeFor(v, 'app'), null, String(v));
  assert.equal(tunDnsModeFor('1.14.3', 'core'), null, 'the user’s "leave DNS to sing-box"');
  assert.equal(tunDnsModeFor('1.14.3'), 'disabled', 'no policy is the app’s');
});

test('buildTunConfig: dns_mode only when asked, after every other key; nothing else changes — a 1.13 config is byte for byte the one before', () => {
  const plain = buildTunConfig({ socksPort: 10808, excludeIps: ['1.2.3.4'], strict: true, udpTimeout: 120 });
  const withMode = buildTunConfig({ socksPort: 10808, excludeIps: ['1.2.3.4'], strict: true, udpTimeout: 120, dnsMode: 'disabled' });
  assert.equal('dns_mode' in plain.inbounds[0], false);
  assert.equal(withMode.inbounds[0].dns_mode, 'disabled');
  assert.equal(Object.keys(withMode.inbounds[0]).at(-1), 'dns_mode');
  const { dns_mode: _gone, ...rest } = withMode.inbounds[0];
  assert.deepEqual(rest, plain.inbounds[0]);
  assert.deepEqual(withMode.outbounds, plain.outbounds);
  assert.deepEqual(withMode.route, plain.route);
  assert.equal('dns' in withMode, false, 'sing-box still carries no DNS of its own');
  assert.equal('dns_mode' in buildTunConfig({ socksPort: 1, dnsMode: 'whatever' }).inbounds[0], false, 'only a value sing-box knows');
});

test('writeConfig: the binary’s own version decides — 1.14+ gets dns_mode "disabled", 1.13 the config of before; the router always keeps DNS with the app', () => {
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).inbounds[0];
  const make = (version, over = {}) => {
    const logs = [];
    const tun = new TunSingbox(Object.assign({ extraDirs: [], onLog: (line, level) => logs.push([level, line]) }, over));
    tun.singboxPath = () => '/fake/sing-box';
    tun.singboxVersion = () => version;
    return { tun, logs };
  };
  const a = make('1.14.3');
  assert.equal(read(a.tun.writeConfig(10808, [], {}, 'IRNetFree').cfgFile).dns_mode, 'disabled');
  assert.ok(a.logs.some(([lv, l]) => lv === 'info' && /sing-box 1\.14\.3: dns_mode disabled/.test(l)));
  const b = make('1.13.14');
  assert.equal('dns_mode' in read(b.tun.writeConfig(10808, [], {}, 'IRNetFree').cfgFile), false);
  // left to sing-box by the user: its own default, said as a warning
  const c = make('1.14.3');
  assert.equal('dns_mode' in read(c.tun.writeConfig(10808, [], { dnsPolicy: 'core' }, 'IRNetFree').cfgFile), false);
  assert.ok(c.logs.some(([lv, l]) => lv === 'warn' && /DNS left to sing-box/.test(l)));
  // the router: dnsmasq is the resolver — never sing-box, whatever is asked
  const r = make('1.14.3', { composedBy: 'openwrt' });
  assert.equal(read(r.tun.writeConfig(30808, [], { dnsPolicy: 'core' }, 'IRNetFree').cfgFile).dns_mode, 'disabled');
  // a version that cannot be read: the config of before, and the log says why
  const u = make('');
  assert.equal('dns_mode' in read(u.tun.writeConfig(10808, [], {}, 'IRNetFree').cfgFile), false);
  assert.ok(u.logs.some(([lv, l]) => lv === 'warn' && /version could not be read/.test(l)));
});

test('the connect hands the TUN its DNS policy: the user’s choice, never "core" under the strict guard; a reconnect-relevant setting, the app’s by default', () => {
  const MAIN = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(MAIN, /dnsPolicy: settings\.leakGuard !== 'strict' && settings\.singboxDns === 'core' \? 'core' : 'app'/);
  // the defaults live in host/defaultSettings.js since plan 01 Part B step 2
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'host', 'defaultSettings.js'), 'utf8'), /\n {2}singboxDns: 'app',\r?\n/);
  assert.ok(require('../src/main/settingsMeta').RECONNECT_KEYS.includes('singboxDns'));
});
