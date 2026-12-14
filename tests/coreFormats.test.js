'use strict';
/**
 * The outbound's own shape, written for the core that runs it (v1.48.1,
 * coreCompat.js; D-049).
 *
 * Xray-PattN 26.11.30 — and the official core after 26.11.9 — refuse the
 * nested outbound (`settings.vnext` / `settings.servers`) every release of
 * this app up to v1.48.0 wrote, ignore the outbound-level `mux`, and take Mux
 * as `settings.multiplex` of VLESS and VMess alone. The field names below are
 * the parser structs of patterniha/Xray-core v26.12.15 (infra/conf/vless.go,
 * vmess.go, trojan.go, shadowsocks.go, socks.go, http.go, xray.go). No core is
 * run here: the `cores` job of .github/workflows/test.yml hands both forms to
 * real ones (scripts/validate-configs.js, the form-* configs).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { adaptForCore, needsCoreVersion, compatNotes, nestOutbound, FLAT_OUTBOUND_SINCE, MULTIPLEX_SINCE } = require('../src/main/coreCompat');
const { buildConfig, buildTestConfig, buildMultiTestConfig, buildRawConfig } = require('../src/main/configBuilder');
const { importJson, applyJsonEdits } = require('../src/main/jsonImport');
const { parseMany, migrateStoredServer } = require('../src/main/parser');
const { dialOf, withTarget } = require('../src/main/addressSwap');
const { muxFingerprint, muxEligible, MUX } = require('../src/main/mux');
const { serverIdentity } = require('../src/main/subscription');
const F = require('./fixtures');

const ID = '11111111-2222-4333-8444-555555555555';
const AT = { address: 'a.example.com', port: 443 };
const NESTED = {
  vless: { vnext: [{ address: AT.address, port: 443, users: [{ id: ID, encryption: 'none', flow: 'xtls-rprx-vision', level: 0 }] }] },
  vmess: { vnext: [{ address: AT.address, port: 443, users: [{ id: ID, security: 'auto', alterId: 0 }] }] },
  trojan: { servers: [{ address: AT.address, port: 443, password: 'pw', level: 0 }] },
  shadowsocks: { servers: [{ address: AT.address, port: 443, method: 'aes-256-gcm', password: 'pw', uot: true }] },
  socks: { servers: [{ address: AT.address, port: 443, users: [{ user: 'u', pass: 'p', level: 0 }] }] },
  http: { servers: [{ address: AT.address, port: 443, users: [{ user: 'u', pass: 'p' }] }], headers: { 'X-T': '1' } }
};
const FLAT = {
  vless: { address: AT.address, port: 443, id: ID, encryption: 'none', flow: 'xtls-rprx-vision', level: 0 },
  vmess: { address: AT.address, port: 443, id: ID, security: 'auto', alterId: 0 },
  trojan: { address: AT.address, port: 443, password: 'pw', level: 0 },
  shadowsocks: { address: AT.address, port: 443, method: 'aes-256-gcm', password: 'pw', uot: true },
  socks: { address: AT.address, port: 443, user: 'u', pass: 'p', level: 0 },
  http: { address: AT.address, port: 443, user: 'u', pass: 'p', headers: { 'X-T': '1' } }
};
const PROTOCOLS = Object.keys(NESTED);
const clone = (v) => JSON.parse(JSON.stringify(v));
const cfg = (protocol, settings, extra) => ({
  log: { loglevel: 'warning' },
  outbounds: [Object.assign({ tag: 'proxy', protocol, settings: clone(settings), streamSettings: { network: 'tcp' } }, extra), { tag: 'direct', protocol: 'freedom', settings: {} }]
});
const proxy = (c) => c.outbounds.find((o) => o.tag === 'proxy');
/** Every nested key or outbound-level mux left anywhere in a config. */
const legacy = (c) => c.outbounds.filter((o) => (o.settings && ('vnext' in o.settings || 'servers' in o.settings)) || 'mux' in o).map((o) => o.tag);

