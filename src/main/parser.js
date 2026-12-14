'use strict';
/**
 * Share-link parser: converts vless:// vmess:// trojan:// ss:// links
 * into Xray outbound JSON objects (+ a normalized server record for the UI).
 *
 * Returns a "server" object:
 *   { id, name, protocol, address, port, raw, outbound }
 * where `outbound` is a ready-to-use Xray outbound (without tag; tag added later).
 */

const crypto = require('crypto');
const { isIP } = require('net');
// JSON configs (an Xray config, an array of them, sing-box): read before any link
const { importJson, applyJsonEdits, jsonEditFields } = require('./jsonImport');
const { nestOutbound } = require('./coreCompat');
// the editor's field table — the window draws it, this reads and writes through it
const SF = require('../renderer/serverFields');

function uid() {
  return crypto.randomBytes(8).toString('hex');
}

function safeDecodeURIComponent(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// Base64 (both standard and url-safe), tolerant of missing padding.
function b64decode(str) {
  if (!str) return '';
  let s = String(str).trim().replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  try {
    return Buffer.from(s, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function parseQuery(qs) {
  const out = {};
  if (!qs) return out;
  for (const pair of qs.split('&')) {
    if (!pair) continue;
    const idx = pair.indexOf('=');
    const k = idx === -1 ? pair : pair.slice(0, idx);
    const v = idx === -1 ? '' : pair.slice(idx + 1);
    out[safeDecodeURIComponent(k)] = safeDecodeURIComponent(v);
  }
  return out;
}

/** A link's boolean flag: `1` / `true`, any case. */
function isTrue(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === '1' || s === 'true';
}

/**
 * `pcs` — the certificate hash(es) to accept, comma separated: the SHA-256 of
 * the certificate's DER as hex, colons allowed (OpenSSL's form). The core
 * refuses the WHOLE config over one malformed entry, so only well-formed ones
 * are kept, in one canonical form; none left is ''. A pin dropped here leaves
 * the core verifying the chain as usual — stricter, never looser.
 */
function pinList(v) {
  const out = [];
  for (const part of String(v == null ? '' : v).split(',')) {
    const hex = part.replace(/[\s:]/g, '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(hex) && !out.includes(hex)) out.push(hex);
  }
  return out.join(',');
}

/**
 * `pqv` — an ML-DSA-65 public key: 1952 bytes as unpadded base64url, the only
 * form the core reads; a malformed one makes it refuse the WHOLE config. The
 * standard alphabet and padding are mapped to that form; anything that is not
 * such a key is ''. Left out, REALITY still authenticates the server by its
 * x25519 key (`pbk`) — the post-quantum check is the one that is lost.
 */
function mldsaKey(v) {
  const s = String(v == null ? '' : v).trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (s.length !== 2603 || !/^[A-Za-z0-9_-]+$/.test(s)) return '';
  return Buffer.from(s, 'base64url').length === 1952 ? s : '';
}

/**
 * What newer links carry for TLS beyond SNI, ALPN and the fingerprint
 * (v2rayN's names; the core's in brackets):
 *  - `ech` (echConfigList): Encrypted Client Hello — a base64 ECHConfigList, or
 *    where to fetch one from DNS: `cloudflare-ech.com+udp://1.1.1.1` asks
 *    1.1.1.1 for the HTTPS record of cloudflare-ech.com, `https://…` asks a
 *    DoH server. Kept verbatim: a `+` in it is part of the value, never a space.
 *  - `pcs` (pinnedPeerCertSha256): the certificate to accept — what replaced
 *    allowInsecure in the core; see pinList.
 *  - `vcn` (verifyPeerCertByName): the name(s) to verify the certificate
 *    against instead of the SNI (a fronted server's own name). `pcn` is the
 *    same thing under another panel's name — Fastly-fronted links carry
 *    `sni=firefox.com&pcn=default.ssl.fastly.net`; dropped, the certificate was
 *    checked against the SNI and the server never connected. Shared as `vcn`.
 *  - `echOutbound` (PattN's, not a core key): the outbound the ECH query is
 *    dialled through — kept in tlsSettings as an object, taken out and wired
 *    up as `echSockopt.dialerProxy` by configBuilder.applyEchOutbounds.
 */
function tlsExtras(tls, q) {
  const ech = String(q.ech || q.echConfigList || '').trim();
  if (ech) tls.echConfigList = ech;
  const eo = echOutboundOf(q.echOutbound);
  if (eo) tls.echOutbound = eo;
  const pcs = pinList(q.pcs || q.pinnedPeerCertSha256 || q.pinSHA256 || '');
  if (pcs) tls.pinnedPeerCertSha256 = pcs;
  const vcn = String(q.vcn || q.verifyPeerCertByName || q.pcn || '').split(',').map(x => x.trim()).filter(Boolean).join(',');
  if (vcn) tls.verifyPeerCertByName = vcn;
  return tls;
}

/** The xhttp `extra` query value as an object; null when absent or not one. */
function parseXhttpExtra(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'object') return Array.isArray(raw) ? null : raw;
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/**
 * Build a streamSettings object shared by vless/trojan from query params.
 */
function buildStreamSettings(q) {
  const net = (q.type || q.network || 'tcp').toLowerCase();
  const security = (q.security || 'none').toLowerCase();

  const stream = { network: net, security };

  // --- transport specific ---
  if (net === 'ws') {
    stream.wsSettings = {
      path: q.path || '/',
      headers: q.host ? { Host: q.host } : {}
    };
  } else if (net === 'grpc') {
    stream.grpcSettings = {
      serviceName: q.serviceName || q.path || '',
      multiMode: (q.mode || '') === 'multi'
    };
    // The :authority the gRPC stream announces — what a CDN in front of the
    // server routes by. Without it the core sends the SNI (or the address).
    if (q.authority) stream.grpcSettings.authority = String(q.authority).trim();
  } else if (net === 'h2' || net === 'http') {
    stream.network = 'h2';
    stream.httpSettings = {
      path: q.path || '/',
      host: q.host ? q.host.split(',') : []
    };
  } else if (net === 'httpupgrade') {
    // Without its own settings the core dials `/` with Host = the address —
    // a 404 from every CDN-fronted httpupgrade server.
    stream.httpupgradeSettings = { path: q.path || '/', host: q.host || '' };
  } else if (net === 'tcp' || net === 'raw') {
    // `raw` is the core's newer name for tcp; every core knows `tcp`.
    stream.network = 'tcp';
    if ((q.headerType || '') === 'http') {
      stream.tcpSettings = {
        header: {
          type: 'http',
          request: { path: [q.path || '/'], headers: q.host ? { Host: [q.host] } : {} }
        }
      };
    }
  } else if (net === 'xhttp' || net === 'splithttp') {
    stream.network = 'xhttp';
    stream.xhttpSettings = {
      path: q.path || '/',
      host: q.host || '',
      mode: q.mode || 'auto'
    };
    // `extra`: the link's JSON of everything else xhttp takes — xmux, padding,
    // scMaxEachPostBytes, the uplink method — as v2rayN and the panels emit
    // it. It was dropped here, so a server owner's tuning never reached the
    // core. The core reads it leniently (unknown keys are ignored) and its own
    // host / path / mode always win over anything inside it, so it goes as is.
    const extra = parseXhttpExtra(q.extra);
    if (extra) stream.xhttpSettings.extra = extra;
  } else if (net === 'kcp' || net === 'mkcp') {
    stream.network = 'kcp';
    // Stored in the link's own terms. The cores of 2026 refuse `header` and
    // `seed` here and take them as finalmask masks instead — in a form that
    // changed between releases — so coreCompat.js writes them for the core
    // that runs the config, never this record.
    stream.kcpSettings = {
      header: { type: q.headerType || 'none' },
      seed: q.seed || ''
    };
    const mtu = parseInt(q.mtu, 10);
    if (mtu > 0) stream.kcpSettings.mtu = mtu;
  }

  // --- security specific ---
  if (security === 'tls') {
    // `serverName` / `fingerprint`: the core's own key names, which some generators put in the link instead of sni / fp
    stream.tlsSettings = {
      serverName: q.sni || q.serverName || q.host || '',
      // `insecure` / `allow_insecure`: the spelling of hysteria2, anytls and tuic
      // links, which some panels put on every link they make
      allowInsecure: isTrue(q.allowInsecure) || isTrue(q.insecure) || isTrue(q.allow_insecure),
      fingerprint: q.fp || q.fingerprint || 'chrome'
    };
    if (q.alpn) stream.tlsSettings.alpn = q.alpn.split(',');
    // patterniha-style custom TLS: `unsafe` fingerprint lets you pin cipherSuites.
    const cs = q.cs || q.cipherSuites;
    if (cs && String(cs).trim()) stream.tlsSettings.cipherSuites = String(cs).trim();
    tlsExtras(stream.tlsSettings, q);
  } else if (security === 'reality') {
    stream.realitySettings = {
      serverName: q.sni || q.serverName || '',
      fingerprint: q.fp || q.fingerprint || 'chrome',
      publicKey: q.pbk || '',
      shortId: q.sid || '',
      spiderX: q.spx || ''
    };
    // `pqv`: the server's ML-DSA-65 public key — REALITY's post-quantum
    // signature check on the certificate it forges.
    const pqv = mldsaKey(q.pqv || q.mldsa65Verify);
    if (pqv) stream.realitySettings.mldsa65Verify = pqv;
  }

  // finalMask (transport-level masking: fragment, noise, header-custom, …).
  // Stored VERBATIM: the core takes the plural `lengths`/`delays` arrays, and an
  // earlier version of this code rewrote them into the singular form, which the
  // current core rejects. `fm` is the standard share-link name; `finalMask` is
  // the long form we used to emit.
  const fmRaw = q.fm || q.finalMask;
  if (fmRaw) {
    const fm = parseFinalMask(fmRaw);
    if (fm) stream.finalmask = fm;
  }

  return linkSocketKeys(stream, q);
}

/**
 * What PattNG's links carry for the socket and the handshake beside the
 * transport (patterniha's Android client; Xray-PattN's names in brackets):
 *  - `dialMode` (sockopt.dialMode): Xray-PattN's OOB bytes, TTLs or Decoy222
 *    SNI spoof (src/renderer/dialMode.js). Kept as the link says it, trimmed:
 *    a value the core would refuse is refused by name at the connect
 *    (src/main/dialModeGate.js) and shown so in the editor.
 *  - `tut` (sockopt.tcpUserTimeout): milliseconds sent data may stay
 *    unacknowledged; a positive whole number the core's int32 holds, on a TCP
 *    transport only (mKCP is UDP) — anything else is left out.
 *  - `cp` (tlsSettings.curvePreferences, a string list): comma separated, or
 *    a JSON array of names.
 *  - `esr=1` (tlsSettings.enableSessionResumption: true).
 * TLS ones only on a TLS stream (REALITY has neither). `stream` is changed
 * and returned.
 */
function linkSocketKeys(stream, q) {
  const so = {};
  const dm = String(q.dialMode == null ? '' : q.dialMode).trim();
  if (dm) so.dialMode = dm;
  const tut = String(q.tut == null ? '' : q.tut).trim();
  if (/^\d{1,10}$/.test(tut) && Number(tut) > 0 && Number(tut) <= 2147483647 && stream.network !== 'kcp') so.tcpUserTimeout = Number(tut);
  if (Object.keys(so).length) stream.sockopt = Object.assign({}, stream.sockopt, so);
  const tls = stream.tlsSettings;
  if (tls) {
    const cp = curveList(q.cp);
    if (cp.length) tls.curvePreferences = cp;
    if (isTrue(q.esr)) tls.enableSessionResumption = true;
  }
  return stream;
}

/** A `cp` value as the core's string list: "X25519MLKEM768,X25519" or ["X25519MLKEM768","X25519"]; [] for none. */
function curveList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const s = String(v == null ? '' : v).trim();
  if (!s) return [];
  if (s[0] === '[') {
    try { const a = JSON.parse(s); return Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean) : []; } catch { return []; }
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

/**
 * An ECH outbound (PattN's `echOutbound`): an Xray outbound object, from the
 * link's one-line JSON or the editor's text — PattN writes it with comments
 * and trailing commas allowed, so those are read too. null for anything that
 * is not an object naming a protocol. Its `tag` is the builder's to give.
 */
function echOutboundOf(raw) {
  if (raw == null || raw === '') return null;
  let o = raw;
  if (typeof raw !== 'object') {
    const s = String(raw).trim();
    if (!s) return null;
    try { o = JSON.parse(s); } catch {
      try { o = JSON.parse(looseJson(s)); } catch { return null; }
    }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.protocol !== 'string' || !o.protocol.trim()) return null;
  return JSON.parse(JSON.stringify(o));
}

/** JSON with // and /* *\/ comments and trailing commas, as plain JSON (strings left alone). */
function looseJson(s) {
  let out = '', i = 0, inStr = false;
  while (i < s.length) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += s[i + 1] || ''; i += 2; continue; }
      if (c === '"') inStr = false;
      i++; continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); i = end === -1 ? s.length : end + 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** An ECH outbound as a share link carries it: one line, with a tag — PattN refuses one without. */
function echOutboundShare(o) {
  return JSON.stringify(Object.assign({ tag: 'ech-out' }, o));
}

/** An ECH outbound as the edit form shows it: indented JSON, '' for none. */
function echOutboundText(o) {
  return o && typeof o === 'object' ? JSON.stringify(o, null, 2) : '';
}

/** Parse a finalMask value (JSON string or object). Returns null when unusable. */
function parseFinalMask(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const o = JSON.parse(String(raw));
    return (o && typeof o === 'object') ? o : null;
  } catch { return null; }
}

/* ----------------------------- VLESS ----------------------------- */
function parseVless(link) {
  // vless://uuid@host:port?params#name
  const body = link.slice('vless://'.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);

  const qIdx = main.indexOf('?');
  const beforeQ = qIdx === -1 ? main : main.slice(0, qIdx);
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));

  const atIdx = beforeQ.lastIndexOf('@');
  // no `@`: the whole of it read as the host, and an empty user id the core
  // refuses at load — the whole config, over one line (Android refuses it too)
  if (atIdx === -1) throw linkError('VLESS: the user id is missing (uuid@host:port)', 'imp.vlessNoId');
  const uuid = beforeQ.slice(0, atIdx);
  const hostPort = beforeQ.slice(atIdx + 1);
  const [address, portStr] = splitHostPort(hostPort);
  const port = portOf(portStr, 443);

  const stream = buildStreamSettings(q);

  const outbound = {
    protocol: 'vless',
    settings: {
      vnext: [{
        address,
        port,
        users: [{
          id: uuid,
          encryption: q.encryption || 'none',
          flow: q.flow || ''
        }]
      }]
    },
    streamSettings: stream
  };

  // TLS fragmentation, read straight from the share link (&fragment=p,l,i)
  if (q.fragment) outbound._fragment = q.fragment;
  // Anti-DPI noise / fake ClientHello injection (&noise=type:packet:delay;...)
  if (q.noise) outbound._noise = q.noise;

  const srv = mkServer(name || address, 'vless', address, port, link, outbound);
  if (q.engine && q.engine !== 'xray') srv.engine = q.engine;
  return srv;
}

/* ----------------------------- VMess ----------------------------- */
function parseVmess(link) {
  // vmess://<base64 of json>
  const raw = link.slice('vmess://'.length);
  const json = b64decode(raw);
  let v;
  try { v = JSON.parse(json); } catch { throw new Error('VMess: invalid base64/JSON'); }

  const address = v.add;
  const port = portOf(v.port, 443);
  const net = (v.net || 'tcp').toLowerCase();
  const security = (v.tls || 'none').toLowerCase() === 'tls' ? 'tls' : (v.tls || 'none');

  // VMess JSON puts a transport's second value in `type` and `host`, as v2rayN
  // writes them: the mode of grpc and xhttp, the :authority of grpc; mKCP
  // carries its seed in `path`.
  const isKcp = net === 'kcp' || net === 'mkcp';
  const isXhttp = net === 'xhttp' || net === 'splithttp';
  const type = String(v.type || '').trim();
  const q = {
    type: net,
    security: security === 'tls' ? 'tls' : 'none',
    path: v.path || '/',
    host: v.host || '',
    sni: v.sni || v.host || '',
    fp: v.fp || 'chrome',
    alpn: v.alpn || '',
    serviceName: v.path || '',
    headerType: (net === 'grpc' || isXhttp) ? 'none' : (type || 'none'),
    mode: v.mode || ((net === 'grpc' || isXhttp) && type && type !== 'none' ? type : ''),
    authority: net === 'grpc' ? (v.authority || v.host || '') : '',
    seed: isKcp ? (v.seed || (v.path && v.path !== '/' ? v.path : '')) : '',
    extra: isXhttp ? v.extra : undefined,
    allowInsecure: v.allowInsecure || v.insecure || '',
    ech: v.ech || '',
    pcs: v.pcs || '',
    vcn: v.vcn || v.pcn || '',
    echOutbound: v.echOutbound || '',
    cipherSuites: v.cs || v.cipherSuites || '',
    finalMask: v.fm || v.finalMask || v.finalmask || '',
    // PattNG's (linkSocketKeys), under the same names in the JSON
    dialMode: v.dialMode, tut: v.tut, cp: v.cp, esr: v.esr
  };
  const stream = buildStreamSettings(q);

  const outbound = {
    protocol: 'vmess',
    settings: {
      vnext: [{
        address,
        port,
        users: [{
          id: v.id,
          alterId: parseInt(v.aid, 10) || 0,
          security: v.scy || 'auto'
        }]
      }]
    },
    streamSettings: stream
  };

  if (v.fragment) outbound._fragment = String(v.fragment);
  if (v.noise) outbound._noise = String(v.noise);

  const srv = mkServer(v.ps || address, 'vmess', address, port, link, outbound);
  if (v.engine && v.engine !== 'xray') srv.engine = String(v.engine);
  return srv;
}

/* ----------------------------- Trojan ----------------------------- */
function parseTrojan(link) {
  // trojan://password@host:port?params#name
  const body = link.slice('trojan://'.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);

  const qIdx = main.indexOf('?');
  const beforeQ = qIdx === -1 ? main : main.slice(0, qIdx);
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));

  const atIdx = beforeQ.lastIndexOf('@');
  // no `@`: no password to send (see VLESS above)
  if (atIdx === -1) throw linkError('Trojan: the password is missing (password@host:port)', 'imp.trojanNoPassword');
  const password = safeDecodeURIComponent(beforeQ.slice(0, atIdx));
  const [address, portStr] = splitHostPort(beforeQ.slice(atIdx + 1));
  const port = portOf(portStr, 443);

  if (!q.security) q.security = 'tls'; // trojan defaults to tls
  const stream = buildStreamSettings(q);

  const outbound = {
    protocol: 'trojan',
    settings: {
      servers: [{ address, port, password }]
    },
    streamSettings: stream
  };

  if (q.fragment) outbound._fragment = q.fragment;
  if (q.noise) outbound._noise = q.noise;

  const srv = mkServer(name || address, 'trojan', address, port, link, outbound);
  if (q.engine && q.engine !== 'xray') srv.engine = q.engine;
  return srv;
}

