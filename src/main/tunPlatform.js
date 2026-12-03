'use strict';
/**
 * What both TUN backends share — tun2socks (tunManager.js) and sing-box
 * (tunSingbox.js): command plumbing, the Windows gateway/adapter queries, the
 * macOS route/service/DNS lookups, the privileged-script runner, and the two
 * facts the rest of the app needs about our adapters: which interface names
 * are ours, and which physical interface carries the default route.
 *
 * Every helper here was moved out of tunManager.js unchanged in behaviour
 * (the adapter name became a parameter); the tests pin what they parse.
 */

const { execFile, execFileSync } = require('child_process');
const os = require('os');
const net = require('net');
const dns = require('dns').promises;

/** The adapter names the backends create. */
const TUN2SOCKS_ADAPTER = 'XrayTun';    // tunManager.js — the wintun adapter it names
const SINGBOX_ADAPTER = 'IRNetFree';    // tunSingbox.js — sing-box's `interface_name`

/**
 * Is this network interface one WE create for TUN mode?
 *
 * The network watcher must not count our own adapter as part of the machine's
 * network: rebuilding the tunnel destroys and recreates it (on Windows with a
 * fresh GUID, on macOS possibly under a different utun unit), so every
 * recovery would otherwise look like the network change that triggers the
 * next one — a single Wi-Fi switch would rebuild forever.
 *
 * Deliberately broad on macOS: the kernel picks the utun unit, so we cannot know
 * in advance which one is ours. The cost is that a change on someone else's utun
 * (another VPN, iCloud Private Relay) does not trigger a recovery on its own —
 * far cheaper than an unbreakable rebuild loop, and a genuine change there almost
 * always moves the physical interface too.
 */
function isOwnTunInterface(name) {
  const n = String(name == null ? '' : name);
  if (!n) return false;
  if (n === TUN2SOCKS_ADAPTER) return true;   // Windows: the wintun adapter tun2socks names
  if (n === SINGBOX_ADAPTER) return true;     // Windows/Linux: sing-box's interface_name
  if (/^utun\d*$/i.test(n)) return true;      // macOS: the unit the kernel picks (either backend)
  return n === 'tun0';                        // Linux: tunManager's startLinux() fixed device
}

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: options.timeout || 0 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).toString().trim()));
      resolve((stdout || '').toString());
    });
  });
}

/**
 * The argv for every PowerShell script the app runs.
 *
 * Windows PowerShell 5.1 writes REDIRECTED stdout in the console's OEM code
 * page, and everything here decodes it as UTF-8 — so an adapter someone renamed
 * "اترنت", or any adapter on a Chinese or Russian Windows, came back as "?????".
 * xray was then bound to an interface that does not exist (TUN "connected",
 * nothing passing), and `?` is a wildcard to `-InterfaceAlias`, so the leak
 * guard's override hit "Wi-Fi" as well. The output is switched to UTF-8 first.
 * That line travels as its own argument ahead of the script — powershell.exe
 * joins everything after -Command with a space — so the script stays one
 * untouched string; the try/catch lets a process with no console still run.
 */