test('the boundaries are the releases the forms changed in', () => {
  assert.equal(FLAT_OUTBOUND_SINCE, '25.10.15');
  assert.equal(MULTIPLEX_SINCE, '26.11.24');
});

test('from 25.10.15 on — and for a core that did not say its version — every protocol is written flat, field for field', () => {
  for (const p of PROTOCOLS) {
    for (const v of ['25.10.15', '26.3.27', '26.11.9', '26.11.30', '26.12.15', '']) {
      const c = cfg(p, NESTED[p]);
      assert.equal(needsCoreVersion(c), true, p);
      assert.deepEqual(proxy(adaptForCore(c, v)).settings, FLAT[p], `${p} on ${v || 'an unknown core'}`);
    }
  }
});

test('below 25.10.15 the nested form stays as it is — the very same object', () => {
  for (const p of PROTOCOLS) {
    for (const v of ['25.9.11', '25.10.14', '24.12.31']) {
      const c = cfg(p, NESTED[p]);
      assert.equal(adaptForCore(c, v), c, `${p} on ${v}`);
    }
  }
});

test('a config that arrives flat (a newer client’s JSON): as it is on a new core, nested for a core from before the flat form', () => {
  for (const p of PROTOCOLS) {
    const c = cfg(p, FLAT[p]);
    assert.equal(adaptForCore(c, '26.12.15'), c, p + ': nothing to do');
    assert.deepEqual(proxy(adaptForCore(c, '25.9.11')).settings, NESTED[p], p);
  }
  // socks / http without an account: no users list is invented
  assert.deepEqual(proxy(adaptForCore(cfg('socks', AT), '25.9.11')).settings, { servers: [AT] });
});

test('more than one server or more than one user has no flat form: left untouched, for the core to speak about', () => {
  const two = cfg('vless', { vnext: [NESTED.vless.vnext[0], NESTED.vless.vnext[0]] });
  assert.equal(adaptForCore(two, '26.12.15'), two);
  const users = cfg('vmess', { vnext: [{ address: 'a.example.com', port: 443, users: [{ id: ID }, { id: ID }] }] });
  assert.equal(adaptForCore(users, '26.12.15'), users);
  const servers = cfg('trojan', { servers: [NESTED.trojan.servers[0], NESTED.trojan.servers[0]] });
  assert.equal(adaptForCore(servers, '26.12.15'), servers);
  const socks = cfg('socks', { servers: [{ address: 'a.example.com', port: 1080, users: [{ user: 'a', pass: 'b' }, { user: 'c', pass: 'd' }] }] });
  assert.equal(adaptForCore(socks, '26.12.15'), socks);
});

test('Mux from 26.11.24: the outbound’s mux becomes settings.multiplex of VLESS and VMess, under both generations of names', () => {
  for (const p of ['vless', 'vmess']) {
    for (const v of ['26.11.24', '26.12.8', '26.12.14', '26.12.15', '']) {
      const out = proxy(adaptForCore(cfg(p, NESTED[p], { mux: Object.assign({}, MUX) }), v));
      assert.equal('mux' in out, false, `${p} on ${v}`);
      assert.deepEqual(out.settings, Object.assign({}, FLAT[p], {
        multiplex: { concurrency: 8, maxInnerConns: 8, xudpConcurrency: 16, xudpMaxInnerConns: 16, xudpProxyUDP443: 'skip' }
      }), `${p} on ${v}`);
    }
  }
  // the editor's own numbers travel; an enabled mux that names no concurrency gets the core's old default
  const own = proxy(adaptForCore(cfg('vless', NESTED.vless, { mux: { enabled: true, concurrency: 4 } }), '26.12.15'));
  assert.deepEqual(own.settings.multiplex, { concurrency: 4, maxInnerConns: 4 });
  const bare = proxy(adaptForCore(cfg('vless', NESTED.vless, { mux: { enabled: true } }), '26.12.15'));
  assert.deepEqual(bare.settings.multiplex, { concurrency: 8, maxInnerConns: 8 });
});