/* --------------------------- Shadowsocks --------------------------- */
function parseShadowsocks(link) {
  // ss://base64(method:password)@host:port#name
  //  or ss://base64(method:password@host:port)#name
  const body = link.slice('ss://'.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  let main = hashIdx === -1 ? body : body.slice(0, hashIdx);

  // SIP002 puts a plugin in the query (`/?plugin=…`)
  const qIdx = main.indexOf('?');
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));
  if (qIdx !== -1) main = main.slice(0, qIdx);
  main = main.replace(/\/+$/, '');

  let method, password, address, port;

  if (main.includes('@')) {
    const atIdx = main.lastIndexOf('@');
    const userInfo = main.slice(0, atIdx);
    const hostPart = main.slice(atIdx + 1);
    // Plain `method:password` (percent-encoded; the only form SS-2022 allows)
    // or base64 of it. Plain is recognised first — base64 decoding is lenient
    // enough to turn plain text into a garbage cipher — and base64 only counts
    // when what it decodes to is a method:password pair. Base64 of the
    // percent-DECODED text: a `%3D` padding decoded raw leaves stray bytes.
    const plain = safeDecodeURIComponent(userInfo);
    const decoded = plain.includes(':') ? plain : b64decode(plain);
    const ci = decoded.indexOf(':');
    if (ci === -1) throw new Error('Shadowsocks: cannot read method:password from the link');
    method = decoded.slice(0, ci);
    password = decoded.slice(ci + 1);
    [address, port] = splitHostPort(hostPart);
  } else {
    const decoded = b64decode(main);
    const atIdx = decoded.lastIndexOf('@');
    const userInfo = decoded.slice(0, atIdx);
    const hostPart = decoded.slice(atIdx + 1);
    const ci = userInfo.indexOf(':');
    if (atIdx === -1 || ci === -1) throw new Error('Shadowsocks: cannot read method:password from the link');
    method = userInfo.slice(0, ci);
    password = userInfo.slice(ci + 1);
    [address, port] = splitHostPort(hostPart);
  }
  port = portOf(port, 443);

  const outbound = {
    protocol: 'shadowsocks',
    settings: {
      servers: [{ address, port, method, password, uot: true }]
    },
    // PattNG's dialMode / tut (and cp / esr on a TLS stream) beside the plugin (linkSocketKeys)
    streamSettings: linkSocketKeys(ssStream(q, address), q)
  };

  return mkServer(name || address, 'shadowsocks', address, port, link, outbound);
}

/**
 * The transport a Shadowsocks link asks for. A SIP002 `plugin` the core can
 * stand in for becomes its transport, as v2rayN does it: obfs-local's
 * `obfs=http` is RAW with an HTTP header, v2ray-plugin's websocket (with or
 * without `tls`) is WebSocket. Any other plugin is refused BY NAME — the
 * server would be imported and never connect, the plugin silently missing.
 * Without a plugin: what an Xray panel's `type`/`security` say, else plain TCP.
 */
function ssStream(q, address) {
  const plugin = String(q.plugin || '').trim();
  if (plugin) {
    // `;` separates options; `\;`, `\=`, `\,` and `\\` are escapes inside a value
    const parts = plugin.split(/(?<!\\);/).map(p => p.trim()).filter(Boolean);
    const unesc = (s) => s.replace(/\\([;=,\\])/g, '$1');
    const opt = {};
    const flags = new Set();
    for (const p of parts.slice(1)) {
      const eq = p.search(/(?<!\\)=/);
      if (eq === -1) flags.add(unesc(p).toLowerCase());
      else opt[unesc(p.slice(0, eq)).toLowerCase()] = unesc(p.slice(eq + 1));
    }
    const name = parts[0].toLowerCase();
    if (name === 'obfs-local' || name === 'simple-obfs') {
      const mode = String(opt.obfs || 'http').toLowerCase();
      if (mode !== 'http') throw new Error(`Shadowsocks: the ${name} plugin with obfs=${mode} is not supported (obfs=http is)`);
      return buildStreamSettings({ type: 'tcp', headerType: 'http', host: opt['obfs-host'] || address, path: opt['obfs-uri'] || '/' });
    }
    if (name === 'v2ray-plugin') {
      const mode = String(opt.mode || 'websocket').toLowerCase();
      if (mode !== 'websocket') throw new Error(`Shadowsocks: v2ray-plugin mode=${mode} is not supported (websocket is)`);
      if ((parseInt(opt.mux, 10) || 0) > 0) throw new Error('Shadowsocks: v2ray-plugin with mux is not supported — ask for a link with mux=0');
      const host = opt.host || '';
      const tls = flags.has('tls') || isTrue(opt.tls);
      return buildStreamSettings({ type: 'ws', host, path: opt.path || '/', security: tls ? 'tls' : 'none', sni: host });
    }
    throw new Error(`Shadowsocks: plugin ${parts[0]} is not supported`);
  }
  const net = String(q.type || q.network || '').toLowerCase();
  const sec = String(q.security || '').toLowerCase();
  if ((net && net !== 'tcp' && net !== 'raw') || (sec && sec !== 'none') || q.headerType === 'http') return buildStreamSettings(q);
  return { network: 'tcp' };
}

/* ----------------------------- Hysteria2 ----------------------------- */
/**
 * hysteria2://auth@host:port/?sni=…&insecure=1&obfs=salamander&obfs-password=…&pinSHA256=…&mport=…#name
 * (or hy2://). Both cores speak it natively since 26.1: outbound `hysteria`
 * (version 2) over the `hysteria` transport — QUIC, so UDP only — with the
 * obfuscation and the port hopping as finalmask, stored here in the newest
 * core's form (coreCompat.js writes an older core's).
 *
 * The port may be a list or a range (the official scheme's port hopping,
 * "443,8443-8500"): the first port is the one dialled, the whole list is what
 * the client hops over; v2rayN's `mport` says the same. `pinSHA256` is the
 * certificate pin (the core's pinnedPeerCertSha256, as `pcs`).
 */
const HOP_INTERVAL = '30';

function parseHysteria2(link) {
  const scheme = link.startsWith('hy2://') ? 'hy2://' : 'hysteria2://';
  const body = link.slice(scheme.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);

  const qIdx = main.indexOf('?');
  const beforeQ = (qIdx === -1 ? main : main.slice(0, qIdx)).replace(/\/+$/, '');
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));

  const atIdx = beforeQ.lastIndexOf('@');
  const auth = atIdx === -1 ? String(q.auth || '') : safeDecodeURIComponent(beforeQ.slice(0, atIdx));
  const [address, portSpec] = splitHostPort(atIdx === -1 ? beforeQ : beforeQ.slice(atIdx + 1));
  const spec = String(portSpec || '').trim();
  const port = portOf(spec, 443);
  const hop = hopPorts(q.mport || q.ports || (/[,-]/.test(spec) ? spec : ''));
  const srv = mkServer(name || address, 'hysteria2', address, port, link,
    buildHysteria2Outbound(Object.assign({}, q, { address, port, auth, mport: hop })));
  if (q.engine && q.engine !== 'xray') srv.engine = q.engine;
  return srv;
}

/** A port-hopping list as the core takes it ("20000-30000,443"); '' when it names no port. */
function hopPorts(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, '').replace(/:/g, '-');
  if (!s || !/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(s)) return '';
  return s;
}

/**
 * A bandwidth for the core ("100 mbps"); a bare number is Mbps, as hysteria's
 * links mean it. The core's units are bits per second in powers of 1024, and
 * it refuses the whole config below 65536 bytes a second (0.5 mbps) — so a
 * value under that, or one in a unit it does not know, is ''.
 */
function bandwidth(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  const m = /^(\d+(?:\.\d+)?)\s*(|b|bps|k|kb|kbps|m|mb|mbps|g|gb|gbps|t|tb|tbps)$/.exec(s);
  if (!m) return '';
  const unit = m[2] || 'mbps';
  const mul = Math.pow(1024, ' kmgt'.indexOf(unit[0] === 'b' ? ' ' : unit[0]));
  if (Number(m[1]) * mul < 524288) return '';
  return m[2] ? s : s + ' mbps';
}

/**
 * The hysteria outbound from a link's (or the edit form's) values: `address`,
 * `port`, `auth`, `sni`, `insecure`, `alpn`, `ech`, `pcs`/`pinSHA256`, `vcn`,
 * `obfs` + `obfs-password`, `mport` (+ `hopInterval`), `up`/`down`.
 */
function buildHysteria2Outbound(f) {
  const address = String(f.address || '').trim();
  const tlsSettings = {
    serverName: String(f.sni || f.peer || '').trim() || (isIP(address) ? '' : address),
    allowInsecure: isTrue(f.insecure) || isTrue(f.allowInsecure) || isTrue(f.allow_insecure)
  };
  if (f.alpn) tlsSettings.alpn = String(f.alpn).split(',').map(x => x.trim()).filter(Boolean);
  tlsExtras(tlsSettings, f);
  const stream = {
    network: 'hysteria',
    security: 'tls',
    tlsSettings,
    hysteriaSettings: { version: 2, auth: String(f.auth == null ? '' : f.auth) }
  };
  const udp = [];
  const obfs = String(f.obfs || '').trim().toLowerCase();
  const obfsPassword = String(f['obfs-password'] || f.obfsPassword || '');
  if ((obfs === 'salamander' || (!obfs && obfsPassword)) && obfsPassword) {
    udp.push({ type: 'salamander', settings: { password: obfsPassword } });
  }
  const hop = hopPorts(f.mport);
  if (hop) {
    const iv = String(f.hopInterval || f.hop_interval || '').replace(/s$/i, '').trim();
    udp.push({
      type: 'udphop',
      settings: { mode: 'intervalLocal,intervalRemote', interval: /^\d+(-\d+)?$/.test(iv) ? iv : HOP_INTERVAL, remotePorts: hop }
    });
  }
  const fm = {};
  if (udp.length) fm.udp = udp;
  const up = bandwidth(f.up || f.upmbps), down = bandwidth(f.down || f.downmbps);
  if (up || down) {
    fm.quicParams = {};
    if (up) fm.quicParams.brutalUp = up;
    if (down) fm.quicParams.brutalDown = down;
  }
  if (Object.keys(fm).length) stream.finalmask = fm;
  return {
    protocol: 'hysteria',
    settings: { version: 2, address, port: parseInt(f.port, 10) || 443 },
    streamSettings: stream
  };
}

/* --------------------------- TUIC and AnyTLS --------------------------- */
/**
 * tuic://<uuid>:<password>@host:port?sni=…&alpn=h3&congestion_control=bbr&udp_relay_mode=native&allow_insecure=1&reduce_rtt=1#name
 * anytls://<password>@host:port?sni=…&fp=chrome&alpn=…&insecure=1#name
 * (v2rayN's, NekoBox's and mihomo's spellings.) Only sing-box speaks either —
 * neither Xray core has them — so such a server always runs there, on its own
 * (engineChoice.isSingboxOnly). The record keeps an outbound in Xray's SHAPE
 * all the same, so the editor, the share link, the names and the list treat
 * it like any other server (Android's parser writes exactly this shape):
 *
 *   { protocol: 'tuic' | 'anytls',
 *     settings: { servers: [{ address, port,
 *       tuic:   uuid, password, congestionControl ('bbr' | 'cubic' | 'new_reno' | '' = sing-box's default, cubic),
 *               udpRelayMode ('native' | 'quic' | ''), zeroRtt (bool), heartbeat ('' or a duration, '10s')
 *       anytls: password }] },
 *     streamSettings: { network: 'udp' (TUIC is QUIC) | 'tcp' (AnyTLS is TLS over TCP), security: 'tls',
 *       tlsSettings: { serverName, allowInsecure, alpn?, fingerprint? (AnyTLS: uTLS, chrome by default),
 *                      disableSni? (TUIC, when the link says so), + tlsExtras' ech / pcs / vcn } } }
 *
 * TUIC's userinfo is uuid:password, split at the FIRST `:`; AnyTLS's is the
 * password whole. A `pcs` / `vcn` is kept as the link says it — but sing-box
 * cannot keep a certificate pin (singboxBuilder.pinnedTls), and there is no
 * Xray to fall back to: such a server is refused at connect, by name.
 * `allowInsecure` is sing-box's `insecure`, on purpose — no pin is learnt on
 * first use for these two (certPin.wantsPin).
 */
