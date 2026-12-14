'use strict';
/**
 * Share-link parser tests.
 *
 * These pin down the exact outbound shape each link produces. The Android side
 * has its own port of this file (android/.../core/LinkParser.kt) that MUST agree
 * — when you change anything here, change it there too.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseLink, parseMany, b64decode,
  buildStreamSettings, buildWireguardOutbound,
  makeWireguardServer, makeProxyServer, applyServerEdits,
  parseWireguardConf, isWireguardConf,
  buildShareLink, isHttpProxyLink, migrateStoredServer, splitDnsField
} = require('../src/main/parser');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const b64url = (s) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ----------------------------- VLESS ----------------------------- */

test('vless: ws + tls', () => {
  const s = parseLink('vless://uuid-a@a.example.com:443?type=ws&security=tls&sni=cdn.example.com&host=cdn.example.com&path=%2Fws&fp=firefox#My%20Server');

  assert.equal(s.protocol, 'vless');
  assert.equal(s.name, 'My Server');
  assert.equal(s.address, 'a.example.com');
  assert.equal(s.port, 443);

  const vnext = s.outbound.settings.vnext[0];
  assert.equal(vnext.address, 'a.example.com');
  assert.equal(vnext.port, 443);
  assert.deepEqual(vnext.users[0], { id: 'uuid-a', encryption: 'none', flow: '' });

  const st = s.outbound.streamSettings;
  assert.equal(st.network, 'ws');
  assert.equal(st.security, 'tls');
  assert.deepEqual(st.wsSettings, { path: '/ws', headers: { Host: 'cdn.example.com' } });
  assert.deepEqual(st.tlsSettings, { serverName: 'cdn.example.com', allowInsecure: false, fingerprint: 'firefox' });
});

test('vless: reality keeps pbk/sid/spiderX and flow', () => {
  const s = parseLink('vless://uuid-b@1.2.3.4:8443?security=reality&pbk=PUBKEY&sid=ab12&spx=%2F&fp=chrome&flow=xtls-rprx-vision#Reality');

  assert.equal(s.outbound.settings.vnext[0].users[0].flow, 'xtls-rprx-vision');
  assert.deepEqual(s.outbound.streamSettings.realitySettings, {
    serverName: '', fingerprint: 'chrome', publicKey: 'PUBKEY', shortId: 'ab12', spiderX: '/'
  });
  // reality never emits tlsSettings
  assert.equal(s.outbound.streamSettings.tlsSettings, undefined);
});

test('vless: bare link falls back to tcp/none and port 443', () => {
  const s = parseLink('vless://uuid-c@plain.example.com');
  assert.equal(s.port, 443);
  assert.deepEqual(s.outbound.streamSettings, { network: 'tcp', security: 'none' });
  // no name in the link -> the address is used
  assert.equal(s.name, 'plain.example.com');
});

test('vless: IPv6 host is unbracketed', () => {
  const s = parseLink('vless://uuid-d@[2001:db8::1]:8443?security=tls#v6');
  assert.equal(s.address, '2001:db8::1');
  assert.equal(s.port, 8443);
});

test('vless: grpc / h2 / xhttp / kcp transports', () => {
  const grpc = parseLink('vless://u@g.example.com:443?type=grpc&serviceName=svc&mode=multi').outbound.streamSettings;
  assert.deepEqual(grpc.grpcSettings, { serviceName: 'svc', multiMode: true });

  const h2 = parseLink('vless://u@h.example.com:443?type=h2&path=%2Fp&host=a.com,b.com').outbound.streamSettings;
  assert.equal(h2.network, 'h2');
  assert.deepEqual(h2.httpSettings, { path: '/p', host: ['a.com', 'b.com'] });

  const xh = parseLink('vless://u@x.example.com:443?type=xhttp&path=%2Fx&host=x.com&mode=packet-up').outbound.streamSettings;
  assert.equal(xh.network, 'xhttp');
  assert.deepEqual(xh.xhttpSettings, { path: '/x', host: 'x.com', mode: 'packet-up' });

  // `extra` — the link's JSON of the rest of xhttp (v2rayN / panel links carry
  // it) — reaches the config as an object; before v1.7.2 it was dropped. The
  // core ignores unknown keys inside it and its own host/path/mode win.
  const extra = { scMaxEachPostBytes: '1000000', uplinkHTTPMethod: 'PUT', xPaddingBytes: '100-1000', xmux: { maxConcurrency: '16-32' } };
  const xe = parseLink('vless://u@x.example.com:443?type=xhttp&path=%2F&host=x.com&mode=auto&extra=' + encodeURIComponent(JSON.stringify(extra)));
  assert.deepEqual(xe.outbound.streamSettings.xhttpSettings, { path: '/', host: 'x.com', mode: 'auto', extra });
  assert.deepEqual(JSON.parse(new URL(buildShareLink(xe)).searchParams.get('extra')), extra, 'the share link carries it back');
  assert.equal('extra' in parseLink('vless://u@x.example.com:443?type=xhttp&extra=%5B1%5D').outbound.streamSettings.xhttpSettings, false, 'a non-object is dropped');
  assert.equal('extra' in parseLink('vless://u@x.example.com:443?type=xhttp&extra=not-json').outbound.streamSettings.xhttpSettings, false, 'bad JSON is dropped, the link still imports');
  assert.equal('extra' in parseLink('vless://u@x.example.com:443?type=xhttp&extra=').outbound.streamSettings.xhttpSettings, false);
  const plain = parseLink('vless://u@x.example.com:443?type=xhttp&path=%2Fx&host=x.com&mode=packet-up');
  assert.equal(new URL(buildShareLink(plain)).searchParams.has('extra'), false, 'no extra, no parameter');

  const kcp = parseLink('vless://u@k.example.com:443?type=kcp&headerType=srtp&seed=s1').outbound.streamSettings;
  assert.equal(kcp.network, 'kcp');
  assert.deepEqual(kcp.kcpSettings, { header: { type: 'srtp' }, seed: 's1' });
});

test('vless: tcp with http header type', () => {
  const st = parseLink('vless://u@t.example.com:80?type=tcp&headerType=http&path=%2Fa&host=t.com').outbound.streamSettings;
  assert.deepEqual(st.tcpSettings, {
    header: { type: 'http', request: { path: ['/a'], headers: { Host: ['t.com'] } } }
  });
});

test('vless: anti-DPI markers are carried on the outbound', () => {
  const ob = parseLink('vless://u@f.example.com:443?fragment=tlshello,100-200,10-20&noise=faketls#frag').outbound;
  assert.equal(ob._fragment, 'tlshello,100-200,10-20');
  assert.equal(ob._noise, 'faketls');
});

test('vless: alpn is split on commas', () => {
  const st = parseLink('vless://u@a.example.com:443?security=tls&alpn=h2,http%2F1.1').outbound.streamSettings;
  assert.deepEqual(st.tlsSettings.alpn, ['h2', 'http/1.1']);
});

/* ----------------------------- VMess ----------------------------- */

test('vmess: base64 JSON payload', () => {
  const link = 'vmess://' + b64(JSON.stringify({
    v: '2', ps: 'VM Node', add: 'vm.example.com', port: '8080', id: 'uuid-vm',
    aid: '2', scy: 'zero', net: 'ws', type: 'none', host: 'vm.example.com',
    path: '/vm', tls: 'tls', sni: 'sni.example.com'
  }));
  const s = parseLink(link);

  assert.equal(s.protocol, 'vmess');
  assert.equal(s.name, 'VM Node');
  assert.equal(s.address, 'vm.example.com');
  assert.equal(s.port, 8080);
  assert.deepEqual(s.outbound.settings.vnext[0].users[0], { id: 'uuid-vm', alterId: 2, security: 'zero' });

  const st = s.outbound.streamSettings;
  assert.equal(st.network, 'ws');
  assert.deepEqual(st.wsSettings, { path: '/vm', headers: { Host: 'vm.example.com' } });
  assert.equal(st.tlsSettings.serverName, 'sni.example.com');
});

test('vmess: non-tls payload yields security none', () => {
  const link = 'vmess://' + b64(JSON.stringify({ add: 'p.example.com', port: '80', id: 'x', net: 'tcp' }));
  const st = parseLink(link).outbound.streamSettings;
  assert.equal(st.security, 'none');
  assert.equal(st.tlsSettings, undefined);
});

test('vmess: invalid payload throws', () => {
  assert.throws(() => parseLink('vmess://' + b64('not json')), /invalid base64\/JSON/);
});

/* ----------------------------- Trojan ----------------------------- */

test('trojan: defaults to tls and url-decodes the password', () => {
  const s = parseLink('trojan://p%40ss%3Aword@tr.example.com:443?sni=tr.example.com#Trojan');
  assert.equal(s.protocol, 'trojan');
  assert.deepEqual(s.outbound.settings.servers[0], {
    address: 'tr.example.com', port: 443, password: 'p@ss:word'
  });
  assert.equal(s.outbound.streamSettings.security, 'tls');
  assert.equal(s.outbound.streamSettings.tlsSettings.serverName, 'tr.example.com');
});

test('trojan: explicit security=none is respected', () => {
  const st = parseLink('trojan://pw@tr.example.com:80?security=none').outbound.streamSettings;
  assert.equal(st.security, 'none');
});

/* --------------------------- Shadowsocks --------------------------- */

test('ss: SIP002 form — base64(method:password)@host:port', () => {
  const s = parseLink('ss://' + b64url('aes-256-gcm:secret') + '@ss.example.com:8388#SS');
  assert.equal(s.name, 'SS');
  assert.deepEqual(s.outbound.settings.servers[0], {
    address: 'ss.example.com', port: 8388, method: 'aes-256-gcm', password: 'secret', uot: true
  });
});

test('ss: legacy form — base64(method:password@host:port)', () => {
  const s = parseLink('ss://' + b64('chacha20-ietf-poly1305:pw@ss2.example.com:9000') + '#SS%20legacy');
  assert.equal(s.name, 'SS legacy');
  assert.equal(s.address, 'ss2.example.com');
  assert.equal(s.port, 9000);
  assert.equal(s.outbound.settings.servers[0].method, 'chacha20-ietf-poly1305');
});

test('ss: plugin query is ignored', () => {
  const s = parseLink('ss://' + b64url('aes-128-gcm:pw') + '@ss3.example.com:1234?plugin=v2ray-plugin%3Btls#P');
  assert.equal(s.address, 'ss3.example.com');
  assert.equal(s.port, 1234);
});

/* ------------------------------ SOCKS ------------------------------ */

test('socks: host:port only, no credentials', () => {
  const s = parseLink('socks://1.2.3.4:1080#Open');
  assert.equal(s.protocol, 'socks');
  assert.deepEqual(s.outbound.settings.servers[0], { address: '1.2.3.4', port: 1080 });
  assert.equal(s.outbound.settings.servers[0].users, undefined);
});

test('socks: plain user:pass@host:port', () => {
  const s = parseLink('socks5://alice:s3cret@p.example.com:1081');
  assert.deepEqual(s.outbound.settings.servers[0].users, [{ user: 'alice', pass: 's3cret' }]);
  assert.equal(s.port, 1081);
});

test('socks: base64 credentials and fully base64 body', () => {
  const a = parseLink('socks://' + b64('bob:pw') + '@q.example.com:1082');
  assert.deepEqual(a.outbound.settings.servers[0].users, [{ user: 'bob', pass: 'pw' }]);

  const b = parseLink('socks://' + b64('carol:pw2@r.example.com:1083'));
  assert.equal(b.address, 'r.example.com');
  assert.equal(b.port, 1083);
  assert.deepEqual(b.outbound.settings.servers[0].users, [{ user: 'carol', pass: 'pw2' }]);
});

test('makeProxyServer: builds socks/http from form fields', () => {
  const http = makeProxyServer({ name: 'Corp', type: 'http', address: 'proxy.corp', port: '3128', username: 'u', password: 'p' });
  assert.equal(http.protocol, 'http');
  assert.equal(http.outbound.protocol, 'http');
  assert.deepEqual(http.outbound.settings.servers[0].users, [{ user: 'u', pass: 'p' }]);

  const socks = makeProxyServer({ type: 'socks', address: '10.0.0.9' });
  assert.equal(socks.port, 1080);                       // protocol default
  assert.equal(socks.outbound.settings.servers[0].users, undefined);
});

