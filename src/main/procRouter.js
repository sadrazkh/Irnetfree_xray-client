'use strict';
/**
 * Process-based routing helper.
 *
 * IMPORTANT: xray-core CANNOT match traffic by process — its routing rules only
 * understand domain/ip/port/source/etc, and there is no live routing reload
 * (only StatsService/HandlerService over gRPC). So we approximate process
 * routing the only honest way possible:
 *
 *   1. Resolve a chosen process NAME to the set of remote IPs its TCP
 *      connections currently use.
 *   2. Remember those IPs in a persisted, monotonically-growing per-process
 *      cache (with a TTL) so previously-seen destinations stay routed.
 *   3. Emit that IP set as ordinary xray `ip` routing rules toward the chosen
 *      outbound (done by the caller, before buildConfig).
 *   4. While connected, a watcher periodically re-resolves; when a routed
 *      process's IP set GROWS, it asks the host to rebuild the config (which
 *      briefly restarts xray — there is no hot routing reload).
 *
 * Limitations (surfaced in the UI): matches by destination IP, so other apps
 * hitting the same IPs are affected; short-lived/bursty connections may be
 * missed; visibility is limited to the user's own processes unless elevated.
 *
 * TWO NAMES PER PROCESS. Everything above keys on `name` — what the OS calls
 * the process (Windows `ProcessName`, lsof's COMMAND, the kernel's `comm`) —
 * and stored routing rules hold that value, so it never changes. But the
 * sing-box TUN's per-app rule (see tunApps.js / tunSingbox.js) matches the
 * image file's leaf name instead (`filepath.Base(ProcessPath)`, exactly, case
 * and all), which is a different string on every platform we support:
 * 'chrome' vs 'chrome.exe', 'Google\x20Chrome' vs 'Google Chrome',
 * 'telegram-deskto' (comm is capped at 15 chars) vs 'telegram-desktop'. So each
 * entry carries `exe` next to `name`, and the per-app picker offers THAT.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { psArgs } = require('./tunPlatform');

function run(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : (stdout || '').toString());
    });
  });
}

const isIPv4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
const isIPv6 = (s) => s.includes(':') && /^[0-9a-fA-F:]+$/.test(s);

/** Skip loopback / link-local / unspecified — never worth a routing rule. */
function isRoutable(ip) {
  if (!ip) return false;
  if (isIPv4(ip)) return ip !== '0.0.0.0' && !ip.startsWith('127.');
  if (isIPv6(ip)) {
    const l = ip.toLowerCase();
    return l !== '::' && l !== '::1' && !l.startsWith('fe80');
  }
  return false;
}

/** Extract the bare IP from an "ip:port" / "[ipv6]:port" endpoint. */
function ipFromEndpoint(s) {
  if (!s) return '';
  s = s.trim();
  if (s[0] === '[') { const i = s.indexOf(']'); return i > 0 ? s.slice(1, i) : ''; }
  const i = s.lastIndexOf(':');
  return i > 0 ? s.slice(0, i) : s;
}

/* -------------------------------- the two names -------------------------------- */
/** lsof escapes anything non-printable in COMMAND, spaces included: `\x20`. */
function decodeLsofEscapes(s) {
  return String(s).replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// "already carries an extension" is a SHORT alphanumeric tail: 'foo.scr' has
// one, 'OneDrive.Sync.Service' (whose image really is …Service.exe) does not.
const HAS_EXT = /\.[A-Za-z0-9]{1,4}$/;

/**
 * The name sing-box's `process_name` rule matches, for one enumerated
 * connection. Pure — `platform` is always passed in, never read from the host,
 * so this is testable (and reviewable) for all three OSes anywhere.
 *
 * `exe` is the hint the OS gave us, if any: the image leaf on Windows, the
 * resolved `/proc/<pid>/exe` on Linux. When there is none:
 *   win32  — the ProcessName plus '.exe' (an elevated / other-session process
 *            has no readable Path). Case comes from the ProcessName then, and
 *            sing-box compares case-sensitively; that is the best guess there is.
 *   other  — the name itself, with lsof's escapes decoded. Nothing is ever
 *            appended: a mac/linux binary has no extension.
 *
 * @param {{name?: string, pid?: number, exe?: string}} entry
 * @param {string} platform  'win32' | 'darwin' | 'linux' | …
 * @returns {string}
 */
function exeNameOf(entry, platform) {
  const e = entry || {};
  const name = String(e.name == null ? '' : e.name).trim();
  const hint = String(e.exe == null ? '' : e.exe).trim();
  if (platform === 'win32') {
    if (hint) return hint;
    if (!name) return '';
    return HAS_EXT.test(name) ? name : name + '.exe';
  }
  return decodeLsofEscapes(hint || name);
}

/** Basename of /proc/<pid>/exe, or '' (not Linux, process gone, another user's). */
function linuxExeOfPid(pid) {
  try { return path.basename(fs.readlinkSync('/proc/' + pid + '/exe')); } catch { return ''; }
}

/* ----------------------------- connection enumeration ----------------------------- */
/** [{ name, pid, remote, exe }] of established outbound TCP connections. */
async function connections() {
  if (os.platform() === 'win32') return winConnections();
  return unixConnections();
}

/**
 * Pure parser for the PowerShell line below: `name|pid|remote|imageLeaf`.
 * A line without the 4th field (an older build's output) still parses; the
 * image leaf is simply missing, and exeNameOf falls back.
 */
function parseWinConnections(text) {
  const conns = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length < 3) continue;
    const name = (parts[0] || '').trim();
    if (!name) continue;
    const entry = { name, pid: parseInt(parts[1], 10) || 0, remote: (parts[2] || '').trim(), exe: (parts[3] || '').trim() };
    entry.exe = exeNameOf(entry, 'win32');
    conns.push(entry);
  }
  return conns;
}