const SINGBOX_ONLY_PROTOCOLS = ['tuic', 'anytls'];
const TUIC_CONGESTION = ['bbr', 'cubic', 'new_reno'];
const TUIC_UDP_MODES = ['native', 'quic'];

/** A TUIC congestion control as sing-box names it; '' (its default, cubic) for anything else. */
function tuicCongestion(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase().replace(/-/g, '_');
  const name = s === 'newreno' || s === 'reno' ? 'new_reno' : s;
  return TUIC_CONGESTION.includes(name) ? name : '';
}

/** TUIC's UDP relay mode: native or quic; '' (sing-box's default, native) for anything else. */
function tuicUdpMode(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return TUIC_UDP_MODES.includes(s) ? s : '';
}

/**
 * A heartbeat as sing-box reads a duration ("10s", "500ms", "1m"); a bare
 * number is seconds. null for what is no duration — sing-box would refuse the
 * whole config over it — and '' for none.
 */
function tuicHeartbeat(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (/^\d+$/.test(s)) return Number(s) > 0 ? s + 's' : '';
  return /^\d+(\.\d+)?(ms|s|m|h)$/.test(s) ? s : null;
}

/** A UUID as sing-box parses one (dashed, or 32 hex digits); anything else it refuses at start. */
function isUuid(v) {
  return /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i.test(String(v == null ? '' : v).trim());
}

/** TLS for both, from a link's (or the edit form's) values — tlsExtras as for every other kind. */
function singboxOnlyTls(f, proto) {
  const address = String(f.address || '').trim();
  const tls = {
    serverName: String(f.sni || f.serverName || '').trim() || (isIP(address) ? '' : address),
    allowInsecure: isTrue(f.insecure) || isTrue(f.allowInsecure) || isTrue(f.allow_insecure)
  };
  const alpn = Array.isArray(f.alpn) ? f.alpn : String(f.alpn || '').split(',');
  const list = alpn.map(x => String(x).trim()).filter(Boolean);
  if (list.length) tls.alpn = list;
  // uTLS: AnyTLS is TLS over TCP; TUIC is QUIC, Go's own TLS — no fingerprint
  if (proto === 'anytls') tls.fingerprint = String(f.fp || f.fingerprint || '').trim() || 'chrome';
  if (proto === 'tuic' && isTrue(f.disable_sni)) tls.disableSni = true;
  tlsExtras(tls, f);
  // PattN's ECH outbound is an Xray outbound: nothing sing-box can dial through
  delete tls.echOutbound;
  return tls;
}

/** The TUIC record's outbound from a link's (or the edit form's) values. */
function buildTuicOutbound(f) {
  const address = String(f.address || '').trim();
  const hb = tuicHeartbeat(f.heartbeat);
  return {
    protocol: 'tuic',
    settings: { servers: [{
      address, port: parseInt(f.port, 10) || 443,
      uuid: String(f.uuid == null ? '' : f.uuid).trim(), password: String(f.password == null ? '' : f.password),
      congestionControl: tuicCongestion(f.congestion_control),
      udpRelayMode: tuicUdpMode(f.udp_relay_mode),
      zeroRtt: isTrue(f.zero_rtt_handshake) || isTrue(f.reduce_rtt) || f.zeroRtt === true,
      heartbeat: hb || ''
    }] },
    streamSettings: { network: 'udp', security: 'tls', tlsSettings: singboxOnlyTls(f, 'tuic') }
  };
}

/** The AnyTLS record's outbound from a link's (or the edit form's) values. */
function buildAnytlsOutbound(f) {
  return {
    protocol: 'anytls',
    settings: { servers: [{ address: String(f.address || '').trim(), port: parseInt(f.port, 10) || 443, password: String(f.password == null ? '' : f.password) }] },
    streamSettings: { network: 'tcp', security: 'tls', tlsSettings: singboxOnlyTls(f, 'anytls') }
  };
}

/** A link's parts: { name, userinfo (raw), address, port, q }. */
function splitProxyLink(link, scheme) {
  const body = link.slice(scheme.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);
  const qIdx = main.indexOf('?');
  const beforeQ = (qIdx === -1 ? main : main.slice(0, qIdx)).replace(/\/+$/, '');
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));
  const atIdx = beforeQ.lastIndexOf('@');
  const [address, portStr] = splitHostPort(atIdx === -1 ? beforeQ : beforeQ.slice(atIdx + 1));
  if (!address) throw new Error(`${scheme.replace('://', '')}: no server address in the link`);
  return { name, userinfo: atIdx === -1 ? '' : beforeQ.slice(0, atIdx), address, port: portOf(portStr, 443), q };
}

function parseTuic(link) {
  const { name, userinfo, address, port, q } = splitProxyLink(link, 'tuic://');
  // uuid:password at the FIRST colon, each part decoded; a userinfo encoded
  // whole (uuid%3Apassword) is decoded once, then split
  const whole = !userinfo.includes(':');
  const raw = whole ? safeDecodeURIComponent(userinfo) : userinfo;
  const dec = whole ? (s) => s : safeDecodeURIComponent;
  const ci = raw.indexOf(':');
  const uuid = dec(ci === -1 ? raw : raw.slice(0, ci)).trim();
  const password = ci === -1 ? '' : dec(raw.slice(ci + 1));
  if (!uuid) throw new Error('TUIC: no uuid in the link');
  if (!isUuid(uuid)) throw new Error('TUIC: the uuid in the link is not a UUID');
  return mkServer(name || address, 'tuic', address, port, link,
    buildTuicOutbound(Object.assign({}, q, { address, port, uuid, password })));
}

function parseAnytls(link) {
  const { name, userinfo, address, port, q } = splitProxyLink(link, 'anytls://');
  return mkServer(name || address, 'anytls', address, port, link,
    buildAnytlsOutbound(Object.assign({}, q, { address, port, password: safeDecodeURIComponent(userinfo) })));
}

/**
 * A TUIC / AnyTLS outbound's values in the builders' terms (the link's names)
 * — so an edit rebuilds it from everything it had, only what the form changed changed.
 */
function singboxOnlyValues(ob) {
  const st = (ob && ob.streamSettings) || {};
  const tls = st.tlsSettings || {};
  const srv = (ob && ob.settings && Array.isArray(ob.settings.servers) && ob.settings.servers[0]) || {};
  return {
    address: srv.address || '', port: srv.port, uuid: srv.uuid || '', password: srv.password == null ? '' : String(srv.password),
    congestion_control: srv.congestionControl || '', udp_relay_mode: srv.udpRelayMode || '', zeroRtt: srv.zeroRtt === true,
    heartbeat: srv.heartbeat || '',
    sni: tls.serverName || '', insecure: tls.allowInsecure ? '1' : '', disable_sni: tls.disableSni ? '1' : '',
    alpn: Array.isArray(tls.alpn) ? tls.alpn.join(',') : (tls.alpn || ''), fp: tls.fingerprint || '',
    ech: tls.echConfigList || '', pcs: tls.pinnedPeerCertSha256 || '', vcn: tls.verifyPeerCertByName || ''
  };
}

/**
 * Bring a TUIC / AnyTLS record to the shape sing-box takes, or throw saying
 * which field it refuses — what sing-box would refuse the whole config for,
 * said at the save instead of at a connect. Never an engine of its own (it
 * runs on sing-box whatever a record says), never Mux, never Xray's noise
 * dialer (sing-box has none) — and TUIC no fragment either: QUIC has no TCP
 * ClientHello to split (AnyTLS's is sing-box's own `tls.fragment`). TUIC's
 * servers entry carries every key, its switch's "off" as false.
 */
function checkSingboxOnly(server) {
  const ob = server.outbound;
  delete server.engine;
  delete server.mux; delete server.muxConcurrency; delete server.xudpConcurrency;
  delete ob._noise;
  if (ob.protocol === 'tuic') delete ob._fragment;
  const srv = ob.settings && Array.isArray(ob.settings.servers) && ob.settings.servers[0];
  if (!srv) throw new Error('the server has no address');
  if (ob.protocol === 'tuic') {
    if (!isUuid(srv.uuid)) throw new Error('uuid: not a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)');
    srv.congestionControl = tuicCongestion(srv.congestionControl);
    srv.udpRelayMode = tuicUdpMode(srv.udpRelayMode);
    srv.zeroRtt = srv.zeroRtt === true;
    const hb = tuicHeartbeat(srv.heartbeat);
    if (hb === null) throw new Error('tuicHeartbeat: a duration, like 10s');
    srv.heartbeat = hb;
  }
  return server;
}

/* --------------------------- SOCKS / HTTP proxy --------------------------- */
/**
 * Build a SOCKS/HTTP proxy outbound. `proto` is 'socks' or 'http'.
 * Credentials are optional (many public SOCKS proxies are open).
 */
function buildProxyOutbound(proto, address, port, user, pass) {
  const server = { address, port: parseInt(port, 10) || (proto === 'http' ? 8080 : 1080) };
  if ((user && user.length) || (pass && pass.length)) {
    server.users = [{ user: user || '', pass: pass || '' }];
  }
  return {
    protocol: proto === 'http' ? 'http' : 'socks',
    settings: { servers: [server] },
    streamSettings: { network: 'tcp' }
  };
}

/**
 * v2rayN shares an HTTP proxy exactly like a SOCKS one —
 * `http://[b64(user:pass)@]host:port#name` — which is also the shape of a plain
 * subscription URL's origin. A proxy link therefore has NO path and NO query.
 * The userinfo is either a standard-alphabet base64 blob (which may contain '/')
 * or a plain `user:pass`; the host never contains a '/', so a subscription URL
 * with an '@' in its path still fails to match.
 * (Kept in sync with the copy in src/renderer/serversPage.js smartImport.)
 */
