'use strict';
/**
 * Plan 02 (Windows connect speed) against the owner's standing rule: advanced
 * routing and its combination with chains must not break. The phase changed
 * WHEN the connect does its steps (W9: side by side) and WHICH loopback ports
 * it writes (W5: the last connect's while they are free) — never what it
 * builds. Driven for real through the router's service over the gateway fakes:
 * every plan kind — a single server, a chain, the pool, advanced routing with
 * and without a base — connected, disconnected and connected again builds the
 * very same bytes both times, so its `-test` is the cached one (xrayManager
 * validationKey is the config's bytes).
 */
process.env.IRNETFREE_PLATFORM = 'openwrt';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./serviceHarness');
const { parseLink } = require('../src/main/parser');

process.setMaxListeners(60);
test.after(() => H.cleanupDirs());
const { SERVER, SERVER_B, start } = H;

const UUID = '2c0f0d9a-6b3a-4f0e-9a1f-8c2b4d6e7a10';
// a TCP-only exit behind a proxy hop: its dial rides the chain relay, so the config carries the relay's port
const V = Object.assign(parseLink(`vless://${UUID}@192.0.2.20:443?type=ws&security=tls&sni=v.example&path=%2Fw#V`), { id: 'srv-v' });
const ACME = { id: 'acme', name: 'Acme', members: [SERVER.id, V.id] };
const POOL = [{ id: 'p1', name: 'corp', target: 'chain:acme', socksPort: 47811, enabled: true }];
const profile = (over) => Object.assign({ id: 'rp-x', name: 'X', rules: [], def: SERVER.id, defVia: 'inherit', useMode: false, base: null }, over);
const PROFILES = [
  profile({ id: 'rp-plain', name: 'Plain', rules: [{ type: 'domain', value: 'corp.example', target: 'chain:acme' }], def: SERVER_B.id }),
  profile({ id: 'rp-base', name: 'Based', rules: [{ type: 'domain', value: 'b.example', target: SERVER_B.id }], def: 'base', base: 'chain:acme' })
];
const STORE = { servers: [SERVER, SERVER_B, V], chains: [ACME], pool: POOL, routingProfiles: PROFILES, settings: { advancedRouting: true, routeDefault: SERVER.id, routeRules: [] } };
const configAt = (s, i) => s.state.xray.starts[i].config;
const relayIn = (cfg) => (cfg.inbounds || []).find((i) => i.tag === 'chain-relay');

const KINDS = [
  ['single', SERVER_B.id, false],
  ['single (TLS)', V.id, false],
  ['chain', ACME.id, true],   // a chain is connected by its own id
  ['pool', '__pool__', true],
  ['advanced, no base', '__advanced__:rp-plain', true],
  ['advanced with a base', '__advanced__:rp-base', true]
];

for (const [kind, id, relayed] of KINDS) {
  test(`${kind}: connect, disconnect, connect — the same config bytes both times (one -test cache key)`, async (t) => {
    const s = start(STORE);
    t.after(() => s.service.shutdown());
    assert.equal((await s.service.invoke('connect', id)).ok, true, kind);
    await s.service.invoke('disconnect');
    assert.equal((await s.service.invoke('connect', id)).ok, true, kind);
    const [first, second] = [configAt(s, 0), configAt(s, 1)];
    assert.equal(JSON.stringify(second), JSON.stringify(first), `${kind}: built the same`);
    // where a hop is dialled the relay is in the config — its port is part of the bytes compared
    assert.equal(!!relayIn(first), relayed, `${kind}: relay`);
    if (relayed) assert.ok(relayIn(first).port > 0);
  });
}
