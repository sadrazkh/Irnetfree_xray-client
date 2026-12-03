#!/usr/bin/env node
'use strict';
/**
 * Boot OpenWrt (armsr/armv7) in QEMU and run openwrt/ci/guest-smoke.sh inside
 * it over the serial console.
 *
 *   node openwrt/ci/qemu-smoke.js --kernel <initramfs-kernel.bin> --ipk <irnetfree_x_all.ipk>
 *
 * The console is driven by markers: every command is followed by
 * `echo <marker>rc=$?`, and the driver waits for the marker to read the exit
 * code. The guest fetches the package and the script from a one-file HTTP
 * server here (slirp shows the host as 192.168.1.2). Exit 0 only when the
 * guest script exited 0 and printed SMOKE OK. Everything the guest prints is
 * streamed to stdout, so a red job has the whole story in its log.
 *
 * A boot that fails before guest-smoke.sh starts is booted once more, in a
 * fresh QEMU, and the log says so (bootWithRetry); a failure inside
 * guest-smoke.sh is the test and fails the job at once. However the run ends,
 * the last lines it writes say how, and what it waited for and for how long:
 * the job's annotations carry only the last 120 lines of this log (test.yml).
 */
const { spawn, spawnSync } = require('child_process');
const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');

function arg(name, def) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; }
const HOST_IP = '192.168.1.2';
const DNS_IP = '192.168.1.3';

/* ----------------------------- time ----------------------------- */
// The job's limit is 40 minutes (test.yml). The steps before this one took
// 23 s to about 70 s in the runs read on 2026-12-03 (one took 17 min, on an apt
// mirror: no budget here saves that run). Every wait below also ends by this
// budget, so a run out of time stops with its own reason as its last lines
// instead of being cut off by the job's limit.
const RUN_BUDGET_MS = 38 * 60000;
// One boot, up to the start of guest-smoke.sh. The slowest boot read so far
// had its LAN at 165 s (v1.48.0-beta.2's release); nine minutes leave room for
// a slow runner, and two boots plus the slowest smoke seen (23.05.5: the whole
// step took 21 min on 2026-12-03, boot included) still fit RUN_BUDGET_MS.
const BOOT_ATTEMPTS = 2;
const BOOT_BUDGET_MS = 9 * 60000;
// "Please press Enter" came 12 to 14 s into every boot read: three minutes of
// nothing is a hung boot, and a second boot is the better use of the time.
const CONSOLE_LIMIT_MS = 180000;
// by the guest's clock, from the prompt (see lanUpCommand); the route is quick once netifd runs
const LAN_LIMIT_S = 300;
const ROUTE_LIMIT_S = 90;
// the recovery steps (four rebuilds of the gateway on an emulated CPU) are
// the slow part; the job's own limit is 40 minutes
const SMOKE_LIMIT_MS = 32 * 60000;

/** How long a wait of `ms` may run from `now`: cut to the earliest deadline, which is named when it is what cut it. */
function capWait(ms, now, deadlines) {
  let cap = { ms, why: null };
  for (const d of deadlines || []) {
    const left = d.at - now;
    if (left < cap.ms) cap = { ms: Math.max(0, left), why: d.why };
  }
  return cap;
}

