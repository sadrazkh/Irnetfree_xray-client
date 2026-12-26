#!/usr/bin/env node
'use strict';
/*
 * Decoy222 on the wire: Xray-PattN's `streamSettings.sockopt.dialMode`
 * "Decoy222.[strict.][<method>.]<drop>.<name>" (patterniha, 26.12.14 and newer,
 * transport/internet/decoy). Before the TLS ClientHello the core sends, on the same
 * connection and on the hello's own sequence numbers, a decoy ClientHello naming
 * <name> that is made to reach a middlebox and die before the server: a low IP TTL
 * (a number, or `auto`: the hops to the server measured with SYN probes, minus a
 * margin), IPv4 options a router on the way drops (`ipopt`), or a TCP MD5 signature
 * the server's kernel drops (`md5`). The decoy's bytes are then swapped for the real
 * ones in place, and the kernel's retransmission carries the real ClientHello. Linux
 * and Android only; the client needs no root. Does the decoy really go out first,
 * die where it should, and does the connection still work?
 *
 * Five network namespaces in a line (the runner's own network is not touched):
 *
 *   client            the DPI's hop           r2                    r3                  server
 *   Xray-PattN ─dc-c1══dc-m1─(fwd)─dc-m2══dc-r2a─(fwd)─dc-r2b══dc-r3a─(fwd)─dc-r3b══dc-s4─ Xray-PattN
 *   SOCKS on 127.0.0.1   tcpdump on dc-m1       nft: drops IP options,             VLESS + TLS :443,
 *   10.202.1.2     .1.1 | .2.2              .2.1 | .3.2   a second server :443  .3.1 | .4.1      the page; tcpdump
 *                                           (the "near" one, 2 hops away)              10.202.4.2 on dc-s4
 *
 * The server is 4 hops from the client (the DPI's hop is 1), as in patterniha's own
 * lab (decoy/lab_linux_test.go): `auto` measures hop 4 there and sends the decoy with
 * TTL 4 − 2 = 2. A page is fetched through the client's SOCKS each round; both
 * captures are read here (a pcap reader of this file's own: Ethernet, IPv4 with its
 * options, TCP with its options, the TLS records put back together across segments
 * and records, the ClientHello's server_name) and must show, per round:
 *
 *   control          no dialMode: one ClientHello on the flow, the real name, at both
 *                    captures — so the reader sees hellos at all;
 *   ttl (2)          at the DPI's hop: a decoy ClientHello naming allowed.example on the
 *   strict (3)       real hello's flow, at ISN + 1, BEFORE every segment that carries
 *   cut3 (2)         (cut3: Xray-PattN 26.12.25 and newer alone)
 *   auto (→ 2)       the real hello's bytes, with the TTL asked for (auto: 2; and its SYN
 *                    probes on the wire, the low ones dying before the server); the real
 *                    hello with the default TTL; at the server's link: allowed.example
 *                    never arrives, the real hello does; and the page answers;
 *   md5              the same, but the decoy carries a TCP MD5 option, keeps its TTL and
 *                    DOES reach the server's link — where the server's kernel drops it
 *                    (the page answering says so: had the server read the decoy, the TLS
 *                    handshake could not pass);
 *   ipopt            the decoy carries IPv4 options, r2 drops it (its nft rule, standing
 *                    in for the routers that drop such packets), the server never sees it;
 *   near             auto against the server 2 hops away (inside r2): no TTL can work
 *                    (the core uses none below 4 hops), so the hello goes unchanged —
 *                    no decoy on the wire, the page answers;
 *   near-strict      the same with strict: the connection is closed instead — not a byte
 *                    of ClientHello leaves, and the page does not answer.
 *                    From Xray-PattN 26.12.20 (AUTO_FALLBACK_SINCE) auto falls back to
 *                    ipopt, then md5, when no TTL works: both rounds then see a decoy with
 *                    IP options or an MD5 option at the default TTL, the core names the
 *                    drop it used, and the page answers — strict has a decoy to send.
 * From Xray-PattN 26.12.25 (NAME_CUT_SINCE) the real name is cut across two TLS records:
 * in every far round but cut3's, no segment at the DPI's hop holds it whole.
 * md5 and ipopt are skipped, with the reason, when the core itself says it sent the hello
 * unchanged (the runner's kernel refused the option) or nft is missing; the TTL rounds are
 * never skipped.
 *
 * Needs root (the namespaces, the captures), Linux, IRNF_DECOY_PROBE=1 and
 * IRNF_XRAY_EXE (Xray-PattN; below 26.12.14 it has no Decoy222 and the probe skips,
 * exit 0); tcpdump on the PATH, nft for the ipopt round. It stops itself after 4
 * minutes and removes its namespaces, processes and files whatever happened.
 *   IRNF_PROBE_PORT  the base port (the SOCKS port inside the client namespace; +1 the page's)
 */
const { spawn, spawnSync } = require('child_process');
const { forCore } = require('./for-core');   // every config as the core about to run it takes it (coreCompat.js)
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { SUGGESTED, fullVersion } = require('../src/main/coreVersions');
const { cmpVersion } = require('../src/main/assetUpdater');

const BASE = Number(process.env.IRNF_PROBE_PORT || 25200);
const P = { socks: BASE, page: BASE + 1 };
/** The app's own ports (the owner's IRNetFree runs on them): never these. */
const APP_PORTS = [10808, 10809, 10085, 30808, 30809, 30085];
const TLS_PORT = 443;   // inside the servers' namespaces: the port a real server would have
const DECOY_SINCE = '26.12.14';
/** Xray-PattN 26.12.20 and newer: auto with no usable TTL falls back to ipopt or md5 (decoy.go; md5 first from 26.12.25), instead of sending the hello unchanged. */
const AUTO_FALLBACK_SINCE = '26.12.20';
/** Xray-PattN 26.12.25 and newer: the real name is cut across two TLS records (cut4, the default), and cut3 / cut4 say so. */
const NAME_CUT_SINCE = '26.12.25';
/** The core under test (x.y.z), set by main from its banner. */
let CORE = '';
const REAL = 'real.example';
const DECOY = 'allowed.example';
const UUID = '22222222-2222-2222-2222-222222222222';
const TARGET = '198.51.100.7';   // a documentation address: the servers' freedom hands every flow to the page
const BODY = 'decoy222-probe-page';
const XRAY = process.env.IRNF_XRAY_EXE || '';
const HARD_LIMIT_MS = 240000;
/** Hops from the client: the DPI's router is 1, the far server 4, the near one (in r2) 2. */
const SERVER_HOPS = 4, NEAR_HOPS = 2;
/** Decoy222's own numbers (decoy/hops.go): no TTL below this many hops, and auto's margin. */
const AUTO_NEAREST = 4, AUTO_MARGIN = 2;