const HTTP_PROXY_LINK = /^http:\/\/(?:(?:[A-Za-z0-9+/=]+|[^/?#\s@]+)@)?[^/?#\s@]+:\d{1,5}(?:#\S*)?$/i;
function isHttpProxyLink(s) { return HTTP_PROXY_LINK.test(String(s || '').trim()); }

/**
 * Parse a socks:// / socks5:// / http:// proxy link. Tolerant of several shapes:
 *   scheme://host:port#name
 *   scheme://user:pass@host:port#name
 *   scheme://base64(user:pass)@host:port#name
 *   scheme://base64(user:pass@host:port)#name
 */
function parseProxyLink(link, proto) {
  const scheme = link.slice(0, link.indexOf('://') + 3);
  const body = link.slice(scheme.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  let main = hashIdx === -1 ? body : body.slice(0, hashIdx);
  const qIdx = main.indexOf('?');
  if (qIdx !== -1) main = main.slice(0, qIdx);   // ignore any query params

  let user = '', pass = '', address, portStr;

  const splitCreds = (raw) => {
    const ci = raw.indexOf(':');
    if (ci === -1) { user = raw; pass = ''; }
    else { user = raw.slice(0, ci); pass = raw.slice(ci + 1); }
  };

  if (main.includes('@')) {
    const atIdx = main.lastIndexOf('@');
    const userInfo = main.slice(0, atIdx);
    const hostPart = main.slice(atIdx + 1);
    // userInfo may be plain "user:pass" or a base64 of it
    const decoded = userInfo.includes(':') ? userInfo : (b64decode(userInfo) || userInfo);
    splitCreds(decoded);
    [address, portStr] = splitHostPort(hostPart);
  } else {
    // whole thing may be base64(user:pass@host:port) or just host:port
    const decoded = b64decode(main);
    if (decoded && decoded.includes('@')) {
      const atIdx = decoded.lastIndexOf('@');
      splitCreds(decoded.slice(0, atIdx));
      [address, portStr] = splitHostPort(decoded.slice(atIdx + 1));
    } else {
      [address, portStr] = splitHostPort(main);
    }
  }
  const port = portOf(portStr, proto === 'http' ? 8080 : 1080);
  const outbound = buildProxyOutbound(proto, address, port, safeDecodeURIComponent(user), safeDecodeURIComponent(pass));
  return mkServer(name || address, proto, address, port, link, outbound);
}

function parseSocks(link) { return parseProxyLink(link, 'socks'); }
function parseHttpProxy(link) { return parseProxyLink(link, 'http'); }

/**
 * Create a SOCKS/HTTP proxy server record from a UI form (no share link).
 * fields: { name, type:'socks'|'http', address, port, username, password }
 */
function makeProxyServer(fields) {
  const type = (fields.type === 'http') ? 'http' : 'socks';
  const address = String(fields.address || '').trim();
  const port = parseInt(fields.port, 10) || (type === 'http' ? 8080 : 1080);
  const user = String(fields.username || '').trim();
  const pass = String(fields.password || '').trim();
  const outbound = buildProxyOutbound(type, address, port, user, pass);
  const raw = `${type}://${joinHostPort(address, port)}`;
  return mkServer(fields.name || address || type.toUpperCase(), type, address, port, raw, outbound);
}

/* --------------------------- WireGuard --------------------------- */
/**
 * Build a WireGuard outbound from plain fields.
 * fields: { privateKey, publicKey, endpoint(host:port) | address+port,
 *           addresses[] | address, presharedKey, mtu, reserved, dns, name }
 */
/**
 * Normalize WireGuard *interface* addresses. Xray REQUIRES the local interface
 * address to be /32 (IPv4) or /128 (IPv6); anything else (e.g. /16, /24) makes
 * xray fail to start ("interface address subnet should be /32..."). We coerce
 * the mask so a misconfigured value can't crash the whole VPN.
 */
function normalizeWgAddresses(list) {
  return (list || [])
    .map(a => String(a || '').trim())
    .filter(Boolean)
    .map(a => {
      const isV6 = a.includes(':');
      const host = a.indexOf('/') === -1 ? a : a.slice(0, a.indexOf('/'));
      return host + (isV6 ? '/128' : '/32');
    });
}

function buildWireguardOutbound(f) {
  const addrList = Array.isArray(f.addresses)
    ? f.addresses
    : splitCommas(f.address || f.addresses || '');
  let localAddrs = normalizeWgAddresses(addrList);
  if (!localAddrs.length) localAddrs = ['10.0.0.2/32'];

  let reserved;
  if (Array.isArray(f.reserved)) reserved = f.reserved;
  else if (f.reserved) reserved = splitCommas(f.reserved).map(n => parseInt(n, 10) || 0);

  // AllowedIPs decides which destination IPs are sent into the tunnel.
  const allowedRaw = f.allowedIPs != null
    ? (Array.isArray(f.allowedIPs) ? f.allowedIPs : splitCommas(f.allowedIPs))
    : null;
  const allowedIPs = (allowedRaw && allowedRaw.length) ? allowedRaw : ['0.0.0.0/0', '::/0'];

  const peer = {
    publicKey: (f.publicKey || '').trim(),
    endpoint: (f.endpoint || '').trim(),
    allowedIPs
  };
  if (f.presharedKey) peer.preSharedKey = f.presharedKey.trim();

  const settings = {
    secretKey: (f.privateKey || '').trim(),
    address: localAddrs,
    peers: [peer],
    mtu: parseInt(f.mtu, 10) || 1420
  };
  if (reserved && reserved.length) settings.reserved = reserved;

  return { protocol: 'wireguard', settings, streamSettings: { sockopt: {} } };
}

function splitCommas(v) {
  return String(v || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
}

/**
 * wg-quick's `DNS =` line holds resolver IPs and, optionally, search domains
 * ("DNS = 192.168.160.1, acme-corp.example"). Split them: only an IP can be a
 * resolver, only a name can be a search domain.
 */
function splitDnsField(value) {
  const dns = [], dnsDomains = [];
  for (const v of splitCommas(value || '')) {
    if (!v) continue;
    if (isResolverEntry(v)) dns.push(v);
    else dnsDomains.push(v.replace(/^\.+/, '').toLowerCase());
  }
  return { dns, dnsDomains };
}

/** An IP, "ip:port" or "[v6]:port" — the forms dnsBuilder takes as a resolver. */
function isResolverEntry(v) {
  if (isIP(v)) return true;
  const m6 = v.match(/^\[([^\]]+)\](?::\d{1,5})?$/);
  if (m6) return isIP(m6[1]) === 6;
  const m4 = v.match(/^([^:/]+):\d{1,5}$/);
  return !!m4 && isIP(m4[1]) === 4;
}

/** Attach the WireGuard DNS lists to a record, omitting empty ones. */
function withWgDns(server, value) {
  const { dns, dnsDomains } = splitDnsField(value);
  if (dns.length) server.dns = dns;
  if (dnsDomains.length) server.dnsDomains = dnsDomains;
  return server;
}

/**
 * The text form of a WireGuard config (what every provider hands out and what a
 * `.conf` file contains). Both sections are required — an [Interface] alone is a
 * server config, not something we can dial.
 */
function isWireguardConf(text) {
  const t = String(text || '');
  return /^\s*\[interface\]/im.test(t) && /^\s*\[peer\]/im.test(t);
}

/**
 * Parse a WireGuard `.conf` into the field shape makeWireguardServer() takes.
 * Keys are case-insensitive; `#`/`;` comments and CRLF are tolerated. Only the
 * FIRST [Peer] is used — a multi-peer config is a router setup, not a client.
 * Throws naming the missing field, so the UI can say which one.
 */
function parseWireguardConf(text) {
  let section = '';
  const iface = {}, peer = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    if (!line) continue;
    const sec = line.match(/^\[(\w+)\]$/);
    if (sec) { section = sec[1].toLowerCase(); continue; }
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    if (section === 'interface') { if (!(key in iface)) iface[key] = val; }
    else if (section === 'peer') { if (!(key in peer)) peer[key] = val; }   // first peer wins
  }

  const privateKey = iface.privatekey || '';
  const publicKey = peer.publickey || '';
  const endpoint = peer.endpoint || '';
  if (!privateKey) throw new Error('WireGuard config: PrivateKey is missing');
  if (!publicKey) throw new Error('WireGuard config: PublicKey is missing');
  if (!endpoint) throw new Error('WireGuard config: Endpoint is missing');

  const [host] = splitHostPort(endpoint);
  return {
    name: host || 'WireGuard',
    endpoint,
    privateKey,
    publicKey,
    address: iface.address || '',
    // Absent AllowedIPs stays '' so buildWireguardOutbound applies its own
    // default (0.0.0.0/0, ::/0) instead of an empty — unroutable — list.
    allowedIPs: peer.allowedips || '',
    presharedKey: peer.presharedkey || '',
    mtu: iface.mtu || '',
    reserved: iface.reserved || '',
    // Kept verbatim: this fills a form field, and the form is what
    // makeWireguardServer() receives — it does the splitting.
    dns: iface.dns || ''
  };
}

/**
 * Parse a wireguard:// or wg:// share link. Tolerant of several variants:
 *   wireguard://<privkey>@host:port?publickey=..&address=..&allowedips=..&presharedkey=..&mtu=..&reserved=..#name
 */
function parseWireguard(link) {
  const scheme = link.startsWith('wireguard://') ? 'wireguard://' : 'wg://';
  const body = link.slice(scheme.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx === -1 ? '' : safeDecodeURIComponent(body.slice(hashIdx + 1));
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);

  const qIdx = main.indexOf('?');
  const beforeQ = qIdx === -1 ? main : main.slice(0, qIdx);
  const q = parseQuery(qIdx === -1 ? '' : main.slice(qIdx + 1));

  const atIdx = beforeQ.lastIndexOf('@');
  const privateKey = safeDecodeURIComponent(atIdx === -1 ? '' : beforeQ.slice(0, atIdx));
  const hostPort = atIdx === -1 ? beforeQ : beforeQ.slice(atIdx + 1);
  const [address, portStr] = splitHostPort(hostPort);
  const port = portOf(portStr, 51820);

  const outbound = buildWireguardOutbound({
    privateKey,
    publicKey: q.publickey || q.publicKey || q.peer || '',
    endpoint: joinHostPort(address, port),
    address: q.address || q.ip || '',
    // Left undefined when absent so buildWireguardOutbound keeps its own default
    // (0.0.0.0/0, ::/0) rather than seeing an explicit empty list.
    allowedIPs: q.allowedips || q.allowedIPs || undefined,
    presharedKey: q.presharedkey || q.presharedKey || q.psk || '',
    mtu: q.mtu,
    reserved: q.reserved
  });

  return withWgDns(mkServer(name || address, 'wireguard', address, port, link, outbound), q.dns || '');
}

/**
 * Create a WireGuard server record from a UI form (no share link).
 */
function makeWireguardServer(fields) {
  const [host, portStr] = splitHostPort(String(fields.endpoint || '').trim());
  const port = parseInt(portStr, 10) || parseInt(fields.port, 10) || 51820;
  // Rebuilt from its parts so an IPv6 host is bracketed however it was typed.
  const endpoint = host ? joinHostPort(host, port) : (fields.endpoint || `${host}:${port}`);
  const outbound = buildWireguardOutbound(Object.assign({}, fields, { endpoint }));
  const raw = 'wireguard://' + joinHostPort(host || '', port);
  return withWgDns(
    mkServer(fields.name || host || 'WireGuard', 'wireguard', host || '', port, raw, outbound),
    fields.dns
  );
}

/* ------------------------------- MASQUE ------------------------------- */
/**
 * MASQUE (Xray 26.9.30+, XTLS/Xray-core #6807 #6810): IP over HTTP/3, or over
 * HTTP/2 when the ALPN says h2 (serverFields.masqueHttpOf). The record is the
 * core's own outbound — `settings` { address, port, remoteDNS }, the stream
 * `network: 'masque'` over TLS with `masqueSettings` { host, path, user, pass,
 * headers, warp } — so the editor writes it field by field. A WARP account
 * (26.10.10+) is `warp` { privateKey, publicKey, address }: the device's
 * P-256 key, the endpoint's public key, the tunnel's addresses.
 *
 * There is no share link for it anywhere (four clients, four invented
 * `masque://`): a MASQUE server is shared as the Xray JSON it is
 * (buildShareLink), which jsonImport.js reads back as this very server.
 */

/**
 * A WARP key as the core takes it and a one-line text box keeps it: the
 * base64 of its DER. A PEM block — its BEGIN / END lines, perhaps flattened
 * onto one line by an input — and base64 broken over lines both become that.
 * null when it is neither.
 */
function warpKeyBase64(v) {
  const body = String(v == null ? '' : v).replace(/-----(BEGIN|END)[^-]*-----/g, '').replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
  return Buffer.from(body, 'base64').toString('base64');
}

/** The device key: a P-256 private key, PKCS#8 or SEC1 — the only ones the core reads. */
function isWarpPrivateKey(b64) {
  const der = Buffer.from(b64, 'base64');
  for (const type of ['pkcs8', 'sec1']) {
    try {
      const k = crypto.createPrivateKey({ key: der, format: 'der', type });
      return k.asymmetricKeyType === 'ec' && !!k.asymmetricKeyDetails && k.asymmetricKeyDetails.namedCurve === 'prime256v1';
    } catch { /* the other encoding */ }
  }
  return false;
}

/** The endpoint's key: any public key in PKIX (SPKI) form, as the core checks it. */
function isWarpPublicKey(b64) {
  try { crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' }); return true; } catch { return false; }
}

/**
 * WARP's tunnel addresses as the core takes them: at most one IPv4 and one
 * IPv6, a bare address made a /32 or /128. Throws naming what it refuses.
 */
function warpAddresses(list) {
  const out = [];
  let v4 = false, v6 = false;
  for (const a of [].concat(list || []).map((x) => String(x).trim()).filter(Boolean)) {
    const slash = a.indexOf('/');
    const host = slash === -1 ? a : a.slice(0, slash);
    const fam = isIP(host);
    const bits = slash === -1 ? (fam === 6 ? 128 : 32) : Number(a.slice(slash + 1));
    if (!fam || !Number.isInteger(bits) || bits < 0 || bits > (fam === 6 ? 128 : 32) || (slash !== -1 && !/^\d+$/.test(a.slice(slash + 1)))) {
      throw new Error(`warpAddress: "${a}" is not an IP address`);
    }
    if ((fam === 4 && v4) || (fam === 6 && v6)) throw new Error('warpAddress: at most one IPv4 and one IPv6 address');
    if (fam === 4) v4 = true; else v6 = true;
    out.push(`${host}/${bits}`);
  }
  return out;
}

/**
 * Bring a MASQUE record to the shape the core takes, or throw saying which
 * field it refuses — what the core itself would refuse the whole config for,
 * said at the save instead of at a connect (infra/conf MasqueConfig.Build):
 * a WARP account is all three of its fields or none, and no Basic user and
 * password beside it; a user name has no `:`; the path starts with `/`; the
 * headers are text, never Host or Capsule-Protocol (nor Authorization beside
 * a user and password); remoteDNS holds IPs. Never allowInsecure (a hard
 * error with MASQUE), never Mux, never sing-box — and the anti-DPI dialer
 * only where it does anything: a fragment cuts TCP (HTTP/2), noise goes
 * before UDP (HTTP/3).
 */
function checkMasque(server) {
  const ob = server.outbound;
  const st = ob.streamSettings;
  const ms = st.masqueSettings;
  const tls = st.tlsSettings || (st.tlsSettings = {});
  delete tls.allowInsecure;
  if (ob.mux && ob.mux.enabled) delete ob.mux;   // the core refuses the outbound with it
  if (server.engine === 'sing-box') delete server.engine;   // no MASQUE there (engineChoice runs it on Xray)
  if (SF.masqueHttpOf(tls) === 'h2') delete ob._noise; else delete ob._fragment;

  const warp = ms.warp;
  if (warp != null) {
    if (!isPlainObject(warp)) throw new Error('warp: not a WARP account');
    const missing = [['privateKey', 'warpPrivateKey'], ['publicKey', 'warpPublicKey'], ['address', 'warpAddress']]
      .filter(([k]) => !String(warp[k] == null ? '' : warp[k]).trim()).map(([, id]) => id);
    if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} empty: a WARP account needs its private key, the public key and its addresses together`);
    if (String(ms.user || '') || String(ms.pass || '')) throw new Error('masqueUser: a WARP account takes no user and password');
    const priv = warpKeyBase64(warp.privateKey);
    if (!priv || !isWarpPrivateKey(priv)) throw new Error('warpPrivateKey: not a P-256 private key (PEM or base64, PKCS#8 or SEC1)');
    const pub = warpKeyBase64(warp.publicKey);
    if (!pub || !isWarpPublicKey(pub)) throw new Error('warpPublicKey: not a public key (PEM or base64)');
    warp.privateKey = priv;
    warp.publicKey = pub;
    warp.address = warpAddresses(warp.address);
  }
  if (String(ms.user || '').includes(':')) throw new Error('masqueUser: a user name cannot contain ":"');
  if (ms.path != null && ms.path !== '' && !String(ms.path).startsWith('/')) throw new Error('masquePath: the path starts with /');
  if (ms.host != null && /[\s/?#@]/.test(String(ms.host))) throw new Error('masqueHost: a host name only (no scheme or path)');
  if (ms.headers != null) {
    if (!isPlainObject(ms.headers)) throw new Error('masqueHeaders: a JSON object of headers');
    for (const [k, v] of Object.entries(ms.headers)) {
      if (typeof v !== 'string') throw new Error(`masqueHeaders: the value of ${k} is not text`);
      const name = k.toLowerCase();
      if (name === 'host' || name === 'capsule-protocol') throw new Error(`masqueHeaders: ${k} is the core's own`);
      if (name === 'authorization' && (ms.user || ms.pass)) throw new Error('masqueHeaders: Authorization beside a user and password');
    }
  }
  const dns = ob.settings.remoteDNS;
  if (dns != null) {
    if (!Array.isArray(dns) || dns.some((ip) => !isIP(String(ip)))) throw new Error('remoteDNS: IP addresses only');
  }
  return server;
}

/**
 * A MASQUE server from an Xray outbound — a pasted share JSON (jsonImport.js):
 * the outbound as written, its tag aside, in the record's shape and checked
 * as an edit checks it. Throws, saying why, when the editor could not hold it.
 */
function masqueServer(outbound, name) {
  const ob = JSON.parse(JSON.stringify(outbound || {}));
  delete ob.tag;
  if (!isPlainObject(ob.settings)) ob.settings = {};
  if (!isPlainObject(ob.streamSettings)) ob.streamSettings = {};
  const address = String(ob.settings.address == null ? '' : ob.settings.address).trim();
  const port = parseInt(ob.settings.port, 10);
  if (!address) throw new Error('MASQUE: the server address is empty');
  if (!(port > 0 && port < 65536)) throw new Error('MASQUE: the port must be between 1 and 65535');
  const made = applyServerEdits(mkServer(name || joinHostPort(address, port), 'masque', address, port, '', ob), {});
  delete made._edited;
  made.raw = buildShareLink(made);
  return made;
}

/* --------------------------- a server from scratch --------------------------- */
/**
 * What a new server cannot be made without, by protocol (beside an address
 * and a port). MASQUE: nothing — its user and password are optional, and a
 * WARP account's three fields are all-or-none (checkMasque).
 */
const CREATE_NEEDS = { vless: ['uuid'], vmess: ['uuid'], trojan: ['password'], shadowsocks: ['password'], hysteria2: ['password'], tuic: ['uuid', 'password'], anytls: ['password'], wireguard: ['privateKey', 'publicKey'], masque: [] };

/**
 * A server made from the editor's fields alone (its "new server" form): the
 * protocol's bare outbound, then applyServerEdits with everything the form
 * holds — the very code an edit runs — and its own share link as `raw`.
 * Throws, saying what is missing, when the form cannot make one.
 */
function createServer(fields) {
  const f = Object.assign({}, fields || {});
  const proto = String(f.protocol || '').trim().toLowerCase();
  if (!SF.PROTOCOLS.includes(proto)) throw new Error('Unknown protocol: ' + (f.protocol || '—'));
  const address = String(f.address || '').trim();
  const port = parseInt(f.port, 10);
  if (!address) throw new Error('The server address is empty');
  if (!(port > 0 && port < 65536)) throw new Error('The port must be between 1 and 65535');
  for (const k of CREATE_NEEDS[proto] || []) if (!String(f[k] == null ? '' : f[k]).trim()) throw new Error(k + ' is empty');
  let server;
  if (proto === 'wireguard') {
    server = makeWireguardServer({
      name: f.name, privateKey: f.privateKey, publicKey: f.publicKey, endpoint: joinHostPort(address, port),
      address: f.localAddress, presharedKey: f.presharedKey, mtu: f.mtu, reserved: f.reserved, allowedIPs: f.allowedIPs, dns: f.dns
    });
  } else if (proto === 'socks' || proto === 'http') {
    server = makeProxyServer({ type: proto, name: f.name, address, port, username: f.username, password: f.password });
  } else if (proto === 'hysteria2') {
    server = mkServer(f.name, 'hysteria2', address, port, '', buildHysteria2Outbound({ address, port, auth: f.password, sni: f.sni }));
  } else if (proto === 'tuic' || proto === 'anytls') {
    // the bare outbound; applyServerEdits below writes every field into it and checks it (checkSingboxOnly)
    server = mkServer(f.name, proto, address, port, '', (proto === 'tuic' ? buildTuicOutbound : buildAnytlsOutbound)({ address, port }));
  } else if (proto === 'masque') {
    // the bare outbound; applyServerEdits below writes every field into it and checks it (checkMasque)
    server = mkServer(f.name, 'masque', address, port, '', {
      protocol: 'masque', settings: { address, port },
      streamSettings: { network: 'masque', security: 'tls', tlsSettings: {}, masqueSettings: {} }
    });
  } else {
    const user = proto === 'vless' ? { id: '', encryption: 'none', flow: '' }
      : proto === 'vmess' ? { id: '', alterId: 0, security: 'auto' } : null;
    const settings = user ? { vnext: [{ address, port, users: [user] }] }
      : { servers: [proto === 'shadowsocks' ? { address, port, method: f.method || SF.SS_METHODS[0], password: '', uot: true } : { address, port, password: '' }] };
    server = mkServer(f.name, proto, address, port, '', { protocol: proto, settings, streamSettings: { network: 'tcp', security: 'none' } });
  }
  const made = applyServerEdits(server, f);
  delete made._edited;   // nothing to keep apart from a provider's version: there is none
  made.raw = buildShareLink(made);
  return made;
}

/* ------------------------------ editing ------------------------------ */
/**
 * Apply edited fields to an existing server (mutates a clone, returns it).
 * Generic fields: name, address, port.
 * Credential/transport fields depend on protocol.
 */
function applyServerEdits(server, f) {
  // A JSON server's one source is its config: { name, jsonMode, json }, the
  // rest re-derived from it — or an Error saying why the config is refused.
  if (server && server.source === 'json') return applyJsonEdits(server, f);
  const before = editFields(server);
  // the table's path fields as the record has them, before anything below
  // rebuilds what holds them (serverFields.applyPathFields writes them back)
  const keptPaths = SF.readPathFields(server);
  const out = JSON.parse(JSON.stringify(server));
  if (f.name != null) out.name = String(f.name).trim() || out.name;
  const addr = f.address != null ? String(f.address).trim() : out.address;
  const port = f.port != null ? (parseInt(f.port, 10) || out.port) : out.port;
  out.address = addr;
  out.port = port;

  const ob = out.outbound;
  const proto = out.protocol;

  if (proto === 'vless' || proto === 'vmess') {
    const vnext = ob.settings && ob.settings.vnext && ob.settings.vnext[0];
    if (vnext) {
      vnext.address = addr;
      vnext.port = port;
      const u = vnext.users && vnext.users[0];
      if (u) {
        if (f.uuid) u.id = f.uuid.trim();
        if (proto === 'vless' && f.flow != null) u.flow = f.flow.trim();
      }
    }
    rebuildStream(ob, f);
  } else if (proto === 'trojan') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    if (srv) {
      srv.address = addr; srv.port = port;
      if (f.password) srv.password = f.password;
    }
    rebuildStream(ob, f);
  } else if (proto === 'shadowsocks') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    if (srv) {
      srv.address = addr; srv.port = port;
      if (f.password) srv.password = f.password;
      if (f.method) srv.method = f.method;
    }
    // Its transport, only when the user changed it: a SIP003 plugin typed in
    // becomes the stream it stands for (ssStream), else the Pro view's
    // transport and security fields rebuild it. The Simple view sends what it
    // showed, which changes nothing.
    const changed = (k) => f[k] != null && formText(k, f[k]) !== formText(k, before[k]);
    if (changed('plugin')) {
      ob.streamSettings = ssStream({ plugin: f.plugin }, addr);
    } else if (SS_STREAM_KEYS.some(changed)) {
      if (!ob.streamSettings) ob.streamSettings = { network: 'tcp' };
      rebuildStream(ob, f);
    }
  } else if (proto === 'hysteria2') {
    // Rebuilt from everything it had, the form's values over them: the obfs
    // password, the hopping ports, a pin or an ECH an empty field clears.
    const h = hy2Values(ob);
    const pick = (k, cur) => (f[k] != null ? String(f[k]).trim() : cur);
    const rebuilt = buildHysteria2Outbound(Object.assign({}, h, {
      address: addr, port,
      auth: f.password ? f.password : h.auth,
      sni: pick('sni', h.sni),
      insecure: f.allowInsecure != null ? (f.allowInsecure ? '1' : '') : h.insecure,
      ech: pick('ech', h.ech), pcs: pick('pcs', h.pcs), vcn: pick('vcn', h.vcn),
      'obfs-password': pick('obfsPassword', h['obfs-password']),
      obfs: '', mport: pick('mport', h.mport),
      hopInterval: pick('hopInterval', h.hopInterval), up: pick('up', h.up), down: pick('down', h.down)
    }));
    // Masks and QUIC knobs the form does not model stay as they were.
    const fmWas = (ob.streamSettings && ob.streamSettings.finalmask) || {};
    const keep = (Array.isArray(fmWas.udp) ? fmWas.udp : []).filter(m => !m || (m.type !== 'salamander' && m.type !== 'udphop'));
    if (keep.length || (fmWas.quicParams && Object.keys(fmWas.quicParams).length)) {
      const fm = rebuilt.streamSettings.finalmask || (rebuilt.streamSettings.finalmask = {});
      if (keep.length) fm.udp = [...keep, ...(fm.udp || [])];
      if (fmWas.quicParams) {
        // the bandwidth is the form's now (brutalUp / brutalDown): what it cleared stays cleared
        const qpWas = Object.assign({}, fmWas.quicParams);
        if (f.up != null) delete qpWas.brutalUp;
        if (f.down != null) delete qpWas.brutalDown;
        fm.quicParams = Object.assign(qpWas, fm.quicParams);
        if (!Object.keys(fm.quicParams).length) delete fm.quicParams;
        if (!Object.keys(fm).length) delete rebuilt.streamSettings.finalmask;
      }
    }
    ob.settings = rebuilt.settings;
    ob.streamSettings = Object.assign({}, ob.streamSettings, rebuilt.streamSettings);
    if (!rebuilt.streamSettings.finalmask) delete ob.streamSettings.finalmask;
  } else if (proto === 'tuic' || proto === 'anytls') {
    // Rebuilt from everything it had, the form's values over them (as
    // Hysteria2): an empty password keeps the one it had (as Trojan's), an
    // empty SNI, ALPN, ECH or pin clears it. TUIC's congestion control, UDP
    // relay mode, 0-RTT, heartbeat and "no SNI" are the table's path fields,
    // written after this (serverFields.applyPathFields).
    const v = singboxOnlyValues(ob);
    const pick = (k, cur) => (f[k] != null ? String(f[k]).trim() : cur);
    const rebuilt = (proto === 'tuic' ? buildTuicOutbound : buildAnytlsOutbound)(Object.assign({}, v, {
      address: addr, port,
      uuid: f.uuid ? String(f.uuid).trim() : v.uuid,
      password: f.password ? String(f.password) : v.password,
      sni: pick('sni', v.sni),
      insecure: f.allowInsecure != null ? (f.allowInsecure ? '1' : '') : v.insecure,
      alpn: pick('alpn', v.alpn), fp: pick('fp', v.fp),
      ech: pick('ech', v.ech), pcs: pick('pcs', v.pcs), vcn: pick('vcn', v.vcn)
    }));
    ob.settings = rebuilt.settings;
    ob.streamSettings = rebuilt.streamSettings;
  } else if (proto === 'masque') {
    // The core's flat settings and its own stream, always MASQUE over TLS
    // (`method` is the core's other spelling of the network, and wins over
    // it). The form's TLS basics are written where it sent them, an empty
    // one clearing its key; the rest are the table's path fields (below).
    ob.settings = Object.assign({}, ob.settings, { address: addr, port });
    const st = ob.streamSettings = Object.assign({}, ob.streamSettings, { network: 'masque', security: 'tls' });
    delete st.method;
    delete st.realitySettings;
    if (!isPlainObject(st.masqueSettings)) st.masqueSettings = {};
    const tls = st.tlsSettings = Object.assign({}, st.tlsSettings);
    const put = (key, v) => { if (v == null) return; if (v) tls[key] = v; else delete tls[key]; };
    const text = (k) => (f[k] == null ? null : String(f[k]).trim());
    put('serverName', text('sni'));
    put('fingerprint', text('fp'));
    put('echConfigList', text('ech'));
    put('pinnedPeerCertSha256', f.pcs == null ? null : pinList(f.pcs));
    put('verifyPeerCertByName', f.vcn == null ? null : String(f.vcn).split(',').map(x => x.trim()).filter(Boolean).join(','));
    if (f.echOutbound != null) {
      const eo = echOutboundOf(f.echOutbound);
      if (eo) tls.echOutbound = eo; else delete tls.echOutbound;
    }
    // HTTP/2 is ALPN h2; HTTP/3 is the core's default, no ALPN at all — an
    // ALPN that already says the version asked for is left as it is
    const http = (text('masqueHttp') || '').toLowerCase();
    if (http && http !== SF.masqueHttpOf(tls)) {
      if (http === 'h2') tls.alpn = ['h2']; else delete tls.alpn;
    }
    if (f.finalMask != null) {
      const fm = String(f.finalMask).trim() ? parseFinalMask(f.finalMask) : null;
      if (fm && Object.keys(fm).length) st.finalmask = fm; else delete st.finalmask;
    }
  } else if (proto === 'socks' || proto === 'http') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    if (srv) {
      srv.address = addr; srv.port = port;
      if (f.username != null || f.password != null) {
        const u = (f.username || '').trim();
        const p = (f.password || '').trim();
        if (u || p) srv.users = [{ user: u, pass: p }];
        else delete srv.users;
      }
    }
  } else if (proto === 'wireguard') {
    const st = ob.settings;
    const peer = st && st.peers && st.peers[0];
    if (peer) {
      peer.endpoint = joinHostPort(addr, port);
      if (f.publicKey) peer.publicKey = f.publicKey.trim();
      if (f.presharedKey != null) {
        if (f.presharedKey.trim()) peer.preSharedKey = f.presharedKey.trim();
        else delete peer.preSharedKey;
      }
      if (f.allowedIPs != null) {
        const a = splitCommas(f.allowedIPs);
        peer.allowedIPs = a.length ? a : ['0.0.0.0/0', '::/0'];
      }
    }
    if (f.privateKey) st.secretKey = f.privateKey.trim();
    // The endpoint host (f.address) and the interface address (f.localAddress)
    // are different things; one key for both is what wrote "10.66.10.42/32"
    // into peer.endpoint and broke every edited WireGuard server.
    if (f.localAddress) st.address = normalizeWgAddresses(splitCommas(f.localAddress));
    if (f.dns != null) {
      const { dns, dnsDomains } = splitDnsField(f.dns);
      if (dns.length) out.dns = dns; else delete out.dns;
      if (dnsDomains.length) out.dnsDomains = dnsDomains; else delete out.dnsDomains;
    }
    if (f.mtu) st.mtu = parseInt(f.mtu, 10) || st.mtu;
    if (f.reserved != null) {
      const r = splitCommas(f.reserved).map(n => parseInt(n, 10) || 0);
      if (r.length) st.reserved = r; else delete st.reserved;
    }
  }

  // TLS fragmentation (packets,length,interval). Empty clears it.
  if (f.fragment != null) {
    const fr = String(f.fragment).trim();
    if (fr) ob._fragment = fr; else delete ob._fragment;
  }
  // Anti-DPI noise / fake ClientHello injection. Empty clears it.
  if (f.noise != null) {
    const nz = String(f.noise).trim();
    if (nz) ob._noise = nz; else delete ob._noise;
  }
  // Per-config core selection. 'xray' (default) or empty clears it.
  if (f.engine != null) {
    const eng = String(f.engine).trim();
    if (eng && eng !== 'xray') out.engine = eng; else delete out.engine;
  }
  // The certificate pin learnt on first use (certPin.js). The form only shows
  // it; clearing it makes the next connect read the certificate again.
  if (f.clearCertPin) { delete out.certPin; delete out.certPinAt; }

  // Everything else the editor has a field for (serverFields.js path fields:
  // VLESS flow and Encryption, the transports' and TLS's finer knobs, sockopt,
  // Mux for this server …): the form's value where it changed one, else the
  // record's own from before the rebuild above; one that no longer applies to
  // the protocol / transport / security the server has now is left out.
  SF.applyPathFields(out, f, keptPaths);
  // what the core would refuse a MASQUE server for, said now — or put right
  // (a WARP key's PEM made one line, anti-DPI for the HTTP version it has)
  if (proto === 'masque') checkMasque(out);
  // and what sing-box would refuse a TUIC / AnyTLS one for (a uuid, a heartbeat)
  if (SINGBOX_ONLY_PROTOCOLS.includes(proto)) checkSingboxOnly(out);

  // Which fields the user edited, kept on the record (a union over every
  // edit). The form re-sends every field on every save, so a field counts
  // only when the value SUBMITTED differs from what the form SHOWED for it
  // (compared the way the form shows it) AND the saved record changed for it.
  // Either alone is not an edit: a rebuild's normalisation changes the record
  // without the user touching the field (an httpupgrade stored with no path
  // becomes `/`), and an input the edit ignores changes nothing. A
  // subscription refresh carries exactly these over the provider's new
  // version of the server (subscription.js) — an edit is known when it is
  // made, never guessed from how a link parses.
  const after = editFields(out);
  const changed = Object.keys(after).filter(k => !DERIVED_FIELDS.includes(k) && f[k] != null &&
    formText(k, f[k]) !== formText(k, before[k]) && fieldText(before[k]) !== fieldText(after[k]));
  if (changed.length) {
    // A field saved back to what the server's own link gives is released:
    // it is the provider's again, and follows the provider's next change.
    // Not against the `wireguard://host:port` a .conf import keeps: it has no
    // keys and no DNS, says nothing about the server, and a cleared field would
    // "match" it (the same guard as subscription.js linkOf).
    let link = null;
    try {
      const said = parseLink(out.raw);
      const set = said && said.outbound && said.outbound.settings;
      if (!(said.protocol === 'wireguard' && !(set && set.secretKey))) link = editFields(said);
    } catch { link = null; }
    const released = (k) => !!link && k in link && fieldText(link[k]) === fieldText(after[k]);
    const edited = [...new Set([...(Array.isArray(server._edited) ? server._edited : []), ...changed])]
      .filter(k => !(changed.includes(k) && released(k)))
      .sort();
    if (edited.length) out._edited = edited; else delete out._edited;
  }

  return out;
}

