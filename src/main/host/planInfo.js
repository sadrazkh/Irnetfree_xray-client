'use strict';
/**
 * What a connect plan says about itself, for both hosts (main.js and
 * service.js): which saved servers it dials, whether an edit changed what a
 * server dials, a WireGuard's peer, and the "managed DNS off" warning's
 * resolvers. Begun by plan 01 A12 (routedWgResolvers); Part B step 1 moved the
 * rest here from the two hosts, whose copies were identical.
 *
 * Pure: a plan in, an answer out — no store, no Electron.
 */
const { wgResolverAddresses } = require('../configBuilder');
const { serversOf } = require('../groups');
const { advancedTargets } = require('../routingProfiles');

/** The peer address a WireGuard outbound dials, for the message below. */
function wgEndpointOf(o) {
  const peer = o.settings && o.settings.peers && o.settings.peers[0];
  return (peer && peer.endpoint) || '';
}

/** Did an edit change what the core dials? Everything but the name (a label, never in the config) and `_edited` (which fields a subscription refresh keeps), key order aside. */
function dialChanged(a, b) {
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : (v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = canon(v[k]); return o; }, {}) : v));
  const dialled = (s) => JSON.stringify(canon(Object.assign({}, s, { name: null, _edited: null })));
  return dialled(a) !== dialled(b);
}

/** The ids of every saved server a plan dials: each hop of a chain, every pool and advanced-routing target, every base one goes through. */
function planServerIds(plan) {
  const ids = new Set();
  // a group: its own id and every member's (the servers it dials)
  const add = (rec) => { if (rec && rec.id) ids.add(rec.id); for (const s of serversOf(rec)) if (s && s.id) ids.add(s.id); };
  const hops = (list) => { for (const s of list || []) add(s); };
  const target = (tg) => {
    if (!tg || tg === 'direct' || tg === 'block') return;
    if (tg === 'chain') return hops(plan.chain);
    if (String(tg).indexOf('chain:') === 0) return hops((plan.chainsById || {})[String(tg).slice('chain:'.length)]);
    add((plan.serversById || {})[tg]);
  };
  switch (plan && plan.mode) {
    case 'single': add(plan.server); break;
    case 'chain': hops(plan.chain); break;
    case 'pool': for (const e of plan.entries || []) if (e) target(e.target); break;
    case 'advanced': { const t = advancedTargets(plan); for (const tg of [...t.targets, ...t.vias]) target(tg); break; }
    default: break;
  }
  return ids;
}

/**
 * The resolvers of the WireGuard records this plan dials, for the "managed DNS
 * is off" warning. An advanced or pool plan carries EVERY stored server in
 * serversById, and wgResolverAddresses reads them all — so a corporate
 * WireGuard that no rule routes to was warned about on every connect (the
 * service still did that until A12). A single server and a chain are what they
 * dial. `ids`: the ids of the saved servers the plan dials — planServerIds(plan)
 * above: every rule's target and the default, each hop of a chain they name, a
 * base a target goes through, a group's members.
 */
function routedWgResolvers(plan, ids) {
  if (!plan || (plan.mode !== 'advanced' && plan.mode !== 'pool')) return plan ? wgResolverAddresses(plan) : [];
  const byId = plan.serversById || {};
  return wgResolverAddresses({ mode: 'chain', chain: [...(ids || [])].map((id) => byId[id]).filter(Boolean) });
}

module.exports = { planServerIds, dialChanged, wgEndpointOf, routedWgResolvers };
