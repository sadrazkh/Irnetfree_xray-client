'use strict';
/**
 * Builds a complete Xray config.json.
 *
 * A "plan" describes what to connect through:
 *   { mode: 'single',   server }                       single proxy
 *   { mode: 'chain',    chain: [server,…] }            client → s0 → s1 → … → exit
 *   { mode: 'advanced', serversById, chain, rules, def } per-rule routing
 *     — a routing profile's plan also carries profileId, defVia, base and
 *       useMode (routingProfiles.js): a rule's `via` and the default's
 *       `defVia` send a target through a base (makeRegistry)
 *
 * Legacy callers may still pass a bare server object or an array of servers;
 * normalizePlan() converts those into the structured form above.
 */

const net = require('net');
const { buildDnsPlan, DNS_TAG } = require('./dnsBuilder');
const { normalizePin } = require('./certPin');
const { planServers, planRecords, isSingboxOnly, singboxOnlyError } = require('./engineChoice');
const { spoofsSni, sniSpoofError } = require('./sniSpoof');
const { sniffExcludedIps, normalizeDomains, namesDecide, quicFallbackRules } = require('./sniffRules');
const { cutHellos } = require('./helloCut');
const { MUX, muxEligible } = require('./mux');
const { effectiveVia, advancedTargets } = require('./routingProfiles');
const { masqueHttpOf } = require('../renderer/serverFields');
const { isGroupRecord, serversOf, STRATEGIES: GROUP_STRATEGIES } = require('./groups');
const { applies: multiWanApplies, applyMultiWan, finishSplit } = require('./multiWan');
// the extensions (src/renderer/modules.js): multiWan not installed is multiWan disabled
const { isOn: moduleOn } = require('../renderer/modules');
// users and devices on the LAN (module lanUsers): their proxy, accounts and rules — only when installed and on
const lanUsers = require('../modules/lanUsers/xray');
// per-app configs under the sing-box TUN: a loopback inbound per app's config (main.js builds `appRoutes`)
const appTargets = require('./tunAppTargets');
const { applyDirectPorts } = require('./directPorts');
// what a core can read of an IP or port rule's values (plan 06 O5; RuleValues.kt is its Android twin)
const RuleValues = require('../renderer/ruleValues');

/**
 * Private / reserved IPv4+IPv6 ranges. Used INSTEAD of `geoip:private` so that
 * LAN/loopback bypass works even when the geoip.dat file is missing (otherwise
 * xray refuses to load the whole config and every routing mode breaks).
 */
const PRIVATE_IPS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4', '240.0.0.0/4',
  '::1/128', 'fc00::/7', 'fe80::/10'
];

/**
 * Routing modes (simple mode only):
 *  - 'global'   : everything through proxy (except private/LAN)
 *  - 'bypass-ir': bypass Iran -> direct, rest -> proxy
 *  - 'bypass-cn': bypass China -> direct, rest -> proxy
 *  - 'direct'   : everything direct (for testing)
 *
 * `geo` = whether geoip.dat/geosite.dat are installed. When false we skip every
 * geosite:/geoip: rule (xray would otherwise fail to start) and fall back to
 * literal private-range bypass only.
 */
function buildRoutingRules(mode, blockAds, geo) {
  const rules = [];
  if (blockAds && geo) {
    rules.push({ type: 'field', domain: ['geosite:category-ads-all'], outboundTag: 'block' });
  }
  // private/LAN always direct — literal ranges, no geo file needed
  rules.push({ type: 'field', ip: PRIVATE_IPS.slice(), outboundTag: 'direct' });

  if (mode === 'bypass-ir' && geo) {
    rules.push({ type: 'field', domain: ['geosite:category-ir', 'regexp:.*\\.ir$'], outboundTag: 'direct' });
    rules.push({ type: 'field', ip: ['geoip:ir'], outboundTag: 'direct' });
    rules.push({ type: 'field', port: '0-65535', outboundTag: 'proxy' });
  } else if (mode === 'bypass-cn' && geo) {
    rules.push({ type: 'field', domain: ['geosite:cn'], outboundTag: 'direct' });
    rules.push({ type: 'field', ip: ['geoip:cn'], outboundTag: 'direct' });
    rules.push({ type: 'field', port: '0-65535', outboundTag: 'proxy' });
  } else if (mode === 'direct') {
    rules.push({ type: 'field', port: '0-65535', outboundTag: 'direct' });
  } else {
    rules.push({ type: 'field', port: '0-65535', outboundTag: 'proxy' });
  }
  return rules;
}

/**
 * The country-bypass part of a simple routing mode, on its own.
 *
 * Advanced routing lays its own private-range rule and ends with the user's own
 * default target, so a mode contributes only what sits between the two: the
 * "send this country direct" pair. `global` and `direct` contribute nothing —
 * their whole content IS the catch-all, which the advanced default owns.
 */
function modeBypassRules(mode, geo) {
  const base = buildRoutingRules(mode, false, geo);
  base.pop();     // the port:0-65535 catch-all — the advanced default owns it
  base.shift();   // the private-range bypass — the caller already laid one
  return base;
}

/**
 * A server's outbound as the config will carry it. `server` is the record the
 * outbound belongs to — its certificate pin, if any, goes into tlsSettings.
 */
function cloneOut(outbound, tag, server) {
  // TUIC / AnyTLS: no Xray core has either (engineChoice.isSingboxOnly) — every
  // server's outbound comes through here, so none reaches a config by another
  // way; buildConfig has said it already, in the app's language, for a plan
  if (outbound && isSingboxOnly({ outbound })) throw new Error(singboxOnlyError(server || { outbound }, 'plan', 'en'));
  const o = JSON.parse(JSON.stringify(outbound));
  o.tag = tag;
  return applyCertPin(wgTargetStrategy(o), server);
}

/**
 * A WireGuard's "Destination name resolution" (the editor's wgDomainStrategy)
 * is stored as `settings.domainStrategy` — which Xray stopped reading in
 * 26.9.30 (infra/conf/wireguard.go has no such field since): the outbound's own
 * `targetStrategy` says it now (infra/conf/xray.go OutboundDetourConfig, read in
 * 26.10.31: AsIs, UseIP…, ForceIP, ForceIPv4, ForceIPv6, ForceIPv4v6,
 * ForceIPv6v4). On the suggested cores the choice was silently ignored. Both
 * are written: an older core reads the first and skips the key it does not
 * know, a newer one the other way round. A `targetStrategy` the record already
 * has (an imported JSON) wins.
 */
function wgTargetStrategy(o) {
  if (!o || o.protocol !== 'wireguard' || !o.settings) return o;
  const ds = typeof o.settings.domainStrategy === 'string' ? o.settings.domainStrategy.trim() : '';
  if (ds && !o.targetStrategy) o.targetStrategy = ds;
  return o;
}

/**
 * A TUIC / AnyTLS server anywhere in the plan: refused by name, before
 * anything is built — `xray run -test` would only say "unknown protocol".
 * Alone it runs on sing-box (main.js / service.js buildActive), so here it is
 * either missing that core or inside a chain, a group, a routing rule or the pool.
 */
/**
 * A server asking for SNI spoof runs on sing-box, alone (main.js, service.js): in a chain, a group, advanced
 * routing or the pool its spoof would be lost, so such a plan is refused by name, never run without it (sniSpoof.js).
 */
function refuseSniSpoof(plan, s) {
  const hit = planServers(plan).find((srv) => spoofsSni(srv, s));
  if (hit) throw new Error(sniSpoofError(hit, 'plan', s.lang));
}

function refuseSingboxOnly(plan, s) {
  const alone = plan.mode === 'single' && !isGroupRecord(plan.server);
  const hit = planServers(plan).find(isSingboxOnly);
  if (hit) throw new Error(singboxOnlyError(hit, alone ? 'missing' : 'plan', s.lang));
}

/**
 * The mux object (mux.js) on the outbound of a server the connect chose it
 * for — `settings.muxServerIds`, decided per server by a test (auto) or for
 * every one (on). Only a server's OWN outbound, never a chain's hop, and only
 * one that can carry it; anything but a list leaves the outbound as it was.
 */
function applyMux(o, server, muxIds) {
  if (!Array.isArray(muxIds) || !muxIds.length || !server || !muxIds.includes(server.id) || !muxEligible(o)) return o;
  o.mux = Object.assign({}, MUX);
  // the server's own numbers (the editor's Mux fields), where it has them
  const n = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  if (n(server.muxConcurrency)) o.mux.concurrency = n(server.muxConcurrency);
  if (n(server.xudpConcurrency)) o.mux.xudpConcurrency = n(server.xudpConcurrency);
  return o;
}

/**
 * allowInsecure is gone from the core (both cores reject it at config load):
 * never emit it, true or false. A record that learnt its server's certificate
 * on first use (certPin.js) pins it instead — the core then accepts that
 * certificate and no other; without a pin it verifies the chain as usual and
 * its own error is the user's signal.
 */
function applyCertPin(o, server) {
  const tls = o && o.streamSettings && o.streamSettings.tlsSettings;
  if (!tls) return o;
  delete tls.allowInsecure;
  // The link's own pins (`pcs`) and the one learnt on first use, together:
  // the core accepts a certificate that matches any of them.
  const pins = [...String(tls.pinnedPeerCertSha256 || '').split(','), server && server.certPin]
    .map(normalizePin).filter(Boolean);
  if (pins.length) tls.pinnedPeerCertSha256 = [...new Set(pins)].join(',');
  else delete tls.pinnedPeerCertSha256;
  return o;
}

/**
 * An ECH config list that is a DNS QUERY rather than the config itself:
 * `name+udp://1.1.1.1`, `name+https://1.1.1.1/dns-query`, or the server alone
 * (the SNI is then the name asked for). { name, server, scheme, host, port } —
 * `host` the resolver's address or name; null for a base64 list (nothing to
 * dial) or anything unreadable. The `+` counts only before the `://`.
 */
function echQueryOf(list) {
  const s = String(list == null ? '' : list).trim();
  const sep = s.indexOf('://');
  if (sep === -1) return null;
  const plus = s.indexOf('+');
  const name = plus > -1 && plus < sep ? s.slice(0, plus) : '';
  const server = plus > -1 && plus < sep ? s.slice(plus + 1) : s;
  const m = /^([a-z0-9]+):\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(server);
  if (!m) return null;
  return { name, server, scheme: m[1].toLowerCase(), host: m[2].replace(/^\[|\]$/g, ''), port: m[3] ? parseInt(m[3], 10) : null };
}

/** The TLS settings of every outbound whose ECH config is fetched from DNS. */
function echQueryTls(outbounds) {
  const out = [];
  for (const o of outbounds || []) {
    const tls = o && o.streamSettings && o.streamSettings.tlsSettings;
    if (tls && echQueryOf(tls.echConfigList)) out.push(tls);
  }
  return out;
}

/**
 * Public resolvers that answer DoH on the very address they answer port 53 on.
 * Under the strict leak guard nothing leaves for port 53 off the tunnel (see
 * dropsUdpDirect), so an ECH config asked of one of these over UDP is asked
 * over DoH instead — same resolver, same answer, port 443.
 */
const DOH_ON_SAME_IP = {
  '1.1.1.1': 'https://1.1.1.1/dns-query', '1.0.0.1': 'https://1.0.0.1/dns-query',
  '8.8.8.8': 'https://8.8.8.8/dns-query', '8.8.4.4': 'https://8.8.4.4/dns-query',
  '9.9.9.9': 'https://9.9.9.9/dns-query', '149.112.112.112': 'https://149.112.112.112/dns-query'
};

function echOverDoh(outbounds) {
  for (const tls of echQueryTls(outbounds)) {
    const q = echQueryOf(tls.echConfigList);
    if (q.scheme !== 'udp' || (q.port && q.port !== 53) || !DOH_ON_SAME_IP[q.host]) continue;
    tls.echConfigList = (q.name ? q.name + '+' : '') + DOH_ON_SAME_IP[q.host];
  }
  return outbounds;
}

/**
 * A server's own ECH outbound (PattN's `echOutbound`, the link's
 * `echOutbound=`): the outbound the core dials its ECH config query through —
 * `echSockopt.dialerProxy`. What it is for (patterniha, 2026-10-20): the
 * plain-DNS answer no longer carries the key and DoH to 1.1.1.1 is reset on
 * its SNI, so the query goes `h2c://1.1.1.1/dns-query` through a `direct`
 * outbound that redirects to 1.1.1.1:443 under TLS with another name
 * (`www.microsoft.com`) and checks the certificate against the resolver's
 * own (`fromMitM`; the core hands the query's host over from 26.10.10).
 *
 * The record keeps it in tlsSettings (`echOutbound`, never a core key): taken
 * out here, given a tag of ours — `ech-<n>`, one per distinct outbound, so
 * twenty servers with the same one share it and the user's own tag can clash
 * with nothing — and appended after everything else. Without a list fetched
 * from DNS (a base64 one is not fetched) it means nothing and is dropped.
 * Every builder runs it, the pings' too: a test without it would ask for the
 * key directly and fail where the connect works. Before bindDirectDials,
 * which binds it to the NIC under TUN like any dial the core makes itself.
 */
function applyEchOutbounds(outbounds) {
  const byKey = new Map();
  const extra = [];
  for (const o of outbounds) {
    const tls = o && o.streamSettings && o.streamSettings.tlsSettings;
    if (!tls || !Object.prototype.hasOwnProperty.call(tls, 'echOutbound')) continue;
    const ob = tls.echOutbound;
    delete tls.echOutbound;
    if (!ob || typeof ob !== 'object' || Array.isArray(ob) || !ob.protocol || !echQueryOf(tls.echConfigList)) continue;
    const body = JSON.parse(JSON.stringify(ob));
    delete body.tag;
    const key = JSON.stringify(body);
    let tag = byKey.get(key);
    if (!tag) {
      tag = 'ech-' + (byKey.size + 1);
      byKey.set(key, tag);
      extra.push(Object.assign({ tag }, body));
    }
    tls.echSockopt = Object.assign({}, tls.echSockopt, { dialerProxy: tag });
  }
  return extra.length ? outbounds.concat(extra) : outbounds;
}

/**
 * The resolver addresses the running config fetches ECH configs from — what
 * the strict leak guard has to leave a hole for (the query is the core's own,
 * from the physical adapter). A resolver given by name is resolved before the
 * connect (entryHosts) and its addresses travel with the entry servers'. A
 * query dialled through an ECH outbound (applyEchOutbounds) leaves for the
 * address that outbound redirects to.
 */
function echResolverIpsOf(config) {
  const out = [];
  const outbounds = (config && config.outbounds) || [];
  const add = (ip) => { if (ip && net.isIP(ip) && !out.includes(ip)) out.push(ip); };
  for (const tls of echQueryTls(outbounds)) {
    const q = echQueryOf(tls.echConfigList);
    if (q) add(q.host);
    const via = tls.echSockopt && tls.echSockopt.dialerProxy;
    const ob = via ? outbounds.find(x => x && x.tag === via) : null;
    const to = ob && ob.settings && splitEndpoint(ob.settings.redirect);
    if (to) add(to.host);
  }
  return out;
}

/** "host:port" / "[v6]:port" → { host, port }; anything else → null. */
function splitEndpoint(ep) {
  const e = String(ep == null ? '' : ep).trim();
  const m6 = e.match(/^\[([^\]]+)\]:(\d{1,5})$/);
  if (m6) return { host: m6[1], port: m6[2] };
  const m4 = e.match(/^([^:]+):(\d{1,5})$/);
  return m4 ? { host: m4[1], port: m4[2] } : null;
}

