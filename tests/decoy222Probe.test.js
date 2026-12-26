'use strict';
/**
 * scripts/probe-decoy222.js (Xray-PattN's Decoy222 on the wire, CI's `decoy222`
 * job, root and five network namespaces) — kept honest here without a core, root or
 * a network: it refuses to run anywhere but CI and skips a core older than
 * Decoy222; its readers read what they say (a real OpenSSL ClientHello cut into
 * records anywhere, captures made here the way Decoy222 puts a decoy, the tail and
 * the retransmission on the wire); its rounds ask for what Decoy222 parses, with
 * TTLs that die between the DPI's hop and the server of its own topology; its
 * configs bind no wildcard address and none of the app's ports; and the job runs it
 * as root on the suggested Xray-PattN.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const { Duplex } = require('node:stream');
const { spawnSync } = require('node:child_process');
const D = require('../scripts/probe-decoy222');

const ROOT = path.join(__dirname, '..');
const PROBE_FILE = path.join(ROOT, 'scripts', 'probe-decoy222.js');
const PROBE = fs.readFileSync(PROBE_FILE, 'utf8').replace(/\r\n/g, '\n');
const YML = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');

/** test.yml's job `id` as text. */
function job(id) {
  const at = YML.indexOf(`\n  ${id}:\n`);
  assert.ok(at >= 0, `test.yml has a ${id} job`);
  const rest = YML.slice(at + 1);
  const end = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255]);

/** The first record a Node TLS client writes for `servername` — a real (OpenSSL) ClientHello — on an in-memory stream: no network. */
function opensslHello(servername, extra = {}) {
  return new Promise((resolve, reject) => {
    let got = Buffer.alloc(0), settled = false, client = null;
    const sock = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        got = Buffer.concat([got, chunk]);
        cb();
        if (!settled && got.length >= 5 && got.length >= 5 + got.readUInt16BE(3)) {
          settled = true;
          resolve(got.subarray(0, 5 + got.readUInt16BE(3)));
          setImmediate(() => { if (client) client.destroy(); sock.destroy(); });
        }
      }
    });
    client = tls.connect(Object.assign({ socket: sock, servername, rejectUnauthorized: false }, extra));
    client.on('error', () => {});
    setTimeout(() => { if (!settled) { settled = true; reject(new Error('no ClientHello written')); } }, 5000).unref();
  });
}

/** A ClientHello record by hand: a 32-byte session id, three suites, SNI `name` (none for null) and `pad` bytes of padding (extension 21). */
function handHello(name, pad = 0) {
  const sni = name === null ? Buffer.alloc(0) : Buffer.from(name);
  const sniExt = name === null ? Buffer.alloc(0) : Buffer.concat([u16(0), u16(sni.length + 5), u16(sni.length + 3), Buffer.from([0]), u16(sni.length), sni]);
  const padExt = pad ? Buffer.concat([u16(21), u16(pad), Buffer.alloc(pad)]) : Buffer.alloc(0);
  const exts = Buffer.concat([sniExt, padExt]);
  const body = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32, 7), Buffer.from([32]), Buffer.alloc(32, 9),
    u16(6), Buffer.from([0x13, 1, 0x13, 2, 0x13, 3]), Buffer.from([1, 0]), u16(exts.length), exts]);
  const hs = Buffer.concat([Buffer.from([1, body.length >> 16, (body.length >> 8) & 255, body.length & 255]), body]);
  return Buffer.concat([Buffer.from([0x16, 3, 1]), u16(hs.length), hs]);
}

/** decoy.go's tlsRecordSplit: a TLS record cut into records at offsets of the record (its header included). */
function recordSplit(data, ...cuts) {
  const end = 5 + data.readUInt16BE(3);
  const body = data.subarray(5, end);
  const bounds = [0, ...cuts.map((c) => c - 5), body.length];
  const out = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const part = body.subarray(bounds[i], bounds[i + 1]);
    out.push(Buffer.from([data[0], data[1], data[2]]), u16(part.length), part);
  }
  return Buffer.concat([...out, data.subarray(end)]);
}