test('Mux below 26.11.24: the outbound-level mux is what those cores read — unchanged beside the flat settings', () => {
  for (const v of ['25.10.15', '26.3.27', '26.11.9', '26.11.23']) {
    const out = proxy(adaptForCore(cfg('vless', NESTED.vless, { mux: Object.assign({}, MUX) }), v));
    assert.deepEqual(out.mux, MUX, v);
    assert.deepEqual(out.settings, FLAT.vless, v);
  }
  const old = cfg('trojan', NESTED.trojan, { mux: Object.assign({}, MUX) });
  assert.equal(adaptForCore(old, '25.9.11'), old);
});

test('a mux that is off — enabled:false, or a negative concurrency — writes no multiplex, and the key goes', () => {
  for (const mux of [{ enabled: false }, { enabled: false, concurrency: 8 }, { enabled: true, concurrency: -1 }]) {
    const out = proxy(adaptForCore(cfg('vless', NESTED.vless, { mux }), '26.12.15'));
    assert.equal('mux' in out, false, JSON.stringify(mux));
    assert.deepEqual(out.settings, FLAT.vless, JSON.stringify(mux));
  }
});

test('Trojan and Shadowsocks have no Mux from 26.11.24: it is dropped, the config still loads, and compatNotes says so for the log', () => {
  for (const p of ['trojan', 'shadowsocks', 'socks']) {
    const c = cfg(p, NESTED[p], { mux: Object.assign({}, MUX) });
    const out = proxy(adaptForCore(c, '26.12.15'));
    assert.equal('mux' in out, false, p);
    assert.equal('multiplex' in out.settings, false, p);
    assert.deepEqual(out.settings, FLAT[p], p);
    const notes = compatNotes(c, '26.12.15');
    assert.equal(notes.length, 1, p);
    assert.match(notes[0], new RegExp(`^Mux is left off for proxy \\(${p}\\): this core 26\\.12\\.15 has Mux for VLESS and VMess only`), p);
    assert.deepEqual(compatNotes(c, '26.11.9'), [], p + ': the older core still muxes it');
  }
  assert.match(compatNotes(cfg('trojan', NESTED.trojan, { mux: Object.assign({}, MUX) }), '')[0], /^Mux is left off for proxy \(trojan\): this core has Mux/);
  // nothing lost, nothing said: VLESS keeps its Mux, a mux that was off is no loss
  assert.deepEqual(compatNotes(cfg('vless', NESTED.vless, { mux: Object.assign({}, MUX) }), '26.12.15'), []);
  assert.deepEqual(compatNotes(cfg('trojan', NESTED.trojan, { mux: { enabled: false } }), '26.12.15'), []);
  assert.deepEqual(compatNotes(null, '26.12.15'), []);
});