/** 95000 → "95 s", 754000 → "12 min 34 s". */
function secs(ms) {
  const s = Math.round(ms / 1000);
  return s < 120 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/* ----------------------------- the lines typed into the guest ----------------------------- */

/**
 * The most the guest's shell takes from one typed line. Its line editor
 * (busybox ash) keeps 510 characters and drops the rest without a word: run
 * 47182484709 typed a 542-character wait, both releases kept the first 510,
 * lost its closing `fi` and its marker, and sat at the `>` continuation prompt
 * until every boot timed out (tests/fixtures/qemu/line-editor-cut.json). So a
 * longer line is refused here, at once, by name.
 */
const MAX_TYPED_LINE = 510;

/** What is typed for `cmd`: the command, then its exit code behind a marker no other line carries. */
function markerLine(cmd, mark) { return `${cmd}; echo ${mark}rc=$?\n`; }
/**
 * The marker with its code, taken only once its line has ended: the console
 * arrives in pieces, and a read that stops inside "rc=127" would leave "rc=1".
 */
function markerRe(mark) { return new RegExp(`${mark}rc=(\\d+)\\s`); }

/**
 * A guest function, defined once after the shell answers: `irnf_wait <s>
 * <cond> <what> <onFail>` waits up to <s> seconds for <cond>, by the guest's
 * clock (a count of tries is no measure of time on an emulated CPU), says how
 * long it took, runs <onFail> when <cond> never held — and returns non-zero
 * then. The route wait it replaced ended in `{ ip addr; ip route; false; break; }`:
 * `break` exits 0, so a route that never came reported success, and the run
 * failed a step later at three downloads that could not have worked. A
 * function, not the loop written out in each line: written out, one wait
 * passed MAX_TYPED_LINE.
 */
const WAIT_FN = 'irnf_wait() { t0=$(date +%s); until eval "$2"; do [ $(($(date +%s) - t0)) -lt "$1" ] || break; sleep 1; done; ' +
  'if eval "$2"; then echo "$3: yes, after $(($(date +%s) - t0)) s"; else echo "$3: not within $1 s"; eval "$4"; false; fi; }';

/** One call of irnf_wait. Its arguments are quoted as they are, so none may carry what those quotes would expand. */
function guestWait(cond, limitS, what, onFail = '') {
  if (/["$`\\]/.test(cond + onFail) || /'/.test(what)) throw new Error(`guestWait: ${JSON.stringify(cond + ' / ' + what + ' / ' + onFail)} carries a quote or an expansion`);
  return `irnf_wait ${limitS} "${cond}" '${what}' "${onFail}"`;
}

/**
 * The root@OpenWrt prompt is not "booted": the host name is set early in the
 * init scripts, and netifd starts later. In the failed runs of v1.48.0-beta.2's
 * release (job 144482240068) and of 27199a7 (job 144446482926) netifd had not
 * started when the driver set the route: `/etc/init.d/network reload` answered
 * "Command failed: Not found" (no `network` object on ubus), `ip addr` showed
 * lo and eth0 DOWN, and br-lan came up at 165 s of the boot, right after the
 * third download had failed. So the driver waits for the LAN itself, and when
 * it never comes, shows what the boot is still running (the init script that
 * holds it is the answer) and what the system log last said.
 */
const LAN_IS_UP = "ubus call network.interface.lan status 2>/dev/null | jsonfilter -e '@.up' 2>/dev/null | grep -qx true";
function lanUpCommand(limitS) {
  return guestWait(LAN_IS_UP, limitS, 'the LAN up (netifd)',
    // ps without the kernel threads (their names are in brackets)
    "ip addr; ip route; echo '== still running:'; ps w | grep -v ' [[]'; logread 2>/dev/null | tail -n 10");
}

/**
 * The LAN is static 192.168.1.1 with no gateway; give it slirp's host as the
 * gateway THROUGH netifd (uci), not `ip route add`, which raced the bridge
 * coming up on the third run and is undone by any network reload. The
 * reload's own status is not read: the route appearing is what counts.
 */
function routeCommand(hostIp, dnsIp, limitS) {
  const wait = guestWait(`ip route show default | grep -q 'via ${hostIp}'`, limitS, `the default route via ${hostIp}`, 'ip addr; ip route');
  return `uci set network.lan.gateway='${hostIp}' && uci set network.lan.dns='${dnsIp}' && uci commit network && ` +
    `{ /etc/init.d/network reload; ${wait}; } && echo nameserver ${dnsIp} > /etc/resolv.conf`;
}

/* ----------------------------- the serial console ----------------------------- */
function waitError(message, kind) { return Object.assign(new Error(message), { kind }); }

class Console {
  /** `echo` gets everything the guest prints (stdout here); mute() stops it. */
  constructor(proc, echo = (s) => process.stdout.write(s)) {
    this.proc = proc; this.buf = ''; this.waiters = []; this.echo = echo;
    this.deadlines = [];   // { at, why }: every wait ends by the earliest of them
    this.dead = null;      // why there is no console any more
    this.closedP = new Promise((resolve) => { this.markClosed = resolve; });
    proc.stdout.on('data', (d) => this.feed(d));
    proc.stderr.on('data', (d) => this.feed(d));
    // a write after QEMU is gone emits EPIPE on its stdin: never an unhandled
    // 'error' that ends this script before it has said why it stopped
    proc.stdin.on('error', () => { /* the 'close' below says it */ });
    // a QEMU that dies, or never starts, ends every wait at once with that
    // reason instead of each wait running out its own time
    proc.on('error', (e) => this.gone(`QEMU could not start: ${e.message}`));
    proc.on('close', (code, signal) => { this.gone(`QEMU exited (${signal ? 'signal ' + signal : 'code ' + code})`); this.markClosed(true); });
  }
  feed(d) {
    const s = d.toString('utf8');
    if (this.echo) this.echo(s);
    this.buf += s;
    if (this.buf.length > 4e6) this.buf = this.buf.slice(-2e6);
    for (const w of [...this.waiters]) {
      const m = w.re.exec(this.buf);
      if (m) this.settle(w, null, m);
    }
  }
  settle(w, err, m) {
    const i = this.waiters.indexOf(w);
    if (i < 0) return;
    this.waiters.splice(i, 1);
    clearTimeout(w.timer);
    if (err) w.reject(err); else w.resolve(m);
  }
  gone(why) {
    if (this.dead) return;
    this.dead = why;
    for (const w of [...this.waiters]) this.settle(w, waitError(`${why} while waiting for ${w.what}`, 'gone'));
  }
  /** `re` in what the guest printed, within `ms` (cut by the deadlines); `what` names it in the error. */
  waitFor(re, ms, what = String(re)) {
    return new Promise((resolve, reject) => {
      const m = re.exec(this.buf);
      if (m) return resolve(m);
      if (this.dead) return reject(waitError(`${this.dead} before ${what}`, 'gone'));
      const cap = capWait(ms, Date.now(), this.deadlines);
      const w = { re, what, resolve, reject };
      w.timer = setTimeout(() => this.settle(w, cap.why
        ? waitError(`timed out after ${secs(cap.ms)} waiting for ${what}: ${cap.why} ran out`, 'budget')
        : waitError(`timed out after ${secs(ms)} waiting for ${what}`, 'timeout')), cap.ms);
      this.waiters.push(w);
    });
  }
  send(s) { if (!this.dead) this.proc.stdin.write(s); }
  mute() { this.echo = null; }
  /** true once QEMU has exited, false if it has not within `ms`. */
  closed(ms) { return Promise.race([this.closedP, new Promise((resolve) => setTimeout(() => resolve(false), ms).unref())]); }
  /** The last line the guest printed, for an error that would otherwise say only "nothing came". */
  lastLine() {
    const lines = this.buf.slice(-4000).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return (lines.pop() || '(nothing)').slice(0, 160);
  }
}

/* ----------------------------- the LuCI pages in a real browser ----------------------------- */
// The guest script proves the plugin, the menu and the ubus calls; that the
// pages RUN only a browser can show. After it passed, each IRNetFree tab is
// opened by this runner's Chrome through QEMU's forward to the guest's uhttpd
// (:80), logged in the way LuCI's login form does (a fresh image has no root
// password), and the DOM is read after the scripts ran: a page that threw shows
// LuCI's error box or never leaves "Loading view…". Then LuCI is switched to
// Persian in the guest and the Overview is read again. No Chrome here (a local
// run): skipped, and said so.
// what each tab shows once the service's /luci API answers (the facade, or the
// guest script's stub of it on a branch without the facade)
const LUCI_TABS = {
  overview: /class="irnf-badge"/,                                        // the status, as a badge
  settings: /id="cbi-json"[\s\S]*id="cbi-irnetfree"/,                     // the router settings, then the UCI form
  remote: /<h2[^>]*>(Remote access|دسترسی از راه دور)<\/h2>/,
  log: /id="irnf-log"[^>]*>[^<]{10,}/                                     // lines in the log
};
const LUCI_ERROR = /<h4>(TypeError|ReferenceError|SyntaxError|RangeError|NetworkError|RPCError|DependencyError|InternalError|Runtime error)[^<]*<\/h4>[\s\S]{0,400}/;
// one tab (a page normally takes 10-30 s here): six tabs stay well inside what the 40-min job
// leaves after the guest script, and a Chrome that gives no DOM at all ends the check at once
const TAB_LIMIT_MS = 90000;

/** A loopback port nobody listens on, for the forward to the guest's LuCI. */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function findChrome() {
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('sh', ['-c', `command -v ${c}`], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

/** Chrome's DOM of `url` after its scripts ran (virtual time: network waits do not count), and its console. */
function dumpDom(chrome, url) {
  return new Promise((resolve) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-chrome-'));
    const p = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
      '--no-default-browser-check', `--user-data-dir=${profile}`, '--enable-logging=stderr', '--log-level=0',
      '--virtual-time-budget=30000', '--dump-dom', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let dom = '', log = '', killed = false;
    p.stdout.on('data', (d) => { dom += d; });
    p.stderr.on('data', (d) => { log += d; });
    const timer = setTimeout(() => { killed = true; p.kill('SIGKILL'); }, TAB_LIMIT_MS);
    p.on('error', (e) => { log += e.message; });
    p.on('close', (code) => {
      clearTimeout(timer);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
      resolve({ code, dom, log, killed });
    });
  });
}

const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** One tab: rendered, not stuck, no LuCI error box, no uncaught exception. → a problem, or null. */
async function checkTab(chrome, port, tab, mark) {
  const url = `http://127.0.0.1:${port}/cgi-bin/luci/admin/services/irnetfree/${tab}?luci_username=root&luci_password=`;
  const started = Date.now();
  const r = await dumpDom(chrome, url);
  const secs = Math.round((Date.now() - started) / 1000);
  const view = /<div[^>]*id="view"[^>]*>([\s\S]*)/.exec(r.dom);
  const uncaught = r.log.split('\n').filter((l) => /CONSOLE/.test(l) && /Uncaught|is not defined|is not a function|Cannot read/.test(l));
  for (const l of r.log.split('\n').filter((x) => /CONSOLE/.test(x))) console.log(`  [console] ${l.replace(/^.*?CONSOLE/, 'CONSOLE').slice(0, 300)}`);
  let problem = null;
  if (!r.dom) problem = r.killed ? `Chrome gave no DOM within ${TAB_LIMIT_MS / 1000}s` : `Chrome gave no DOM (exit ${r.code})`;
  else if (LUCI_ERROR.test(r.dom)) problem = `LuCI's error box: ${textOf(LUCI_ERROR.exec(r.dom)[0]).slice(0, 400)}`;
  else if (uncaught.length) problem = `uncaught: ${uncaught[0].slice(0, 300)}`;
  else if (!view) problem = 'no #view in the page (not logged in?)';
  else if (/Loading view/.test(view[1].slice(0, 400))) problem = 'stuck on "Loading view…"';
  else if (/<img[^>]*src="x"/.test(r.dom)) problem = 'a config name went into the page as HTML';
  else if (!mark.test(r.dom)) problem = `the page did not render (no ${mark})`;
  console.log(`LUCI-RENDER ${tab}: ${problem ? 'FAILED — ' + problem : 'ok'} (${secs}s)`);
  console.log(`  ${textOf(view ? view[1] : r.dom).slice(0, 700)}`);
  return { problem, dom: r.dom, noDom: !r.dom };
}

async function luciInBrowser(con, port) {
  const chrome = findChrome();
  if (!chrome) { console.log('\nLUCI-RENDER skipped: no Chrome on this machine'); return 0; }
  console.log(`\n== the LuCI pages in a real browser (${chrome}, forward 127.0.0.1:${port} -> 192.168.1.1:80)`);
  let bad = 0;
  for (const [tab, mark] of Object.entries(LUCI_TABS)) {
    const res = await checkTab(chrome, port, tab, mark);
    // a browser or forward that hangs would hang the same way for every tab: stop, say why
    if (res.noDom) { console.log(`SMOKE FAILED: the LuCI render check — ${res.problem} for the ${tab} tab; stopping here`); return 1; }
    if (res.problem) bad++;
  }
  // Persian: LuCI in fa loads irnetfree.fa.lmo (the tab names) and the pages read <html lang="fa">
  if (await sh(con, "uci set luci.main.lang='fa' && uci commit luci && rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/", 30000) === 0) {
    const fa = await checkTab(chrome, port, 'overview', /class="irnf-badge"/);
    const missing = ['وضعیت', 'نمای کلی', 'دسترسی از راه دور'].filter((s) => !fa.dom.includes(s));
    if (fa.problem || missing.length) { bad++; console.log(`LUCI-RENDER overview (fa): FAILED — ${fa.problem || 'no ' + missing.join(', ')}`); }
    else console.log('LUCI-RENDER overview (fa): ok — Persian page text and tab names');
    await sh(con, "uci set luci.main.lang='auto' && uci commit luci", 30000);
  }
  else { bad++; console.log('LUCI-RENDER: could not switch LuCI to Persian in the guest'); }
  if (bad) console.log(`SMOKE FAILED: the LuCI render check — ${bad} page(s) failed (the LUCI-RENDER lines above)`);
  else console.log('LUCI-RENDER OK');
  return bad ? 1 : 0;
}

let n = 0;
/** Run one shell line in the guest; resolve with its exit code. */
async function sh(con, cmd, ms, what) {
  const mark = `IRNF_${++n}_`;
  const line = markerLine(cmd, mark);
  if (line.length - 1 > MAX_TYPED_LINE) {
    throw new Error(`a line of ${line.length - 1} characters would be cut at ${MAX_TYPED_LINE} by the guest's line editor: \`${cmd.slice(0, 60)}...\``);
  }
  con.send(line);
  const m = await con.waitFor(markerRe(mark), ms, what || `\`${cmd.length > 60 ? cmd.slice(0, 57) + '...' : cmd}\` to finish`);
  return Number(m[1]);
}
function step(name, rc) { if (rc !== 0) throw new Error(`${name} failed with exit code ${rc}`); }

/* ----------------------------- one boot, and the retry ----------------------------- */

/** From a fresh QEMU to the moment guest-smoke.sh can start: a shell, the LAN, a route to this host, the files. */
async function prepare(con, port) {
  await con.waitFor(/Please press Enter to activate this console/, CONSOLE_LIMIT_MS, 'the console ("Please press Enter to activate this console")');
  // The "press Enter" line is printed before the console reader is attached,
  // so a single newline can vanish (the second run's did: the prompt only
  // appeared when the final `poweroff` newline reached it). Keep pressing
  // Enter until the prompt answers. The shell also resets the tty when it
  // starts, so nothing else is typed before that prompt.
  let prompt = null;
  for (let i = 0; i < 36 && !prompt; i++) {
    con.send('\n');
    try { prompt = await con.waitFor(/root@OpenWrt:\S*#/, 5000, 'the root@OpenWrt prompt'); }
    catch (e) { if (e.kind !== 'timeout') throw e; /* not yet */ }
  }
  if (!prompt) throw new Error(`no root@OpenWrt prompt after Enter was pressed 36 times, 5 s apart (the console's last line: ${con.lastLine()})`);
  let synced = null; let why = '';
  for (let attempt = 0; attempt < 3 && synced !== 0; attempt++) {
    try { synced = await sh(con, 'true', 30000, 'the shell to answer `true`'); }
    catch (e) { if (e.kind !== 'timeout') throw e; why = e.message; con.send('\n'); }
  }
  if (synced !== 0) throw new Error(`the shell did not answer \`true\` in 3 tries (${why || 'exit code ' + synced})`);
  step('defining irnf_wait in the guest shell', await sh(con, WAIT_FN, 30000, 'the guest shell to take irnf_wait'));
  step(`waiting for the LAN (netifd, up to ${LAN_LIMIT_S} s)`,
    await sh(con, lanUpCommand(LAN_LIMIT_S), (LAN_LIMIT_S + 60) * 1000, 'the LAN to come up (netifd)'));
  step(`the route to the host (up to ${ROUTE_LIMIT_S} s)`,
    await sh(con, routeCommand(HOST_IP, DNS_IP, ROUTE_LIMIT_S), (ROUTE_LIMIT_S + 60) * 1000, `the default route via ${HOST_IP}`));
  // one step per file, not quiet, and three tries: a failing download names
  // itself, and slirp's first connections have dropped for no reason twice
  for (const name of ['irnetfree.ipk', 'guest-smoke.sh', 'install.sh']) {
    let rc = 1;
    for (let attempt = 1; attempt <= 3 && rc !== 0; attempt++) {
      rc = await sh(con, `wget -O /tmp/${name} http://${HOST_IP}:${port}/${name}`, 120000);
      if (rc !== 0) await sh(con, 'sleep 3', 15000);
    }
    step(`fetch ${name}`, rc);
  }
}

/**
 * Stop a guest: `poweroff` when it is to end cleanly, SIGKILL when it is not
 * or does not. Its output is muted first: the shutdown chatter would push the
 * reason this run ended out of the log's last lines.
 */
async function stopVm(vm, poweroff) {
  vm.con.mute();
  if (vm.con.dead) return;
  if (poweroff) { vm.con.send('poweroff\n'); if (await vm.con.closed(10000)) return; }
  try { vm.qemu.kill('SIGKILL'); } catch { /* gone already */ }
  await vm.con.closed(5000);
}

/** One boot. A failure stops this QEMU before it goes up to bootWithRetry. */
async function boot(attempt, o) {
  const started = Date.now();
  console.log(`\nQEMU-SMOKE: boot attempt ${attempt} of ${BOOT_ATTEMPTS}`);
  // a port of its own for every boot: a killed QEMU's forward is never in the way
  const luciPort = await freePort();
  const qemu = spawn(o.qemu, [
    '-M', 'virt', '-cpu', 'cortex-a15', '-smp', '2', '-m', '768', '-nographic', '-no-reboot',
    '-kernel', o.kernel,
    // the forward: this runner's browser reaches the guest's LuCI (uhttpd on the LAN address)
    '-netdev', `user,id=n0,net=192.168.1.0/24,host=${HOST_IP},dns=${DNS_IP},hostfwd=tcp:127.0.0.1:${luciPort}-192.168.1.1:80`,
    '-device', 'virtio-net-pci,netdev=n0'
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  const con = new Console(qemu);
  con.deadlines = [o.runBudget, { at: started + BOOT_BUDGET_MS, why: `boot attempt ${attempt}'s ${BOOT_BUDGET_MS / 60000} min` }];
  const vm = { qemu, con, luciPort, attempt };
  try { await prepare(con, o.port); }
  catch (e) { await stopVm(vm, false); throw e; }
  con.deadlines = [o.runBudget];
  console.log(`\nQEMU-SMOKE: the guest is ready ${secs(Date.now() - started)} after QEMU started (boot attempt ${attempt}); guest-smoke.sh starts`);
  return vm;
}

/**
 * Boot until one boot reaches guest-smoke.sh, at most `attempts` times. A boot
 * that fails before the script starts (no console, no prompt, no LAN, a
 * download slirp dropped, QEMU gone) is an infrastructure hiccup, not a
 * finding, and a release waits for this job (D-033): a fresh QEMU gets one
 * more go, and the log says so. guest-smoke.sh itself runs outside this — a
 * failure inside it is the test and is never retried.
 */
async function bootWithRetry(bootOnce, attempts, log) {
  const failed = [];
  for (let a = 1; a <= attempts; a++) {
    try { return await bootOnce(a); }
    catch (e) {
      failed.push(`boot attempt ${a} of ${attempts}: ${e.message}`);
      if (a < attempts) {
        log(`\nQEMU-SMOKE: boot attempt ${a} of ${attempts} failed before guest-smoke.sh started: ${e.message}`);
        log(`QEMU-SMOKE: booting a fresh QEMU (attempt ${a + 1} of ${attempts}); a failure inside guest-smoke.sh is never retried`);
      }
    }
  }
  throw Object.assign(new Error(`no boot reached guest-smoke.sh: all ${attempts} failed before it started`), { details: failed });
}

/**
 * The last lines of the log: how the run ended, what it waited for and for
 * how long. Before this the guest's poweroff chatter came after the reason,
 * and a failed boot left only "fetch irnetfree.ipk failed with exit code 4".
 */
function finalLines({ ok, reason, details = [], attempt, attempts, elapsedMs }) {
  const at = `${attempt ? `boot attempt ${attempt} of ${attempts}, ` : ''}${secs(elapsedMs)} into the run`;
  if (ok) return ['', `QEMU-SMOKE OK (${at})`];
  return ['', `QEMU-SMOKE FAILED: ${reason}`, ...details.map((d) => `  ${d}`), `  (${at})`];
}

/* ----------------------------- the run ----------------------------- */
async function main() {
  const startedAt = Date.now();
  const KERNEL = arg('--kernel');
  const IPK = arg('--ipk');
  const QEMU = arg('--qemu', 'qemu-system-arm');
  if (!KERNEL || !IPK) { console.error('usage: qemu-smoke.js --kernel <bin> --ipk <ipk>'); process.exit(2); }

  /* the files the guest fetches */
  const FILES = {
    '/irnetfree.ipk': IPK,
    '/guest-smoke.sh': path.join(__dirname, 'guest-smoke.sh'),
    '/install.sh': path.join(__dirname, '..', 'install.sh')     // the user's installer is what the smoke installs with
  };
  for (const [u, f] of Object.entries(FILES)) {
    if (!fs.existsSync(f)) { console.error(`missing file for ${u}: ${f}`); process.exit(2); }
  }
  const srv = http.createServer((req, res) => {
    const f = FILES[req.url.split('?')[0]];
    // every request is logged: the guest's wget says only "exit 4" when it fails
    console.log(`[http] ${req.method} ${req.url} -> ${f ? 200 : 404}`);
    if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => srv.listen(0, '0.0.0.0', r));
  const runBudget = { at: startedAt + RUN_BUDGET_MS, why: `this run's ${RUN_BUDGET_MS / 60000}-min budget (the job's limit is 40)` };

  let vm = null;
  let end;
  try {
    vm = await bootWithRetry((a) => boot(a, { qemu: QEMU, kernel: KERNEL, port: srv.address().port, runBudget }), BOOT_ATTEMPTS, (s) => console.log(s));
    const rc = await sh(vm.con, 'sh /tmp/guest-smoke.sh 2>&1', SMOKE_LIMIT_MS, 'guest-smoke.sh to finish');
    if (rc !== 0) end = { reason: `guest-smoke.sh exited ${rc}: the check it names above failed (the test itself, so not retried)` };
    else if (!/SMOKE OK/.test(vm.con.buf)) end = { reason: 'the guest script exited 0 but never printed SMOKE OK' };
    else if (await luciInBrowser(vm.con, vm.luciPort) !== 0) end = { reason: 'the LuCI render check failed (the LUCI-RENDER lines above)' };
    else end = { ok: true };
  } catch (e) {
    end = { reason: e.message, details: e.details };
  } finally {
    if (vm) await stopVm(vm, true);
    srv.close();
  }
  for (const line of finalLines({ ...end, attempt: vm && vm.attempt, attempts: BOOT_ATTEMPTS, elapsedMs: Date.now() - startedAt })) console.log(line);
  process.exitCode = end.ok ? 0 : 1;
}

module.exports = {
  Console, markerLine, markerRe, guestWait, lanUpCommand, routeCommand, capWait, secs, bootWithRetry, finalLines,
  sh, WAIT_FN, MAX_TYPED_LINE, LAN_IS_UP, HOST_IP, DNS_IP,
  RUN_BUDGET_MS, BOOT_ATTEMPTS, BOOT_BUDGET_MS, CONSOLE_LIMIT_MS, LAN_LIMIT_S, ROUTE_LIMIT_S, SMOKE_LIMIT_MS
};

if (require.main === module) {
  main().catch((e) => { console.log(`\nQEMU-SMOKE FAILED: the driver itself threw: ${(e && e.stack) || e}`); process.exitCode = 1; });
}