const ip4 = (s) => Buffer.from(s.split('.').map(Number));
/** One Ethernet frame: IPv4 (with `ipOpts`) and TCP (with `tcpOpts`), by default from the client to the server's :443. */
function frame({ ttl = 64, ipOpts = Buffer.alloc(0), src = '10.202.1.2', dst = '10.202.4.2', sport = 40000, dport = 443, seq, flags = 0x18, tcpOpts = Buffer.alloc(0), payload = Buffer.alloc(0) }) {
  const tcp = Buffer.alloc(20 + tcpOpts.length);
  tcp.writeUInt16BE(sport, 0);
  tcp.writeUInt16BE(dport, 2);
  tcp.writeUInt32BE(seq >>> 0, 4);
  tcp[12] = ((20 + tcpOpts.length) / 4) << 4;
  tcp[13] = flags;
  tcpOpts.copy(tcp, 20);
  const ihl = 20 + ipOpts.length;
  const ip = Buffer.alloc(ihl);
  ip[0] = 0x40 | (ihl / 4);
  ip.writeUInt16BE(ihl + tcp.length + payload.length, 2);
  ip[8] = ttl;
  ip[9] = 6;
  ip4(src).copy(ip, 12);
  ip4(dst).copy(ip, 16);
  ipOpts.copy(ip, 20);
  const eth = Buffer.alloc(14);
  eth.writeUInt16BE(0x0800, 12);
  return Buffer.concat([eth, ip, tcp, payload]);
}
/** A libpcap file (little-endian) of these frames; link 101 (raw IP) drops their Ethernet header. */
function pcap(frames, link = 1) {
  const head = Buffer.alloc(24);
  head.writeUInt32LE(0xa1b2c3d4, 0);
  head.writeUInt16LE(2, 4);
  head.writeUInt16LE(4, 6);
  head.writeUInt32LE(262144, 16);
  head.writeUInt32LE(link, 20);
  const recs = frames.map((f0, k) => {
    const f = link === 101 ? f0.subarray(14) : f0;
    const h = Buffer.alloc(16);
    h.writeUInt32LE(1700000000 + k, 0);
    h.writeUInt32LE(f.length, 8);
    h.writeUInt32LE(f.length, 12);
    return Buffer.concat([h, f]);
  });
  return Buffer.concat([head, ...recs]);
}

const MD5_OPT = Buffer.concat([Buffer.from([19, 18]), Buffer.alloc(16, 0xab), Buffer.from([1, 1])]);   // kind 19, then two NOPs
const IP_NOPS = Buffer.from([1, 1, 1, 1]);                                                             // Decoy222's ipopt: four NOP options
const ISN = 0xfffffff0;   // the stream crosses 2^32 on purpose

/**
 * The wire as Decoy222 makes it (decoy.go): the SYN, a hop probe, the server's SYN-ACK, the decoy on ISN + 1,
 * the tail of the real hello (written normally after it), then the retransmission: the first record of the
 * real hello, on the decoy's own sequence numbers. `decoyOpts` gives the decoy its drop.
 */
function decoyWire(decoyOpts = {}) {
  const real = handHello(D.REAL, 600);
  const decoy = handHello(D.DECOY, 100);
  const n = decoy.length;
  const framed = recordSplit(real, n);
  return [
    frame({ seq: ISN, flags: 0x02 }),                                                    // #0 the connection's SYN
    frame({ sport: 40001, seq: 5, flags: 0x02, ttl: 3 }),                                // #1 a hop probe (auto)
    frame({ src: '10.202.4.2', dst: '10.202.1.2', sport: 443, dport: 40000, seq: 77, flags: 0x12 }),   // #2 the server's SYN-ACK
    frame(Object.assign({ seq: ISN + 1, payload: decoy }, decoyOpts)),                   // #3 the decoy
    frame({ seq: ISN + 1 + n, payload: framed.subarray(n) }),                            // #4 the tail
    frame({ seq: ISN + 1, payload: framed.subarray(0, n) })                              // #5 the retransmission
  ];
}