/**
 * The WireGuard peer endpoints in a plan that are names rather than addresses.
 *
 * They have to be resolved before the config is written, because the cores do
 * not agree on who resolves them. The official core asks its own DNS; the
 * patterniha fork does not — dialled directly it asks the OS resolver ("Unable
 * to update bind: lookup <host>: no such host") and through a chain it hands the
 * bare hostname to the next hop. So a `.conf`-imported corporate WireGuard,
 * whose endpoint is always a name, silently never comes up on that core: every
 * other route keeps working, only the tunnel is dead. Handing the core an
 * address makes both behave the same, and takes the tunnel's own bootstrap off
 * the DNS that tunnel is supposed to carry.
 */
function wgEndpointHosts(planArg) {
  const plan = normalizePlan(planArg);
  const out = [];
  // a group stands for its members (groups.serversOf)
  const visit = (rec) => serversOf(rec).forEach((s) => {
    const ob = s && s.outbound;
    if (!ob || ob.protocol !== 'wireguard') return;
    for (const p of (ob.settings && ob.settings.peers) || []) {
      const ep = splitEndpoint(p && p.endpoint);
      if (!ep || net.isIP(ep.host) || out.includes(ep.host)) continue;
      out.push(ep.host);
    }
  });
  for (const rec of dialledRecords(plan)) visit(rec);
  return out;
}

/**
 * The records a plan dials: engineChoice.planRecords (a single server, a
 * chain's hops, every target of a pool, every target and base of an advanced
 * plan) and a pool's primary when no entry names it. Not every record the plan
 * carries: a pool's or a profile's serversById holds every server the user has,
 * and walking it resolved every named WireGuard endpoint of the store at each
 * connect (Android plan 04 C2, KI-060). A bag of records with no entries
 * ({ mode: 'pool', serversById, chainsById }: tunAppTargets, lanUsers) is every
 * record in it, as before.
 */
function dialledRecords(planArg) {
  const plan = normalizePlan(planArg);
  if (plan.mode === 'pool' && !Array.isArray(plan.entries)) {
    const out = Object.values(plan.serversById || {});
    for (const list of Object.values(plan.chainsById || {})) out.push(...(list || []));
    return out;
  }
  const out = planRecords(plan).slice();
  if (plan.mode === 'pool' && plan.primary && !plan.entries.some((e) => e && e.target === plan.primary)) {
    out.push(...planRecords(Object.assign({}, plan, { entries: [{ target: plan.primary }] })));
  }
  return out;
}

/**
 * What this connect resolved that the tunnel's bypass must hold: only what the core dials by itself. Every stored
 * WireGuard's endpoint is resolved (wgEndpointHosts walks them all), but one that rides a base, or that no rule uses, is
 * dialled by nothing here. Left out of the tunnel, every site on its address leaves outside the VPN, whatever the rules
 * say: a company's sites on the same machine as its WireGuard, and a device's own WireGuard behind a router.
 * A WireGuard with a noise dialer (a freedom) still dials by itself.
 */
function pinnedEntryIps(config, entryAddrs, settings) {
  const s = settings || {};
  const direct = new Set(entryAddrs || []);
  const map = s.wgEndpointIps || {};
  const wg = Object.keys(map).filter((h) => direct.has(h)).map((h) => map[h]);
  const outbounds = (config && config.outbounds) || [];
  for (const o of outbounds) {
    if (!o || o.protocol !== 'wireguard') continue;
    const via = o.streamSettings && o.streamSettings.sockopt && o.streamSettings.sockopt.dialerProxy;
    const hop = via ? outbounds.find((x) => x && x.tag === via) : null;
    if (via && !(hop && hop.protocol === 'freedom')) continue;
    for (const p of (o.settings && o.settings.peers) || []) {
      const ep = splitEndpoint(p && p.endpoint);
      if (ep && net.isIP(ep.host) && !wg.includes(ep.host)) wg.push(ep.host);
    }
  }
  return [...wg, ...Object.values(s.entryHostIps || {}).flat()];
}

/**
 * The server a proxy outbound dials: `vnext[0]` (vless, vmess), `servers[0]`
 * (trojan, shadowsocks, socks, http) or the flat `settings.address` newer
 * configs carry. Null for an outbound that names no server of its own, and for
 * WireGuard, whose peer endpoint has its own path (wgEndpointHosts).
 */
const NO_SERVER = new Set(['freedom', 'blackhole', 'dns', 'loopback', 'wireguard']);
function serverAddressOf(o) {
  if (!o || !o.settings || NO_SERVER.has(o.protocol)) return null;
  const st = o.settings;
  const first = (list) => (Array.isArray(list) && list[0] && list[0].address) || '';
  const a = String(first(st.vnext) || first(st.servers) || (typeof st.address === 'string' ? st.address : '')).trim();
  return a || null;
}

/** The protocols that carry traffic to a server; freedom, blackhole, dns, loopback do not. */
const PROXY_OUT = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'wireguard', 'hysteria', 'masque']);

/** The tag an outbound dials through: its dialerProxy, else (a JSON config's older form) its proxySettings.tag. */
function dialsThrough(o) {
  const so = o && o.streamSettings && o.streamSettings.sockopt;
  if (so && so.dialerProxy) return String(so.dialerProxy);
  return o && o.proxySettings && o.proxySettings.tag ? String(o.proxySettings.tag) : '';
}

/**
 * The outbounds of a server that this machine dials ITSELF. A link server:
 * its outbound. A JSON server: every proxy outbound of [main, ...helpers] that
 * dials by itself — directly, or through a freedom helper (a fragment or noise
 * dialer dials the address of whoever dialled through it, so it adds nothing).
 * One that dials through another proxy (the exit behind a chain's hop) is
 * reached by that proxy, never from here. `whole`: a raw connect runs the
 * whole config, so every outbound in it is looked at.
 */
function entryOutbounds(server, whole) {
  if (!server || !server.outbound) return [];
  // a group is entered at each of its members
  if (isGroupRecord(server)) return serversOf(server).flatMap((m) => entryOutbounds(m, whole));
  if (server.source !== 'json') return [server.outbound];
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const list = whole && isObj(server.json) && Array.isArray(server.json.outbounds)
    ? server.json.outbounds.filter(isObj)
    : [server.outbound, ...(Array.isArray(server.extraOutbounds) ? server.extraOutbounds.filter(isObj) : [])];
  const byTag = new Map(list.filter(o => typeof o.tag === 'string' && o.tag).map(o => [o.tag, o]));
  return list.filter(o => {
    if (!PROXY_OUT.has(o.protocol)) return false;
    const via = dialsThrough(o);
    const dialer = via ? byTag.get(via) : null;
    return !via || !dialer || !PROXY_OUT.has(dialer.protocol);
  });
}

/** Where an outbound dials: its server's address, a WireGuard's peer endpoint host. '' when it names none. */
function dialAddressOf(o) {
  if (o && o.protocol === 'wireguard') {
    const peer = o.settings && Array.isArray(o.settings.peers) && o.settings.peers[0];
    const ep = splitEndpoint(peer && peer.endpoint);
    return ep ? ep.host : '';
  }
  return serverAddressOf(o) || '';
}

/**
 * The addresses a connect to this server dials directly — what the tunnel's
 * bypass, the strict guard's firewall holes and the UDP block's exclusions
 * are cut for. A link server: its record's address, as always. A JSON server:
 * the address of each of its entry outbounds (entryOutbounds); `whole` for a
 * raw connect.
 */
function entryAddressesOf(server, whole) {
  if (!server) return [];
  if (isGroupRecord(server)) return [...new Set(serversOf(server).flatMap((m) => entryAddressesOf(m, whole)))];
  if (server.source !== 'json') return [server.address];
  const out = [];
  for (const o of entryOutbounds(server, whole)) {
    const a = dialAddressOf(o);
    if (a && !out.includes(a)) out.push(a);
  }
  return out;
}

/**
 * The server a routing target is ENTERED through: a chain's first hop, a
 * server looked up by id. targetServer's twin, from the other end.
 */
function targetEntry(target, plan) {
  const first = (list) => (list || []).filter(s => s && s.outbound)[0] || null;
  if (!target || target === 'direct' || target === 'block') return null;
  if (Array.isArray(target)) return first(target);
  if (typeof target === 'object') return target;
  if (target === 'chain') return first(plan.chain);
  if (target.indexOf('chain:') === 0) return first((plan.chainsById || {})[target.slice('chain:'.length)]);
  return (plan.serversById || {})[target] || null;
}

/**
 * The names a connect has to resolve before it builds the config: the server
 * of every outbound that dials the network ITSELF — a single server, the first
 * hop of a chain, the entry of every target an advanced plan or a pool routes
 * to. A hop behind another hop is not one (its name travels through that hop
 * and is resolved at the far end), nor is a WireGuard, an address, or a server
 * the plan does not route to — the store behind an advanced plan holds every
 * server the user has. See pinEntryHosts for what the answers are for. A JSON
 * server's are its entry outbounds' (entryOutbounds): the chain fixture is
 * entered at its hop, never at the exit behind it.
 */
function entryHosts(planArg) {
  const plan = normalizePlan(planArg);
  const entries = [];
  if (plan.mode === 'advanced') {
    // a target through a base is entered at the base (routingProfiles.advancedTargets)
    for (const tg of advancedTargets(plan).entries) entries.push(targetEntry(tg, plan));
  } else if (plan.mode === 'pool') {
    entries.push(targetEntry(plan.primary, plan));
    for (const e of plan.entries || []) if (e) entries.push(targetEntry(e.target, plan));
  } else if (plan.mode === 'chain') {
    entries.push(targetEntry(plan.chain, plan));
  } else {
    entries.push(plan.server || null);
  }
  // Asked under TUN only (withEntryHostIps), where a raw server runs its full
  // form (rawApplies): a server's entries are its full form's.
  const out = [];
  for (const s of entries) {
    for (const o of entryOutbounds(s)) {
      const host = serverAddressOf(o);
      if (host && !net.isIP(host) && !out.includes(host)) out.push(host);
    }
  }
  // A DoH resolver an ECH config is fetched from, given by name: the core asks
  // it directly, before its tunnel exists — so its name must not wait on the
  // tunnel either. Any server of the plan, hops behind others included (the
  // query never rides the chain).
  for (const s of planServers(plan)) {
    const tls = s && s.outbound && s.outbound.streamSettings && s.outbound.streamSettings.tlsSettings;
    const q = tls && echQueryOf(tls.echConfigList);
    if (q && q.host && !net.isIP(q.host) && !out.includes(q.host)) out.push(q.host);
  }
  return out;
}

/**
 * The addresses a pinned name is answered with: its IPv4 ones when it has any —
 * the core picks one at random with no fallback, so never the family a network
 * is likelier to lack — else its IPv6 ones, but only with IPv6 on (the DNS then
 * asks for AAAA at all; see dnsBuilder's queryStrategy).
 */
function pinnable(list, ipv6) {
  const ips = [].concat(list == null ? [] : list).map(x => String(x == null ? '' : x).trim()).filter(x => net.isIP(x));
  const v4 = ips.filter(x => net.isIPv4(x));
  if (v4.length) return v4;
  return ipv6 ? ips.filter(x => net.isIPv6(x)) : [];
}

/**
 * Answer the entry servers' names from the config.
 *
 * With no `sockopt.domainStrategy`, xray hands a server it dials by NAME to the
 * system dialer — the OPERATING SYSTEM resolves it (transport/internet/
 * dialer.go). Under TUN that resolver is the tunnel: the Windows leak guard
 * holds every physical adapter on loopback, the router's dnsmasq forwards into
 * the gateway. So the core's question about its own server enters the tunnel
 * and waits on that very server — a recursion only the OS cache hid, and every
 * guard apply flushes the cache. `dns.hosts` answers the name from the config;
 * the strategy makes the dialer ask xray's DNS (hosts first) instead of the OS.
 * The NAME stays in the outbound: SNI, the Host header and REALITY's
 * serverName are read from their own fields, never from the address.
 *
 * `map` = { name: [addresses] }, what the connect resolved for entryHosts().
 * Only an outbound with no dialerProxy yet — a hop behind a hop hands its name
 * to that hop — and only a name with an address to give: a strategy with
 * nothing in hosts would ask xray's own resolvers, which sit behind the very
 * proxy. Runs before applyFragments: the lookup happens before the dialerProxy
 * redirect, so the dpi dialer is then handed the address — and it carries the
 * same strategy, for when it is handed the name. Returns the hosts table, or
 * null when nothing was pinned (the config is then as it was; see withHosts).
 *
 * A JSON server's outbound that already dials through a freedom helper of its
 * own (a fragment or noise dialer, helpersFor) still dials its server from
 * here: it is pinned, and that dialer carries the strategy as a dpi dialer
 * does (unless it names one of its own). One behind another proxy is not.
 */
function pinEntryHosts(outbounds, map, ipv6) {
  if (!map || typeof map !== 'object') return null;
  const hosts = {};
  const strategy = ipv6 ? 'UseIP' : 'UseIPv4';
  for (const o of outbounds) {
    const host = serverAddressOf(o);
    if (!host || net.isIP(host) || !Object.prototype.hasOwnProperty.call(map, host)) continue;
    const via = o.streamSettings && o.streamSettings.sockopt && o.streamSettings.sockopt.dialerProxy;
    const dialer = via ? outbounds.find(x => x && x.tag === via) : null;
    if (via && !(dialer && dialer.protocol === 'freedom')) continue;
    const ips = pinnable(map[host], ipv6);
    if (!ips.length) continue;
    const ss = o.streamSettings || (o.streamSettings = {});
    ss.sockopt = Object.assign({}, ss.sockopt, { domainStrategy: strategy });
    if (dialer && !(dialer.settings && dialer.settings.domainStrategy)) dialer.settings = Object.assign({}, dialer.settings, { domainStrategy: strategy });
    hosts[host] = ips;
  }
  // The ECH query's own dial (echSockopt) the same way: its resolver's name
  // answered from the config, never asked of the OS — under TUN that is the
  // tunnel, which is waiting on this very query.
  for (const tls of echQueryTls(outbounds)) {
    const q = echQueryOf(tls.echConfigList);
    if (!q.host || net.isIP(q.host) || !Object.prototype.hasOwnProperty.call(map, q.host)) continue;
    const ips = pinnable(map[q.host], ipv6);
    if (!ips.length) continue;
    tls.echSockopt = Object.assign({}, tls.echSockopt, { domainStrategy: ipv6 ? 'UseIP' : 'UseIPv4' });
    hosts[q.host] = ips;
  }
  return Object.keys(hosts).length ? hosts : null;
}

/**
 * The DNS plan with the pinned names (pinEntryHosts) in its hosts table —
 * JOINED to any hosts the plan carries itself, never in place of them, and
 * winning only for their own names (what the tunnel's bypass was cut for).
 * Nothing pinned: the plan as it is. `hosts` stays the first key.
 */
function withHosts(dns, pins) {
  if (!pins) return dns;
  const hosts = Object.assign({}, dns && dns.hosts, pins);
  return Object.assign({ hosts }, dns, { hosts });
}

/** Put the resolved address in the peer's endpoint, keeping its port. */
function applyWgEndpointIps(o, map) {
  if (!o || o.protocol !== 'wireguard' || !map || !o.settings) return o;
  for (const p of o.settings.peers || []) {
    const ep = splitEndpoint(p && p.endpoint);
    const ip = ep && map[ep.host];
    if (!ip) continue;
    p.endpoint = (net.isIPv6(ip) ? `[${ip}]` : ip) + ':' + ep.port;
  }
  return o;
}

