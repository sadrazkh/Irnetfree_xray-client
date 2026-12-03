'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSingboxConfig } = require('../src/main/singboxBuilder');
const { VLESS_WS_TLS } = require('./fixtures');

test('a DoH remote resolver becomes an https DNS server', () => {
  const c = buildSingboxConfig(VLESS_WS_TLS, { dnsRemote: ['https://1.1.1.1/dns-query'] });
  assert.deepEqual(c.dns.servers[0], { type: 'https', tag: 'dns-direct', server: '1.1.1.1', path: '/dns-query' });
  assert.equal(c.dns.final, 'dns-direct');
});

test('a plain IP stays udp; the legacy dns list still works; nothing → 1.1.1.1', () => {
  assert.deepEqual(buildSingboxConfig(VLESS_WS_TLS, { dnsRemote: ['9.9.9.9'] }).dns.servers[0], { type: 'udp', tag: 'dns-direct', server: '9.9.9.9' });
  assert.equal(buildSingboxConfig(VLESS_WS_TLS, { dns: ['8.8.8.8'] }).dns.servers[0].server, '8.8.8.8');
  assert.equal(buildSingboxConfig(VLESS_WS_TLS, {}).dns.servers[0].server, '1.1.1.1');
});

/*
 * Shared fixtures (tests/fixtures/singbox/*.json, read by Android's
 * SingboxConfigTest.kt too): a record and its settings, and what this builder
 * makes of them — the dns block, the outbound's transport (null: none) and a
 * few outbound keys (null: not written). Made from this builder's own output;
 * a change here that moves one fails both sides until the files say so.
 */
test('shared fixtures: the dns block, the transport and the outbound keys the desktop writes — the phone is held to the same files', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, 'fixtures', 'singbox');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 5, 'the fixtures are there');
  for (const file of files) {
    const f = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(f.name + '.json', file, 'a fixture is named after its file');
    const c = buildSingboxConfig(JSON.parse(JSON.stringify(f.server)), f.settings);
    const ob = c.outbounds[0];
    assert.deepEqual(c.dns, f.expect.dns, `${file}: dns`);
    assert.deepEqual(ob.transport === undefined ? null : ob.transport, f.expect.transport, `${file}: transport`);
    for (const [k, v] of Object.entries(f.expect.outbound || {})) {
      assert.deepEqual(ob[k] === undefined ? null : ob[k], v, `${file}: outbound.${k}`);
    }
    // placeholders only (a public repository): example names and the documentation ranges, or the app's default resolvers
    const text = JSON.stringify(f);
    for (const host of text.match(/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org)\b/gi) || []) assert.match(host, /(^|\.)example\.(com|net|org)$/i, `${file}: ${host}`);
    for (const ip of text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || []) assert.match(ip, /^(192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|1\.1\.1\.1$|8\.8\.8\.8$)/, `${file}: ${ip}`);
  }
});

/* ---------------- newer link features in sing-box's terms (each config passed `sing-box check`, 1.13.14) ---------------- */

const { parseLink } = require('../src/main/parser');
const outOf = (link, s) => buildSingboxConfig(parseLink(link), s || {}).outbounds[0];

test('ECH: the DNS form asks sing-box to look up the name before the +; a base64 list goes in as PEM', () => {
  const o = outOf('vless://u@93.184.216.18:2087?type=ws&host=h.example&path=/&security=tls&fp=firefox&sni=h.example&ech=cloudflare-ech.com+udp://1.1.1.1#x');
  assert.deepEqual(o.tls.ech, { enabled: true, query_server_name: 'cloudflare-ech.com' });
  assert.equal(o.tls.server_name, 'h.example');
  const b = outOf('trojan://pw@a.example.com:443?ech=AEXX');
  assert.deepEqual(b.tls.ech, { enabled: true, config: ['-----BEGIN ECH CONFIGS-----', 'AEXX', '-----END ECH CONFIGS-----'] });
  assert.equal(outOf('trojan://pw@a.example.com:443').tls.ech, undefined);
});

