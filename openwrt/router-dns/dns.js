'use strict';
const { isIP, isIPv4 } = require('node:net');
const { Resolver } = require('node:dns').promises;
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const presets = {
  auto: [], cloudflare: ['1.1.1.1', '1.0.0.1'], google: ['8.8.8.8', '8.8.4.4'],
  mixed: ['1.1.1.1', '8.8.8.8']
};
const domains = ['example.com', 'i.instagram.com', 'x.com'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const revision = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');
const enabled = value => ['1', 'yes', 'on', 'true'].includes(value);
const plain = ip => typeof ip === 'string' && !ip.includes('%') && isIP(ip) !== 0;
const scoped = server => server.startsWith('/');
function validServer(ip) {
  if (!plain(ip)) return false;
  if (isIPv4(ip)) {
    const first = Number(ip.split('.')[0]);
    return first > 0 && first !== 127 && first < 224;
  }
  const host = new URL('http://[' + ip + ']/').hostname;
  return !/^\[(?:::|ff|fe[89ab])/i.test(host);
}
function requireThat(condition, code = 'unsupported') {
  if (!condition) throw new Error(code);
}

// A single, standard dnsmasq instance only. Preserve conditional forwarders
// and refuse configurations with custom ports or interface-bound upstreams.
function snapshot(values) {
  const sections = Object.values(values).filter(v => v['.type'] === 'dnsmasq');
  requireThat(sections.length === 1);
  const s = sections[0];
  requireThat(!enabled(s.disabled) && (!s.port || s.port === '53') &&
    (!s.resolvfile || s.resolvfile === '/tmp/resolv.conf.d/resolv.conf.auto'));
  const server = s.server ?? [];
  requireThat(Array.isArray(server) && server.length <= 64 && server.every(item =>
    typeof item === 'string' && (plain(item) || /^\/[^\s\x00]{1,512}$/.test(item))));
  const noresolv = s.noresolv ?? null;
  requireThat(noresolv === null || enabled(noresolv) || ['0','no','off','false'].includes(noresolv));
  return { server, noresolv };
}

function plan(before, request) {
  const mode = request.mode;
  let ips;
  if (mode === 'custom') {
    ips = request.servers;
    requireThat(Array.isArray(ips) && ips.length > 0 && ips.length <= 2 &&
      new Set(ips).size === ips.length && ips.every(validServer), 'invalid');
  } else {
    requireThat(typeof mode === 'string' && Object.hasOwn(presets, mode), 'invalid');
    ips = presets[mode];
  }
  return { server: before.server.filter(scoped).concat(ips), noresolv: mode === 'auto' ? null : '1' };
}

function status(state, backup, upstream) {
  const servers = state.server.filter(s => !scoped(s));
  const auto = !enabled(state.noresolv);
  const mode = auto ? (servers.length ? 'combined' : 'auto') :
    Object.keys(presets).find(k => k !== 'auto' && same(servers, presets[k])) || 'custom';
  return { ok: true, mode, servers, upstream: auto ? upstream : [], revision: revision(state),
    canRestore: !!backup && same(state, backup.after) };
}

// These are public A-record probes, not a DNSSEC check or proof of reachability.
function publicAnswer(ip) {
  if (!isIPv4(ip)) return false;
  const [a,b,c] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}
async function probe(resolve = localLookup) {
  const answers = await Promise.all(domains.map(async name => {
    try {
      const ips = await resolve(name);
      return { name, ips, ok: ips.length > 0 && ips.every(publicAnswer) };
    } catch { return { name, ips: [], ok: false }; }
  }));
  return { ok: answers.every(a => a.ok), answers };
}
async function localLookup(name) {
  const resolver = new Resolver({ timeout: 1400, tries: 1 });
  resolver.setServers(['127.0.0.1']);
  return resolver.resolve4(name);
}

async function change(io, action, request) {
  const before = io.read();
  requireThat(request.revision === revision(before), 'changed');
  const restore = action === 'restore';
  const saved = io.backup();
  if (restore) requireThat(saved && same(before, saved.after), 'changed');
  const after = restore ? saved.before : plan(before, request);
  if (same(before, after)) return { ...await io.probe(), unchanged: true };

  // Save the previous pair before any write. Restoring is a deliberate undo,
  // even when the previous ISP resolver fails one of the public probes.
  if (!restore) io.save({ before, after });
  let report;
  try {
    io.write(before, after);
    io.restart();
    requireThat(same(io.read(), after), 'changed');
    report = await io.probe();
    if (!report.ok) {
      await delay(400);
      report = await io.probe();
    }
    if (report.ok || restore) return { ...report, applied: true };
  } catch (e) {
    // A concurrent edit detected before commit belongs to another writer.
    if (e.message === 'pending' || e.message === 'changedBeforeCommit') {
      if (!restore) io.save(saved);
      return { ok:false, error:e.message === 'pending' ? 'pending' : 'changed' };
    }
    // Re-read after ambiguous commit or restart failures.
  }
  try {
    const current = io.read();
    if (same(current, after)) {
      io.write(after, before);
      io.restart();
    } else requireThat(same(current, before));
    requireThat(same(io.read(), before));
    if (!restore) io.save(saved);
    const recovery = await io.probe();
    return { ok: false, error: 'rolledBack', recovered: recovery.ok, answers: report?.answers };
  } catch {
    return { ok: false, error: 'recovery', answers: report?.answers };
  }
}
module.exports = { snapshot, plan, status, probe, change, revision, plain, same };
