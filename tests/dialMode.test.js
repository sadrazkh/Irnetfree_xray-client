'use strict';
/**
 * v1.49.0: Xray-PattN's dialMode as the core reads it (src/renderer/dialMode.js
 * against patterniha/Xray-core v26.12.15 dialmode.go / decoy.go), PattNG's four
 * link keys (dialMode, tut, cp, esr), and the Decoy222 SNI spoof's gates
 * (src/main/dialModeGate.js, xrayManager's versions, latencyTest's rows): where
 * it runs (Linux and the router), what it cannot sit beside, where in a config
 * it may sit (an outbound that dials by itself), and the hello cut that never
 * touches it. Nothing here starts a core or opens a socket.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const DM = require('../src/renderer/dialMode');
const SF = require('../src/renderer/serverFields');
const { parseLink, parseMany, buildShareLink, unreadLinkKeys, applyServerEdits, editFields } = require('../src/main/parser');
const G = require('../src/main/dialModeGate');
const { buildConfig, buildTestConfig } = require('../src/main/configBuilder');
const { cutHellos, takesCut } = require('../src/main/helloCut');
const { latencyTest, testsAlone, testEngineOf } = require('../src/main/latencyTest');
const { XrayManager, pattnOobNeeds, pattnNeedOf, pattnOobWhat, PATTN_NEED_SINCE } = require('../src/main/xrayManager');
const { refusalOf } = require('../src/main/host/refusal');
const { buildSingboxConfig } = require('../src/main/singboxBuilder');
const Groups = require('../src/main/groups');

const UUID = '00000000-0000-4000-8000-0000000000d2';
/** A VLESS server over TLS (`extra`: more link keys), its dialMode as given. */
function server(name, dialMode, extra = '') {
  const q = `type=ws&security=tls&sni=${name}.example.com&path=%2Fw` + (dialMode ? '&dialMode=' + encodeURIComponent(dialMode) : '') + extra;
  return parseLink(`vless://${UUID}@${name}.example.com:443?${q}#${name}`);
}
const DECOY = 'Decoy222.auto.chatgpt.com';
/** Ports far from the owner's 10808/10809/10085 and 30808/30809/30085; nothing binds them here. */
const PORTS = { socksPort: 41081, httpPort: 41082, apiPort: 41083 };

/* ------------------------------ the core's grammar ------------------------------ */

test('DialMode.parse reads what Xray-PattN reads: oob/ttl lists with _, their 4/6 forms, ; between options, Decoy222 alone', () => {
  assert.deepEqual(DM.SINCE, { oob: '26.10.27', ttl: '26.11.30', decoy: '26.12.14' });
  assert.equal(DM.parse(''), null);
  assert.equal(DM.parse('   '), null);
  assert.deepEqual(DM.parse('oob.0,0'), { oob: [{ family: '', steps: [0, 0] }], ttl: [], decoy: null });
  assert.deepEqual(DM.parse('ttl.1,10'), { oob: [], ttl: [{ family: '', steps: [1, 10] }], decoy: null });
  assert.deepEqual(DM.parse('oob.9,8;ttl.1,10').ttl, [{ family: '', steps: [1, 10] }], 'oob and ttl together, write by write');
  assert.deepEqual(DM.parse('oob4.0,0;oob6.5,_,8').oob, [{ family: '4', steps: [0, 0] }, { family: '6', steps: [5, null, 8] }]);
  assert.deepEqual(DM.parse('ttl4.1;ttl6.2').ttl.map((o) => o.family), ['4', '6']);
  assert.deepEqual(DM.parse('oob.+5').oob[0].steps, [5], 'strconv.Atoi takes a sign');
  assert.deepEqual(DM.parse('oob.255;ttl._,255').ttl[0].steps, [null, 255]);
  for (const [v, bad] of [
    ['oob', 'unknown'], ['OOB.0', 'unknown'], ['fragment', 'unknown'], ['oob.0;', 'unknown'], ['tcp.1', 'unknown'], ['decoy222.auto.a.example', 'unknown'],
    ['oob.', 'list'], ['oob.256', 'list'], ['oob.-1', 'list'], ['oob.0,,1', 'list'], ['oob.0, 1', 'list'], ['ttl.0', 'list'], ['ttl.256', 'list'], ['ttl.0x10', 'list'],
    ['oob.0;oob.1', 'twice'], ['oob.0;oob4.1', 'twice'], ['ttl6.1;ttl.2', 'twice'], ['Decoy222.auto.a.example;Decoy222.auto.b.example', 'twice'],
    ['Decoy222.auto.a.example;oob.0', 'alone'], ['ttl.1;Decoy222.auto.a.example', 'alone']
  ]) assert.equal((DM.parse(v) || {}).bad, bad, v);
});

