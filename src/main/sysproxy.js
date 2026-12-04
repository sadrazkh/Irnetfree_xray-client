'use strict';
/**
 * System-wide proxy control.
 *  - Windows: writes "Internet Settings" registry keys + notifies WinINet.
 *  - macOS:   networksetup for each network service.
 *  - Linux:   gsettings (GNOME) best-effort.
 *
 * We set an HTTP/HTTPS system proxy pointing at the local Xray HTTP inbound,
 * with a sensible bypass list for local addresses.
 *
 * The desktop app and the headless service journal what the proxy was before
 * they set it (useProxyJournal, see "the journal" below) and put exactly that
 * back. Without a journal enable and disable behave as they always did.
 */

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { psArgs, psQuote } = require('./tunPlatform');

// Every proxy operation runs one at a time (see serial below), so one command
// that hangs — a PowerShell that never returns — would wedge every connect,
// disconnect and quit queued behind it. None of them takes seconds normally.
const RUN_TIMEOUT_MS = 20000;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: RUN_TIMEOUT_MS }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || '').toString().trim()));
      resolve((stdout || '').toString().trim());
    });
  });
}

const WIN_REG = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const WIN_BYPASS = '<local>;localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*';

const regDword = (name, v) => ['add', WIN_REG, '/v', name, '/t', 'REG_DWORD', '/d', String(v), '/f'];
const regSz = (name, v) => ['add', WIN_REG, '/v', name, '/t', 'REG_SZ', '/d', String(v), '/f'];
const regDelete = (name) => ['delete', WIN_REG, '/v', name, '/f'];

/** The PowerShell lines that tell WinINet the settings changed, so apps pick them up without a restart. Never fail. */
const WIN_REFRESH_LINES = [
  '$sig = @"',
  '[System.Runtime.InteropServices.DllImport("wininet.dll", SetLastError=true)]',
  'public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);',
  '"@',
  'try {',
  '  $t = Add-Type -MemberDefinition $sig -Name N -Namespace W -PassThru -ErrorAction Stop',
  '  [void]$t::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)', // INTERNET_OPTION_SETTINGS_CHANGED
  '  [void]$t::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)', // INTERNET_OPTION_REFRESH
  '} catch {}'
];

/**
 * Our proxy in ONE PowerShell (plan 02 W7): the three values, then the
 * WinINet refresh — it was three `reg add` and a PowerShell after them. The
 * server and the list first, the switch LAST, each write stopping the script
 * when it fails (exit 1, nothing after it runs): a write that fails or times
 * out on the way leaves no proxy switched on over a half-set configuration.
 * The journal's snapshot stays a step of its own BEFORE this one.
 */
function winEnableScript(proxyServer) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'",
    'try {',
    `  Set-ItemProperty -Path $k -Name ProxyServer -Value ${psQuote(proxyServer)} -Type String`,
    `  Set-ItemProperty -Path $k -Name ProxyOverride -Value ${psQuote(WIN_BYPASS)} -Type String`,
    '  Set-ItemProperty -Path $k -Name ProxyEnable -Value 1 -Type DWord',
    '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
    "$ErrorActionPreference = 'Continue'",
    ...WIN_REFRESH_LINES
  ].join('\n');
}

async function enableWindows(host, httpPort, exec = run) {
  await exec('powershell', psArgs(winEnableScript(`${host}:${httpPort}`)));
}

async function disableWindows(exec = run) {
  await exec('reg', regDword('ProxyEnable', 0));
  await refreshWindows(exec).catch(() => {});
}

// Notify WinINet that settings changed so apps pick it up without restart.
function refreshWindows(exec = run) {
  return exec('powershell', psArgs(WIN_REFRESH_LINES.join('\n')));
}

/**
 * `reg query` of the Internet Settings key → the snapshot's shape (parseWinProxy),
 * or null when it lists none of the values. reg prints in the console's code
 * page: fine for the one check that reads it (repairSystemProxy's leftover of
 * ours), which compares against our own ASCII server and list — anything else
 * is not ours either way. Lines: `    <name>    REG_<type>    <data>`.
 */