const NS = { c: 'irnfdc-c', m: 'irnfdc-m', r2: 'irnfdc-r2', r3: 'irnfdc-r3', s: 'irnfdc-s' };
const IP_C = '10.202.1.2', IP_R2 = '10.202.2.1', IP_S = '10.202.4.2';
/** The four links, each end with its namespace, interface and address (/24). */
const LINKS = [
  { a: NS.c, ia: 'dc-c1', ipa: IP_C, b: NS.m, ib: 'dc-m1', ipb: '10.202.1.1' },
  { a: NS.m, ia: 'dc-m2', ipa: '10.202.2.2', b: NS.r2, ib: 'dc-r2a', ipb: IP_R2 },
  { a: NS.r2, ia: 'dc-r2b', ipa: '10.202.3.2', b: NS.r3, ib: 'dc-r3a', ipb: '10.202.3.1' },
  { a: NS.s, ia: 'dc-s4', ipa: IP_S, b: NS.r3, ib: 'dc-r3b', ipb: '10.202.4.1' }
];
/** Each namespace's routes: the line both ways. */
const ROUTES = [
  [NS.c, ['default', 'via', '10.202.1.1']],
  [NS.m, ['default', 'via', IP_R2]],
  [NS.r2, ['default', 'via', '10.202.3.1']],
  [NS.r2, ['10.202.1.0/24', 'via', '10.202.2.2']],
  [NS.r3, ['default', 'via', '10.202.3.2']],
  [NS.s, ['default', 'via', '10.202.4.1']]
];
const ROUTERS = [NS.m, NS.r2, NS.r3];
const DPI = { ns: NS.m, ifc: 'dc-m1' };
const FAR = { ip: IP_S, ns: NS.s, ifc: 'dc-s4', hops: SERVER_HOPS };
const NEAR = { ip: IP_R2, ns: NS.r2, ifc: 'dc-r2a', hops: NEAR_HOPS };
/** r2 drops every forwarded IPv4 packet that carries options (a header longer than 5 words), and counts them. */
const NFT_RULES = [
  'table ip irnfdc {',
  '  chain fwd {',
  '    type filter hook forward priority 0; policy accept;',
  '    ip hdrlength != 5 counter drop',
  '  }',
  '}',
  ''
].join('\n');

/**
 * The rounds, in order. `ttl` is the TTL the decoy must leave with (auto: the far server's
 * 4 hops less the margin); `far` false is the server in r2, 2 hops away; `since` the first
 * core that reads the round's words.
 */
const ROUNDS = [
  { id: 'control', mode: '', far: true },
  { id: 'ttl', mode: `Decoy222.2.${DECOY}`, far: true, ttl: 2 },
  { id: 'strict', mode: `Decoy222.strict.3.${DECOY}`, far: true, ttl: 3 },
  { id: 'auto', mode: `Decoy222.auto.${DECOY}`, far: true, ttl: SERVER_HOPS - AUTO_MARGIN, auto: true },
  { id: 'cut3', mode: `Decoy222.cut3.2.${DECOY}`, far: true, ttl: 2, since: NAME_CUT_SINCE },
  { id: 'md5', mode: `Decoy222.md5.${DECOY}`, far: true, md5: true },
  { id: 'ipopt', mode: `Decoy222.ipopt.${DECOY}`, far: true, ipopt: true },
  { id: 'near', mode: `Decoy222.auto.${DECOY}`, far: false },
  { id: 'near-strict', mode: `Decoy222.strict.auto.${DECOY}`, far: false, strict: true }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The core's version has Decoy222: Xray-PattN 26.12.14 or newer ('' or anything older: no). */
function hasDecoy222(version) {
  const v = fullVersion(version);
  return !!v && cmpVersion(v, DECOY_SINCE) >= 0;
}

/* ------------------------------ the configs ------------------------------ */

/** The client: SOCKS on the namespace's loopback, VLESS over TCP + TLS to `serverIp`, the pinned certificate, `dialMode` when given. */
function clientConfig(serverIp, dialMode, pin) {
  const stream = { network: 'tcp', security: 'tls', tlsSettings: { serverName: REAL, fingerprint: 'chrome', pinnedPeerCertSha256: pin } };
  if (dialMode) stream.sockopt = { dialMode };
  return {
    log: { loglevel: 'debug' },
    inbounds: [{ tag: 'socks', listen: '127.0.0.1', port: P.socks, protocol: 'socks', settings: { auth: 'noauth', udp: false } }],
    outbounds: [{
      tag: 'proxy', protocol: 'vless',
      settings: { vnext: [{ address: serverIp, port: TLS_PORT, users: [{ id: UUID, encryption: 'none' }] }] },
      streamSettings: stream
    }]
  };
}

/** A server: VLESS over TLS on its own address, the certificate the core made; every flow handed to the page. */
function serverConfig(listenIp, cert) {
  return {
    log: { loglevel: 'warning' },
    inbounds: [{
      tag: 'vless-tls', listen: listenIp, port: TLS_PORT, protocol: 'vless', settings: { clients: [{ id: UUID }], decryption: 'none' },
      streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { certificates: [{ certificate: cert.certificate, key: cert.key }] } }
    }],
    outbounds: [{ tag: 'page', protocol: 'freedom', settings: { redirect: `${IP_S}:${P.page}`, finalRules: [{ action: 'allow' }] } }]
  };
}

/* ------------------------------ the child modes (run inside a namespace) ------------------------------ */

/** The page inside the server namespace, on the server's own address: every GET answers one line. */
function pageMode() {
  const port = Number(process.argv[3]);
  http.createServer((req, res) => { res.setHeader('Connection', 'close'); res.end(BODY + '\n'); }).listen(port, IP_S, () => console.log('listening'));
}