test('Decoy222\'s parts as decoy.Parse reads them: [strict.][method.]<drop>.<name>, a name and never an IP, hex of 6 bytes or more', () => {
  assert.deepEqual(DM.parse(DECOY).decoy, { strict: false, method: 'clienthello', drop: 'auto', name: 'chatgpt.com' });
  assert.deepEqual(DM.parse('Decoy222.strict.fullhello.17.chatgpt.com').decoy, { strict: true, method: 'fullhello', drop: 'ttl', ttl: 17, name: 'chatgpt.com' });
  for (const m of DM.METHODS.filter((x) => x !== 'hex')) assert.equal(DM.parse(`Decoy222.${m}.md5.a.example`).decoy.method, m);
  for (const d of DM.DROPS) assert.equal(DM.parse(`Decoy222.${d}.a.example`).decoy.drop, d);
  assert.equal(DM.parse('Decoy222.auto.CDN.Example.COM').decoy.name, 'cdn.example.com', 'lower-cased, as the core sends it');
  assert.equal(DM.parse('Decoy222.auto.01.2.3.4').decoy.name, '01.2.3.4', 'not an IP to Go’s ParseIP (a leading zero)');
  assert.deepEqual(DM.parse('Decoy222.hex.ipopt.16030100AbCd').decoy, { strict: false, method: 'hex', drop: 'ipopt', hex: '16030100abcd' });
  for (const bad of ['Decoy222.chatgpt.com', 'Decoy222.auto', 'Decoy222.auto.', 'Decoy222.strict', 'Decoy222.0.a.example', 'Decoy222.256.a.example',
    'Decoy222.017.a.example', 'Decoy222.+17.a.example', 'Decoy222.auto.1.2.3.4', 'Decoy222.auto.a.example.', 'Decoy222.auto.a..example',
    'Decoy222.auto.a_b.example', 'Decoy222.auto.' + 'a'.repeat(64) + '.example', 'Decoy222.hex.auto.1603010001', 'Decoy222.hex.auto.160301000', 'Decoy222.hex.auto.zz0301000102',
    'Decoy222.clienthello.hostname.auto.a.example']) {
    assert.equal((DM.parse(bad) || {}).bad, 'decoy', bad);
  }
  assert.deepEqual(DM.families(DM.parse('oob.0;ttl.1')), ['oob', 'ttl']);
  assert.deepEqual(DM.families(DM.parse(DECOY)), ['decoy']);
  assert.deepEqual(DM.families(DM.parse('nope')), []);
  assert.deepEqual(['decoy', 'alone', 'twice', 'list', 'unknown'].map(DM.reasonKey),
    ['edit.err.dialModeDecoy', 'edit.err.dialModeAlone', 'edit.err.dialModeTwice', 'edit.err.dialMode', 'edit.err.dialMode']);
  assert.equal(DM.namesDecoy('decoy222.x'), true, 'CheckDialMode looks for the name in any case');
});

/* ------------------------------ PattNG's link keys ------------------------------ */