function parseRegProxy(text) {
  const vals = {};
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const m = /^\s+(\S+)\s{4}(REG_\w+)(?:\s{4}(.*))?$/.exec(line);
    if (m) vals[m[1]] = { type: m[2], data: m[3] == null ? '' : m[3] };
  }
  const want = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL'];
  if (!want.some((k) => k in vals)) return null;
  const str = (k) => (k in vals ? vals[k].data : null);
  let enable = null;
  if ('ProxyEnable' in vals) {
    const n = /^0x[0-9a-f]+$/i.test(vals.ProxyEnable.data) ? parseInt(vals.ProxyEnable.data, 16) : Number(vals.ProxyEnable.data);
    enable = Number.isNaN(n) ? null : n;
  }
  return { ProxyEnable: enable, ProxyServer: str('ProxyServer'), ProxyOverride: str('ProxyOverride'), AutoConfigURL: str('AutoConfigURL') };
}

/**
 * The four values that decide WinINet's proxy, as JSON — read through
 * PowerShell so a bypass list or a PAC URL outside the OEM code page survives
 * (see tunPlatform.psArgs). A value that does not exist comes back null.
 */
const WIN_SNAPSHOT_PS = [
  "$p = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction SilentlyContinue",
  'ConvertTo-Json -Compress -InputObject @{ ProxyEnable = $p.ProxyEnable; ProxyServer = $p.ProxyServer; ProxyOverride = $p.ProxyOverride; AutoConfigURL = $p.AutoConfigURL }'
].join('\n');

/** `{ ProxyEnable, ProxyServer, ProxyOverride, AutoConfigURL }` out of that, or null when unreadable. */
function parseWinProxy(json) {
  let d;
  try { d = JSON.parse(String(json == null ? '' : json).trim()); } catch { return null; }
  if (!d || typeof d !== 'object') return null;
  const str = (v) => (v == null ? null : String(v));
  const n = Number(d.ProxyEnable);
  return {
    ProxyEnable: d.ProxyEnable == null || Number.isNaN(n) ? null : n,
    ProxyServer: str(d.ProxyServer),
    ProxyOverride: str(d.ProxyOverride),
    AutoConfigURL: str(d.AutoConfigURL)
  };
}

/**
 * The reg lines that put `prev` back. Ours goes off FIRST — if anything after
 * it fails (or the machine is shutting down under us) the proxy is at least no
 * longer aimed at a port nothing listens on. A value that did not exist is
 * deleted again; the switch goes back on last, only if it was on. AutoConfigURL
 * is recorded but never written: nothing here ever changes it, so writing it
 * back could only undo someone else's change. With no record at all (the
 * snapshot was unreadable) this is exactly the old disable.
 */
function winRestoreSteps(prev) {
  const steps = [regDword('ProxyEnable', 0)];
  if (!prev) return steps;
  steps.push(prev.ProxyServer == null ? regDelete('ProxyServer') : regSz('ProxyServer', prev.ProxyServer));
  steps.push(prev.ProxyOverride == null ? regDelete('ProxyOverride') : regSz('ProxyOverride', prev.ProxyOverride));
  if (Number(prev.ProxyEnable) === 1) steps.push(regDword('ProxyEnable', 1));
  return steps;
}

/**
 * winRestoreSteps split in two: what always runs, and the switch back ON
 * (last, only when it was on). That one runs only when everything before it
 * landed — over a server that could not be written back it would aim every
 * browser at OUR dead port. Each runner answers whether all of it landed (the
 * journal is spent) or not (it stays for the next launch). A delete that fails
 * is no failure: its value was usually never there, and the switch back on
 * never follows a delete (a proxy that was on had a server).
 */
function splitReenable(steps) {
  return steps.length === 4 ? [steps.slice(0, 3), steps[3]] : [steps, null];
}
async function runWinRestore(steps, exec) {
  const [head, reenable] = splitReenable(steps);
  let ok = true;
  for (const args of head) { try { await exec('reg', args); } catch { if (args[0] !== 'delete') ok = false; } }
  if (ok && reenable) { try { await exec('reg', reenable); } catch { ok = false; } }
  return ok;
}
function runWinRestoreSync(steps, execSync) {
  const [head, reenable] = splitReenable(steps);
  let ok = true;
  for (const args of head) { try { execSync('reg', args); } catch { if (args[0] !== 'delete') ok = false; } }
  if (ok && reenable) { try { execSync('reg', reenable); } catch { ok = false; } }
  return ok;
}

/* --------------------------- macOS --------------------------- */