/** Inside the client namespace: GET http://<host>:<port>/ through the local SOCKS5 port, the body as one JSON line. */
function socksGetMode() {
  const [socksPort, host, port] = process.argv.slice(3);
  const s = net.connect(Number(socksPort), '127.0.0.1');
  const done = (o) => { clearTimeout(timer); console.log(JSON.stringify(o)); s.destroy(); process.exit(0); };
  // strict closes the dial, and the core dials again a few times (about 6 s) before it gives up
  const timer = setTimeout(() => done({ error: 'timeout' }), 15000);
  let stage = 0, buf = Buffer.alloc(0), body = '';
  s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
  s.on('data', (d) => {
    if (stage === 2) { body += d; if (body.includes(BODY)) done({ body: body.trim().split('\n').pop() }); return; }
    buf = Buffer.concat([buf, d]);
    if (stage === 0 && buf.length >= 2) {
      buf = buf.subarray(2); stage = 1;
      const p = Number(port);
      s.write(Buffer.from([5, 1, 0, 1, ...host.split('.').map(Number), p >> 8, p & 255]));
    }
    if (stage === 1 && buf.length >= 10) {
      if (buf[1] !== 0) return done({ error: 'socks refused ' + buf[1] });
      buf = buf.subarray(10); stage = 2;
      s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    }
  });
  s.on('close', () => done({ error: 'closed', got: body.trim() }));
  s.on('error', (e) => done({ error: e.message }));
}

/* ------------------------------ the captures, read (pure: tests/decoy222Probe.test.js) ------------------------------ */

/**
 * The server_name of a ClientHello's body (after its 4-byte header): '' when it names
 * none, null when malformed. `loose`: the body may be cut short anywhere after a whole
 * server_name extension (as a decoy that ends with the name is), and '' then means none
 * was seen.
 */
function helloName(m, loose = false) {
  try {
    let at = 2 + 32;                                  // version, random
    if (at >= m.length) return null;
    at += 1 + m[at];                                  // session id
    if (at + 2 > m.length) return null;
    at += 2 + m.readUInt16BE(at);                     // cipher suites
    if (at >= m.length) return null;
    at += 1 + m[at];                                  // compression methods
    if (at === m.length) return loose ? null : '';    // no extensions
    if (at + 2 > m.length) return null;
    let end = at + 2 + m.readUInt16BE(at);
    if (end > m.length) { if (!loose) return null; end = m.length; }
    at += 2;
    while (at + 4 <= end) {
      const type = m.readUInt16BE(at), len = m.readUInt16BE(at + 2);
      if (at + 4 + len > end) return null;
      if (type === 0) {
        // server_name: the list's length, then (type, length, name) entries; type 0 is a host name
        const listEnd = at + 4 + len;
        let p = at + 6;
        while (p + 3 <= listEnd) {
          const kind = m[p], n = m.readUInt16BE(p + 1);
          if (p + 3 + n > listEnd) return null;
          if (kind === 0) return m.subarray(p + 3, p + 3 + n).toString('latin1');
          p += 3 + n;
        }
        return '';
      }
      at += 4 + len;
    }
    return '';
  } catch {
    return null;
  }
}

/**
 * The ClientHello a TLS byte stream starts with, put back together across records (a
 * hello cut into two records, as Decoy222 frames the real one, reads as one):
 * { name, end } — its server_name ('' for none) and where the record that completed it
 * ends — or null when `b` does not start with a whole ClientHello.
 */
function parseHello(b) {
  if (!Buffer.isBuffer(b)) return null;
  const parts = [];
  let at = 0;
  while (at + 5 <= b.length && b[at] === 0x16) {
    const len = b.readUInt16BE(at + 3);
    if (at + 5 + len > b.length) return null;       // a record cut short
    parts.push(b.subarray(at + 5, at + 5 + len));
    at += 5 + len;
    const msg = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    if (msg.length >= 1 && msg[0] !== 0x01) return null;   // a handshake, but no ClientHello
    if (msg.length >= 4) {
      const need = 4 + msg.readUIntBE(1, 3);
      if (msg.length >= need) {
        const name = helloName(msg.subarray(4, need));
        return name === null ? null : { name, end: at };
      }
    }
  }
  return null;
}

/** A ClientHello's server_name, '' for none, null when `b` does not start with a whole ClientHello. */
function clientHelloSni(b) {
  const h = parseHello(b);
  return h ? h.name : null;
}

/**
 * The name in a segment that starts a ClientHello record, read as far as the segment
 * goes: a whole hello (Decoy222's own clienthello decoy) or one cut off after its name
 * (its hellostart and fullhello fallbacks). null when no whole server_name is in it.
 */
function decoyName(b) {
  const whole = clientHelloSni(b);
  if (whole !== null) return whole;
  if (!Buffer.isBuffer(b) || b.length < 9 + 34 || b[0] !== 0x16 || b[5] !== 0x01) return null;
  const name = helloName(b.subarray(9, Math.min(b.length, 5 + b.readUInt16BE(3))), true);
  return name ? name : null;
}

/** The kinds of a TCP header's options, in order: 2 (MSS), 8 (timestamps), 19 (MD5 signature)… */
function tcpOptionKinds(o) {
  const kinds = [];
  for (let i = 0; i < o.length;) {
    const kind = o[i];
    if (kind === 0) break;                            // end of the list
    if (kind === 1) { i++; continue; }                // NOP
    const len = o[i + 1];
    if (!(len >= 2)) break;
    kinds.push(kind);
    i += len;
  }
  return kinds;
}

/**
 * A libpcap capture (Ethernet, raw IP or Linux cooked) as its IPv4 TCP packets, in
 * capture order: { i, src, dst, ttl, ipOptions, sport, dport, seq, flags, syn, md5,
 * len, payload } — `i` the packet's place in the whole capture, `ipOptions` an IPv4
 * header longer than 20 bytes, `md5` a TCP MD5 signature option (kind 19), `syn` a SYN
 * without ACK.
 */
