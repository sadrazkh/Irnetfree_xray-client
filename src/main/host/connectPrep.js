'use strict';
/**
 * What a connect works out before it builds a config, for both hosts (plan 01
 * Part B step 4): the plan for the id the user picked (buildPlan — the routing
 * profile, the chains, the groups, the pool), the certificate pins of the
 * servers it dials directly, the addresses of the names it dials (WireGuard
 * endpoints, entry servers) and the machine's LAN address. main.js and
 * service.js each carried these, the same line for line apart from wrapping,
 * one comment and a test seam; main.js's text is the one kept.
 *
 *   createConnectPrep({ store, view, send, resolveHost, RAW_OPTS, live })
 *
 *   store        () => the host's Store, read at each call
 *   view         the host's store view (host/storeView.js): getGroups,
 *                getChains, getPool, getRoutingProfiles
 *   send         (channel, payload) for a log line
 *   resolveHost  trustedDns.resolveHost — the service's test seam hands its own
 *   RAW_OPTS     configBuilder.rawApplies's options: { openwrt }
 *   live         getters over the host's own state: pathCut (the way out cuts
 *                TLS hellos: no pin learned or dropped), pinWatch (certPin.js
 *                PinWatch), lastWgEndpointIps and lastEntryHostIps (the last
 *                connect's answers, for a recovery where nothing resolves)
 *
 * Not here, on purpose: muxFor and recheckLiveMux. The router runs a sing-box
 * config on Xray and probes one server at a time (tests/connectPath.test.js
 * pins the two copies and that difference), and recheckLiveMux writes the
 * host's liveMux — both wait for the live state of step 6.
 */
const os = require('os');
const { entryAddressesOf, rawApplies, wgEndpointHosts, entryHosts } = require('../configBuilder');
const { groupRecordsById, isGroupRecord } = require('../groups');
const { isAdvancedSelection, profileIdOf, resolveProcessRules, resolveBaseTargets, advancedTargets } = require('../routingProfiles');
const { fetchLeafPin, pinTargets, directServers, staleCertPins, recheckDue } = require('../certPin');
const { isOwnTunInterface } = require('../tunManager');

const TUN_LOCAL_IP = '10.255.0.2';   // our own TUN adapter address — never a LAN IP