/**
 * Service names out of `networksetup -listallnetworkservices`. The output opens
 * with a legend — "An asterisk (*) denotes that a network service is
 * disabled." — and lists a disabled service with that asterisk in front. The
 * legend goes and the asterisk comes off, so what is left are the names
 * networksetup takes as arguments. Matched by content, not by position: the
 * old `slice(1)` would have eaten the first real service had the legend ever
 * been missing. Pure, so a test pins it — nobody here has a Mac to watch it.
 */
function parseMacServices(out) {
  return String(out == null ? '' : out).split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s && !/^An asterisk \(\*\) denotes/i.test(s))
    .map(s => s.replace(/^\*\s*/, ''));
}

async function macServices(exec) {
  return parseMacServices(await exec('networksetup', ['-listallnetworkservices']));
}

/**
 * SOCKS, HTTP and HTTPS proxy on every network service. A service that refuses
 * is skipped, but when NONE took the setting the call fails — which is what
 * happens for a user who is not an administrator, since networksetup demands
 * that for writes. Every error used to be swallowed per command, so that case
 * ended in a "System proxy enabled" log line over a machine whose proxy had
 * not changed at all. `exec` is injectable for the tests.
 */
async function enableMac(host, socksPort, httpPort, exec = run) {
  const services = await macServices(exec);
  let applied = 0;
  let lastError = null;
  for (const svc of services) {
    try {
      await exec('networksetup', ['-setsocksfirewallproxy', svc, host, String(socksPort)]);
      await exec('networksetup', ['-setsocksfirewallproxystate', svc, 'on']);
      await exec('networksetup', ['-setwebproxy', svc, host, String(httpPort)]);
      await exec('networksetup', ['-setwebproxystate', svc, 'on']);
      await exec('networksetup', ['-setsecurewebproxy', svc, host, String(httpPort)]);
      await exec('networksetup', ['-setsecurewebproxystate', svc, 'on']);
      applied++;
    } catch (e) {
      lastError = e;
    }
  }
  if (!applied) {
    if (!services.length) throw new Error('networksetup lists no network service to set the proxy on');
    throw new Error('networksetup refused the proxy on every network service'
      + (lastError && lastError.message ? ` (${lastError.message})` : '')
      + ' — on macOS changing the system proxy needs an administrator account');
  }
}

/** Best-effort, as before: a disable must never be the thing that fails a disconnect. */
async function disableMac(exec = run) {
  const services = await macServices(exec);
  for (const svc of services) {
    await exec('networksetup', ['-setsocksfirewallproxystate', svc, 'off']).catch(() => {});
    await exec('networksetup', ['-setwebproxystate', svc, 'off']).catch(() => {});
    await exec('networksetup', ['-setsecurewebproxystate', svc, 'off']).catch(() => {});
  }
}

/** The three proxies networksetup keeps per service, and the verbs for each. */
const MAC_KINDS = [
  { key: 'web', get: '-getwebproxy', set: '-setwebproxy', state: '-setwebproxystate' },
  { key: 'secure', get: '-getsecurewebproxy', set: '-setsecurewebproxy', state: '-setsecurewebproxystate' },
  { key: 'socks', get: '-getsocksfirewallproxy', set: '-setsocksfirewallproxy', state: '-setsocksfirewallproxystate' }
];

/**
 * `networksetup -get…proxy` → `{ enabled, server, port }`. The output reads
 * "Enabled: Yes|No / Server: … / Port: … / Authenticated Proxy Enabled: 0";
 * the first line is anchored so the last one cannot answer for it.
 */
function parseMacProxy(out) {
  const s = String(out == null ? '' : out);
  const server = (s.match(/^Server:[ \t]*(.*)$/m) || [])[1];
  return {
    enabled: /^Enabled:\s*Yes\b/mi.test(s),
    server: server ? server.trim() : '',
    port: Number((s.match(/^Port:\s*(\d+)/m) || [])[1]) || 0
  };
}

/** What each service's three proxies are right now. A read that fails is null (unknown). */
async function macSnapshot(exec) {
  const out = [];
  for (const name of await macServices(exec)) {
    const rec = { name };
    for (const k of MAC_KINDS) {
      try { rec[k.key] = parseMacProxy(await exec('networksetup', [k.get, name])); } catch { rec[k.key] = null; }
    }
    out.push(rec);
  }
  return out;
}

/**
 * The networksetup lines that put each recorded service back. A proxy that was
 * configured gets its server and port again (`-set…proxy` also switches it
 * on), and is switched off again when it was off; one that never was is just
 * switched off — as is anything whose record is unknown, the old disable.
 */