function readPcap(b) {
  if (b.length < 24) return [];
  const magic = b.readUInt32LE(0);
  const le = magic === 0xa1b2c3d4 || magic === 0xa1b23c4d;
  const be = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1;
  if (!le && !be) throw new Error('not a pcap: magic ' + magic.toString(16));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const link = u32(20);
  const out = [];
  let at = 24, i = -1;
  while (at + 16 <= b.length) {
    const incl = u32(at + 8);
    const pkt = b.subarray(at + 16, at + 16 + incl);
    at += 16 + incl;
    i++;
    let ip;
    if (link === 1) { if (pkt.length < 14 || pkt.readUInt16BE(12) !== 0x0800) continue; ip = pkt.subarray(14); }   // Ethernet
    else if (link === 101) ip = pkt;                                                                                // raw IP
    else if (link === 113) { if (pkt.length < 16 || pkt.readUInt16BE(14) !== 0x0800) continue; ip = pkt.subarray(16); }   // Linux cooked
    else continue;
    if (ip.length < 20 || (ip[0] >> 4) !== 4 || ip[9] !== 6) continue;
    const ihl = (ip[0] & 15) * 4, total = ip.readUInt16BE(2);
    if (ihl < 20 || ip.length < ihl) continue;
    const seg = ip.subarray(ihl, total >= ihl ? Math.min(ip.length, total) : ip.length);
    if (seg.length < 20) continue;
    const dataOff = (seg[12] >> 4) * 4, flags = seg[13];
    if (dataOff < 20 || dataOff > seg.length) continue;
    const payload = Buffer.from(seg.subarray(dataOff));
    out.push({
      i, src: [...ip.subarray(12, 16)].join('.'), dst: [...ip.subarray(16, 20)].join('.'), ttl: ip[8], ipOptions: ihl > 20,
      sport: seg.readUInt16BE(0), dport: seg.readUInt16BE(2), seq: seg.readUInt32BE(4), flags,
      syn: !!(flags & 0x02) && !(flags & 0x10), md5: tcpOptionKinds(seg.subarray(20, dataOff)).includes(19),
      len: payload.length, payload
    });
  }
  return out;
}

/** (a − b) mod 2^32, as TCP sequence numbers are compared. */
const seqDiff = (a, b) => (a - b + 0x100000000) % 0x100000000;
/** How far into a stream the reader places bytes: the handshake and a little after it. */
const MAX_STREAM = 1 << 20;

/** The packets to one port as connections: { key, isn, segs } — a SYN with a new sequence number on a known address and port starts a new one. */
function flowsOf(packets) {
  const map = new Map(), list = [];
  for (const p of packets) {
    const key = `${p.src}:${p.sport}`;
    let cur = map.get(key);
    if (p.syn && cur && cur.isn !== null && cur.isn !== p.seq) cur = null;
    if (!cur) { cur = { key, isn: null, segs: [] }; map.set(key, cur); list.push(cur); }
    if (p.syn && cur.isn === null) cur.isn = p.seq;
    cur.segs.push(p);
  }
  return list;
}

/**
 * What one connection carried. The stream as the server finally holds it — each byte
 * from the LAST segment that carried it, as a retransmission's bytes replace a decoy's
 * — and the ClientHello it starts with (`hello`, its name; null when none could be
 * read); `carriers`, the segments whose bytes are that hello's; `decoys`, every segment
 * at ISN + 1 whose bytes did NOT stay in the stream and whose own payload starts a
 * ClientHello naming something else (decoyName). Each segment with `off`, its first
 * byte's place (ISN + off).
 */
function readFlow(flow) {
  const segs = flow.segs.filter((s) => s.len > 0).map((s) => Object.assign({}, s, { off: flow.isn === null ? null : seqDiff(s.seq, flow.isn) }));
  const placed = segs.filter((s) => s.off !== null && s.off >= 1 && s.off < MAX_STREAM);
  const size = Math.min(MAX_STREAM, placed.reduce((n, s) => Math.max(n, s.off - 1 + s.len), 0));
  const buf = Buffer.alloc(size), owner = new Int32Array(size).fill(-1);
  for (const s of placed) {
    const from = s.off - 1, to = Math.min(size, from + s.len);
    s.payload.copy(buf, from, 0, to - from);
    owner.fill(s.i, from, to);
  }
  let whole = 0;
  while (whole < size && owner[whole] !== -1) whole++;
  const h = parseHello(buf.subarray(0, whole));
  const carrierIds = new Set(h ? owner.subarray(0, h.end) : []);
  const carriers = placed.filter((s) => carrierIds.has(s.i));
  const decoys = placed
    .filter((s) => s.off === 1 && !carrierIds.has(s.i))
    .map((s) => Object.assign(s, { name: decoyName(s.payload) }))
    .filter((s) => s.name !== null && (!h || s.name !== h.name));
  return {
    key: flow.key, isn: flow.isn, data: segs.length, hello: h ? h.name : null,
    carriers, firstCarrier: carriers.length ? Math.min(...carriers.map((s) => s.i)) : null, decoys
  };
}

/**
 * One capture, read for the client's connections to `port`: every flow read
 * (readFlow), `main` the first that starts with a ClientHello (or else the first with
 * any data), the client's SYNs, how many segments carried data, and `raw`, every
 * segment whose payload holds the decoy name's bytes anywhere (whatever the reader made
 * of it: what must never reach the server), and `whole`, every one that holds the real
 * name's bytes in one piece (none once it is cut across two TLS records).
 */
function analyze(packets, port, decoyName, realName = REAL) {
  const name = Buffer.from(decoyName), real = Buffer.from(realName);
  const toPort = packets.filter((p) => p.dport === port);
  const flows = flowsOf(toPort).map(readFlow);
  return {
    flows,
    main: flows.find((f) => f.hello !== null) || flows.find((f) => f.data > 0) || null,
    syns: toPort.filter((p) => p.syn),
    dataFlows: flows.filter((f) => f.data > 0).length,
    dataSegs: toPort.filter((p) => p.len > 0).length,
    raw: toPort.filter((p) => p.len > 0 && p.payload.includes(name)),
    whole: toPort.filter((p) => p.len > 0 && p.payload.includes(real))
  };
}

/* ------------------------------ the probe ------------------------------ */