async function winConnections() {
  // Get-NetTCPConnection needs no elevation for the user's own processes; pid→
  // name mapping for SYSTEM/other-user processes may be blank (filtered out).
  // `Path` is the image file — readable only for a process we can open, so it
  // is emitted as a 4th field when we have it and left empty when we do not
  // (a property failure there is silent: it never reaches stderr or the exit code).
  const ps =
    "Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | " +
    "ForEach-Object { $proc=(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue); " +
    "if ($proc) { $e = if ($proc.Path) { Split-Path -Leaf $proc.Path } else { '' }; " +
    "\"$($proc.ProcessName)|$($_.OwningProcess)|$($_.RemoteAddress)|$e\" } }";
  // UTF-8 stdout: a process name outside the OEM code page would come back as
  // "????" and a rule on it would never match (see tunPlatform.psArgs)
  const out = await run('powershell', psArgs(ps));
  return parseWinConnections(out);
}

/**
 * Pure parser for `lsof -nP -iTCP -sTCP:ESTABLISHED +c 0`.
 *
 * The NAME column is `local->remote`; lsof prints the state after it
 * (`(ESTABLISHED)`), so the endpoint is the last column that actually holds an
 * arrow, not simply the last column.
 *
 * @param {string} text
 * @param {string} platform   for the exe mapping — always passed in
 * @param {(pid:number)=>string} exeOfPid  Linux only: /proc lookup (injectable)
 */
function parseLsof(text, platform = process.platform, exeOfPid = linuxExeOfPid) {
  const conns = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || /^COMMAND\s/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 9) continue;
    const name = cols[0];
    const pid = parseInt(cols[1], 10) || 0;
    const nameField = [...cols].reverse().find(c => c.includes('->')) || cols[cols.length - 1];
    const m = nameField.match(/->(\[?[0-9a-fA-F:.]+\]?):\d+$/);
    if (!m) continue;
    const ip = ipFromEndpoint(m[1]);
    const hint = platform === 'linux' ? exeOfPid(pid) : '';
    conns.push({ name, pid, remote: ip, exe: exeNameOf({ name, pid, exe: hint }, platform) });
  }
  return conns;
}

/**
 * Pure parser for `ss -tnp state established` (Linux fallback). `comm` is
 * capped at 15 characters, so the untruncated name comes from /proc.
 *
 * @param {string} text
 * @param {(pid:number)=>string} exeOfPid  injectable /proc lookup
 */
function parseSs(text, exeOfPid = linuxExeOfPid) {
  const conns = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || /^State|^Recv-Q/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    // columns: Recv-Q Send-Q Local Peer [Process]  (State filtered out)
    if (cols.length < 4) continue;
    const peer = cols[3];
    const ip = ipFromEndpoint(peer);
    const pm = line.match(/users:\(\("([^"]+)",pid=(\d+)/);
    const name = pm ? pm[1] : '';
    if (!name) continue;
    const pid = pm ? parseInt(pm[2], 10) : 0;
    conns.push({ name, pid, remote: ip, exe: exeNameOf({ name, pid, exe: exeOfPid(pid) }, 'linux') });
  }
  return conns;
}

async function unixConnections() {
  // Prefer lsof (present on macOS by default). `+c 0` disables the 9-char
  // command-name truncation so we get full process names.
  const lo = await run('lsof', ['-nP', '-iTCP', '-sTCP:ESTABLISHED', '+c', '0']);
  if (lo) return parseLsof(lo, os.platform());
  // Linux fallback: ss -tnp (process column needs root for other users).
  const ss = await run('ss', ['-tnp', 'state', 'established']);
  if (!ss) return [];
  return parseSs(ss);
}

/* ----------------------------- public helpers ----------------------------- */
/**
 * One row per process out of a connection list: [{name, exe, pid, count}].
 * Pure. Grouped by `name` (what the routing rules key on); `exe` is the first
 * one seen for that name — every connection of one process reports the same
 * image anyway — and never empty, so a caller always has something to offer.
 */