/** What a Shadowsocks stream is rebuilt from, when one of them changed (applyServerEdits). */
const SS_STREAM_KEYS = ['network', 'security', 'sni', 'host', 'path', 'fp', 'pbk', 'sid', 'alpn', 'allowInsecure',
  'ech', 'echOutbound', 'pcs', 'vcn', 'pqv', 'headerType', 'grpcMode', 'xhttpMode', 'kcpHeader', 'kcpSeed', 'spx', 'cipherSuites', 'finalMask'];

/** Fields of the view that follow another one (serviceName is the path) or have no input (alpn). */
const DERIVED_FIELDS = ['serviceName', 'alpn'];
function fieldText(v) {
  if (v == null || v === '') return '';
  return typeof v === 'string' ? v.trim() : JSON.stringify(v);
}

/**
 * A value as the edit form shows and submits it: lists after splitCommas,
 * text trimmed, a checkbox as a boolean, and the defaults the form puts in an
 * empty field (engine `xray`, fingerprint `chrome`).
 */
const LIST_FIELDS = ['allowedIPs', 'localAddress', 'reserved', 'dns'];
function formText(k, v) {
  if (k === 'allowInsecure') return String(!!v);
  if (LIST_FIELDS.includes(k)) return splitCommas(v).join(',');
  const s = String(v == null ? '' : v).trim();
  if (k === 'engine') return s || 'xray';
  if (k === 'fp') return s || 'chrome';
  return s;
}

