'use strict';
/**
 * What both hosts' hard reconnect shares (the reconnect plan, H1 / R-H2): the
 * check after a rebuild, and the addresses a block may leave reachable.
 *
 * A hard reconnect is block → tear down → rebuild → verify → lift. "Connected"
 * only says the core runs; the verify asks the question the route watch asks
 * (routeWatch.js) of the tunnel just built, before the block is lifted. Only
 * for a plan the route watch would watch (`deadRouteNotice(plan) != null`): an
 * advanced plan with a direct or block default, a pool and a split-tunnel
 * WireGuard can never answer it, and are never judged.
 *
 * Pure: the probe, the wait and the staleness gate are injected.
 */
const net = require('net');
const { DEFAULT_DOH } = require('../trustedDns');

const VERIFY = { tries: 3, gapMs: 1500 };

/**
 * Ask the tunnel up to `tries` times, `gapMs` apart; the first answer wins (a
 * core's first request can be slow: the handshake, a cold DNS).
 * → 'ok' | 'miss' | 'stale' (the gate said the connection moved on: nobody's verdict).
 */
async function verifyTunnel({ probe, tries = VERIFY.tries, gapMs = VERIFY.gapMs, stale = () => false, sleep } = {}) {
  // (a plain timer, never unref'd: the caller is awaiting this, and a process with nothing else to do must not end under it)
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; i < tries; i++) {
    if (i) {
      await wait(gapMs);
      if (stale()) return 'stale';
    }
    let ok;
    try { ok = !!(await probe()); } catch { ok = false; }
    if (stale()) return 'stale';
    if (ok) return 'ok';
  }
  return 'miss';
}

/**
 * The addresses of the DoH resolvers a connect's lookups ask (trustedDns.js
 * resolveHost: the setting's https URLs that name a literal address, the
 * defaults when there is none). A block that leaves them reachable lets a
 * rebuild look its servers up afresh instead of dialling the last addresses.
 */
function dohIpsOf(dnsRemote) {
  const urls = (Array.isArray(dnsRemote) && dnsRemote.length ? dnsRemote : DEFAULT_DOH).filter((u) => /^https:\/\//i.test(String(u || '')));
  const out = [];
  for (const u of urls.length ? urls : DEFAULT_DOH) {
    let host = '';
    try { host = new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { continue; }
    if (net.isIP(host) && !out.includes(host)) out.push(host);
  }
  return out;
}

/**
 * What a connect dials by itself, as a block's holes: `addrs` are the entry
 * addresses and what the tunnel's bypass holds, `pinned` the names among them
 * this connect resolved (their addresses are in `addrs` too, so the name
 * itself needs nothing). A name nobody resolved is left to the core, which
 * asks the system resolver — no list of addresses covers that.
 * → { ips, unresolved }
 */
function dialScope(addrs, pinned) {
  const known = new Set((pinned || []).map((h) => String(h).toLowerCase()));
  const ips = [];
  const unresolved = [];
  for (const a of addrs || []) {
    const s = String(a == null ? '' : a).trim();
    if (!s) continue;
    if (net.isIP(s)) { if (!ips.includes(s)) ips.push(s); continue; }
    if (!known.has(s.toLowerCase()) && !unresolved.includes(s)) unresolved.push(s);
  }
  return { ips, unresolved };
}

module.exports = { verifyTunnel, dohIpsOf, dialScope, VERIFY };
