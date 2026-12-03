'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseEngine, planServers, testEngineFor } = require('../src/main/engineChoice');

const S = (id, engine) => Object.assign({ id, outbound: { protocol: 'vless' } }, engine ? { engine } : {});
const a = S('a'), b = S('b'), p = S('p', 'xray-pattn'), sb = S('sb', 'sing-box');
const byId = { a, b, p, sb };

test('single: the server’s own engine, else the default', () => {
  assert.equal(chooseEngine({ mode: 'single', server: p }), 'xray-pattn');
  assert.equal(chooseEngine({ mode: 'single', server: sb }), 'sing-box');
  assert.equal(chooseEngine({ mode: 'single', server: a }), 'xray');
  assert.equal(chooseEngine({ mode: 'single', server: a }, 'xray-pattn'), 'xray-pattn');
});

test('chain: PattN if any hop wants it, else the default', () => {
  assert.equal(chooseEngine({ mode: 'chain', chain: [a, b] }), 'xray');
  assert.equal(chooseEngine({ mode: 'chain', chain: [a, p] }), 'xray-pattn');
  assert.equal(chooseEngine({ mode: 'chain', chain: [a, sb] }), 'xray', 'sing-box is single-config only');
  assert.equal(chooseEngine({ mode: 'chain', chain: [a, b] }, 'xray-pattn'), 'xray-pattn');
});

test('pool / advanced: looks through targets, chain: targets and the default target', () => {
  const chainsById = { c1: [a, p], c2: [a, b] };
  assert.equal(chooseEngine({ mode: 'pool', entries: [{ target: 'a' }, { target: 'chain:c2' }], serversById: byId, chainsById }), 'xray');
  assert.equal(chooseEngine({ mode: 'pool', entries: [{ target: 'chain:c1' }], serversById: byId, chainsById }), 'xray-pattn');
  assert.equal(chooseEngine({ mode: 'advanced', rules: [{ target: 'direct' }, { target: 'a' }], def: 'p', serversById: byId, chainsById }), 'xray-pattn');
  assert.equal(chooseEngine({ mode: 'advanced', rules: [{ target: 'block' }], def: 'direct', serversById: byId, chainsById }), 'xray');
  assert.equal(chooseEngine({ mode: 'advanced', rules: [null, { target: 'chain' }], def: 'a', serversById: byId, chainsById, chain: [p, a] }), 'xray-pattn', 'legacy chain target');
});

test('SNI spoof (sniSpoof.js): a single server asking for one runs on sing-box whatever its record says — with the extension installed; without it, or in any other plan, nothing changes', () => {
  const spoof = Object.assign(S('sp', 'xray-pattn'), { sniSpoof: true, sniSpoofNames: ['www.example.com'] });
  const on = { sniSpoof: true };
  assert.equal(chooseEngine({ mode: 'single', server: spoof }, 'xray', on), 'sing-box');
  assert.equal(chooseEngine({ mode: 'single', server: spoof }, 'xray-pattn', on), 'sing-box');
  assert.equal(chooseEngine({ mode: 'single', server: spoof }, 'xray'), 'xray-pattn', 'the extension not installed: the record’s own core');
  assert.equal(chooseEngine({ mode: 'single', server: spoof }, 'xray', { sniSpoof: false }), 'xray-pattn');
  // the switch alone, or names alone, is no spoof
  assert.equal(chooseEngine({ mode: 'single', server: Object.assign(S('x'), { sniSpoof: true }) }, 'xray', on), 'xray');
  assert.equal(chooseEngine({ mode: 'single', server: Object.assign(S('x'), { sniSpoofNames: ['a.example'] }) }, 'xray', on), 'xray');
  assert.equal(chooseEngine({ mode: 'single', server: Object.assign(S('x'), { sniSpoof: true, sniSpoofNames: ['', ' '] }) }, 'xray', on), 'xray');
  // a chain holding one: sing-box runs no chain — as before
  assert.equal(chooseEngine({ mode: 'chain', chain: [a, spoof] }, 'xray', on), 'xray-pattn');
});

test('planServers lists every server a plan can dial', () => {
  assert.deepEqual(planServers({ mode: 'advanced', rules: [{ target: 'a' }], def: 'chain:c1', serversById: byId, chainsById: { c1: [a, p] } }).map(s => s.id), ['a', 'a', 'p']);
});

test('latency tests never run on sing-box', () => {
  assert.equal(testEngineFor('sing-box'), 'xray');
  assert.equal(testEngineFor('xray-pattn'), 'xray-pattn');
  assert.equal(testEngineFor(undefined), 'xray');
});

/* --------- who has to be handed a WireGuard endpoint as an address --------- */