test('the four link keys: dialMode → sockopt.dialMode, tut → sockopt.tcpUserTimeout, cp → curvePreferences, esr=1 → enableSessionResumption — and back', () => {
  const link = `vless://${UUID}@a.example.com:443?type=ws&security=tls&sni=a.example.com&path=%2F&dialMode=${encodeURIComponent(DECOY)}&tut=15000&cp=X25519MLKEM768%2CX25519&esr=1#A`;
  const s = parseLink(link);
  const st = s.outbound.streamSettings;
  assert.deepEqual(st.sockopt, { dialMode: DECOY, tcpUserTimeout: 15000 });
  assert.deepEqual(st.tlsSettings.curvePreferences, ['X25519MLKEM768', 'X25519']);
  assert.equal(st.tlsSettings.enableSessionResumption, true);
  assert.deepEqual(unreadLinkKeys(link), [], 'no longer named by the unread-keys notice');
  assert.deepEqual(parseMany(link).unread, {});
  const back = buildShareLink(s);
  assert.match(back, /[?&]dialMode=Decoy222\.auto\.chatgpt\.com(&|#)/);
  assert.match(back, /[?&]tut=15000(&|#)/);
  assert.match(back, /[?&]cp=X25519MLKEM768%2CX25519(&|#)/);
  assert.match(back, /[?&]esr=1(&|#)/);
  assert.deepEqual(parseLink(back).outbound.streamSettings, st, 'a round trip changes nothing');
  assert.deepEqual(unreadLinkKeys(back), []);
  // trojan the same way; cp as a JSON array too
  const t = parseLink('trojan://pw@t.example.com:443?security=tls&sni=t.example.com&dialMode=ttl.10&cp=%5B%22X25519%22%5D&esr=true');
  assert.deepEqual([t.outbound.streamSettings.sockopt, t.outbound.streamSettings.tlsSettings.curvePreferences, t.outbound.streamSettings.tlsSettings.enableSessionResumption],
    [{ dialMode: 'ttl.10' }, ['X25519'], true]);
  assert.deepEqual(parseLink(buildShareLink(t)).outbound.streamSettings, t.outbound.streamSettings);
  assert.deepEqual(unreadLinkKeys('trojan://pw@t.example.com:443?dialMode=oob.0&tut=1&cp=X25519&esr=1&zz=1'), ['zz']);
});

test('the link keys in a VMess JSON and a Shadowsocks link, as PattNG writes them', () => {
  const v = { v: '2', ps: 'V', add: 'v.example.com', port: '443', id: UUID, aid: '0', net: 'ws', type: 'none', host: 'v.example.com', path: '/', tls: 'tls', sni: 'v.example.com',
    dialMode: 'oob.0,0', tut: '30000', cp: 'X25519', esr: '1' };
  const s = parseLink('vmess://' + Buffer.from(JSON.stringify(v)).toString('base64'));
  assert.deepEqual(s.outbound.streamSettings.sockopt, { dialMode: 'oob.0,0', tcpUserTimeout: 30000 });
  assert.deepEqual([s.outbound.streamSettings.tlsSettings.curvePreferences, s.outbound.streamSettings.tlsSettings.enableSessionResumption], [['X25519'], true]);
  const j = JSON.parse(Buffer.from(buildShareLink(s).slice('vmess://'.length), 'base64').toString());
  assert.deepEqual([j.dialMode, j.tut, j.cp, j.esr], ['oob.0,0', '30000', 'X25519', '1']);
  assert.deepEqual(parseLink(buildShareLink(s)).outbound.streamSettings, s.outbound.streamSettings);
  // Shadowsocks: beside the plugin, in its query; the TLS keys only where its stream has TLS
  const ss = parseLink('ss://' + Buffer.from('aes-128-gcm:pw').toString('base64') + '@s.example.com:8388/?dialMode=ttl.10&tut=5000&cp=X25519&esr=1#S');
  assert.deepEqual(ss.outbound.streamSettings, { network: 'tcp', sockopt: { dialMode: 'ttl.10', tcpUserTimeout: 5000 } });
  assert.equal(buildShareLink(ss), 'ss://' + Buffer.from('aes-128-gcm:pw').toString('base64') + '@s.example.com:8388/?dialMode=ttl.10&tut=5000#S');
  const plug = parseLink('ss://' + Buffer.from('aes-128-gcm:pw').toString('base64') + '@s.example.com:443/?plugin=' + encodeURIComponent('v2ray-plugin;mode=websocket;tls;host=s.example.com;path=/p') + '&dialMode=oob.0&esr=1#P');
  assert.deepEqual([plug.outbound.streamSettings.network, plug.outbound.streamSettings.sockopt, plug.outbound.streamSettings.tlsSettings.enableSessionResumption], ['ws', { dialMode: 'oob.0' }, true]);
  assert.match(buildShareLink(plug), /\/\?plugin=v2ray-plugin[^&]*&dialMode=oob\.0&esr=1#P$/);
  // a plain one stays as it was
  assert.equal(buildShareLink(parseLink('ss://' + Buffer.from('aes-128-gcm:pw').toString('base64') + '@s.example.com:8388#N')).includes('?'), false);
});

test('tut: a positive whole number the core’s int32 holds, on a TCP transport — anything else is left out; cp/esr only on TLS', () => {
  const tut = (v, extra = '') => parseLink(`vless://${UUID}@a.example.com:443?security=tls&sni=a.example.com&tut=${v}${extra}`).outbound.streamSettings.sockopt;
  assert.deepEqual(tut('1'), { tcpUserTimeout: 1 });
  assert.deepEqual(tut('2147483647'), { tcpUserTimeout: 2147483647 });
  for (const bad of ['0', '-1', '1.5', 'abc', '2147483648', '99999999999', '']) assert.equal(tut(bad), undefined, bad);
  assert.equal(tut('5000', '&type=kcp'), undefined, 'mKCP is UDP');
  const rl = parseLink(`vless://${UUID}@r.example.com:443?security=reality&sni=r.example.com&pbk=k&sid=1&cp=X25519&esr=1`).outbound.streamSettings;
  assert.equal(rl.tlsSettings, undefined);
  assert.equal(JSON.stringify(rl).includes('curvePreferences'), false, 'REALITY has neither');
  const none = parseLink(`vless://${UUID}@n.example.com:443?security=none&cp=X25519&esr=1`).outbound.streamSettings;
  assert.equal(none.tlsSettings, undefined);
});

test('an edit keeps what the links carry — the editor’s own fields now: curves and session resumption (Security), TCP user timeout (Advanced)', () => {
  const s = server('e', 'ttl.10', '&tut=7000&cp=X25519&esr=1');
  const f = editFields(s);
  assert.deepEqual([f.dialMode, f.tcpUserTimeout, f.curvePreferences, f.enableSessionResumption], ['ttl.10', '7000', 'X25519', true]);
  const renamed = applyServerEdits(s, Object.assign({}, f, { name: 'renamed' }));
  assert.deepEqual(renamed.outbound.streamSettings, s.outbound.streamSettings, 'a save of the whole form changes nothing but the name');
  assert.deepEqual(renamed._edited, ['name']);
  const off = applyServerEdits(s, { enableSessionResumption: false, tcpUserTimeout: '', curvePreferences: '' });
  assert.deepEqual([off.outbound.streamSettings.tlsSettings.enableSessionResumption, off.outbound.streamSettings.tlsSettings.curvePreferences, off.outbound.streamSettings.sockopt],
    [undefined, undefined, { dialMode: 'ttl.10' }]);
  for (const id of ['dialMode', 'curvePreferences', 'enableSessionResumption', 'tcpUserTimeout']) {
    assert.equal(SF.FIELDS.find((x) => x.id === id).local, undefined, id + ': a link carries it');
  }
  const tu = SF.FIELDS.find((x) => x.id === 'tcpUserTimeout');
  assert.equal(SF.validate(tu, '2147483648'), 'edit.err.number', 'more than the core’s int32 fails the whole config');
  assert.equal(SF.validate(tu, '30000'), null);
  assert.equal(SF.fieldApplies(tu, { protocol: 'vless', network: 'kcp', security: 'tls' }), false, 'TCP only');
});

/* ------------------------------ the editor's refusals ------------------------------ */

test('serverFields.dialModeRefusal: a Decoy222 needs a TLS hello over TCP on its own socket — not TFO/MPTCP, a fragment, noise or the sing-box spoof', () => {
  const ctx = { protocol: 'vless', network: 'ws', security: 'tls' };
  const d = (more) => Object.assign({ dialMode: DECOY }, more);
  assert.equal(SF.dialModeRefusal(ctx, d()), null);
  assert.equal(SF.dialModeRefusal(ctx, d({ dialMode: 'oob.0', tcpFastOpen: true })), null, 'only Decoy222 has needs of its own');
  assert.equal(SF.dialModeRefusal({ protocol: 'trojan', network: 'tcp', security: 'reality' }, d()), null);
  for (const [c, more, why] of [
    [{ protocol: 'vless', network: 'tcp', security: 'none' }, {}, 'edit.err.decoyTls'],
    [{ protocol: 'vless', network: 'kcp', security: 'tls' }, {}, 'edit.err.decoyTls'],
    [{ protocol: 'vless', network: 'xhttp', security: 'tls' }, { alpn: 'h3' }, 'edit.err.decoyTls'],
    [ctx, { tcpFastOpen: true }, 'edit.err.decoyTfo'],
    [ctx, { tcpMptcp: 'true' }, 'edit.err.decoyTfo'],
    [ctx, { fragment: 'tlshello,100-200,10-20' }, 'edit.err.decoyFragment'],
    [ctx, { noise: 'rand:50-100:0' }, 'edit.err.decoyFragment'],
    [ctx, { finalMask: '{"tcp":[{"type":"fragment","settings":{}}]}' }, 'edit.err.decoyFragment'],
    [ctx, { sniSpoof: true, sniSpoofNames: 'a.example' }, 'edit.err.decoySniSpoof']
  ]) assert.deepEqual(SF.dialModeRefusal(c, d(more)), { id: 'dialMode', why }, JSON.stringify([c, more]));
  assert.equal(SF.dialModeRefusal({ protocol: 'vless', network: 'xhttp', security: 'tls' }, d({ alpn: 'h2,h3' })), null);
  assert.equal(SF.dialModeRefusal(ctx, d({ finalMask: '{"tcp":[{"type":"merge"}]}' })), null);
  assert.equal(SF.dialModeRefusal(ctx, d({ sniSpoof: true, sniSpoofNames: '' })), null, 'a switch with no name spoofs nothing');
});

/* ------------------------------ the connect's gates ------------------------------ */

test('decoyPlanRefusal: Decoy222 on Windows and macOS refused by name with the sing-box spoof and the router named; Linux (and the router) runs it', () => {
  const s = server('w', DECOY);
  const plan = { mode: 'single', server: s };
  assert.equal(G.decoyPlanRefusal(plan, { lang: 'en' }, { platform: 'linux' }), null);
  for (const [platform, os] of [['win32', 'Windows'], ['darwin', 'macOS']]) {
    const en = G.decoyPlanRefusal(plan, { lang: 'en' }, { platform });
    assert.match(en, new RegExp(`^"w" uses Decoy222 .*only on Linux and on the router — not on ${os}\\. .*SNI spoof extension \\(sing-box\\)`));
    const fa = G.decoyPlanRefusal(plan, { lang: 'fa' }, { platform });
    assert.match(fa, /^«w» از Decoy222 .*فقط روی لینوکس و روتر/);
    assert.ok(fa.includes(os));
  }
  // oob and ttl run everywhere PattN does; nothing to say
  for (const dm of ['oob.0', 'ttl.10', 'oob.0;ttl.1,10']) assert.equal(G.decoyPlanRefusal({ mode: 'single', server: server('o', dm) }, { lang: 'en' }, { platform: 'win32' }), null, dm);
  // a group's member, a chain's hop, the pool's and a rule's servers: every record the plan dials
  const byId = { [s.id]: s, b: server('b', '') };
  const grp = Groups.groupRecord({ id: 'g', name: 'G', members: [{ id: s.id }, { id: 'b' }] }, byId);
  for (const p of [{ mode: 'single', server: grp }, { mode: 'chain', chain: [s, byId.b] },
    { mode: 'pool', entries: [{ target: s.id }], serversById: byId },
    { mode: 'advanced', rules: [{ type: 'domain', value: 'x.test', target: s.id }], def: 'direct', serversById: byId, chainsById: {} }]) {
    assert.match(G.decoyPlanRefusal(p, { lang: 'en' }, { platform: 'win32' }) || '', /not on Windows/, p.mode);
  }
});

test('decoyPlanRefusal: what Decoy222 cannot sit beside, and a dialMode the core refuses, named in both languages', () => {
  const at = (s, settings) => G.decoyPlanRefusal({ mode: 'single', server: s }, Object.assign({ lang: 'en' }, settings), { platform: 'linux' });
  const with_ = (more) => { const s = server('x', DECOY); Object.assign(s.outbound.streamSettings.sockopt, more); return s; };
  assert.match(at(with_({ tcpFastOpen: true })), /TCP Fast Open or Multipath TCP/);
  assert.match(at(with_({ tcpFastOpen: 256 })), /TCP Fast Open/);
  assert.equal(at(with_({ tcpFastOpen: false })), null, 'false is the core’s -1: TFO off');
  assert.match(at(with_({ tcpMptcp: true })), /Multipath TCP/);
  assert.match(at(server('f', DECOY, '&fragment=tlshello,100-200,10-20')), /a fragment that cuts the ClientHello/);
  assert.match(at(server('m', DECOY, '&fm=' + encodeURIComponent('{"tcp":[{"type":"fragment","settings":{"packets":"tlshello"}}]}'))), /a fragment that cuts/);
  assert.equal(at(server('mm', DECOY, '&fm=' + encodeURIComponent('{"tcp":[{"type":"merge"}]}'))), null, 'a mask that cuts nothing');
  assert.match(at(server('n', DECOY, '&noise=rand:50-100:0')), /with Noise/);
  const plain = parseLink(`vless://${UUID}@p.example.com:443?security=none&dialMode=${DECOY}#p`);
  assert.match(at(plain), /replaces a TLS ClientHello sent over TCP/);
  const kcp = parseLink(`vless://${UUID}@k.example.com:443?type=kcp&security=tls&sni=k.example.com&dialMode=${DECOY}#k`);
  assert.match(at(kcp), /no TLS or REALITY, or mKCP/);
  // the sing-box spoof on the same record (its extension installed): two spoofs, keep one
  const both = Object.assign(server('s', DECOY), { sniSpoof: true, sniSpoofNames: ['a.example'] });
  assert.match(at(both, { modules: { sniSpoof: true } }), /two SNI spoofs on: Decoy222 .* and SNI spoof \(sing-box\)/);
  assert.equal(at(both, { modules: { sniSpoof: false } }), null, 'the extension off: the switch is nothing');
  // a value the core refuses: named before any platform word, on every platform
  const bad = server('b', 'ttl.0');
  for (const platform of ['win32', 'linux']) {
    assert.match(G.decoyPlanRefusal({ mode: 'single', server: bad }, { lang: 'en' }, { platform }), /^"b": its dialMode "ttl\.0" is not one Xray-PattN takes \(a value out of range/);
  }
  assert.match(G.decoyPlanRefusal({ mode: 'single', server: server('c', DECOY + ';oob.0') }, { lang: 'fa' }, { platform: 'linux' }), /^«c»: dialModeِ «Decoy222\.auto\.chatgpt\.com;oob\.0» را Xray-PattN قبول نمی‌کند \(Decoy222 تنها/);
});

test('decoyConfigRefusal reads the config that runs: a chain’s first hop dials by itself (the relay moves only later hops), a later hop is refused by name', () => {
  const a = server('a', DECOY), b = server('b', ''), c = server('c', DECOY);
  const opts = (servers) => ({ platform: 'linux', lang: 'en', servers });
  for (const relay of [undefined, 41234]) {
    const first = buildConfig({ mode: 'chain', chain: [a, b] }, Object.assign({ chainRelayPort: relay }, PORTS));
    const h0 = first.outbounds.find((o) => o.tag === 'proxy-h0');
    assert.deepEqual(h0.streamSettings.sockopt, { dialMode: DECOY }, 'the first hop: no dialerProxy, relay or not');
    assert.equal(G.decoyConfigRefusal(first, opts([a, b])), null);
    const later = buildConfig({ mode: 'chain', chain: [b, c] }, Object.assign({ chainRelayPort: relay }, PORTS));
    assert.match(G.decoyConfigRefusal(later, opts([b, c])), /^"c": Decoy222 works only on the outbound that dials the server itself, and here it dials through another \((proxy-h0|chain-relay~proxy-h0)\)/);
  }
  // alone, in a group (its members dial by themselves): fine
  assert.equal(G.decoyConfigRefusal(buildConfig({ mode: 'single', server: a }, PORTS), opts([a])), null);
  const byId = { [a.id]: a, [b.id]: b };
  const grp = Groups.groupRecord({ id: 'g', name: 'G', members: [{ id: a.id }, { id: b.id }] }, byId);
  const grouped = buildConfig({ mode: 'single', server: grp }, PORTS);
  assert.ok(grouped.outbounds.some((o) => G.dialModeOf(o) === DECOY), 'the member is there');
  assert.equal(G.decoyConfigRefusal(grouped, opts([a, b])), null);
  // a target riding a base: it dials the base's exit — refused, named by its record
  const adv = { mode: 'advanced', serversById: byId, chainsById: {}, chain: [], rules: [{ type: 'domain', value: 'x.test', target: a.id, via: b.id }], def: b.id, base: null, defVia: 'inherit', useMode: false };
  assert.match(G.decoyConfigRefusal(buildConfig(adv, PORTS), opts([a, b])) || '', /^"a": Decoy222 works only on the outbound that dials the server itself/);
  // a raw config's own Decoy222 on Windows, named by its tag when no record matches
  assert.match(G.decoyConfigRefusal({ outbounds: [{ tag: 'out', protocol: 'freedom', streamSettings: { sockopt: { dialMode: DECOY } } }] }, { platform: 'win32', lang: 'en' }), /^"out" uses Decoy222/);
  // …and a freedom (a JSON config's direct with Decoy222) carries the app's hello: no TLS word for it on Linux
  assert.equal(G.decoyConfigRefusal({ outbounds: [{ tag: 'out', protocol: 'freedom', streamSettings: { sockopt: { dialMode: DECOY } } }] }, { platform: 'linux', lang: 'en' }), null);
});

test('the hello cut never touches a Decoy222 server: not its own dial, and a hop behind it gets a dialer of its own, the first hop untouched', () => {
  const a = server('a', DECOY), b = server('b', '');
  assert.equal(takesCut(a.outbound), false);
  const single = buildConfig({ mode: 'single', server: a }, Object.assign({ cutHello: true }, PORTS));
  assert.deepEqual(single.outbounds.find((o) => o.tag === 'proxy').streamSettings.sockopt, { dialMode: DECOY });
  assert.equal(single.outbounds.some((o) => /^dpi-/.test(o.tag || '')), false, 'no fragment dialer at all');
  assert.equal(G.decoyConfigRefusal(single, { platform: 'linux', lang: 'en', servers: [a] }), null);
  const chain = buildConfig({ mode: 'chain', chain: [a, b] }, Object.assign({ cutHello: true, chainRelayPort: 41235 }, PORTS));
  assert.deepEqual(chain.outbounds.find((o) => o.tag === 'proxy-h0').streamSettings.sockopt, { dialMode: DECOY });
  assert.equal(G.decoyConfigRefusal(chain, { platform: 'linux', lang: 'en', servers: [a, b] }), null);
  const marked = cutHellos([JSON.parse(JSON.stringify(Object.assign({ tag: 'proxy' }, a.outbound)))]);
  assert.equal(marked[0]._fragment, undefined);
});

/* ------------------------------ the versions ------------------------------ */

function managerWith({ versions = {}, bins = [], validOn = [] } = {}) {
  const m = new XrayManager({ dataDir: os.tmpdir(), onLog: (line) => m.logs.push(line) });
  m.logs = [];
  m.calls = [];
  m.resolveBin = (id = 'xray') => (bins.includes(id) ? path.join(os.tmpdir(), 'irnf-test-' + id) : null);
  m.version = async (id = 'xray') => (versions[id] == null ? '' : versions[id]);
  m.validate = async (cfg, id) => { m.calls.push(id); return validOn.includes(id) ? { ok: true } : { ok: false, error: `refused by ${id}` }; };
  return m;
}
const cfgWith = (...dialModes) => ({ outbounds: dialModes.map((dm, i) => ({ tag: 'p' + i, protocol: 'vless', streamSettings: { network: 'ws', security: 'tls', sockopt: { dialMode: dm } } })) });

test('pattnOobNeeds names the family — oob, ttl, Decoy222 — and the version is the newest one asked; one it cannot read is asked as before', () => {
  assert.deepEqual(PATTN_NEED_SINCE, { dialMode: '26.10.27', ttl: '26.11.30', Decoy222: '26.12.14', merge: '26.10.27' });
  assert.deepEqual(pattnOobNeeds(cfgWith('ttl.10')), ['ttl']);
  assert.deepEqual(pattnOobNeeds(cfgWith(DECOY)), ['Decoy222']);
  assert.deepEqual(pattnOobNeeds(cfgWith('oob.0;ttl.1,10', DECOY)), ['dialMode', 'ttl', 'Decoy222']);
  assert.deepEqual(pattnOobNeeds(cfgWith('nonsense')), ['dialMode']);
  assert.equal(pattnNeedOf(['dialMode', 'merge']), '26.10.27');
  assert.equal(pattnNeedOf(['dialMode', 'ttl']), '26.11.30');
  assert.equal(pattnNeedOf(['ttl', 'Decoy222', 'merge']), '26.12.14');
  assert.equal(pattnOobWhat(['ttl', 'Decoy222']), 'dialMode ttl and dialMode Decoy222');
  assert.equal(pattnOobWhat(['Decoy222', 'merge'], 'fa'), 'dialMode Decoy222 و ماسک merge');
});

test('Decoy222 on Xray-PattN older than 26.12.14, ttl older than 26.11.30: refused — update it, naming only what it lacks; new enough: its -test', async () => {
  const both = cfgWith('oob.0', DECOY);
  const old = managerWith({ versions: { xray: '26.11.9', 'xray-pattn': '26.11.30' }, bins: ['xray', 'xray-pattn'], validOn: ['xray', 'xray-pattn'] });
  assert.deepEqual(await old.validateWithFallback(both, 'xray'), { ok: false, engine: 'xray-pattn', pattnOutdated: true, pattnOob: ['Decoy222'], coreVersion: '26.11.30', need: '26.12.14',
    plaintextRejected: false, error: 'Xray-PattN 26.11.30 does not know dialMode Decoy222 (26.12.14 and newer do) — update it under Required files' });
  assert.deepEqual(old.calls, [], 'never -tested: an old PattN passes it and fails every dial');
  const older = managerWith({ versions: { 'xray-pattn': '26.10.27' }, bins: ['xray', 'xray-pattn'], validOn: ['xray-pattn'] });
  const r = await older.validateWithFallback(cfgWith('ttl.10'), 'xray-pattn');
  assert.deepEqual([r.pattnOutdated, r.pattnOob, r.need], [true, ['ttl'], '26.11.30']);
  for (const v of ['26.12.14', '26.12.15', '']) {
    const ok = managerWith({ versions: { 'xray-pattn': v }, bins: ['xray', 'xray-pattn'], validOn: ['xray-pattn'] });
    assert.deepEqual(await ok.validateWithFallback(both, 'xray'), { ok: true, engine: 'xray-pattn', fellBack: true }, v || 'no version read: the fork’s -test decides');
  }
  const none = managerWith({ versions: { xray: '26.11.9' }, bins: ['xray'], validOn: ['xray'] });
  const n = await none.validateWithFallback(cfgWith(DECOY), 'xray');
  assert.deepEqual([n.pattnNeeded, n.pattnOob, n.need], [true, ['Decoy222'], '26.12.14']);
  assert.match(n.error, /dialMode Decoy222 is Xray-PattN's \(26\.12\.14 and newer\) — the official core ignores dialMode/);
  // in the window's words, both languages; the outdated one names the version the window opens Required files on
  const en = refusalOf(await old.validateWithFallback(both, 'xray'), 'en').message;
  assert.equal(en, 'Xray-PattN 26.11.30 does not know dialMode Decoy222 (26.12.14 and newer do) — update it under Settings → Required files');
  assert.match(en, /Xray-PattN \d+\.\d+\.\d+ /);
  assert.match(refusalOf(n, 'fa').message, /^dialMode Decoy222 این سرور به Xray-PattN نسخهٔ ≥ 26\.12\.14 نیاز دارد \(هستهٔ رسمی بدون آن وصل می‌شد\)/);
  assert.match(refusalOf(n, 'en').message, /needs Xray-PattN 26\.12\.14 or newer \(the official core would dial without it\)/);
});

/* ------------------------------ the tests (pings) ------------------------------ */

test('a ping of a Decoy222 config: on Xray-PattN, alone — on Windows and macOS the row says why, as the connect would', () => {
  const a = server('a', DECOY), b = server('b', ''), o = server('o', 'oob.0');
  for (const platform of ['win32', 'darwin']) {
    assert.throws(() => latencyTest(a, 41090, { platform, lang: 'en' }), /^Error: "a" uses Decoy222 .*only on Linux and on the router/);
    assert.throws(() => latencyTest([a, b], 41090, { platform, lang: 'fa' }), /«a» از Decoy222/);
  }
  const t = latencyTest(a, 41090, { platform: 'linux', lang: 'en' });
  assert.deepEqual([t.engine, t.single], ['xray-pattn', true]);
  assert.deepEqual(t.config.outbounds.find((x) => x.tag === 'proxy').streamSettings.sockopt, { dialMode: DECOY });
  // a later hop with it: the row names it
  assert.throws(() => latencyTest([b, server('c', DECOY)], 41090, { platform: 'linux', lang: 'en' }), /"c": Decoy222 works only on the outbound that dials the server itself/);
  // alone, a chain's too — a batch refused by the core would take every other row down
  assert.deepEqual([testsAlone(a), testsAlone([a, b]), testsAlone([b, a]), testsAlone(b), testsAlone([b, o])], [true, true, true, false, false]);
  // any dialMode is measured on PattN, as its connect runs
  assert.deepEqual([testEngineOf(o, 'xray'), testEngineOf([b, o], 'xray'), testEngineOf(b, 'xray'), testEngineOf(b, 'xray-pattn')], ['xray-pattn', 'xray-pattn', 'xray', 'xray-pattn']);
  assert.equal(latencyTest(o, 41090, { platform: 'win32' }).engine, 'xray-pattn');
  assert.ok(buildTestConfig(a, 41090).outbounds.some((x) => G.dialModeOf(x) === DECOY), 'the test config carries it');
});

test('sing-box never carries a Decoy222 (it has no dialMode): a record set to sing-box runs on Xray, as anything sing-box cannot carry does', () => {
  const a = Object.assign(server('a', DECOY), { engine: 'sing-box' });
  assert.throws(() => buildSingboxConfig(a, { socksPort: 41091, httpPort: 0 }), /Decoy222/);
  const t = latencyTest(a, 41091, { platform: 'linux', hasSingbox: true, defaultEngine: 'xray' });
  assert.equal(t.engine, 'xray-pattn');
});

test('review fix: a malformed dialMode (a Decoy222 the parse cannot read, a typo) is tested alone and refused by name, never in a batch', () => {
  const noDrop = server('nd', 'Decoy222.chatgpt.com'), lower = server('lc', 'decoy222.auto.chatgpt.com'), typo = server('ty', 'oob.0,300'), fine = server('ok', '');
  // alone: Xray-PattN refuses such a config at load, which would take every other row of a batch down
  assert.deepEqual([testsAlone(noDrop), testsAlone(lower), testsAlone(typo), testsAlone([fine, noDrop]), testsAlone(fine)], [true, true, true, true, false]);
  assert.equal(G.aloneIn(server('d', DECOY)), true);
  // and the row says why, by name, as the connect does
  for (const s of [noDrop, typo]) assert.throws(() => latencyTest(s, 41090, { platform: 'linux', lang: 'en' }), new RegExp(`^Error: "${s.name}": its dialMode`));
});

test('review fix: the multi-internet link test and the Mux probe run a dialMode server on Xray-PattN', () => {
  const fs = require('node:fs');
  for (const f of ['src/main/main.js', 'src/server/service.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(src, /const engine = testEngineOf\(target, s\.defaultEngine\);/, `${f}: the link test asks testEngineOf`);
    assert.match(src, /startTest: \(config\) => xray\.startTest\(config, dialModeIn\(server\) \? 'xray-pattn' : testEngineFor\(engine\)\)/, `${f}: the Mux probe`);
  }
});

test('review fix: a Decoy222 refusal that names no version does not offer to download Xray-PattN', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'src/renderer/app.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("openFilesModal(['xray-pattn'])"));
  assert.ok(line && line.includes('!(/Decoy222/.test(e.message) && !pattnVer)'), line);
});