test('a flat config’s own settings.multiplex: completed to both names on a new core, the outbound’s mux on an older one', () => {
  const oldNames = cfg('vless', Object.assign({ multiplex: { concurrency: 8, xudpConcurrency: 16, xudpProxyUDP443: 'skip' } }, FLAT.vless));
  const newNames = cfg('vmess', Object.assign({ multiplex: { maxInnerConns: 6, xudpMaxInnerConns: 12 } }, FLAT.vmess));
  assert.deepEqual(proxy(adaptForCore(oldNames, '26.12.15')).settings.multiplex,
    { concurrency: 8, xudpConcurrency: 16, xudpProxyUDP443: 'skip', maxInnerConns: 8, xudpMaxInnerConns: 16 });
  assert.deepEqual(proxy(adaptForCore(newNames, '26.11.24')).settings.multiplex,
    { maxInnerConns: 6, xudpMaxInnerConns: 12, concurrency: 6, xudpConcurrency: 12 });
  const both = cfg('vless', Object.assign({ multiplex: { concurrency: 8, maxInnerConns: 8 } }, FLAT.vless));
  assert.equal(adaptForCore(both, '26.12.15'), both, 'both names already: the same object');
  // before settings.multiplex existed: the outbound-level mux, flat settings kept (26.11.9) or nested (25.9.11)
  const a = proxy(adaptForCore(newNames, '26.11.9'));
  assert.deepEqual(a.mux, { enabled: true, concurrency: 6, xudpConcurrency: 12 });
  assert.deepEqual(a.settings, FLAT.vmess);
  const b = proxy(adaptForCore(oldNames, '25.9.11'));
  assert.deepEqual(b.mux, { enabled: true, concurrency: 8, xudpConcurrency: 16, xudpProxyUDP443: 'skip' });
  assert.deepEqual(b.settings, NESTED.vless);
  // a multiplex the config says wins over a mux beside it
  const twice = cfg('vless', Object.assign({ multiplex: { maxInnerConns: 2 } }, FLAT.vless), { mux: Object.assign({}, MUX) });
  assert.deepEqual(proxy(adaptForCore(twice, '26.12.15')).settings.multiplex, { maxInnerConns: 2, concurrency: 2 });
});

test('adaptForCore never changes its input, whatever the direction', () => {
  for (const p of PROTOCOLS) {
    for (const src of [NESTED[p], FLAT[p]]) {
      const c = cfg(p, src, { mux: Object.assign({}, MUX) });
      const before = JSON.stringify(c);
      for (const v of ['25.9.11', '26.11.9', '26.12.15', '']) adaptForCore(c, v);
      assert.equal(JSON.stringify(c), before, p);
    }
  }
});

test('outbounds with no server of that kind are not looked at: freedom, blackhole, dns, WireGuard, a sing-box config', () => {
  const c = { outbounds: [{ tag: 'direct', protocol: 'freedom', settings: { domainStrategy: 'UseIP' } }, { tag: 'block', protocol: 'blackhole' },
    { tag: 'wg', protocol: 'wireguard', settings: { address: ['10.0.0.2/32'], peers: [{ endpoint: '203.0.113.1:51820' }] } }] };
  assert.equal(needsCoreVersion(c), false);
  assert.equal(adaptForCore(c, '26.12.15'), c);
  const sb = { outbounds: [{ type: 'vless', tag: 'proxy', server: 'a.example.com', server_port: 443, multiplex: { enabled: true } }] };
  assert.equal(adaptForCore(sb, '26.12.15'), sb);
});

/* ------------------------- everything the builder writes ------------------------- */

const settings = (over) => F.settings(Object.assign({ chainRelayPort: 10900 }, over));
const hopWs = (() => { const s = clone(F.VLESS_WS_TLS); s.id = 'sv-hop'; return s; })();
const PLANS = {
  single: { mode: 'single', server: F.VLESS_WS_TLS },
  // a ws hop: the loopback relay's socks outbound is written (configBuilder.relayHopDials)
  chain: { mode: 'chain', chain: [hopWs, F.TROJAN_TCP_TLS, F.SS_TCP] },
  advanced: {
    mode: 'advanced', serversById: { 'sv-vless': F.VLESS_WS_TLS, 'sv-trojan': F.TROJAN_TCP_TLS, 'sv-ss': F.SS_TCP },
    chainsById: { c1: [F.VLESS_WS_TLS, F.TROJAN_TCP_TLS] }, chain: [],
    rules: [{ type: 'ip', value: '10.20.0.0/16', target: 'chain:c1' }, { type: 'domain', value: 'example.org', target: 'sv-ss' }], def: 'sv-vless'
  },
  pool: {
    mode: 'pool', entries: [{ id: 'e1', target: 'sv-trojan', socksPort: 60001, httpPort: 60002 }], primary: 'sv-vless',
    serversById: { 'sv-vless': F.VLESS_WS_TLS, 'sv-trojan': F.TROJAN_TCP_TLS }, chainsById: {}, chain: []
  }
};

