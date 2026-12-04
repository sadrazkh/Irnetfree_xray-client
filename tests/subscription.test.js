'use strict';
/**
 * Subscription refresh.
 *
 * Everything the app keeps about a server refers to it by id: the connected and
 * the last server, a chain's members, a pool entry, an advanced-routing rule
 * and its default, the usage meter. A refresh re-parses the whole list, and the
 * parser gives every server a brand-new random id — so each hourly refresh used
 * to leave all of those pointing at nothing (a network-change recovery then
 * failed with "Server not found", an advanced rule quietly went `direct`), and
 * wiped what the user had set on the server itself. These pin the refresh down:
 * the same server keeps its id and the user's own settings; only what the
 * provider changed changes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { SubscriptionManager, reconcileServers } = require('../src/main/subscription');
const { parseMany, parseLink, applyServerEdits } = require('../src/main/parser');
const { buildConfig } = require('../src/main/configBuilder');
const F = require('./fixtures');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const vmessLink = (o) => 'vmess://' + b64(JSON.stringify(Object.assign({ v: '2', add: 'vm.example.com', port: '443', id: 'uuid-vm', aid: '0', net: 'ws', path: '/vm', host: 'vm.example.com', tls: 'tls', sni: 'vm.example.com' }, o)));

const XH = 'vless://11111111-2222-3333-4444-555555555555@x.example.com:443?type=xhttp&security=reality&sni=www.speedtest.net&fp=chrome&pbk=PUBKEY&sid=ab12&path=%2Fxh&mode=auto&encryption=none';
const TR = 'trojan://pw@t.example.com:443?security=tls&sni=t.example.com&type=ws&path=%2Ftr&host=t.example.com';

/** Parse a subscription body the way fetchSubscription does. */
function sub(lines, subId = 'sub1') {
  const { servers } = parseMany(lines.join('\n'));
  for (const s of servers) s.subId = subId;
  return servers;
}

/** An in-memory store and a manager whose fetch returns what the test says. */
function harness({ servers = [], subs = [{ id: 'sub1', name: 'S', url: 'https://sub.example/x', autoUpdate: true }], bodies }) {
  const store = { servers, subs };
  const queue = bodies.slice();
  const updates = [];
  const mgr = new SubscriptionManager({
    getSubs: () => JSON.parse(JSON.stringify(store.subs)),
    setSubs: (a) => { store.subs = a; },
    getServers: () => JSON.parse(JSON.stringify(store.servers)),
    setServers: (a) => { store.servers = a; },
    onUpdate: (s, info) => updates.push(info),
    fetch: async (url, subId) => {
      const body = queue.shift();
      if (body instanceof Error) throw body;
      const { servers: fresh, errors } = parseMany(body);
      for (const s of fresh) s.subId = subId;
      return { servers: fresh, errors, usage: null };
    }
  });
  return { store, mgr, updates };
}

/* ------------------------------ reconcileServers ------------------------------ */

test('the very same link keeps its id', () => {
  const old = sub([XH + '#DE-1', TR + '#NL-1']);
  const fresh = sub([XH + '#DE-1', TR + '#NL-1']);
  assert.notEqual(fresh[0].id, old[0].id, 'the parser alone gives new ids — this is what the refresh has to undo');
  const next = reconcileServers(old, fresh);
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id));
});

test('a changed remark (the panel writes the traffic left into it) keeps the id and takes the new name', () => {
  const old = sub([XH + '#DE-1%20%7C%2012GB', TR + '#NL-1%20%7C%2012GB']);
  const next = reconcileServers(old, sub([XH + '#DE-1%20%7C%2011GB', TR + '#NL-1%20%7C%2011GB']));
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id));
  assert.deepEqual(next.map(s => s.name), ['DE-1 | 11GB', 'NL-1 | 11GB']);
});

test('a vmess server whose ps changed is matched by what it connects to', () => {
  const old = sub([vmessLink({ ps: 'A 12GB' })]);
  const next = reconcileServers(old, sub([vmessLink({ ps: 'A 11GB' })]));
  assert.equal(next[0].id, old[0].id);
  assert.equal(next[0].name, 'A 11GB');
});

test('the same server with a new SNI / fingerprint keeps its id, and the provider’s new values win', () => {
  const old = sub([XH + '#DE']);
  const moved = XH.replace('sni=www.speedtest.net', 'sni=www.microsoft.com').replace('fp=chrome', 'fp=firefox');
  const next = reconcileServers(old, sub([moved + '#DE']));
  assert.equal(next[0].id, old[0].id);
  assert.equal(next[0].outbound.streamSettings.realitySettings.serverName, 'www.microsoft.com');
  assert.equal(next[0].outbound.streamSettings.realitySettings.fingerprint, 'firefox');
  assert.equal(next[0].raw, moved + '#DE');
});

test('a different server under another name is a new server: new credential, address, port, transport or path', () => {
  const old = sub([XH + '#DE']);
  for (const other of [
    XH.replace('11111111-2222', '99999999-2222'),
    XH.replace('x.example.com', 'y.example.com'),
    XH.replace(':443?', ':8443?'),
    XH.replace('type=xhttp', 'type=ws'),
    XH.replace('path=%2Fxh', 'path=%2Fother')
  ]) {
    const next = reconcileServers(old, sub([other + '#NL']));
    assert.notEqual(next[0].id, old[0].id, other);
  }
});

/* ---- a panel that rotates: what a server connects to changes on every fetch ---- */

const slot = (host, sni) => XH.replace('x.example.com', host).replace('www.speedtest.net', sni);

test('a panel rotating the address, Host and SNI under one name keeps the id', () => {
  const old = sub([slot('a.example', 'one.example') + '#DE-main', slot('b.example', 'two.example') + '#NL-main']);
  const next = reconcileServers(old, sub([slot('c.example', 'three.example') + '#DE-main', slot('d.example', 'four.example') + '#NL-main']));
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id));
  assert.equal(next[0].address, 'c.example', 'what the panel rotated is the panel’s');
});

test('an address rotating to another slot does not take that slot’s id with it', () => {
  const old = sub([slot('a.example', 'sni.example') + '#🇩🇪-1', slot('b.example', 'sni.example') + '#🇳🇱-1']);
  const next = reconcileServers(old, sub([slot('b.example', 'sni.example') + '#🇩🇪-1', slot('a.example', 'sni.example') + '#🇳🇱-1']));
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id), 'the name says which slot it is');
});

test('a panel rotating the name too stays in the country: its numbers, then the account', () => {
  const old = sub([slot('a.example', 's1') + '#🇬🇧-MCI 5', slot('b.example', 's2') + '#🇬🇧-MCI - IPV6', slot('c.example', 's3') + '#🇹🇷-MCI 7', slot('d.example', 's4') + '#🇹🇷-MCI - IPV6']);
  const next = reconcileServers(old, sub([slot('e.example', 's5') + '#🇬🇧-MCI 9', slot('f.example', 's6') + '#🇬🇧-MCI 2', slot('g.example', 's7') + '#🇹🇷-MCI - IPV6', slot('h.example', 's8') + '#🇹🇷-MCI 3']));
  assert.deepEqual(new Set(next.map(s => s.id)), new Set(old.map(s => s.id)), 'every slot is still one of the old ones');
  const flags = new Map(old.map(s => [s.id, s.name.slice(0, 4)]));
  for (const s of next) assert.equal(flags.get(s.id), s.name.slice(0, 4), s.name + ' stays in its country');
});

test('the same flag on another account is another server, and so is a nameless address that moved', () => {
  const old = sub([slot('a.example', 's1') + '#🇩🇪 first']);
  const next = reconcileServers(old, sub([slot('b.example', 's2').replace('11111111-2222', '99999999-2222') + '#🇩🇪 second']));
  assert.notEqual(next[0].id, old[0].id);
  const bare = sub(['vless://u@1.1.1.1:443?security=tls&sni=a.example']);
  const moved = reconcileServers(bare, sub(['vless://u@2.2.2.2:443?security=tls&sni=a.example']));
  assert.notEqual(moved[0].id, bare[0].id, 'its name is its address: no name to go by');
});