const results = [];
function gate(ok, name, detail) {
  results.push({ ok: !!ok, name });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
}
function skip(name, why) {
  results.push({ skip: true, name });
  console.log(`– ${name} — skipped: ${why}`);
}
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, Object.assign({ encoding: 'utf8', timeout: 20000 }, opts));
  if (r.status !== 0 && !opts.mayFail) throw new Error(`${cmd} ${args.join(' ')}: ${((r.stderr || r.stdout || '') + (r.error ? r.error.message : '')).toString().trim()}`);
  return r;
};
const inNs = (ns, args, opts) => run('ip', ['netns', 'exec', ns, ...args], opts);
const lastLine = (r) => ((r.stdout || '') + (r.stderr || '') + (r.error ? r.error.message : '')).trim().split(/\r?\n/).slice(-1)[0] || '(no output)';
const versionOf = (exe) => String(spawnSync(exe, ['version'], { encoding: 'utf8', timeout: 15000 }).stdout || '').split(/\r?\n/)[0] || '';

function preconditions() {
  if (process.env.IRNF_DECOY_PROBE !== '1' || process.platform !== 'linux' || !process.getuid || process.getuid() !== 0) {
    console.error('probe-decoy222: CI only — Linux, root and IRNF_DECOY_PROBE=1 (it makes five network namespaces and captures their links)');
    process.exit(2);
  }
  if (!XRAY || !fs.existsSync(XRAY)) { console.error(`probe-decoy222: IRNF_XRAY_EXE is not a file: ${XRAY || '(unset)'}`); process.exit(2); }
  const banner = versionOf(XRAY);
  if (!hasDecoy222(banner)) {
    const why = `Xray-PattN ${fullVersion(banner) || '?'} has no Decoy222 (${DECOY_SINCE} and newer; coreVersions.js suggests ${SUGGESTED['xray-pattn']}) — nothing to probe, skipped`;
    console.log('probe-decoy222: ' + why);
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::notice title=Decoy222 probe skipped::' + why);
    process.exit(0);
  }
  if (spawnSync('tcpdump', ['--version'], { encoding: 'utf8' }).error) { console.error('probe-decoy222: tcpdump is not on the PATH'); process.exit(2); }
  if (APP_PORTS.includes(P.socks) || APP_PORTS.includes(P.page)) { console.error(`probe-decoy222: IRNF_PROBE_PORT=${BASE} lands on the app's own ports`); process.exit(2); }
  return banner;
}

/** Everything this probe made in the network, gone: the processes in its namespaces, the namespaces (their links with them). Safe to repeat. */
function clearNet() {
  for (const ns of Object.values(NS)) {
    const pids = String(run('ip', ['netns', 'pids', ns], { mayFail: true }).stdout || '').split(/\s+/).filter(Boolean);
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ } }
    run('ip', ['netns', 'del', ns], { mayFail: true });
  }
  // only there when a run died between making a pair the old way and moving it (netUp's fallback)
  for (const l of LINKS) run('ip', ['link', 'del', l.ia], { mayFail: true });
}

function netUp() {
  for (const ns of Object.values(NS)) {
    run('ip', ['netns', 'add', ns]);
    inNs(ns, ['ip', 'link', 'set', 'lo', 'up']);
    // inside the namespace only: no IPv6 chatter on the links
    inNs(ns, ['sysctl', '-qw', 'net.ipv6.conf.all.disable_ipv6=1', 'net.ipv6.conf.default.disable_ipv6=1'], { mayFail: true });
  }
  for (const l of LINKS) {
    // each end made straight in its namespace; an older ip makes the pair here and moves it
    const made = run('ip', ['link', 'add', l.ia, 'netns', l.a, 'type', 'veth', 'peer', 'name', l.ib, 'netns', l.b], { mayFail: true });
    if (made.status !== 0) {
      run('ip', ['link', 'add', l.ia, 'type', 'veth', 'peer', 'name', l.ib]);
      run('ip', ['link', 'set', l.ia, 'netns', l.a]);
      run('ip', ['link', 'set', l.ib, 'netns', l.b]);
    }
    inNs(l.a, ['ip', 'addr', 'add', l.ipa + '/24', 'dev', l.ia]);
    inNs(l.b, ['ip', 'addr', 'add', l.ipb + '/24', 'dev', l.ib]);
    inNs(l.a, ['ip', 'link', 'set', l.ia, 'up']);
    inNs(l.b, ['ip', 'link', 'set', l.ib, 'up']);
  }
  for (const ns of ROUTERS) inNs(ns, ['sysctl', '-qw', 'net.ipv4.ip_forward=1']);
  for (const [ns, route] of ROUTES) inNs(ns, ['ip', 'route', 'add', ...route]);
}

/** r2's rule that drops IP options (NFT_RULES): '' when it is in place, else why not. */
function dropIpOptionsAtR2() {
  const r = inNs(NS.r2, ['nft', '-f', '-'], { mayFail: true, input: NFT_RULES });
  return r.status === 0 ? '' : `nft could not add r2's rule: ${lastLine(r)}`;
}
/** How many packets r2's rule dropped so far, null when it cannot say. */
function ipOptionDrops() {
  const r = inNs(NS.r2, ['nft', 'list', 'chain', 'ip', 'irnfdc', 'fwd'], { mayFail: true });
  const m = /counter packets (\d+)/.exec(String(r.stdout || ''));
  return m ? Number(m[1]) : null;
}