test('every plan the builder writes — single, chain with its relay, advanced, pool, with Mux — holds no nested outbound and no outbound-level mux once written for 26.12.15', () => {
  for (const [name, plan] of Object.entries(PLANS)) {
    const built = buildConfig(plan, settings({ muxServerIds: ['sv-vless', 'sv-trojan'] }));
    assert.ok(legacy(built).length > 0, name + ': the builder itself writes the nested form');
    const out = adaptForCore(built, '26.12.15');
    assert.deepEqual(legacy(out), [], name);
    assert.equal(out.outbounds.length, built.outbounds.length, name);
    for (const o of out.outbounds) {
      if (!['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http'].includes(o.protocol)) continue;
      assert.equal(typeof o.settings.address, 'string', `${name}: ${o.tag} names its server`);
      assert.ok(o.settings.port > 0, `${name}: ${o.tag} names its port`);
    }
    // and the same config for the official 26.11.9: flat too, the mux still the outbound's
    assert.deepEqual(adaptForCore(built, '26.11.9').outbounds.filter((o) => o.settings && ('vnext' in o.settings || 'servers' in o.settings)), [], name);
  }
  const relayed = adaptForCore(buildConfig(PLANS.chain, settings()), '26.12.15');
  const relay = relayed.outbounds.find((o) => o.protocol === 'socks');
  assert.ok(relay, 'the chain relay’s loopback socks outbound is there');
  assert.equal(relay.settings.address, '127.0.0.1');
  assert.equal(relay.settings.port, 10900);
});

test('the Mux the app sets on a server reaches a new core as multiplex — VLESS keeps it, Trojan loses it and the log says so', () => {
  const built = buildConfig(PLANS.single, settings({ muxServerIds: ['sv-vless'] }));
  assert.deepEqual(proxy(built).mux, MUX);
  assert.deepEqual(proxy(adaptForCore(built, '26.12.15')).settings.multiplex,
    { concurrency: 8, maxInnerConns: 8, xudpConcurrency: 16, xudpMaxInnerConns: 16, xudpProxyUDP443: 'skip' });
  assert.deepEqual(compatNotes(built, '26.12.15'), []);
  const trojan = buildConfig({ mode: 'single', server: F.TROJAN_TCP_TLS }, settings({ muxServerIds: ['sv-trojan'] }));
  const t = Object.assign({}, trojan, { outbounds: trojan.outbounds.map((o) => (o.tag === 'proxy' ? Object.assign({}, o, { mux: Object.assign({}, MUX) }) : o)) });
  assert.match(compatNotes(t, '26.12.15')[0], /^Mux is left off for proxy \(trojan\)/);
});

test('the latency tests’ throwaway configs — one server, a chain, many at once — are flat for a new core too', () => {
  for (const c of [
    buildTestConfig(F.VLESS_WS_TLS, 60200),
    buildTestConfig([hopWs, F.TROJAN_TCP_TLS], 60201),
    buildMultiTestConfig([F.VLESS_WS_TLS, [F.TROJAN_TCP_TLS, F.SS_TCP]], [60202, 60203])
  ]) {
    assert.equal(needsCoreVersion(c), true);
    assert.deepEqual(legacy(adaptForCore(c, '26.12.15')), []);
  }
});

/* ------------------------------ JSON configs ------------------------------ */