test('a name two servers share says nothing: what they connect to decides', () => {
  const old = sub([slot('a.example', 's1') + '#Server', slot('b.example', 's2') + '#Server']);
  const next = reconcileServers(old, sub([slot('b.example', 's3') + '#Server', slot('a.example', 's4') + '#Server']));
  assert.deepEqual(next.map(s => s.id), [old[1].id, old[0].id]);
});

test('a panel that renumbers when one server leaves is decided by its links, not by the numbers', () => {
  const old = sub([slot('a.example', 's') + '#DE-1', slot('b.example', 's') + '#DE-2', slot('c.example', 's') + '#DE-3']);
  const next = reconcileServers(old, sub([slot('b.example', 's') + '#DE-1', slot('c.example', 's') + '#DE-2']));
  assert.deepEqual(next.map(s => s.id), [old[1].id, old[2].id], 'a left; b and c are still b and c');
  const lone = sub([slot('a.example', 's') + '#DE-1']);
  const both = reconcileServers(lone, sub([slot('b.example', 's') + '#DE-1', slot('a.example', 's') + '#DE-9']));
  assert.equal(both[1].id, lone[0].id, 'the one with its own link, not the one with its old number');
  assert.notEqual(both[0].id, lone[0].id);
});

test('two flags that disagree are never one server, whatever address went where', () => {
  const old = sub([slot('a.example', 's') + '#🇬🇧-1', slot('b.example', 's') + '#🇬🇧-2', slot('c.example', 's') + '#🇹🇷-1']);
  const next = reconcileServers(old, sub([slot('d.example', 's') + '#🇬🇧-1', slot('e.example', 's') + '#🇹🇷-1', slot('b.example', 's') + '#🇹🇷-2']));
  assert.equal(next[0].id, old[0].id);
  assert.equal(next[1].id, old[2].id);
  assert.ok(!old.some(o => o.id === next[2].id), 'a slot of Turkey, with the address Britain had, is a new server');
});

test('a similar name on another account is another server, and a user’s clean IP does not ride along', () => {
  const [s1, s2] = sub([slot('de.example', 's') + '#Server 1', slot('tr.example', 's') + '#Server 2']);
  const old = [s1, applyServerEdits(s2, { address: '104.16.1.1' })];
  const other = slot('us.example', 's').replace('11111111-2222', '99999999-2222');
  const next = reconcileServers(old, sub([slot('de.example', 's') + '#Server 1', other + '#Server 3']));
  assert.equal(next[0].id, old[0].id);
  assert.notEqual(next[1].id, old[1].id);
  assert.equal(next[1].address, 'us.example');
  assert.equal(next[1]._edited, undefined);
});

test('a hostname is no name: two servers without a remark are not taken for each other', () => {
  const link = (host) => `vless://11111111-2222-3333-4444-555555555555@${host}:443?security=tls&sni=${host}`;
  const old = sub([link('node7.provider.example')]);
  assert.notEqual(reconcileServers(old, sub([link('node3.provider.example')]))[0].id, old[0].id);
});

test('a JSON server the user renamed is found by its own config through a rotation', () => {
  const config = (name, host) => ({
    remarks: name,
    outbounds: [{ tag: 'proxy', protocol: 'vless',
      settings: { vnext: [{ address: host, port: 443, users: [{ id: '11111111-2222-3333-4444-555555555555', encryption: 'none' }] }] },
      streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName: host } } }]
  });
  const body = (a, b) => JSON.stringify([config('🇩🇪 Berlin', a), config('🇳🇱 Delft', b)]);
  const first = parseMany(body('a.example', 'b.example')).servers;
  assert.equal(first.length, 2);
  const old = first.map((s, i) => Object.assign({}, s, i ? {} : { name: 'Work', _edited: ['name'] }));
  const next = reconcileServers(old, parseMany(body('c.example', 'd.example')).servers);
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id));
  assert.equal(next[0].name, 'Work');
  assert.equal(next[0].address, 'c.example');
});

test('a panel that starts writing flags is renaming, not replacing', () => {
  const old = sub([XH + '#DE']);
  assert.equal(reconcileServers(old, sub([XH + '#🇩🇪 DE']))[0].id, old[0].id);
});

test('a name the user gave is theirs: the panel’s name finds the server through a rotation', () => {
  const [orig] = sub([slot('a.example', 's1') + '#DE-main']);
  const old = applyServerEdits(orig, { name: 'My exit' });
  const [next] = reconcileServers([old], sub([slot('b.example', 's2') + '#DE-main']));
  assert.equal(next.id, old.id);
  assert.equal(next.name, 'My exit');
  assert.equal(next.address, 'b.example');
});

test('a clean IP the user put on a server survives the panel rotating its address', () => {
  const [orig] = sub([slot('a.example', 's1') + '#DE-main']);
  const old = applyServerEdits(orig, { address: '104.16.1.1' });
  const [next] = reconcileServers([old], sub([slot('b.example', 's2') + '#DE-main']));
  assert.equal(next.id, old.id);
  assert.equal(next.address, '104.16.1.1');
});

test('a certificate pin goes with where it was learnt', () => {
  const tls = (host, sni) => `vless://u@${host}:443?security=tls&sni=${sni}&allowInsecure=1#DE`;
  const pinned = (l) => Object.assign(sub([l])[0], { certPin: 'ab'.repeat(32), certPinAt: '2026-11-03T00:00:00.000Z', certPinCheckedAt: 1 });
  const same = pinned(tls('a.example', 'a.example'));
  assert.equal(reconcileServers([same], sub([tls('a.example', 'a.example').replace('#DE', '#DE*')]))[0].certPin, same.certPin);
  for (const moved of [tls('b.example', 'a.example'), tls('a.example', 'b.example')]) {
    const old = pinned(tls('a.example', 'a.example'));
    const [next] = reconcileServers([old], sub([moved]));
    assert.equal(next.id, old.id);
    assert.equal(next.certPin, undefined, moved);
    assert.equal(next.certPinAt, undefined, moved);
  }
});

test('refresh after refresh of a rotating panel, every server keeps its id and takes the panel’s address', async () => {
  const body = (a, b) => [slot(a, 's-' + a) + '#🇩🇪-main', slot(b, 's-' + b) + '#🇳🇱-main'].join('\n');
  const { store, mgr } = harness({ bodies: [body('a.example', 'b.example'), body('c.example', 'd.example'), body('e.example', 'f.example')] });
  await mgr.refresh('sub1');
  const ids = store.servers.map(s => s.id);
  await mgr.refresh('sub1');
  await mgr.refresh('sub1');
  assert.deepEqual(store.servers.map(s => s.id), ids);
  assert.deepEqual(store.servers.map(s => s.address), ['e.example', 'f.example']);
});

test('servers that left the subscription go, new ones get their own fresh id', () => {
  const old = sub([XH + '#DE', TR + '#NL']);
  const extra = 'vless://uuid-new@n.example.com:443?security=tls#NEW';
  const fresh = sub([TR + '#NL', extra]);
  const newId = fresh[1].id;
  const next = reconcileServers(old, fresh);
  assert.deepEqual(next.map(s => s.id), [old[1].id, newId]);
});

test('duplicates in the fresh list never both claim one old id', () => {
  const old = sub([XH + '#DE']);
  const next = reconcileServers(old, sub([XH + '#DE', XH + '#DE']));
  assert.equal(next[0].id, old[0].id);
  assert.notEqual(next[1].id, old[0].id);
  assert.equal(new Set(next.map(s => s.id)).size, 2);
});

test('several servers sharing one identity are paired in order, one old id each', () => {
  // the same uuid/address/path twice, told apart only by the SNI — and the
  // remarks changed, so neither link matches exactly
  const a = XH.replace('sni=www.speedtest.net', 'sni=a.example');
  const b = XH.replace('sni=www.speedtest.net', 'sni=b.example');
  const old = sub([a + '#one', b + '#two']);
  const next = reconcileServers(old, sub([a + '#one*', b + '#two*']));
  assert.deepEqual(next.map(s => s.id), old.map(s => s.id));
  // an exact link beats an identity match even when it comes later in the list
  const swapped = reconcileServers(old, sub([XH + '#third', b + '#two']));
  assert.equal(swapped[1].id, old[1].id, 'b matched its own link exactly');
  assert.equal(swapped[0].id, old[0].id, 'the identity match takes what is left');
});