function createConnectPrep(ctx) {
  const { live, RAW_OPTS } = ctx;
  const { getGroups, getChains, getPool, getRoutingProfiles } = ctx.view;
  const send = (channel, payload) => ctx.send(channel, payload);
  const resolveHost = (host, opts) => ctx.resolveHost(host, opts);
  // the host's Store, looked up at each call
  const store = {
    get: (key, def) => ctx.store().get(key, def),
    set: (key, value) => ctx.store().set(key, value)
  };

  /**
   * The connection plan for a target id: { plan, label, entryAddrs }.
   * `entryAddrs` are the addresses the machine dials *directly* (must be bypassed
   * under TUN so the tunnel doesn't loop on itself). A server's own are
   * configBuilder.entryAddressesOf: a link server's address, a JSON server's
   * entry outbounds (the hop of its own chain, not the exit behind it). No side
   * effects.
   */
  function buildPlan(serverId, settings) {
    const servers = store.get('servers', []);
    const serversById = {};
    for (const s of servers) serversById[s.id] = s;
    // a group is a record beside the servers (groups.groupRecord), so its id is a
    // target, a base, a chain member and a selection like a server's
    Object.assign(serversById, groupRecordsById(getGroups(), Object.assign({}, serversById)));
    const byId = (id) => servers.find(s => s.id === id) || (isGroupRecord(serversById[id]) ? serversById[id] : null);

    // Named chains (first-class "configs"). Legacy single global chain (store.chain)
    // is kept only as a fallback for old routing rules that target 'chain'.
    const chains = getChains();
    const chainById = {};
    for (const c of chains) chainById[c.id] = c;
    const membersOf = (c) => (c && Array.isArray(c.members) ? c.members.map(id => serversById[id]).filter(Boolean) : []);
    const chainsById = {};
    for (const c of chains) chainsById[c.id] = membersOf(c);
    const legacyIds = store.get('chain', []) || [];
    const legacyChain = legacyIds.map(byId).filter(Boolean);
    // A chain is its members in order, or nothing: one that lost a member —
    // deleted, or replaced by a subscription update — is not a shorter chain.
    // [xhttp → corporate WireGuard] without its first hop is the WireGuard
    // dialled from the ISP, the very thing the chain was built to avoid.
    // Refused, by name, wherever this plan uses it (like the advanced default
    // that no longer exists, in configBuilder).
    const lostMember = (ids) => Array.isArray(ids) && ids.some(id => !serversById[id]);
    const brokenChain = (name) => new Error(settings.lang === 'en'
      ? `The chain “${name}” lost a server (it was removed, or replaced by a subscription update) — connecting would skip that hop. Put the server back into the chain under Chain.`
      : `زنجیرهٔ «${name}» یکی از سرورهایش را از دست داده (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — اتصال آن هاپ را دور می‌زد. در بخشِ زنجیره سرور را دوباره در زنجیره بگذار.`);
    const refuseBroken = (tg) => {
      if (tg === 'chain' && lostMember(legacyIds)) throw brokenChain(legacyChain.map(s => s.name).join(' → '));
      if (String(tg).indexOf('chain:') === 0) {
        const c = chainById[String(tg).slice('chain:'.length)];
        if (c && lostMember(c.members)) throw brokenChain(c.name || c.id);
      }
    };

    let plan, label;
    let entryAddrs = [];

    const addEntryForTarget = (tg) => {
      if (!tg || tg === 'direct' || tg === 'block') return;
      if (tg === 'chain') { if (legacyChain[0]) entryAddrs.push(...entryAddressesOf(legacyChain[0])); return; }
      if (String(tg).indexOf('chain:') === 0) {
        const m = chainsById[String(tg).slice('chain:'.length)];
        if (m && m[0]) entryAddrs.push(...entryAddressesOf(m[0]));
        return;
      }
      if (serversById[tg]) entryAddrs.push(...entryAddressesOf(serversById[tg]));
    };

    if (serverId === '__pool__') {
      const targetExists = (tg) => {
        if (String(tg).indexOf('chain:') === 0) {
          const m = chainsById[String(tg).slice('chain:'.length)];
          return !!(m && m.length >= 2);
        }
        return !!serversById[tg];
      };
      const enabled = getPool().filter(e => e.enabled && e.socksPort);
      for (const e of enabled) refuseBroken(e.target);
      const entries = enabled
        .filter(e => targetExists(e.target))
        .map(e => ({ id: e.id, name: e.name, target: e.target, socksPort: e.socksPort, httpPort: e.httpPort }));
      if (!entries.length) throw new Error(settings.lang === 'en'
        ? 'Enable at least one valid proxy in the pool (with a port and an existing target).'
        : 'حداقل یک پروکسیِ معتبر در استخر را فعال کن (با پورت و یک مقصدِ موجود).');
      const primary = entries[0].target;
      plan = { mode: 'pool', entries, primary, serversById, chainsById, chain: legacyChain };
      label = (settings.lang === 'en' ? '🧩 Proxy Pool' : '🧩 استخر پروکسی') + ` (${entries.length})`;
      for (const e of entries) addEntryForTarget(e.target);
    } else if (isAdvancedSelection(serverId)) {
      // A routing profile (routingProfiles.js): `__advanced__:<id>`, or plain
      // `__advanced__` — the first one (LuCI, old stores, old selections).
      const profiles = getRoutingProfiles();
      const pid = profileIdOf(serverId, profiles);
      const profile = pid && profiles.find(p => p.id === pid);
      if (!profile) throw new Error(settings.lang === 'en'
        ? 'This routing profile no longer exists — choose another one under Routing.'
        : 'این پروفایلِ روتینگ دیگر وجود ندارد — در بخشِ روتینگ یکی دیگر انتخاب کن.');
      // its process rules as the addresses those processes use now (effectiveSettings)
      const rules = resolveProcessRules(Array.isArray(profile.rules) ? profile.rules : [], settings.procIps);
      const def0 = profile.def || (servers[0] && servers[0].id) || 'direct';
      if (def0 === 'base' && !profile.base) throw new Error(settings.lang === 'en'
        ? 'This routing sends everything else out through its base, but it has no base — choose one under Routing.'
        : 'این روتینگ بقیهٔ ترافیک را از پایه خارج می‌کند ولی پایه‌ای ندارد — در بخشِ روتینگ یک پایه انتخاب کن.');
      // "exit at the base" is the base itself from here on (routingProfiles.resolveBaseTargets)
      const { rules: atBase, def, defVia } = resolveBaseTargets({ rules, def: def0, defVia: profile.defVia, base: profile.base });
      // leaving from a base that is gone is refused, as riding on one is (configBuilder's baseGone):
      // left out, a rule's traffic would follow the default — perhaps direct
      const baseHere = (b) => String(b).indexOf('chain:') === 0
        ? ((chainsById[String(b).slice('chain:'.length)] || []).some(x => x && x.outbound))
        : !!(serversById[b] && serversById[b].outbound);
      if (profile.base && (def0 === 'base' || rules.some(r => r && r.target === 'base')) && !baseHere(profile.base)) throw new Error(settings.lang === 'en'
        ? 'Advanced routing: the base this routing leaves from no longer exists (it was removed, or replaced by a subscription update) — choose another base under Routing.'
        : 'روتینگ ویژه: پایه‌ای که این روتینگ از آن خارج می‌شود دیگر وجود ندارد (حذف شده، یا با به‌روزرسانیِ اشتراک عوض شده) — در بخش روتینگ پایهٔ دیگری انتخاب کن.');
      plan = { mode: 'advanced', profileId: profile.id, serversById, chainsById, chain: legacyChain, rules: atBase, def, defVia, base: profile.base, useMode: profile.useMode };
      label = '🧭 ' + (profile.name || (settings.lang === 'en' ? 'Advanced routing' : 'روتینگ ویژه'));
      // every target and every base one goes through is refused when broken; the
      // bypass is cut for what is dialled directly — a base, never a target behind it
      const { targets, vias, entries } = advancedTargets(plan);
      for (const tg of [...targets, ...vias]) refuseBroken(tg);
      for (const tg of entries) addEntryForTarget(tg);
    } else if (chainById[serverId]) {
      refuseBroken('chain:' + serverId);
      const members = membersOf(chainById[serverId]);
      if (members.length < 2) throw new Error(settings.lang === 'en'
        ? 'This chain needs at least 2 servers'
        : 'این زنجیره حداقل به ۲ سرور نیاز دارد');
      plan = { mode: 'chain', chain: members, name: chainById[serverId].name };
      label = chainById[serverId].name;
      entryAddrs = entryAddressesOf(members[0]);
    } else if (serverId === '__chain__') {
      refuseBroken('chain');
      if (legacyChain.length < 2) throw new Error(settings.lang === 'en'
        ? 'The chain needs at least 2 servers'
        : 'زنجیره حداقل به ۲ سرور نیاز دارد');
      plan = { mode: 'chain', chain: legacyChain };
      label = legacyChain.map(s => s.name).join(' → ');
      entryAddrs = entryAddressesOf(legacyChain[0]);
    } else {
      const server = byId(serverId);
      if (!server) throw new Error(settings.lang === 'en' ? 'Server not found' : 'سرور پیدا نشد');
      plan = { mode: 'single', server };
      label = server.name;
      entryAddrs = entryAddressesOf(server, rawApplies(server, settings, RAW_OPTS));
    }
    entryAddrs = [...new Set(entryAddrs.filter(Boolean))];
    return { plan, label, entryAddrs };
  }

  /**
   * allowInsecure is gone from the core (see certPin.js): before the plan is
   * built, read and store the certificate of every server the plan dials
   * directly that asked for it and has no pin yet — one dial each, in parallel,
   * 5 s at most. A failed probe is logged and the core then verifies the
   * certificate itself; its own error is the user's signal. A server behind
   * another hop cannot be probed from here.
   */
  async function ensureCertPins(serverId, settings) {
    // on a path that reads names a certificate is the real site's, not the server's: nothing learned or dropped from it
    if (live.pathCut) return;
    let plan;
    try { plan = buildPlan(serverId, settings).plan; } catch { return; }   // buildActive reports it
    const { probe, behind } = pinTargets(plan);
    for (const s of behind) {
      send('log', { line: `${s.name} sits behind a proxy; its certificate cannot be pinned automatically — connect to it directly once to pin it`, level: 'warn' });
    }
    // A certificate that rotated since it was pinned makes the core refuse every
    // dial to that server, and it says so only at log level `info` — which the
    // app does not run at, so healCertPin() below never hears it and the server
    // is dead for good. Asking the servers ourselves works at any log level: a
    // pin that no longer matches is dropped here, and the probe below (which
    // picks up every directly-dialled server without a pin) learns the new one on
    // this same connect.
    //
    // Only the pins that are DUE (certPin.recheckDue): a rotation is a rare
    // event and the check is a TLS dial per server on every connect and every
    // network-change recovery. Whatever was asked is stamped, stale or not.
    const now = Date.now();
    const due = directServers(plan).filter(s => recheckDue(s, now));
    const stale = due.length ? await staleCertPins(due, fetchLeafPin).catch(() => []) : [];
    if (due.length) {
      const dueIds = new Set(due.map(s => s.id));
      const staleIds = new Set(stale.map(s => s.id));
      store.set('servers', store.get('servers', []).map(s => {
        if (!dueIds.has(s.id)) return s;
        const out = Object.assign({}, s, { certPinCheckedAt: now });
        if (staleIds.has(s.id)) { delete out.certPin; delete out.certPinAt; }
        return out;
      }));
      for (const s of stale) {
        send('log', { line: `Certificate changed for ${s.name} — the old pin is gone; the one it presents now will be pinned instead`, level: 'warn' });
        delete s.certPin; delete s.certPinAt;   // the plan holds the same objects
      }
    }
    if (!probe.length && !stale.length) return;
    for (const s of stale) if (!probe.includes(s)) probe.push(s);
    if (!probe.length) return;
    const learned = {};
    await Promise.all(probe.map(async (s) => {
      const tlsSettings = s.outbound.streamSettings.tlsSettings;
      try {
        const pin = await fetchLeafPin({ host: s.address, port: s.port, servername: tlsSettings.serverName || s.address });
        learned[s.id] = pin;
        send('log', { line: `Certificate pinned on first use for ${s.name}: ${pin}`, level: 'info' });
      } catch (e) {
        send('log', { line: `Could not read the certificate of ${s.name} to pin it (${e.message}) — the core will verify it itself`, level: 'warn' });
      }
    }));
    if (!Object.keys(learned).length) return;
    const certPinAt = new Date().toISOString();
    // A pin learned now was, by definition, checked now.
    store.set('servers', store.get('servers', []).map(s => learned[s.id] ? Object.assign({}, s, { certPin: learned[s.id], certPinAt, certPinCheckedAt: Date.now() }) : s));
  }

  /**
   * The core reports a pinned certificate that no longer matches at log level
   * info only, once the dial's retries are spent (certPin.js). Clear the stale
   * pin so the next connect pins the new one — and only that: a changed
   * certificate deserves a look before it is trusted again, so no reconnect.
   */
  function healCertPin(line) {
    if (live.pathCut) return;   // the mismatch is the real site's certificate, not a rotated one
    const hit = live.pinWatch.onLine(line);
    if (!hit) return;
    const ids = new Set(hit.map(s => s.id));
    store.set('servers', store.get('servers', []).map(s => {
      if (!ids.has(s.id)) return s;
      const out = Object.assign({}, s);
      delete out.certPin; delete out.certPinAt;
      return out;
    }));
    for (const s of hit) send('log', { line: `Certificate changed for ${s.name} — pin cleared, reconnect to pin the new one`, level: 'warn' });
  }

  /**
   * The settings for this connect, with every WireGuard peer endpoint that is a
   * NAME resolved to an address (see configBuilder.wgEndpointHosts for why).
   * A name nobody can resolve is left as it is — the core's own error is clearer
   * than anything invented here.
   *
   * For EVERY core, not just the fork any more: a core that has to resolve the
   * endpoint itself and fails takes the whole process down with it (see
   * engineChoice.js). The lookup goes through trustedDns, so a network that
   * answers every name with a fake-IP address does not get to place the peer.
   */
  async function withWgEndpointIps(serverId, settings) {
    const { lastWgEndpointIps } = live;
    let hosts = [];
    try {
      hosts = wgEndpointHosts(buildPlan(serverId, settings).plan);
    } catch { return settings; }
    if (!hosts.length) return settings;
    const map = {};
    const notes = [];
    await Promise.all(hosts.map(async (h) => {
      const r = await resolveHost(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
      if (!r || !r.ips.length) {
        // A recovery rebuilds with the kill switch armed and the guard held, so
        // nothing resolves at that moment — and a name left to the core can take
        // the official core down with it (see above). The address the tunnel was
        // using a moment ago is the best answer there is.
        const last = lastWgEndpointIps.get(h);
        if (last) {
          map[h] = last;
          notes.push(`${h} does not resolve right now — using ${last}, the address of the last connect`);
          return;
        }
        send('log', { line: `Could not resolve the WireGuard endpoint ${h} — leaving it to the core`, level: 'warn' });
        return;
      }
      map[h] = r.ips[0];
      lastWgEndpointIps.set(h, r.ips[0]);
      if (r.source === 'doh') {
        notes.push(`this network answered ${h} with ${r.suspect.join(', ')}; using ${r.ips[0]} from DoH instead`);
      } else if (r.source === 'os-suspect') {
        notes.push(`${h} resolves to ${r.ips[0]}, which no public server can be — if the endpoint is not on this LAN, the network is answering for it`);
      }
    }));
    for (const n of notes) send('log', { line: 'WireGuard endpoint: ' + n, level: 'warn' });
    const named = Object.keys(map);
    if (!named.length) return settings;
    send('log', { line: 'WireGuard endpoint: ' + named.map(h => `${h} → ${map[h]}`).join(', '), level: 'info' });
    return Object.assign({}, settings, { wgEndpointIps: map });
  }

  /**
   * The settings for this connect, with the addresses of every entry server
   * the core dials by NAME (configBuilder.entryHosts) — answered from the
   * config, so the core never asks the OS for its own server (see
   * configBuilder.pinEntryHosts: under TUN the OS resolver is the tunnel, and
   * the question waited on the very server it was about). Only under TUN:
   * without a tunnel the OS resolver is the network's and nothing loops.
   *
   * Resolved here, before the tunnel and the guard, through trustedDns like
   * the WireGuard endpoints. A recovery rebuilds under the armed kill switch
   * and the held guard, where nothing resolves: the addresses of the last
   * connect are the best answer there is. A name with neither is left to the
   * core, as before.
   */
  async function withEntryHostIps(serverId, settings) {
    const { lastEntryHostIps } = live;
    if (!settings.tunMode) return settings;
    let hosts = [];
    try {
      hosts = entryHosts(buildPlan(serverId, settings).plan);
    } catch { return settings; }
    if (!hosts.length) return settings;
    const map = {};
    const notes = [];
    await Promise.all(hosts.map(async (h) => {
      const r = await resolveHost(h, { ipv6: !!settings.ipv6, doh: settings.dnsRemote }).catch(() => null);
      if (!r || !r.ips.length) {
        const last = lastEntryHostIps.get(h);
        if (last) {
          map[h] = last;
          notes.push(`${h} does not resolve right now — using ${last.join(', ')}, the address of the last connect`);
          return;
        }
        send('log', { line: `Could not resolve the server ${h} — leaving it to the core, which asks the system resolver`, level: 'warn' });
        return;
      }
      map[h] = r.ips.slice();
      lastEntryHostIps.set(h, r.ips.slice());
      if (r.source === 'doh') {
        notes.push(`this network answered ${h} with ${r.suspect.join(', ')}; using ${r.ips.join(', ')} from DoH instead`);
      } else if (r.source === 'os-suspect') {
        notes.push(`${h} resolves to ${r.ips.join(', ')}, which no public server can be — if the server is not on this LAN, the network is answering for it`);
      }
    }));
    for (const n of notes) send('log', { line: 'Server address: ' + n, level: 'warn' });
    const named = Object.keys(map);
    if (!named.length) return settings;
    send('log', { line: 'Server address: ' + named.map(h => `${h} → ${map[h].join(', ')}`).join('; '), level: 'info' });
    return Object.assign({}, settings, { entryHostIps: map });
  }

  /**
   * Candidate LAN IPv4 addresses (skips loopback, our TUN adapters, APIPA).
   * sing-box's adapter (172.19.0.1, named IRNetFree) went unskipped: on a 10.x
   * LAN its 172.16/12 address outranked the real one in lanIp.
   */
  function lanCandidates() {
    const ifs = os.networkInterfaces();
    const out = [];
    for (const name of Object.keys(ifs)) {
      if (isOwnTunInterface(name)) continue;
      for (const ni of ifs[name] || []) {
        if (ni.family !== 'IPv4' || ni.internal) continue;
        if (ni.address === TUN_LOCAL_IP) continue;
        if (ni.address.startsWith('169.254.')) continue;   // APIPA / link-local
        out.push(ni.address);
      }
    }
    return out;
  }

  /** Best LAN IPv4 (the address other devices point their proxy at). */
  function lanIp() {
    const c = lanCandidates();
    // prefer common home/office private ranges over odd virtual adapters
    const score = (a) => a.startsWith('192.168.') ? 3
      : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2
      : a.startsWith('10.') ? 1 : 0;
    c.sort((x, y) => score(y) - score(x));
    return c[0] || null;
  }

  return { buildPlan, ensureCertPins, healCertPin, withWgEndpointIps, withEntryHostIps, lanCandidates, lanIp };
}

module.exports = { createConnectPrep, TUN_LOCAL_IP };