const jsonConfig = (outbounds, extra) => Object.assign({
  remarks: 'panel', inbounds: [{ tag: 'in', port: 10808, protocol: 'socks' }], outbounds
}, extra);
const NESTED_JSON = jsonConfig([
  { tag: 'proxy', protocol: 'vless', settings: clone(NESTED.vless), streamSettings: { network: 'tcp', sockopt: { dialerProxy: 'hop' } }, mux: { enabled: true, concurrency: 8 } },
  { tag: 'hop', protocol: 'trojan', settings: clone(NESTED.trojan), streamSettings: { network: 'tcp' } },
  { tag: 'direct', protocol: 'freedom' }
]);
const FLAT_JSON = jsonConfig([
  { tag: 'proxy', protocol: 'vless', settings: Object.assign({ multiplex: { maxInnerConns: 8, xudpMaxInnerConns: 16 } }, FLAT.vless), streamSettings: { network: 'tcp', sockopt: { dialerProxy: 'hop' } } },
  { tag: 'hop', protocol: 'trojan', settings: clone(FLAT.trojan), streamSettings: { network: 'tcp' } },
  { tag: 'direct', protocol: 'freedom' }
]);

test('a JSON config in the nested form (every panel up to now) runs on a new core: full mode and raw mode, both flat', () => {
  const [server] = importJson(JSON.stringify(NESTED_JSON)).servers;
  assert.deepEqual(server.outbound.settings, NESTED.vless, 'the record is nested');
  const full = adaptForCore(buildConfig({ mode: 'single', server }, settings()), '26.12.15');
  assert.deepEqual(legacy(full), []);
  assert.deepEqual(proxy(full).settings, Object.assign({}, FLAT.vless, { multiplex: { concurrency: 8, maxInnerConns: 8 } }));
  const hop = full.outbounds.find((o) => o.protocol === 'trojan');
  assert.deepEqual(hop.settings, FLAT.trojan, 'the helper it dials through, too');
  const raw = adaptForCore(buildRawConfig(Object.assign({}, server, { jsonMode: 'raw' }), settings()), '26.12.15');
  assert.deepEqual(legacy(raw), [], 'raw mode: the config as the provider wrote it, in this core’s form');
  assert.deepEqual(raw.outbounds.find((o) => o.protocol === 'vless').settings.multiplex, { concurrency: 8, maxInnerConns: 8 });
});

test('a JSON config that ARRIVES flat (a newer client’s) is kept nested in the record, so every reader of a record reads it', () => {
  const r = importJson(JSON.stringify(FLAT_JSON));
  assert.deepEqual(r.errors, []);
  const [server] = r.servers;
  assert.deepEqual([server.protocol, server.address, server.port], ['vless', 'a.example.com', 443]);
  assert.deepEqual(server.outbound.settings, NESTED.vless, 'vnext + users, as a link’s record');
  assert.deepEqual(server.outbound.mux, { enabled: true, concurrency: 8, xudpConcurrency: 16 }, 'its multiplex, as the record’s mux');
  assert.deepEqual(server.extraOutbounds.map((o) => [o.tag, o.settings]), [['hop', NESTED.trojan]]);
  assert.deepEqual(server.json, FLAT_JSON, 'the config itself stays the provider’s');
  assert.equal(server.raw, JSON.stringify(FLAT_JSON));
  // the readers: the address swap, the Mux test's fingerprint, the subscription's identity
  const same = importJson(JSON.stringify(NESTED_JSON)).servers[0];
  assert.equal(muxFingerprint(server), muxFingerprint(same));
  assert.equal(serverIdentity(server), serverIdentity(same));
  // (the address swap refuses a JSON server that dials through another proxy: one that dials by itself)
  const alone = importJson(JSON.stringify(jsonConfig([{ tag: 'proxy', protocol: 'trojan', settings: clone(FLAT.trojan), streamSettings: { network: 'tcp' } }]))).servers[0];
  assert.deepEqual(dialOf(alone), { addr: 'a.example.com', port: 443 });
  const swapped = withTarget(alone, { address: '203.0.113.9', port: 8443 });
  assert.deepEqual([swapped.outbound.settings.servers[0].address, swapped.outbound.settings.servers[0].port], ['203.0.113.9', 8443]);
  // through parseMany, as a pasted text or a subscription body arrives
  assert.deepEqual(parseMany(JSON.stringify([FLAT_JSON])).servers[0].outbound.settings, NESTED.vless);
  // and it runs: flat with both multiplex names on a new core, nested with the outbound's mux on a 2025 one
  const built = buildConfig({ mode: 'single', server }, settings());
  const now = adaptForCore(built, '26.12.15');
  assert.deepEqual(legacy(now), []);
  assert.deepEqual(proxy(now).settings.multiplex, { concurrency: 8, maxInnerConns: 8, xudpConcurrency: 16, xudpMaxInnerConns: 16 });
  const then = adaptForCore(built, '25.9.11');
  assert.deepEqual(proxy(then).settings, NESTED.vless);
  assert.deepEqual(proxy(then).mux, { enabled: true, concurrency: 8, xudpConcurrency: 16 });
  // raw mode on a 2025 core: the provider's flat config, nested for it
  const rawOld = adaptForCore(buildRawConfig(Object.assign({}, server, { jsonMode: 'raw' }), settings()), '25.9.11');
  assert.deepEqual(rawOld.outbounds.find((o) => o.protocol === 'vless').settings, NESTED.vless);
  assert.deepEqual(rawOld.outbounds.find((o) => o.protocol === 'trojan').settings, NESTED.trojan);
});