test('a pinned certificate is never "accept any" on sing-box: pcs, vcn or a pin learnt on first use → not sing-box\'s (the caller runs it on Xray, saying why)', () => {
  const { UnsupportedEngineConfig } = require('../src/main/singboxBuilder');
  const pinned = /certificate is pinned \(pcs, vcn or pinned on first use\), and sing-box could only check it by accepting any certificate/;
  const refused = (server) => assert.throws(() => buildSingboxConfig(server, {}), (e) => e instanceof UnsupportedEngineConfig && pinned.test(e.message));
  refused(parseLink('trojan://pw@a.example.com:443?pcs=' + 'ab'.repeat(32)));
  refused(parseLink('trojan://pw@a.example.com:443?vcn=real.example'));
  refused(parseLink('vless://u@w.example.com:443?type=ws&security=tls&pcs=' + 'cd'.repeat(32)));
  refused(parseLink('hysteria2://pw@h.example.com:443/?insecure=1&pinSHA256=' + 'ef'.repeat(32)));
  // the pin learnt on first use (certPin.js) — a link that asked for allowInsecure: on sing-box it was "insecure", the pin ignored
  refused(Object.assign(parseLink('trojan://pw@a.example.com:443?allowInsecure=1'), { certPin: 'aa'.repeat(32) }));
  refused(Object.assign(parseLink('hysteria2://pw@h.example.com:443/?insecure=1'), { certPin: 'aa'.repeat(32) }));
  // no pin: as before — the plain check, or the link's own allowInsecure (a Hysteria2's on purpose: needsInsecureCore)
  assert.equal(outOf('trojan://pw@a.example.com:443').tls.insecure, undefined);
  assert.equal(outOf('trojan://pw@a.example.com:443?allowInsecure=1').tls.insecure, true);
  assert.equal(outOf('hysteria2://pw@h.example.com:443/?insecure=1').tls.insecure, true);
  // REALITY has no certificate to pin: unchanged
  assert.equal(outOf('vless://u@r.example.com:443?security=reality&pbk=' + 'A'.repeat(43) + '&sid=ab&sni=www.example.com').tls.reality.enabled, true);
});