test('http proxy share link round-trips (v2rayN shape)', () => {
  const s = makeProxyServer({ name: 'Corp', type: 'http', address: 'proxy.corp', port: '3128', username: 'u', password: 'p' });
  const link = buildShareLink(s);
  assert.match(link, /^http:\/\/[A-Za-z0-9+/=]+@proxy\.corp:3128#Corp$/);
  const back = parseLink(link);
  assert.equal(back.protocol, 'http');
  assert.equal(back.name, 'Corp');
  assert.deepEqual(back.outbound.settings.servers[0], { address: 'proxy.corp', port: 3128, users: [{ user: 'u', pass: 'p' }] });

  const open = parseLink('http://10.0.0.9:8080#Open');
  assert.equal(open.outbound.protocol, 'http');
  assert.equal(open.outbound.settings.servers[0].users, undefined);
});

// Buffer.toString('base64') uses the STANDARD alphabet, so credentials can
// encode to a blob containing '/'. The link must still be recognised as a proxy
// link, otherwise smartImport files it as a subscription.
test('http proxy share link round-trips when the base64 credentials contain "/"', () => {
  const s = makeProxyServer({ name: 'Corp', type: 'http', address: 'proxy.corp', port: '3128', username: 'user', password: 'secret?' });
  const link = buildShareLink(s);
  assert.ok(link.includes('/@'), 'fixture must produce a base64 blob ending in "/": ' + link);
  assert.equal(isHttpProxyLink(link), true);

  const back = parseLink(link);
  assert.equal(back.protocol, 'http');
  assert.equal(back.name, 'Corp');
  assert.deepEqual(back.outbound.settings.servers[0], { address: 'proxy.corp', port: 3128, users: [{ user: 'user', pass: 'secret?' }] });

  // and it must reach parseMany as a server, not be skipped as a subscription
  const { servers, errors } = parseMany(link);
  assert.deepEqual(errors, []);
  assert.deepEqual(servers.map(x => x.protocol), ['http']);
});

test('isHttpProxyLink: only host:port shapes, never subscription URLs', () => {
  assert.equal(isHttpProxyLink('http://1.2.3.4:8080'), true);
  assert.equal(isHttpProxyLink('http://dXNlcjpwYXNz@1.2.3.4:8080#Corp'), true);
  assert.equal(isHttpProxyLink('http://dXNlcjpzZWNyZXQ/@proxy.corp:3128#Corp'), true);
  assert.equal(isHttpProxyLink('http://panel.example.com/sub/abc123'), false);
  assert.equal(isHttpProxyLink('http://panel.example.com/sub@x/y'), false);
  assert.equal(isHttpProxyLink('http://1.2.3.4:8080/?token=x'), false);
  assert.equal(isHttpProxyLink('https://1.2.3.4:8080'), false);
  assert.equal(isHttpProxyLink('http://1.2.3.4'), false);
});

// HTTP_PROXY_LINK is /i, so parseLink's scheme guard must be too — otherwise an
// uppercase link passes parseMany's filter and then throws instead of importing.
test('parseLink accepts an uppercase http:// scheme (matching the /i regex)', () => {
  assert.equal(isHttpProxyLink('HTTP://1.2.3.4:8080#Up'), true);

  const s = parseLink('HTTP://1.2.3.4:8080#Up');
  assert.equal(s.protocol, 'http');
  assert.equal(s.address, '1.2.3.4');
  assert.equal(s.port, 8080);

  const { servers, errors } = parseMany('HTTP://1.2.3.4:8080#Up');
  assert.deepEqual(errors, []);
  assert.deepEqual(servers.map(x => x.protocol), ['http']);
});

// HTTP_PROXY_LINK is deliberately duplicated: the renderer cannot require
// main-process modules. Nothing else guards the two copies against drifting
// apart, which would make the main process and the UI classify links
// differently with no failing test.
test('HTTP_PROXY_LINK is identical in src/main/parser.js and src/renderer/app.js', () => {
  const fs = require('node:fs');
  const path = require('node:path');

  // the renderer's copy is read from app.js with the scripts split out of it (plan 03 Part C)
  const extract = (rel, text) => {
    const file = path.join(__dirname, '..', rel);
    const m = (text != null ? text : fs.readFileSync(file, 'utf8')).match(/^const HTTP_PROXY_LINK = (\/.+\/[a-z]*);$/m);
    assert.ok(m, `no "const HTTP_PROXY_LINK = /…/;" literal found in ${rel}`);
    return m[1];
  };

  const mainCopy = extract('src/main/parser.js');
  const rendererCopy = extract('src/renderer/app.js', require('./rendererSource').app());
  assert.equal(
    rendererCopy, mainCopy,
    'HTTP_PROXY_LINK drifted between src/main/parser.js and src/renderer/app.js — ' +
    `main: ${mainCopy} | renderer: ${rendererCopy}. Keep the two copies byte-identical.`
  );
});

test('parseMany imports http proxy links and skips subscription URLs', () => {
  const { servers } = parseMany([
    'http://dXNlcjpwYXNz@1.2.3.4:8080#Corp',
    'http://panel.example.com/sub/abc123',
    'vless://u1@a.example.com:443#A'
  ].join('\n'));
  assert.deepEqual(servers.map(s => s.protocol), ['http', 'vless']);
});

/* ---------------------------- WireGuard ---------------------------- */

test('wireguard: link parse coerces the interface address to /32', () => {
  const s = parseLink('wireguard://PRIVKEY@wg.example.com:51820?publickey=PUBKEY&address=10.13.13.2%2F24&mtu=1380&reserved=1,2,3#WG');

  assert.equal(s.protocol, 'wireguard');
  assert.equal(s.address, 'wg.example.com');
  assert.equal(s.port, 51820);

  const st = s.outbound.settings;
  assert.equal(st.secretKey, 'PRIVKEY');
  assert.deepEqual(st.address, ['10.13.13.2/32']);      // /24 -> /32, xray refuses otherwise
  assert.equal(st.mtu, 1380);
  assert.deepEqual(st.reserved, [1, 2, 3]);
  assert.deepEqual(st.peers[0], {
    publicKey: 'PUBKEY', endpoint: 'wg.example.com:51820', allowedIPs: ['0.0.0.0/0', '::/0']
  });
});

test('wireguard: IPv6 interface address becomes /128', () => {
  const ob = buildWireguardOutbound({ address: 'fd00::2/64', privateKey: 'k', publicKey: 'p', endpoint: 'h:1' });
  assert.deepEqual(ob.settings.address, ['fd00::2/128']);
});

test('wireguard: defaults when fields are missing', () => {
  const ob = buildWireguardOutbound({ privateKey: 'k', publicKey: 'p', endpoint: 'h:1' });
  assert.deepEqual(ob.settings.address, ['10.0.0.2/32']);
  assert.equal(ob.settings.mtu, 1420);
  assert.equal(ob.settings.reserved, undefined);
});

test('makeWireguardServer: derives host/port from the endpoint', () => {
  const s = makeWireguardServer({ name: 'WG Home', endpoint: 'wg.home.net:51821', privateKey: 'k', publicKey: 'p', address: '10.7.0.2/32' });
  assert.equal(s.address, 'wg.home.net');
  assert.equal(s.port, 51821);
  assert.equal(s.outbound.settings.peers[0].endpoint, 'wg.home.net:51821');
});

test('makeWireguardServer: a corporate DNS line splits into resolvers and search domains', () => {
  // wg-quick puts both on one line; only an IP can be a resolver and only a
  // name can be a search domain, so guessing by shape is the whole rule.
  const s = makeWireguardServer({
    endpoint: 'vpn.acme.example:51821', privateKey: 'k', publicKey: 'p',
    address: '10.66.10.42/32', dns: '192.168.160.1, acme-corp.example'
  });
  assert.deepEqual(s.dns, ['192.168.160.1']);
  assert.deepEqual(s.dnsDomains, ['acme-corp.example']);
});

test('makeWireguardServer: no DNS line leaves the record exactly the shape it had', () => {
  const s = makeWireguardServer({ endpoint: 'wg.home.net:51821', privateKey: 'k', publicKey: 'p' });
  assert.equal('dns' in s, false, 'an empty list would still read as "this server has DNS"');
  assert.equal('dnsDomains' in s, false);
});

test('a wireguard share link carries the DNS line back out and in again', () => {
  const s = makeWireguardServer({
    name: 'Corp', endpoint: 'vpn.acme.example:51821', privateKey: 'k', publicKey: 'p',
    address: '10.66.10.42/32', dns: '192.168.160.1, 10.66.10.1, acme-corp.example, git.acme-corp.example'
  });
  const back = parseLink(buildShareLink(s));
  assert.deepEqual(back.dns, ['192.168.160.1', '10.66.10.1']);
  assert.deepEqual(back.dnsDomains, ['acme-corp.example', 'git.acme-corp.example']);
});

test('a wireguard share link with no DNS does not grow the keys', () => {
  const s = makeWireguardServer({ endpoint: 'wg.home.net:51821', privateKey: 'k', publicKey: 'p' });
  const link = buildShareLink(s);
  assert.equal(/dns=/.test(link), false, 'qs() drops empty values — an empty dns= must not appear');
  assert.equal('dns' in parseLink(link), false);
});

/* --------------------------- WireGuard .conf --------------------------- */

const WG_CONF = `[Interface]
PrivateKey = 1H3EjlA/IOuge8Z9q542QXPNuao07BjLcHm3xZqh1Rs=
Address = 10.66.142.13/32
DNS = 1.1.1.1, 8.8.8.8

[Peer]
PublicKey = ur2aW4LQplla1JqceXhBE/F00DEKqC2QIKsyXUoAxDg=
AllowedIPs = 10.0.0.1/32, 0.0.0.0/0, ::/0
Endpoint = vpn1.example.net:11040
PersistentKeepalive = 10`;

test('isWireguardConf recognises the INI form, not a link or a sub blob', () => {
  assert.equal(isWireguardConf(WG_CONF), true);
  assert.equal(isWireguardConf('  \n[interface]\nPrivateKey = k\n[Peer]\nPublicKey = p\nEndpoint = h:1'), true);
  assert.equal(isWireguardConf('wireguard://k@h:51820'), false);
  assert.equal(isWireguardConf('vless://u@a.com:443'), false);
  assert.equal(isWireguardConf('[Interface]\nPrivateKey = k'), false, 'a [Peer] section is required');
});

test('parseWireguardConf reads every field the form takes', () => {
  const f = parseWireguardConf(WG_CONF);
  assert.equal(f.privateKey, '1H3EjlA/IOuge8Z9q542QXPNuao07BjLcHm3xZqh1Rs=');
  assert.equal(f.publicKey, 'ur2aW4LQplla1JqceXhBE/F00DEKqC2QIKsyXUoAxDg=');
  assert.equal(f.endpoint, 'vpn1.example.net:11040');
  assert.equal(f.address, '10.66.142.13/32');
  assert.equal(f.allowedIPs, '10.0.0.1/32, 0.0.0.0/0, ::/0');
  assert.equal(f.name, 'vpn1.example.net');
  // The DNS line names the resolver a corporate tunnel expects you to use;
  // dropping it here means no internal name can ever be looked up.
  assert.equal(f.dns, '1.1.1.1, 8.8.8.8');
});

test('parseWireguardConf: keys are case-insensitive, comments and CRLF tolerated', () => {
  const f = parseWireguardConf('[interface]\r\n# a comment\r\nprivatekey=K\r\naddress=10.0.0.2/32\r\nMTU = 1380\r\n\r\n[peer]\r\npublickey=P\r\nendpoint=h.example:51820\r\npresharedkey=PSK\r\n');
  assert.equal(f.privateKey, 'K');
  assert.equal(f.publicKey, 'P');
  assert.equal(f.mtu, '1380');
  assert.equal(f.presharedKey, 'PSK');
  assert.equal(f.allowedIPs, '', 'absent AllowedIPs stays empty so the builder applies its default');
});

test('parseWireguardConf rejects a config that cannot connect', () => {
  assert.throws(() => parseWireguardConf('[Interface]\nPrivateKey = K\n[Peer]\nPublicKey = P'), /Endpoint/);
  assert.throws(() => parseWireguardConf('[Interface]\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = P\nEndpoint = h:1'), /PrivateKey/);
  assert.throws(() => parseWireguardConf('[Interface]\nPrivateKey = K\n[Peer]\nEndpoint = h:1'), /PublicKey/);
});

test('parseMany imports a pasted .conf as one server', () => {
  const { servers, errors } = parseMany(WG_CONF);
  assert.equal(errors.length, 0);
  assert.equal(servers.length, 1);
  const s = servers[0];
  assert.equal(s.protocol, 'wireguard');
  assert.equal(s.address, 'vpn1.example.net');
  assert.equal(s.port, 11040);
  assert.deepEqual(s.outbound.settings.address, ['10.66.142.13/32']);
  assert.deepEqual(s.outbound.settings.peers[0].allowedIPs, ['10.0.0.1/32', '0.0.0.0/0', '::/0']);
});

test('a wireguard server exports a real share link, not its raw text', () => {
  const s = parseMany(WG_CONF).servers[0];
  const link = buildShareLink(s);
  assert.match(link, /^wireguard:\/\//);
  const back = parseLink(link);
  assert.equal(back.address, 'vpn1.example.net');
  assert.equal(back.port, 11040);
  assert.equal(back.outbound.settings.secretKey, s.outbound.settings.secretKey);
  assert.equal(back.outbound.settings.peers[0].publicKey, s.outbound.settings.peers[0].publicKey);
  assert.deepEqual(back.outbound.settings.peers[0].allowedIPs, ['10.0.0.1/32', '0.0.0.0/0', '::/0']);
});

/* ----------------------------- parseMany ----------------------------- */

test('parseMany: newline separated links', () => {
  const { servers, errors } = parseMany([
    'vless://u1@a.example.com:443#A',
    'trojan://pw@b.example.com:443#B'
  ].join('\n'));
  assert.equal(servers.length, 2);
  assert.equal(errors.length, 0);
  assert.deepEqual(servers.map(s => s.name), ['A', 'B']);
});

test('parseMany: base64 subscription blob', () => {
  const blob = b64('vless://u1@a.example.com:443#A\ntrojan://pw@b.example.com:443#B\n');
  const { servers } = parseMany(blob);
  assert.equal(servers.length, 2);
});

test('parseMany: skips junk lines and reports per-link failures', () => {
  const bad = 'vmess://' + b64('not json');
  const { servers, errors } = parseMany([
    'vless://u1@a.example.com:443#A',
    '# a comment line',
    '',
    bad
  ].join('\n'));
  assert.equal(servers.length, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, bad);
});

test('parseLink: unknown scheme throws', () => {
  assert.throws(() => parseLink('ftp://nope'), /Unsupported or invalid link/);
});

test('b64decode: tolerates url-safe alphabet and missing padding', () => {
  assert.equal(b64decode(b64url('hello world?')), 'hello world?');
});

/* --------------------------- applyServerEdits --------------------------- */

test('applyServerEdits: address/port propagate into the vless outbound', () => {
  const s = parseLink('vless://uuid-a@old.example.com:443?type=ws&security=tls&host=old.example.com&path=%2Fw');
  const out = applyServerEdits(s, { name: 'Renamed', address: 'new.example.com', port: '8443', uuid: 'uuid-z' });

  assert.equal(out.name, 'Renamed');
  assert.equal(out.address, 'new.example.com');
  assert.equal(out.port, 8443);
  const vnext = out.outbound.settings.vnext[0];
  assert.equal(vnext.address, 'new.example.com');
  assert.equal(vnext.port, 8443);
  assert.equal(vnext.users[0].id, 'uuid-z');
  // untouched transport fields are left alone
  assert.deepEqual(out.outbound.streamSettings.wsSettings, { path: '/w', headers: { Host: 'old.example.com' } });
});

test('applyServerEdits: does not mutate the original server', () => {
  const s = parseLink('trojan://pw@b.example.com:443');
  const before = JSON.stringify(s);
  applyServerEdits(s, { address: 'other.example.com', password: 'new' });
  assert.equal(JSON.stringify(s), before);
});

test('applyServerEdits: rebuilding the stream preserves fields the form omits', () => {
  const s = parseLink('vless://u@a.example.com:443?security=reality&pbk=PBK&sid=SID&spx=%2Fspider');
  // The edit form re-sends every transport field it exposes (see app.js), but it
  // has NO spiderX input — spiderX must survive the rebuild on its own.
  const out = applyServerEdits(s, { security: 'reality', sni: 'new.sni.com', pbk: 'PBK', sid: 'SID' });
  assert.deepEqual(out.outbound.streamSettings.realitySettings, {
    serverName: 'new.sni.com', fingerprint: 'chrome', publicKey: 'PBK', shortId: 'SID', spiderX: '/spider'
  });
});

test('applyServerEdits: kcp seed/headerType and grpc multiMode survive a rebuild', () => {
  // the form exposes neither kcp seed nor headerType — both are passthroughs
  const kcp = applyServerEdits(parseLink('vless://u@k.example.com:443?type=kcp&headerType=srtp&seed=SEED'), { sni: 'x.com' });
  assert.deepEqual(kcp.outbound.streamSettings.kcpSettings, { header: { type: 'srtp' }, seed: 'SEED' });

  // grpc multiMode has no form field either; serviceName is re-sent by the form
  const grpc = applyServerEdits(
    parseLink('vless://u@g.example.com:443?type=grpc&serviceName=svc&mode=multi'),
    { sni: 'x.com', serviceName: 'svc' }
  );
  assert.deepEqual(grpc.outbound.streamSettings.grpcSettings, { serviceName: 'svc', multiMode: true });
});

test('applyServerEdits: wireguard peer/interface fields', () => {
  const s = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32');
  const out = applyServerEdits(s, {
    address: 'wg2.example.com', port: '51821',
    publicKey: 'P2', allowedIPs: '10.0.0.0/8, 192.168.0.0/16', mtu: '1280', reserved: '9,8,7'
  });
  assert.equal(out.outbound.settings.peers[0].endpoint, 'wg2.example.com:51821');
  assert.equal(out.outbound.settings.peers[0].publicKey, 'P2');
  assert.deepEqual(out.outbound.settings.peers[0].allowedIPs, ['10.0.0.0/8', '192.168.0.0/16']);
  assert.equal(out.outbound.settings.mtu, 1280);
  assert.deepEqual(out.outbound.settings.reserved, [9, 8, 7]);

  // The endpoint host and the interface address are two different things. One
  // key doing both jobs is what wrote "10.66.10.42/32:51821" into peer.endpoint
  // and left the core saying "lookup 10.66.10.42/32: no such host".
  const corp = applyServerEdits(s, { address: 'vpn.acme.example', port: '51821', localAddress: '10.66.10.42/32' });
  assert.equal(corp.outbound.settings.peers[0].endpoint, 'vpn.acme.example:51821');
  assert.equal(corp.address, 'vpn.acme.example');
  assert.deepEqual(corp.outbound.settings.address, ['10.66.10.42/32']);
});

test('applyServerEdits: wireguard DNS is set from one line and cleared by an empty one', () => {
  const s = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32');

  const on = applyServerEdits(s, { dns: '192.168.160.1, acme-corp.example' });
  assert.deepEqual(on.dns, ['192.168.160.1']);
  assert.deepEqual(on.dnsDomains, ['acme-corp.example']);

  const off = applyServerEdits(on, { dns: '' });
  assert.equal('dns' in off, false, 'an emptied field means "no resolver", not "an empty list"');
  assert.equal('dnsDomains' in off, false);
});

test('applyServerEdits: anti-DPI markers set and clear', () => {
  const s = parseLink('vless://u@a.example.com:443');

  const on = applyServerEdits(s, { fragment: 'tlshello,10-20,5', noise: 'faketls' });
  assert.equal(on.outbound._fragment, 'tlshello,10-20,5');
  assert.equal(on.outbound._noise, 'faketls');

  const off = applyServerEdits(on, { fragment: '', noise: '  ' });
  assert.equal('_fragment' in off.outbound, false);
  assert.equal('_noise' in off.outbound, false);
});

test('applyServerEdits: per-config engine set and cleared', () => {
  const s = parseLink('vless://u@a.example.com:443');

  const singbox = applyServerEdits(s, { engine: 'sing-box' });
  assert.equal(singbox.engine, 'sing-box');

  // 'xray' is the default core — it is stored as "no engine", not as a value
  assert.equal('engine' in applyServerEdits(singbox, { engine: 'xray' }), false);
  assert.equal('engine' in applyServerEdits(singbox, { engine: '' }), false);
});

test('applyServerEdits: socks credentials are dropped when both fields are blank', () => {
  const s = parseLink('socks://alice:pw@p.example.com:1080');
  const cleared = applyServerEdits(s, { username: '', password: '' });
  assert.equal(cleared.outbound.settings.servers[0].users, undefined);

  const kept = applyServerEdits(s, { username: 'bob', password: '' });
  assert.deepEqual(kept.outbound.settings.servers[0].users, [{ user: 'bob', pass: '' }]);
});

/* --------------------------- buildStreamSettings --------------------------- */

test('buildStreamSettings: allowInsecure accepts "1" and "true"', () => {
  assert.equal(buildStreamSettings({ security: 'tls', allowInsecure: '1' }).tlsSettings.allowInsecure, true);
  assert.equal(buildStreamSettings({ security: 'tls', allowInsecure: 'true' }).tlsSettings.allowInsecure, true);
  assert.equal(buildStreamSettings({ security: 'tls', allowInsecure: '0' }).tlsSettings.allowInsecure, false);
});

test('buildStreamSettings: tls serverName falls back to host when sni is absent', () => {
  assert.equal(buildStreamSettings({ security: 'tls', host: 'h.example.com' }).tlsSettings.serverName, 'h.example.com');
});

/* --------------------------- finalmask / cs / fp --------------------------- */

const FM = '{"tcp":[{"type":"fragment","settings":{"packets":"tlshello","lengths":["3-5","6-8"],"delays":["10-20"],"maxSplit":"3-6"}}]}';

test('vless: fm= is stored verbatim — no key rewriting', () => {
  const s = parseLink(`vless://u@a.example.com:443?security=tls&fm=${encodeURIComponent(FM)}#FM`);
  const fm = s.outbound.streamSettings.finalmask;
  assert.deepEqual(fm, JSON.parse(FM), 'the core takes plural lengths/delays; rewriting them breaks it');
});

test('vless: cs= and fp=unsafe are read into tlsSettings', () => {
  const s = parseLink('vless://u@a.example.com:443?security=tls&fp=unsafe&cs=TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256');
  assert.equal(s.outbound.streamSettings.tlsSettings.fingerprint, 'unsafe');
  assert.equal(s.outbound.streamSettings.tlsSettings.cipherSuites, 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256');
});

test('fp=hellochrome_120 (an official-core fingerprint PattNG offers) is kept as it is, on import and in the share link', () => {
  for (const link of [
    'vless://u@a.example.com:443?security=tls&sni=a.example.com&fp=hellochrome_120#H',
    'trojan://pw@a.example.com:443?security=tls&sni=a.example.com&fingerprint=hellochrome_120#T',
    'vless://u@r.example.com:443?security=reality&sni=www.microsoft.com&pbk=PUBKEY&sid=ab12&fp=hellochrome_120#R'
  ]) {
    const s = parseLink(link);
    const st = s.outbound.streamSettings;
    assert.equal((st.tlsSettings || st.realitySettings).fingerprint, 'hellochrome_120', link);
    assert.match(buildShareLink(s), /[?&]fp=hellochrome_120(&|#|$)/, link);
  }
});

test('Xray-PattN’s dialMode: written into sockopt by an edit, kept by the next one, cleared by an empty one — in the share link as PattNG writes it (v1.49.0)', () => {
  const s = parseLink('vless://u@a.example.com:443?type=ws&security=tls&sni=a.example.com&path=%2F#D');
  const on = applyServerEdits(s, { dialMode: ' oob.0,32,65 ' });
  assert.equal(on.outbound.streamSettings.sockopt.dialMode, 'oob.0,32,65');
  assert.ok(on._edited.includes('dialMode'), 'the user’s edit, kept by a subscription refresh');
  const renamed = applyServerEdits(on, { name: 'renamed' });
  assert.equal(renamed.outbound.streamSettings.sockopt.dialMode, 'oob.0,32,65');
  assert.match(buildShareLink(on), /[?&]dialMode=oob\.0%2C32%2C65(&|#)/);
  assert.equal(parseLink(buildShareLink(on)).outbound.streamSettings.sockopt.dialMode, 'oob.0,32,65');
  assert.equal(applyServerEdits(on, { dialMode: '' }).outbound.streamSettings.sockopt.dialMode, undefined);
});

test('the legacy long parameter names still import', () => {
  const s = parseLink(`vless://u@a.example.com:443?security=tls&finalMask=${encodeURIComponent(FM)}&cipherSuites=X`);
  assert.deepEqual(s.outbound.streamSettings.finalmask, JSON.parse(FM));
  assert.equal(s.outbound.streamSettings.tlsSettings.cipherSuites, 'X');
});

test('invalid fm JSON is ignored rather than poisoning the config', () => {
  const s = parseLink('vless://u@a.example.com:443?security=tls&fm=%7Bnot-json');
  assert.equal(s.outbound.streamSettings.finalmask, undefined);
});

test('share links export fm= and cs=, never the legacy names', () => {
  const s = parseLink(`vless://u@a.example.com:443?security=tls&sni=a.com&fm=${encodeURIComponent(FM)}&cs=SUITE&fp=unsafe#N`);
  const link = buildShareLink(s);
  assert.match(link, /[?&]fm=/);
  assert.match(link, /[?&]cs=SUITE/);
  assert.match(link, /[?&]fp=unsafe/);
  assert.equal(/finalMask=|cipherSuites=/.test(link), false);
  assert.deepEqual(parseLink(link).outbound.streamSettings.finalmask, JSON.parse(FM));
});

test('vmess carries fm and cs through its base64 payload', () => {
  const link = 'vmess://' + Buffer.from(JSON.stringify({
    v: '2', ps: 'VM', add: 'vm.example.com', port: '443', id: 'uuid', net: 'ws',
    tls: 'tls', path: '/p', fm: FM, cs: 'SUITE', fp: 'unsafe'
  }), 'utf8').toString('base64');
  const s = parseLink(link);
  assert.deepEqual(s.outbound.streamSettings.finalmask, JSON.parse(FM));
  assert.equal(s.outbound.streamSettings.tlsSettings.cipherSuites, 'SUITE');
  const back = parseLink(buildShareLink(s));
  assert.deepEqual(back.outbound.streamSettings.finalmask, JSON.parse(FM));
});

test('applyServerEdits sets and clears finalMask and cipherSuites', () => {
  const s = parseLink('vless://u@a.example.com:443?security=tls&sni=a.com');
  const on = applyServerEdits(s, { security: 'tls', sni: 'a.com', finalMask: FM, cipherSuites: 'SUITE', fp: 'unsafe' });
  assert.deepEqual(on.outbound.streamSettings.finalmask, JSON.parse(FM));
  assert.equal(on.outbound.streamSettings.tlsSettings.cipherSuites, 'SUITE');
  const off = applyServerEdits(on, { security: 'tls', sni: 'a.com', finalMask: '', cipherSuites: '', fp: 'chrome' });
  assert.equal(off.outbound.streamSettings.finalmask, undefined);
  assert.equal(off.outbound.streamSettings.tlsSettings.cipherSuites, undefined);
});

test('the dead fakeSni marker is gone', () => {
  const s = parseLink('vless://u@a.example.com:443?security=tls&fakeSni=www.google.com');
  assert.equal(s.outbound._fakesni, undefined, 'freedom noises are UDP-only — this never worked on TLS');
  assert.equal(/fakeSni/.test(buildShareLink(s)), false);
});

/* --------------------- migrating servers from an older store --------------------- */

// The two shapes the previous parser wrote and that are still sitting in users'
// store.json. See migrateStoredServer().
const legacyServer = () => ({
  id: 'srv-1',
  name: 'Old',
  protocol: 'vless',
  address: 'a.example.com',
  port: 443,
  outbound: {
    protocol: 'vless',
    _fakesni: 'www.google.com',
    settings: { vnext: [{ address: 'a.example.com', port: 443, users: [{ id: 'u' }] }] },
    streamSettings: {
      network: 'tcp',
      security: 'tls',
      finalmask: {
        tcp: [{ type: 'fragment', settings: { packets: 'tlshello', length: '3-8', delay: '10-20', maxSplit: '3-6' } }]
      }
    }
  }
});

test('migrateStoredServer: the dead _fakesni marker is stripped', () => {
  const out = migrateStoredServer(legacyServer());
  assert.equal('_fakesni' in out.outbound, false, 'nothing strips it any more — it would land in config.json verbatim');
  // everything else about the outbound survives
  assert.equal(out.outbound.protocol, 'vless');
  assert.deepEqual(out.outbound.settings, legacyServer().outbound.settings);
  assert.equal(out.id, 'srv-1');
  assert.equal(out.name, 'Old');
});

test('migrateStoredServer: a singular finalmask fragment is converted back to plural', () => {
  const fm = migrateStoredServer(legacyServer()).outbound.streamSettings.finalmask;
  assert.deepEqual(fm, {
    tcp: [{ type: 'fragment', settings: { packets: 'tlshello', lengths: ['3-8'], delays: ['10-20'], maxSplit: '3-6' } }]
  }, 'the current core takes lengths/delays arrays and rejects length/delay');
  assert.equal('length' in fm.tcp[0].settings, false);
  assert.equal('delay' in fm.tcp[0].settings, false);
});

test('migrateStoredServer: udp masks are converted too', () => {
  const s = legacyServer();
  s.outbound.streamSettings.finalmask = { udp: [{ type: 'noise', settings: { length: '1-3', delay: '0' } }] };
  const fm = migrateStoredServer(s).outbound.streamSettings.finalmask;
  assert.deepEqual(fm.udp, [{ type: 'noise', settings: { lengths: ['1-3'], delays: ['0'] } }]);
});

test('migrateStoredServer: only one of the two keys may need converting', () => {
  const s = legacyServer();
  s.outbound.streamSettings.finalmask = { tcp: [{ settings: { lengths: ['3-5'], delay: '10-20' } }] };
  const st = migrateStoredServer(s).outbound.streamSettings.finalmask.tcp[0].settings;
  assert.deepEqual(st, { lengths: ['3-5'], delays: ['10-20'] });
});

test('migrateStoredServer: a numeric singular value still becomes a string array', () => {
  const s = legacyServer();
  s.outbound.streamSettings.finalmask = { tcp: [{ settings: { length: 5 } }] };
  assert.deepEqual(migrateStoredServer(s).outbound.streamSettings.finalmask.tcp[0].settings, { lengths: ['5'] });
});

test('migrateStoredServer: an already-plural finalmask is left exactly as it is', () => {
  const s = legacyServer();
  delete s.outbound._fakesni;
  s.outbound.streamSettings.finalmask = JSON.parse(FM);
  const out = migrateStoredServer(s);
  assert.deepEqual(out.outbound.streamSettings.finalmask, JSON.parse(FM));
  assert.equal(out, s, 'nothing to do: the very same object comes back, so no needless store write');
});

test('migrateStoredServer: a freshly parsed server needs no migration', () => {
  const s = parseLink(`vless://u@a.example.com:443?security=tls&fm=${encodeURIComponent(FM)}#N`);
  assert.equal(migrateStoredServer(s), s);
});

test('migrateStoredServer: does not mutate its input', () => {
  const s = legacyServer();
  const before = JSON.parse(JSON.stringify(s));
  migrateStoredServer(s);
  assert.deepEqual(s, before, 'a pure function — the caller decides whether to persist');
});

test('migrateStoredServer: both markers on one server are handled together', () => {
  const out = migrateStoredServer(legacyServer());
  assert.equal('_fakesni' in out.outbound, false);
  assert.deepEqual(out.outbound.streamSettings.finalmask.tcp[0].settings.lengths, ['3-8']);
});

test('migrateStoredServer: a server with no outbound comes back untouched', () => {
  const s = { id: 'x', name: 'No outbound', protocol: 'vless' };
  assert.equal(migrateStoredServer(s), s);
});

test('migrateStoredServer: odd shapes never throw', () => {
  // store.json is a plain file a user can hand-edit — anything can be in here.
  const odd = [
    undefined, null, 0, '', 'server', [],
    { outbound: null },
    { outbound: 'nope' },
    { outbound: [] },
    { outbound: { streamSettings: null } },
    { outbound: { streamSettings: 'nope' } },
    { outbound: { streamSettings: { finalmask: null } } },
    { outbound: { streamSettings: { finalmask: 'nope' } } },
    { outbound: { streamSettings: { finalmask: [] } } },
    { outbound: { streamSettings: { finalmask: { tcp: 'nope' } } } },
    { outbound: { streamSettings: { finalmask: { tcp: [null, 3, 'x'] } } } },
    { outbound: { streamSettings: { finalmask: { tcp: [{ settings: null }] } } } },
    { outbound: { streamSettings: { finalmask: { tcp: [{ settings: [] }] } } } },
    { outbound: { streamSettings: { finalmask: { tcp: [{ settings: { length: null } }] } } } },
    { outbound: { streamSettings: { finalmask: { tcp: [{ settings: { delay: {} } }] } } } }
  ];
  for (const s of odd) {
    assert.doesNotThrow(() => migrateStoredServer(s), `threw on ${JSON.stringify(s)}`);
    assert.equal(migrateStoredServer(s), s, `needlessly rewrote ${JSON.stringify(s)}`);
  }
});

test('migrateStoredServer: an array settings object is not mistaken for a singular length', () => {
  // [] has a `length` property — reading it blindly would invent lengths:["0"].
  const s = { outbound: { streamSettings: { finalmask: { tcp: [{ settings: [] }] } } } };
  assert.equal(migrateStoredServer(s), s);
});

/* ---------- a wireguard endpoint overwritten by the interface address ---------- */

// What the old edit form saved: one `address` key fed both the endpoint host and
// the interface address, so the endpoint became "10.66.10.42/32:51821" and the
// core refused to start. The real host is still in `raw`.
const brokenWgServer = (raw) => ({
  id: 'wg-1', name: 'Corp', protocol: 'wireguard',
  address: '10.66.10.42/32', port: 51821,
  raw: raw != null ? raw : 'wireguard://vpn.acme.example:51821',
  outbound: {
    protocol: 'wireguard',
    settings: {
      secretKey: 'K',
      address: ['10.66.10.42/32'],
      peers: [{ publicKey: 'P', endpoint: '10.66.10.42/32:51821' }]
    }
  }
});

test('migrateStoredServer: a wireguard endpoint eaten by the interface address is put back', () => {
  const out = migrateStoredServer(brokenWgServer());
  assert.equal(out.address, 'vpn.acme.example');
  assert.equal(out.port, 51821);
  assert.equal(out.outbound.settings.peers[0].endpoint, 'vpn.acme.example:51821');
  assert.deepEqual(out.outbound.settings.address, ['10.66.10.42/32'], 'the interface address was never wrong');
  assert.equal(out.outbound.settings.peers[0].publicKey, 'P');
  assert.equal(out.outbound.settings.secretKey, 'K');
});

test('migrateStoredServer: repairing a wireguard endpoint is idempotent', () => {
  const once = migrateStoredServer(brokenWgServer());
  assert.equal(migrateStoredServer(once), once, 'a second boot must not rewrite the store again');
});

test('migrateStoredServer: a healthy wireguard server is not touched', () => {
  const s = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32');
  assert.equal(migrateStoredServer(s), s);
});

test('migrateStoredServer: a wireguard server whose host cannot be recovered is left alone', () => {
  const s = brokenWgServer('');
  assert.doesNotThrow(() => migrateStoredServer(s));
  assert.equal(migrateStoredServer(s), s, 'better a visibly broken record than an invented host');
});

test('migrateStoredServer: the host is recovered from a full share link too', () => {
  const out = migrateStoredServer(brokenWgServer('wireguard://SECRETKEY@vpn.acme.example:51821?publickey=P&address=10.66.10.42%2F32#Corp'));
  assert.equal(out.address, 'vpn.acme.example');
  assert.equal(out.port, 51821);
  assert.equal(out.outbound.settings.peers[0].endpoint, 'vpn.acme.example:51821');
});

test('migrateStoredServer: a hand-edited wireguard record with no peers still repairs, and never throws', () => {
  // store.json is a plain file — the repair must not assume the peer list is there.
  const s = { protocol: 'wireguard', address: '10.66.10.42/32', port: 51821, raw: 'wireguard://vpn.acme.example:51821', outbound: { protocol: 'wireguard' } };
  const out = migrateStoredServer(s);
  assert.equal(out.address, 'vpn.acme.example');
  assert.equal('settings' in out.outbound, false, 'a missing peer list is not something to invent');
});

test('migrateStoredServer: does not mutate a broken wireguard server either', () => {
  const s = brokenWgServer();
  const before = JSON.parse(JSON.stringify(s));
  migrateStoredServer(s);
  assert.deepEqual(s, before);
});

/* --------------------------- phase 2b review fixes --------------------------- */

test('splitDnsField: a resolver with a port is a resolver, not a search domain', () => {
  // dnsBuilder accepts "ip:port" and "[v6]:port"; the field must not misfile
  // them as search domains (an inert `domain:192.168.160.1:5353` and NO resolver)
  assert.deepEqual(splitDnsField('192.168.160.1:5353, acme-corp.example'), { dns: ['192.168.160.1:5353'], dnsDomains: ['acme-corp.example'] });
  assert.deepEqual(splitDnsField('[fd00::53]:53, fd00::54'), { dns: ['[fd00::53]:53', 'fd00::54'], dnsDomains: [] });
  assert.deepEqual(splitDnsField('.Corp.Example, , 1.1.1.1'), { dns: ['1.1.1.1'], dnsDomains: ['corp.example'] });
  assert.deepEqual(splitDnsField('host:99999'), { dns: [], dnsDomains: ['host:99999'] }, 'a name with a port is still a name');
  assert.deepEqual(splitDnsField(''), { dns: [], dnsDomains: [] });
});

test('migrateStoredServer: a hand-edited string dns is normalised into the lists; junk is dropped', () => {
  const s = {
    id: 'x', name: 'wg', protocol: 'wireguard', address: 'h', port: 1, raw: '',
    dns: '192.168.160.1, acme-corp.example',
    outbound: { protocol: 'wireguard', settings: { peers: [{ endpoint: 'h:1' }] } }
  };
  const out = migrateStoredServer(s);
  assert.notEqual(out, s);
  assert.deepEqual(out.dns, ['192.168.160.1']);
  assert.deepEqual(out.dnsDomains, ['acme-corp.example']);
  assert.equal(migrateStoredServer(out), out, 'nothing left to do the second time');
  const junk = migrateStoredServer(Object.assign({}, s, { dns: 42, dnsDomains: {} }));
  assert.equal('dns' in junk, false);
  assert.equal('dnsDomains' in junk, false);
  assert.equal(migrateStoredServer(s).dns !== s.dns, true, 'input never mutated');
  assert.equal(typeof s.dns, 'string');
});

/* ----------------------------- certificate pin (see certPin.js) ----------------------------- */

const PIN = 'ab11bf7ac877baa539294f5a3c864b8ed43e6fe3a9a8230fc2db7fff85c27fde';
const pinned = () => Object.assign(
  parseLink('vless://uuid-a@a.example.com:443?type=ws&security=tls&sni=a.example.com&allowInsecure=1#Pinned'),
  { certPin: PIN, certPinAt: '2026-09-03T12:00:00.000Z' });

test('applyServerEdits: clearCertPin drops the pin and its timestamp; any other edit keeps them', () => {
  const s = pinned();
  const kept = applyServerEdits(s, { name: 'Renamed', sni: 'other.example.com', allowInsecure: true });
  assert.equal(kept.certPin, PIN);
  assert.equal(kept.certPinAt, '2026-09-03T12:00:00.000Z');
  assert.equal(kept.outbound.streamSettings.tlsSettings.allowInsecure, true);

  const cleared = applyServerEdits(s, { clearCertPin: true });
  assert.equal('certPin' in cleared, false);
  assert.equal('certPinAt' in cleared, false);
  assert.equal(cleared.name, 'Pinned', 'nothing else changed');
  assert.equal(s.certPin, PIN, 'input never mutated');
  assert.equal('certPin' in applyServerEdits(s, { clearCertPin: false }), true);
});

test('share links keep allowInsecure=1 (other clients still understand it); the pin stays on the record', () => {
  const link = buildShareLink(pinned());
  assert.match(link, /[?&]allowInsecure=1/);
  assert.equal(/certPin|pinnedPeerCertSha256/i.test(link), false);
  assert.equal(parseLink(link).outbound.streamSettings.tlsSettings.allowInsecure, true);
  assert.equal('certPin' in parseLink(link), false, 'a fresh import starts unpinned');
});

/* ------------------- the edit form keeps a TCP HTTP header ------------------- */

/** Every field the edit form sends for a vless/vmess/trojan server (app.js #editSave). */
function formFields(s, over) {
  const st = s.outbound.streamSettings;
  const rq = st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.request;
  return Object.assign({
    name: s.name, address: s.address, port: String(s.port), fragment: '', noise: '', engine: 'xray',
    network: st.network, security: st.security, sni: '', fp: 'chrome', pbk: '', sid: '', allowInsecure: false,
    path: (rq && rq.path && rq.path[0]) || '', serviceName: (rq && rq.path && rq.path[0]) || '',
    host: (rq && rq.headers && rq.headers.Host && rq.headers.Host[0]) || '',
    cipherSuites: '', finalMask: ''
  }, over || {});
}

test('applyServerEdits: a rename through the form keeps the TCP HTTP header (obfuscation) whole', () => {
  const s = parseLink('vless://u@t.example.com:80?type=tcp&headerType=http&path=%2Fa&host=t.com#T');
  const out = applyServerEdits(s, formFields(s, { name: 'Renamed' }));
  assert.equal(out.name, 'Renamed');
  assert.deepEqual(out.outbound.streamSettings, s.outbound.streamSettings);
});

test('applyServerEdits: the header takes an edited path or Host, and anything the form does not show stays', () => {
  const s = parseLink('vless://u@t.example.com:80?type=tcp&headerType=http&path=%2Fa&host=t.com#T');
  // a header from a hand-made config: more than the form knows about
  s.outbound.streamSettings.tcpSettings.header.request.method = 'GET';
  s.outbound.streamSettings.tcpSettings.header.request.headers['User-Agent'] = ['Mozilla/5.0'];
  s.outbound.streamSettings.tcpSettings.header.response = { status: '200' };

  const same = applyServerEdits(s, formFields(s, { name: 'x' }));
  assert.deepEqual(same.outbound.streamSettings.tcpSettings, s.outbound.streamSettings.tcpSettings);

  const moved = applyServerEdits(s, formFields(s, { path: '/b', host: 'u.com' }));
  const h = moved.outbound.streamSettings.tcpSettings.header;
  assert.equal(h.type, 'http');
  assert.deepEqual(h.request.path, ['/b']);
  assert.deepEqual(h.request.headers.Host, ['u.com']);
  assert.deepEqual(h.request.headers['User-Agent'], ['Mozilla/5.0']);
  assert.equal(h.request.method, 'GET');
  assert.deepEqual(h.response, { status: '200' });

  const noHost = applyServerEdits(s, formFields(s, { host: '' }));
  assert.equal('Host' in noHost.outbound.streamSettings.tcpSettings.header.request.headers, false, 'a cleared Host is cleared');
});

test('applyServerEdits: leaving TCP for another transport leaves the header behind', () => {
  const s = parseLink('vless://u@t.example.com:80?type=tcp&headerType=http&path=%2Fa&host=t.com#T');
  const ws = applyServerEdits(s, formFields(s, { network: 'ws' }));
  assert.equal(ws.outbound.streamSettings.network, 'ws');
  assert.equal(ws.outbound.streamSettings.tcpSettings, undefined);
  assert.deepEqual(ws.outbound.streamSettings.wsSettings, { path: '/a', headers: { Host: 't.com' } });
  // and a kcp header type never leaks into tcp (nor the other way)
  const k = parseLink('vless://u@k.example.com:443?type=kcp&headerType=srtp&seed=S');
  const kt = applyServerEdits(k, { network: 'tcp', sni: 'x' });
  assert.equal(kt.outbound.streamSettings.tcpSettings, undefined);
  const tk = applyServerEdits(s, formFields(s, { network: 'kcp' }));
  assert.deepEqual(tk.outbound.streamSettings.kcpSettings.header, { type: 'none' });
});

test('applyServerEdits: a stored `raw` server keeps its header too', () => {
  const s = parseLink('vless://u@t.example.com:80?type=tcp&headerType=http&path=%2Fa&host=t.com#T');
  s.outbound.streamSettings.network = 'raw';   // what an older parse of type=raw stored
  const out = applyServerEdits(s, formFields(s, { network: '', name: 'x' }));   // no <option> for raw: the select reads ''
  assert.deepEqual(out.outbound.streamSettings.tcpSettings, s.outbound.streamSettings.tcpSettings);
});

/* ------------------------ httpupgrade, and raw + http ------------------------ */

test('vless: httpupgrade keeps its path and Host', () => {
  const s = parseLink('vless://u@h.example.com:443?type=httpupgrade&security=tls&sni=cdn.example.com&path=%2Fup%3Fed%3D2048&host=cdn.example.com#HU');
  const st = s.outbound.streamSettings;
  assert.equal(st.network, 'httpupgrade');
  assert.deepEqual(st.httpupgradeSettings, { path: '/up?ed=2048', host: 'cdn.example.com' });
  const back = parseLink(buildShareLink(s)).outbound.streamSettings;
  assert.deepEqual(back, st, 'the share link carries it out and in again');
});

test('vmess: httpupgrade keeps its path and Host, both ways', () => {
  const s = parseLink('vmess://' + b64(JSON.stringify({ v: '2', ps: 'VU', add: 'v.example.com', port: '80', id: 'uuid-v', aid: '0', net: 'httpupgrade', path: '/hu', host: 'front.example.com', tls: '' })));
  const st = s.outbound.streamSettings;
  assert.equal(st.network, 'httpupgrade');
  assert.deepEqual(st.httpupgradeSettings, { path: '/hu', host: 'front.example.com' });
  assert.deepEqual(parseLink(buildShareLink(s)).outbound.streamSettings, st);
});

test('type=raw is TCP: a raw + http header link keeps its header, both ways', () => {
  const s = parseLink('vless://u@t.example.com:80?type=raw&headerType=http&path=%2Fa&host=t.com#R');
  const st = s.outbound.streamSettings;
  assert.equal(st.network, 'tcp', 'every core knows tcp; only newer ones know raw');
  assert.deepEqual(st.tcpSettings, { header: { type: 'http', request: { path: ['/a'], headers: { Host: ['t.com'] } } } });
  assert.deepEqual(parseLink(buildShareLink(s)).outbound.streamSettings, st);
  // a record stored with network 'raw' still exports its header
  const stored = JSON.parse(JSON.stringify(s));
  stored.outbound.streamSettings.network = 'raw';
  assert.deepEqual(parseLink(buildShareLink(stored)).outbound.streamSettings.tcpSettings, st.tcpSettings);
  const vm = parseLink('vmess://' + b64(JSON.stringify({ v: '2', add: 'v.example.com', port: '80', id: 'u', net: 'raw', type: 'http', path: '/p', host: 'h.com' })));
  assert.deepEqual(vm.outbound.streamSettings.tcpSettings.header.request, { path: ['/p'], headers: { Host: ['h.com'] } });
});

test('applyServerEdits records which fields the user changed, across edits — a save that changes nothing records nothing', () => {
  const s = parseLink('trojan://pw@b.example.com:443?security=tls&sni=b.example.com&type=ws&path=%2Ftr&host=b.example.com#B');
  const full = (rec, over) => formFields(rec, Object.assign({ network: 'ws', security: 'tls', sni: 'b.example.com', path: '/tr', host: 'b.example.com' }, over));
  const same = applyServerEdits(s, full(s));
  assert.equal('_edited' in same, false, 'the form re-sends every field; unchanged ones are not edits');
  const a = applyServerEdits(s, full(s, { address: '104.16.1.1' }));
  assert.deepEqual(a._edited, ['address']);
  const b = applyServerEdits(a, full(a, { sni: 'front.example.com', name: 'Mine', fragment: 'tlshello,100-200,10-20' }));
  assert.deepEqual(b._edited, ['address', 'fragment', 'name', 'sni']);
  const w = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32#W');
  assert.deepEqual(applyServerEdits(w, { mtu: '1280', dns: '192.168.160.1' })._edited, ['dns', 'mtu']);
  assert.equal('_edited' in applyServerEdits(s, { clearCertPin: true }), false, 'clearing the pin is not a field of the server');
});

test('applyServerEdits records what was really saved: whitespace and a value the edit ignored are not edits', () => {
  const s = parseLink('trojan://pw@b.example.com:443?security=tls&sni=b.example.com&type=ws&path=%2Ftr&host=b.example.com#B');
  const out = applyServerEdits(s, { address: '  b.example.com  ', port: 'not-a-port', name: '   ', password: '' });
  assert.equal(out.port, 443);
  assert.equal(out.name, 'B');
  assert.equal('_edited' in out, false);
});

test('applyServerEdits records a field only when the submitted value differs from what the form showed — a rebuild’s normalisation is not an edit', () => {
  // an httpupgrade server stored before it had settings of its own: the form
  // shows an empty path, a rename re-submits it empty, and the rebuild makes
  // it `/` — the user did not touch the path, and recording it would freeze
  // the 404 the next refresh is about to repair
  const s = parseLink('vless://u@h.example.com:443?type=httpupgrade&security=tls&sni=cdn.example.com&path=%2Fup&host=cdn.example.com#HU');
  delete s.outbound.streamSettings.httpupgradeSettings;
  const out = applyServerEdits(s, formFields(s, { name: 'Renamed', network: 'httpupgrade', security: 'tls', sni: 'cdn.example.com', path: '', host: '' }));
  assert.deepEqual(out._edited, ['name']);
  // lists are compared the way the form shows them
  const w = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32&allowedips=10.0.0.0%2F8,192.168.0.0%2F16&dns=192.168.160.1,acme-corp.example#W');
  const same = applyServerEdits(w, { publicKey: 'P', localAddress: '10.0.0.5/32', allowedIPs: '10.0.0.0/8, 192.168.0.0/16', dns: '192.168.160.1, acme-corp.example', mtu: '1420', reserved: '' });
  assert.equal('_edited' in same, false);
});

test('applyServerEdits releases a field saved back to what the server’s own link gives', () => {
  const s = parseLink('trojan://pw@b.example.com:443?security=tls&sni=b.example.com&type=ws&path=%2Ftr&host=b.example.com&fragment=tlshello,1-2,1-2#B');
  const full = (rec, over) => formFields(rec, Object.assign({ network: 'ws', security: 'tls', sni: 'b.example.com', path: '/tr', host: 'b.example.com', fragment: 'tlshello,1-2,1-2' }, over));
  const a = applyServerEdits(s, full(s, { sni: 'front.example.com', address: '104.16.1.1', fragment: 'tlshello,100-200,10-20' }));
  assert.deepEqual(a._edited, ['address', 'fragment', 'sni']);
  const b = applyServerEdits(a, full(a, { sni: 'b.example.com', fragment: 'tlshello,1-2,1-2' }));
  assert.deepEqual(b._edited, ['address'], 'sni and fragment are the link’s again: the panel owns them');
  const c = applyServerEdits(b, full(b, { address: 'b.example.com' }));
  assert.equal('_edited' in c, false);
});

test('applyServerEdits: a WireGuard from a .conf records a cleared DNS — its keyless link says nothing about the server', () => {
  // A .conf import (a subscription can serve one) keeps `wireguard://host:port`:
  // no keys, no DNS. Released against THAT link, clearing the corporate DNS
  // "matched the provider" and was not recorded — the next refresh put it back.
  const w = makeWireguardServer(Object.assign(parseWireguardConf(WG_CONF), { name: 'Corp' }));
  assert.equal(w.raw, 'wireguard://vpn1.example.net:11040');
  assert.deepEqual(w.dns, ['1.1.1.1', '8.8.8.8']);
  const out = applyServerEdits(w, { dns: '' });
  assert.equal('dns' in out, false);
  assert.deepEqual(out._edited, ['dns']);
  // a link WITH its keys still speaks for the server: saved back to it, released
  const k = parseLink('wireguard://K@wg.example.com:51820?publickey=P&address=10.0.0.5%2F32#W');
  const a = applyServerEdits(k, { mtu: '1280' });
  assert.deepEqual(a._edited, ['mtu']);
  assert.equal('_edited' in applyServerEdits(a, { mtu: '1420' }), false);
});

test('applyServerEdits: httpupgrade path and Host are edited like the other transports', () => {
  const s = parseLink('vless://u@h.example.com:443?type=httpupgrade&security=tls&sni=cdn.example.com&path=%2Fup&host=cdn.example.com#HU');
  const out = applyServerEdits(s, { network: 'httpupgrade', security: 'tls', sni: 'cdn.example.com', path: '/new', host: 'other.example.com' });
  assert.deepEqual(out.outbound.streamSettings.httpupgradeSettings, { path: '/new', host: 'other.example.com' });
});

/* ---------------------- ss: plain userinfo (SIP002 / 2022) ---------------------- */

test('ss: plain method:password userinfo — mandatory for SS-2022 — is read as it is', () => {
  const s = parseLink('ss://2022-blake3-aes-128-gcm:YctPZ6U7xPPcU%2Bgp3u%2BO0A%3D%3D@1.2.3.4:8388#x');
  assert.deepEqual(s.outbound.settings.servers[0], {
    address: '1.2.3.4', port: 8388, method: '2022-blake3-aes-128-gcm', password: 'YctPZ6U7xPPcU+gp3u+O0A==', uot: true
  });
  const plain = parseLink('ss://aes-256-gcm:secret@ss.example.com:8388#P').outbound.settings.servers[0];
  assert.equal(plain.method, 'aes-256-gcm');
  assert.equal(plain.password, 'secret');
  // the export (base64 userinfo) comes back the same
  const back = parseLink(buildShareLink(s)).outbound.settings.servers[0];
  assert.equal(back.method, '2022-blake3-aes-128-gcm');
  assert.equal(back.password, 'YctPZ6U7xPPcU+gp3u+O0A==');
});

test('ss: a base64 userinfo whose padding is percent-encoded decodes cleanly', () => {
  const b = b64('aes-256-gcm:secret1');   // 19 bytes → "==" padding
  assert.ok(b.endsWith('=='));
  const s = parseLink('ss://' + b.replace(/=/g, '%3D') + '@ss.example.com:8388#P');
  assert.equal(s.outbound.settings.servers[0].method, 'aes-256-gcm');
  assert.equal(s.outbound.settings.servers[0].password, 'secret1', 'no stray bytes from the %3D');
});

test('ss: a userinfo that is neither plain nor base64 of method:password is an error, not a garbage cipher', () => {
  assert.throws(() => parseLink('ss://' + b64url('no-colon-here') + '@1.2.3.4:8388#x'), /Shadowsocks/);
  const { servers, errors } = parseMany('ss://' + b64url('no-colon-here') + '@1.2.3.4:8388#x');
  assert.equal(servers.length, 0);
  assert.equal(errors.length, 1);
});

/* ------------------------- IPv6 hosts are bracketed ------------------------- */

test('share links bracket an IPv6 host and read back the same address', () => {
  const v6 = '2001:db8::1';
  const links = [
    `vless://u@[${v6}]:443?security=tls&sni=a.com#V`,
    `trojan://pw@[${v6}]:443?security=tls#T`,
    'ss://' + b64url('aes-256-gcm:pw') + `@[${v6}]:8388#S`,
    `socks://[${v6}]:1080#K`,
    `http://[${v6}]:8080#H`,
    `wireguard://KEY@[${v6}]:51820?publickey=P#W`
  ];
  for (const l of links) {
    const s = parseLink(l);
    assert.equal(s.address, v6, l);
    const out = buildShareLink(s);
    assert.ok(out.includes(`[${v6}]:${s.port}`), `${l} → ${out}`);
    const back = parseLink(out);
    assert.equal(back.address, v6, out);
    assert.equal(back.port, s.port, out);
  }
});

test('WireGuard endpoints bracket an IPv6 host: link, form, edit, repair', () => {
  const v6 = '2606:4700:d0::a29f:c001';
  const w = parseLink(`wireguard://KEY@[${v6}]:2408?publickey=P#W`);
  assert.equal(w.outbound.settings.peers[0].endpoint, `[${v6}]:2408`);
  // the unbracketed form still parses (the port is after the last colon)
  assert.equal(parseLink(`wireguard://KEY@${v6}:2408?publickey=P#W`).outbound.settings.peers[0].endpoint, `[${v6}]:2408`);

  const edited = applyServerEdits(w, { address: '2001:db8::2', port: '51820' });
  assert.equal(edited.outbound.settings.peers[0].endpoint, '[2001:db8::2]:51820');
  const back = applyServerEdits(edited, { address: 'wg.example.com' });
  assert.equal(back.outbound.settings.peers[0].endpoint, 'wg.example.com:51820', 'a name is never bracketed');

  const made = makeWireguardServer({ endpoint: `[${v6}]:2408`, privateKey: 'K', publicKey: 'P' });
  assert.equal(made.address, v6);
  assert.equal(made.outbound.settings.peers[0].endpoint, `[${v6}]:2408`);
  assert.equal(made.raw, `wireguard://[${v6}]:2408`);
  const px = makeProxyServer({ type: 'socks', address: v6, port: 1080 });
  assert.equal(px.raw, `socks://[${v6}]:1080`);

  // a record whose endpoint was overwritten by the interface address is
  // repaired from its link — bracketed when the host is IPv6
  const broken = JSON.parse(JSON.stringify(w));
  broken.address = '10.66.10.42/32';
  broken.outbound.settings.peers[0].endpoint = '10.66.10.42/32:2408';
  assert.equal(migrateStoredServer(broken).outbound.settings.peers[0].endpoint, `[${v6}]:2408`);
});

/* ------------------------- unsupported schemes are reported ------------------------- */

test('parseMany reports a scheme it cannot import instead of dropping the line in silence', () => {
  const { servers, errors } = parseMany([
    'juicity://u:p@j.example.com:443#J',
    'naive+https://u:p@n.example.com:443#N',
    'hysteria://h.example.com:443?auth=x#H1',
    'ssr://YWJj#R',
    'vless://u1@a.example.com:443#ok',
    '# a comment',
    'https://t.me/some_channel'
  ].join('\n'));
  assert.deepEqual(servers.map(s => s.name), ['ok']);
  assert.deepEqual(errors.map(e => e.error), [
    'unsupported protocol: juicity', 'unsupported protocol: naive+https', 'unsupported protocol: hysteria', 'unsupported protocol: ssr'
  ]);
  assert.equal(errors[0].line, 'juicity://u:p@j.example.com:443#J');
});

test('a base64 subscription of nothing but unsupported lines is decoded and reported, not silently empty', () => {
  const { servers, errors } = parseMany(b64('juicity://u:p@j.example.com:443#J\nssr://YWJj#R\n'));
  assert.equal(servers.length, 0);
  assert.deepEqual(errors.map(e => e.error), ['unsupported protocol: juicity', 'unsupported protocol: ssr']);
});

test('the scheme is case-insensitive: VLESS://, Trojan://, SS://, VMESS:// import', () => {
  const vm = 'VMESS://' + b64(JSON.stringify({ v: '2', ps: 'M', add: 'm.example.com', port: '443', id: 'u', net: 'tcp' }));
  const { servers, errors } = parseMany([
    'VLESS://u1@a.example.com:443#A',
    'Trojan://pw@b.example.com:443#B',
    'SS://' + b64url('aes-256-gcm:pw') + '@c.example.com:8388#C',
    vm
  ].join('\n'));
  assert.deepEqual(errors, []);
  assert.deepEqual(servers.map(s => s.protocol), ['vless', 'trojan', 'shadowsocks', 'vmess']);
  assert.equal(servers[0].address, 'a.example.com');
  assert.equal(parseLink('WG://KEY@wg.example.com:51820?publickey=P').protocol, 'wireguard');
});

/* --------------------------- no silent duplicates --------------------------- */

test('parser.js declares each top-level function exactly once and exports each name once', () => {
  // JavaScript keeps the LAST declaration and says nothing, so two copies of a
  // helper drift apart in silence — `asList` and `repairWgDnsFields` were each
  // defined twice, and `splitDnsField` was exported twice.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'parser.js'), 'utf8');

  const names = [...src.matchAll(/^function ([A-Za-z0-9_$]+)\s*\(/gm)].map(m => m[1]);
  assert.ok(names.length > 30, `expected the whole module, found ${names.length} functions`);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], 'declared more than once');

  const block = src.slice(src.indexOf('module.exports = {'));
  const exported = [...block.matchAll(/([A-Za-z0-9_$]+)\s*[,}]/g)].map(m => m[1]);
  assert.deepEqual(exported.filter((n, i) => exported.indexOf(n) !== i), [], 'exported more than once');
});

/* ---------------- newer link parameters (v2rayN / Xray 26): ech, pcs, vcn, pqv ---------------- */

const { editFields } = require('../src/main/parser');
/** A well-formed ML-DSA-65 public key (1952 bytes, unpadded base64url) — the only shape the core takes. */
const PQV = Buffer.alloc(1952, 7).toString('base64url');

test('ech: the DNS form is kept verbatim — the `+` is part of the value, never a space', () => {
  const s = parseLink('vless://b9145efa-5e0b-4e20-a845-597a64133881@93.184.216.18:2087?encryption=none&type=ws&host=uk.example.net&path=/&security=tls&fp=firefox&sni=uk.example.net&ech=cloudflare-ech.com+udp://1.1.1.1#%F0%9F%87%AC%F0%9F%87%A7-1');
  const tls = s.outbound.streamSettings.tlsSettings;
  assert.equal(tls.echConfigList, 'cloudflare-ech.com+udp://1.1.1.1');
  assert.equal(tls.serverName, 'uk.example.net');
  assert.equal(tls.fingerprint, 'firefox');
  assert.equal(s.name, '🇬🇧-1');
  // percent-encoded the same value arrives the same; a base64 list is taken as it is
  assert.equal(parseLink('vless://u@a.example.com:443?security=tls&ech=cloudflare-ech.com%2Bhttps%3A%2F%2F1.1.1.1%2Fdns-query').outbound.streamSettings.tlsSettings.echConfigList,
    'cloudflare-ech.com+https://1.1.1.1/dns-query');
  assert.equal(parseLink('trojan://pw@a.example.com:443?ech=AEX%2B%2F%3D%3D').outbound.streamSettings.tlsSettings.echConfigList, 'AEX+/==');
  // ECH is a TLS knob: a REALITY or plain link carries none
  assert.equal(parseLink('vless://u@a.example.com:443?security=reality&ech=x').outbound.streamSettings.tlsSettings, undefined);
});

test('pcs: pins are normalised (colons, case), malformed ones dropped, several kept', () => {
  const pin = 'AB:CD:' + 'ef'.repeat(30);
  const one = parseLink(`vless://u@a.example.com:443?security=tls&pcs=${encodeURIComponent(pin)}`).outbound.streamSettings.tlsSettings;
  assert.equal(one.pinnedPeerCertSha256, 'abcd' + 'ef'.repeat(30));
  const two = parseLink(`trojan://pw@a.example.com:443?pcs=${'a'.repeat(64)},nothex,${'b'.repeat(64)}`).outbound.streamSettings.tlsSettings;
  assert.equal(two.pinnedPeerCertSha256, 'a'.repeat(64) + ',' + 'b'.repeat(64));
  assert.equal(parseLink('vless://u@a.example.com:443?security=tls&pcs=1234').outbound.streamSettings.tlsSettings.pinnedPeerCertSha256, undefined);
});

test('vcn and pqv land in the core\'s own fields; the hysteria spellings of insecure count', () => {
  const t = parseLink('vless://u@a.example.com:443?security=tls&sni=front.example&vcn=real.example,b.example').outbound.streamSettings.tlsSettings;
  assert.equal(t.verifyPeerCertByName, 'real.example,b.example');
  const r = parseLink(`vless://u@1.2.3.4:443?security=reality&pbk=K&sid=1&pqv=${PQV}`).outbound.streamSettings.realitySettings;
  assert.equal(r.mldsa65Verify, PQV);
  // the standard alphabet with padding is the same key; anything else is left out (the core refuses the config over it)
  const std = Buffer.from(PQV, 'base64url').toString('base64');
  assert.equal(parseLink(`vless://u@1.2.3.4:443?security=reality&pbk=K&sid=1&pqv=${encodeURIComponent(std)}`).outbound.streamSettings.realitySettings.mldsa65Verify, PQV);
  for (const bad of ['abc', PQV.slice(1), PQV + 'A', PQV.slice(0, -1) + '*']) {
    assert.equal(parseLink(`vless://u@1.2.3.4:443?security=reality&pbk=K&sid=1&pqv=${encodeURIComponent(bad)}`).outbound.streamSettings.realitySettings.mldsa65Verify, undefined, bad.slice(0, 8));
  }
  assert.equal(parseLink('trojan://pw@a.example.com:443?insecure=1').outbound.streamSettings.tlsSettings.allowInsecure, true);
  assert.equal(parseLink('trojan://pw@a.example.com:443?allow_insecure=true').outbound.streamSettings.tlsSettings.allowInsecure, true);
  assert.equal(parseLink('trojan://pw@a.example.com:443?insecure=0').outbound.streamSettings.tlsSettings.allowInsecure, false);
});

test('grpc authority and kcp mtu are read; vmess carries them where v2rayN puts them', () => {
  const g = parseLink('vless://u@g.example.com:443?type=grpc&serviceName=svc&authority=cdn.example&mode=gun').outbound.streamSettings.grpcSettings;
  assert.deepEqual(g, { serviceName: 'svc', multiMode: false, authority: 'cdn.example' });
  const k = parseLink('vless://u@k.example.com:443?type=kcp&headerType=wechat-video&seed=S&mtu=1350').outbound.streamSettings.kcpSettings;
  assert.deepEqual(k, { header: { type: 'wechat-video' }, seed: 'S', mtu: 1350 });

  const vm = (o) => 'vmess://' + b64(JSON.stringify(Object.assign({ v: '2', ps: 'M', add: 'm.example.com', port: '443', id: 'u' }, o)));
  const vg = parseLink(vm({ net: 'grpc', type: 'multi', host: 'auth.example', path: 'svc', tls: 'tls', sni: 's.example' })).outbound.streamSettings;
  assert.deepEqual(vg.grpcSettings, { serviceName: 'svc', multiMode: true, authority: 'auth.example' });
  const vk = parseLink(vm({ net: 'kcp', type: 'srtp', path: 'SEED' })).outbound.streamSettings;
  assert.deepEqual(vk.kcpSettings, { header: { type: 'srtp' }, seed: 'SEED' });
  const vx = parseLink(vm({ net: 'xhttp', type: 'stream-one', path: '/x', host: 'h.example' })).outbound.streamSettings;
  assert.equal(vx.xhttpSettings.mode, 'stream-one');
  const vt = parseLink(vm({ net: 'ws', tls: 'tls', insecure: '1', ech: 'e.example+udp://1.1.1.1', pcs: 'c'.repeat(64), vcn: 'n.example' })).outbound.streamSettings.tlsSettings;
  assert.equal(vt.allowInsecure, true);
  assert.equal(vt.echConfigList, 'e.example+udp://1.1.1.1');
  assert.equal(vt.pinnedPeerCertSha256, 'c'.repeat(64));
  assert.equal(vt.verifyPeerCertByName, 'n.example');
});

test('share link round trip carries ech, pcs, vcn, pqv, authority and mtu', () => {
  const links = [
    'vless://u@a.example.com:443?type=ws&security=tls&sni=s.example&host=h.example&path=%2F&ech=cloudflare-ech.com%2Budp%3A%2F%2F1.1.1.1&pcs=' + 'd'.repeat(64) + '&vcn=v.example#A',
    `vless://u@1.2.3.4:443?security=reality&sni=r.example&pbk=K&sid=ab&pqv=${PQV}#B`,
    'trojan://pw@g.example.com:443?type=grpc&serviceName=svc&authority=auth.example#C',
    'vless://u@k.example.com:443?type=kcp&headerType=srtp&seed=S&mtu=1350#D'
  ];
  for (const l of links) {
    const a = parseLink(l);
    const b = parseLink(buildShareLink(a));
    assert.deepEqual(b.outbound, a.outbound, l);
  }
  const vm = 'vmess://' + b64(JSON.stringify({ v: '2', ps: 'M', add: 'm.example.com', port: '443', id: 'u', net: 'grpc', type: 'multi', host: 'auth.example', path: 'svc', tls: 'tls', sni: 's.example', ech: 'x.example+udp://9.9.9.9', insecure: '1' }));
  const a = parseLink(vm);
  assert.deepEqual(parseLink(buildShareLink(a)).outbound, a.outbound);
});

test('an edit keeps ech / pcs / vcn / pqv / authority it does not touch, and changes the one it does', () => {
  const s = parseLink('vless://u@a.example.com:443?type=grpc&serviceName=svc&authority=auth.example&security=tls&sni=s.example&ech=e.example%2Budp%3A%2F%2F1.1.1.1&pcs=' + 'a'.repeat(64) + '&vcn=v.example#A');
  const shown = editFields(s);
  assert.equal(shown.ech, 'e.example+udp://1.1.1.1');
  assert.equal(shown.pcs, 'a'.repeat(64));
  assert.equal(shown.vcn, 'v.example');
  assert.equal(shown.host, 'auth.example', 'the form\'s Host is gRPC\'s authority');
  // a rename re-sends every field as shown: nothing changes
  const renamed = applyServerEdits(s, Object.assign({}, shown, { name: 'B' }));
  assert.deepEqual(renamed.outbound.streamSettings, s.outbound.streamSettings);
  // a field the form never sends survives a rebuild of the stream
  const other = applyServerEdits(s, { sni: 'other.example' });
  assert.equal(other.outbound.streamSettings.tlsSettings.echConfigList, 'e.example+udp://1.1.1.1');
  assert.equal(other.outbound.streamSettings.grpcSettings.authority, 'auth.example');
  // the edited value wins, an emptied one clears
  const ech = applyServerEdits(s, Object.assign({}, shown, { ech: 'AEXX', pcs: '' }));
  assert.equal(ech.outbound.streamSettings.tlsSettings.echConfigList, 'AEXX');
  assert.equal(ech.outbound.streamSettings.tlsSettings.pinnedPeerCertSha256, undefined);
  assert.deepEqual(ech._edited, ['ech', 'pcs']);
  const r = parseLink(`vless://u@1.2.3.4:443?security=reality&sni=r.example&pbk=K&sid=ab&pqv=${PQV}#B`);
  assert.equal(applyServerEdits(r, { sni: 'x.example' }).outbound.streamSettings.realitySettings.mldsa65Verify, PQV);
});

/* ------------------------------ Shadowsocks plugins ------------------------------ */

test('ss: obfs-local http becomes RAW with an HTTP header; v2ray-plugin websocket+tls becomes WS over TLS', () => {
  const ui = b64url('chacha20-ietf-poly1305:pw');
  const obfs = parseLink(`ss://${ui}@o.example.com:8388/?plugin=${encodeURIComponent('obfs-local;obfs=http;obfs-host=www.bing.com')}#O`);
  assert.deepEqual(obfs.outbound.streamSettings, {
    network: 'tcp', security: 'none',
    tcpSettings: { header: { type: 'http', request: { path: ['/'], headers: { Host: ['www.bing.com'] } } } }
  });
  assert.equal(obfs.outbound.settings.servers[0].password, 'pw');
  const v2 = parseLink(`ss://${ui}@v.example.com:443?plugin=${encodeURIComponent('v2ray-plugin;mode=websocket;tls;host=cdn.example.com;path=/ws\\;x')}#V`);
  const st = v2.outbound.streamSettings;
  assert.equal(st.network, 'ws');
  assert.deepEqual(st.wsSettings, { path: '/ws;x', headers: { Host: 'cdn.example.com' } });
  assert.equal(st.security, 'tls');
  assert.equal(st.tlsSettings.serverName, 'cdn.example.com');
  // and back: the plugin is in the exported link, and it parses to the same thing
  for (const s of [obfs, v2]) assert.deepEqual(parseLink(buildShareLink(s)).outbound, s.outbound);
  // a plain link stays plain TCP, exactly as before
  assert.deepEqual(parseLink(`ss://${ui}@p.example.com:8388#P`).outbound.streamSettings, { network: 'tcp' });
});

test('ss: a plugin the core cannot stand in for is refused by name, not imported dead', () => {
  const ui = b64url('aes-256-gcm:pw');
  const { servers, errors } = parseMany([
    `ss://${ui}@a.example.com:8388/?plugin=${encodeURIComponent('obfs-local;obfs=tls;obfs-host=x')}#A`,
    `ss://${ui}@b.example.com:8388/?plugin=${encodeURIComponent('v2ray-plugin;mode=quic')}#B`,
    `ss://${ui}@c.example.com:8388/?plugin=${encodeURIComponent('v2ray-plugin;mux=4')}#C`,
    `ss://${ui}@d.example.com:8388/?plugin=shadow-tls#D`
  ].join('\n'));
  assert.equal(servers.length, 0);
  assert.equal(errors.length, 4);
  assert.match(errors[0].error, /obfs=tls/);
  assert.match(errors[1].error, /mode=quic/);
  assert.match(errors[2].error, /mux/);
  assert.match(errors[3].error, /shadow-tls/);
});

/* ------------------------------ Hysteria2 ------------------------------ */

test('hysteria2: the link becomes the core\'s hysteria outbound (version 2) over the hysteria transport', () => {
  const s = parseLink('hysteria2://p%40ss@h.example.com:8443/?sni=s.example&insecure=1&obfs=salamander&obfs-password=OB&alpn=h3#%F0%9F%9A%80%20H');
  assert.equal(s.protocol, 'hysteria2');
  assert.equal(s.name, '🚀 H');
  assert.equal(s.address, 'h.example.com');
  assert.equal(s.port, 8443);
  assert.deepEqual(s.outbound, {
    protocol: 'hysteria',
    settings: { version: 2, address: 'h.example.com', port: 8443 },
    streamSettings: {
      network: 'hysteria',
      security: 'tls',
      tlsSettings: { serverName: 's.example', allowInsecure: true, alpn: ['h3'] },
      hysteriaSettings: { version: 2, auth: 'p@ss' },
      finalmask: { udp: [{ type: 'salamander', settings: { password: 'OB' } }] }
    }
  });
});

test('hysteria2: hy2://, a pin, ECH, the SNI defaulting to the host, and no fingerprint', () => {
  const s = parseLink('hy2://pw@h.example.com:443?pinSHA256=' + 'AB:'.repeat(31) + 'AB&ech=AEXX#H');
  const tls = s.outbound.streamSettings.tlsSettings;
  assert.equal(tls.serverName, 'h.example.com');
  assert.equal(tls.pinnedPeerCertSha256, 'ab'.repeat(32));
  assert.equal(tls.echConfigList, 'AEXX');
  assert.equal(tls.allowInsecure, false);
  assert.equal(tls.fingerprint, undefined, 'QUIC has no uTLS fingerprint');
  assert.equal(s.outbound.streamSettings.finalmask, undefined);
  // an IP host sends no SNI of its own
  assert.equal(parseLink('hy2://pw@1.2.3.4:443').outbound.streamSettings.tlsSettings.serverName, '');
  assert.equal(parseLink('hy2://pw@[2001:db8::1]:443').address, '2001:db8::1');
});

test('hysteria2: port hopping from the host part or mport becomes a udphop mask, last in the list', () => {
  const a = parseLink('hysteria2://pw@h.example.com:20000-30000/?obfs=salamander&obfs-password=X#A');
  assert.equal(a.port, 20000);
  assert.deepEqual(a.outbound.streamSettings.finalmask.udp, [
    { type: 'salamander', settings: { password: 'X' } },
    { type: 'udphop', settings: { mode: 'intervalLocal,intervalRemote', interval: '30', remotePorts: '20000-30000' } }
  ]);
  const b = parseLink('hysteria2://pw@h.example.com:443/?mport=443,5000:6000#B');
  assert.equal(b.port, 443);
  assert.deepEqual(b.outbound.streamSettings.finalmask.udp, [
    { type: 'udphop', settings: { mode: 'intervalLocal,intervalRemote', interval: '30', remotePorts: '443,5000-6000' } }
  ]);
  const c = parseLink('hysteria2://pw@h.example.com:443/?up=50&down=200%20mbps#C');
  assert.deepEqual(c.outbound.streamSettings.finalmask, { quicParams: { brutalUp: '50 mbps', brutalDown: '200 mbps' } });
  assert.equal(parseLink('hysteria2://pw@h.example.com:443/?mport=junk').outbound.streamSettings.finalmask, undefined);
});

test('hysteria2: share link round trip, and an edit that changes only what it says', () => {
  const s = parseLink('hysteria2://pw@h.example.com:443/?sni=s.example&insecure=1&obfs=salamander&obfs-password=OB&mport=20000-30000&ech=e.example%2Budp%3A%2F%2F1.1.1.1&pinSHA256=' + 'c'.repeat(64) + '#H');
  assert.deepEqual(parseLink(buildShareLink(s)).outbound, s.outbound);
  const shown = editFields(s);
  assert.deepEqual(
    { password: shown.password, sni: shown.sni, allowInsecure: shown.allowInsecure, obfsPassword: shown.obfsPassword, mport: shown.mport, ech: shown.ech, pcs: shown.pcs },
    { password: 'pw', sni: 's.example', allowInsecure: true, obfsPassword: 'OB', mport: '20000-30000', ech: 'e.example+udp://1.1.1.1', pcs: 'c'.repeat(64) });
  // the form sends everything back unchanged: the record does not change
  const same = applyServerEdits(s, Object.assign({}, shown));
  assert.deepEqual(same.outbound, s.outbound);
  assert.equal(same._edited, undefined);
  // a new address, password and obfs password; hopping and the pin cleared
  const ed = applyServerEdits(s, Object.assign({}, shown, { address: '5.6.7.8', port: '8443', password: 'NEW', obfsPassword: 'OB2', mport: '', pcs: '' }));
  assert.deepEqual(ed.outbound.settings, { version: 2, address: '5.6.7.8', port: 8443 });
  assert.equal(ed.outbound.streamSettings.hysteriaSettings.auth, 'NEW');
  assert.deepEqual(ed.outbound.streamSettings.finalmask, { udp: [{ type: 'salamander', settings: { password: 'OB2' } }] });
  assert.equal(ed.outbound.streamSettings.tlsSettings.pinnedPeerCertSha256, undefined);
  assert.equal(ed.outbound.streamSettings.tlsSettings.echConfigList, 'e.example+udp://1.1.1.1');
  assert.deepEqual(ed._edited, ['address', 'mport', 'obfsPassword', 'password', 'pcs', 'port']);
});

/* ------------------------------ review round (v1.18.0-beta) ------------------------------ */

test('a gRPC link with an authority and no SNI: a rename leaves the SNI empty (the Host field is the authority, not the SNI\'s fallback)', () => {
  const s = parseLink('vless://u@front.example.com:443?type=grpc&security=tls&serviceName=s&authority=real.example.com#G');
  assert.equal(s.outbound.streamSettings.tlsSettings.serverName, '');
  const renamed = applyServerEdits(s, Object.assign({}, editFields(s), { name: 'G2' }));
  assert.deepEqual(renamed.outbound, s.outbound);
  // a link that names its host and no sni keeps what it parsed to
  const h = parseLink('vless://u@a.example.com:443?type=grpc&security=tls&serviceName=s&host=h.example#H');
  assert.deepEqual(applyServerEdits(h, Object.assign({}, editFields(h), { name: 'H2' })).outbound, h.outbound);
});

test('hysteria2: bandwidth below the core\'s minimum or in a unit it does not know is left out; engine= is read', () => {
  const qp = (q) => { const fm = parseLink('hysteria2://pw@h.example.com:443/?' + q).outbound.streamSettings.finalmask; return fm && fm.quicParams; };
  assert.deepEqual(qp('up=100kbps&down=100ps'), undefined);
  assert.deepEqual(qp('up=0.4&down=600kbps'), { brutalDown: '600kbps' });
  assert.deepEqual(qp('up=1gbps&down=0.5'), { brutalUp: '1gbps', brutalDown: '0.5 mbps' });
  assert.equal(parseLink('hysteria2://pw@h.example.com:443/?engine=xray-pattn').engine, 'xray-pattn');
  assert.equal(parseLink('hysteria2://pw@h.example.com:443/?engine=xray').engine, undefined);
});

test('share links keep a hop interval other than 30 and obfs-local\'s obfs-uri', () => {
  const h = parseLink('hysteria2://pw@h.example.com:443/?mport=20000-30000&hopInterval=10-20#H');
  assert.equal(h.outbound.streamSettings.finalmask.udp[0].settings.interval, '10-20');
  assert.deepEqual(parseLink(buildShareLink(h)).outbound, h.outbound);
  assert.equal(buildShareLink(parseLink('hysteria2://pw@h.example.com:443/?mport=20000-30000#H')).includes('hopInterval'), false);
  const o = parseLink(`ss://${b64url('aes-256-gcm:pw')}@o.example.com:8388/?plugin=${encodeURIComponent('obfs-local;obfs=http;obfs-host=b.example;obfs-uri=/x')}#O`);
  assert.deepEqual(o.outbound.streamSettings.tcpSettings.header.request.path, ['/x']);
  assert.deepEqual(parseLink(buildShareLink(o)).outbound, o.outbound);
});

/* ---------- v1.35.2: `pcn`, the core's own key names, keys a link carries that are not read ---------- */

// the owner's two links (2026-10-28): Fastly-fronted XHTTP, one with `pcn`, one with `pcs`
const PCN_LINK = 'vless://a746d343-c046-42c3-a305-e88cc7c86c25@93.184.216.160:443?encryption=none&type=xhttp&mode=auto&host=oslo-cdn.example.net&path=/&extra=%7B%22mode%22:%22auto%22,%22xPaddingBytes%22:%22100-1000%22%7D&security=tls&sni=firefox.com&pcn=default.ssl.fastly.net#F%20%20%F0%9F%87%B3%F0%9F%87%B4-sadal';
const PCS_LINK = 'vless://160f2169-c6e6-42e6-af79-77c3b224bd68@93.184.216.160:443?extra=%7B%0A%20%20%22mode%22%20%3A%20%22auto%22%2C%0A%20%20%22xPaddingBytes%22%20%3A%20%22100-1000%22%0A%7D&type=xhttp&path=%2F&fp=firefox&security=tls&mode=auto&encryption=none&sni=firefox.com&allowInsecure=0&host=aut-cdn.example.net&insecure=0&pcs=659a4f8e4c80495da01b5a318d5d4d778d3ab3ef36b62d439ddd4ac144ed63a3#F%20%F0%9F%87%A6%F0%9F%87%B9-Sadra';

test('`pcn` is vcn under another panel\'s name: the certificate checked against it, not the SNI — shared back as vcn', () => {
  const { parseLink, buildShareLink } = require('../src/main/parser');
  const s = parseLink(PCN_LINK);
  assert.deepEqual(s.outbound.streamSettings.tlsSettings, { serverName: 'firefox.com', allowInsecure: false, fingerprint: 'chrome', verifyPeerCertByName: 'default.ssl.fastly.net' });
  assert.deepEqual(s.outbound.streamSettings.xhttpSettings, { path: '/', host: 'oslo-cdn.example.net', mode: 'auto', extra: { mode: 'auto', xPaddingBytes: '100-1000' } });
  const share = buildShareLink(s);
  assert.match(share, /[?&]vcn=default\.ssl\.fastly\.net(&|#|$)/);
  assert.doesNotMatch(share, /[?&]pcn=/);
  assert.equal(parseLink(share).outbound.streamSettings.tlsSettings.verifyPeerCertByName, 'default.ssl.fastly.net', 'the shared link reads back the same');
  // vcn wins when a link carries both; a trojan and a hysteria2 read it the same way
  assert.equal(parseLink('trojan://pw@a.example.com:443?security=tls&vcn=a.example&pcn=b.example').outbound.streamSettings.tlsSettings.verifyPeerCertByName, 'a.example');
  assert.equal(parseLink('hysteria2://pw@h.example.com:443/?sni=s.example&pcn=real.example').outbound.streamSettings.tlsSettings.verifyPeerCertByName, 'real.example');
  // vmess's JSON form
  const vm = 'vmess://' + Buffer.from(JSON.stringify({ v: '2', ps: 'v', add: 'a.example.com', port: '443', id: '11111111-1111-1111-1111-111111111111', net: 'ws', tls: 'tls', sni: 'firefox.com', pcn: 'default.ssl.fastly.net' })).toString('base64');
  assert.equal(parseLink(vm).outbound.streamSettings.tlsSettings.verifyPeerCertByName, 'default.ssl.fastly.net');
});

test('`pcs` reads exactly as before v1.35.2 — the owner\'s link, every TLS field', () => {
  const { parseLink, buildShareLink } = require('../src/main/parser');
  const s = parseLink(PCS_LINK);
  assert.deepEqual(s.outbound.streamSettings.tlsSettings, {
    serverName: 'firefox.com', allowInsecure: false, fingerprint: 'firefox',
    pinnedPeerCertSha256: '659a4f8e4c80495da01b5a318d5d4d778d3ab3ef36b62d439ddd4ac144ed63a3'
  });
  assert.match(buildShareLink(s), /[?&]pcs=659a4f8e4c80495da01b5a318d5d4d778d3ab3ef36b62d439ddd4ac144ed63a3(&|#|$)/);
});

test('the core\'s own key names in a link: serverName for sni, fingerprint for fp — sni / fp win when both are there', () => {
  const { parseLink } = require('../src/main/parser');
  const tls = (l) => parseLink(l).outbound.streamSettings.tlsSettings;
  assert.equal(tls('vless://u@1.2.3.4:443?security=tls&serverName=s.example').serverName, 's.example');
  assert.equal(tls('vless://u@1.2.3.4:443?security=tls&fingerprint=safari').fingerprint, 'safari');
  assert.equal(tls('vless://u@1.2.3.4:443?security=tls&sni=a.example&serverName=b.example&fp=ios&fingerprint=safari').serverName, 'a.example');
  assert.equal(tls('vless://u@1.2.3.4:443?security=tls&sni=a.example&serverName=b.example&fp=ios&fingerprint=safari').fingerprint, 'ios');
  const r = parseLink('vless://u@1.2.3.4:443?security=reality&serverName=r.example&fingerprint=edge&pbk=' + 'A'.repeat(43)).outbound.streamSettings.realitySettings;
  assert.deepEqual([r.serverName, r.fingerprint], ['r.example', 'edge']);
});

test('a link\'s keys this app does not read are named (VLESS, Trojan, Hysteria2); the owner\'s links have none left; parseMany counts them', () => {
  const { unreadLinkKeys, unreadText, parseMany } = require('../src/main/parser');
  assert.deepEqual(unreadLinkKeys(PCN_LINK), []);
  assert.deepEqual(unreadLinkKeys(PCS_LINK), []);
  assert.deepEqual(unreadLinkKeys('vless://u@a.example.com:443?security=tls&foo=1&packetEncoding=xudp&remarks=x&zz=2'), ['foo', 'zz'], 'packetEncoding and remarks are harmless');
  assert.deepEqual(unreadLinkKeys('hy2://pw@h.example.com:443/?sni=s&obfs=salamander&obfs-password=x&fastopen=1'), ['fastopen']);
  assert.deepEqual(unreadLinkKeys('trojan://pw@a.example.com:443'), []);
  assert.deepEqual(unreadLinkKeys('ss://abc@a.example.com:443?plugin=x&foo=1'), [], 'a kind not listed: nothing said');
  const r = parseMany([PCN_LINK, 'trojan://pw@a.example.com:443?bogus=1', 'vless://u@b.example.com:443?bogus=2&other=1'].join('\n'));
  assert.equal(r.servers.length, 3);
  assert.deepEqual(r.unread, { bogus: 2, other: 1 });
  assert.equal(unreadText(r.unread), 'bogus ×2, other ×1');
  assert.equal(unreadText({}), '');
});

test('the keys each kind of link is read for are the shared list Android reads too (plan 06 I6)', () => {
  const { LINK_KEYS, HARMLESS_LINK_KEYS } = require('../src/main/parser');
  const fx = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'links', 'link-keys.json'), 'utf8'));
  const mine = {};
  for (const [k, v] of Object.entries(LINK_KEYS)) mine[k] = [...v].sort();
  assert.deepEqual(mine, fx.keys, 'parser.js LINK_KEYS against tests/fixtures/links/link-keys.json — LinkParserValuesTest holds Android to the same file');
  assert.deepEqual([...HARMLESS_LINK_KEYS].sort(), fx.harmless);
});

test('an import, a single link and a subscription\'s refresh say the keys they did not read — desktop and headless service', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const R = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  for (const f of ['src/main/main.js', 'src/server/service.js']) {
    const s = R(f);
    assert.match(s, /const \{ servers: parsed, errors, unread \} = parseMany\(text\);\s*sayUnread\(unread, 'These links'\);/, f + ': import');
    assert.match(s, /const server = parseLink\(link\);\s*sayUnread\(Object\.fromEntries\(unreadLinkKeys\(link\)\.map\(\(k\) => \[k, 1\]\)\), `"\$\{server\.name\}"`\);/, f + ': one link');
    assert.match(s, /onUpdate: \(sub, info\) => \{\s*sayUnread\(info && info\.unread, `Subscription "\$\{sub\.name\}"`\);/, f + ': a refresh');
    assert.match(s, /their links carry parameters this app does not read — \$\{text\}; those settings are not applied/, f + ': the line');
  }
});