test('panel variants of one server (same host, port, uuid; another SNI) keep their own ids when reordered and retuned', () => {
  const a = XH.replace('sni=www.speedtest.net', 'sni=a.example');
  const b = XH.replace('sni=www.speedtest.net', 'sni=b.example');
  const old = sub([a + '#one', b + '#two']);
  // the panel reorders them AND changes the fingerprint: no link matches, even without its remark
  const retune = (l) => l.replace('fp=chrome', 'fp=firefox');
  const next = reconcileServers(old, sub([retune(b) + '#two', retune(a) + '#one']));
  assert.equal(next[0].id, old[1].id, 'the b.example variant is still b');
  assert.equal(next[1].id, old[0].id, 'the a.example variant is still a');
  // the same for REALITY keys and a vless flow
  const k1 = XH.replace('pbk=PUBKEY', 'pbk=KEY1'), k2 = XH.replace('pbk=PUBKEY', 'pbk=KEY2');
  const o2 = sub([k1 + '#k1', k2 + '#k2']);
  const n2 = reconcileServers(o2, sub([retune(k2) + '#k2', retune(k1) + '#k1']));
  assert.deepEqual(n2.map(s => s.id), [o2[1].id, o2[0].id]);
  const f1 = XH + '&flow=xtls-rprx-vision', f2 = XH;
  const o3 = sub([f1 + '#f1', f2 + '#f2']);
  const n3 = reconcileServers(o3, sub([retune(f2) + '#f2', retune(f1) + '#f1']));
  assert.deepEqual(n3.map(s => s.id), [o3[1].id, o3[0].id]);
});

test('the user’s own settings on a server survive the refresh', () => {
  const [orig] = sub([XH + '#DE']);
  const mask = { tcp: [{ type: 'fragment', settings: { packets: 'tlshello', lengths: ['100-200'], delays: ['10-20'] } }] };
  // set through the edit form, the way the app records an edit
  const old = applyServerEdits(orig, {
    name: 'My exit', engine: 'xray-pattn', fragment: 'tlshello,100-200,10-20', noise: 'faketls',
    network: 'xhttp', security: 'reality', sni: 'www.speedtest.net', pbk: 'PUBKEY', sid: 'ab12', fp: 'chrome', path: '/xh', host: '',
    finalMask: JSON.stringify(mask)
  });
  assert.deepEqual(old._edited, ['engine', 'finalMask', 'fragment', 'name', 'noise']);
  // learnt by the app on first use, never an edit
  old.certPin = 'ab11bf7ac877baa539294f5a3c864b8ed43e6fe3a9a8230fc2db7fff85c27fde';
  old.certPinAt = '2026-09-24T10:00:00.000Z';
  old.certPinCheckedAt = 1790000000000;

  const [next] = reconcileServers([old], sub([XH + '#DE%20%7C%209GB']));
  assert.equal(next.id, old.id);
  assert.equal(next.engine, 'xray-pattn');
  assert.equal(next.outbound._fragment, 'tlshello,100-200,10-20');
  assert.equal(next.outbound._noise, 'faketls');
  assert.deepEqual(next.outbound.streamSettings.finalmask, old.outbound.streamSettings.finalmask);
  assert.equal(next.certPin, old.certPin);
  assert.equal(next.certPinAt, old.certPinAt);
  assert.equal(next.certPinCheckedAt, old.certPinCheckedAt);
  assert.equal(next.name, 'My exit', 'a rename is the user’s');
  assert.equal(next.subId, 'sub1');
  assert.equal(next.raw, XH + '#DE%20%7C%209GB', 'the link itself is the provider’s');
});

test('cipherSuites edited on a TLS server survive; a WireGuard server keeps its edited DNS', () => {
  const tls = 'vless://u@c.example.com:443?security=tls&sni=c.example.com&fp=unsafe#C';
  const [orig] = sub([tls]);
  const old = applyServerEdits(orig, { cipherSuites: 'TLS_AES_128_GCM_SHA256', network: 'tcp', security: 'tls', sni: 'c.example.com', fp: 'unsafe' });
  const [next] = reconcileServers([old], sub([tls]));
  assert.equal(next.outbound.streamSettings.tlsSettings.cipherSuites, 'TLS_AES_128_GCM_SHA256');

  const wg = 'wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32#W';
  const [w] = sub([wg]);
  const ow = applyServerEdits(w, { dns: '192.168.160.1, acme-corp.example' });
  const [nw] = reconcileServers([ow], sub([wg]));
  assert.equal(nw.id, ow.id);
  assert.deepEqual(nw.dns, ['192.168.160.1']);
  assert.deepEqual(nw.dnsDomains, ['acme-corp.example']);
});

test('what the user did not touch follows the provider — a new fragment, name or engine in the link goes through', () => {
  const [old] = sub([XH + '&fragment=tlshello,1-2,1-2&engine=xray-pattn#DE']);
  const [next] = reconcileServers([old], sub([XH + '&fragment=tlshello,5-9,5-9#DE-renamed']));
  assert.equal(next.id, old.id);
  assert.equal(next.outbound._fragment, 'tlshello,5-9,5-9', 'the provider changed its own fragment');
  assert.equal(next.name, 'DE-renamed', 'the provider renamed a server the user never renamed');
  assert.equal('engine' in next, false, 'the provider dropped its engine hint');
});

test('a value the user changed wins over the panel retuning the same field', () => {
  const [orig] = sub([XH + '&fragment=tlshello,1-2,1-2&noise=random&engine=xray-pattn#DE']);
  const old = applyServerEdits(orig, { fragment: 'tlshello,100-200,10-20', noise: 'faketls', engine: 'sing-box' });   // edited in the form
  const [next] = reconcileServers([old], sub([XH + '&fragment=tlshello,5-9,5-9&noise=rand:10-20:0&engine=xray#DE']));
  assert.equal(next.outbound._fragment, 'tlshello,100-200,10-20');
  assert.equal(next.outbound._noise, 'faketls');
  assert.equal(next.engine, 'sing-box');
  // and one the user left alone takes the panel's new value in the same refresh
  const [orig2] = sub([XH + '&fragment=tlshello,1-2,1-2&noise=random#DE']);
  const old2 = applyServerEdits(orig2, { noise: 'faketls' });
  const [n2] = reconcileServers([old2], sub([XH + '&fragment=tlshello,5-9,5-9&noise=rand:10-20:0#DE']));
  assert.equal(n2.outbound._fragment, 'tlshello,5-9,5-9', 'untouched: the panel’s');
  assert.equal(n2.outbound._noise, 'faketls', 'edited: the user’s');
});

/* --------------- connection fields the user edited (review fix 1) --------------- */

/** Every field the edit form sends for a vless/vmess/trojan server (app.js #editSave), from the record. */
function form(s, over) {
  const st = s.outbound.streamSettings;
  const t = st.tlsSettings || st.realitySettings || {};
  const ws = st.wsSettings;
  const path = ws ? ws.path : (st.xhttpSettings ? st.xhttpSettings.path : '');
  const host = ws ? ws.headers.Host : (st.xhttpSettings ? st.xhttpSettings.host : '');
  return Object.assign({
    name: s.name, address: s.address, port: String(s.port), fragment: s.outbound._fragment || '', noise: s.outbound._noise || '',
    engine: s.engine || 'xray', network: st.network, security: st.security, sni: t.serverName || '', host: host || '',
    path: path || '', serviceName: path || '', fp: t.fingerprint || 'chrome', pbk: t.publicKey || '', sid: t.shortId || '',
    allowInsecure: false, cipherSuites: '', finalMask: ''
  }, over || {});
}