/**
 * Coerce a WireGuard outbound's interface address to /32 (or /128 for IPv6).
 * xray refuses to start otherwise — this protects configs that were saved with
 * a wrong mask (e.g. someone put 192.168.x.0/16 in the Address field).
 */
/**
 * What a WireGuard peer in the CONFIG may carry: everything.
 *
 * The patterniha fork moves no traffic at all through a peer whose AllowedIPs
 * is a split list — the shape every corporate `.conf` has, and not so much as a
 * handshake leaves (measured against both cores; the official one carries it).
 * Widening costs nothing here: `allowedIPs` is not a firewall, it only says what
 * this outbound may carry, and what reaches it is decided by the routing rules —
 * which are built from the very same ranges. The stored record keeps them, so
 * the routing suggestion and the resolver's expectedIPs are unaffected.
 */
function widenWgAllowedIps(o) {
  if (!o || o.protocol !== 'wireguard' || !o.settings) return o;
  for (const p of o.settings.peers || []) {
    if (p) p.allowedIPs = ['0.0.0.0/0', '::/0'];
  }
  return o;
}

function sanitizeWgOutbound(o) {
  widenWgAllowedIps(o);
  if (!o || o.protocol !== 'wireguard' || !o.settings || !Array.isArray(o.settings.address)) return o;
  o.settings.address = o.settings.address
    .map(a => String(a || '').trim())
    .filter(Boolean)
    .map(a => {
      const v6 = a.includes(':');
      const host = a.indexOf('/') === -1 ? a : a.slice(0, a.indexOf('/'));
      return host + (v6 ? '/128' : '/32');
    });
  return o;
}

/**
 * Attach a dialerProxy to an outbound so it tunnels THROUGH `viaTag`.
 * Works for every protocol including WireGuard (its handshake/data then rides
 * the previous hop — this is what lets a WireGuard "server" reach a database
 * even when its own UDP endpoint is blocked: client → config → wireguard → DB).
 */
function dialThrough(outbound, viaTag) {
  outbound.streamSettings = outbound.streamSettings || {};
  outbound.streamSettings.sockopt = Object.assign(
    {},
    outbound.streamSettings.sockopt,
    { dialerProxy: viaTag }
  );
  return outbound;
}

/**
 * A JSON server's helper outbounds (jsonImport.js: what its main outbound
 * dials THROUGH — a fragment freedom, the hops of its own chain), for its
 * outbound `o` tagged `tag` in this config: each helper's tag becomes
 * `<tag>~<helperTag>`, and every dialerProxy / proxySettings.tag that named a
 * helper is rewritten — in `o` and in the helpers, a proxySettings as the
 * dialerProxy the cores now take (proxySettingsToDialer) — so two JSON servers
 * in one config never collide. Copies, `allowInsecure` handled as for every
 * outbound (applyCertPin). A link server has none: [] and `o` untouched.
 */
function helpersFor(server, o, tag) {
  if (!server || server.source !== 'json') return [];
  proxySettingsToDialer(o);
  const extra = Array.isArray(server.extraOutbounds)
    ? server.extraOutbounds.filter(h => h && typeof h.tag === 'string' && h.tag) : [];
  if (!extra.length) return [];
  const named = new Map(extra.map(h => [h.tag, `${tag}~${h.tag}`]));
  const helpers = extra.map(h => proxySettingsToDialer(applyCertPin(Object.assign(JSON.parse(JSON.stringify(h)), { tag: named.get(h.tag) }), null)));
  for (const x of [o, ...helpers]) {
    const so = x.streamSettings && x.streamSettings.sockopt;
    if (so && named.has(so.dialerProxy)) so.dialerProxy = named.get(so.dialerProxy);
  }
  return helpers;
}

/**
 * `proxySettings.tag` → `streamSettings.sockopt.dialerProxy`, in place. The
 * 2026 cores refuse proxySettings at config load — "has been removed and
 * migrated to streamSettings.sockopt.dialerProxy" — and a JSON config written
 * for an older one still carries it (a chain's hop). A dialerProxy the
 * outbound has already wins. Only a JSON server's outbounds ever carry it.
 */
function proxySettingsToDialer(o) {
  if (!o || !o.proxySettings || typeof o.proxySettings !== 'object') return o;
  const via = o.proxySettings.tag;
  delete o.proxySettings;
  if (typeof via === 'string' && via) {
    const ss = o.streamSettings || (o.streamSettings = {});
    if (!(ss.sockopt && ss.sockopt.dialerProxy)) ss.sockopt = Object.assign({}, ss.sockopt, { dialerProxy: via });
  }
  return o;
}

/** An outbound followed by the helpers its server dials through (helpersFor). */
function withHelpers(o, server) {
  return [o, ...helpersFor(server, o, o.tag)];
}

/**
 * Build chained outbounds. `servers` is ordered first-hop → exit.
 * Each hop after the first dials THROUGH the previous via sockopt.dialerProxy.
 * The exit gets `exitTag` (what routing targets); default 'proxy'.
 *
 * Inner hop tags are namespaced under `exitTag` (`<exitTag>-h<i>`) so multiple
 * chains can coexist in one config (advanced routing) without tag collisions.
 *
 * A JSON server dials the network through its helpers (helpersFor) only as
 * the FIRST hop. A later hop dials through the hop before it: its own way out
 * — the helper its dialerProxy or proxySettings named — goes, and with it
 * every helper (as a link's anti-DPI dialer does for a chained hop).
 *
 * `viaTag`: the chain itself rides a base (makeRegistry) — its first hop then
 * dials through that, exactly as a later hop dials the hop before it.
 * `hopBase`: what the hops are named after when not the exit (a group's chain
 * variants name theirs outside the group's member prefix — expandGroups).
 *
 * A chain with a group in it: the hops before the group are built once and
 * every member dials through them; from the group up to (not including) the
 * next WireGuard the chain is a group of whole chains (groupOfChains) — one
 * variant per member, in that hop's place; a WireGuard after a group is built
 * ONCE and dials through that group's loopback. Copied per variant it would be
 * one session per copy on one key, and the peer keeps only the newest
 * handshake — every copy would cut the others off.
 */
function buildChainOutbounds(servers, exitTag, viaTag, hopBase) {
  exitTag = exitTag || 'proxy';
  const list = (servers || []).filter(s => s && s.outbound);
  const hops = hopBase || exitTag;
  const last = list.length - 1;
  const tagAt = (i) => (i === last ? exitTag : `${hops}-h${i}`);
  const outs = [];
  let prev = viaTag || null;
  for (let i = 0; i <= last;) {
    if (last > 0 && isGroupRecord(list[i])) {
      let end = i + 1;
      while (end <= last && !isWgServer(list[end])) end++;
      outs.push(groupOfChains(list.slice(i, end), tagAt(end - 1), prev));
      prev = tagAt(end - 1);
      i = end;
      continue;
    }
    const tag = tagAt(i);
    outs.push(...(prev ? [behind(list[i], tag, prev)] : withHelpers(cloneOut(list[i].outbound, tag, list[i]), list[i])));
    prev = tag;
    i++;
  }
  return outs;
}

/** At most this many variants for a chain through groups (one per combination of their members). */
const MAX_CHAIN_VARIANTS = 64;

/**
 * A stretch of a chain that starts with a group, as a group of whole chains:
 * one variant per member, the member in the group's place — [G(m1, m2) → B] is
 * G'([m1 → B], [m2 → B]), each variant's first hop dialling `viaTag` (the hops
 * before the group); two groups make every combination (at most
 * MAX_CHAIN_VARIANTS). A TCP hop never dials THROUGH a group: aimed at a
 * group's loopback, the next hop's dialerProxy lost the end of a response now
 * and then on both cores (scripts/probe-group.js, 2026-10-19), while a loopback
 * as a route's target never did. Only a WireGuard does (buildChainOutbounds),
 * its UDP never ending with a response. The variants take the first group's
 * strategy.
 */
function groupOfChains(list, exitTag, viaTag) {
  let variants = [[]];
  for (const s of list) {
    const opts = isGroupRecord(s) ? serversOf(s) : [s];
    variants = variants.flatMap(v => opts.map(o => v.concat([o]))).slice(0, MAX_CHAIN_VARIANTS);
  }
  const g = list.find(isGroupRecord);
  // each variant is known by the member(s) it takes from the group(s) — what the meter shows for it
  const at = list.map((s, i) => (isGroupRecord(s) ? i : -1)).filter(i => i >= 0);
  const mark = g.outbound._group;
  const members = variants.map(chain => ({ chain, label: at.map(i => chain[i]) }));
  const o = { tag: exitTag, protocol: 'loopback', settings: {}, _group: { id: mark.id, name: mark.name, strategy: mark.strategy, members } };
  if (viaTag) o.streamSettings = { sockopt: { dialerProxy: viaTag } };
  return o;
}

/**
 * A server's outbound tagged `tag`, dialing THROUGH `viaTag` — a chain's later
 * hop, or a target riding a base: a JSON server's own way out (proxySettings,
 * or the dialerProxy that named its helper) is replaced, and its helpers are
 * left out.
 */
function behind(server, tag, viaTag) {
  const ob = cloneOut(server.outbound, tag, server);
  if (server.source === 'json') delete ob.proxySettings;
  return dialThrough(ob, viaTag);
}

/**
 * Registry that turns a routing "target" into an outbound tag, lazily
 * creating (and de-duplicating) the outbound(s) needed for it.
 * Targets:
 *   'direct' | 'block'
 *   '<serverId>'        a single config
 *   'chain'             the legacy single chain (plan.chain)
 *   'chain:<chainId>'   a named chain (plan.chainsById[chainId])
 * `muxIds`: settings.muxServerIds — a server target's own outbound carries
 * mux (applyMux); a chain target's hops never do.
 *
 * `tagFor(target, via)`: the target through a base (a routing profile's via,
 * routingProfiles.effectiveVia — a server id or `chain:<id>`). The base is one
 * outbound group shared by every target through it: `base-<id>`, a chain
 * `base-chain-<cid>` with its hops `base-chain-<cid>-h<i>`. The target is an
 * outbound of its own, `out-<id>@<baseKey>` (a chain `out-chain-<cid>@<baseKey>`,
 * hops `…-h<i>`), whose outbound that would dial by itself dials the base's
 * exit (behind); `<baseKey>` is the base's server id or `chain-<cid>`. Neither
 * ever carries mux. The caller checks exists(via) first: a base that is gone
 * is a refusal (buildConfig), never a silent direct.
 *
 * A base that carries a WireGuard, also dialled as a target of its own ("exit
 * at the base", or the base picked as a target): two outbounds would be two
 * sessions on one key, and the peer keeps only the newest — each handshake cut
 * the other off, and both lines dropped in turn. Its `out-…` is then a freedom
 * dialling through the base's exit (exitAtBase): one session, and the target's
 * own figure stays its own.
 */
function makeRegistry(plan, muxIds) {
  const outs = [];
  const seen = new Set();
  const add = (o) => { if (o && !seen.has(o.tag)) { seen.add(o.tag); outs.push(o); } };
  // what this plan rides on: a target among these is a base as well
  const bases = new Set(plan && plan.mode === 'advanced' ? advancedTargets(plan).vias : []);

  /** The servers a target dials: a server, a chain's members. */
  function members(target) {
    if (typeof target !== 'string') return [];
    if (target === 'chain') return plan.chain || [];
    if (target.indexOf('chain:') === 0) return (plan.chainsById || {})[target.slice('chain:'.length)] || [];
    const s = (plan.serversById || {})[target];
    return s ? [s] : [];
  }
  const sharesBase = (target) => bases.has(target) && members(target).some(s => s && s.outbound && isWgServer(s)) && !members(target).some(isGroupRecord);

  /** A target that is its own base's WireGuard: a freedom out through the base's exit (see above). */
  function exitAtBase(target, tag) {
    add({ tag, protocol: 'freedom', settings: {}, streamSettings: { sockopt: { dialerProxy: baseOf(target).tag } } });
    return tag;
  }

  function chainTag(list, tag, viaTag) {
    const arr = (list || []).filter(s => s && s.outbound);
    if (arr.length >= 2) { buildChainOutbounds(arr, tag, viaTag).forEach(add); return tag; }
    if (arr.length === 1) {
      (viaTag ? [behind(arr[0], tag, viaTag)] : withHelpers(cloneOut(arr[0].outbound, tag, arr[0]), arr[0])).forEach(add);
      return tag;
    }
    return 'direct';
  }

  /**
   * A via's base group, registered once: { key, tag } — its exit tag and the
   * key a target through it is named by. A base with a group in it (a group,
   * or a chain holding one) registers nothing: each target through it is the
   * whole chain [base → target] of its own (tagThrough) — a TCP hop never dials
   * through a group (groupOfChains).
   */
  function baseOf(via) {
    // a base with a group in it: nothing of its own — each target through it is the whole chain [base → target]
    const hops = via === 'chain' ? (plan.chain || [])
      : (via.indexOf('chain:') === 0 ? ((plan.chainsById || {})[via.slice('chain:'.length)] || []) : [(plan.serversById || {})[via]]);
    if (hops.some(isGroupRecord)) return { key: via === 'chain' ? 'chain' : (via.indexOf('chain:') === 0 ? 'chain-' + via.slice('chain:'.length) : via), tag: null, hops };
    if (via === 'chain') return { key: 'chain', tag: chainTag(plan.chain, 'base-chain') };
    if (via.indexOf('chain:') === 0) {
      const cid = via.slice('chain:'.length);
      return { key: 'chain-' + cid, tag: chainTag((plan.chainsById || {})[cid], 'base-chain-' + cid) };
    }
    const s = (plan.serversById || {})[via];
    const tag = 'base-' + via;
    if (s && s.outbound) withHelpers(cloneOut(s.outbound, tag, s), s).forEach(add);
    return { key: via, tag };
  }

  function tagFor(target, via) {
    if (!target || target === 'direct') return 'direct';
    if (target === 'block') return 'block';
    if (typeof via === 'string' && via) return tagThrough(target, baseOf(via));
    if (target === 'chain') return sharesBase(target) ? exitAtBase(target, 'out-chain') : chainTag(plan.chain, 'out-chain');
    if (typeof target === 'string' && target.indexOf('chain:') === 0) {
      const cid = target.slice('chain:'.length);
      if (sharesBase(target)) return exitAtBase(target, 'out-chain-' + cid);
      const list = (plan.chainsById || {})[cid];
      return chainTag(list, 'out-chain-' + cid);
    }
    const s = (plan.serversById || {})[target];
    if (s && s.outbound && sharesBase(target)) return exitAtBase(target, 'out-' + target);
    if (s && s.outbound) { const tag = 'out-' + target; withHelpers(applyMux(cloneOut(s.outbound, tag, s), s, muxIds), s).forEach(add); return tag; }
    return 'direct';
  }

  /** `target` riding `base` (baseOf): its own outbound(s), the one that would dial by itself dialing the base. */
  function tagThrough(target, base) {
    const at = '@' + base.key;
    if (base.hops) {
      const name = target === 'chain' ? 'out-chain' : (typeof target === 'string' && target.indexOf('chain:') === 0 ? 'out-chain-' + target.slice('chain:'.length) : 'out-' + target);
      return chainTag([...base.hops, ...members(target)], name + at);
    }
    if (target === 'chain') return chainTag(plan.chain, 'out-chain' + at, base.tag);
    if (typeof target === 'string' && target.indexOf('chain:') === 0) {
      const cid = target.slice('chain:'.length);
      return chainTag((plan.chainsById || {})[cid], 'out-chain-' + cid + at, base.tag);
    }
    const s = (plan.serversById || {})[target];
    if (s && s.outbound) { const tag = 'out-' + target + at; add(behind(s, tag, base.tag)); return tag; }
    return 'direct';
  }

  /**
   * Does the target still name something? A server deleted (or replaced by a
   * subscription refresh), a chain removed or left with no members: tagFor()
   * would send that `direct` — the traffic the rule was meant to protect,
   * leaving in the clear while the app says "connected". An empty target is
   * the user's own "not routed anywhere" and stays `direct`.
   */
  function exists(target) {
    if (!target || target === 'direct' || target === 'block') return true;
    const members = (list) => (list || []).filter(s => s && s.outbound).length > 0;
    if (target === 'chain') return members(plan.chain);
    if (typeof target === 'string' && target.indexOf('chain:') === 0) return members((plan.chainsById || {})[target.slice('chain:'.length)]);
    const s = (plan.serversById || {})[target];
    return !!(s && s.outbound);
  }

  return { outs, add, tagFor, exists };
}