test('a pinned server set to sing-box is connected and pinged on Xray, the connect log saying why — desktop, headless service and Android', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const R = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  // (a TUIC / AnyTLS has no Xray: refused by name first — the one line before the fallback)
  // (…and a spoofing config has no Xray either — sniSpoof.js: refused by name before the fallback too)
  const sbOnlyFirst = String.raw`(?:\/\/[^\n]*\n\s*if \(sbOnly\) throw new Error\(singboxOnlyError\(sbOnly, 'pin', settings\.lang\)\);\s*)?` +
    String.raw`(?:\/\/[^\n]*\n\s*if \(spoofing\) throw new Error\(sniSpoofError\(spoofing, 'carry', settings\.lang, e\.message\)\);\s*)?`;
  // (the settings carry the hello cut and the sing-box version along: Object.assign({}, settings, {...}))
  const fallback = new RegExp(String.raw`config = buildSingboxConfig\(plan\.server, (?:settings|Object\.assign\(\{\}, settings, \{[^\n]*\}\))\);\s*\} catch \(e\) \{\s*` + sbOnlyFirst +
    String.raw`send\('log', \{ line: ` + '`sing-box: \\$\\{e\\.message\\} — using Xray`' + String.raw`, level: 'warn' \}\);\s*engine = 'xray';`);
  for (const [file, re] of [
    ['src/main/main.js', fallback],
    ['src/server/service.js', fallback],
    ['src/main/latencyTest.js', /buildSingboxConfig\(target, [^\n]+\n[^\n]+\n\s*\} catch \{ \/\* a server sing-box cannot carry is measured on Xray \*\/ \}/],
    ['android/app/src/main/java/com/irnetfree/vpn/vpn/TunnelSetup.kt', /SingboxConfig\.build\(single\.server, s, auth, lan\)\.toString\(\)\)\s*\} catch \(t: Throwable\) \{\s*log\("sing-box: \$\{t\.message\} — using the in-process core"\)/]
  ]) assert.match(R(file), re, file);
  const kt = R('android/app/src/main/java/com/irnetfree/vpn/core/SingboxConfig.kt');
  assert.match(kt, /if \(security == "tls" && pinnedTls\(t, certPin\)\) \{\s*throw Unsupported\(/, 'Android: the same refusal');
  assert.equal((kt.match(/translateTls\(ss, server\.address, server\.certPin\)/g) || []).length, 2, 'Android: both translations pass the pin learnt on first use');
  assert.doesNotMatch(kt, /verifyPeerCertByName"\)\.isNotBlank\(\)\)\)\) tls\.put\("insecure", true\)/, 'Android: no pin turns into insecure');
});

test('SNI spoof (sniSpoof.js): tls.spoof with one of the record’s names and spoof_method where not the default — with the extension installed; off, byte for byte today’s config', () => {
  const link = 'vless://u@a.example.com:443?type=ws&host=a.example.com&path=/&security=tls&fp=chrome&sni=a.example.com#x';
  const plain = parseLink(link);
  const spoof = (over) => Object.assign(parseLink(link), { sniSpoof: true, sniSpoofNames: ['www.example.com', 'cdn.example.net'] }, over || {});
  const S = { socksPort: 41800, httpPort: 41801 };
  const ON = Object.assign({ modules: { sniSpoof: true } }, S);
  // off: the extension not installed, the switch off, no name — nothing is written, the config is the plain one's
  const today = JSON.stringify(buildSingboxConfig(plain, S));
  assert.equal(JSON.stringify(buildSingboxConfig(spoof(), S)), today, 'the extension not installed');
  assert.equal(JSON.stringify(buildSingboxConfig(spoof({ sniSpoof: false }), ON)), today, 'the switch off');
  assert.equal(JSON.stringify(buildSingboxConfig(spoof({ sniSpoofNames: [] }), ON)), today, 'no name');
  assert.equal(JSON.stringify(buildSingboxConfig(plain, ON)), today, 'a record without the keys, extension on');
  assert.equal(JSON.stringify(buildSingboxConfig(spoof(), Object.assign({ modules: { antiDpi: true } }, S))), today, 'another extension is not this one');
  // on: one of the names (rnd picks: 0 → the first, 0.99 → the last), the default method left out
  const first = buildSingboxConfig(spoof(), Object.assign({ sniSpoofRandom: 0 }, ON)).outbounds[0].tls;
  assert.equal(first.spoof, 'www.example.com');
  assert.equal(first.spoof_method, undefined, 'wrong-sequence is sing-box’s default: not written');
  assert.equal(buildSingboxConfig(spoof(), Object.assign({ sniSpoofRandom: 0.99 }, ON)).outbounds[0].tls.spoof, 'cdn.example.net');
  assert.equal(buildSingboxConfig(spoof({ sniSpoofMethod: 'wrong-sequence' }), Object.assign({ sniSpoofRandom: 0 }, ON)).outbounds[0].tls.spoof_method, undefined);
  // every other method, as sing-box names it; an unknown one is the default
  for (const m of ['wrong-checksum', 'wrong-ack', 'wrong-md5', 'wrong-timestamp']) {
    assert.equal(buildSingboxConfig(spoof({ sniSpoofMethod: m }), ON).outbounds[0].tls.spoof_method, m, m);
  }
  assert.equal(buildSingboxConfig(spoof({ sniSpoofMethod: 'nonsense' }), ON).outbounds[0].tls.spoof_method, undefined);
  // the rest of the TLS object is untouched; the names as a comma string are read too; a Reality and an AnyTLS record carry it as well
  const { spoof: _s, ...rest } = first;
  assert.deepEqual(rest, buildSingboxConfig(plain, S).outbounds[0].tls);
  assert.equal(buildSingboxConfig(spoof({ sniSpoofNames: ' Www.Example.com , ' }), ON).outbounds[0].tls.spoof, 'www.example.com');
  const reality = Object.assign(parseLink('vless://u@r.example.com:443?security=reality&pbk=' + 'A'.repeat(43) + '&sid=ab&sni=www.example.com&fp=chrome#r'), { sniSpoof: true, sniSpoofNames: ['x.example'] });
  assert.equal(buildSingboxConfig(reality, ON).outbounds[0].tls.spoof, 'x.example');
  const anytls = Object.assign(parseLink('anytls://pw@c.example.com:8443?sni=c.example.com#a'), { sniSpoof: true, sniSpoofNames: ['x.example'], sniSpoofMethod: 'wrong-ack' });
  assert.deepEqual([buildSingboxConfig(anytls, ON).outbounds[0].tls.spoof, buildSingboxConfig(anytls, ON).outbounds[0].tls.spoof_method], ['x.example', 'wrong-ack']);
  // a random pick lands on one of the names
  for (let i = 0; i < 20; i++) assert.ok(['www.example.com', 'cdn.example.net'].includes(buildSingboxConfig(spoof(), ON).outbounds[0].tls.spoof));
});

test('hysteria2: password, salamander, hopping ranges, bandwidth, no uTLS', () => {
  const o = outOf('hysteria2://p%40ss@h.example.com:20000-30000/?sni=s.example&obfs=salamander&obfs-password=OB&insecure=1&up=50&down=100&mport=20000-30000,443');
  assert.deepEqual(o, {
    type: 'hysteria2', tag: 'proxy', server: 'h.example.com', password: 'p@ss',
    server_ports: ['20000:30000', '443:443'], hop_interval: '30s',
    obfs: { type: 'salamander', password: 'OB' }, up_mbps: 50, down_mbps: 100,
    tls: { enabled: true, server_name: 's.example', insecure: true }
  });
  const plain = outOf('hy2://pw@h.example.com:443');
  assert.deepEqual(plain, { type: 'hysteria2', tag: 'proxy', server: 'h.example.com', server_port: 443, password: 'pw', tls: { enabled: true, server_name: 'h.example.com' } });
});

test('ws early data, httpupgrade, a fragment, Shadowsocks plugins; RAW\'s HTTP header falls back to Xray', () => {
  const ws = outOf('vless://u@w.example.com:443?type=ws&security=tls&path=%2Fws%3Fed%3D2048&host=w.example.com');
  assert.deepEqual(ws.transport, { type: 'ws', path: '/ws', max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol', headers: { Host: 'w.example.com' } });
  assert.deepEqual(outOf('vless://u@u.example.com:443?type=httpupgrade&security=tls&path=%2Fup&host=u.example.com').transport, { type: 'httpupgrade', host: 'u.example.com', path: '/up' });
  assert.equal(outOf('vless://u@u.example.com:443?security=tls&fragment=tlshello,100-200,10-20').tls.fragment, true);
  const b = Buffer.from('aes-256-gcm:pw').toString('base64');
  const v2 = outOf(`ss://${b}@v.example.com:443/?plugin=${encodeURIComponent('v2ray-plugin;tls;host=cdn.example.com;path=/ws')}`);
  assert.equal(v2.plugin, 'v2ray-plugin');
  assert.equal(v2.plugin_opts, 'mode=websocket;tls;host=cdn.example.com;path=/ws;mux=0');
  assert.equal(v2.tls, undefined);
  const obfs = outOf(`ss://${b}@o.example.com:8388/?plugin=${encodeURIComponent('obfs-local;obfs=http;obfs-host=www.bing.com')}`);
  assert.deepEqual([obfs.plugin, obfs.plugin_opts], ['obfs-local', 'obfs=http;obfs-host=www.bing.com']);
  assert.throws(() => outOf('vless://u@a.example.com:443?type=tcp&headerType=http&host=x.example'), /HTTP header/);
});

test('a path that reads names: the hello as TLS records (record_fragment) on a sing-box that takes the field, under Xray\'s conditions; off, the config is the same to the byte', () => {
  const { singboxRecordFragment } = require('../src/main/singboxBuilder');
  const reality = 'vless://u@r.example.com:443?type=tcp&security=reality&sni=cover.test&pbk=' + 'A'.repeat(43) + '&sid=&fp=chrome';
  const plain = 'vless://u@w.example.com:443?type=ws&security=tls&sni=w.example.com&path=/ws';
  const anytls = 'anytls://pw@a.example.com:8443?sni=a.example.com&fp=firefox&insecure=1';
  const on = { cutHello: true, singboxVersion: '1.14.4' };
  for (const l of [reality, plain, anytls]) {
    const o = outOf(l, on);
    assert.equal(o.tls.record_fragment, true, l);
    assert.equal(o.tls.fragment, undefined, 'never sing-box\'s TCP split: it dies once a tunnel\'s far end puts the segments back together');
  }
  // the field exists from 1.12: an older sing-box refuses the whole config over it, and a version not read writes nothing
  for (const v of ['1.12.0', '1.13.14', '1.14.4', 'sing-box version 1.14.3', '2.0.0']) assert.equal(singboxRecordFragment(v), true, v);
  for (const v of ['1.11.9', '1.10.7', '', null, undefined, 'unknown']) assert.equal(singboxRecordFragment(v), false, String(v));
  assert.equal(outOf(plain, { cutHello: true, singboxVersion: '1.11.9' }).tls.record_fragment, undefined);
  assert.equal(outOf(plain, { cutHello: true }).tls.record_fragment, undefined);
  // what says how it dials keeps its own: a fragment of its own, ECH; QUIC has no such hello
  const own = outOf('vless://u@u.example.com:443?security=tls&fragment=tlshello,100-200,10-20', on);
  assert.equal(own.tls.fragment, true);
  assert.equal(own.tls.record_fragment, undefined);
  assert.equal(outOf('vless://u@a.example.com:443?type=ws&security=tls&ech=cloudflare-ech.com+udp://1.1.1.1', on).tls.record_fragment, undefined);
  assert.equal(outOf('hy2://pw@h.example.com:443', on).tls.record_fragment, undefined);
  assert.equal(outOf('vless://u@a.example.com:443?type=ws&security=none', on).tls, undefined);
  // off — or no answer yet — the config of before, byte for byte
  for (const l of [reality, plain, anytls]) {
    const before = JSON.stringify(buildSingboxConfig(parseLink(l), { socksPort: 1, httpPort: 0 }));
    assert.equal(JSON.stringify(buildSingboxConfig(parseLink(l), { socksPort: 1, httpPort: 0, cutHello: false, singboxVersion: '1.14.4' })), before, l);
    assert.equal(JSON.stringify(buildSingboxConfig(parseLink(l), { socksPort: 1, httpPort: 0, cutHello: true, singboxVersion: '' })), before, l);
  }
});

test('a latency test asks for the SOCKS port alone', () => {
  const c = buildSingboxConfig(parseLink('hy2://pw@h.example.com:443'), { socksPort: 20808, httpPort: 0 });
  assert.deepEqual(c.inbounds.map(i => [i.type, i.listen_port]), [['socks', 20808]]);
});

test('the TUN\'s sing-box never carries a server\'s TLS: every outbound it can write hands traffic to Xray (socks on 127.0.0.1) or goes direct', () => {
  const { buildTunConfig } = require('../src/main/tunSingbox');
  const shapes = [
    { socksPort: 10808 },
    { socksPort: 10808, ipv6: true, strict: true, excludeIps: ['1.2.3.4', '2001:db8::1'] },
    { socksPort: 10808, apps: { mode: 'exclude', names: ['chrome.exe'] } },
    { socksPort: 10808, apps: { mode: 'only', names: ['chrome.exe'] } },
    { socksPort: 10808, watch: { port: 30860, secret: '0123456789abcdef0123456789abcdef' } },
    { socksPort: 30808, lanRoutes: { targets: [{ tag: 'lu-tp-1', port: 41001, path: '/tmp/irnetfree-lu/lu-tp-1.json' }] } }
  ];
  for (const s of shapes) {
    for (const o of buildTunConfig(s).outbounds) {
      assert.ok(o.type === 'direct' || (o.type === 'socks' && o.server === '127.0.0.1'), JSON.stringify(o));
      assert.equal(o.tls, undefined, JSON.stringify(o));
    }
  }
});