const PS_UTF8 = 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {};';
function psArgs(script) {
  return ['-NoProfile', '-NonInteractive', '-Command', PS_UTF8, script];
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * The limit on a query that only READS the machine's network (plan 02 W12):
 * the default route and its adapter, an adapter's state. Each used to wait
 * for ever (run's timeout 0) — one PowerShell that never returned held a
 * connect, a recovery or the adapter wait with it. Never on a script that
 * changes something: a kill halfway through a change is worse than a wait.
 */
const READ_TIMEOUT_MS = 15000;

/** Single-quote a value for bash. */
function sh(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

/** Single-quote a value for PowerShell (a quote inside doubles itself) — leakGuard's script generators and the downloader's unzip. */
function psQuote(s) { return `'${String(s == null ? '' : s).replace(/'/g, "''")}'`; }

/** How long `net session` may hold the main thread (it is synchronous): normally a fraction of a second. */
const ELEVATION_CHECK_MS = 5000;

/**
 * The Windows elevation question, asked once per process (plan 02 W1). An
 * elevated token cannot be gained or lost by a running process, and the
 * packaged build always runs elevated (`requireAdministrator`), so `net
 * session` — synchronous, on the main thread, net.exe then net1.exe — ran at
 * every launch, every window load and every TUN start for an answer that
 * never changes. `exec` is execFileSync's shape (injected by the tests).
 *
 * A check that was cut off by its time limit is not an answer and is not
 * remembered: the next ask runs it again.
 */
function elevationCheck(exec = execFileSync) {
  let known = null;
  return function elevatedWin() {
    if (known !== null) return known;
    try {
      // `net session` only succeeds when elevated.
      exec('net', ['session'], { stdio: 'ignore', windowsHide: true, timeout: ELEVATION_CHECK_MS });
      known = true;
      return true;
    } catch (e) {
      const cutOff = !!(e && (e.code === 'ETIMEDOUT' || e.signal));
      if (!cutOff) known = false;
      return false;
    }
  };
}
const elevatedWin = elevationCheck();

/**
 * Whether TUN mode can be activated without a separate "relaunch elevated"
 * step.
 *  - Windows: true only when the process is already Administrator (asked
 *             once per process: elevationCheck).
 *  - macOS:   true when root OR when we can escalate per-operation through
 *             `osascript` (a one-time password prompt at connect time).
 *  - Linux:   true only when running as root.
 */
function isElevated(plat = os.platform()) {
  if (plat === 'darwin') {
    try { if (process.getuid && process.getuid() === 0) return true; } catch {}
    // osascript is always present on macOS → we can prompt for privileges.
    return true;
  }
  if (plat !== 'win32') {
    try { return !!(process.getuid && process.getuid() === 0); } catch { return false; }
  }
  return elevatedWin();
}

/**
 * Resolve one or many hostnames/IPs to all their IPv4 addresses — and, with
 * `opts.ipv6`, their IPv6 addresses too (the sing-box backend routes v6 through
 * the tunnel, so a v6 server address must be on its exclusion list or the
 * proxy's own traffic would loop). Without the flag this is exactly the
 * tun2socks behaviour: A records only.
 */
async function resolveServerIps(serverAddress, opts = {}) {
  const inputs = Array.isArray(serverAddress) ? serverAddress : [serverAddress];
  const all = [];
  for (const addr of inputs) {
    if (!addr) continue;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) { all.push(addr); continue; }
    if (opts.ipv6 && /^[0-9a-f:]+$/i.test(addr) && addr.includes(':')) { all.push(addr); continue; }
    try {
      const res = await dns.lookup(addr, { family: opts.ipv6 ? 0 : 4, all: true });
      for (const r of res) if (r.address) all.push(r.address);
    } catch { /* unresolved — skip */ }
  }
  return [...new Set(all)];
}

/**
 * Every IPv4 default route in the ACTIVE store, with the state and metric of
 * its interface. The pick happens in pickDefaultRouteWin, where it is tested.
 *
 * DEFAULT_ROUTE_ROWS_PS only collects the rows into `$out`; DEFAULT_ROUTES_PS
 * prints them. The split exists so netLinks.js can print the very same rows
 * next to the adapters in ONE PowerShell (each start costs half a second) —
 * DEFAULT_ROUTES_PS itself is the same text it always was.
 */
const DEFAULT_ROUTE_ROWS_PS = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$ifs = @{}',
  'foreach ($i in @(Get-NetIPInterface -AddressFamily IPv4)) { $ifs[[int]$i.ifIndex] = $i }',
  '$out = @()',
  "foreach ($r in @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -PolicyStore ActiveStore)) {",
  '$i = $ifs[[int]$r.ifIndex]',
  '$out += [pscustomobject]@{ nextHop = [string]$r.NextHop; ifIndex = [int]$r.ifIndex; alias = [string]$r.InterfaceAlias;'
    + ' routeMetric = [int]$r.RouteMetric; ifMetric = $(if ($i) { [int]$i.InterfaceMetric } else { $null });'
    + " state = $(if ($i) { [string]$i.ConnectionState } else { '' }) }",
  '}'
].join('\n');
const DEFAULT_ROUTES_PS = DEFAULT_ROUTE_ROWS_PS + '\n' + 'ConvertTo-Json -InputObject @($out) -Compress';

/**
 * The default route Windows itself routes by, out of that query's rows:
 * `{ nextHop, ifIndex }` as strings, both '' when there is none.
 *
 * The old one-liner sorted Get-NetRoute by RouteMetric alone and took the
 * first row, and three kinds of row fooled it after a network switch:
 *  - a default route on an interface that is no longer CONNECTED. The table
 *    keeps routes of a disconnected interface (netsh shows them, route print
 *    does not), and without `-PolicyStore` Get-NetRoute also lists the
 *    persistent store, where an unplugged NIC's static gateway lives on;
 *  - a tie: every DHCP gateway has RouteMetric 0, and what Windows actually
 *    compares is route metric + INTERFACE metric — so on a machine with two
 *    live gateways the listing order chose, not the metric;
 *  - our own adapters, which are not a way out of the machine.
 * Naming a dead NIC here binds every dial Xray makes to it (directInterface)
 * and, on the tun2socks backend, pins the server's bypass route to a gateway
 * that is gone — a rebuilt tunnel that passes nothing, reported as restored.
 *
 * When no row says anything about its interface (Get-NetIPInterface failed),
 * every row still counts, ordered by what is known — never "no gateway" for
 * want of a fact the old query never had either.
 */
function pickDefaultRouteWin(rows) {
  const best = liveDefaultRoutesWin(rows)[0];
  return best ? { nextHop: String(best.nextHop), ifIndex: String(best.ifIndex) } : { nextHop: '', ifIndex: '' };
}

/**
 * Every row pickDefaultRouteWin chooses from, best first — the pick is the
 * first of them. netLinks.js lists them all: each is an internet the machine
 * could leave by.
 *
 * `onLink` also keeps a default route with no next hop (0.0.0.0): a PPPoE
 * dial-up or a mobile-broadband adapter routes that way, and binding a socket
 * to it (sockopt.interface) works. The pick never wants one — tun2socks pins
 * the server's /32 to a next hop — so it stays off by default.
 */
function liveDefaultRoutesWin(rows, { onLink = false } = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(r => r && typeof r === 'object');
  const hopOk = (r) => (net.isIPv4(String(r.nextHop || '')) && r.nextHop !== '0.0.0.0') || (onLink && r.nextHop === '0.0.0.0');
  const usable = list.filter(r => hopOk(r)
    && /^\d+$/.test(String(r.ifIndex == null ? '' : r.ifIndex)) && !isOwnTunInterface(r.alias));
  const known = usable.some(r => r.state);
  // the enum's name, or its value should it ever arrive unnamed (Connected = 1)
  const live = known ? usable.filter(r => /^(connected|1)$/i.test(String(r.state || ''))) : usable;
  const num = (v) => Number(v) || 0;
  live.sort((a, b) => (num(a.routeMetric) + num(a.ifMetric)) - (num(b.routeMetric) + num(b.ifMetric))
    || num(a.ifMetric) - num(b.ifMetric) || num(a.ifIndex) - num(b.ifIndex));
  return live;
}

/** The rows of DEFAULT_ROUTES_PS (one PowerShell); [] when it printed no JSON. */
async function defaultRouteRowsWin() {
  const out = (await run('powershell', psArgs(DEFAULT_ROUTES_PS), { timeout: READ_TIMEOUT_MS })).trim();
  try { return JSON.parse(out || '[]'); } catch { return []; }
}

/** Discover the current default gateway + interface index (Windows). */
async function getDefaultGatewayWin() {
  return pickDefaultRouteWin(await defaultRouteRowsWin());
}

/** Get the interface index of a TUN adapter once it exists (Windows). */
async function getTunIfIndex(name) {
  const ps = `(Get-NetAdapter -Name '${name}' -ErrorAction SilentlyContinue).ifIndex`;
  const out = (await run('powershell', psArgs(ps))).trim();
  return out ? out.split(/\s+/)[0].trim() : null;
}

/**
 * Wait until the adapter exists AND its admin/connect state is up (Windows).
 * `cancelled()` true ends the wait early (with false): the caller has its
 * answer from elsewhere (waitForAdapterListed).
 */
async function waitForAdapter(name, timeout, cancelled = () => false) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline && !cancelled()) {
    try {
      const ps = `(Get-NetAdapter -Name '${name}' -ErrorAction SilentlyContinue).Status`;
      const out = (await run('powershell', psArgs(ps), { timeout: READ_TIMEOUT_MS })).trim();
      if (out && /Up/i.test(out)) return true;
    } catch {}
    await delay(400);
  }
  return false;
}