function macRestoreSteps(services) {
  const steps = [];
  for (const svc of services || []) {
    if (!svc || !svc.name) continue;
    for (const k of MAC_KINDS) {
      const r = svc[k.key];
      if (r && r.server && r.port) {
        steps.push(['networksetup', [k.set, svc.name, r.server, String(r.port)]]);
        if (!r.enabled) steps.push(['networksetup', [k.state, svc.name, 'off']]);
      } else {
        steps.push(['networksetup', [k.state, svc.name, 'off']]);
      }
    }
  }
  return steps;
}

/* --------------------------- Linux (GNOME) --------------------------- */
async function enableLinux(host, httpPort) {
  await run('gsettings', ['set', 'org.gnome.system.proxy', 'mode', 'manual']).catch(() => {});
  for (const p of ['http', 'https']) {
    await run('gsettings', ['set', `org.gnome.system.proxy.${p}`, 'host', host]).catch(() => {});
    await run('gsettings', ['set', `org.gnome.system.proxy.${p}`, 'port', String(httpPort)]).catch(() => {});
  }
}
async function disableLinux() {
  await run('gsettings', ['set', 'org.gnome.system.proxy', 'mode', 'none']).catch(() => {});
}

/* --------------------------- the journal --------------------------- */
/*
 * What the system proxy was before WE set it, in a small file in userData.
 *
 * Without it, three things went wrong. A disconnect only switched ProxyEnable
 * off, so a corporate proxy the user had was overwritten on connect and gone
 * for good after. setSystemProxy(false) ran on every disconnect, quit and exit
 * — even in a TUN-only session that never set the proxy — which killed that
 * same corporate proxy. And an app that died connected (a crash, Task Manager,
 * the update installer closing it) left the machine aimed at 127.0.0.1:30809
 * with nothing listening: the UI said disconnected, every browser failed, and
 * nothing repaired it at launch.
 *
 * So: the record is written BEFORE the first change (a crash in between still
 * leaves it), a second enable keeps the first record (our own proxy is never
 * "what was there before"), a disable restores it only when it exists — no
 * record, not ours to touch — and deletes it; the launch restores a record a
 * dead session left (repairSystemProxy), and the exit hook does it
 * synchronously (restoreSystemProxySync). Linux keeps the old behaviour.
 */
let journalFile = null;

/** The journal file (the desktop's, or the headless service's own); null keeps the old blind enable/disable. */
function useProxyJournal(file) { journalFile = file || null; }