/**
 * Is this stored record a WireGuard config? The OUTBOUND is the truth; the
 * record's top-level `protocol` is a copy kept for the list UI, and a record
 * that lost it (an old store, a hand-edited import) must not silently lose its
 * corporate resolver with it.
 */
function isWgServer(server) {
  return !!server && (server.protocol === 'wireguard' ||
    !!(server.outbound && server.outbound.protocol === 'wireguard'));
}

/**
 * Resolvers a routing target brings with it. A WireGuard server that names a
 * DNS in its config (a corporate VPN) can resolve names nobody else knows —
 * but only when asked THROUGH that tunnel. A chain contributes its last hop.
 * Shape: what buildDnsPlan's `targetResolvers` takes.
 */
function wgResolvers(server, outboundTag) {
  if (!isWgServer(server) || !Array.isArray(server.dns)) return [];
  const dns = server.dns.map(d => String(d == null ? '' : d).trim()).filter(Boolean);
  if (!dns.length) return [];
  const peer = server.outbound && server.outbound.settings && server.outbound.settings.peers && server.outbound.settings.peers[0];
  // AllowedIPs minus the full-tunnel entries; empty → any answer is acceptable
  const expectedIPs = ((peer && peer.allowedIPs) || []).map(a => String(a).trim()).filter(a => a && !/\/0$/.test(a));
  const domains = (Array.isArray(server.dnsDomains) ? server.dnsDomains : [])
    .map(d => String(d == null ? '' : d).trim().replace(/^\.+/, '')).filter(Boolean)
    .map(d => 'domain:' + d);
  return dns.slice(0, 2).map(address => ({ address, outboundTag, expectedIPs: expectedIPs.slice(), domains: domains.slice() }));
}

/**
 * Every resolver the WireGuard servers in a plan bring with them, whether or
 * not this config ends up using them. The connect path needs it to say why the
 * names inside a corporate network stopped resolving when managed DNS was
 * switched off: with `dnsManaged:false` buildDnsPlan returns the user's own
 * server list and nothing else, so these are silently absent.
 */
function wgResolverAddresses(planArg) {
  const plan = normalizePlan(planArg);
  const out = [];
  const visit = (rec) => serversOf(rec).forEach((s) => {
    if (!isWgServer(s) || !Array.isArray(s.dns)) return;
    for (const d of s.dns) {
      const v = String(d == null ? '' : d).trim();
      if (v && !out.includes(v)) out.push(v);
    }
  });
  if (plan.server) visit(plan.server);
  for (const s of plan.chain || []) visit(s);
  for (const s of Object.values(plan.serversById || {})) visit(s);
  for (const list of Object.values(plan.chainsById || {})) for (const s of list || []) visit(s);
  return out;
}

/** A WireGuard whose AllowedIPs is not the whole internet: it carries only those ranges. */
function isSplitTunnelWg(server) {
  if (!isWgServer(server)) return false;
  const peer = server.outbound && server.outbound.settings && server.outbound.settings.peers && server.outbound.settings.peers[0];
  const allowed = ((peer && peer.allowedIPs) || []).map(a => String(a).trim()).filter(Boolean);
  return allowed.length > 0 && !allowed.some(a => /\/0$/.test(a));
}

/**
 * The server a routing target ends at: a chain's last hop, a server looked up
 * by id, or the server object / chain array itself. `direct`, `block` and an
 * unknown target end nowhere. Same member filter as makeRegistry's chainTag.
 */
function targetServer(target, plan) {
  const last = (list) => (list || []).filter(s => s && s.outbound).at(-1) || null;
  if (!target || target === 'direct' || target === 'block') return null;
  if (Array.isArray(target)) return last(target);
  if (typeof target === 'object') return target;
  if (target === 'chain') return last(plan.chain);
  if (target.indexOf('chain:') === 0) return last((plan.chainsById || {})[target.slice('chain:'.length)]);
  return (plan.serversById || {})[target] || null;
}

/**
 * The target resolvers for `entries` = [{ target, tag }]: every outbound the
 * plan routes to, with the tag its outbound already got (reg.tagFor REGISTERS
 * outbounds, so the caller passes the tags it has rather than asking again).
 * Deduplicated by resolver address: first entry wins, except that a chain to
 * the same WireGuard replaces the direct dial — its UDP endpoint is what the
 * chain exists to avoid. So does the WireGuard through a base (`…@<base>`).
 */
function targetResolversFor(entries, plan) {
  const out = [];
  const at = new Map();   // address → index in out
  const viaChain = (tag) => /^out-chain|@/.test(String(tag));
  for (const e of entries || []) {
    if (!e) continue;
    for (const r of wgResolvers(targetServer(e.target, plan), e.tag)) {
      const i = at.get(r.address);
      if (i === undefined) { at.set(r.address, out.length); out.push(r); continue; }
      if (viaChain(r.outboundTag) && !viaChain(out[i].outboundTag)) out[i] = r;
    }
  }
  return out;
}

function normalizePlan(plan) {
  if (Array.isArray(plan)) return { mode: 'chain', chain: plan };
  if (plan && plan.mode) return plan;
  if (plan && plan.outbound) return { mode: 'single', server: plan };
  return plan || { mode: 'single' };
}

/**
 * The direct outbound. IPv4-only unless the user turned IPv6 on: with no v6
 * route in the tunnel, an AAAA answer would just make the app try an address
 * it cannot reach.
 */
function freedom(s) {
  return { tag: 'direct', protocol: 'freedom', settings: { domainStrategy: s.ipv6 ? 'UseIP' : 'UseIPv4' } };
}
const BLACKHOLE = { tag: 'block', protocol: 'blackhole', settings: { response: { type: 'http' } } };

/**
 * The settings buildDnsPlan should see for THIS plan. The store carries the
 * user's saved advanced rules whether or not the plan being built uses them —
 * main.js picks the mode from the connect target, not from `advancedRouting` —
 * so the plan, not the store, decides whether an in-country resolver is
 * wanted: an advanced plan contributes its own rules, every other plan follows
 * routingMode alone.
 */
/**
 * Under the STRICT leak guard the in-country resolver's plain-UDP query cannot
 * leave the machine: sing-box's `strict_route` blocks port 53 off the tunnel,
 * and a `direct` dial is exactly that — it leaves through the physical adapter.
 * Dropping the UDP entries at build time turns a timeout on every domestic name
 * into an immediate fall through to the DoH resolvers; a DoH direct resolver
 * rides port 443 and stays, and geoip still routes the answers, so `bypass-ir`
 * keeps working. Only under TUN — in proxy mode nothing blocks :53.
 */
function dropsUdpDirect(s) {
  return !!(s && s.tunMode && s.leakGuard === 'strict');
}

/**
 * Does this advanced plan apply the simple routing mode under its rules? A
 * routing profile's own `useMode`; a plan without one (today's), the setting.
 */
function useModeOf(s, plan) {
  return typeof plan.useMode === 'boolean' ? plan.useMode : s.advancedUseMode;
}

function dnsSettingsFor(s, plan) {
  if (plan.mode === 'advanced') {
    return Object.assign({}, s, { advancedRouting: true, routeRules: plan.rules || [] },
      typeof plan.useMode === 'boolean' ? { advancedUseMode: plan.useMode } : {});
  }
  // Pool emits no bypass rules, so an in-country resolver would only hand the
  // primary exit an Iranian IP to dial from abroad — routingMode is not its.
  if (plan.mode === 'pool') return Object.assign({}, s, { advancedRouting: false, routingMode: 'global' });
  return Object.assign({}, s, { advancedRouting: false });
}

/**
 * How the router treats a hostname destination. xray resolves it under
 * IPIfNonMatch only when NO rule matched on the first pass — and every plan
 * ends with a port:0-65535 catch-all, which always matches — so an `ip:` rule
 * (geoip:ir, the private-LAN bypass, a corporate range behind a WireGuard)
 * never fired for a browser connection carrying a name. IPOnDemand resolves
 * exactly when an ip condition is evaluated: one lookup per new name, through
 * the managed DoH, cached by the core; a failed lookup just leaves the rule
 * unmatched and the name intact for the exit. Not for the legacy DNS list —
 * a dead plain-UDP resolver there would make every connection wait it out.
 * The pool is the exception (see buildPoolConfig).
 */
function routingStrategy(s) {
  return s.dnsManaged === false ? 'IPIfNonMatch' : 'IPOnDemand';
}


const SETTINGS_DEFAULTS = {
  socksPort: 30808,
  httpPort: 30809,
  allowLan: false,
  routingMode: 'global',
  advancedUseMode: false,   // advanced routing also applies routingMode
  blockAds: true,
  enableSniffing: true,
  dnsManaged: true,
  dnsRemote: ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'],
  dnsDirect: ['178.22.122.100', '185.51.200.2'],
  ipv6: false,
  logLevel: 'warning',
  apiPort: 30085,
  customRules: [],
  geoAssets: true   // geoip.dat/geosite.dat present? false -> skip geo rules
};

/**
 * Several internets only with their extension installed (modules.js): settings
 * that carry `modules` — main.js's and service.js's always do — build multiWan
 * as disabled while it is not, byte for byte the config of multiWan off;
 * settings with none (the tests, a builder called by hand) are not asked.
 */
function multiWanAllowed(s) {
  return !(s && s.modules && typeof s.modules === 'object') || moduleOn(s, 'multiWan');
}

/**
 * The resolver addresses the TUN layer must route past the tunnel. Under TUN
 * every `direct` dial to a public address matches the split routes and
 * re-enters the tunnel, so the in-country resolver's UDP query would loop into
 * the hijack. Same defaults and plan view as buildConfig, so the two agree.
 */
function resolverBypassIps(planArg, settings) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, settings || {});
  const plan = normalizePlan(planArg);
  // Same options as buildConfig, so the bypass list never names a resolver the
  // config no longer has — a stale entry here is a hole in the strict guard's
  // firewall (the TUN backend hands this list to it as an exclude).
  return buildDnsPlan(dnsSettingsFor(s, plan),
    { geoAssets: s.geoAssets !== false, dropUdpDirect: dropsUdpDirect(s) }).directResolverIps;
}

/**
 * The same list, read out of the config that is actually RUNNING.
 *
 * Rebuilding it from the plan can only be as truthful as the settings object it
 * is handed, and one input never travels in that object: `geoAssets`. main.js
 * (and service.js) compute it from the files on disk inside buildActive() and
 * pass it to buildConfig alone, so with the geo files missing the plan-derived
 * list still names an in-country resolver the config no longer builds — a route
 * exclusion, and at the strict level a firewall hole, for nothing. Reading the
 * config's own `dns-internal → direct` rule cannot drift: it is the rule the
 * core is obeying. A config in another core's format has no such rule and
 * bypasses nothing, which is also the truthful answer for it.
 */
function resolverBypassIpsOf(config) {
  const rules = (config && config.routing && config.routing.rules) || [];
  const out = [];
  for (const r of rules) {
    if (!r || r.outboundTag !== 'direct' || !Array.isArray(r.ip)) continue;
    if (!Array.isArray(r.inboundTag) || !r.inboundTag.includes(DNS_TAG)) continue;
    for (const ip of r.ip) if (!out.includes(ip)) out.push(ip);
  }
  return out;
}