const children = new Set();
function spawnInNs(ns, exe, args, label) {
  const p = spawn('ip', ['netns', 'exec', ns, exe, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const take = (d) => { out += d; if (out.length > 400000) out = out.slice(-200000); };
  p.stdout.on('data', take);
  p.stderr.on('data', take);
  p.on('error', (e) => { out += `\n(${label} did not start: ${e.message})`; });
  p.text = () => out;
  p.tail = (n = 25) => out.split('\n').filter((l) => l.trim()).slice(-n).map((l) => `      [${label}] ${l}`).join('\n') || `      [${label}] (nothing logged)`;
  p.on('exit', () => children.delete(p));
  children.add(p);
  return p;
}
async function stop(p, signal = 'SIGTERM') {
  if (!p || p.exitCode != null || p.signalCode != null) return;
  p.kill(signal);
  await Promise.race([new Promise((r) => p.once('exit', r)), sleep(4000)]);
  if (p.exitCode == null && p.signalCode == null) p.kill('SIGKILL');
}
function listeningInNs(ns, ip, port) {
  const r = inNs(ns, ['ss', '-Hltn', `sport = :${port}`], { mayFail: true });
  return String(r.stdout || '').includes(`${ip}:${port}`);
}
async function waitFor(fn, ms = 8000) {
  for (let t = 0; t < ms; t += 100) { if (fn()) return true; await sleep(100); }
  return false;
}

let work = null;
let tornDown = false;
function teardown() {
  if (tornDown) return;
  tornDown = true;
  for (const p of [...children]) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  clearNet();
  if (work) { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ } work = null; }
}

// -B: 32 MiB for the kernel's ring. With whole packets (-s 0) its slots are large and the default 2 MiB
// holds a few dozen: the ~30 packets of an `auto` round's hop probes, on a busy runner, pushed four out —
// the decoy among them — and the round read a wire that never was (v1.51.0's tag, 2026-12-26).
const tcpdumpArgs = (ifc, file) => ['-i', ifc, '-B', '32768', '-U', '--immediate-mode', '-s', '0', '-w', file, 'tcp', 'port', String(TLS_PORT)];

/** How many packets a capture lost, by tcpdump's own last lines ("4 packets dropped by kernel"); 0 when it names none. */
function captureLost(text) {
  let n = 0;
  for (const m of String(text || '').matchAll(/(\d+) packets? dropped by (?:kernel|interface)/g)) n += Number(m[1]);
  return n;
}
/** Runs of one round at most: a capture that lost packets says nothing about the wire, either way. */
const CAPTURE_TRIES = 3;

/** A capture file, read; an unreadable one is an empty capture with its error. */
function readSide(file) {
  try {
    return analyze(readPcap(fs.readFileSync(file)), TLS_PORT, DECOY);
  } catch (e) {
    return Object.assign(analyze([], TLS_PORT, DECOY), { error: e.message });
  }
}

let PIN = '';
/** One round: tcpdump at the DPI's hop and on the server's link, the client up with the round's dialMode, one page fetch, both captures read. */
async function round(r) {
  const srv = r.far ? FAR : NEAR;
  const cfgFile = path.join(work, `client-${r.id}.json`);
  // Xray-PattN from 26.11.30 reads only the flat outbound form: written for this core, as the app writes it
  fs.writeFileSync(cfgFile, JSON.stringify(forCore(XRAY, clientConfig(srv.ip, r.mode, PIN)), null, 2));
  // the file names end in .pcap: Ubuntu's AppArmor profile for tcpdump writes no other
  const dpiFile = path.join(work, `${r.id}-dpi.pcap`), srvFile = path.join(work, `${r.id}-server.pcap`);
  const dumps = [
    spawnInNs(DPI.ns, 'tcpdump', tcpdumpArgs(DPI.ifc, dpiFile), 'tcpdump, DPI'),
    spawnInNs(srv.ns, 'tcpdump', tcpdumpArgs(srv.ifc, srvFile), 'tcpdump, server')
  ];
  await waitFor(() => dumps.every((d) => /listening on/.test(d.text()) || d.exitCode != null), 8000);
  if (dumps.some((d) => !/listening on/.test(d.text()))) throw new Error('tcpdump never listened\n' + dumps.map((d) => d.tail()).join('\n'));
  await sleep(300);
  const client = spawnInNs(NS.c, XRAY, ['run', '-c', cfgFile], 'client');
  const up = await waitFor(() => client.exitCode != null || listeningInNs(NS.c, '127.0.0.1', P.socks), 10000);
  let fetched = { error: 'the client never listened' };
  if (up && client.exitCode == null) {
    const g = inNs(NS.c, [process.execPath, __filename, '--socks-get', String(P.socks), TARGET, '80'], { mayFail: true, timeout: 25000 });
    try { fetched = JSON.parse(String(g.stdout || '').trim().split('\n').pop() || '{}'); } catch { fetched = { error: 'no answer: ' + lastLine(g) }; }
  }
  await sleep(1000);   // the retransmission and the decoy's last segments, into the captures
  await stop(client);
  for (const d of dumps) await stop(d, 'SIGINT');
  const said = client.text().split('\n').filter((l) => /Decoy222/i.test(l)).map((l) => l.trim());
  return { fetched, dpi: readSide(dpiFile), srv: readSide(srvFile), said, clientTail: client.tail(), lost: dumps.reduce((n, d) => n + captureLost(d.text()), 0) };
}

let DEFAULT_TTL = 64;
const segText = (s) => `#${s.i} ISN+${s.off} ${s.len} B TTL ${s.ttl}${s.md5 ? ' md5' : ''}${s.ipOptions ? ' ip-options' : ''}`;
/** One capture in a line: its flows, the hello read, the decoys and the segments of the real hello. */
function describe(side) {
  const f = side.main;
  if (!f) return `${side.dataSegs} data segment(s) to :${TLS_PORT}, no ClientHello read${side.error ? ' (' + side.error + ')' : ''}`;
  const hello = f.hello === null ? '(none read)' : f.hello || '(no SNI)';
  return `${side.dataFlows} flow(s) with data; the hello names ${hello}; decoys: ${f.decoys.map((d) => `${d.name} ${segText(d)}`).join(', ') || 'none'}; `
    + `the real hello in ${f.carriers.map(segText).join(', ') || '-'}${side.raw.length ? `; ${DECOY} in #${side.raw.map((s) => s.i).join(', #')}` : ''}`;
}
const pageOk = (g) => g.fetched.body === BODY;
const fetchedText = (g) => (pageOk(g) ? '' : JSON.stringify(g.fetched));
const saidText = (g, re) => (g.said.find((l) => re.test(l)) || '').replace(/^.*?(Decoy222)/i, '$1');

function checkControl(g) {
  gate(pageOk(g), 'control: the page answers through the tunnel', fetchedText(g) && fetchedText(g) + '\n' + g.clientTail);
  const d = g.dpi.main, s = g.srv.main;
  gate(!!d && d.hello === REAL && !d.decoys.length && !g.dpi.raw.length, `control: the DPI’s hop sees one ClientHello on the flow, naming ${REAL}, and no ${DECOY}`, describe(g.dpi));
  gate(!!s && s.hello === REAL && !g.srv.raw.length, 'control: the server’s link sees the same', describe(g.srv));
}

function checkDecoy(r, g) {
  const L = r.id;
  gate(pageOk(g), `${L}: the page answers — the server never took the decoy`, fetchedText(g) && fetchedText(g) + '\n' + g.clientTail);
  const f = g.dpi.main;
  const d = f && f.decoys.find((x) => x.name === DECOY);
  if (!d && (r.md5 || r.ipopt)) {
    // the runner's kernel may refuse the option: the core then says so and sends the hello as it is
    const unchanged = saidText(g, /sent unchanged/i);
    if (unchanged) return skip(`${L}: the decoy and its drop`, `the core sent the hello unchanged: "${unchanged}"`);
  }
  gate(!!d, `${L}: the DPI’s hop sees a decoy ClientHello naming ${DECOY} on the real hello’s flow`, describe(g.dpi) + (d ? '' : '\n' + g.clientTail));
  if (!d) return;
  gate(f.hello === REAL, `${L}: the real hello on that flow names ${REAL}`, `the stream’s hello names ${f.hello}`);
  gate(f.firstCarrier !== null && d.i < f.firstCarrier, `${L}: the decoy goes out BEFORE every segment that carries the real hello`,
    `decoy #${d.i}; the real hello in #${f.carriers.map((s) => s.i).join(', #')}`);
  gate(d.off === 1, `${L}: the decoy sits on the hello’s own sequence numbers (ISN + 1), which the retransmission then carries`, `decoy at ISN+${d.off}, ${d.len} B`);
  if (r.ttl) gate(d.ttl === r.ttl, `${L}: the decoy left with TTL ${r.ttl}${r.auto ? ` (the server’s ${SERVER_HOPS} hops less the margin of ${AUTO_MARGIN})` : ''}`, `TTL ${d.ttl}`);
  if (r.md5) gate(d.md5 && d.ttl === DEFAULT_TTL, `${L}: the decoy carries a TCP MD5 signature option (kind 19) and the default TTL`, segText(d));
  if (r.ipopt) gate(d.ipOptions && d.ttl === DEFAULT_TTL, `${L}: the decoy carries IPv4 options and the default TTL`, segText(d));
  const odd = f.carriers.filter((s) => s.ttl !== DEFAULT_TTL || s.md5 || s.ipOptions);
  gate(!odd.length, `${L}: the real hello went with the default TTL (${DEFAULT_TTL}), no MD5 option, no IP options`, odd.map(segText).join(', '));
  if (CORE && cmpVersion(CORE, NAME_CUT_SINCE) >= 0 && r.id !== 'cut3') {
    gate(!g.dpi.whole.length, `${L}: no segment at the DPI’s hop holds ${REAL} whole — it is cut across two TLS records (${NAME_CUT_SINCE})`, g.dpi.whole.map((x) => `#${x.i} ${x.len} B`).join(', '));
  }
  const s = g.srv.main;
  if (r.md5) {
    const sd = s && s.decoys.find((x) => x.name === DECOY);
    gate(!!sd && sd.md5, `${L}: the decoy reaches the server’s link with its MD5 option — the server’s kernel drops it (the page above)`, describe(g.srv));
  } else {
    gate(!g.srv.raw.length, `${L}: ${DECOY} never reaches the server’s link`, describe(g.srv));
  }
  gate(!!s && s.hello === REAL, `${L}: the real hello reaches the server, naming ${REAL}`, describe(g.srv));
  if (r.auto) {
    // the hop measurement: SYNs to the server's port with low TTLs, the lowest dying on the way
    const ttls = g.dpi.syns.map((x) => x.ttl);
    gate(ttls.some((t) => t < SERVER_HOPS) && g.srv.syns.length < g.dpi.syns.length,
      `${L}: SYN probes measured the hops — some with a TTL below ${SERVER_HOPS} at the DPI’s hop, never at the server`,
      `SYNs at the DPI’s hop with TTL ${ttls.join(', ')}; ${g.srv.syns.length} of ${g.dpi.syns.length} reached the server`);
    const hop = saidText(g, /server hop/i);
    console.log(`    the core: ${hop || '(no "server hop" line in its log)'}`);
  }
  if (r.ipopt) {
    const n = ipOptionDrops();
    gate(n !== null && n >= 1, `${L}: r2 dropped the decoy for its IP options`, `r2’s rule counted ${n === null ? '?' : n} packet(s)`);
  }
}

function checkNear(r, g) {
  const L = r.id;
  if (CORE && cmpVersion(CORE, AUTO_FALLBACK_SINCE) >= 0) {
    gate(pageOk(g), `${L}: the page answers — with no usable TTL to a server ${NEAR_HOPS} hops away, auto falls back to ipopt or md5 (${AUTO_FALLBACK_SINCE})${r.strict ? ', so strict has a decoy to send' : ''}`,
      fetchedText(g) && fetchedText(g) + '\n' + g.clientTail);
    const fell = g.dpi.raw.filter((p) => p.ipOptions || p.md5);
    gate(fell.length > 0 && g.dpi.raw.every((p) => p.ttl === DEFAULT_TTL), `${L}: the decoy naming ${DECOY} left with IP options or a TCP MD5 option at the default TTL — never a TTL decoy`,
      g.dpi.raw.map(segText).join(', ') || describe(g.dpi));
    const said = saidText(g, /with (ipopt|md5)/i);
    gate(!!said, `${L}: the core names the drop it fell back to`, g.said.join('\n') || g.clientTail);
    console.log(`    the core: ${said || '(no line naming the drop)'}`);
    return;
  }
  if (!r.strict) {
    gate(pageOk(g), `${L}: the page answers — a server ${NEAR_HOPS} hops away leaves auto no usable TTL, and the hello goes unchanged`, fetchedText(g) && fetchedText(g) + '\n' + g.clientTail);
    const f = g.dpi.main;
    gate(!!f && f.hello === REAL && !f.decoys.length && !g.dpi.raw.length, `${L}: no decoy on the wire, one ClientHello naming ${REAL}`, describe(g.dpi));
    console.log(`    the core: ${saidText(g, /unchanged|no way/i) || '(no line saying why)'}`);
  } else {
    gate(!pageOk(g), `${L}: the page does not answer — strict closes a connection it cannot send the decoy on`, pageOk(g) ? 'it answered' : JSON.stringify(g.fetched));
    gate(g.dpi.syns.length > 0 && g.dpi.dataSegs === 0, `${L}: connections were made, and not a byte of ClientHello left on them`,
      `${g.dpi.syns.length} SYN(s), ${g.dpi.dataSegs} data segment(s) at the DPI’s hop`);
    console.log(`    the core: ${saidText(g, /strict/i) || '(no "strict" line in its log)'}`);
  }
}

async function main() {
  const banner = preconditions();
  CORE = fullVersion(banner) || '';
  clearNet();   // what a run that died left behind
  process.on('exit', teardown);
  process.on('SIGINT', () => { teardown(); process.exit(130); });
  process.on('SIGTERM', () => { teardown(); process.exit(143); });
  setTimeout(() => { console.log(`✗ the probe ran out of time (${HARD_LIMIT_MS / 1000} s) — stopped`); teardown(); process.exit(1); }, HARD_LIMIT_MS).unref();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-decoy222-'));
  let server = null, near = null, page = null;
  try {
    // the certificate, made by the core; the client pins its SHA-256 (allowInsecure is gone from the core)
    const made = spawnSync(XRAY, ['tls', 'cert', `--domain=${REAL}`, '--json'], { encoding: 'utf8', timeout: 20000 });
    let cert = null;
    try { cert = JSON.parse(made.stdout); } catch { /* below */ }
    if (!cert || !Array.isArray(cert.certificate) || !Array.isArray(cert.key)) throw new Error('`xray tls cert` gave no certificate: ' + lastLine(made));
    PIN = new crypto.X509Certificate(cert.certificate.join('\n') + '\n').fingerprint256.replace(/:/g, '').toLowerCase();

    netUp();
    const ipoptNote = dropIpOptionsAtR2();
    DEFAULT_TTL = Number(String(inNs(NS.c, ['sysctl', '-n', 'net.ipv4.ip_default_ttl'], { mayFail: true }).stdout || '').trim()) || 64;
    console.log(`${banner} · ports ${BASE}..${BASE + 1} · TLS on :${TLS_PORT} · ${work}`);
    console.log(`client ${IP_C} → the DPI’s hop (${NS.m}, tcpdump on ${DPI.ifc}) → r2 → r3 → server ${IP_S} (${SERVER_HOPS} hops); the near server ${IP_R2} in r2 (${NEAR_HOPS} hops); default TTL ${DEFAULT_TTL}`);
    console.log(`r2 drops IP options: ${ipoptNote || 'yes (nft)'}\n`);

    page = spawnInNs(NS.s, process.execPath, [__filename, '--page', String(P.page)], 'page');
    const sFile = path.join(work, 'server.json'), nFile = path.join(work, 'server-near.json');
    fs.writeFileSync(sFile, JSON.stringify(forCore(XRAY, serverConfig(IP_S, cert)), null, 2));
    fs.writeFileSync(nFile, JSON.stringify(forCore(XRAY, serverConfig(IP_R2, cert)), null, 2));
    server = spawnInNs(NS.s, XRAY, ['run', '-c', sFile], 'server');
    near = spawnInNs(NS.r2, XRAY, ['run', '-c', nFile], 'near server');
    if (!await waitFor(() => listeningInNs(NS.s, IP_S, TLS_PORT), 10000)) throw new Error('the server never listened\n' + server.tail());
    if (!await waitFor(() => listeningInNs(NS.r2, IP_R2, TLS_PORT), 10000)) throw new Error('the near server never listened\n' + near.tail());
    if (!await waitFor(() => /listening/.test(page.text()), 8000)) throw new Error('the page never listened\n' + page.tail());

    for (const r of ROUNDS) {
      console.log(`\n## ${r.id}: ${r.mode ? `dialMode "${r.mode}"` : 'no dialMode'} → the ${r.far ? 'server' : 'near server'} ${r.far ? IP_S : IP_R2}:${TLS_PORT}`);
      if (r.ipopt && ipoptNote) { skip(`${r.id}: the decoy and its drop`, ipoptNote); continue; }
      if (r.since && CORE && cmpVersion(CORE, r.since) < 0) { skip(`${r.id}: the round`, `Xray-PattN ${CORE} reads its words as a name; ${r.since} and newer`); continue; }
      let g = await round(r);
      for (let n = 1; g.lost && n < CAPTURE_TRIES; n++) {
        console.log(`    tcpdump lost ${g.lost} packet(s) of this round: it is run again`);
        g = await round(r);
      }
      if (g.lost) console.log(`    tcpdump lost ${g.lost} packet(s) again: what follows was read from a capture with holes`);
      for (const l of g.said.slice(0, 8)) console.log(`    [client] ${l}`);
      if (r.id === 'control') checkControl(g);
      else if (r.far) checkDecoy(r, g);
      else checkNear(r, g);
    }
  } catch (e) {
    gate(false, 'the probe ran', e && e.message);
  } finally {
    await stop(server);
    await stop(near);
    await stop(page);
    for (const p of [...children]) await stop(p, 'SIGKILL');
    teardown();
  }
  const bad = results.filter((x) => x.ok === false), skipped = results.filter((x) => x.skip);
  console.log(`\n# summary: ✓ ${results.filter((x) => x.ok).length} · ✗ ${bad.length} · – ${skipped.length} skipped`);
  for (const x of bad) console.log(`  ✗ ${x.name}`);
  for (const x of skipped) console.log(`  – ${x.name}`);
  process.exit(bad.length ? 1 : 0);
}

if (require.main === module) {
  if (process.argv[2] === '--page') pageMode();
  else if (process.argv[2] === '--socks-get') socksGetMode();
  else main().catch((e) => { console.error(e); teardown(); process.exit(1); });
}

module.exports = {
  BASE, P, APP_PORTS, TLS_PORT, DECOY_SINCE, AUTO_FALLBACK_SINCE, NAME_CUT_SINCE, REAL, DECOY, SERVER_HOPS, NEAR_HOPS, AUTO_NEAREST, AUTO_MARGIN, ROUNDS, LINKS, ROUTES, NFT_RULES,
  hasDecoy222, clientConfig, serverConfig, helloName, parseHello, clientHelloSni, decoyName, tcpOptionKinds, readPcap, flowsOf, readFlow, analyze, seqDiff, captureLost
};