/**
 * A record's fields as the edit form shows and writes them (serverEditor.js
 * readServerFields / #editSave), in applyServerEdits' own names — so a
 * value read here can be handed straight back to it.
 */
function editFields(s) {
  if (s && s.source === 'json') return jsonEditFields(s);
  const ob = (s && s.outbound) || {};
  const set = ob.settings || {};
  const srv = (set.servers && set.servers[0]) || {};
  const proto = s.protocol || ob.protocol;
  const st = ob.streamSettings || {};
  const v = {
    name: s.name, address: s.address, port: s.port,
    engine: s.engine || '', fragment: ob._fragment || '', noise: ob._noise || ''
  };
  if (proto === 'vless' || proto === 'vmess') {
    const u = set.vnext && set.vnext[0] && set.vnext[0].users && set.vnext[0].users[0];
    v.uuid = u ? u.id : '';
  } else if (proto === 'trojan' || proto === 'shadowsocks') {
    v.password = srv.password || '';
  } else if (proto === 'socks' || proto === 'http') {
    const u = srv.users && srv.users[0];
    v.username = u ? u.user || '' : '';
    v.password = u ? u.pass || '' : '';
  } else if (proto === 'wireguard') {
    const peer = (set.peers && set.peers[0]) || {};
    Object.assign(v, {
      privateKey: set.secretKey || '', publicKey: peer.publicKey || '', presharedKey: peer.preSharedKey || '',
      localAddress: [].concat(set.address || []).join(','), mtu: set.mtu ? String(set.mtu) : '',
      reserved: [].concat(set.reserved || []).join(','), allowedIPs: [].concat(peer.allowedIPs || []).join(','),
      dns: [...asList(s.dns), ...asList(s.dnsDomains)].join(',')
    });
  }
  if (proto === 'hysteria2') {
    const h = hy2Values(ob);
    Object.assign(v, {
      password: h.auth, sni: h.sni, allowInsecure: isTrue(h.insecure), ech: h.ech, pcs: h.pcs, vcn: h.vcn,
      alpn: h.alpn, obfsPassword: h['obfs-password'], mport: h.mport
    });
  }
  if (SINGBOX_ONLY_PROTOCOLS.includes(proto)) {
    // TUIC's congestion control, relay mode, 0-RTT, heartbeat and "no SNI" are path fields (below)
    const sv = singboxOnlyValues(ob);
    Object.assign(v, { password: sv.password, sni: sv.sni, allowInsecure: isTrue(sv.insecure), alpn: sv.alpn, ech: sv.ech, pcs: sv.pcs, vcn: sv.vcn });
    if (proto === 'tuic') v.uuid = sv.uuid;
    if (proto === 'anytls') v.fp = sv.fp;
  }
  if (proto === 'masque') {
    // its HTTP version (masqueHttp) is read below with the other special fields
    const ts = st.tlsSettings || {};
    Object.assign(v, {
      sni: ts.serverName || '', fp: ts.fingerprint || '', ech: ts.echConfigList || '', pcs: ts.pinnedPeerCertSha256 || '',
      vcn: ts.verifyPeerCertByName || '', finalMask: st.finalmask ? JSON.stringify(st.finalmask) : '',
      echOutbound: echOutboundText(ts.echOutbound)
    });
  }
  if (proto === 'vless' || proto === 'vmess' || proto === 'trojan' || proto === 'shadowsocks') {
    const tls = st.tlsSettings || st.realitySettings || {};
    const rs = st.realitySettings || {};
    const ts = st.tlsSettings || {};
    let path = '', host = '';
    if (st.wsSettings) { path = st.wsSettings.path; host = st.wsSettings.headers && st.wsSettings.headers.Host; }
    else if (st.grpcSettings) { path = st.grpcSettings.serviceName; host = st.grpcSettings.authority; }
    else if (st.httpSettings) { path = st.httpSettings.path; host = [].concat(st.httpSettings.host || []).join(','); }
    else if (st.xhttpSettings) { path = st.xhttpSettings.path; host = st.xhttpSettings.host; }
    else if (st.httpupgradeSettings) { path = st.httpupgradeSettings.path; host = st.httpupgradeSettings.host; }
    else if (st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.request) {
      const rq = st.tcpSettings.header.request;
      path = [].concat(rq.path || [])[0];
      host = [].concat((rq.headers && rq.headers.Host) || [])[0];
    }
    Object.assign(v, {
      network: st.network === 'raw' ? 'tcp' : (st.network || 'tcp'), security: st.security || 'none',
      sni: tls.serverName || '', fp: tls.fingerprint || '', pbk: rs.publicKey || '', sid: rs.shortId || '',
      allowInsecure: !!(st.tlsSettings && st.tlsSettings.allowInsecure),
      alpn: st.tlsSettings && st.tlsSettings.alpn ? [].concat(st.tlsSettings.alpn).join(',') : '',
      path: path || '', serviceName: path || '', host: host || '',
      cipherSuites: (st.tlsSettings && st.tlsSettings.cipherSuites) || '',
      finalMask: st.finalmask ? JSON.stringify(st.finalmask) : '',
      ech: ts.echConfigList || '', pcs: ts.pinnedPeerCertSha256 || '', vcn: ts.verifyPeerCertByName || '',
      echOutbound: echOutboundText(ts.echOutbound),
      pqv: rs.mldsa65Verify || ''
    });
  }
  // what else the stream is built from (TCP's header, the modes, mKCP, spiderX),
  // Hysteria2's hop interval and bandwidth, a Shadowsocks plugin — read as the window reads them
  Object.assign(v, SF.specialsOf(s));
  // every other field the editor has (serverFields.js), where it applies
  const ctx = SF.contextOf(s);
  for (const fld of SF.PATH_FIELDS) {
    if (SF.fieldApplies(fld, ctx)) v[fld.id] = SF.toForm(fld, SF.getPath(s, fld.path));
  }
  return v;
}

/**
 * A hysteria outbound's values in buildHysteria2Outbound's terms — so an edit
 * rebuilds it from everything it had, with only what the form changed changed.
 */
function hy2Values(ob) {
  const st = (ob && ob.streamSettings) || {};
  const tls = st.tlsSettings || {};
  const set = (ob && ob.settings) || {};
  const fm = st.finalmask || {};
  const masks = Array.isArray(fm.udp) ? fm.udp : [];
  const sal = masks.find(m => m && m.type === 'salamander');
  const hop = masks.find(m => m && m.type === 'udphop');
  const qp = fm.quicParams || {};
  return {
    address: set.address || '', port: set.port,
    auth: (st.hysteriaSettings && st.hysteriaSettings.auth) || '',
    sni: tls.serverName || '', insecure: tls.allowInsecure ? '1' : '',
    alpn: Array.isArray(tls.alpn) ? tls.alpn.join(',') : (tls.alpn || ''),
    ech: tls.echConfigList || '', pcs: tls.pinnedPeerCertSha256 || '', vcn: tls.verifyPeerCertByName || '',
    echOutbound: echOutboundText(tls.echOutbound),
    obfs: sal ? 'salamander' : '', 'obfs-password': (sal && sal.settings && sal.settings.password) || '',
    mport: hop && hop.settings ? String(hop.settings.remotePorts || '') : '',
    hopInterval: hop && hop.settings && hop.settings.interval != null ? String(hop.settings.interval) : '',
    up: qp.brutalUp || '', down: qp.brutalDown || ''
  };
}

/** Rebuild streamSettings (transport/security) from edit fields, when supplied. */
function rebuildStream(ob, f) {
  if (!ob.streamSettings) return;
  const cur = ob.streamSettings;
  // Only rebuild if the user touched transport/security fields.
  const touched = ['network', 'security', 'sni', 'path', 'host', 'allowInsecure', 'fp', 'pbk', 'sid', 'serviceName', 'alpn', 'cipherSuites', 'finalMask',
    'ech', 'echOutbound', 'pcs', 'vcn', 'pqv', 'headerType', 'grpcMode', 'xhttpMode', 'kcpHeader', 'kcpSeed', 'spx']
    .some(k => f[k] != null && f[k] !== '');
  if (!touched) return;

  // Fields the edit form doesn't expose but must survive a rebuild (otherwise
  // editing anything would silently break the config): reality spiderX, xhttp
  // mode, kcp seed/headerType, grpc multiMode.
  const rs = cur.realitySettings || {};
  const ts = cur.tlsSettings || {};
  const xs = cur.xhttpSettings || {};
  const ks = cur.kcpSettings || {};
  const gs = cur.grpcSettings || {};

  // TCP's HTTP header (obfuscation): the form re-sends every field on every
  // save, so a rename alone used to rebuild the stream without it — and a
  // working config stopped connecting. It stays while the server stays on TCP.
  const net = String(f.network || cur.network || 'tcp').toLowerCase();
  const isTcp = (n) => n === 'tcp' || n === 'raw';
  // (the Pro view can turn it off: header type `none`)
  const th = f.headerType !== 'none' && isTcp(String(cur.network || 'tcp').toLowerCase()) && isTcp(net) &&
    cur.tcpSettings && cur.tcpSettings.header && cur.tcpSettings.header.type === 'http'
    ? cur.tcpSettings.header : null;
  const pick = (k, was) => (f[k] != null ? String(f[k]).trim() : was);
  // gRPC's gun / multi and XHTTP's mode: the Pro view's, else what the record had
  const mode = net === 'grpc'
    ? (f.grpcMode != null ? (f.grpcMode === 'multi' ? 'multi' : '') : (gs.multiMode ? 'multi' : ''))
    : net === 'xhttp' && f.xhttpMode ? String(f.xhttpMode).trim()
      : (xs.mode || (gs.multiMode ? 'multi' : ''));
  const tcpHeader = f.headerType != null ? (f.headerType === 'http' ? 'http' : '') : (th ? 'http' : '');

  const q = {
    type: f.network || cur.network || 'tcp',
    security: f.security || cur.security || 'none',
    sni: f.sni,
    path: f.path,
    // gRPC's Host field is its :authority (below) — never the SNI's fallback,
    // which an empty SNI would otherwise take it as (a fronted server renamed
    // with its SNI rewritten to the real host)
    host: String(f.network || cur.network || '').toLowerCase() === 'grpc' ? '' : f.host,
    serviceName: f.serviceName,
    fp: f.fp,
    pbk: f.pbk,
    sid: f.sid,
    alpn: f.alpn,
    allowInsecure: f.allowInsecure ? '1' : '0',
    // what the Simple view has no field for: the Pro view's value, else the record's
    spx: pick('spx', rs.spiderX || ''),
    mode,
    seed: pick('kcpSeed', ks.seed || ''),
    // each transport's own header type: kcp's never lands on tcp, nor the reverse
    headerType: (net === 'kcp' || net === 'mkcp') ? pick('kcpHeader', (ks.header && ks.header.type) || '') : tcpHeader,
    // patterniha: cipherSuites (tls) + finalMask (stream). Edited value wins,
    // else keep whatever the config already had.
    cipherSuites: f.cipherSuites != null ? f.cipherSuites : ((cur.tlsSettings && cur.tlsSettings.cipherSuites) || ''),
    finalMask: f.finalMask != null ? f.finalMask : (cur.finalmask ? JSON.stringify(cur.finalmask) : ''),
    // newer TLS / REALITY knobs: the form's value, else what the record had
    ech: f.ech != null ? f.ech : (ts.echConfigList || ''),
    echOutbound: f.echOutbound != null ? f.echOutbound : echOutboundText(ts.echOutbound),
    pcs: f.pcs != null ? f.pcs : (ts.pinnedPeerCertSha256 || ''),
    vcn: f.vcn != null ? f.vcn : (ts.verifyPeerCertByName || ''),
    pqv: f.pqv != null ? f.pqv : (rs.mldsa65Verify || ''),
    // gRPC's :authority is what the form's Host field shows for it
    authority: net === 'grpc' ? (f.host != null ? f.host : (gs.authority || '')) : '',
    mtu: ks.mtu
  };
  const rebuilt = buildStreamSettings(q);

  // Carry over any transport `extra`/advanced sub-keys the builder doesn't model
  // (e.g. xhttp scMaxEachPostBytes / uplink method / padding) so they persist.
  if (rebuilt.xhttpSettings && xs.extra) rebuilt.xhttpSettings.extra = xs.extra;

  // The header as it was (a hand-made one carries more than path and Host),
  // with only what the form changed applied to it.
  if (th && rebuilt.tcpSettings) {
    const header = JSON.parse(JSON.stringify(th));
    const req = header.request || (header.request = {});
    const curPath = [].concat(req.path || [])[0] || '';
    const curHost = [].concat((req.headers && req.headers.Host) || [])[0] || '';
    if (f.path != null && f.path !== curPath) req.path = [f.path || '/'];
    if (f.host != null && f.host !== curHost) {
      req.headers = req.headers || {};
      if (f.host) req.headers.Host = [f.host]; else delete req.headers.Host;
    }
    rebuilt.tcpSettings = Object.assign({}, cur.tcpSettings, { header });
  }
  // The socket options are no transport's and no handshake's: they stay
  // (a rebuild used to drop them, and every edit with them)
  if (cur.sockopt) rebuilt.sockopt = cur.sockopt;

  ob.streamSettings = rebuilt;
}

/* ------------------------------ helpers ------------------------------ */

/**
 * A link refused by name, with what the window needs to say it in the user's
 * language (plan 06 I7): parseMany carries `key` and `vars` beside the
 * English `error` — an i18n key (i18n.js) and what fills its `{…}`.
 */
function linkError(message, key, vars) {
  return Object.assign(new Error(message), { key, vars: vars || {} });
}