test('an address the user swapped in (a clean Cloudflare IP) survives the refresh; what the panel changed still comes through', () => {
  const [orig] = sub([XH + '#DE 12GB']);
  const old = applyServerEdits(orig, form(orig, { address: '104.16.1.1' }));
  assert.equal(old.outbound.settings.vnext[0].address, '104.16.1.1');
  // the panel rewrote the remark AND changed the SNI: no link matches exactly
  const moved = XH.replace('sni=www.speedtest.net', 'sni=www.microsoft.com');
  const [next] = reconcileServers([old], sub([moved + '#DE 11GB']));
  assert.equal(next.id, old.id, 'matched by what the panel said it was, not by the edited address');
  assert.equal(next.address, '104.16.1.1');
  assert.equal(next.outbound.settings.vnext[0].address, '104.16.1.1', 'the outbound dials the user’s address');
  assert.equal(next.outbound.streamSettings.realitySettings.serverName, 'www.microsoft.com', 'the SNI was the panel’s to change');
  assert.equal(next.name, 'DE 11GB');
  assert.equal(next.raw, moved + '#DE 11GB');
});

test('port, SNI, Host and path the user edited survive the refresh', () => {
  const [orig] = sub([TR + '#NL']);
  const old = applyServerEdits(orig, form(orig, { port: '2053', sni: 'front.example.com', host: 'real.example.com', path: '/mine' }));
  const [next] = reconcileServers([old], sub([TR + '#NL 2']));
  assert.equal(next.id, old.id);
  assert.equal(next.port, 2053);
  assert.equal(next.outbound.settings.servers[0].port, 2053);
  const st = next.outbound.streamSettings;
  assert.equal(st.tlsSettings.serverName, 'front.example.com');
  assert.deepEqual(st.wsSettings, { path: '/mine', headers: { Host: 'real.example.com' } });
  assert.equal(next.outbound.settings.servers[0].password, 'pw');
});

test('a connection field the user never edited follows the panel — an address change included', () => {
  const [old] = sub([TR + '#NL']);
  const newPath = TR.replace('path=%2Ftr', 'path=%2Fnew');
  const [n1] = reconcileServers([old], sub([newPath.replace('sni=t.example.com', 'sni=u.example.com') + '#NL']));
  assert.equal(n1.outbound.streamSettings.tlsSettings.serverName, 'u.example.com');
  // the panel moved the server: the address is part of what a server IS, so
  // this is the panel's new server — at its new address, nothing stale carried
  const [n2] = reconcileServers([old], sub([TR.replace('t.example.com:443', 'moved.example.com:443') + '#NL']));
  assert.equal(n2.address, 'moved.example.com');
  assert.equal(n2.outbound.settings.servers[0].address, 'moved.example.com');
});

test('a user edit to a credential or a WireGuard field is kept too; a field the parser only now fills is not mistaken for one', () => {
  const [ss] = sub(['ss://' + Buffer.from('aes-256-gcm:old-pass').toString('base64') + '@ss.example.com:8388#S']);
  const ssOld = applyServerEdits(ss, { password: 'my-pass' });
  const [ssNext] = reconcileServers([ssOld], sub(['ss://' + Buffer.from('aes-256-gcm:old-pass').toString('base64') + '@ss.example.com:8388#S2']));
  assert.equal(ssNext.id, ssOld.id);
  assert.equal(ssNext.outbound.settings.servers[0].password, 'my-pass');

  const wg = 'wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32&mtu=1420#W';
  const [w] = sub([wg]);
  const wOld = applyServerEdits(w, { mtu: '1280', allowedIPs: '10.0.0.0/8' });
  const [wNext] = reconcileServers([wOld], sub([wg.replace('#W', '#W2')]));
  assert.equal(wNext.outbound.settings.mtu, 1280);
  assert.deepEqual(wNext.outbound.settings.peers[0].allowedIPs, ['10.0.0.0/8']);

  // stored before httpupgrade had settings of its own: that empty path is the
  // old parser's, not the user's — the refresh repairs the server
  const hu = 'vless://u@h.example.com:443?type=httpupgrade&security=tls&sni=cdn.example.com&path=%2Fup&host=cdn.example.com#HU';
  const [h] = sub([hu]);
  delete h.outbound.streamSettings.httpupgradeSettings;
  const [hNext] = reconcileServers([h], sub([hu]));
  assert.deepEqual(hNext.outbound.streamSettings.httpupgradeSettings, { path: '/up', host: 'cdn.example.com' });
});

test('a legacy record (no recorded edits) holding an older parser’s output comes out as today’s parse', () => {
  // what older versions stored for these links: not edits, mistakes
  const [ws] = sub([TR + '#NL']);
  ws.outbound.streamSettings.wsSettings = { path: '/legacy', headers: { Host: 'legacy.example.com' } };
  ws.outbound.streamSettings.tlsSettings.serverName = 'legacy.example.com';
  const rawLink = 'vless://11111111-2222-3333-4444-555555555555@t.example.com:80?type=raw&headerType=http&path=%2Fa&host=t.com#R';
  const [raw] = sub([rawLink]);
  raw.outbound.streamSettings = { network: 'raw', security: 'none' };
  const [nWs, nRaw] = reconcileServers([ws, raw], sub([TR + '#NL', rawLink]));
  assert.equal(nWs.id, ws.id);
  assert.deepEqual(nWs.outbound.streamSettings.wsSettings, { path: '/tr', headers: { Host: 't.example.com' } });
  assert.equal(nWs.outbound.streamSettings.tlsSettings.serverName, 't.example.com');
  assert.equal(nRaw.id, raw.id);
  assert.deepEqual(nRaw.outbound.streamSettings.tcpSettings.header.request, { path: ['/a'], headers: { Host: ['t.com'] } });
  assert.equal('_edited' in nWs, false);
});

test('recorded edits keep being carried refresh after refresh, and only they are recorded', () => {
  const [orig] = sub([XH + '#DE 12GB']);
  const old = applyServerEdits(orig, form(orig, { address: '104.16.1.1' }));
  const [n1] = reconcileServers([old], sub([XH + '#DE 11GB']));
  assert.deepEqual(n1._edited, ['address']);
  const [n2] = reconcileServers([n1], sub([XH.replace('fp=chrome', 'fp=firefox') + '#DE 10GB']));
  assert.equal(n2.id, old.id);
  assert.equal(n2.address, '104.16.1.1');
  assert.equal(n2.outbound.streamSettings.realitySettings.fingerprint, 'firefox');
  assert.deepEqual(n2._edited, ['address']);
});

test('a panel moving the server from REALITY to TLS gets the user’s address, never their SNI, fingerprint or REALITY keys', () => {
  const [orig] = sub([XH + '#DE']);   // xhttp + REALITY
  const old = applyServerEdits(orig, form(orig, { address: '104.16.1.1', sni: 'mine.example.com', fp: 'safari', pbk: 'MYKEY', sid: 'ffff' }));
  assert.deepEqual(old._edited, ['address', 'fp', 'pbk', 'sid', 'sni']);
  // the panel moved the same user and path to plain TLS (matched on the loose pass)
  const tls = XH.replace('security=reality', 'security=tls').replace('sni=www.speedtest.net', 'sni=panel.example.com').replace('&pbk=PUBKEY&sid=ab12', '');
  const [next] = reconcileServers([old], sub([tls + '#DE']));
  assert.equal(next.id, old.id);
  assert.equal(next.address, '104.16.1.1', 'the address is still the user’s');
  assert.equal(next.outbound.settings.vnext[0].address, '104.16.1.1');
  const st = next.outbound.streamSettings;
  assert.equal(st.security, 'tls');
  assert.equal(st.realitySettings, undefined);
  assert.equal(st.tlsSettings.serverName, 'panel.example.com', 'the REALITY SNI does not follow into a TLS handshake');
  assert.equal(st.tlsSettings.fingerprint, 'chrome', 'nor the fingerprint');
  assert.deepEqual(next._edited, ['address']);
  // a transport change under the same name is the same slot of the panel: the address goes across, nothing else
  const [ws] = reconcileServers([old], sub([XH.replace('type=xhttp', 'type=ws') + '#DE']));
  assert.equal(ws.id, old.id);
  assert.equal(ws.address, '104.16.1.1');
  assert.deepEqual(ws._edited, ['address']);
  // under another name it is another server altogether: nothing of the user's reaches it
  const [other] = reconcileServers([old], sub([XH.replace('type=xhttp', 'type=ws') + '#NL']));
  assert.notEqual(other.id, old.id);
  assert.equal(other.address, 'x.example.com');
});