function readJournal(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

function writeJournal(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function clearJournal(file) {
  try { fs.rmSync(file, { force: true }); } catch { /* nothing to clear */ }
}

const journaled = (platform) => platform === 'win32' || platform === 'darwin';

/**
 * One proxy operation at a time. The launch repair is not awaited by anyone,
 * and an auto-connect a second later must not snapshot the machine halfway
 * through it — nor may the repair undo a proxy that connect has just set.
 */
let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

async function enableJournaled(platform, { host, httpPort, socksPort }, { exec, journal }) {
  const ours = platform === 'win32' ? `${host}:${httpPort}` : { host, httpPort, socksPort };
  const server = `${host}:${httpPort}`;
  const existing = readJournal(journal);
  let fresh = false;
  if (!existing) {
    // Before the first change. An unreadable snapshot still journals (null):
    // the disable then does what it always did, instead of nothing.
    const rec = { platform, ours, written: [server], at: new Date().toISOString() };
    if (platform === 'win32') {
      rec.win = null;
      try { rec.win = parseWinProxy(await exec('powershell', psArgs(WIN_SNAPSHOT_PS))); } catch { /* unknown */ }
      // A proxy on OUR port is a leftover of ours (a restore that failed
      // halfway, a build before the journal that died connected), whatever list
      // it carries: our core holds the port, nothing else can be serving it.
      // Never "what was there before" — recorded as off, or every disconnect
      // would switch a dead proxy back on.
      const w = rec.win;
      if (w && Number(w.ProxyEnable) === 1 && w.ProxyServer === server) rec.win = Object.assign({}, w, { ProxyEnable: 0 });
    } else {
      rec.mac = null;   // unknown — not "no services": the restore then switches ours off everywhere
      try { rec.mac = await macSnapshot(exec); } catch { /* unknown */ }
    }
    writeJournal(journal, rec);
    fresh = true;
  } else {
    // Keep the original record. Name what is ours now — and remember EVERY
    // server written this session, before the write: one that timed out may
    // still have landed, and a port change whose write failed leaves the old one.
    const written = [...new Set([...writtenOf(existing), server])];
    if (JSON.stringify(existing.ours) !== JSON.stringify(ours) || written.length !== writtenOf(existing).length) {
      writeJournal(journal, Object.assign({}, existing, { ours, written }));
    }
  }
  try {
    if (platform === 'win32') await enableWindows(host, httpPort, exec);
    else await enableMac(host, socksPort, httpPort, exec);
  } catch (e) {
    // networksetup refused every service: nothing was set, so nothing is to be put back
    if (fresh && platform === 'darwin') clearJournal(journal);
    throw e;
  }
}

/** Every `host:port` written this session (a journal from before `written` names only `ours`). */
function writtenOf(j) {
  if (Array.isArray(j.written) && j.written.length) return j.written.map(String);
  if (typeof j.ours === 'string') return [j.ours];
  return j.ours && j.ours.host ? [`${j.ours.host}:${j.ours.httpPort}`] : [];
}

/** The `host:port` our core serves right now (the last enable's). */
function oursOf(j) {
  if (typeof j.ours === 'string') return j.ours;
  return j.ours && j.ours.host ? `${j.ours.host}:${j.ours.httpPort}` : null;
}

const PROBE_MS = 500;
/**
 * Does anything accept a TCP connection on `server` (a loopback host:port)?
 * true, false (refused: nothing there), or null when it could not be told —
 * not loopback, a timeout, any other error. ~500 ms at most.
 */
function probeListener(server) {
  const m = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}):(\d{1,5})$/.exec(String(server == null ? '' : server));
  if (!m) return Promise.resolve(null);
  return new Promise((resolve) => {
    let s = null;
    let timer = null;
    const done = (v) => { clearTimeout(timer); try { s && s.destroy(); } catch {} resolve(v); };
    try {
      s = net.connect({ host: m[1], port: Number(m[2]) });
      timer = setTimeout(() => done(null), PROBE_MS);
      if (timer.unref) timer.unref();
      s.once('connect', () => done(true));
      s.once('error', (e) => done(e && e.code === 'ECONNREFUSED' ? false : null));
    } catch { done(null); }
  });
}

/**
 * Is the proxy on the machine right now still the one WE set? Two answers,
 * for two moments:
 *  - `session` (a disconnect, a reapply, a give-up): our core holds the port
 *    it serves now, so a proxy aimed at THAT one is ours whatever its bypass
 *    list and its switch say — a half-done enable, a list re-saved while
 *    connected. An older port we wrote this session is ours only under our own
 *    list (a port change whose write failed): with another list, another
 *    client has taken it since and it is theirs.
 *  - `launch`: no core of ours runs, so the port itself answers. Nothing
 *    listening on it: our dead leftover, whatever list it carries (restored).
 *    A listener: another client (v2rayN on 10809, say) — left alone, even
 *    under our list. When the probe cannot tell, our exact list decides.
 *    Switched off (a restore that died after its first step, say), nobody is
 *    using it and the record is finished.
 */
async function ownsWin(cur, j, when, probe) {
  const server = cur.ProxyServer;
  if (!writtenOf(j).includes(server)) return false;
  const ourList = cur.ProxyOverride === WIN_BYPASS;
  if (when !== 'launch') return server === oursOf(j) || ourList;
  if (Number(cur.ProxyEnable) !== 1) return true;
  const busy = await probe(server);
  return busy == null ? ourList : !busy;
}
/**
 * The same answer for a Mac, service by service (any one of ours will do: the
 * restore puts every recorded service back, but for theirsMac's). There is no
 * list of ours to go by: an older port — and, at launch, any port — is ours
 * while nothing listens on it (a probe that cannot tell keeps the old answer:
 * ours).
 */
async function ownsMac(cur, j, when, probe) {
  const written = writtenOf(j);
  const ours = oursOf(j);
  for (const s of cur) {
    const w = s.web;
    if (!w || !w.server) continue;
    const server = `${w.server}:${w.port}`;
    if (!written.includes(server)) continue;
    if (when !== 'launch' && server === ours) return true;
    if (when === 'launch' && !w.enabled) return true;
    if (await probe(server) !== true) return true;
  }
  return false;
}