test('every core is handed a WireGuard endpoint as an address: the gate is gone', () => {
  // Until v1.7.3 only the patterniha fork got one; the official core was left to
  // resolve the name itself, and when that lookup failed — the exit down, DoH
  // unreachable, or the plan's corporate resolver asked for the endpoint of the
  // tunnel that reaches it — proxy/wireguard panicked and the whole core died.
  // The decision now lives in main.js/service.js (withWgEndpointIps, through
  // trustedDns); nothing here may bring the per-engine gate back.
  assert.equal('needsWgEndpointIp' in require('../src/main/engineChoice'), false);
});

test('a Hysteria2 that asked for insecure and names no certificate runs on sing-box, unless the record chose a core', () => {
  const { chooseEngine, needsInsecureCore } = require('../src/main/engineChoice');
  const { parseLink } = require('../src/main/parser');
  const hy = parseLink('hysteria2://pw@h.example.com:443?insecure=1');
  assert.equal(needsInsecureCore(hy), true);
  assert.equal(chooseEngine({ mode: 'single', server: hy }), 'sing-box');
  assert.equal(chooseEngine({ mode: 'single', server: Object.assign({}, hy, { engine: 'xray-pattn' }) }), 'xray-pattn');
  for (const ok of [
    parseLink('hysteria2://pw@h.example.com:443'),
    parseLink('hysteria2://pw@h.example.com:443?insecure=1&pinSHA256=' + 'ab'.repeat(32)),
    Object.assign(parseLink('hysteria2://pw@h.example.com:443?insecure=1'), { certPin: 'cd'.repeat(32) }),
    parseLink('trojan://pw@a.example.com:443?allowInsecure=1')
  ]) {
    assert.equal(needsInsecureCore(ok), false);
    assert.equal(chooseEngine({ mode: 'single', server: ok }), 'xray');
  }
  // a chain is Xray's whatever its members are
  assert.equal(chooseEngine({ mode: 'chain', chain: [hy, hy] }), 'xray');
});

/* ---------- shared fixture (tests/fixtures/engine/cases.json, read by android EngineChoiceTest.kt too) ---------- */

const ENGINE_CASES = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'engine', 'cases.json'), 'utf8'));

/** A fixture plan (servers named by id) as the desktop's plan object. */
function fixturePlan(p) {
  const servers = ENGINE_CASES.servers;
  const serversById = JSON.parse(JSON.stringify(servers));
  const chainsById = {};
  for (const [id, ids] of Object.entries(ENGINE_CASES.chains)) chainsById[id] = ids.map((s) => serversById[s]);
  switch (p.mode) {
    case 'single': return { mode: 'single', server: serversById[p.server] };
    case 'chain': return { mode: 'chain', chain: p.chain.map((s) => serversById[s]) };
    case 'pool': return { mode: 'pool', entries: p.entries.map((t, i) => ({ id: 'e' + i, target: t })), primary: p.primary, serversById, chainsById };
    case 'advanced': return { mode: 'advanced', rules: p.rules.map((t) => ({ type: 'domain', value: 'example.com', target: t })), def: p.def, serversById, chainsById };
    default: throw new Error('unknown mode ' + p.mode);
  }
}

test('shared fixture: the core each plan runs on — the phone chooses the same (EngineChoiceTest.kt)', () => {
  assert.ok(ENGINE_CASES.cases.length >= 10);
  for (const c of ENGINE_CASES.cases) {
    assert.equal(chooseEngine(fixturePlan(c.plan), c.defaultEngine), c.expect, c.name);
  }
});

test('shared fixture: what the desktop moves to Xray-PattN at validation, the phone chooses up front — and the desktop still moves it', () => {
  const { pattnOobNeeds, PLAINTEXT_REJECT } = require('../src/main/xrayManager');
  for (const c of ENGINE_CASES.decidedAtValidation) {
    const plan = fixturePlan(c.plan);
    assert.equal(chooseEngine(plan, c.defaultEngine), c.desktopChooses, c.name + ': the desktop\'s choice before validation');
    assert.equal(c.android, 'xray-pattn', c.name + ': the move is to PattN');
    const outbounds = planServers(plan).flatMap((s) => [s.outbound, ...(s.source === 'json' && Array.isArray(s.extraOutbounds) ? s.extraOutbounds : [])]);
    if (c.desktopMoves === 'pattnOobNeeds') {
      // validateWithFallback runs this on the built config, every outbound: anything it finds runs on PattN
      assert.deepEqual(pattnOobNeeds({ outbounds }), c.needs, c.name);
    } else {
      assert.equal(c.desktopMoves, 'plaintext', c.name);
      // the official core's refusal, as validateWithFallback reads it before retrying on PattN
      assert.match(c.coreSays, PLAINTEXT_REJECT, c.name);
      assert.ok(outbounds.some((o) => ['vless', 'trojan'].includes(o.protocol) && !['tls', 'reality'].includes(String((o.streamSettings || {}).security || 'none'))), c.name + ': a plaintext VLESS / Trojan is in it');
      assert.deepEqual(pattnOobNeeds({ outbounds }), [], c.name + ': nothing else moves it');
    }
  }
});