test('after a handshake change only what was carried stays recorded: the panel’s next SNI change wins', () => {
  const [orig] = sub([XH + '#DE']);   // REALITY
  const old = applyServerEdits(orig, form(orig, { address: '104.16.1.1', sni: 'mine.example.com', pbk: 'MYKEY' }));
  const tls = XH.replace('security=reality', 'security=tls').replace('sni=www.speedtest.net', 'sni=panel.example.com').replace('&pbk=PUBKEY&sid=ab12', '');
  const [n1] = reconcileServers([old], sub([tls + '#DE']));
  assert.deepEqual(n1._edited, ['address']);
  // same handshake now; the panel changes its TLS SNI
  const [n2] = reconcileServers([n1], sub([tls.replace('sni=panel.example.com', 'sni=panel2.example.com') + '#DE']));
  assert.equal(n2.id, old.id);
  assert.equal(n2.outbound.streamSettings.tlsSettings.serverName, 'panel2.example.com');
  assert.equal(n2.address, '104.16.1.1');
  assert.deepEqual(n2._edited, ['address']);
});

test('a recorded field the fresh server has no place for is not kept as recorded', () => {
  const tlsLink = 'vless://u@c.example.com:443?type=ws&security=tls&sni=c.example.com&fp=unsafe&path=%2Fw#C';
  const [orig] = sub([tlsLink]);
  const old = applyServerEdits(orig, { cipherSuites: 'TLS_AES_128_GCM_SHA256', network: 'ws', security: 'tls', sni: 'c.example.com', fp: 'unsafe', path: '/w' });
  assert.deepEqual(old._edited, ['cipherSuites']);
  const reality = tlsLink.replace('security=tls', 'security=reality') + '&pbk=K&sid=01';
  const [next] = reconcileServers([old], sub([reality]));
  assert.equal(next.outbound.streamSettings.tlsSettings, undefined);
  assert.equal('_edited' in next, false, 'cipherSuites has no TLS settings to live in');
});

test('a rename proven against the old link is recorded the first time it is carried', () => {
  const [old] = sub([XH + '#DE 12GB']);
  old.name = 'My exit';   // renamed by an app version that recorded nothing
  const [n1] = reconcileServers([old], sub([XH + '#DE 11GB']));
  assert.equal(n1.name, 'My exit');
  assert.deepEqual(n1._edited, ['name']);
  const [n2] = reconcileServers([n1], sub([XH + '#DE 10GB']));
  assert.equal(n2.name, 'My exit');
  assert.deepEqual(n2._edited, ['name']);
});

test('a field released back to the link follows the panel again', () => {
  const [orig] = sub([TR + '#NL']);
  const a = applyServerEdits(orig, form(orig, { sni: 'front.example.com' }));
  const b = applyServerEdits(a, form(a, { sni: 't.example.com' }));   // back to the link's own SNI
  assert.equal('_edited' in b, false);
  const [next] = reconcileServers([b], sub([TR.replace('sni=t.example.com', 'sni=u.example.com') + '#NL']));
  assert.equal(next.outbound.streamSettings.tlsSettings.serverName, 'u.example.com');
});

test('a panel moving the server from TLS to REALITY gets the user’s address, never their TLS SNI or fingerprint', () => {
  const tlsLink = 'vless://11111111-2222-3333-4444-555555555555@x.example.com:443?type=ws&security=tls&sni=x.example.com&fp=chrome&path=%2Fw&host=x.example.com';
  const [orig] = sub([tlsLink + '#T']);
  const old = applyServerEdits(orig, Object.assign(form(orig), { address: '104.16.1.1', sni: 'front.example.com', fp: 'firefox' }));
  const reality = tlsLink.replace('security=tls', 'security=reality').replace('sni=x.example.com', 'sni=www.speedtest.net') + '&pbk=PANELKEY&sid=cd34';
  const [next] = reconcileServers([old], sub([reality + '#T']));
  assert.equal(next.id, old.id);
  assert.equal(next.address, '104.16.1.1');
  assert.deepEqual(next.outbound.streamSettings.realitySettings, {
    serverName: 'www.speedtest.net', fingerprint: 'chrome', publicKey: 'PANELKEY', shortId: 'cd34', spiderX: ''
  });
});

test('a connection field the user cleared in the form stays cleared across refreshes', () => {
  const wg = 'wireguard://K@wg.example.com:51820?publickey=P&presharedkey=PSK&address=10.0.0.5%2F32#W';
  const [w] = sub([wg]);
  const wOld = applyServerEdits(w, { presharedKey: '' });
  assert.deepEqual(wOld._edited, ['presharedKey']);
  const [wNext] = reconcileServers([wOld], sub([wg + '2']));
  assert.equal('preSharedKey' in wNext.outbound.settings.peers[0], false);
  const [w2] = reconcileServers([wNext], sub([wg + '3']));
  assert.equal('preSharedKey' in w2.outbound.settings.peers[0], false, 'and the next refresh too');

  const [r] = sub([XH + '#R']);
  const rOld = applyServerEdits(r, form(r, { sid: '' }));
  const [rNext] = reconcileServers([rOld], sub([XH + '#R2']));
  assert.equal(rNext.outbound.streamSettings.realitySettings.shortId, '');
  assert.equal(rNext.outbound.streamSettings.realitySettings.publicKey, 'PUBKEY', 'what the user did not clear is the panel’s');

  const [t] = sub([TR + '#NL']);
  const tOld = applyServerEdits(t, form(t, { path: '' }));   // the form's "no path" is the root
  assert.equal(tOld.outbound.streamSettings.wsSettings.path, '/');
  const [tNext] = reconcileServers([tOld], sub([TR + '#NL2']));
  assert.equal(tNext.outbound.streamSettings.wsSettings.path, '/');
});

test('engine, fragment and noise follow recorded edits only: a stored value that is not today’s parse is replaced; one the user set through the app survives', () => {
  const link = XH + '&fragment=tlshello,5-9,5-9&noise=random&engine=xray-pattn#DE';
  // an old record whose markers differ from what its link parses to today, with no recorded edit
  const [legacy] = sub([link]);
  legacy.outbound._fragment = '1,1,1';
  legacy.outbound._noise = 'str:old:0';
  legacy.engine = 'sing-box';
  const [n1] = reconcileServers([legacy], sub([link]));
  assert.equal(n1.outbound._fragment, 'tlshello,5-9,5-9');
  assert.equal(n1.outbound._noise, 'random');
  assert.equal(n1.engine, 'xray-pattn');
  assert.equal('_edited' in n1, false);
  // the same values set through the edit form are the user's
  const [orig] = sub([link]);
  const mine = applyServerEdits(orig, { fragment: '1,1,1', noise: 'str:old:0', engine: 'sing-box' });
  assert.deepEqual(mine._edited, ['engine', 'fragment', 'noise']);
  const [n2] = reconcileServers([mine], sub([link.replace('fragment=tlshello,5-9,5-9', 'fragment=tlshello,6-8,6-8')]));
  assert.equal(n2.outbound._fragment, '1,1,1');
  assert.equal(n2.outbound._noise, 'str:old:0');
  assert.equal(n2.engine, 'sing-box');
  assert.deepEqual(n2._edited, ['engine', 'fragment', 'noise']);
});

test('an ss record the old %3D decode garbled comes out as today’s parse after the first refresh', () => {
  const b64pad = Buffer.from('aes-256-gcm:pass').toString('base64');   // 16 bytes → "==" padding
  assert.ok(b64pad.endsWith('=='));
  const link = 'ss://' + b64pad.replace(/=/g, '%3D') + '@ss.example.com:8388#S';
  const [old] = sub([link]);
  old.outbound.settings.servers[0].password = 'pass\r��';   // what the raw-base64 decode stored
  const [next] = reconcileServers([old], sub([link]));
  assert.equal(next.id, old.id);
  assert.equal(next.outbound.settings.servers[0].method, 'aes-256-gcm');
  assert.equal(next.outbound.settings.servers[0].password, 'pass');
});

