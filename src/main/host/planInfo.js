'use strict';
/**
 * What a connect plan says about itself, for both hosts (main.js and
 * service.js). Begun by plan 01 A12; Part B step 1 moves the rest here
 * (planServerIds, dialChanged, wgEndpointOf), each host's copy of which is
 * still its own until then.
 *
 * Pure: a plan in, an answer out — no store, no Electron.
 */
const { wgResolverAddresses } = require('../configBuilder');

/**
 * The resolvers of the WireGuard records this plan dials, for the "managed DNS
 * is off" warning. An advanced or pool plan carries EVERY stored server in
 * serversById, and wgResolverAddresses reads them all — so a corporate
 * WireGuard that no rule routes to was warned about on every connect (the
 * service still did that until A12). A single server and a chain are what they
 * dial. `ids`: the ids of the saved servers the plan dials — the host's
 * planServerIds(plan): every rule's target and the default, each hop of a
 * chain they name, a base a target goes through, a group's members.
 */
function routedWgResolvers(plan, ids) {
  if (!plan || (plan.mode !== 'advanced' && plan.mode !== 'pool')) return plan ? wgResolverAddresses(plan) : [];
  const byId = plan.serversById || {};
  return wgResolverAddresses({ mode: 'chain', chain: [...(ids || [])].map((id) => byId[id]).filter(Boolean) });
}

module.exports = { routedWgResolvers };