function aggregateProcesses(conns) {
  const byName = new Map();
  for (const c of (conns || [])) {
    if (!c || !c.name) continue;
    const cur = byName.get(c.name) || { name: c.name, exe: c.exe || c.name, pid: c.pid, count: 0 };
    cur.count++;
    byName.set(c.name, cur);
  }
  return [...byName.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** Processes that currently own outbound TCP connections: [{name, exe, pid, count}]. */
async function listProcesses() {
  return aggregateProcesses(await connections());
}

/** The routable remote IPs of one process name (case-insensitive) in a connection list. Pure. */
function ipsOfProcess(conns, name) {
  if (!name) return [];
  const want = String(name).toLowerCase();
  const set = new Set();
  for (const c of (conns || [])) {
    if (!c || String(c.name).toLowerCase() !== want) continue;
    if (isRoutable(c.remote)) set.add(c.remote);
  }
  return [...set];
}

const MAX_IPS_PER_PROC = 512;

/**
 * Merge live IPs for each name into the cache (monotonic union, TTL-stamped).
 * Mutates `cache`. Returns { ips: {name:[...]}, grew }.
 *
 * The connections are enumerated ONCE for every name (plan 02 W2): on Windows
 * each enumeration is a whole Get-NetTCPConnection | Get-Process PowerShell,
 * and it ran per routed app on every connect, every reload and every 20 s
 * while connected. `source` is the enumeration (injected by the tests).
 */
async function collectProcessIps(names, cache, source = connections) {
  const result = {};
  let grew = false;
  let conns = [];
  if (names.length) { try { conns = await source(); } catch { conns = []; } }
  for (const name of names) {
    const live = ipsOfProcess(conns, name);
    const entry = cache[name] || { ips: [], ts: 0 };
    const set = new Set(entry.ips);
    const before = set.size;
    for (const ip of live) set.add(ip);
    let ips = [...set];
    if (ips.length > MAX_IPS_PER_PROC) ips = ips.slice(ips.length - MAX_IPS_PER_PROC); // keep newest
    if (ips.length > before) grew = true;
    entry.ips = ips;
    entry.ts = Date.now();
    cache[name] = entry;
    result[name] = ips;
  }
  return { ips: result, grew };
}

/** Drop cache entries not seen within ttlMs. Mutates `cache`. */
function pruneProcCache(cache, ttlMs = 24 * 3600 * 1000) {
  const now = Date.now();
  for (const name of Object.keys(cache)) {
    const e = cache[name];
    if (!e || !e.ts || (now - e.ts) > ttlMs) delete cache[name];
  }
  return cache;
}

/**
 * How stale the stored "last seen" stamps may get when nothing else changed
 * (plan 02 W14). The watcher's tick re-stamps every routed process, and saving
 * that every 20 s rewrote the whole store for a timestamp; the stamp only
 * decides the 24-hour prune, so an hour behind is nothing to it.
 */
const PROC_CACHE_RESTAMP_MS = 3600 * 1000;

/**
 * Periodically re-resolves routed processes; when the IP set grows, calls
 * onGrow() (debounced via the busy flag) so the host can rebuild + restart xray.
 */
class ProcWatcher {
  constructor(opts = {}) {
    this.getNames = opts.getNames || (() => []);      // () => [process name,...]
    this.loadCache = opts.loadCache || (() => ({}));
    this.saveCache = opts.saveCache || (() => {});
    this.onGrow = opts.onGrow || (async () => {});
    this.onLog = opts.onLog || (() => {});
    this.intervalMs = opts.intervalMs || 20000;
    this.now = opts.now || Date.now;
    this.collect = opts.collect || collectProcessIps;   // (names, cache) → { ips, grew } (injected by the tests)
    this.timer = null;
    this.busy = false;
    this.savedAt = null;   // when this watcher last wrote the cache (null: not yet)
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick().catch(() => {}), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.busy = false;
  }

  async tick() {
    if (this.busy) return;
    const names = [...new Set((this.getNames() || []).filter(Boolean))];
    if (!names.length) return;
    const cache = this.loadCache();
    const before = Object.keys(cache).length;
    pruneProcCache(cache);
    const pruned = Object.keys(cache).length < before;
    const { grew } = await this.collect(names, cache);
    // Written only when it says something new: an address, an entry gone, or stamps an hour old (W14)
    const now = this.now();
    if (grew || pruned || this.savedAt === null || now - this.savedAt >= PROC_CACHE_RESTAMP_MS) {
      this.saveCache(cache);
      this.savedAt = now;
    }
    if (!grew) return;
    this.busy = true;
    try {
      this.onLog('Process routing: new destinations detected — updating routes', 'info');
      await this.onGrow();
    } catch (e) {
      this.onLog('Process routing rebuild failed: ' + (e.message || e), 'error');
    } finally {
      this.busy = false;
    }
  }
}

module.exports = {
  listProcesses,
  collectProcessIps,
  pruneProcCache,
  ProcWatcher,
  ipsOfProcess,
  PROC_CACHE_RESTAMP_MS,
  // pure, and exported for the tests: the OS output → the two names
  exeNameOf,
  parseWinConnections,
  parseLsof,
  parseSs,
  aggregateProcesses
};