test('an SS-2022 server the old parser garbled is repaired by the refresh, not "kept as the user’s"', () => {
  const link = 'ss://2022-blake3-aes-128-gcm:YctPZ6U7xPPcU%2Bgp3u%2BO0A%3D%3D@1.2.3.4:8388#x';
  const [old] = sub([link]);
  // what the parser before this fix stored: base64-decoded plain text on both sides of the colon
  old.outbound.settings.servers[0].method = '�M��Z';
  old.outbound.settings.servers[0].password = '�M��Zp';
  const [next] = reconcileServers([old], sub([link]));
  assert.equal(next.id, old.id);
  assert.equal(next.outbound.settings.servers[0].method, '2022-blake3-aes-128-gcm');
  assert.equal(next.outbound.settings.servers[0].password, 'YctPZ6U7xPPcU+gp3u+O0A==');
});

test('a setting the user cleared stays cleared', () => {
  const [orig] = sub([XH + '&fragment=tlshello,1-2,1-2#DE']);
  const old = applyServerEdits(orig, { fragment: '' });   // "Hide SNI" switched off in the edit form
  assert.deepEqual(old._edited, ['fragment']);
  const [next] = reconcileServers([old], sub([XH + '&fragment=tlshello,1-2,1-2#DE']));
  assert.equal('_fragment' in next.outbound, false);
});

test('an old server whose link no longer parses still hands over its id and its recorded settings', () => {
  const [orig] = sub([XH + '#DE']);
  const old = applyServerEdits(orig, { engine: 'xray-pattn' });
  const odd = Object.assign({}, old, { raw: 'not a link', outbound: Object.assign({}, old.outbound, { _noise: 'faketls' }) });
  const [next] = reconcileServers([odd], sub([XH + '#DE-2']));
  assert.equal(next.id, old.id, 'matched by identity');
  assert.equal(next.engine, 'xray-pattn', 'a recorded edit needs no link to compare with');
  assert.equal('_noise' in next.outbound, false, 'an unrecorded value is not the user’s');
  assert.equal(next.name, 'DE-2', 'a rename cannot be proven, so the provider’s name is taken');
});

test('reconcileServers is pure', () => {
  const old = sub([XH + '#DE']);
  old[0].engine = 'xray-pattn';
  const fresh = sub([XH + '#DE2']);
  const o = JSON.stringify(old), f = JSON.stringify(fresh);
  reconcileServers(old, fresh);
  assert.equal(JSON.stringify(old), o);
  assert.equal(JSON.stringify(fresh), f);
});

/* ------------------------------ SubscriptionManager.refresh ------------------------------ */

test('refresh keeps ids and leaves manual servers and other subscriptions alone', async () => {
  const mine = sub([XH + '#DE 12GB', TR + '#NL 12GB']);
  const manual = parseLink(XH + '#manual copy');          // same link, no subId
  const other = sub([XH + '#other sub'], 'sub2');
  const { store, mgr } = harness({
    servers: [manual, ...mine, ...other],
    subs: [{ id: 'sub1', url: 'https://a' }, { id: 'sub2', url: 'https://b' }],
    bodies: [[XH + '#DE 11GB', TR + '#NL 11GB'].join('\n')]
  });
  const r = await mgr.refresh('sub1');
  assert.equal(r.added, 2);
  const ids = store.servers.map(s => s.id);
  // in their place since plan 06 I5 — they used to move to the end, after sub2's
  assert.deepEqual(ids, [manual.id, mine[0].id, mine[1].id, other[0].id]);
  assert.equal(store.servers.find(s => s.id === manual.id).name, 'manual copy');
  assert.equal(store.subs.find(s => s.id === 'sub1').serverCount, 2);
});

test('a subscription removed while its refresh was on the network stays removed, servers and all', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const store = { subs: [{ id: 'sub1', url: 'https://a' }, { id: 'sub2', url: 'https://b', serverCount: 7 }], servers: sub([TR + '#NL'], 'sub2') };
  const mgr = new SubscriptionManager({
    getSubs: () => JSON.parse(JSON.stringify(store.subs)),
    setSubs: (a) => { store.subs = a; },
    getServers: () => JSON.parse(JSON.stringify(store.servers)),
    setServers: (a) => { store.servers = a; },
    fetch: async (url, subId) => { await gate; return { servers: sub([XH + '#DE'], subId), errors: [], usage: null }; }
  });
  const pending = mgr.refresh('sub1');
  mgr.remove('sub1');
  store.subs[0].serverCount = 8;   // another refresh of sub2 landed meanwhile
  release();
  await assert.rejects(pending, /subscription not found/);
  assert.deepEqual(store.subs.map(s => s.id), ['sub2'], 'not resurrected');
  assert.equal(store.subs[0].serverCount, 8, 'the other subscription’s newer record is not overwritten');
  assert.equal(store.servers.some(s => s.subId === 'sub1'), false);
});

test('the owner’s plan still routes through the subscription server after two refreshes', async () => {
  // advanced routing ON: corporate ranges → chain [xhttp (from the sub) → corporate WireGuard],
  // default = the same xhttp server. The ids in the rule, the chain and the
  // default were chosen before the refresh; the refresh must not orphan them.
  const [xh] = sub([XH + '#DE | 12GB']);
  const wg = Object.assign(JSON.parse(JSON.stringify(F.WG_CORP)), { id: 'wg-corp' });
  const { store, mgr } = harness({
    servers: [xh, wg],
    bodies: [XH + '#DE | 11GB', XH + '#DE | 10GB']
  });
  const chain = { id: 'acme', members: [xh.id, wg.id] };
  const rules = [{ type: 'ip', value: '192.168.0.0/16, 10.0.0.0/8, 192.168.45.0/24', target: 'chain:acme' }];
  await mgr.refresh('sub1');
  await mgr.refresh('sub1');

  const byId = Object.fromEntries(store.servers.map(s => [s.id, s]));
  assert.ok(byId[xh.id], 'the id the chain and the default hold still exists');
  const plan = {
    mode: 'advanced', serversById: byId,
    chainsById: { acme: chain.members.map(id => byId[id]).filter(Boolean) }, chain: [],
    rules, def: xh.id
  };
  assert.equal(plan.chainsById.acme.length, 2, 'the chain did not lose its first hop');
  const c = buildConfig(plan, F.settings({ routingMode: 'bypass-ir' }));
  const catchAll = c.routing.rules.at(-1);
  assert.equal(catchAll.outboundTag, 'out-' + xh.id, 'the default is the proxy, not direct');
  const corp = c.routing.rules.find(r => Array.isArray(r.ip) && r.ip.includes('192.168.45.0/24'));
  assert.equal(corp.outboundTag, 'out-chain-acme');
  const exit = c.outbounds.find(o => o.tag === 'out-chain-acme');
  assert.equal(exit.protocol, 'wireguard');
  assert.equal(exit.streamSettings.sockopt.dialerProxy, 'out-chain-acme-h0', 'the WireGuard still rides the xhttp hop');
});

/* ------------------------------ a refresh that yields nothing ------------------------------ */

// A captive portal after a 302, an empty body, a panel's error page, a format
// we do not read: zero servers. That used to delete every server of the
// subscription, silently, on the hourly timer — the connected one included.
test('a refresh with zero usable servers keeps the old list and reports an error', async () => {
  for (const body of [
    '<html><body>Please log in to the hotel Wi-Fi</body></html>',
    '',
    '{"error":"subscription expired"}',
    'tuic://u:p@t.example.com:443#T'
  ]) {
    const mine = sub([XH + '#DE', TR + '#NL']);
    const subs = [{ id: 'sub1', url: 'https://a', serverCount: 2, lastUpdated: 1234 }];
    const { store, mgr, updates } = harness({ servers: mine, subs, bodies: [body] });
    const before = JSON.stringify(store.servers);
    const t0 = Date.now();
    await assert.rejects(mgr.refresh('sub1'), /no usable servers/, JSON.stringify(body));
    assert.equal(JSON.stringify(store.servers), before, 'servers untouched');
    // the record keeps what it said, and (plan 06 I9, as Android's SubRefresh.failed) remembers the attempt
    const { lastTried, lastError, ...rest } = store.subs[0];
    assert.deepEqual([rest], subs, 'the subscription record otherwise untouched');
    assert.ok(lastTried >= t0, 'the failed attempt is remembered: auto-update waits out the interval');
    assert.match(lastError, /no usable servers/);
    assert.equal(updates.length, 0);
  }
});