function buildConfig(planArg, settings) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, settings || {});
  const geo = s.geoAssets !== false;

  const plan = normalizePlan(planArg);
  refuseSingboxOnly(plan, s);
  refuseSniSpoof(plan, s);
  const listen = s.allowLan ? '0.0.0.0' : '127.0.0.1';

  // Proxy pool: many local inbounds, each on its own port, each routed to its
  // own config/chain. Handled separately (its own inbound set).
  if (plan.mode === 'pool') return buildPoolConfig(plan, s, listen, sniffingFor(s, plan));

  let outbounds, rules, exitTag;
  // the addresses the rules really written name by themselves (sniffingFor)
  const ruleIps = [];
  // Every target the plan routes to, with its outbound tag — the resolver a
  // corporate WireGuard carries must be asked through THAT outbound.
  const targets = [];

  if (plan.mode === 'advanced') {
    const reg = makeRegistry(plan, s.muxServerIds);
    // The default carries everything no rule claims: gone, there is nothing
    // honest to send that traffic to. Refuse, rather than connect `direct`.
    if (!reg.exists(plan.def)) {
      throw new Error(s.lang === 'en'
        ? 'Advanced routing: the default target no longer exists (it was removed, or replaced by a subscription update) — choose a new default under Routing.'
        : 'روتینگ ویژه: مقصدِ پیش‌فرض دیگر وجود ندارد (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — در بخش روتینگ یک مقصدِ پیش‌فرضِ تازه انتخاب کن.');
    }
    // A base a target goes through (a routing profile's via) that is gone —
    // a deleted server, an emptied chain: the target would be dialled from
    // here, the very thing the base is there for. Refused the same way.
    const baseGone = () => new Error(s.lang === 'en'
      ? 'Advanced routing: a base that a target goes through no longer exists (it was removed, or replaced by a subscription update) — choose another base under Routing.'
      : 'روتینگ ویژه: پایه‌ای که یک مقصد از طریقِ آن می‌رود دیگر وجود ندارد (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — در بخش روتینگ پایهٔ دیگری انتخاب کن.');
    const defVia = effectiveVia('def', plan);
    if (defVia && !reg.exists(defVia)) throw baseGone();
    const advRules = [];
    for (const r of plan.rules || []) {
      if (!r) continue;
      let vals = splitList(r.value);
      if (!vals.length) continue;

      let field, value;
      if (r.type === 'ip') {
        // drop geoip:* tokens when geo files are absent (xray would crash)
        if (!geo) vals = vals.filter(v => !/^geoip:/i.test(v));
        // one value the core cannot read refuses the whole config: left out
        // (ruleValues.js), said at connect (unreadableRuleNote) and in the editor
        vals = RuleValues.usable('ip', vals);
        if (!vals.length) continue;
        field = 'ip'; value = vals;
      } else if (r.type === 'domain') {
        if (!geo) vals = vals.filter(v => !/^geosite:/i.test(v));
        if (!vals.length) continue;
        field = 'domain'; value = normalizeDomains(vals);
        // nothing a core can read: a rule with an empty field would make it refuse the whole config
        if (!value.length) continue;
      } else if (r.type === 'port') {
        // the same for a port the core cannot read ("port": "" is refused as well)
        const ports = RuleValues.usable('port', vals);
        if (!ports.length) continue;
        field = 'port'; value = ports.join(',');
      } else continue;

      // A rule to a target that no longer exists is left out: its traffic
      // then follows the default like everything else no rule claims.
      if (!reg.exists(r.target)) continue;
      const via = effectiveVia(r, plan);
      if (via && !reg.exists(via)) throw baseGone();

      // Resolve the target only once the rule is known to survive: tagFor()
      // REGISTERS the outbound(s), so doing it earlier leaves a dead outbound
      // behind for every dropped rule — writing an unused server's address and
      // credentials into config.json (and materializing a whole chain for a
      // `chain:` target).
      const rule = { type: 'field', outboundTag: reg.tagFor(r.target, via) };
      rule[field] = value;
      advRules.push(rule);
      if (field === 'ip') ruleIps.push(...value);
      targets.push({ target: r.target, tag: rule.outboundTag });
    }
    const defTag = reg.tagFor(plan.def, defVia);
    targets.push({ target: plan.def, tag: defTag });
    // The resolver's exit. A `block` default is a legitimate allow-list, but
    // the blackhole can never answer a DoH query: use the first proxy the
    // rules name whose tunnel can carry it — a split-tunnel WireGuard drops
    // anything outside its AllowedIPs, so DoH to 1.1.1.1 would die inside it
    // — else direct.
    const carrier = targets.find(x => x.tag !== 'direct' && x.tag !== 'block' && !isSplitTunnelWg(targetServer(x.target, plan)));
    exitTag = defTag !== 'block' ? defTag : (carrier ? carrier.tag : 'direct');
    reg.add(freedom(s));
    reg.add(Object.assign({}, BLACKHOLE));
    outbounds = reg.outs;
    // NOTE: user rules come BEFORE the private-IP bypass on purpose. This is
    // "special routing" — explicit rules must win, otherwise a database on an
    // internal range (e.g. 10.20.0.0/16) would be caught by the private bypass
    // and go direct instead of through the chosen config/chain (e.g. WireGuard).
    // `advancedUseMode`: apply the simple routing mode UNDER the user's rules.
    // Without it an advanced plan has no way to say "…and bypass Iran too" —
    // the user had to hand-write geosite:category-ir rules or give up one of
    // the two features. Under the user's rules on purpose: an explicit
    // corporate rule must still win over a country bypass.
    rules = [
      ...(s.blockAds && geo ? [{ type: 'field', domain: ['geosite:category-ads-all'], outboundTag: 'block' }] : []),
      ...advRules,
      { type: 'field', ip: PRIVATE_IPS.slice(), outboundTag: 'direct' },
      ...(useModeOf(s, plan) ? modeBypassRules(s.routingMode, geo) : []),
      ...(s.enableSniffing && namesDecide(advRules, defTag) ? quicFallbackRules(defTag) : []),
      { type: 'field', port: '0-65535', outboundTag: defTag }
    ];
  } else {
    const proxyOutbounds = plan.mode === 'chain'
      ? buildChainOutbounds(plan.chain, 'proxy')
      : withHelpers(applyMux(cloneOut(plan.server.outbound, 'proxy', plan.server), plan.server, s.muxServerIds), plan.server);
    outbounds = [...proxyOutbounds, freedom(s), Object.assign({}, BLACKHOLE)];
    exitTag = s.routingMode === 'direct' ? 'direct' : 'proxy';
    // The exit carries the resolver — unless it is `direct` (routingMode
    // direct): a corporate resolver asked off its tunnel simply fails, so it
    // is not offered at all.
    if (exitTag !== 'direct') targets.push({ target: plan.mode === 'chain' ? plan.chain : plan.server, tag: exitTag });
    // custom rules go BEFORE the catch-all so they actually take effect
    const base = buildRoutingRules(s.routingMode, s.blockAds, geo);
    const tail = base.pop(); // the final port:0-65535 catch-all
    const custom = normalizeCustomRules(s.customRules, geo);
    for (const r of custom) if (r.ip) ruleIps.push(...r.ip);
    rules = [...base, ...custom, ...(s.enableSniffing && namesDecide(custom, tail.outboundTag) ? quicFallbackRules(tail.outboundTag) : []), tail];
  }

  const sniffing = sniffingFor(s, plan, ruleIps);

  // LAN users (src/modules/lanUsers/xray.js): each user's config as an outbound
  // here, beside the plan's, so every pass below reaches it too; their inbounds
  // and rules at the end. Not installed, or its proxy off: nothing changes.
  const lu = lanUsers.applies(s) ? lanUsers.lanUsersOutbounds(s.lanUsers, lanUsersCtx(s, plan, exitTag, outbounds)) : null;
  if (lu) outbounds = outbounds.concat(lu.outbounds);
  // …and each per-app config's (tunAppTargets.js) the same way. None: nothing changes.
  const pa = appTargets.applies(s) ? appTargets.appRouteOutbounds(s.appRoutes, appRoutesCtx(s, plan, exitTag, outbounds, lu)) : null;
  if (pa) outbounds = outbounds.concat(pa.outbounds);

  // Name resolution (see dnsBuilder.js). Its rules go FIRST: the port-53 hijack
  // must beat the private-IP bypass, or a query to the tunnel peer 10.255.0.1
  // would be sent "direct" into nowhere instead of being answered.
  const dnsPlan = buildDnsPlan(dnsSettingsFor(s, plan),
    { geoAssets: geo, exitTag, dropUdpDirect: dropsUdpDirect(s), targetResolvers: targetResolversFor(targets, plan) });
  if (dnsPlan.hijackOutbound) outbounds.push(dnsPlan.hijackOutbound);
  rules = [...dnsPlan.rules, ...rules];

  // multi-internet (multiWan.js): a server that dials by itself becomes a
  // group over the connected internets, a group's members are multiplied over
  // them — before expandGroups, which writes every group out. Off, or with
  // nothing to combine, the outbounds are not touched at all.
  const mw = multiWanAllowed(s) && multiWanApplies(s.multiWan, s.multiWanSkip);
  if (mw) outbounds = applyMultiWan(outbounds, s.multiWan, s.multiWanSkip, { servers: serversByTag(plan), groupSkip: s.groupSkip });

  // groups: their members, balancers, rules (first of all) and health check —
  // less any member the app has set aside for not answering (groupEvict.js)
  const grp = expandGroups(outbounds, s.groupSkip, s.groupProbeSeconds);
  outbounds = grp.outbounds;
  rules = [...grp.rules, ...rules];

  // Safety net: fix any WireGuard interface address that isn't /32 (/128).
  outbounds = (outbounds || []).map(sanitizeWgOutbound).map(o => applyWgEndpointIps(o, s.wgEndpointIps));
  const hosts = pinEntryHosts(outbounds, s.entryHostIps, s.ipv6);
  // a split's download leg pinned like its upload; the split outbounds, for the per-link meter
  const mwSplit = mw ? finishSplit(outbounds) : null;
  // a path that reads names cannot read a hello cut into records (helloCut.js): the first thing to dial's own dialer
  outbounds = applyEchOutbounds(applyFragments(s.cutHello ? cutHellos(outbounds) : outbounds));
  if (dropsUdpDirect(s)) echOverDoh(outbounds);
  bindDirectDials(outbounds, s.directInterface);

  // No `bufferSize: 0` any more. It was set whenever a WireGuard was dialled
  // through a chain (Xray-core #2850: the dialer pipe merged UDP packets and
  // the tunnel passed nothing) — but a policy level is everyone's: level 0 is
  // every connection of the config, and a pipe allowed to hold nothing makes
  // each write wait for its reader, so the whole plan ran lock-stepped, both
  // ways, for as long as the corporate chain was in it. Both cores carry the
  // chained WireGuard with the default buffer now (scripts/probe-wg-chain.js:
  // plain, TLS, 80 ms RTT, the fork's mask); IRNF_PROBE_BUF0=1 puts the old
  // line back for a comparison.
  const level0 = { statsUserUplink: true, statsUserDownlink: true };

  const config = {
    log: { loglevel: s.logLevel },
    // Live traffic counters over HTTP (GET /debug/vars) instead of the gRPC-only
    // StatsService: one cheap request per second instead of spawning `xray api
    // statsquery`, and it reports EVERY outbound tag — the pool and advanced
    // plans have no outbound called 'proxy', so the old query always read 0.
    metrics: { tag: 'metrics', listen: `127.0.0.1:${s.apiPort}` },
    stats: {},
    policy: {
      levels: { '0': level0 },
      system: { statsInboundUplink: true, statsInboundDownlink: true, statsOutboundUplink: true, statsOutboundDownlink: true }
    },
    dns: withHosts(dnsPlan.dns, hosts),
    inbounds: localInbounds(s, listen, sniffing),
    outbounds,
    routing: withBalancers({ domainStrategy: routingStrategy(s), rules }, grp),
    ...(grp.observatory ? { observatory: grp.observatory } : {}),
    ...groupApi(grp, s)
  };
  // the users' inbounds and rules — after the groups' and the DNS rules, ahead of the plan's
  if (lu) lanUsers.applyLanUsers(config, s.lanUsers, { tags: lu.tags, ruleAt: grp.rules.length + dnsPlan.rules.length, sniffing, exitTag, geo });
  // the apps' loopback inbounds and rules — in the same place, beside the users'
  if (pa) appTargets.applyAppRoutes(config, s.appRoutes, { tags: pa.tags, ruleAt: grp.rules.length + dnsPlan.rules.length, sniffing });
  // the ports that leave outside the VPN (directPorts.js) — none: nothing changes
  applyDirectPorts(config, s);
  // every TCP dial through a hop over a loopback socket — last, see relayHopDials
  relayHopDials(config, s.chainRelayPort);
  return withGroupTags(config, grp, mwSplit);
}

/**
 * What lanUsers.lanUsersOutbounds needs from the builder: the records the
 * users' targets name (the plan's, and those ipc.js looked up — a single or
 * chain plan carries none of its own), the outbound the plan already has for
 * exactly that target, and the builder's own way to make a server's or a
 * chain's outbounds — as the pool makes a target's (makeRegistry): mux on a
 * server's own outbound, its JSON helpers beside it.
 * `outs`: the plan's outbounds so far, before any pass.
 * And the plan's own `direct` (`direct`, as it is before any pass): each
 * user's direct outbound (`lu-d-<id>`) is a copy of it put beside it here, so
 * every pass that binds the direct path — bindDirectDials' NIC binding under
 * TUN above all — binds theirs the same way.
 */
function lanUsersCtx(s, plan, exitTag, outs) {
  const direct = (outs || []).find(o => o && o.tag === 'direct') || null;
  return Object.assign(targetCtx(s, plan, exitTag, outs, s.lanUsers || {}, null), { direct });
}

/**
 * The same for the per-app configs (tunAppTargets.js), whose records main.js
 * looked up (`s.appRoutes`). A target the users already ride (`lu`, their
 * lanUsersOutbounds answer) shares that outbound too — one WireGuard session
 * per key, whoever rides it. `outs`: every outbound so far, the users' too.
 */
function appRoutesCtx(s, plan, exitTag, outs, lu) {
  return targetCtx(s, plan, exitTag, outs, s.appRoutes || {}, lu && lu.tags ? lu.tags : null);
}

/**
 * targetOutbounds.js's ctx over a plan: `recs` the records the targets name
 * beyond the plan's ({ serversById, chainsById, wgEndpointIps }), `shared` the
 * tags another rider already made for a target ({ [target]: tag }, or null).
 */
function targetCtx(s, plan, exitTag, outs, recs, shared) {
  const lu = recs || {};
  const have = new Set((outs || []).map(o => o && o.tag));
  const serversById = Object.assign({}, plan.serversById, lu.serversById);
  const chainsById = Object.assign({}, plan.chainsById, lu.chainsById);
  const ids = (list) => (Array.isArray(list) ? list : []).filter(x => x && x.outbound).map(x => x.id);
  const mine = plan.mode === 'chain' ? ids(plan.chain) : (plan.mode === 'single' && plan.server ? [plan.server.id] : []);
  const wgIps = Object.assign({}, lu.wgEndpointIps, s.wgEndpointIps);
  return {
    exitTag, serversById, chainsById,
    // the selection itself (its exit is `proxy`), or a target / base the plan dials as that very target
    existingTag(target) {
      // (never another rider's 'block': whether a target can be dialled is this rider's own records' to say)
      if (shared && Object.prototype.hasOwnProperty.call(shared, target) && shared[target] && shared[target] !== 'block') return shared[target];
      if (target.indexOf('chain:') === 0) {
        const cid = target.slice('chain:'.length);
        const theirs = ids(chainsById[cid]);
        if (plan.mode === 'chain' && theirs.length && theirs.join('\n') === mine.join('\n')) return 'proxy';
        return ['out-chain-' + cid, 'base-chain-' + cid].find(t => have.has(t)) || null;
      }
      if (mine.length && mine[mine.length - 1] === target) return 'proxy';
      return ['out-' + target, 'base-' + target].find(t => have.has(t)) || null;
    },
    server: (srv, tag) => withHelpers(applyMux(cloneOut(srv.outbound, tag, srv), srv, s.muxServerIds), srv).map(o => applyWgEndpointIps(o, wgIps)),
    chain: (list, tag) => (list.length >= 2 ? buildChainOutbounds(list, tag) : withHelpers(cloneOut(list[0].outbound, tag, list[0]), list[0])).map(o => applyWgEndpointIps(o, wgIps)),
    // A WireGuard endpoint by name that nobody resolved: never handed to the
    // core (see lanUsersOutbounds). A group's members are written out later, by
    // expandGroups, and only the connect's own names reach them there. Nor a
    // TUIC / AnyTLS server (or a group holding one): no Xray core has them —
    // the user's traffic is blocked, never the owner's whole connection refused.
    unsafe: (rec) => {
      if (planServers({ mode: 'single', server: rec }).some(isSingboxOnly)) return true;
      // a config asking for SNI spoof: only sing-box, alone, carries it — the user's traffic is blocked, never sent without it
      if (planServers({ mode: 'single', server: rec }).some((x) => spoofsSni(x, s))) return true;
      const known = isGroupRecord(rec) ? (s.wgEndpointIps || {}) : wgIps;
      return wgEndpointHosts({ mode: 'single', server: rec }).some(h => !known[h]);
    }
  };
}

/**
 * The server record behind each outbound tag a plan gives a server of its
 * own — what multi-internet names a link's copy after (its id and name, the
 * address it dials): the selection's `proxy`, a target's `out-<id>`, a base's
 * `base-<id>`; a chain of one is its member. (A base is never copied — the
 * targets through it dial it — but naming it costs nothing.)
 */
function serversByTag(plan) {
  const out = {};
  const one = (list) => { const l = (list || []).filter(s => s && s.outbound); return l.length === 1 ? l[0] : null; };
  if (plan.mode === 'single' && plan.server) out.proxy = plan.server;
  if (plan.mode === 'chain' && one(plan.chain)) out.proxy = one(plan.chain);
  for (const [id, s] of Object.entries(plan.serversById || {})) {
    if (s) { out['out-' + id] = s; out['base-' + id] = s; }
  }
  for (const [cid, list] of Object.entries(plan.chainsById || {})) {
    const s = one(list);
    if (s) { out['out-chain-' + cid] = s; out['base-chain-' + cid] = s; }
  }
  if (one(plan.chain)) { out['out-chain'] = one(plan.chain); out['base-chain'] = one(plan.chain); }
  return out;
}

/* ----------------------------------- groups ----------------------------------- */
/**
 * How a group's health check asks: the page every ping here asks, all members
 * at once, every 10 s — a member that stops answering is out of the rotation
 * within seconds, and one that answers again is back as fast (one tiny request
 * per member each time). A group the links make (multiWan.js) asks for longer
 * (`_group.probeEvery`, in seconds): each probe is a whole handshake on a link
 * that may be a capped mobile one — multiWan.js PROBE_EVERY_S has the bytes.
 * The core has one observatory for the whole config, so the longest interval
 * a group asks for is everyone's.
 */