/**
 * The services that carry ANOTHER client's live proxy: switched on to a port
 * we wrote, with something listening there that is not our core (at launch
 * no core of ours runs; during a session ours holds the port it serves now).
 * The restore passes them by — a service of ours switched off made the whole
 * record ours, and rewrote theirs with it.
 */
async function theirsMac(cur, j, when, probe) {
  const written = writtenOf(j);
  const live = when === 'launch' ? null : oursOf(j);
  const out = new Set();
  for (const s of cur || []) {
    const w = s.web;
    if (!w || !w.server || !w.enabled) continue;
    const server = `${w.server}:${w.port}`;
    if (written.includes(server) && server !== live && await probe(server) === true) out.add(s.name);
  }
  return out;
}

/** One probe per server for a whole restore (a Mac asks for each service). */
function probeOnce(probe) {
  const seen = new Map();
  return (server) => {
    if (!seen.has(server)) seen.set(server, Promise.resolve().then(() => probe(server)));
    return seen.get(server);
  };
}

/**
 * Put the journaled state back and spend the journal. Resolves false when
 * there was none (not ours to touch), 'not-ours' when the proxy on the machine
 * is no longer the one we set — someone changed it while we were connected, or
 * since the crash: theirs, left alone, and the stale record goes — else true.
 * A snapshot that cannot be read restores anyway: the journal says we set it.
 */
async function restoreJournaled(platform, { exec, journal, when = 'session', probe = probeListener }) {
  const j = readJournal(journal);
  if (!j) return false;
  if (platform === 'win32') {
    let cur = null;
    try { cur = parseWinProxy(await exec('powershell', psArgs(WIN_SNAPSHOT_PS))); } catch { /* unknown */ }
    if (cur && !(await ownsWin(cur, j, when, probe))) { clearJournal(journal); return 'not-ours'; }
    const ok = await runWinRestore(winRestoreSteps(j.win), exec);
    await refreshWindows(exec).catch(() => {});
    // something could not be put back: keep the record for the next launch
    if (!ok) return true;
  } else {
    let cur = null;
    try { cur = await macSnapshot(exec); } catch { /* unknown */ }
    const busy = probeOnce(probe);
    if (cur && !(await ownsMac(cur, j, when, busy))) { clearJournal(journal); return 'not-ours'; }
    const theirs = await theirsMac(cur, j, when, busy);
    if (!Array.isArray(j.mac)) {
      await disableMac(exec).catch(() => {});   // nothing known about before: the old disable
    } else {
      for (const [cmd, args] of macRestoreSteps(j.mac.filter(s => !(s && theirs.has(s.name))))) await exec(cmd, args).catch(() => {});
      // A service the record never saw (plugged in, renamed, or set by a
      // server switch's second enable) that carries OUR proxy: switched off.
      const recorded = new Set(j.mac.map(s => s && s.name));
      const o = j.ours || {};
      for (const svc of cur || []) {
        if (recorded.has(svc.name) || theirs.has(svc.name)) continue;
        for (const k of MAC_KINDS) {
          const r = svc[k.key];
          const port = Number(k.key === 'socks' ? o.socksPort : o.httpPort);
          if (r && r.enabled && r.server === o.host && r.port === port) await exec('networksetup', [k.state, svc.name, 'off']).catch(() => {});
        }
      }
    }
  }
  clearJournal(journal);
  return true;
}

/* --------------------------- public API --------------------------- */
/**
 * @param {boolean} enabled
 * @param {object} [opts] host, httpPort, socksPort; and for the tests `exec`
 *   (the async runner), `platform`, `journal` (defaults to useProxyJournal's)
 *   and `probe` (is anything listening on a host:port — see probeListener).
 */
async function setSystemProxy(enabled, opts = {}) {
  const host = opts.host || '127.0.0.1';
  const httpPort = opts.httpPort || 30809;
  const socksPort = opts.socksPort || 30808;
  const platform = opts.platform || os.platform();
  const exec = opts.exec || run;
  const journal = opts.journal !== undefined ? opts.journal : journalFile;
  const probe = opts.probe || probeListener;

  if (journal && journaled(platform)) {
    return serial(() => (enabled
      ? enableJournaled(platform, { host, httpPort, socksPort }, { exec, journal })
      : restoreJournaled(platform, { exec, journal, probe })));
  }
  if (enabled) {
    if (platform === 'win32') return enableWindows(host, httpPort, exec);
    if (platform === 'darwin') return enableMac(host, socksPort, httpPort, exec);
    return enableLinux(host, httpPort);
  } else {
    if (platform === 'win32') return disableWindows(exec);
    if (platform === 'darwin') return disableMac(exec);
    return disableLinux();
  }
}