test('the probe runs only in CI: without IRNF_DECOY_PROBE (and Linux, root) it refuses before touching anything', () => {
  const r = spawnSync(process.execPath, [PROBE_FILE], { encoding: 'utf8', env: Object.assign({}, process.env, { IRNF_DECOY_PROBE: '' }), timeout: 15000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /CI only/);
  assert.match(PROBE, /process\.env\.IRNF_DECOY_PROBE !== '1' \|\| process\.platform !== 'linux' \|\| !process\.getuid \|\| process\.getuid\(\) !== 0/);
});

test('the version gate: Decoy222 from Xray-PattN 26.12.14 on; an older core is a skip (exit 0), not a failure', () => {
  assert.equal(D.DECOY_SINCE, '26.12.14');
  // auto's own fallback to ipopt / md5 came with the second grammar
  assert.equal(D.AUTO_FALLBACK_SINCE, require('../src/renderer/dialMode').SINCE.decoy2);
  // the real name cut across two records, and the words that say how, with 26.12.25
  assert.equal(D.NAME_CUT_SINCE, require('../src/renderer/dialMode').SINCE.cut);
  const cases = [
    ['Xray 26.12.15 (Xray, Penetrates Everything.) 0123abc (go1.25.5 linux/amd64)', true], ['26.12.14', true], ['v27.1.2', true],
    ['26.12.13', false], ['Xray 26.11.1 (Xray, Penetrates Everything.)', false], ['26.12.14-beta.1', false], ['', false], ['Xray', false]
  ];
  for (const [v, want] of cases) assert.equal(D.hasDecoy222(v), want, v);
  assert.match(PROBE, /if \(!hasDecoy222\(banner\)\) \{[\s\S]*?process\.exit\(0\);\n {2}\}/, 'the skip exits 0');
  // the suggested Xray-PattN has it: the job probes, it does not skip
  assert.equal(D.hasDecoy222(require('../src/main/coreVersions').SUGGESTED['xray-pattn']), true);
});

test('a real ClientHello (OpenSSL’s) reads whole, and across the records Decoy222 cuts it into — even through its name', async () => {
  const h = await opensslHello(D.REAL, { ALPNProtocols: ['h2', 'http/1.1'] });
  assert.equal(D.clientHelloSni(h), D.REAL);
  assert.equal(D.parseHello(h).end, h.length);
  const at = h.indexOf(Buffer.from(D.REAL));
  assert.ok(at > 0);
  for (const cut of [6, 9, 40, at, at + 4, h.length - 1]) assert.equal(D.clientHelloSni(recordSplit(h, cut)), D.REAL, `cut at ${cut}`);
  const three = recordSplit(h, 40, at + 4);
  assert.equal(D.clientHelloSni(three), D.REAL);
  assert.equal(D.parseHello(three).end, three.length, 'the hello ends with the record that completed it');
  // what follows the hello in the stream is left alone
  assert.equal(D.clientHelloSni(Buffer.concat([h, Buffer.from([0x14, 3, 3, 0, 1, 1])])), D.REAL);
  // cut short, the first record alone, no handshake, a handshake that is no ClientHello: null
  assert.equal(D.clientHelloSni(h.subarray(0, h.length - 1)), null);
  assert.equal(D.clientHelloSni(recordSplit(h, at + 4).subarray(0, at + 4)), null);
  assert.equal(D.clientHelloSni(Buffer.from([0x17, 3, 3, 0, 1, 0])), null);
  const serverHello = Buffer.from(h);
  serverHello[5] = 2;
  assert.equal(D.clientHelloSni(serverHello), null);
  assert.equal(D.clientHelloSni(Buffer.alloc(0)), null);
  assert.equal(D.clientHelloSni('not a buffer'), null);
  // a hello that names nothing reads as '' (crypto/tls sends no SNI for an IP)
  assert.equal(D.clientHelloSni(handHello(null, 10)), '');
  assert.equal(D.clientHelloSni(handHello(D.DECOY)), D.DECOY);
});

test('a decoy is read as far as its segment goes: a whole hello, or one cut off after its name (the hellostart and fullhello fallbacks)', () => {
  const h = handHello(D.DECOY, 300);
  assert.equal(D.decoyName(h), D.DECOY);
  const afterName = h.indexOf(Buffer.from(D.DECOY)) + D.DECOY.length;
  assert.equal(D.clientHelloSni(h.subarray(0, afterName)), null, 'not a whole hello');
  assert.equal(D.decoyName(h.subarray(0, afterName)), D.DECOY);
  assert.equal(D.decoyName(h.subarray(0, afterName - 1)), null, 'the name cut short is no name');
  assert.equal(D.decoyName(handHello(null, 300).subarray(0, 200)), null, 'no server_name seen');
  assert.equal(D.decoyName(Buffer.from([0x17, 3, 3, 0, 1, 0])), null);
  // the first record of the real hello as Decoy222 frames it is no decoy: its name lies in the second
  const real = handHello(D.REAL, 0);
  assert.equal(D.decoyName(recordSplit(real, 60).subarray(0, 60)), null);
});

test('TCP options: the kinds in order, NOPs skipped, a broken list stops', () => {
  assert.deepEqual(D.tcpOptionKinds(Buffer.from([2, 4, 5, 0xb4, 1, 1, 8, 10, 0, 0, 0, 1, 0, 0, 0, 2])), [2, 8]);
  assert.deepEqual(D.tcpOptionKinds(MD5_OPT), [19]);
  assert.deepEqual(D.tcpOptionKinds(Buffer.from([1, 0, 19, 18])), [], 'the end of the list ends it');
  assert.deepEqual(D.tcpOptionKinds(Buffer.from([8, 0, 19])), [], 'a length below 2 ends it');
});

test('a capture of the Decoy222 wire: the decoy on ISN + 1 first, then the tail and the retransmission that carry the real hello', () => {
  const side = D.analyze(D.readPcap(pcap(decoyWire({ ttl: 2 }))), 443, D.DECOY);
  const f = side.main;
  assert.equal(f.hello, D.REAL, 'the stream the server holds starts with the real hello: the retransmission replaced the decoy');
  assert.equal(f.decoys.length, 1);
  const [d] = f.decoys;
  assert.deepEqual([d.name, d.i, d.off, d.ttl, d.md5, d.ipOptions], [D.DECOY, 3, 1, 2, false, false]);
  assert.deepEqual(f.carriers.map((s) => s.i).sort(), [4, 5]);
  assert.equal(f.firstCarrier, 4);
  assert.ok(d.i < f.firstCarrier, 'the decoy before every segment of the real hello');
  assert.ok(f.carriers.every((s) => s.ttl === 64 && !s.md5 && !s.ipOptions));
  assert.deepEqual(side.syns.map((s) => s.ttl), [64, 3], 'the SYNs: the connection’s and a probe’s; not the server’s SYN-ACK');
  assert.deepEqual(side.raw.map((s) => s.i), [3], 'the decoy name’s bytes are in the decoy alone');
  assert.equal(side.dataFlows, 1);
  assert.equal(side.dataSegs, 3);
  // the same capture as raw IP
  const raw = D.analyze(D.readPcap(pcap(decoyWire({ ttl: 2 }), 101)), 443, D.DECOY);
  assert.deepEqual([raw.main.hello, raw.main.decoys.map((x) => x.i), raw.main.firstCarrier], [D.REAL, [3], 4]);
});

test('the drops a capture tells apart: the MD5 option, IP options; the real hello without them', () => {
  const md5 = D.analyze(D.readPcap(pcap(decoyWire({ tcpOpts: MD5_OPT }))), 443, D.DECOY).main;
  assert.deepEqual([md5.decoys[0].md5, md5.decoys[0].ipOptions, md5.decoys[0].ttl], [true, false, 64]);
  assert.ok(md5.carriers.every((s) => !s.md5));
  const opt = D.analyze(D.readPcap(pcap(decoyWire({ ipOpts: IP_NOPS }))), 443, D.DECOY).main;
  assert.deepEqual([opt.decoys[0].ipOptions, opt.decoys[0].md5], [true, false]);
  assert.equal(opt.hello, D.REAL, 'the IP options shift nothing in the TCP payload');
});

test('a capture with no decoy: one hello, in one segment or two; nothing read as a decoy', () => {
  const real = handHello(D.REAL, 2000);
  const one = D.analyze(D.readPcap(pcap([frame({ seq: 9, flags: 0x02 }), frame({ seq: 10, payload: real })])), 443, D.DECOY);
  assert.deepEqual([one.main.hello, one.main.decoys.length, one.main.carriers.map((s) => s.i), one.raw.length], [D.REAL, 0, [1], 0]);
  assert.deepEqual(one.whole.map((s) => s.i), [1], 'the real name in one piece, as a hello of one record has it');
  // cut in the middle of the name into two records (cut4): the same hello, its name in no segment whole
  const at = real.indexOf(D.REAL) + 6;
  const rec = (b) => Buffer.concat([Buffer.from([0x16, 3, 1, b.length >> 8, b.length & 255]), b]);
  const cut = D.analyze(D.readPcap(pcap([frame({ seq: 9, flags: 0x02 }), frame({ seq: 10, payload: Buffer.concat([rec(real.subarray(5, at)), rec(real.subarray(at))]) })])), 443, D.DECOY);
  assert.deepEqual([cut.main.hello, cut.whole.length], [D.REAL, 0]);
  // a hello longer than a segment (Chrome's is ~1.8 kB), its segments out of order on the wire
  const two = D.analyze(D.readPcap(pcap([
    frame({ seq: 9, flags: 0x02 }), frame({ seq: 10 + 1400, payload: real.subarray(1400) }), frame({ seq: 10, payload: real.subarray(0, 1400) })
  ])), 443, D.DECOY);
  assert.deepEqual([two.main.hello, two.main.decoys.length, two.main.firstCarrier], [D.REAL, 0, 1]);
});

test('what a capture cannot place is left out, never read as a hello: no SYN, a segment left of the window, another port, not a pcap', () => {
  const real = handHello(D.REAL, 50);
  const noSyn = D.analyze(D.readPcap(pcap([frame({ seq: 10, payload: real })])), 443, D.DECOY);
  assert.deepEqual([noSyn.main.hello, noSyn.main.data, noSyn.dataSegs], [null, 1, 1]);
  const left = D.analyze(D.readPcap(pcap([
    frame({ seq: ISN, flags: 0x02 }), frame({ seq: ISN - 300, payload: Buffer.alloc(200, 0x16) }), frame({ seq: ISN + 1, payload: real })
  ])), 443, D.DECOY);
  assert.deepEqual([left.main.hello, left.main.decoys.length], [D.REAL, 0]);
  const elsewhere = D.analyze(D.readPcap(pcap([frame({ seq: 1, flags: 0x02, dport: 8443 }), frame({ seq: 2, dport: 8443, payload: real })])), 443, D.DECOY);
  assert.deepEqual([elsewhere.main, elsewhere.syns.length, elsewhere.dataSegs], [null, 0, 0]);
  // a new connection on the same address and port is a new flow
  const again = D.flowsOf(D.readPcap(pcap([frame({ seq: 1, flags: 0x02 }), frame({ seq: 2, payload: real }), frame({ seq: 900, flags: 0x02 })])));
  assert.deepEqual(again.map((f) => f.isn), [1, 900]);
  assert.throws(() => D.readPcap(Buffer.alloc(40, 1)), /not a pcap/);
  assert.deepEqual(D.readPcap(Buffer.alloc(10)), []);
});

/** How many links a packet from namespace `from` crosses to `dst`, by LINKS and ROUTES as the probe sets them up (-1: no way). */
function hops(from, dst) {
  const net24 = (ip) => ip.split('/')[0].split('.').slice(0, 3).join('.');
  const owner = new Map(), nets = new Map();
  for (const l of D.LINKS) {
    for (const [ns, ip] of [[l.a, l.ipa], [l.b, l.ipb]]) {
      owner.set(ip, ns);
      nets.set(ns, (nets.get(ns) || []).concat(net24(ip)));
    }
  }
  let ns = from;
  for (let n = 0; n < 10; n++) {
    if (owner.get(dst) === ns) return n;
    let via = dst;
    if (!nets.get(ns).includes(net24(dst))) {
      const routes = D.ROUTES.filter(([x]) => x === ns).map(([, r]) => r);
      const r = routes.find((x) => x[0] !== 'default' && net24(x[0]) === net24(dst)) || routes.find((x) => x[0] === 'default');
      if (!r) return -1;
      via = r[2];
      assert.ok(nets.get(ns).includes(net24(via)), `${ns}: its gateway ${via} is on one of its links`);
    }
    ns = owner.get(via);
  }
  return -1;
}

test('the topology: the DPI’s hop is 1 from the client, the server 4, the near server 2 — and every way back exists', () => {
  const [c, m, r2, r3, s] = ['irnfdc-c', 'irnfdc-m', 'irnfdc-r2', 'irnfdc-r3', 'irnfdc-s'];
  assert.equal(hops(c, '10.202.1.1'), 1);
  assert.equal(hops(c, '10.202.4.2'), D.SERVER_HOPS);
  assert.equal(hops(c, '10.202.2.1'), D.NEAR_HOPS);
  for (const from of [m, r2, r3, s]) assert.ok(hops(from, '10.202.1.2') > 0, `${from} reaches the client (replies, ICMP time exceeded)`);
  assert.equal(hops(r2, '10.202.4.2'), 2, 'the near server reaches the page');
  // interface names fit the kernel's 15 characters, the namespaces' names are the probe's own
  for (const l of D.LINKS) for (const n of [l.ia, l.ib]) assert.ok(n.length <= 15, n);
  assert.ok(D.LINKS.every((l) => /^irnfdc-/.test(l.a) && /^irnfdc-/.test(l.b)));
  assert.match(D.NFT_RULES, /type filter hook forward priority 0; policy accept;\n {4}ip hdrlength != 5 counter drop/);
});

test('the rounds: every dialMode one Decoy222 parses; each TTL dies after the DPI’s hop and before the server; auto has a TTL for the far server only', () => {
  const GRAMMAR = /^Decoy222\.(strict\.)?(cut3\.)?((clienthello|fullhello|hellostart|hostname|hex)\.)?(auto|auto-ipopt|ipopt|md5|[1-9]\d{0,2})\.([a-z0-9-]+\.)+[a-z0-9-]+$/;
  assert.deepEqual(D.ROUNDS.map((r) => r.id), ['control', 'ttl', 'strict', 'auto', 'cut3', 'md5', 'ipopt', 'near', 'near-strict']);
  assert.equal(D.ROUNDS[0].mode, '', 'the control has no dialMode');
  for (const r of D.ROUNDS.slice(1)) {
    assert.match(r.mode, GRAMMAR, r.id);
    assert.ok(r.mode.endsWith('.' + D.DECOY), r.id);
    const drop = r.mode.split('.')[/^Decoy222\.(strict|cut3)\./.test(r.mode) ? 2 : 1];
    if (/\.cut3\./.test(r.mode)) assert.equal(r.since, D.NAME_CUT_SINCE, 'an older core reads the word as part of the name');
    if (/^\d+$/.test(drop)) assert.equal(r.ttl, Number(drop), `${r.id}: the TTL gated is the one asked`);
  }
  for (const r of D.ROUNDS.filter((x) => x.ttl)) assert.ok(r.ttl >= 1 && r.ttl < D.SERVER_HOPS, `${r.id}: TTL ${r.ttl}`);
  assert.equal(D.ROUNDS.find((r) => r.id === 'auto').ttl, D.SERVER_HOPS - D.AUTO_MARGIN);
  assert.ok(D.SERVER_HOPS >= D.AUTO_NEAREST && D.NEAR_HOPS < D.AUTO_NEAREST, 'auto: a TTL for the far server, none for the near one');
  assert.deepEqual(D.ROUNDS.filter((r) => !r.far).map((r) => r.mode), [`Decoy222.auto.${D.DECOY}`, `Decoy222.strict.auto.${D.DECOY}`]);
  // documentation names only, never a real site's
  assert.deepEqual([D.REAL, D.DECOY], ['real.example', 'allowed.example']);
});

test('the configs: the client’s SOCKS on its loopback, dialMode on the proxy outbound only when asked, the certificate pinned; servers on their own address; no wildcard, none of the app’s ports', () => {
  const pin = 'ab'.repeat(32);
  const c = D.clientConfig('10.202.4.2', `Decoy222.2.${D.DECOY}`, pin);
  assert.deepEqual([c.inbounds[0].listen, c.inbounds[0].port, c.inbounds[0].protocol], ['127.0.0.1', D.P.socks, 'socks']);
  const ss = c.outbounds[0].streamSettings;
  assert.deepEqual(ss.sockopt, { dialMode: `Decoy222.2.${D.DECOY}` }, 'no tcpFastOpen or tcpMptcp: Decoy222 refuses them');
  assert.deepEqual(ss.tlsSettings, { serverName: D.REAL, fingerprint: 'chrome', pinnedPeerCertSha256: pin });
  assert.equal(c.outbounds[0].settings.vnext[0].address, '10.202.4.2');
  assert.equal(D.clientConfig('10.202.4.2', '', pin).outbounds[0].streamSettings.sockopt, undefined, 'the control: no sockopt');
  const s = D.serverConfig('10.202.2.1', { certificate: ['c'], key: ['k'] });
  assert.deepEqual([s.inbounds[0].listen, s.inbounds[0].port], ['10.202.2.1', 443]);
  assert.match(s.outbounds[0].settings.redirect, /^10\.202\.4\.2:\d+$/);
  assert.doesNotMatch(PROBE, /0\.0\.0\.0|'::'/, 'nothing bound to every address');
  for (const p of [10808, 10809, 10085, 30808, 30809, 30085]) assert.ok(D.APP_PORTS.includes(p));
  for (const p of Object.values(D.P)) assert.equal(D.APP_PORTS.includes(p), false, String(p));
  assert.match(PROBE, /IRNF_PROBE_PORT \|\| 25200/);
  assert.match(PROBE, /-dpi\.pcap`\), srvFile = path\.join\(work, `\$\{r\.id\}-server\.pcap`\)/, 'capture files end in .pcap (AppArmor)');
});

test('the configs are written for the core that runs them: flat for Xray-PattN 26.12.15 (it refuses the nested form), dialMode kept', () => {
  const { adaptForCore } = require('../src/main/coreCompat');
  const nested = D.clientConfig('10.202.4.2', `Decoy222.auto.${D.DECOY}`, 'cd'.repeat(32));
  const flat = adaptForCore(nested, '26.12.15').outbounds[0];
  assert.deepEqual(flat.settings, { address: '10.202.4.2', port: 443, id: '22222222-2222-2222-2222-222222222222', encryption: 'none' });
  assert.deepEqual(flat.streamSettings.sockopt, { dialMode: `Decoy222.auto.${D.DECOY}` }, 'the dialMode survives the form');
  assert.equal(nested.outbounds[0].settings.vnext[0].address, '10.202.4.2', 'the builder side stays nested');
  // every config the probe hands a core goes through scripts/for-core.js
  assert.match(PROBE, /const \{ forCore \} = require\('\.\/for-core'\);/);
  assert.match(PROBE, /JSON\.stringify\(forCore\(XRAY, clientConfig\(srv\.ip, r\.mode, PIN\)\), null, 2\)/);
  assert.equal((PROBE.match(/JSON\.stringify\(forCore\(XRAY, serverConfig\(/g) || []).length, 2);
  assert.doesNotMatch(PROBE, /JSON\.stringify\((clientConfig|serverConfig)\(/, 'no config written as the builder left it');
});

test('the workflow: decoy222 after sni-spoof, gated as it is, the suggested Xray-PattN from the cache or its release, tcpdump and nft, the probe as root', () => {
  const j = job('decoy222');
  const at = (id) => YML.indexOf(`\n  ${id}:\n`);
  assert.ok(at('sni-spoof') < at('decoy222') && at('decoy222') < at('multiwan'));
  assert.match(j, /^ {4}needs: changes$/m);
  assert.match(j, /^ {4}if: needs\.changes\.outputs\.cores == 'true'$/m);
  assert.match(j, /^ {4}timeout-minutes: \d+$/m);
  assert.match(j, /PV=\$\(node -p "require\('\.\/src\/main\/coreVersions'\)\.SUGGESTED\['xray-pattn'\]"\)/);
  assert.match(j, /"https:\/\/github\.com\/patterniha\/Xray-core\/releases\/download\/v\$PV\/Xray-linux-64\.zip"/);
  assert.match(j, /apt-get install -y tcpdump nftables/);
  assert.match(j, /run: sudo IRNF_DECOY_PROBE=1 IRNF_XRAY_EXE="\$RUNNER_TEMP\/p\/xray" "\$\(command -v node\)" scripts\/probe-decoy222\.js/);
});

test('a capture that lost packets is known by tcpdump’s own words, and its round is run again', () => {
  const said = 'tcpdump: listening on dc-m1, link-type EN10MB (Ethernet), snapshot length 262144 bytes\n36 packets captured\n40 packets received by filter\n';
  assert.equal(D.captureLost(said + '4 packets dropped by kernel\n'), 4);
  assert.equal(D.captureLost(said + '1 packet dropped by kernel\n2 packets dropped by interface\n'), 3);
  assert.equal(D.captureLost(said + '0 packets dropped by kernel\n'), 0);
  for (const none of ['', undefined, said]) assert.equal(D.captureLost(none), 0);
  const src = fs.readFileSync(PROBE_FILE, 'utf8');
  assert.match(src, /'-B', '32768'/, 'room for a round’s packets in the kernel');
  assert.match(src, /for \(let n = 1; g\.lost && n < CAPTURE_TRIES; n\+\+\)/);
});