/**
 * Wait for an adapter the cheap way first (plan 02 W6): Node's own list of
 * interfaces, every `pollMs`. On Windows libuv lists an adapter only once it
 * is operationally up and has an address — the state the PowerShell poll
 * waits for, without a PowerShell start (about half a second) per look and
 * 400 ms between looks. Should Node never list it, the PowerShell poll
 * (`slow`, waitForAdapter's shape) starts after `fallbackAfterMs` with the
 * rest of the time. true as soon as either sees the adapter up; false when
 * the PowerShell poll gave up, or when `cancelled()` (the backend died).
 *
 * Assumption to confirm on Windows: a name in os.networkInterfaces() is ready
 * for `netsh … dnsservers` — the state Get-NetAdapter calls Up.
 */
function waitForAdapterListed(name, timeout, {
  list = () => os.networkInterfaces(), pollMs = 100, fallbackAfterMs = 1000, slow = waitForAdapter, cancelled = () => false
} = {}) {
  return new Promise((resolve) => {
    let over = false;
    let pollTimer = null;
    let slowTimer = null;
    const finish = (v) => {
      if (over) return;
      over = true;
      clearTimeout(pollTimer);
      clearTimeout(slowTimer);
      resolve(v);
    };
    const deadline = Date.now() + timeout;
    const poll = () => {
      if (over) return;
      if (cancelled()) { finish(false); return; }
      let seen = false;
      try { seen = Object.prototype.hasOwnProperty.call(list() || {}, name); } catch { /* the slow way decides */ }
      if (seen) { finish(true); return; }
      if (Date.now() < deadline) pollTimer = setTimeout(poll, pollMs);
    };
    slowTimer = setTimeout(() => {
      if (over) return;
      Promise.resolve()
        .then(() => slow(name, Math.max(0, timeout - fallbackAfterMs), () => over || cancelled()))
        .then((ok) => finish(!!ok), () => finish(false));
    }, fallbackAfterMs);
    poll();
  });
}