/**
 * The port a link names — its leading digits, as parseInt reads "2053/" —
 * else `def`. Past 65535 (or too long to be a number) the link is refused,
 * naming the port: written as it was, the core refused the whole config at
 * load — every server of a group, a pool or a profile with it — over one line
 * of a subscription (plan 06 I7; Android's LinkParser.portOf, word for word).
 */
function portOf(s, def) {
  const m = /^\s*(\d+)/.exec(String(s == null ? '' : s));
  if (!m) return def;
  const n = m[1].replace(/^0+/, '') || '0';
  if (n.length > 5 || parseInt(n, 10) > 65535) throw linkError(`port ${m[1]} is out of range (1–65535)`, 'imp.badPort', { port: m[1] });
  const v = parseInt(n, 10);
  return v > 0 ? v : def;
}

function splitHostPort(hp) {
  // supports [ipv6]:port and host:port
  if (hp.startsWith('[')) {
    const close = hp.indexOf(']');
    const host = hp.slice(1, close);
    const port = hp.slice(close + 2);
    return [host, port];
  }
  const idx = hp.lastIndexOf(':');
  if (idx === -1) return [hp, ''];
  return [hp.slice(0, idx), hp.slice(idx + 1)];
}

/**
 * The inverse: host and port joined for a link or an endpoint, an IPv6 address
 * in brackets. `2606:…:c001:2408` is not an endpoint any core (or any other
 * client reading our share link) can split.
 */
function joinHostPort(host, port) {
  const h = String(host == null ? '' : host);
  return (isIP(h) === 6 ? `[${h}]` : h) + ':' + port;
}

function mkServer(name, protocol, address, port, raw, outbound) {
  return {
    id: uid(),
    name: name || `${protocol}-${address}`,
    protocol,
    address,
    port,
    raw,
    outbound
  };
}

/** A URI scheme at the start of a line, and the ones we can import. */
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;
const SCHEME_LINE = /^[a-z][a-z0-9+.-]*:\/\//im;
const SUPPORTED = /^(vless|vmess|trojan|ss|socks|socks5|wireguard|wg|hysteria2|hy2|tuic|anytls):\/\//i;

/**
 * Parse a single share link into a server object. Throws on failure.
 */
