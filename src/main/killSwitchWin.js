'use strict';
/**
 * The Windows kill switch's firewall rules, as the `netsh advfirewall` argument
 * lists main.js runs (the reconnect plan, H2 and the owner's D2). Pure text:
 * nothing here runs netsh.
 *
 * Two shapes of the block:
 *
 *   blanket  one rule, `remoteip=any`: nothing leaves, the core's own dial to
 *            its server included. What an unexpected drop arms, and the
 *            fallback of a rebuild.
 *   scoped   a rebuild's block: everything EXCEPT the addresses the core dials
 *            by itself and the DoH resolvers its lookups ask, so the core can
 *            reach its server and be verified while every other packet stays
 *            blocked. The Windows firewall has no "block everything except",
 *            and an allow rule does not beat a block rule, so the block is
 *            written as its own complement (leakGuard.js rangeComplement, the
 *            strict guard's generator). That is IPv4; IPv6 is blocked whole by
 *            a second rule (two halves: a /0 is not asked of netsh).
 *
 * The scoped block is refused — and the caller falls back to the blanket rule,
 * lifted once the tunnel is up and verified after — when a hole cannot be
 * named: an IPv6 address the core must reach, a name nobody resolved, or more
 * ranges than MAX_RANGES (what netsh takes in one `remoteip` list is not
 * documented; a refusal at run time falls back the same way).
 *
 * The scoped IPv4 rule lives in one of two slots. A new scope is ADDED in the
 * free slot before the old one is deleted: two block rules together block the
 * union, so there is no moment without a block (a delete-then-add had one).
 */
const net = require('net');
const { rangeComplement } = require('./leakGuard');

const KILL_RULE = 'IRNetFree KillSwitch';
const KILL_RULES = { blanket: KILL_RULE, v4: [`${KILL_RULE} v4a`, `${KILL_RULE} v4b`], v6: `${KILL_RULE} v6` };
/** Every rule name the kill switch has ever used: what a disarm after a crash deletes. */
const ALL_RULES = [KILL_RULES.blanket, ...KILL_RULES.v4, KILL_RULES.v6];
/** All of IPv6, as the two halves. */
const V6_ALL = '::/1,8000::/1';
/** Loopback is this machine: the probe of the verify goes to the core's local port. */
const ALWAYS_OPEN = ['127.0.0.0/8'];
const MAX_RANGES = 64;

/**
 * The scoped block's IPv4 list for these holes.
 * → { ok: true, remoteip, holes } | { ok: false, reason: 'none' | 'ipv6' | 'name' | 'too-many' }
 */
function scopedBlock(allow) {
  if (!Array.isArray(allow)) return { ok: false, reason: 'none' };
  const holes = [];
  for (const a of allow) {
    const s = String(a == null ? '' : a).trim();
    if (!s) continue;
    if (net.isIPv4(s)) { if (!holes.includes(s)) holes.push(s); continue; }
    return { ok: false, reason: net.isIPv6(s) ? 'ipv6' : 'name' };
  }
  if (!holes.length) return { ok: false, reason: 'none' };
  const ranges = rangeComplement([...holes, ...ALWAYS_OPEN]);
  // never an empty list: to the firewall that reads as "any" at best and as a refusal at worst
  if (!ranges.length) return { ok: false, reason: 'none' };
  if (ranges.length > MAX_RANGES) return { ok: false, reason: 'too-many' };
  return { ok: true, remoteip: ranges.join(','), holes };
}

const addArgs = (name, remoteip) => ['advfirewall', 'firewall', 'add', 'rule', `name=${name}`, 'dir=out', 'action=block', 'protocol=any', `remoteip=${remoteip}`];
const deleteArgs = (name) => ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`];
const showArgs = (name) => ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`];

module.exports = { KILL_RULE, KILL_RULES, ALL_RULES, V6_ALL, ALWAYS_OPEN, MAX_RANGES, scopedBlock, addArgs, deleteArgs, showArgs };