const GROUP_PROBE = { url: 'http://cp.cloudflare.com/', seconds: 10 };

/**
 * The intervals Settings offers for the health check (plan 06 O8, the owner's
 * OQ-28, D-045): the default stays 10 s here and 30 s on Android, and the
 * config with the default is byte for byte what it was. Anything else stored
 * (a hand-edited store, a value from a newer version) is the default.
 */
const GROUP_PROBE_CHOICES = [10, 30, 60];
function groupProbeSeconds(v) {
  const n = Number(v);
  return GROUP_PROBE_CHOICES.includes(n) ? n : GROUP_PROBE.seconds;
}

/**
 * Groups (groups.js): every outbound a group record became — a `loopback`
 * marked `_group`, tagged T wherever the plan put it (the selection, a rule's
 * target, a base, a chain's hop) — expanded into what the core runs:
 *  - its members `T~gm<i>`, each dialling through T's own dialerProxy when the
 *    group rides one (a chain's later hop, a base) — the loopback itself dials
 *    nothing; a JSON member's helpers are `T~gh<i>~<tag>`, outside the
 *    balancer's prefix;
 *  - T itself: `{ protocol: 'loopback', settings: { inboundTag: 'T~in' } }` —
 *    what is routed to T comes back in on T~in;
 *  - the balancer `T~bal` over the `T~gm` prefix, its fallback the first
 *    member: Xray's roundRobin and random leave out a member the health check
 *    found dead only when a fallback is set (app/router/balancing.go);
 *  - the rule T~in → T~bal, which the caller puts FIRST in routing: what
 *    loops back must meet its balancer before any other rule — a hop to a
 *    bridge in Iran, say, before `geoip:ir → direct`;
 *  - one observatory over every group's members, at the longest interval a
 *    group asks for (GROUP_PROBE: 10 s, a multi-internet group's longer).
 * Runs before every pass that reads the outbounds (pinEntryHosts,
 * applyFragments, bindDirectDials …) so the members get them all.
 * `map`: each group in the config — its tag, its id and name, its strategy,
 * and who `T~gm<i>` is ({ id, name, address, port } of the server dialled; a
 * chain variant by the group member it takes) — for the live meter.
 * `map` also says which members the app could test on their own: `direct`
 * false for a group dialled through a hop and for a chain variant.
 * `skip`: the member keys (groupMemberKey) the app has set aside — left out,
 * unless that would leave the group empty.
 * `probeSeconds`: the user's interval (Settings, `groupProbeSeconds`; one of
 * GROUP_PROBE_CHOICES, else 10 s); a multi-internet group's own longer one
 * still wins.
 * → { outbounds, rules, balancers, observatory | null, map }
 */
function expandGroups(outbounds, skip, probeSeconds) {
  const skipped = new Set(Array.isArray(skip) ? skip : []);
  const out = [];
  const rules = [];
  const balancers = [];
  const subjects = [];
  const map = [];
  let every = groupProbeSeconds(probeSeconds);
  const who = (m) => {
    const recs = Array.isArray(m.label) && m.label.length ? m.label : [m];
    const r = recs[0] || {};
    return { id: r.id || '', name: recs.map(x => (x && x.name) || '').filter(Boolean).join(' + '), address: r.address || '', port: r.port || 0 };
  };
  const queue = (outbounds || []).slice();
  while (queue.length) {
    const o = queue.shift();
    const g = o && o.protocol === 'loopback' && o._group;
    if (!g || typeof g !== 'object') { out.push(o); continue; }
    const T = o.tag;
    const so = o.streamSettings && o.streamSettings.sockopt;
    const via = so && so.dialerProxy ? String(so.dialerProxy) : '';
    out.push({ tag: T, protocol: 'loopback', settings: { inboundTag: T + '~in' } });
    const all = (Array.isArray(g.members) ? g.members : []).filter(m => m && (m.outbound || Array.isArray(m.chain)));
    const kept = skipped.size ? all.filter(m => !skipped.has(groupMemberKey(g.id, who(m)))) : all;
    const members = kept.length ? kept : all;
    members.forEach((m, i) => {
      const tag = `${T}~gm${i}`;
      // a chain variant (groupOfChains): its exit is the member, its hops `T~gh<i>-h<j>`
      if (Array.isArray(m.chain)) { out.push(...buildChainOutbounds(m.chain, tag, via || null, `${T}~gh${i}`)); return; }
      if (via) { out.push(behind(m, tag, via)); return; }
      const ob = cloneOut(m.outbound, tag, m);
      out.push(ob, ...helpersFor(m, ob, `${T}~gh${i}`));
    });
    if (!members.length) continue;
    // The fallback (a WARP, say): `T~fb`, outside the members' prefix — never
    // probed, never picked while a member answers; taken when none does. Not
    // for a group of chain variants (each would need its own chain).
    const fb = g.fallback && g.fallback.outbound && !members.some(m => Array.isArray(m.chain)) ? g.fallback : null;
    if (fb) {
      const tag = `${T}~fb`;
      if (via) out.push(behind(fb, tag, via));
      else { const ob = cloneOut(fb.outbound, tag, fb); out.push(ob, ...helpersFor(fb, ob, `${T}~fh`)); }
    }
    balancers.push({
      tag: T + '~bal', selector: [T + '~gm'],
      strategy: { type: GROUP_STRATEGIES.includes(g.strategy) ? g.strategy : 'roundRobin' },
      fallbackTag: fb ? T + '~fb' : T + '~gm0'
    });
    rules.push({ type: 'field', inboundTag: [T + '~in'], balancerTag: T + '~bal' });
    subjects.push(T + '~gm');
    const asks = Number(g.probeEvery);
    if (Number.isInteger(asks) && asks > every) every = asks;
    map.push({ tag: T, groupId: g.id || '', name: g.name || '', strategy: GROUP_STRATEGIES.includes(g.strategy) ? g.strategy : 'roundRobin', direct: !via,
      fallback: fb ? { id: fb.id || '', name: fb.name || '' } : null,
      members: members.map(m => Object.assign(who(m), { direct: !via && !Array.isArray(m.chain) })) });
  }
  const observatory = subjects.length
    ? { subjectSelector: subjects, probeUrl: GROUP_PROBE.url, probeInterval: every + 's', enableConcurrency: true }
    : null;
  return { outbounds: out, rules, balancers, observatory, map };
}

/**
 * The core's control API (HandlerService) when a group runs and the connect
 * gave it a port: what groupLive.js reaches to take a dead member out of the
 * running core, and to put it back, without a restart. Loopback only.
 */
function groupApi(grp, s) {
  if (!grp || !grp.observatory || !s || !s.apiCtlPort) return {};
  return { api: { tag: 'api', listen: `127.0.0.1:${s.apiCtlPort}`, services: ['HandlerService'] } };
}

/** A group member as the app names it to set it aside: its group, the server dialled and the address it dials. */
function groupMemberKey(groupId, m) {
  return [groupId || '', (m && m.id) || '', (m && m.address) || '', (m && m.port) || 0].join('|');
}

/* --------------------------------- the chain relay --------------------------------- */
/**
 * A TCP dial through a hop rides a real loopback socket: a SOCKS inbound
 * `chain-relay` on 127.0.0.1:<s.chainRelayPort>, one account per hop (named
 * after it), routed by that account to the hop — the dial's dialerProxy names
 * `chain-relay~<hop>`, a SOCKS outbound to that inbound.
 *
 * Straight through the hop (dialerProxy), the end of a response the far side
 * closed was lost — on Xray 26.3.27 and 26.10.21 and Xray-PattN 26.10.22
 * alike, group or not (scripts/probe-chain-tail.js, 2026-10-26): a hop whose transport ends
 * with an error instead of EOF — WebSocket's close frame always does — has
 * the core interrupt the in-memory pipe to the next hop
 * (app/proxyman/outbound/handler.go), and an interrupted pipe drops whatever
 * that hop had not read yet (transport/pipe/impl.go). On a 4-core Linux
 * runner, 1–4 % of small pages and half the 256 KB ones through a ws hop came
 * back cut short, many with nothing at all; through the relay the bytes are
 * in the kernel before the hop's error, and none of 2,400 was. A group's
 * loopback on an official core before 26.4.25 copies through a pipe of its own
 * (XTLS/Xray-core#6005 made it hand the link on) and loses the same way, the
 * relay or not: 26.3.27 cut every 256 KB page short through [H → group].
 *
 * Only a dial that carries everything in its TCP stream (vless, vmess, trojan,
 * http over a TCP transport — and a LAN user's safe-search redirect, a freedom
 * `lu-ss-*` whose rules give it TCP 443 alone: lanUsers/xray.js) through a
 * proxy hop. A WireGuard or a UDP
 * transport dialling the hop, a Shadowsocks or SOCKS exit (their UDP is UDP)
 * and a hop that is a freedom (a fragment or interface dialer), a loopback or
 * a WireGuard keep their dialerProxy. The accounts' level has no user
 * counters: a LAN user may be called `proxy-h0` too (lanUsers/meter.js reads
 * the core's user counters by name). Runs last, so no pass binds, pins or
 * fragments the relay's own dial. No port (a test config, an older caller):
 * nothing changes.
 *
 * A hop whose hello is cut behind another hop (helloCut.js, with the cut on
 * only) dials a `dpi-*` freedom that dials the hop in front
 * (applyFragments' `_cutBehind`). The freedom is that hop's own dial with the
 * hello cut, nothing else: so it is the DIALER that moves onto the relay, to
 * the hop in front, when everything dialling through it carries TCP alone —
 * the hop's bytes then take the same loopback socket they would without the
 * cut. Without the cut no dpi dialer has a dialerProxy, and nothing here
 * changes.
 */
const RELAY_IN = 'chain-relay';
const RELAY_DIALS = new Set(['vless', 'vmess', 'trojan', 'http']);
const TCP_NETWORKS = new Set(['raw', 'tcp', 'ws', 'websocket', 'httpupgrade', 'grpc', 'gun', 'h2', 'http', 'xhttp', 'splithttp']);
const RELAY_LEVEL = 1;   // not in the policy's levels: the core's defaults, no user counters

/** Does this outbound carry everything it is given inside one TCP stream? */
function dialsTcpOnly(o) {
  if (o && o.protocol === 'freedom' && String(o.tag || '').indexOf('lu-ss-') === 0 && o.settings && o.settings.redirect) return true;
  if (!o || !RELAY_DIALS.has(o.protocol)) return false;
  const ss = o.streamSettings || {};
  const network = String(ss.network || 'raw').toLowerCase();
  if (!TCP_NETWORKS.has(network)) return false;
  // XHTTP over HTTP/3 is QUIC
  const alpn = [].concat((ss.tlsSettings && ss.tlsSettings.alpn) || [], (ss.realitySettings && ss.realitySettings.alpn) || []);
  return !((network === 'xhttp' || network === 'splithttp') && alpn.some(a => String(a).toLowerCase() === 'h3'));
}

function relayHopDials(config, port) {
  port = parseInt(port, 10);
  if (!config || !Array.isArray(config.outbounds) || !Number.isInteger(port) || port < 1 || port > 65535) return config;
  // a port the config already listens on (a caller's mistake) would stop the core starting: no relay then
  const taken = new Set((config.inbounds || []).map(i => parseInt(i && i.port, 10)));
  for (const at of [config.metrics && config.metrics.listen, config.api && config.api.listen]) {
    const m = /:(\d+)$/.exec(String(at || ''));
    if (m) taken.add(Number(m[1]));
  }
  if (taken.has(port)) return config;
  const byTag = new Map(config.outbounds.filter(Boolean).map(o => [o.tag, o]));
  const hops = [];
  const viaOf = (o) => (o && o.streamSettings && o.streamSettings.sockopt && o.streamSettings.sockopt.dialerProxy) || '';
  const proxyHop = (hop) => !!hop && hop.protocol !== 'wireguard' && PROXY_OUT.has(hop.protocol);
  const relay = (o, hop) => {
    if (!hops.includes(hop.tag)) hops.push(hop.tag);
    o.streamSettings.sockopt = Object.assign({}, o.streamSettings.sockopt, { dialerProxy: `${RELAY_IN}~${hop.tag}` });
  };
  // a cut hop's dialer between it and the hop in front (see above): the dialer → are all its dials TCP only?
  const cutDialer = (d) => !!d && d.protocol === 'freedom' && /^dpi-/.test(String(d.tag || '')) && proxyHop(byTag.get(viaOf(d)));
  const cutDialers = new Map();
  for (const o of config.outbounds) {
    const hop = viaOf(o) ? byTag.get(viaOf(o)) : null;
    if (!hop) continue;
    if (cutDialer(hop)) { cutDialers.set(hop, (cutDialers.has(hop) ? cutDialers.get(hop) : true) && dialsTcpOnly(o)); continue; }
    if (!proxyHop(hop) || !dialsTcpOnly(o)) continue;
    relay(o, hop);
  }
  for (const [d, tcp] of cutDialers) if (tcp) relay(d, byTag.get(viaOf(d)));
  if (!hops.length) return config;
  const pass = RELAY_IN;   // loopback only, and the app's own SOCKS port asks for none
  for (const h of hops) {
    config.outbounds.push({ tag: `${RELAY_IN}~${h}`, protocol: 'socks', settings: { servers: [{ address: '127.0.0.1', port, users: [{ user: h, pass }] }] } });
  }
  (config.inbounds || (config.inbounds = [])).push({
    tag: RELAY_IN, listen: '127.0.0.1', port, protocol: 'socks',
    settings: { auth: 'password', accounts: hops.map(h => ({ user: h, pass })), udp: false, userLevel: RELAY_LEVEL }
  });
  // first of all: what the relay hands over goes to its hop, whatever it is addressed to
  const routing = config.routing || (config.routing = {});
  routing.rules = [...hops.map(h => ({ type: 'field', inboundTag: [RELAY_IN], user: [h], outboundTag: h })), ...(routing.rules || [])];
  return config;
}

/**
 * The config, with the running groups (expandGroups' map) beside it — never
 * written to disk: not enumerable. And `multiWanSplit`: the outbounds that
 * upload on one internet and download on another ([{ tag, up, down }], or
 * null; multiWan.finishSplit) — what multiWan.linkUsage counts them by.
 */
function withGroupTags(config, grp, mwSplit) {
  Object.defineProperty(config, 'groupTags', { value: grp && grp.map && grp.map.length ? grp.map : null, enumerable: false });
  Object.defineProperty(config, 'multiWanSplit', { value: mwSplit && mwSplit.length ? mwSplit : null, enumerable: false });
  return config;
}

/** A routing object with the groups' balancers, when there are any. */
function withBalancers(routing, grp) {
  return grp && grp.balancers.length ? Object.assign(routing, { balancers: grp.balancers }) : routing;
}

/** The app's own local inbounds: SOCKS and HTTP on the ports from Settings (what the system proxy and TUN reach). */
function localInbounds(s, listen, sniffing) {
  return [
    { tag: 'socks-in', port: s.socksPort, listen, protocol: 'socks', settings: { auth: 'noauth', udp: true }, sniffing },
    { tag: 'http-in', port: s.httpPort, listen, protocol: 'http', settings: {}, sniffing }
  ];
}

const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Is config outbound `o` the record's outbound `stored` (stored without its tag; key order aside)? */
function sameOutbound(o, stored) {
  if (!isPlainObj(o) || !isPlainObj(stored)) return false;
  const canon = (v) => (Array.isArray(v) ? v.map(canon)
    : (isPlainObj(v) ? Object.keys(v).sort().reduce((x, k) => { x[k] = canon(v[k]); return x; }, {}) : v));
  const c = Object.assign({}, o);
  delete c.tag;
  return JSON.stringify(canon(c)) === JSON.stringify(canon(stored));
}