/** Run a privileged shell script: directly if root, else via an osascript
 * GUI prompt (`do shell script ... with administrator privileges`). */
async function runScriptPrivileged(scriptPath, options = {}) {
  const isRoot = !!(process.getuid && process.getuid() === 0);
  if (isRoot) {
    return run('/bin/bash', [scriptPath], options);
  }
  // AppleScript string: escape backslashes and double quotes; the path may
  // contain spaces (e.g. ".../Application Support/IRNetFree/...").
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const cmd = `do shell script "/bin/bash \\"${esc(scriptPath)}\\"" with administrator privileges`;
  return run('osascript', ['-e', cmd], options);
}

/** Parse `route -n get default` → { gateway, device } (macOS). */
async function getDefaultRouteMac() {
  let out = '';
  try { out = await run('route', ['-n', 'get', 'default'], { timeout: READ_TIMEOUT_MS }); } catch { out = ''; }
  const gw = (out.match(/gateway:\s*([^\s]+)/) || [])[1] || '';
  const dev = (out.match(/interface:\s*([^\s]+)/) || [])[1] || '';
  return { gateway: gw.trim(), device: dev.trim() };
}

/** Map a BSD device (en0) to its networksetup service name ("Wi-Fi"). */
async function serviceForDeviceMac(device) {
  if (!device) return null;
  let out = '';
  try { out = await run('networksetup', ['-listnetworkserviceorder']); } catch { return null; }
  // Blocks look like:
  //   (1) Wi-Fi
  //   (Hardware Port: Wi-Fi, Device: en0)
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`Device:\\s*${device}\\)`).test(lines[i])) {
      const name = (lines[i - 1] || '').replace(/^\(\d+\)\s*/, '').trim();
      if (name) return name;
    }
  }
  return null;
}