test('a flat JSON server edited in its JSON view, and a balancer of flat members, still find their own outbound', () => {
  const [server] = importJson(JSON.stringify(FLAT_JSON)).servers;
  const edited = clone(FLAT_JSON);
  edited.outbounds[0].settings.port = 8443;
  const out = applyJsonEdits(server, { json: JSON.stringify(edited) });
  assert.equal(out.port, 8443);
  assert.equal(out.outbound.settings.vnext[0].port, 8443);
  const member = (tag, address) => ({ tag, protocol: 'vless', settings: Object.assign({}, FLAT.vless, { address }), streamSettings: { network: 'tcp' } });
  const balanced = jsonConfig([member('p-1', 'a.example.com'), member('p-2', 'b.example.com'), { tag: 'direct', protocol: 'freedom' }],
    { routing: { balancers: [{ tag: 'b', selector: ['p-'] }], rules: [{ network: 'tcp,udp', balancerTag: 'b' }] } });
  const members = importJson(JSON.stringify(balanced)).servers;
  assert.deepEqual(members.map((m) => m.address), ['a.example.com', 'b.example.com']);
  const again = applyJsonEdits(members[1], { json: JSON.stringify(Object.assign({}, balanced, { remarks: 'renamed' })) });
  assert.equal(again.address, 'b.example.com', 'the second member stays the second member');
});

test('nestOutbound: flat → nested per protocol, a nested outbound the very same object, the input never changed', () => {
  for (const p of PROTOCOLS) {
    const flat = { protocol: p, settings: clone(FLAT[p]), streamSettings: { network: 'tcp' } };
    const before = JSON.stringify(flat);
    assert.deepEqual(nestOutbound(flat).settings, NESTED[p], p);
    assert.equal(JSON.stringify(flat), before, p);
    const nested = { protocol: p, settings: clone(NESTED[p]) };
    assert.equal(nestOutbound(nested), nested, p);
  }
  const wg = { protocol: 'wireguard', settings: { address: ['10.0.0.2/32'], peers: [] } };
  assert.equal(nestOutbound(wg), wg);
  assert.equal(nestOutbound(null), null);
  // an eligible flat server is eligible as a record
  assert.equal(muxEligible(nestOutbound({ protocol: 'trojan', settings: clone(FLAT.trojan), streamSettings: { network: 'ws' } })), true);
});