/** A JSON server set to run exactly as written (jsonMode 'raw'). */
function isRawJson(server) {
  return !!server && server.source === 'json' && server.jsonMode === 'raw' && isPlainObj(server.json);
}

/**
 * The tags a running config's outbounds dial THROUGH (sockopt.dialerProxy): a
 * raw config's fragment dialer, the hops of its own chain. Their bytes are the
 * ones the outbound dialling through them already counted — the traffic meter
 * leaves them out (stats.js), as it does `<tag>~<helper>` in the full form.
 */
function dialerTagsOf(config) {
  const out = new Set();
  for (const o of (config && Array.isArray(config.outbounds) ? config.outbounds : [])) {
    const via = o && o.streamSettings && o.streamSettings.sockopt && o.streamSettings.sockopt.dialerProxy;
    if (typeof via === 'string' && via) out.add(via);
  }
  return out;
}

/**
 * Does raw mode run for this server on this connect? A raw JSON server, in
 * proxy mode on the desktop only. Under TUN — and always on the router
 * (`opts.openwrt`) — names resolve only through the app's own DNS: the port-53
 * answer a router's LAN lives on, the entry names answered from the config
 * (pinEntryHosts) so the core never asks the OS resolver that is the tunnel
 * itself. A raw config carries neither, so there its full form runs.
 */
function rawApplies(server, settings, opts) {
  return isRawJson(server) && !(settings && settings.tunMode) && !(opts && opts.openwrt);
}

/**
 * The raw JSON server a plan runs as written — a single-server connect where
 * rawApplies; null for every other plan (a raw server in a chain, advanced
 * routing or the pool, under TUN or on the router is used in its full form:
 * buildConfig).
 */
function rawServerOf(planArg, settings, opts) {
  const plan = normalizePlan(planArg);
  return plan.mode === 'single' && rawApplies(plan.server, settings, opts) ? plan.server : null;
}

/**
 * What a connect says about raw mode, once: [{ line, level }]. A single raw
 * server runs as written — or, under TUN and on the router, in its full form;
 * one in any other plan is used in its full form.
 */
function rawModeNotes(planArg, settings, opts) {
  const plan = normalizePlan(planArg);
  const raw = rawServerOf(plan, settings, opts);
  if (raw) return [{ line: `Running "${raw.name}" exactly as written (raw JSON) — the app's DNS management, leak guard and routing mode do not apply`, level: 'info' }];
  if (plan.mode === 'single' && isRawJson(plan.server)) {
    return [{ line: `"${plan.server.name}" is set to run raw — under TUN (and on the router) its full form runs, so the app's DNS and tunnel rules apply`, level: 'warn' }];
  }
  const seen = new Set();
  const out = [];
  for (const s of planServers(plan)) {
    if (!isRawJson(s) || seen.has(s.id || s)) continue;
    seen.add(s.id || s);
    out.push({ line: `"${s.name}" is set to run raw, but a chain/routing target uses its full form`, level: 'warn' });
  }
  return out;
}

/**
 * Raw mode: a JSON server's own config, run exactly as written — its routing,
 * DNS, balancers, observatory, policy and fakedns — with only what the app
 * needs to reach it and to read it:
 *  - its `inbounds` are the app's own (localInbounds, as buildConfig makes
 *    them for these settings), so the system proxy and TUN reach it — with
 *    `fakedns` sniffed when the config keeps a fake-IP pool;
 *  - `log.loglevel` from Settings;
 *  - the traffic meter's metrics listener and the counters it reads;
 *  - under TUN (`directInterface`) every outbound that dials itself bound to
 *    the NIC (bindDirectDials) — a `direct` dial would otherwise re-enter the
 *    tunnel it is meant to go around;
 *  - what the cores refuse or trip over, written as full mode writes it: a
 *    `proxySettings` hop as the dialerProxy it was migrated to
 *    (proxySettingsToDialer); `allowInsecure` never — the certificate pin
 *    learnt for the record's server on its main outbound instead
 *    (applyCertPin); a WireGuard endpoint name as the address the connect
 *    resolved (applyWgEndpointIps — a failed lookup panics the handler).
 * The app's DNS plan, leak-guard rules and routing mode are not applied.
 * Never changes the record. (xrayManager still writes the result for the
 * core's version — coreCompat.adaptForCore — as it does every config.)
 */
function buildRawConfig(server, settings) {
  const s = Object.assign({}, SETTINGS_DEFAULTS, settings || {});
  const cfg = JSON.parse(JSON.stringify((server && server.json) || {}));
  const listen = s.allowLan ? '0.0.0.0' : '127.0.0.1';
  let sniffing = s.enableSniffing
    ? { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: false, ipsExcluded: sniffExcludedIps(PRIVATE_IPS) }
    : { enabled: false };
  if (cfg.fakedns) sniffing = { enabled: true, destOverride: [...(sniffing.destOverride || []), 'fakedns'], routeOnly: false };
  cfg.log = Object.assign({}, isPlainObj(cfg.log) ? cfg.log : {}, { loglevel: s.logLevel });
  cfg.inbounds = localInbounds(s, listen, sniffing);
  cfg.metrics = { tag: 'metrics', listen: `127.0.0.1:${s.apiPort}` };
  cfg.stats = {};
  const policy = isPlainObj(cfg.policy) ? cfg.policy : {};
  policy.system = Object.assign({}, isPlainObj(policy.system) ? policy.system : {},
    { statsInboundUplink: true, statsInboundDownlink: true, statsOutboundUplink: true, statsOutboundDownlink: true });
  cfg.policy = policy;
  if (Array.isArray(cfg.outbounds)) {
    const outs = cfg.outbounds.filter(isPlainObj);
    // the record's main outbound, found before anything is changed: the
    // certificate pin learnt for its server is that outbound's alone
    const main = outs.find(o => sameOutbound(o, server && server.outbound));
    for (const o of outs) {
      proxySettingsToDialer(o);
      applyCertPin(o, o === main ? server : null);
      applyWgEndpointIps(o, s.wgEndpointIps);
    }
    bindDirectDials(outs, s.directInterface);
  }
  applyDirectPorts(cfg, s);   // see buildConfig
  return cfg;
}

/**
 * Build a "proxy pool" config: a single xray instance exposing MANY local
 * inbounds, each on its own SOCKS (and optional HTTP) port, each routed to its
 * own config/chain. This is what powers "run one exit on 60001, another on
 * 60002, …" — several proxies live at once.
 *
 * plan = {
 *   mode: 'pool',
 *   entries: [{ id, name, target, socksPort, httpPort }],  // target: serverId | 'chain:<id>'
 *   primary,                                                // target for the standard ports (system proxy / TUN)
 *   serversById, chainsById, chain
 * }
 *
 * The standard SOCKS/HTTP ports (settings.socksPort/httpPort) are ALSO opened and
 * routed to `primary`, so the system proxy, TUN and the IP check keep working
 * exactly as in single-config mode; the per-entry ports are extra exits on top.
 */
function buildPoolConfig(plan, s, listen, sniffing) {
  const reg = makeRegistry(plan, s.muxServerIds);
  const inbounds = [];
  // The metrics listener binds apiPort itself, outside the inbound list: reserve
  // it up front so a pool entry cannot take it (xray refuses to start on a
  // duplicate bind).
  const usedPorts = new Set([parseInt(s.apiPort, 10)]);

  const rules = [];

  const addInbound = (tag, port, proto) => {
    port = parseInt(port, 10);
    if (!port || port < 1 || port > 65535 || usedPorts.has(port)) return false;
    usedPorts.add(port);
    if (proto === 'http') {
      inbounds.push({ tag, port, listen, protocol: 'http', settings: {}, sniffing });
    } else {
      inbounds.push({ tag, port, listen, protocol: 'socks', settings: { auth: 'noauth', udp: true }, sniffing });
    }
    return true;
  };

  const perInboundRules = [];

  // 1) standard ports -> primary exit (system proxy / TUN / IP check use these)
  const primaryTag = reg.tagFor(plan.primary);
  const stdTags = [];
  if (addInbound('socks-in', s.socksPort, 'socks')) stdTags.push('socks-in');
  if (addInbound('http-in', s.httpPort, 'http')) stdTags.push('http-in');
  if (stdTags.length) perInboundRules.push({ type: 'field', inboundTag: stdTags, outboundTag: primaryTag });

  // 2) one inbound (socks + optional http) per pool entry -> its own exit
  for (const e of plan.entries || []) {
    if (!e) continue;
    const tag = reg.tagFor(e.target);
    const inTags = [];
    if (addInbound('ps-' + e.id, e.socksPort, 'socks')) inTags.push('ps-' + e.id);
    if (e.httpPort && addInbound('ph-' + e.id, e.httpPort, 'http')) inTags.push('ph-' + e.id);
    if (inTags.length) perInboundRules.push({ type: 'field', inboundTag: inTags, outboundTag: tag });
  }

  reg.add(freedom(s));
  reg.add(Object.assign({}, BLACKHOLE));
  const dnsPlan = buildDnsPlan(dnsSettingsFor(s, plan),
    { geoAssets: s.geoAssets !== false, exitTag: primaryTag, dropUdpDirect: dropsUdpDirect(s) });
  if (dnsPlan.hijackOutbound) reg.add(dnsPlan.hijackOutbound);
  // LAN users — see buildConfig (a target an entry already dials shares its outbound)
  const lu = lanUsers.applies(s) ? lanUsers.lanUsersOutbounds(s.lanUsers, lanUsersCtx(s, plan, primaryTag, reg.outs)) : null;
  if (lu) lu.outbounds.forEach(o => reg.add(o));
  // …and the per-app configs — see buildConfig
  const pa = appTargets.applies(s) ? appTargets.appRouteOutbounds(s.appRoutes, appRoutesCtx(s, plan, primaryTag, reg.outs, lu)) : null;
  if (pa) pa.outbounds.forEach(o => reg.add(o));
  // multi-internet, then groups — see buildConfig
  const mw = multiWanAllowed(s) && multiWanApplies(s.multiWan, s.multiWanSkip);
  const grp = expandGroups(mw ? applyMultiWan(reg.outs, s.multiWan, s.multiWanSkip, { servers: serversByTag(plan), groupSkip: s.groupSkip }) : reg.outs, s.groupSkip, s.groupProbeSeconds);
  const outs = grp.outbounds.map(sanitizeWgOutbound).map(o => applyWgEndpointIps(o, s.wgEndpointIps));
  const hosts = pinEntryHosts(outs, s.entryHostIps, s.ipv6);   // see buildConfig
  const mwSplit = mw ? finishSplit(outs) : null;
  const outbounds = applyEchOutbounds(applyFragments(outs));
  if (dropsUdpDirect(s)) echOverDoh(outbounds);
  bindDirectDials(outbounds, s.directInterface);

  // Resolver rules first (see buildConfig), then private/LAN direct, THEN
  // per-inbound routing, THEN a catch-all to the primary exit so nothing is
  // ever left unrouted.
  rules.push(...dnsPlan.rules);
  rules.push({ type: 'field', ip: PRIVATE_IPS.slice(), outboundTag: 'direct' });
  rules.push(...perInboundRules);
  rules.push({ type: 'field', port: '0-65535', outboundTag: primaryTag });
  rules.unshift(...grp.rules);   // a group's loop back meets its balancer before anything else

  // See buildConfig: no per-connection buffer cap for a chained WireGuard.
  const level0 = { statsUserUplink: true, statsUserDownlink: true };

  const config = {
    log: { loglevel: s.logLevel },
    // See buildConfig: the metrics endpoint reports every outbound tag, which is
    // what makes the traffic meter work for a pool (exits are 'out-<serverId>').
    metrics: { tag: 'metrics', listen: `127.0.0.1:${s.apiPort}` },
    stats: {},
    policy: {
      levels: { '0': level0 },
      system: { statsInboundUplink: true, statsInboundDownlink: true, statsOutboundUplink: true, statsOutboundDownlink: true }
    },
    dns: withHosts(dnsPlan.dns, hosts),
    inbounds,
    outbounds,
    // IPIfNonMatch on purpose: the pool emits no user ip rule (only the private
    // bypass), and on demand every entry's hostname connections would wait on
    // the PRIMARY's DoH — a dead primary costing the others ~8 s per new name.
    routing: withBalancers({ domainStrategy: 'IPIfNonMatch', rules }, grp),
    ...(grp.observatory ? { observatory: grp.observatory } : {}),
    ...groupApi(grp, s)
  };
  // the users' inbounds and rules — after the groups' and the DNS rules, ahead of the private bypass and the entries
  if (lu) lanUsers.applyLanUsers(config, s.lanUsers, { tags: lu.tags, ruleAt: grp.rules.length + dnsPlan.rules.length, sniffing, exitTag: primaryTag, geo: s.geoAssets !== false });
  if (pa) appTargets.applyAppRoutes(config, s.appRoutes, { tags: pa.tags, ruleAt: grp.rules.length + dnsPlan.rules.length, sniffing });
  applyDirectPorts(config, s);   // see buildConfig
  relayHopDials(config, s.chainRelayPort);   // see buildConfig
  return withGroupTags(config, grp, mwSplit);
}

/**
 * Build a *test* config used only to measure real proxy latency.
 * `target` may be a single server object OR an array of servers (a chain).
 *
 * `opts.cutHello`: the path reads names, so a test cuts the hello as the live core does (helloCut.js).
 * `opts` = { entryHostIps, ipv6 }: a mux probe (mux.js) runs inside a connect,
 * and is handed the names that connect already resolved — under TUN a
 * rebuild's held guard answers no name, so its core dials the address, as the
 * live core will (pinEntryHosts, before the dialers like there). A latency
 * test passes none, and its config is exactly as it was.
 */
function buildTestConfig(target, socksPort, opts) {
  // a group: its members and balancer, no health check — a ping is over before one would answer
  const grp = expandGroups(Array.isArray(target)
    ? buildChainOutbounds(target, 'proxy')
    : withHelpers(cloneOut(target.outbound, 'proxy', target), target));
  const proxyOutbounds = grp.outbounds;
  const hosts = opts ? pinEntryHosts(proxyOutbounds, opts.entryHostIps, opts.ipv6) : null;
  // apply TLS fragment (if the config carries one) so the test matches reality
  const outbounds = applyEchOutbounds(applyFragments(opts && opts.cutHello ? cutHellos(proxyOutbounds) : proxyOutbounds)).concat([{ tag: 'direct', protocol: 'freedom' }]);
  return {
    log: { loglevel: 'none' },
    ...(hosts ? { dns: { hosts } } : {}),
    inbounds: [{
      tag: 'socks-in',
      port: socksPort,
      listen: '127.0.0.1',
      protocol: 'socks',
      settings: { auth: 'noauth', udp: false }
    }],
    outbounds,
    // Unrouted traffic goes to the FIRST outbound — for a chain the entry hop
    // alone, so a dead exit measured green. Route the inbound to the exit.
    routing: withBalancers({ rules: [...grp.rules, { type: 'field', inboundTag: ['socks-in'], outboundTag: 'proxy' }] }, grp)
  };
}

/**
 * ONE throwaway core for MANY latency targets. Inbound i on ports[i] is routed
 * to target i by inboundTag; a target may be a server or a chain (an array).
 * "Test all" used to spawn a core per server, in sequence — sixty servers were
 * sixty process starts. Tags carry the index so a chain's hops
 * (`test-out-3-h0`) and the shared anti-DPI dialers cannot collide.
 * Same shape as buildTestConfig otherwise: no DNS plan, no interface binding
 * (a ping runs without TUN), fragments applied so the test matches reality.
 */