/**
 * At launch: a journal left behind means the last session died with the proxy
 * set. Put it back — but only while the proxy is still OURS: one someone set
 * since the crash is theirs, and the stale record just goes (see ownsWin /
 * ownsMac: at launch the port decides — nothing listening is our dead
 * leftover, a listener is another client). On Windows, with no journal, the
 * proxy a build before the journal left (the one that died connected, or that
 * the update installer closed) is recognised by our own exact bypass list AND
 * `opts.legacyServer` — this app's own 127.0.0.1:port, since a sibling build
 * (the Plus fork) writes the same list for its own port and may be connected
 * right now — with nothing listening there, and switched off. Resolves
 * 'restored' | 'dropped' | 'legacy' | null; never throws.
 */
function repairSystemProxy(opts = {}) {
  const platform = opts.platform || os.platform();
  const exec = opts.exec || run;
  const journal = opts.journal !== undefined ? opts.journal : journalFile;
  const probe = opts.probe || probeListener;
  if (!journal || !journaled(platform)) return Promise.resolve(null);
  return serial(async () => {
    if (readJournal(journal)) {
      const r = await restoreJournaled(platform, { exec, journal, when: 'launch', probe });
      return r === 'not-ours' ? 'dropped' : 'restored';
    }
    // No journal: only a pre-journal leftover on OUR port is left to look
    // for, and only on Windows. One `reg query`, not a PowerShell (plan 02
    // W7): this runs at every launch, and an auto-connect's proxy step queues
    // behind it (serial).
    if (platform !== 'win32' || !opts.legacyServer) return null;
    let cur = null;
    try { cur = parseRegProxy(await exec('reg', ['query', WIN_REG])); } catch { /* unknown */ }
    // No record says we set it, so our exact list must, as well as a port nobody answers on.
    if (cur && Number(cur.ProxyEnable) === 1 && cur.ProxyOverride === WIN_BYPASS
        && await ownsWin(cur, { ours: opts.legacyServer }, 'launch', probe)) {
      await disableWindows(exec).catch(() => {});
      return 'legacy';
    }
    return null;
  }).catch(() => null);
}

/**
 * The exit hook's version: synchronous, bounded, never throws. The journal is
 * the only authority — none means we set nothing. It does not ask whether the
 * proxy is still ours (no PowerShell on the way out, and none for the WinINet
 * refresh either; browsers watch the registry key anyway). Bounded twice: each
 * command by its own timeout, the whole by `budgetMs` — a machine shutting down
 * gives seconds, and a Mac has up to six networksetup calls per service. What
 * did not fit stays journaled for the next launch.
 */
function restoreSystemProxySync(opts = {}) {
  const platform = opts.platform || os.platform();
  const journal = opts.journal !== undefined ? opts.journal : journalFile;
  const run1 = opts.execSync || ((cmd, args) => execFileSync(cmd, args, { windowsHide: true, stdio: 'ignore', timeout: 3000 }));
  const deadline = Date.now() + (opts.budgetMs == null ? 8000 : opts.budgetMs);
  let late = false;
  const execSync = (cmd, args) => {
    if (Date.now() >= deadline) { late = true; throw new Error('out of time'); }
    return run1(cmd, args);
  };
  if (!journal || !journaled(platform)) return false;
  const j = readJournal(journal);
  if (!j) return false;
  // macOS with nothing recorded: switching ours off needs the service list,
  // which this path cannot read — the journal stays for the launch repair
  if (platform === 'darwin' && !Array.isArray(j.mac)) return false;
  let ok = true;
  if (platform === 'win32') ok = runWinRestoreSync(winRestoreSteps(j.win), execSync);
  else for (const [cmd, args] of macRestoreSteps(j.mac)) { try { execSync(cmd, args); } catch { /* best effort */ } }
  if (ok && !late) clearJournal(journal);
  return true;
}

module.exports = {
  setSystemProxy, useProxyJournal, repairSystemProxy, restoreSystemProxySync,
  parseMacServices, enableMac, disableMac, parseWinProxy, probeListener, WIN_BYPASS,
  parseRegProxy, winEnableScript
};