test('a JSON server stored flat by v1.48.0 or older is brought to the nested form at startup (migrateStoredServer) — and only such a record is touched', () => {
  const stored = importJson(JSON.stringify(FLAT_JSON)).servers[0];
  const old = Object.assign({}, stored, { outbound: Object.assign({}, clone(FLAT_JSON.outbounds[0])), extraOutbounds: [clone(FLAT_JSON.outbounds[1])] });
  delete old.outbound.tag;
  const before = JSON.stringify(old);
  const fixed = migrateStoredServer(old);
  assert.equal(JSON.stringify(old), before, 'the stored record is not changed in place');
  assert.deepEqual(fixed.outbound, stored.outbound);
  assert.deepEqual(fixed.extraOutbounds, stored.extraOutbounds);
  assert.equal(migrateStoredServer(fixed), fixed, 'once nested: the very same object, no store write');
  assert.equal(migrateStoredServer(F.VLESS_WS_TLS), F.VLESS_WS_TLS);
  assert.equal(migrateStoredServer(F.WG_CORP), F.WG_CORP);
});

test('review fixes: a negative xudp becomes 0, UDP alone stays a mux, the reuse limits survive a round trip, the protocol is any case', () => {
  const vless = (mux, protocol = 'vless') => ({ outbounds: [{ tag: 'p', protocol, settings: { vnext: [{ address: 'a.example', port: 443, users: [{ id: '00000000-0000-0000-0000-000000000000', encryption: 'none' }] }] }, mux }] });
  const mp = (c, v) => adaptForCore(c, v).outbounds[0].settings.multiplex;
  // the new core refuses a negative: 0 is its "outside the mux"
  assert.deepEqual(mp(vless({ enabled: true, concurrency: 8, xudpConcurrency: -1 }), '26.12.15'), { concurrency: 8, maxInnerConns: 8, xudpConcurrency: 0, xudpMaxInnerConns: 0 });
  assert.deepEqual(mp(vless({ enabled: true, concurrency: -1, xudpConcurrency: 16 }), '26.12.15'), { concurrency: 0, maxInnerConns: 0, xudpConcurrency: 16, xudpMaxInnerConns: 16 });
  assert.equal(mp(vless({ enabled: true, concurrency: -1, xudpConcurrency: -1 }), '26.12.15'), undefined);
  // flat with reuse limits → an old core's mux → a new core's multiplex, nothing lost
  const flat = { outbounds: [{ tag: 'p', protocol: 'vless', settings: { address: 'a.example', port: 443, id: '00000000-0000-0000-0000-000000000000', multiplex: { maxInnerConns: 0, xudpMaxInnerConns: 12, maxReuseTimes: 64 } } }] };
  const old = adaptForCore(flat, '26.11.9');
  assert.deepEqual(old.outbounds[0].mux, { enabled: true, concurrency: -1, xudpConcurrency: 12, maxReuseTimes: 64 });
  assert.deepEqual(adaptForCore(old, '26.12.15').outbounds[0].settings.multiplex, { concurrency: 0, maxInnerConns: 0, xudpConcurrency: 12, xudpMaxInnerConns: 12, maxReuseTimes: 64 });
  // a hand-written "VLESS" is the same outbound
  const upper = adaptForCore(vless(undefined, 'VLESS'), '26.12.15').outbounds[0].settings;
  assert.equal(upper.address, 'a.example');
  assert.equal(upper.vnext, undefined);
  // a Trojan mux with UDP only is a mux the new core drops: the log says so
  const trojan = { outbounds: [{ tag: 't', protocol: 'trojan', settings: { servers: [{ address: 't.example', port: 443, password: 'pw' }] }, mux: { enabled: true, concurrency: -1, xudpConcurrency: 8 } }] };
  assert.equal(compatNotes(trojan, '26.12.15').length, 1);
});

test('choosing another xray binary forgets the cached core versions (their number decides the config form)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/main/main.js'), 'utf8');
  const at = src.indexOf("ipcMain.handle('xray:locate'");
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('ipcMain.handle(', at + 10));
  assert.match(body, /xray\.forgetVersions\(\)/);
});