function parseLink(link) {
  let l = String(link).trim();
  // A scheme is case-insensitive (RFC 3986): `VLESS://` is a vless link. The
  // parsers below slice by the lower-case spelling.
  const sm = l.match(SCHEME);
  if (sm) l = sm[1].toLowerCase() + l.slice(sm[1].length);
  if (l.startsWith('vless://')) return parseVless(l);
  if (l.startsWith('vmess://')) return parseVmess(l);
  if (l.startsWith('trojan://')) return parseTrojan(l);
  if (l.startsWith('ss://')) return parseShadowsocks(l);
  if (l.startsWith('socks://') || l.startsWith('socks5://')) return parseSocks(l);
  if (l.startsWith('wireguard://') || l.startsWith('wg://')) return parseWireguard(l);
  if (l.startsWith('hysteria2://') || l.startsWith('hy2://')) return parseHysteria2(l);
  if (l.startsWith('tuic://')) return parseTuic(l);
  if (l.startsWith('anytls://')) return parseAnytls(l);
  // case-insensitive to match HTTP_PROXY_LINK's /i (and parseMany's line filter),
  // so an uppercase scheme imports instead of being reported as an error
  if (/^http:\/\//i.test(l) && isHttpProxyLink(l)) return parseHttpProxy(l);
  throw new Error('Unsupported or invalid link: ' + l.slice(0, 12) + '...');
}

/* ------------------ what a link carries that is not read ------------------ */

/**
 * The query keys each kind of link is read for — every key the parsers above
 * look at. Anything else in a link was dropped without a word: `pcn`, one
 * panel's name for vcn, sat in Fastly-fronted links until v1.35.2 while their
 * certificate was checked against the SNI, and the servers never connected.
 * unreadLinkKeys names such keys so the import says so (main.js, service.js,
 * a subscription's refresh) and the next one is found by its log line. VLESS,
 * Trojan, Hysteria2, TUIC and AnyTLS — the kinds whose settings travel as
 * query keys; a vmess link is JSON, Shadowsocks, WireGuard and the proxies
 * carry little. (TUIC's and AnyTLS's `fp`: AnyTLS reads it; TUIC is QUIC,
 * where a fingerprint means nothing — read and left, as for Hysteria2.)
 */
const TLS_LINK_KEYS = ['sni', 'serverName', 'fp', 'fingerprint', 'alpn', 'allowInsecure', 'insecure', 'allow_insecure',
  'ech', 'echConfigList', 'echOutbound', 'pcs', 'pinnedPeerCertSha256', 'pinSHA256', 'vcn', 'verifyPeerCertByName', 'pcn'];
const STREAM_LINK_KEYS = [...TLS_LINK_KEYS, 'type', 'network', 'security', 'path', 'host', 'serviceName', 'mode', 'authority',
  'headerType', 'seed', 'mtu', 'extra', 'cs', 'cipherSuites', 'pbk', 'sid', 'spx', 'pqv', 'mldsa65Verify', 'fm', 'finalMask',
  'fragment', 'noise', 'engine',
  // PattNG's (linkSocketKeys): read since v1.49.0, named by this list's log line before
  'dialMode', 'tut', 'cp', 'esr'];
const LINK_KEYS = {
  vless: new Set([...STREAM_LINK_KEYS, 'encryption', 'flow']),
  trojan: new Set(STREAM_LINK_KEYS),
  hysteria2: new Set([...TLS_LINK_KEYS, 'auth', 'peer', 'obfs', 'obfs-password', 'obfsPassword', 'mport', 'ports',
    'hopInterval', 'hop_interval', 'up', 'down', 'upmbps', 'downmbps', 'engine']),
  // `engine`: always sing-box for these two (engineChoice), whatever a link says
  tuic: new Set([...TLS_LINK_KEYS, 'congestion_control', 'udp_relay_mode', 'reduce_rtt', 'zero_rtt_handshake', 'heartbeat',
    'disable_sni', 'engine']),
  anytls: new Set([...TLS_LINK_KEYS, 'engine'])
};
/** Written by other clients, needed by none: VLESS's UDP is xudp anyway; a remark is the name after `#`. */
const HARMLESS_LINK_KEYS = new Set(['packetEncoding', 'remarks', 'remark']);

/** A link's query keys this app does not read — [] for a kind it does not list, or a link with none. */
function unreadLinkKeys(link) {
  const l = String(link || '').trim();
  const m = SCHEME.exec(l);
  if (!m) return [];
  const scheme = m[1].toLowerCase() === 'hy2' ? 'hysteria2' : m[1].toLowerCase();
  const known = LINK_KEYS[scheme];
  if (!known) return [];
  const body = l.slice(m[0].length);
  const hash = body.indexOf('#');
  const main = hash === -1 ? body : body.slice(0, hash);
  const qi = main.indexOf('?');
  if (qi === -1) return [];
  return Object.keys(parseQuery(main.slice(qi + 1))).filter((k) => k && !known.has(k) && !HARMLESS_LINK_KEYS.has(k));
}

/** `{ key: how many links }` as one line for a log: «pcn ×12, foo ×1». */
function unreadText(unread) {
  return Object.entries(unread || {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k} ×${n}`).join(', ');
}

/**
 * Parse multiple links / a subscription blob. Accepts:
 *  - newline separated links
 *  - a base64 blob whose decoded body is newline separated links (subscription)
 * Returns { servers: [...], errors: [...] }
 */
function parseMany(text) {
  let body = String(text || '').trim();

  // JSON — one Xray config, an array of them (a JSON subscription), the same
  // base64-encoded, or a sing-box config — is read whole (jsonImport.js);
  // Clash YAML is refused by name. Anything else: null, and on to the links.
  const j = importJson(body);
  if (j) return j;

  // A pasted .conf is ONE config spanning many lines — handle it before the
  // per-line loop, which would otherwise see [Interface] and skip everything.
  if (isWireguardConf(body)) {
    try { return { servers: [makeWireguardServer(parseWireguardConf(body))], errors: [] }; }
    catch (e) { return { servers: [], errors: [{ line: '[Interface]…', error: e.message }] }; }
  }

  // If it has no link at all but decodes to links, treat as subscription
  // base64 — links of any scheme, so a subscription of nothing we can import
  // is still read far enough to say so.
  if (!SCHEME_LINE.test(body)) {
    const decoded = b64decode(body);
    if (SCHEME_LINE.test(decoded)) body = decoded;
  }

  const lines = body.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const servers = [];
  const errors = [];
  const unread = {};   // a key this app does not read → in how many of the links (unreadLinkKeys)
  for (const line of lines) {
    if (SUPPORTED.test(line) || isHttpProxyLink(line)) {
      try {
        servers.push(parseLink(line));
        for (const k of unreadLinkKeys(line)) unread[k] = (unread[k] || 0) + 1;
      } catch (e) {
        // a refusal by name (linkError) carries its i18n key: the window says it in the user's language
        errors.push(Object.assign({ line, error: e.message }, e && e.key ? { key: e.key, vars: e.vars || {} } : {}));
      }
      continue;
    }
    // juicity / naive / ssr / … are proxy links we cannot import: say so,
    // rather than a subscription that seems to have fewer servers. http(s)
    // lines are not links (a channel URL, a subscription URL) and comments
    // have no scheme; both stay skipped.
    const m = line.match(SCHEME);
    if (m && !/^https?$/i.test(m[1])) errors.push({ line, error: 'unsupported protocol: ' + m[1].toLowerCase() });
  }
  return { servers, errors, unread };
}

/* ===================== build share link (export) ===================== */
const enc = (v) => encodeURIComponent(String(v));

// streamSettings -> flat query params (inverse of buildStreamSettings), so a
// copied/QR'd link carries EVERY setting (incl. patterniha finalMask/cipherSuites).
function streamToQuery(st) {
  const q = {};
  if (!st) return q;
  const net = st.network || 'tcp';
  q.type = net;
  q.security = st.security || 'none';
  if (net === 'ws' && st.wsSettings) { q.path = st.wsSettings.path || ''; q.host = (st.wsSettings.headers && (st.wsSettings.headers.Host || st.wsSettings.headers.host)) || ''; }
  else if (net === 'grpc' && st.grpcSettings) {
    q.serviceName = st.grpcSettings.serviceName || '';
    if (st.grpcSettings.multiMode) q.mode = 'multi';
    if (st.grpcSettings.authority) q.authority = st.grpcSettings.authority;
  }
  else if ((net === 'h2' || net === 'http') && st.httpSettings) { q.path = st.httpSettings.path || ''; q.host = (st.httpSettings.host || []).join(','); }
  else if (net === 'xhttp' && st.xhttpSettings) {
    q.path = st.xhttpSettings.path || ''; q.host = st.xhttpSettings.host || '';
    if (st.xhttpSettings.mode) q.mode = st.xhttpSettings.mode;
    const extra = st.xhttpSettings.extra;
    if (extra && typeof extra === 'object' && !Array.isArray(extra) && Object.keys(extra).length) q.extra = JSON.stringify(extra);
  }
  else if (net === 'httpupgrade' && st.httpupgradeSettings) { q.path = st.httpupgradeSettings.path || ''; q.host = st.httpupgradeSettings.host || ''; }
  else if (net === 'kcp' && st.kcpSettings) {
    q.headerType = (st.kcpSettings.header && st.kcpSettings.header.type) || 'none';
    if (st.kcpSettings.seed) q.seed = st.kcpSettings.seed;
    if (st.kcpSettings.mtu) q.mtu = String(st.kcpSettings.mtu);
  }
  else if ((net === 'tcp' || net === 'raw') && st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.type === 'http') {
    q.headerType = 'http'; const rq = st.tcpSettings.header.request || {};
    q.path = (rq.path && rq.path[0]) || ''; q.host = (rq.headers && rq.headers.Host && rq.headers.Host[0]) || '';
  }
  const tls = st.tlsSettings, rl = st.realitySettings;
  if (tls) {
    q.sni = tls.serverName || ''; q.fp = tls.fingerprint || '';
    if (tls.allowInsecure) q.allowInsecure = '1';
    if (tls.alpn) q.alpn = Array.isArray(tls.alpn) ? tls.alpn.join(',') : tls.alpn;
    if (tls.cipherSuites) q.cs = tls.cipherSuites;
    if (tls.echConfigList) q.ech = tls.echConfigList;
    if (tls.echOutbound) q.echOutbound = echOutboundShare(tls.echOutbound);
    if (tls.pinnedPeerCertSha256) q.pcs = tls.pinnedPeerCertSha256;
    if (tls.verifyPeerCertByName) q.vcn = tls.verifyPeerCertByName;
    // PattNG's (linkSocketKeys' inverse)
    const cp = curveList(tls.curvePreferences);
    if (cp.length) q.cp = cp.join(',');
    if (tls.enableSessionResumption === true) q.esr = '1';
  }
  if (rl) {
    q.sni = rl.serverName || ''; q.fp = rl.fingerprint || ''; q.pbk = rl.publicKey || ''; q.sid = rl.shortId || '';
    if (rl.spiderX) q.spx = rl.spiderX;
    if (rl.mldsa65Verify) q.pqv = rl.mldsa65Verify;
  }
  if (st.finalmask) q.fm = JSON.stringify(st.finalmask);
  Object.assign(q, socketQuery(st));
  return q;
}

/** A stream's dialMode and TCP user timeout as PattNG's link keys (`dialMode`, `tut`); {} for none. */
function socketQuery(st) {
  const so = (st && st.sockopt) || {};
  const q = {};
  if (typeof so.dialMode === 'string' && so.dialMode.trim()) q.dialMode = so.dialMode.trim();
  if (Number.isInteger(so.tcpUserTimeout) && so.tcpUserTimeout > 0) q.tut = String(so.tcpUserTimeout);
  return q;
}

/** The SIP002 plugin a Shadowsocks stream stands for (ssStream's inverse); '' for plain TCP — serverFields.js's. */
const ssPluginOf = SF.ssPluginOf;

const qs = (o) => Object.keys(o).filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '').map(k => `${k}=${enc(o[k])}`).join('&');

/** Serialize a server (with ALL its settings) back into a shareable link. */
function buildShareLink(server) {
  // A JSON server is shared as its config, pretty-printed: there is no link for it.
  if (server && server.source === 'json') return JSON.stringify(server.json, null, 2);
  const ob = server.outbound || {};
  const proto = server.protocol;
  const name = server.name ? '#' + enc(server.name) : '';
  const extras = {};
  if (ob._fragment) extras.fragment = ob._fragment;
  if (ob._noise) extras.noise = ob._noise;
  if (server.engine && server.engine !== 'xray') extras.engine = server.engine;

  if (proto === 'vless') {
    const u = ob.settings.vnext[0].users[0];
    const q = Object.assign({ encryption: u.encryption || 'none' }, streamToQuery(ob.streamSettings), extras);
    if (u.flow) q.flow = u.flow;
    return `vless://${u.id}@${joinHostPort(server.address, server.port)}?${qs(q)}${name}`;
  }
  if (proto === 'trojan') {
    const srv = ob.settings.servers[0];
    const q = Object.assign({}, streamToQuery(ob.streamSettings), extras);
    return `trojan://${enc(srv.password)}@${joinHostPort(server.address, server.port)}?${qs(q)}${name}`;
  }
  if (proto === 'vmess') {
    const u = ob.settings.vnext[0].users[0]; const p = streamToQuery(ob.streamSettings);
    const v = { v: '2', ps: server.name || '', add: server.address, port: String(server.port), id: u.id, aid: String(u.alterId || 0), scy: u.security || 'auto',
      net: p.type || 'tcp', type: p.headerType || 'none', host: p.host || '', path: p.path || p.serviceName || '', tls: p.security === 'tls' ? 'tls' : '', sni: p.sni || '', fp: p.fp || '', alpn: p.alpn || '' };
    // the second value of a transport, where parseVmess reads it back (v2rayN's places)
    if (p.type === 'grpc') { v.host = p.authority || ''; if (p.mode) v.type = p.mode; }
    else if (p.type === 'xhttp' && p.mode) v.type = p.mode;
    else if (p.type === 'kcp' && p.seed) v.path = p.seed;
    if (p.type === 'xhttp' && p.extra) v.extra = p.extra;
    if (p.allowInsecure) v.insecure = '1';
    if (p.ech) v.ech = p.ech;
    if (p.echOutbound) v.echOutbound = p.echOutbound;
    if (p.pcs) v.pcs = p.pcs;
    if (p.vcn) v.vcn = p.vcn;
    if (p.cs) v.cs = p.cs;
    if (p.fm) v.fm = p.fm;
    for (const k of ['dialMode', 'tut', 'cp', 'esr']) if (p[k]) v[k] = p[k];
    if (extras.fragment) v.fragment = extras.fragment;
    if (extras.noise) v.noise = extras.noise;
    if (extras.engine) v.engine = extras.engine;
    return 'vmess://' + Buffer.from(JSON.stringify(v)).toString('base64');
  }
  if (proto === 'shadowsocks') {
    const srv = ob.settings.servers[0];
    const plugin = ssPluginOf(ob.streamSettings);
    // the plugin, and PattNG's keys beside it (the TLS ones only where the stream has TLS: streamToQuery)
    const p = streamToQuery(ob.streamSettings);
    const sq = Object.assign(plugin ? { plugin } : {}, ...['dialMode', 'tut', 'cp', 'esr'].filter((k) => p[k]).map((k) => ({ [k]: p[k] })));
    const query = Object.keys(sq).length ? `/?${qs(sq)}` : '';
    return `ss://${Buffer.from(`${srv.method}:${srv.password}`).toString('base64')}@${joinHostPort(server.address, server.port)}${query}${name}`;
  }
  if (proto === 'hysteria2') {
    const st = ob.streamSettings || {};
    const tls = st.tlsSettings || {};
    const masks = (st.finalmask && Array.isArray(st.finalmask.udp)) ? st.finalmask.udp : [];
    const salamander = masks.find(m => m && m.type === 'salamander');
    const hop = masks.find(m => m && m.type === 'udphop');
    const qp = (st.finalmask && st.finalmask.quicParams) || {};
    const q = {
      sni: tls.serverName || '',
      insecure: tls.allowInsecure ? '1' : '',
      alpn: Array.isArray(tls.alpn) ? tls.alpn.join(',') : (tls.alpn || ''),
      pinSHA256: tls.pinnedPeerCertSha256 || '',
      ech: tls.echConfigList || '',
      echOutbound: tls.echOutbound ? echOutboundShare(tls.echOutbound) : '',
      vcn: tls.verifyPeerCertByName || '',
      obfs: salamander ? 'salamander' : '',
      'obfs-password': salamander && salamander.settings ? salamander.settings.password || '' : '',
      mport: hop && hop.settings ? String(hop.settings.remotePorts || '') : '',
      hopInterval: hop && hop.settings && hop.settings.interval != null && String(hop.settings.interval) !== HOP_INTERVAL ? String(hop.settings.interval) : '',
      up: String(qp.brutalUp || '').replace(/\s*mbps$/i, ''),
      down: String(qp.brutalDown || '').replace(/\s*mbps$/i, ''),
      engine: extras.engine
    };
    const auth = (st.hysteriaSettings && st.hysteriaSettings.auth) || '';
    return `hysteria2://${enc(auth)}@${joinHostPort(server.address, server.port)}/?${qs(q)}${name}`;
  }
  if (proto === 'tuic' || proto === 'anytls') {
    // the spellings parseTuic / parseAnytls read first (NekoBox's for TUIC's own
    // keys); no engine — these run on sing-box whatever a link says
    const v = singboxOnlyValues(ob);
    const tlsQ = { sni: v.sni, alpn: v.alpn, ech: v.ech, pcs: v.pcs, vcn: v.vcn };
    const hp = joinHostPort(server.address, server.port);
    if (proto === 'tuic') {
      const q = Object.assign({ sni: v.sni, alpn: v.alpn, congestion_control: v.congestion_control, udp_relay_mode: v.udp_relay_mode,
        reduce_rtt: v.zeroRtt ? '1' : '', heartbeat: v.heartbeat, allow_insecure: v.insecure, disable_sni: v.disable_sni }, tlsQ);
      const query = qs(q);
      const user = enc(v.uuid) + (v.password !== '' ? ':' + enc(v.password) : '');
      return `tuic://${user}@${hp}${query ? '?' + query : ''}${name}`;
    }
    const query = qs(Object.assign({ sni: v.sni, fp: v.fp, alpn: v.alpn, insecure: v.insecure }, tlsQ));
    return `anytls://${enc(v.password)}@${hp}${query ? '?' + query : ''}${name}`;
  }
  if (proto === 'socks' || proto === 'http') {
    const srv = ob.settings.servers[0]; const c = srv.users && srv.users[0];
    const auth = c ? Buffer.from(`${c.user || ''}:${c.pass || ''}`).toString('base64') + '@' : '';
    return `${proto}://${auth}${joinHostPort(server.address, server.port)}${name}`;
  }
  if (proto === 'wireguard') {
    const st = ob.settings || {};
    const peer = (st.peers && st.peers[0]) || {};
    const q = {
      publickey: peer.publicKey || '',
      address: (st.address || []).join(','),
      allowedips: (peer.allowedIPs || []).join(','),
      presharedkey: peer.preSharedKey || '',
      mtu: st.mtu ? String(st.mtu) : '',
      reserved: (st.reserved || []).join(','),
      dns: [...asList(server.dns), ...asList(server.dnsDomains)].join(',')
    };
    return `wireguard://${enc(st.secretKey || '')}@${joinHostPort(server.address, server.port)}?${qs(q)}${name}`;
  }
  if (proto === 'masque') {
    // No link (see the MASQUE section): the Xray config it is, on one line —
    // its remarks and its one outbound, without what is this device's own
    // (the table's `local` fields; anti-DPI and the core are the device's
    // choice too) — which jsonImport.js reads back as this very server.
    const shared = { outbound: JSON.parse(JSON.stringify(ob)) };
    for (const fld of SF.PATH_FIELDS) if (fld.local && fld.path[0] !== '@') SF.setPath(shared, fld.path, undefined);
    delete shared.outbound._fragment;
    delete shared.outbound._noise;
    delete shared.outbound.tag;
    return JSON.stringify({ remarks: server.name || '', outbounds: [Object.assign({ tag: 'proxy' }, shared.outbound)] });
  }
  return server.raw || '';   // unknown protocol: fall back to the imported link
}

/* ================== migrating servers from an older store ================== */

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A list field from a hand-editable store: anything that is not an array is empty. */
function asList(v) { return Array.isArray(v) ? v : []; }

/**
 * `dns` / `dnsDomains` must be arrays of strings. store.json is hand-editable,
 * so a string is split like the form field and anything else is dropped.
 * Returns null when both are already well-formed (or absent).
 */
function repairWgDnsFields(server) {
  const ok = (v) => Array.isArray(v) && v.every(x => typeof x === 'string');
  const hasDns = 'dns' in server, hasDom = 'dnsDomains' in server;
  if ((!hasDns || ok(server.dns)) && (!hasDom || ok(server.dnsDomains))) return null;
  const fix = { dns: ok(server.dns) ? server.dns : [], dnsDomains: ok(server.dnsDomains) ? server.dnsDomains : [] };
  for (const v of [server.dns, server.dnsDomains]) {
    if (typeof v !== 'string') continue;
    const sp = splitDnsField(v);
    fix.dns = fix.dns.concat(sp.dns);
    fix.dnsDomains = fix.dnsDomains.concat(sp.dnsDomains);
  }
  return fix;
}

/**
 * A singular finalmask value back into the plural array the core wants.
 * Returns null for anything that is not a value we wrote (so the caller leaves
 * that entry alone rather than inventing one).
 */
function pluralValue(v) {
  if (typeof v === 'string') return v === '' ? null : [v];
  if (typeof v === 'number' && Number.isFinite(v)) return [String(v)];
  return null;
}

/**
 * One finalmask entry ({ type, settings }). Returns a NEW entry when the
 * singular keys had to be converted, or null when there is nothing to do.
 */
function pluralMask(mask) {
  if (!isPlainObject(mask) || !isPlainObject(mask.settings)) return null;
  const s = mask.settings;
  // `lengths` already there = this entry was never collapsed; leave it whole.
  const lengths = Array.isArray(s.lengths) ? null : pluralValue(s.length);
  const delays = Array.isArray(s.delays) ? null : pluralValue(s.delay);
  if (!lengths && !delays) return null;
  const settings = Object.assign({}, s);
  if (lengths) { settings.lengths = lengths; delete settings.length; }
  if (delays) { settings.delays = delays; delete settings.delay; }
  return Object.assign({}, mask, { settings });
}

/**
 * A whole finalmask ({ tcp: [...], udp: [...] }). New object when anything
 * changed, null otherwise.
 */
function pluralFinalMask(fm) {
  if (!isPlainObject(fm)) return null;
  let out = null;
  for (const key of ['tcp', 'udp']) {
    const list = fm[key];
    if (!Array.isArray(list)) continue;
    let listOut = null;
    for (let i = 0; i < list.length; i++) {
      const m = pluralMask(list[i]);
      if (!m) continue;
      if (!listOut) listOut = list.slice();
      listOut[i] = m;
    }
    if (!listOut) continue;
    if (!out) out = Object.assign({}, fm);
    out[key] = listOut;
  }
  return out;
}

/**
 * An edited WireGuard server whose endpoint was overwritten with the interface
 * address ("10.66.10.42/32:51821" — a host can never contain a slash). The
 * real host survives in `raw` (wireguard://host:port from a .conf import, or
 * the share link), so recover it there. Returns null when there is nothing to
 * repair, or when nothing usable is left to repair it with.
 */
function repairWgEndpoint(server) {
  if (server.protocol !== 'wireguard') return null;
  const ob = server.outbound;
  const peer = ob.settings && ob.settings.peers && ob.settings.peers[0];
  const broken = String(server.address || '').includes('/')
    || String((peer && peer.endpoint) || '').includes('/');
  if (!broken) return null;

  const raw = String(server.raw || '');
  if (!/^(wireguard|wg):\/\//i.test(raw)) return null;
  let body = raw.slice(raw.indexOf('://') + 3);
  body = body.split('#')[0].split('?')[0];
  const at = body.lastIndexOf('@');
  const [host, portStr] = splitHostPort(at === -1 ? body : body.slice(at + 1));
  if (!host || host.includes('/')) return null;
  const port = parseInt(portStr, 10) || server.port;
  return { host, port };
}

/**
 * Bring a server saved by an older version up to the shape the current code
 * expects. Pure: the input is never mutated, and when there is nothing to do
 * the very same object comes back (so a caller can skip the store write).
 *
 * Two shapes the previous parser wrote are still sitting in users' store.json:
 *
 *  - `outbound._fakesni`, the fake-ClientHello decoy marker. configBuilder used
 *    to consume and delete it while assembling the dialer outbound; it no longer
 *    knows the key at all, so a leftover marker now travels straight into the
 *    generated config.json.
 *  - a finalmask fragment collapsed to the SINGULAR `length` / `delay` form. The
 *    old parser rewrote the standard plural `lengths` / `delays` arrays into a
 *    min-max range; the current core takes only the plural arrays and rejects
 *    the singular ones, so those saved configs do not start until they are
 *    converted back. (Only the collapse direction is reversible — the original
 *    per-fragment sizes are gone, so `length: "3-8"` becomes `lengths: ["3-8"]`,
 *    one fragment covering the whole range.)
 *  - a WireGuard `peer.endpoint` overwritten with the interface address by the
 *    edit form. See repairWgEndpoint().
 *  - a JSON server's outbound (and the helpers beside it) kept in the FLAT form
 *    its config wrote (`settings.address`, `settings.multiplex`): up to v1.48.0
 *    an import kept it verbatim, and only some readers knew that form. Records
 *    are nested (jsonImport.js says why); coreCompat.nestOutbound converts.
 *
 * store.json is a plain file the user can hand-edit, so every step here is
 * shape-checked and nothing throws. A mask carrying BOTH forms was never
 * written by either parser; the plural one wins and the entry is left alone.
 */
function migrateStoredServer(server) {
  if (!isPlainObject(server) || !isPlainObject(server.outbound)) return server;
  const ob = server.outbound;

  const dropFakeSni = Object.prototype.hasOwnProperty.call(ob, '_fakesni');
  const st = ob.streamSettings;
  const fm = isPlainObject(st) ? pluralFinalMask(st.finalmask) : null;
  const wg = repairWgEndpoint(server);
  const dnsFix = repairWgDnsFields(server);
  const nested = nestOutbound(ob);
  const extras = Array.isArray(server.extraOutbounds) ? server.extraOutbounds.map(nestOutbound) : null;
  const extrasFix = !!extras && extras.some((h, i) => h !== server.extraOutbounds[i]);
  if (!dropFakeSni && !fm && !wg && !dnsFix && nested === ob && !extrasFix) return server;

  const outbound = Object.assign({}, nested);
  if (dropFakeSni) delete outbound._fakesni;
  if (fm) outbound.streamSettings = Object.assign({}, st, { finalmask: fm });
  if (wg) {
    const wgSt = outbound.settings;
    // A hand-edited store may have no peers at all; repairing address/port is
    // still worth doing, and inventing a peer list would not be.
    if (isPlainObject(wgSt) && Array.isArray(wgSt.peers) && isPlainObject(wgSt.peers[0])) {
      const peers = wgSt.peers.map((p, i) => i === 0 ? Object.assign({}, p, { endpoint: joinHostPort(wg.host, wg.port) }) : p);
      outbound.settings = Object.assign({}, wgSt, { peers });
    }
  }
  const out = Object.assign({}, server, wg ? { address: wg.host, port: wg.port } : null, { outbound }, extrasFix ? { extraOutbounds: extras } : null);
  if (dnsFix) {
    delete out.dns; delete out.dnsDomains;
    if (dnsFix.dns.length) out.dns = dnsFix.dns;
    if (dnsFix.dnsDomains.length) out.dnsDomains = dnsFix.dnsDomains;
  }
  return out;
}

module.exports = {
  parseLink, parseMany, unreadLinkKeys, unreadText, LINK_KEYS, HARMLESS_LINK_KEYS, b64decode, isHttpProxyLink,
  buildStreamSettings, buildWireguardOutbound, makeWireguardServer, makeProxyServer, applyServerEdits, editFields, createServer,
  parseWireguardConf, isWireguardConf, splitDnsField, masqueServer,
  buildShareLink, migrateStoredServer, ssPluginOf
};