test('refreshAll reports the empty subscription as failed and still refreshes the others', async () => {
  const { store, mgr } = harness({
    servers: sub([XH + '#DE']).concat(sub([TR + '#NL'], 'sub2')),
    subs: [{ id: 'sub1', url: 'https://a' }, { id: 'sub2', url: 'https://b' }],
    bodies: ['<html>portal</html>', TR + '#NL2']
  });
  const r = await mgr.refreshAll();
  assert.deepEqual(r.map(x => x.ok), [false, true]);
  assert.match(r[0].error, /no usable servers/);
  assert.equal(store.servers.filter(s => s.subId === 'sub1').length, 1);
  assert.equal(store.servers.find(s => s.subId === 'sub2').name, 'NL2');
});

/* ------------------------------ fetch limits ------------------------------ */

const http = require('node:http');
const { fetchUrl, redirectTarget, MAX_BODY_BYTES } = require('../src/main/subscription');

/** A local server on an ephemeral port that can be closed with its sockets still open. */
function serve(handler) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const srv = http.createServer(handler);
    srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    srv.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${srv.address().port}`,
      close: () => new Promise(r => { for (const s of sockets) s.destroy(); srv.close(() => r()); })
    }));
  });
}

test('the body is capped: 8 MB by default, refused when the header or the bytes go over', async () => {
  assert.equal(MAX_BODY_BYTES, 8 * 1024 * 1024);
  const big = Buffer.alloc(5000, 'a');
  const s = await serve((req, res) => {
    if (req.url === '/declared') { res.writeHead(200, { 'Content-Length': String(big.length) }); res.end(big); return; }
    res.writeHead(200);   // chunked: no length to check up front
    res.write(big.subarray(0, 2500));
    setTimeout(() => res.end(big.subarray(2500)), 20);
  });
  try {
    await assert.rejects(fetchUrl(s.url + '/declared', { maxBytes: 4000 }), /too large/);
    await assert.rejects(fetchUrl(s.url + '/chunked', { maxBytes: 4000 }), /too large/);
    const ok = await fetchUrl(s.url + '/chunked', { maxBytes: 6000 });
    assert.equal(ok.body.length, 5000);
  } finally { await s.close(); }
});

test('the whole fetch has a deadline — a server trickling bytes never trips the idle timeout', async () => {
  let timer;
  const s = await serve((req, res) => {
    res.writeHead(200);
    timer = setInterval(() => res.write('a'), 30);
  });
  try {
    const t0 = Date.now();
    await assert.rejects(fetchUrl(s.url, { timeout: 5000, deadline: 250 }), /took too long/);
    assert.ok(Date.now() - t0 < 2000, 'gave up at the deadline, not at the idle timeout');
  } finally { clearInterval(timer); await s.close(); }
});

test('redirects: relative and same-scheme are followed; https → http is refused', () => {
  assert.equal(redirectTarget('https://a.example/sub', '/other'), 'https://a.example/other');
  assert.equal(redirectTarget('https://a.example/sub', 'https://b.example/x'), 'https://b.example/x');
  assert.equal(redirectTarget('http://a.example/sub', 'https://b.example/x'), 'https://b.example/x', 'an upgrade is fine');
  assert.equal(redirectTarget('http://a.example/sub', 'http://b.example/x'), 'http://b.example/x');
  assert.throws(() => redirectTarget('https://a.example/sub', 'http://portal.example/login'), /https to http/);
  assert.throws(() => redirectTarget('https://a.example/sub', 'HTTP://portal.example/login'), /https to http/);
  assert.throws(() => redirectTarget('https://a.example/sub', 'ftp://x.example/'), /redirect/);
});

/*
 * The same decisions from the fixture Android's SubscriptionsTest reads too
 * (tests/fixtures/subscription/redirects.json): the phone's OkHttp followed
 * every redirect itself, an https subscription sent to plain http included
 * (KI-077). Five hops at most, on both.
 */
test('redirects: the shared fixture — what is followed, what is refused, at most five hops', async () => {
  const fx = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures/subscription/redirects.json'), 'utf8'));
  assert.ok(fx.follow.length && fx.refuse.length);
  for (const c of fx.follow) assert.equal(redirectTarget(c.from, c.location), c.to, `${c.from} → ${c.location}`);
  for (const c of fx.refuse) {
    assert.throws(() => redirectTarget(c.from, c.location), (e) => e.message.includes(c.error), `${c.from} → ${c.location}`);
  }
  // /n answers a redirect to /n-1, /0 the body: maxRedirects hops are followed, one more is refused
  const s = await serve((req, res) => {
    const n = parseInt(req.url.slice(1), 10) || 0;
    if (n > 0) { res.writeHead(302, { Location: '/' + (n - 1) }); res.end(); return; }
    res.writeHead(200); res.end('ok');
  });
  try {
    assert.equal((await fetchUrl(`${s.url}/${fx.maxRedirects}`)).body, 'ok');
    await assert.rejects(fetchUrl(`${s.url}/${fx.maxRedirects + 1}`), /too many redirects/);
  } finally { await s.close(); }
});

test('an automatic refresh that fails is handed to onError, not swallowed; one that works still reaches onUpdate', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({
    subs: [
      { id: 'sub1', name: 'S', url: 'https://sub.example/x', autoUpdate: true },
      { id: 'sub2', name: 'Off', url: 'https://b', autoUpdate: false },
      { id: 'sub3', name: 'Fine', url: 'https://c', autoUpdate: true }
    ],
    bodies: [new Error('Client network socket disconnected before secure TLS connection was established'), XH + '#DE']
  });
  const failed = [];
  h.mgr.opts.onError = (sub, e) => failed.push([sub.id, e.message]);
  h.mgr.startAuto(5);
  t.mock.timers.tick(5 * 60 * 1000);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  h.mgr.stopAuto();
  assert.deepEqual(failed, [['sub1', 'Client network socket disconnected before secure TLS connection was established']]);
  assert.deepEqual(h.updates, [{ added: 1, errors: 0, unread: {} }]);
});

test('the desktop and the headless service both say a failed automatic refresh: a log line and the subs-updated event with the error', () => {
  // main.js needs Electron and service.js builds a live service: read as text, the two mirrors compared
  const { sliceBetween } = require('./hostSource');
  const wiring = (file) => sliceBetween(file, 'new SubscriptionManager({', '\n  });', { exclusive: true }).split('\n').map(l => l.trim()).join('\n');
  const main = wiring('main');
  assert.match(main, /onError: \(sub, e\) => \{\n\s*send\('log', \{ line: `Subscription "\$\{sub\.name\}" could not be updated automatically: \$\{e\.message\}`, level: 'warn' \}\);\n\s*send\('subs-updated', \{ sub, info: \{ error: e\.message \}, servers: store\.get\('servers', \[\]\), subs: store\.get\('subscriptions', \[\]\) \}\);/);
  assert.equal(main, wiring('service'), 'service.js mirrors main.js');
});

test('a redirect chain is followed, and the body arrives whole', async () => {
  const s = await serve((req, res) => {
    if (req.url === '/a') { res.writeHead(302, { Location: '/b' }); res.end(); return; }
    res.writeHead(200);
    res.end('vless://u@a.example.com:443#A');
  });
  try {
    const r = await fetchUrl(s.url + '/a');
    assert.equal(r.body, 'vless://u@a.example.com:443#A');
  } finally { await s.close(); }
});

/* ------------------------------ JSON subscriptions ------------------------------ */
// A panel answers this app's User-Agent with an array of full Xray configs
// (docs/superpowers/specs/2026-10-08-json-configs-design.md): read through the
// same fetch and parse path, and refreshed like links — the same server keeps
// its id and what the user set on it.

const JSON_SUB = require('fs').readFileSync(require('path').join(__dirname, 'fixtures/json/xray-subscription.json'), 'utf8');
const { fetchSubscription } = require('../src/main/subscription');

test('a JSON subscription body through the fetch path: five servers, the info rows neither servers nor errors', async () => {
  const s = await serve((req, res) => {
    // the agent such panels answer with JSON: a subscription set to it (plan 06 I1)
    assert.equal(req.headers['user-agent'], 'XrayClient/1.0 (subscription)');
    res.writeHead(200, { 'Content-Type': 'application/json', 'Subscription-Userinfo': 'upload=1; download=2; total=10737418240; expire=1800000000' });
    res.end(JSON_SUB);
  });
  try {
    const r = await fetchSubscription(s.url + '/sub/x', 'sub1', { userAgent: 'xrayclient' });
    assert.deepEqual(r.errors, []);
    assert.equal(r.servers.length, 5);
    assert.deepEqual(r.servers.map((x) => [x.source, x.subId, x.protocol]), Array(5).fill(['json', 'sub1', 'vless']));
    assert.deepEqual(r.usage, { upload: 1, download: 2, total: 10737418240, expire: 1800000000 });
  } finally { await s.close(); }
});

test('a JSON subscription refreshed with one config’s remarks changed keeps every id, the user’s rename, raw mode and edited config', async () => {
  const next = JSON.parse(JSON_SUB);
  next[3].remarks = '🇩🇪 DE-2 · 4.1 GB left';
  next[0].remarks = '📅 انقضا: 1405/08/13';
  const { store, mgr } = harness({ servers: [], bodies: [JSON_SUB, JSON.stringify(next, null, 4), JSON.stringify(next)] });
  await mgr.refresh('sub1');
  const first = store.servers.map((s) => s.id);
  assert.equal(first.length, 5);
  // what the user does in the edit view: a rename, raw mode, a config of their own
  const mine = JSON.parse(JSON.stringify(store.servers[3].json));
  mine.outbounds[0].streamSettings.sockopt = { dialerProxy: 'frag' };
  mine.outbounds.push({ tag: 'frag', protocol: 'freedom', settings: { fragment: { packets: 'tlshello', length: '100-200', interval: '10-20' } } });
  store.servers = store.servers.map((s, i) => (i === 0 ? applyServerEdits(s, { name: 'mine' })
    : i === 2 ? applyServerEdits(s, { jsonMode: 'raw' })
      : i === 3 ? applyServerEdits(s, { json: mine }) : s));
  for (const _ of [1, 2]) {   // twice: what was carried stays recorded
    await mgr.refresh('sub1');
    assert.deepEqual(store.servers.map((s) => s.id), first);
    assert.equal(store.servers[0].name, 'mine');
    assert.deepEqual(store.servers[0]._edited, ['name']);
    assert.equal(store.servers[1].name, '🇩🇪 DE-2 · 4.1 GB left', 'the provider’s new remark is the name');
    assert.equal(store.servers[2].jsonMode, 'raw');
    assert.deepEqual(store.servers[2]._edited, ['jsonMode']);
    assert.deepEqual(store.servers[3].json, mine);
    assert.deepEqual(store.servers[3].extraOutbounds.map((o) => o.tag), ['frag']);
    assert.equal(store.servers[3].raw, JSON.stringify(next[5]), 'raw is the provider’s current text');
    assert.deepEqual(store.servers[3]._edited, ['json']);
    assert.equal(store.servers[4].jsonMode, 'full');
  }
});

test('a JSON server whose config the user edited — even who it connects to — is found again by the provider’s raw: same id, the edited config kept, no duplicate', async () => {
  const { store, mgr } = harness({ servers: [], bodies: [JSON_SUB, JSON_SUB, JSON_SUB] });
  await mgr.refresh('sub1');
  const ids = store.servers.map((s) => s.id);
  const providerRaw = store.servers[1].raw;
  // the user points the server at a clean IP of their own and changes its path
  const mine = JSON.parse(JSON.stringify(store.servers[1].json));
  mine.outbounds[0].settings.vnext[0].address = '104.16.0.1';
  mine.outbounds[0].streamSettings.wsSettings.path = '/mine';
  store.servers = store.servers.map((s, i) => (i === 1 ? applyServerEdits(s, { name: s.name, jsonMode: 'full', json: mine }) : s));
  assert.equal(store.servers[1].raw, providerRaw, 'an edit keeps the provider’s text');
  assert.equal(store.servers[1].address, '104.16.0.1');
  for (const _ of [1, 2]) {
    await mgr.refresh('sub1');
    assert.equal(store.servers.length, 5, 'no duplicate');
    assert.deepEqual(store.servers.map((s) => s.id), ids);
    assert.deepEqual(store.servers[1].json, mine);
    assert.equal(store.servers[1].outbound.settings.vnext[0].address, '104.16.0.1');
    assert.equal(store.servers[1].address, '104.16.0.1');
    assert.equal(store.servers[1].raw, providerRaw);
    assert.deepEqual(store.servers[1]._edited, ['json']);
  }
});

test('JSON servers that differ only past their main outbound keep their own ids when the panel reorders them and rewrites the remarks', () => {
  const vless = { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'a.example.com', port: 443, users: [{ id: 'u', encryption: 'none' }] }] }, streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName: 'a.example.com' } } };
  const plain = { remarks: 'A #1', outbounds: [vless] };
  const frag = { remarks: 'A #2', outbounds: [Object.assign({}, vless, { streamSettings: Object.assign({}, vless.streamSettings, { sockopt: { dialerProxy: 'f' } }) }), { tag: 'f', protocol: 'freedom', settings: { fragment: { packets: 'tlshello', length: '100-200', interval: '10-20' } } }] };
  const old = parseMany(JSON.stringify([plain, frag])).servers.map((s, i) => Object.assign(s, { id: 'old' + i, subId: 'sub1' }));
  const fresh = parseMany(JSON.stringify([Object.assign({}, frag, { remarks: 'A #2 (9 GB)' }), Object.assign({}, plain, { remarks: 'A #1 (9 GB)' })])).servers;
  const out = reconcileServers(old, fresh);
  assert.deepEqual(out.map((s) => [s.id, s.name]), [['old1', 'A #2 (9 GB)'], ['old0', 'A #1 (9 GB)']]);
});

/* ------------------- plan 06 I5: a refresh keeps the list's order ------------------- */

test('I5: a refresh keeps the subscription’s servers where they were in the list — not moved to the end (as Android’s SubRefresh.replace)', async () => {
  const { replaceSubServers } = require('../src/main/subscription');
  const mine = Object.assign(parseLink('trojan://pw@m.example.com:443?security=tls&sni=m.example.com#mine'), { id: 'mine' });
  const other = sub([TR + '#OTHER'], 'sub2');
  const old = sub([XH + '#DE-1', TR + '#NL-1']);
  const h = harness({
    servers: [mine, ...old, ...other],
    subs: [{ id: 'sub1', name: 'S', url: 'https://sub.example/x' }, { id: 'sub2', name: 'T', url: 'https://sub.example/y' }],
    bodies: [[XH + '#DE-1', TR + '#NL-1', vmessLink({ ps: 'NEW' })].join('\n')]
  });
  await h.mgr.refresh('sub1');
  assert.deepEqual(h.store.servers.map((s) => s.name), ['mine', 'DE-1', 'NL-1', 'NEW', 'OTHER'], 'in its place: after the one before it, before the other subscription');
  assert.deepEqual(h.store.servers.slice(1, 3).map((s) => s.id), old.map((s) => s.id), 'and the same ids, as always');
  // the rule itself: before the first of them stays before; none yet goes at the end
  const S = (id, subId) => ({ id, subId });
  const ids = (l) => l.map((s) => s.id);
  assert.deepEqual(ids(replaceSubServers([S('a'), S('x1', 'x'), S('b'), S('x2', 'x'), S('c')], 'x', [S('n1', 'x'), S('n2', 'x')])), ['a', 'n1', 'n2', 'b', 'c']);
  assert.deepEqual(ids(replaceSubServers([S('a'), S('b')], 'x', [S('n1', 'x')])), ['a', 'b', 'n1']);
  assert.deepEqual(ids(replaceSubServers([S('x1', 'x')], 'x', [])), []);
});