/** Current DNS servers for a service, or [] if set to automatic/DHCP. */
async function getServiceDnsMac(service, { strict = false } = {}) {
  if (!service) return [];
  let out = '';
  try { out = await run('networksetup', ['-getdnsservers', service]); } catch (e) { if (strict) throw e; return []; }
  if (/aren't any|any DNS Servers/i.test(out)) return [];
  return out.split('\n').map(s => s.trim()).filter(s => /^\d+\.\d+\.\d+\.\d+$/.test(s) || s.includes(':'));
}

/**
 * The physical interface that carries the default route, as
 * `{ name, ifIndex, gateway }` — null fields, never a throw, when nothing is
 * found. `name` is what Xray binds a direct outbound to (`sockopt.interface`:
 * the adapter's friendly name on Windows — "Wi-Fi" — the BSD device on macOS
 * — en0 — the `dev` on Linux). Read it BEFORE the tunnel is up: with a TUN
 * default route in place the answer may be the tunnel itself.
 *
 * Windows: the default-route query already carries the route's
 * InterfaceAlias — the adapter's friendly name, what Get-NetAdapter calls
 * `.Name` — so that is the name, from the same PowerShell (plan 02 W4; each
 * start costs about half a second). Only a row that came without one asks
 * Get-NetAdapter, as every read used to.
 */
async function physicalInterface(plat = os.platform()) {
  const none = { name: null, ifIndex: null, gateway: null };
  try {
    if (plat === 'win32') {
      const rows = await defaultRouteRowsWin();
      const gw = pickDefaultRouteWin(rows);
      const idx = String(gw.ifIndex || '').replace(/\D/g, '');
      if (!idx) return { name: null, ifIndex: null, gateway: gw.nextHop || null };
      const best = liveDefaultRoutesWin(rows)[0];
      let name = best && typeof best.alias === 'string' ? best.alias.trim() : '';
      if (!name) {
        const ps = `(Get-NetAdapter -InterfaceIndex ${idx} -ErrorAction SilentlyContinue).Name`;
        name = (await run('powershell', psArgs(ps), { timeout: READ_TIMEOUT_MS })).trim();
      }
      return { name: name || null, ifIndex: idx, gateway: gw.nextHop || null };
    }
    if (plat === 'darwin') {
      const r = await getDefaultRouteMac();
      return { name: r.device || null, ifIndex: null, gateway: r.gateway || null };
    }
    let out = '';
    try { out = await run('ip', ['route', 'show', 'default'], { timeout: READ_TIMEOUT_MS }); } catch { out = ''; }
    const line = out.split('\n').map(l => l.trim()).find(l => /^default\b/.test(l)) || '';
    const dev = (line.match(/\bdev\s+(\S+)/) || [])[1] || null;
    const via = (line.match(/\bvia\s+(\S+)/) || [])[1] || null;
    return { name: dev, ifIndex: null, gateway: via };
  } catch {
    return none;
  }
}

module.exports = {
  TUN2SOCKS_ADAPTER, SINGBOX_ADAPTER,
  isOwnTunInterface, run, psArgs, delay, sh, psQuote, READ_TIMEOUT_MS, isElevated, elevationCheck, ELEVATION_CHECK_MS, resolveServerIps,
  getDefaultGatewayWin, pickDefaultRouteWin, liveDefaultRoutesWin, DEFAULT_ROUTES_PS, DEFAULT_ROUTE_ROWS_PS, getTunIfIndex, waitForAdapter, waitForAdapterListed, runScriptPrivileged,
  getDefaultRouteMac, serviceForDeviceMac, getServiceDnsMac, physicalInterface
};