function buildMultiTestConfig(targets, ports, opts) {
  const inbounds = [], outbounds = [], rules = [];
  (targets || []).forEach((target, i) => {
    const inTag = `test-in-${i}`, outTag = `test-out-${i}`;
    inbounds.push({ tag: inTag, port: ports[i], listen: '127.0.0.1', protocol: 'socks', settings: { auth: 'noauth', udp: false } });
    const outs = Array.isArray(target) ? buildChainOutbounds(target, outTag) : withHelpers(cloneOut(target.outbound, outTag, target), target);
    outbounds.push(...outs);
    rules.push({ type: 'field', inboundTag: [inTag], outboundTag: outTag });
  });
  const grp = expandGroups(outbounds);   // see buildTestConfig
  return {
    log: { loglevel: 'none' },
    inbounds,
    outbounds: applyEchOutbounds(applyFragments(opts && opts.cutHello ? cutHellos(grp.outbounds) : grp.outbounds)).concat([{ tag: 'direct', protocol: 'freedom' }]),
    routing: withBalancers({ rules: [...grp.rules, ...rules] }, grp)
  };
}

function normalizeCustomRules(custom, geo) {
  if (!Array.isArray(custom)) return [];
  const out = [];
  for (const r of custom) {
    if (!r || !r.outboundTag) continue;
    // custom outbound tags only ever target proxy/direct/block here
    const rule = { type: 'field', outboundTag: r.outboundTag };
    if (r.domain) {
      let d = splitList(r.domain);
      if (geo === false) d = d.filter(v => !/^geosite:/i.test(v));
      d = normalizeDomains(d);
      if (d.length) rule.domain = d;
    }
    // An IP or port value the core cannot read refuses the whole config: left
    // out (ruleValues.js), said at connect (unreadableRuleNote). A field left
    // with none takes its rule with it — its other fields alone would match
    // more than the rule was written for.
    if (r.ip) {
      let ip = splitList(r.ip);
      if (geo === false) ip = ip.filter(v => !/^geoip:/i.test(v));
      const readable = RuleValues.usable('ip', ip);
      if (ip.length && !readable.length) continue;
      if (readable.length) rule.ip = readable;
    }
    if (r.port) {
      // as written when the core reads all of it (the config is then byte for byte as before)
      const port = String(r.port);
      if (RuleValues.unusable('port', port).length) {
        const readable = RuleValues.usable('port', port);
        if (!readable.length) continue;
        rule.port = readable.join(',');
      } else rule.port = port;
    }
    if (rule.domain || rule.ip || rule.port) out.push(rule);
  }
  return out;
}

/**
 * The IP and port values of the rules a plan's config is built from that a
 * core cannot read — buildConfig leaves them out — as one line for the
 * connect's log, or null (plan 06 O5; Android's TunnelSetup.routingNotes says
 * the same). Advanced routing's rules for an advanced plan, the custom rules
 * for a single server or a chain; a pool uses neither. Without it the rule
 * just seemed not to work.
 */
function unreadableRuleNote(plan, s) {
  const dropped = [];
  const add = (type, v) => { for (const x of RuleValues.unusable(type, v)) if (!dropped.includes(x)) dropped.push(x); };
  const mode = plan && plan.mode;
  if (mode === 'advanced') {
    for (const r of plan.rules || []) if (r && (r.type === 'ip' || r.type === 'port')) add(r.type, r.value);
  } else if (mode === 'single' || mode === 'chain') {
    for (const r of (s && s.customRules) || []) {
      if (!r || !r.outboundTag) continue;
      if (r.ip) add('ip', r.ip);
      if (r.port) add('port', String(r.port));
    }
  }
  if (!dropped.length) return null;
  return {
    line: `Routing: ${dropped.length} value(s) in your rules are not an IP or a port a core can read, and are left out: ${dropped.slice(0, 5).join(', ')}${dropped.length > 5 ? ', …' : ''} — fix them in the rule editor`,
    level: 'warn'
  };
}

/**
 * Split a rule value into tokens. Both `,` and `|` separate — the settings page
 * writes custom rules as `domain, a.com|b.com, proxy`, so a value that reaches
 * here as a raw string (headless RPC, a hand-edited store, an older save) must
 * split on `|` too. Neither character is legal inside a domain, an IP/CIDR or a
 * port range, so accepting both is a superset with no ambiguity.
 * ConfigBuilder.kt splits on the same pair.
 */
const SEPARATORS = /[|,]/;

/**
 * The inbounds' sniffing. What it reads must not take an address from a rule that
 * names it by itself (sniffRules.js), so it leaves alone the private ranges, what
 * the IP rules written into this config name, and what a split-tunnel WireGuard of
 * the plan carries. A rule not written (its target gone, a simple-mode rule under
 * an advanced plan) says nothing: it must not stop a name being read.
 *
 * `sniffRouteOnly` (a router's, service.js): the name chooses the route and the
 * address stays. A device behind a router may run its own VPN client, whose address
 * and TLS name belong to different hosts; replacing the address kills it.
 */
function sniffingFor(s, plan, ruleIps = []) {
  if (!s.enableSniffing) return { enabled: false };
  const carried = planServers(plan).filter(isSplitTunnelWg)
    .flatMap(server => server.outbound.settings.peers.flatMap(p => (p && p.allowedIPs) || []));
  return { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: !!s.sniffRouteOnly, ipsExcluded: sniffExcludedIps([...PRIVATE_IPS, ...ruleIps, ...carried]) };
}

function splitList(v) {
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  return String(v == null ? '' : v).split(SEPARATORS).map(x => x.trim()).filter(Boolean);
}

/**
 * DPI-evasion dialer: any outbound carrying a `_fragment` (TLS fragmentation)
 * and/or `_noise` (fake ClientHello / decoy packet injection) marker is made to
 * dial THROUGH a `freedom` outbound that carries the matching `fragment` and/or
 * `noises` settings. Outbounds that already dial through something (chain inner
 * hops) are left alone. Returns the outbound list with the extra freedom
 * outbounds appended; the markers are stripped.
 *
 * MASQUE dials TCP for HTTP/2 and QUIC (UDP) for HTTP/3: a fragment cuts
 * only the first, noise goes only before the second, so the one that would
 * do nothing is dropped (the parser drops it from the record too) — a record
 * left with neither dials directly.
 *
 * `_cutBehind` (helloCut.cutHellos, with the cut on only): a hop behind
 * another hop whose hello is to be cut as well. Its dialer goes BETWEEN it
 * and the hop in front — a freedom that dials through that hop — and the hop
 * now dials the dialer. One dialer per way of cutting AND per hop in front:
 * two hops behind the same hop share one, two behind different hops never
 * do (its key names the hop). relayHopDials then moves such a dialer's dial
 * onto the relay, as it would the hop's own.
 */
function applyFragments(outbounds) {
  const byKey = {};   // "frag|noise|strategy[|iface][|via:hop]" -> tag
  const extra = [];
  for (const o of outbounds) {
    if (!o || (!o._fragment && !o._noise)) continue;
    let frag = o._fragment ? String(o._fragment) : '';
    let noise = o._noise ? String(o._noise) : '';
    const behind = !!o._cutBehind;
    delete o._fragment; delete o._noise; delete o._cutBehind;
    if (o.protocol === 'masque') {
      if (masqueHttpOf(o.streamSettings && o.streamSettings.tlsSettings) === 'h2') noise = ''; else frag = '';
      if (!frag && !noise) continue;
    }
    const ss = o.streamSettings || (o.streamSettings = {});
    const sockopt = ss.sockopt || (ss.sockopt = {});
    if (sockopt.dialerProxy && !behind) continue;   // chained hop — don't override
    const via = behind ? String(sockopt.dialerProxy || '') : '';
    // A pinned outbound (pinEntryHosts) hands its dialer the strategy too: the
    // name is normally resolved before the redirect, but a dialer handed the
    // NAME asks the OS when it is AsIs — the recursion the pin is there to
    // stop. So whichever resolves first, dns.hosts answers. Its own dialer:
    // one shared with an unpinned name would send that name to xray's DNS,
    // which sits behind the very proxy being dialled.
    // A hop behind another hands its name to the hop in front, as its dial always did: a strategy of its own
    // on the dialer would resolve it through Xray's DNS, which rides the very proxy being dialled.
    const strategy = behind ? '' : (sockopt.domainStrategy || '');
    // An outbound bound to an interface (a multi-internet copy, multiWan.js)
    // leaves by that internet: its dialer is the one that opens the socket,
    // so the binding moves onto the dialer — one dialer per interface.
    const iface = sockopt.interface || '';
    // behind a hop, one that dials TCP only gets a dialer of its own, which the chain relay can take (relayHopDials):
    // shared with a sibling that may use QUIC, the dialer would stay off the relay and the ws-hop tail loss come back
    const key = frag + '|' + noise + '|' + strategy + (iface ? '|' + iface : '') + (via ? '|via:' + via + (dialsTcpOnly(o) ? '|tcp' : '|any') : '');
    let tag = byKey[key];
    if (!tag) {
      tag = 'dpi-' + (Object.keys(byKey).length + 1);
      byKey[key] = tag;
      extra.push(makeFragmentOutbound(tag, frag, noise, strategy, iface, via));
    }
    if (iface) delete sockopt.interface;
    sockopt.dialerProxy = tag;
  }
  return extra.length ? outbounds.concat(extra) : outbounds;
}

/**
 * Under TUN the OS default route IS the tunnel, so a dial Xray makes itself —
 * `direct` to a public address, the `dpi-*` dialers, a single proxy, the first
 * hop of a chain, a WireGuard endpoint — re-enters the TUN and loops back into
 * the SOCKS inbound (phase-2 review H1: why bypass-ir / bypass-cn / `direct`
 * routing never worked under TUN). `sockopt.interface` binds the socket to
 * the physical NIC instead (Windows IP_UNICAST_IF, macOS IP_BOUND_IF, Linux
 * SO_BINDTODEVICE); measured on this machine: a bound freedom dial left with
 * the ISP's public IP while the default route was the TUN.
 *
 * "Dials itself" = protocol not dns/blackhole AND no `sockopt.dialerProxy`:
 * a hop behind another hop dials through it, and binding it would be wrong.
 * Runs after applyFragments so the dpi dialers exist. `name` comes from
 * main.js (`settings.directInterface`, read from the OS before the tunnel is
 * up, only under tunMode); anything but a non-blank string leaves every
 * outbound exactly as it was, which the golden tests pin. Not applied to
 * buildTestConfig — a ping runs without TUN.
 *
 * One already bound to an interface keeps it: a multi-internet copy (and
 * its dpi dialer) leaves by its own internet (multiWan.js), a raw config
 * that names one by the one it names — both a physical NIC, never the tunnel.
 */
function bindDirectDials(outbounds, name) {
  if (typeof name !== 'string' || !name.trim()) return outbounds;
  for (const o of outbounds) {
    if (!o || o.protocol === 'dns' || o.protocol === 'blackhole') continue;
    const ss = o.streamSettings || (o.streamSettings = {});
    if (ss.sockopt && (ss.sockopt.dialerProxy || ss.sockopt.interface)) continue;
    ss.sockopt = Object.assign({}, ss.sockopt, { interface: name });
  }
  // An ECH config fetched from DNS is fetched by the core itself, with its own
  // socket options (echSockopt), for a hop behind another hop as much as for
  // the first: bound to the NIC like any direct dial, or the query enters the
  // tunnel that cannot come up without its answer. One dialled through an
  // ECH outbound (applyEchOutbounds) is that outbound's dial, bound above.
  for (const tls of echQueryTls(outbounds)) {
    if (tls.echSockopt && tls.echSockopt.dialerProxy) continue;
    tls.echSockopt = Object.assign({}, tls.echSockopt, { interface: name });
  }
  return outbounds;
}

function makeFragmentOutbound(tag, fragStr, noiseStr, strategy, iface, via) {
  const settings = { domainStrategy: strategy || 'AsIs' };
  if (fragStr) {
    const p = String(fragStr).split(',').map(s => s.trim());
    // xray rejects LengthMin=0, so clamp length min to >=1; keep packets/interval sane.
    settings.fragment = {
      packets: (p[0] && p[0].length) ? p[0] : 'tlshello',
      length: fragRange(p[1], '100-200', 1),
      interval: fragRange(p[2], '10-20', 0)
    };
  }
  const noises = noiseStr ? parseNoises(noiseStr) : [];
  if (noises.length) settings.noises = noises;
  const o = { tag, protocol: 'freedom', settings };
  // the interface the outbound dialling through it was bound to (applyFragments)
  if (iface) o.streamSettings = { sockopt: { interface: iface } };
  // the hop in front of the outbound dialling through it (a hop behind a hop, `_cutBehind`)
  if (via) o.streamSettings = { sockopt: Object.assign({}, o.streamSettings && o.streamSettings.sockopt, { dialerProxy: via }) };
  return o;
}

// Named presets (also accepted from the link's &noise= value).
const NOISE_PRESETS = {
  random: 'rand:50-100:0',
  // fake ClientHello: a ~handshake-sized decoy record, then jittered filler
  faketls: 'rand:100-200:0;rand:40-80:10-20',
  fakehello: 'rand:100-200:0;rand:40-80:10-20'
};

/**
 * Parse a noise spec into xray `noises` objects.
 * Spec: entries separated by `;`, each `type:packet:delay`.
 *   type   = rand | str | base64 | hex
 *   packet = length/length-range (rand/hex) | literal (str) | base64 (base64)
 *   delay  = ms number or range (optional, default "0")
 * A bare preset keyword (random/faketls/fakehello) is expanded first.
 */
function parseNoises(spec) {
  let s = String(spec == null ? '' : spec).trim();
  if (!s) return [];
  if (NOISE_PRESETS[s.toLowerCase()]) s = NOISE_PRESETS[s.toLowerCase()];
  const out = [];
  for (const entry of s.split(';')) {
    const e = entry.trim();
    if (!e) continue;
    const parts = e.split(':');
    const type = (parts[0] || '').trim().toLowerCase();
    const packet = (parts[1] || '').trim();
    const delay = (parts[2] || '0').trim() || '0';
    if (!['rand', 'str', 'base64', 'hex'].includes(type) || !packet) continue;
    out.push({ type, packet, delay });
  }
  return out;
}

// Normalize a "min-max" (or single) numeric range; clamp min to `floor`.
function fragRange(v, def, floor) {
  if (!v) return def;
  const parts = String(v).split('-').map(x => parseInt(x, 10));
  let min = parts[0];
  if (!Number.isFinite(min)) return def;
  let max = (parts.length > 1 && Number.isFinite(parts[1])) ? parts[1] : min;
  if (min < floor) min = floor;
  if (max < min) max = min;
  return min + '-' + max;
}

module.exports = { unreadableRuleNote, pinnedEntryIps, isSplitTunnelWg, targetServer, dialledRecords, applyEchOutbounds, expandGroups, groupMemberKey, GROUP_PROBE_CHOICES, groupProbeSeconds, relayHopDials, buildConfig, buildPoolConfig, buildTestConfig, buildMultiTestConfig, buildRoutingRules, buildChainOutbounds, resolverBypassIps, resolverBypassIpsOf, echResolverIpsOf, echQueryOf, wgResolvers, wgEndpointHosts, wgResolverAddresses, entryHosts, withHosts, serverAddressOf, buildRawConfig, rawServerOf, rawModeNotes, entryAddressesOf, isRawJson, rawApplies, dialerTagsOf };
