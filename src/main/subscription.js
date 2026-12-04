'use strict';
/**
 * Subscription manager.
 *  - fetch a subscription URL (http/https), decode base64 if needed,
 *    parse into server objects, tag each with its subscription id.
 *  - supports auto-refresh on an interval.
 *
 * A subscription record:
 *   { id, name, url, lastUpdated, serverCount, autoUpdate, userAgent, lastTried, lastError? }
 * (`lastUpdated` the last refresh that brought servers; `lastTried` the last
 * attempt of any outcome; `userAgent` an id of USER_AGENTS)
 * Servers produced carry `subId` so they can be replaced on refresh.
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { parseMany, parseLink, applyServerEdits, editFields } = require('./parser');
const { JSON_DERIVED } = require('./jsonImport');
const SF = require('../renderer/serverFields');

function uid() { return crypto.randomBytes(8).toString('hex'); }

/* ------------------------- a refresh keeps who a server is ------------------------- */

/**
 * The share link without its `#remark` — panels rewrite the remark (traffic
 * left, days left) on every fetch. A JSON server's `raw` is its config: the
 * same config without its `remarks` (and `ps`), the rest of it untouched.
 */
function withoutRemark(raw) {
  const s = String(raw || '');
  if (s[0] === '{') {
    try {
      const c = JSON.parse(s);
      if (c && typeof c === 'object' && !Array.isArray(c)) { delete c.remarks; delete c.ps; return JSON.stringify(c); }
    } catch { /* not a config after all: read as a link */ }
  }
  const i = s.indexOf('#');
  return i === -1 ? s : s.slice(0, i);
}

/** What the server's user logs in with: a uuid, a password, a private key. '' when it has none. */
function credentialOf(s) {
  const ob = s && s.outbound;
  if (!ob || typeof ob !== 'object') return '';
  const set = ob.settings || {};
  const st = ob.streamSettings || {};
  let cred = '';
  if (ob.protocol === 'vless' || ob.protocol === 'vmess') {
    const u = set.vnext && set.vnext[0] && set.vnext[0].users && set.vnext[0].users[0];
    cred = (u && u.id) || '';
  } else if (ob.protocol === 'trojan' || ob.protocol === 'shadowsocks' || ob.protocol === 'anytls') {
    const srv = set.servers && set.servers[0];
    cred = srv ? [srv.method || '', srv.password || ''].join(':') : '';
  } else if (ob.protocol === 'tuic') {
    const srv = set.servers && set.servers[0];
    cred = srv ? [srv.uuid || '', srv.password || ''].join(':') : '';
  } else if (ob.protocol === 'socks' || ob.protocol === 'http') {
    const u = set.servers && set.servers[0] && set.servers[0].users && set.servers[0].users[0];
    cred = u ? [u.user || '', u.pass || ''].join(':') : '';
  } else if (ob.protocol === 'wireguard') {
    cred = set.secretKey || '';
  } else if (ob.protocol === 'hysteria') {
    cred = (st.hysteriaSettings && st.hysteriaSettings.auth) || '';
  } else if (ob.protocol === 'masque') {
    // a WARP account is its device key; a server of one's own, its user and password
    const ms = st.masqueSettings || {};
    cred = ms.warp && typeof ms.warp === 'object' ? String(ms.warp.privateKey || '') : [ms.user || '', ms.pass || ''].join(':');
  }
  return cred;
}

/**
 * What a server connects to, as one string: protocol, address, port, its
 * credential (uuid / password / private key), the transport and its
 * path/serviceName/host. Two records with the same identity are the same
 * server even when the link around them changed (a vmess `ps`, an SNI, a
 * fingerprint). '' when the record is too odd to say.
 *
 * `strict` adds what tells a panel's VARIANTS of one server apart — the same
 * host, port and uuid offered with another SNI, REALITY key or flow — so a
 * reordered, retuned list does not swap their ids.
 */
function serverIdentity(s, strict) {
  const ob = s && s.outbound;
  if (!ob || typeof ob !== 'object') return '';
  const set = ob.settings || {};
  const st = ob.streamSettings || {};
  const cred = credentialOf(s);
  const net = st.network || 'tcp';
  let path = '', host = '';
  if (st.masqueSettings) { path = st.masqueSettings.path; host = st.masqueSettings.host; }
  else if (st.wsSettings) { path = st.wsSettings.path; host = st.wsSettings.headers && (st.wsSettings.headers.Host || st.wsSettings.headers.host); }
  else if (st.grpcSettings) path = st.grpcSettings.serviceName;
  else if (st.httpSettings) { path = st.httpSettings.path; host = [].concat(st.httpSettings.host || []).join(','); }
  else if (st.xhttpSettings) { path = st.xhttpSettings.path; host = st.xhttpSettings.host; }
  else if (st.httpupgradeSettings) { path = st.httpupgradeSettings.path; host = st.httpupgradeSettings.host; }
  else if (st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.request) {
    const rq = st.tcpSettings.header.request;
    path = [].concat(rq.path || []).join(',');
    host = [].concat((rq.headers && rq.headers.Host) || []).join(',');
  }
  const id = [ob.protocol || s.protocol || '', String(s.address || '').toLowerCase(), Number(s.port) || 0,
    cred, net, path || '', host || ''];
  if (strict) {
    const tls = st.tlsSettings || st.realitySettings || {};
    const rs = st.realitySettings || {};
    const u = set.vnext && set.vnext[0] && set.vnext[0].users && set.vnext[0].users[0];
    id.push(st.security || 'none', tls.serverName || '', rs.publicKey || '', rs.shortId || '', (u && u.flow) || '');
  }
  return JSON.stringify(id);
}

/** The country a panel writes into a server's name, as its flag. '' without one. */
function flagOf(name) {
  const m = String(name || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
  return m ? m[0] : '';
}

/**
 * A server's name with its numbers blanked: "🇬🇧-MCI 5" and "🇬🇧-MCI 7", "DE | 11GB"
 * and "DE | 9.5GB" are one shape. '' when it says nothing: no letter is left, or
 * it is only the address a server without a remark is called by.
 */
function nameShape(s) {
  const name = String(s.name || '').trim();
  const address = String(s.address || '');
  if (name === address || name === `${address}:${s.port}`) return '';
  const shape = name.replace(/[\d۰-۹٠-٩]+(?:[.,/][\d۰-۹٠-٩]+)*/g, '#');
  return /\p{L}/u.test(shape) ? shape : '';
}

const streamOf = (s) => (s && s.outbound && s.outbound.streamSettings) || null;
function put(obj, key, v) {
  if (!obj) return;
  if (v === undefined) delete obj[key]; else obj[key] = v;
}

/**
 * What the user sets on a server that its link can ALSO carry: the edit form's
 * anti-DPI fields, the per-config engine, the patterniha TLS knobs, a
 * WireGuard's DNS line. `key` is the edit form's name for it (the name
 * applyServerEdits records in `_edited`).
 */
const USER_FIELDS = [
  { key: 'engine', get: (s) => s.engine, set: (s, v) => put(s, 'engine', v) },
  { key: 'fragment', get: (s) => s.outbound && s.outbound._fragment, set: (s, v) => put(s.outbound, '_fragment', v) },
  { key: 'noise', get: (s) => s.outbound && s.outbound._noise, set: (s, v) => put(s.outbound, '_noise', v) },
  { key: 'finalMask', get: (s) => { const st = streamOf(s); return st ? st.finalmask : undefined; }, set: (s, v) => put(streamOf(s), 'finalmask', v) },
  {
    key: 'cipherSuites',
    get: (s) => { const st = streamOf(s); return st && st.tlsSettings ? st.tlsSettings.cipherSuites : undefined; },
    set: (s, v) => { const st = streamOf(s); if (st && st.tlsSettings) put(st.tlsSettings, 'cipherSuites', v); }
  },
  { key: 'dns', get: (s) => s.dns, set: (s, v) => put(s, 'dns', v) },
  { key: 'dns', get: (s) => s.dnsDomains, set: (s, v) => put(s, 'dnsDomains', v) },
  // the record's own settings from the editor's table (Mux for this server …)
  ...SF.PATH_FIELDS.filter((f) => f.path[0] === '@').map((f) => ({
    key: f.id, get: (s) => s[f.path.slice(1)], set: (s, v) => put(s, f.path.slice(1), v)
  }))
];

/** Values compared the way the edit form writes them: blank is absent, text is trimmed. */
function norm(v) {
  if (v == null || v === '') return '';
  return typeof v === 'string' ? v.trim() : JSON.stringify(v);
}
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * What the provider's link said the old server was: its `raw`, parsed again
 * (an edit never touches `raw`; every refresh replaces it). Used to FIND the
 * server — one whose address the user swapped is still the provider's server
 * — and to compare its handshake with the fresh one's. null when the link
 * cannot say: it does not parse, or it is the `wireguard://host:port` a .conf
 * import keeps, which has no keys in it.
 */
function linkOf(old) {
  let said;
  try { said = parseLink(old.raw); } catch { return null; }
  const set = said && said.outbound && said.outbound.settings;
  if (said.protocol === 'wireguard' && !(set && set.secretKey)) return null;
  return said;
}

/**
 * The connection fields of the edit form (parser.editFields names): its own,
 * and every field of the editor's table that lives in the outbound
 * (serverFields.js — VLESS flow and Encryption, the transports' and TLS's finer
 * knobs, sockopt). The record's own ones (`@mux` …) are USER_FIELDS below.
 */
const CONNECTION_KEYS = ['address', 'port', 'uuid', 'password', 'username',
  'privateKey', 'publicKey', 'presharedKey', 'localAddress', 'mtu', 'reserved', 'allowedIPs',
  'network', 'security', 'sni', 'host', 'path', 'fp', 'pbk', 'sid', 'allowInsecure',
  'ech', 'pcs', 'vcn', 'pqv', 'obfsPassword', 'mport', 'hopInterval', 'up', 'down', 'plugin',
  'headerType', 'grpcMode', 'xhttpMode', 'kcpHeader', 'kcpSeed', 'spx',
  ...SF.PATH_FIELDS.filter((f) => f.path[0] !== '@').map((f) => f.id)];
/** The ones the stream is rebuilt from, as the form sends them all on a save. */
const STREAM_KEYS = ['network', 'security', 'sni', 'host', 'path', 'serviceName', 'fp', 'pbk', 'sid', 'allowInsecure', 'alpn',
  'ech', 'pcs', 'vcn', 'pqv', 'obfsPassword', 'mport', 'headerType', 'grpcMode', 'xhttpMode', 'kcpHeader', 'kcpSeed', 'spx'];

/** The field names applyServerEdits recorded as the user's edits. */
function recordedEdits(s) {
  return Array.isArray(s && s._edited) ? s._edited.filter(k => typeof k === 'string') : [];
}

/**
 * The connection fields the user edited (as recorded when they edited them),
 * as applyServerEdits() takes them, and their names — null when none carry.
 * Nothing is inferred: a record with no `_edited` is taken as the provider
 * sent it, so every parser fix reaches it on the next refresh. A field the
 * user CLEARED in the form is recorded like any other edit, so it is carried
 * as cleared — a removed PSK, an empty shortId, a path reset to `/` stay that
 * way across refreshes; nothing has to guess whether a blank was theirs. When the
 * provider moved the server to another handshake or transport (security or
 * network differs between the old link and the fresh server), only the
 * address and port go across: an SNI, a fingerprint or a REALITY key belong
 * to the handshake they were set for.
 */
function connectionEdits(old, said, fresh) {
  let keys = recordedEdits(old).filter(k => CONNECTION_KEYS.includes(k));
  if (!keys.length) return null;
  const was = said ? editFields(said) : null;
  const now = editFields(fresh);
  if (!was || was.security !== now.security || was.network !== now.network) {
    keys = keys.filter(k => k === 'address' || k === 'port');
  }
  const mine = editFields(old);
  keys = keys.filter(k => k in mine);
  if (!keys.length) return null;
  const fields = {};
  // The stream is rebuilt from every field, as the form sends them: the
  // fresh server's, with the user's changes over them.
  if (keys.some(k => STREAM_KEYS.includes(k))) {
    for (const k of STREAM_KEYS) if (k in now) fields[k] = now[k];
  }
  for (const k of keys) fields[k] = mine[k];
  if (keys.includes('path')) fields.serviceName = mine.path;
  // socks/http credentials go as a pair (applyServerEdits replaces both)
  if ('username' in mine && (keys.includes('username') || keys.includes('password'))) {
    fields.username = mine.username; fields.password = mine.password;
  }
  return { fields, keys };
}

/**
 * Where a server is dialled, as far as its certificate goes: a pin holds for
 * this, and a panel that rotates the address or the SNI has another certificate.
 */
function dialOf(s) {
  const st = streamOf(s);
  const sni = (st && st.tlsSettings && st.tlsSettings.serverName) || '';
  return JSON.stringify([String((s && s.address) || '').toLowerCase(), Number(s && s.port) || 0, sni]);
}

/**
 * The fresh record, with the old one's id and everything that was the user's.
 *  - Connection fields (address — a clean CDN IP —, port, credential, SNI,
 *    Host, path, …): only those recorded in `_edited` when the user edited
 *    them (see connectionEdits).
 *  - The anti-DPI fields, the engine, the patterniha TLS knobs, a WireGuard's
 *    DNS: likewise only when recorded; otherwise the provider's value (or its
 *    removal) comes through.
 *  - The name: recorded, or a rename the old link proves.
 *  - The certificate pin is learnt by the app and never in a link: kept while the
 *    server is dialled where it was learnt, and learnt again otherwise.
 * `_edited` goes forward with what was carried, so it holds refresh after
 * refresh.
 */
function carryOver(old, fresh, said) {
  let out = Object.assign({}, fresh, { id: old.id });
  out.outbound = clone(fresh.outbound);
  delete out._edited;
  const recorded = recordedEdits(old);
  const kept = [];
  // `_edited` goes forward with only what really landed on the fresh record:
  // a name kept after a handshake change (or for a TLS knob a REALITY server
  // has no place for) would carry the PANEL's value next time and freeze it.
  const conn = connectionEdits(old, said, fresh);
  if (conn) {
    out = applyServerEdits(out, conn.fields);
    const got = editFields(out), mine = editFields(old);
    kept.push(...conn.keys.filter(k => norm(got[k]) === norm(mine[k])));
  }
  // Recorded edits only, like the connection fields: an engine, fragment or
  // noise that merely differs from what the old link parses to today is an
  // older parser's (or an older app's) value, not the user's.
  const missed = new Set();
  for (const f of USER_FIELDS) {
    if (!recorded.includes(f.key)) continue;
    const mine = f.get(old);
    f.set(out, clone(mine));
    if (norm(f.get(out)) === norm(mine)) kept.push(f.key); else missed.add(f.key);
  }
  for (const k of missed) while (kept.includes(k)) kept.splice(kept.indexOf(k), 1);
  // A JSON server's own, recorded like everything else: the mode the user
  // chose, and a config they edited — with all it derives (jsonImport.js),
  // so the record stays one config's. `raw` is not among them: it stays the
  // provider's current text, so the next refresh finds the server by it.
  if (fresh.source === 'json' && old.source === 'json') {
    if (recorded.includes('json') && old.json && typeof old.json === 'object') {
      for (const k of JSON_DERIVED) out[k] = clone(old[k]);
      kept.push('json');
    }
    if (recorded.includes('jsonMode') && (old.jsonMode === 'raw' || old.jsonMode === 'full')) {
      out.jsonMode = old.jsonMode;
      kept.push('jsonMode');
    }
  }
  // A rename when recorded, or when the old link proves one: otherwise the
  // provider's name (which often carries the traffic left) is the current one.
  // A rename proven against the old link (made by a version that recorded
  // nothing) is recorded the first time it is carried, so later refreshes
  // rely on the record rather than on the inference.
  if (recorded.includes('name') || (said && norm(old.name) !== norm(said.name) && norm(old.name))) {
    out.name = old.name;
    kept.push('name');
  }
  if (dialOf(old) === dialOf(out)) for (const k of Object.keys(old)) if (/^certPin/.test(k)) out[k] = old[k];
  delete out._edited;
  if (kept.length) out._edited = [...new Set(kept)].sort();
  return out;
}

/**
 * An old server as the panel last described it, which is what a fresh one is
 * compared with: its link's reading, or, for a JSON server (a raw no link parser
 * reads), the record under the config's own name, so a name the user gave it does
 * not hide it. A balancer's member keeps its stored name, which carries its tag.
 */
function panelView(o, said) {
  if (said) return Object.assign({}, said, { raw: o.raw });
  const raw = String(o.raw || '');
  if (raw[0] !== '{') return o;
  let name = '';
  try { const c = JSON.parse(raw); name = String((c && (c.remarks || c.ps)) || '').trim(); } catch { /* not a config after all */ }
  return !name || String(o.name || '').startsWith(`${name} · `) ? o : Object.assign({}, o, { name });
}

/**
 * Match a subscription's freshly parsed servers to the ones it had before.
 * Pure. Each pass works over whatever is still unmatched, the tighter ones
 * first; within a pass the old servers are taken in order, one each, so
 * duplicates in the fresh list never share an id. Unmatched old servers are
 * gone; unmatched fresh ones keep their new id. An old server is compared as
 * its link said it was, so one the user renamed or moved to a clean IP is still
 * found.
 *
 * A panel may ROTATE: address, Host, SNI and path, and in some lists the name
 * too, change on every fetch under one account, so what a server connects to
 * says nothing about which server it is. Measured on the owner's two panels
 * (2026-11-03), two fetches seconds apart: 5 of 38 and 9 of 19 with the same
 * strict identity. Each refresh gave the rest new ids, and the selection, a
 * chain's hops, a routing rule and a group's members were left pointing at
 * nothing; it showed when the VPN went off and the picker was looked at again.
 * Worse, the identity can follow an address to another slot, so the name comes
 * before it when it answers alone, and an identity must agree on the country:
 *   1. the identical link;
 *   2. the link without its remark, under the same country and the same name
 *      apart from its numbers: traffic left, or a panel that renumbers its list
 *      when one server leaves, which the links decide and the names would not;
 *   3. the name, where one server has it on each side;
 *   4-6. the same country and the link without its remark (a remark rewritten
 *      past its numbers), the strict identity, the identity;
 *   7. the name, in order;
 *   8. the name apart from its numbers on the same account, in order;
 *   9. the same country on the same account, in order: the panel's slots for a
 *      country outlast what it calls them. Only with a flag to go by: without
 *      one, a server that left and one that came are not taken for each other;
 *   10. the identity, where only one side has a flag: a panel that started
 *      writing them. Two flags that disagree are never one server.
 */
function reconcileServers(previous, fresh) {
  const old = Array.isArray(previous) ? previous.filter(s => s && s.id) : [];
  const said = old.map(linkOf);
  const panel = old.map((o, i) => panelView(o, said[i]));
  const list = Array.isArray(fresh) ? fresh : [];
  const taken = new Set();
  const match = new Array(list.length).fill(null);
  const protocolOf = (s) => (s.outbound && s.outbound.protocol) || s.protocol || '';
  const named = (s, name) => (name ? JSON.stringify([protocolOf(s), name]) : '');
  const inCountry = (s, k) => (k ? JSON.stringify([flagOf(s.name), k]) : '');
  const nameKey = (s) => named(s, String(s.name || '').trim());
  const linkKey = (s) => { const l = withoutRemark(s.raw); return l ? JSON.stringify([flagOf(s.name), nameShape(s), l]) : ''; };
  const shapeKey = (s) => { const n = nameShape(s), c = credentialOf(s); return n && c ? JSON.stringify([protocolOf(s), c, n]) : ''; };
  const accountKey = (s) => { const f = flagOf(s.name), c = credentialOf(s); return f && c ? JSON.stringify([protocolOf(s), c, f]) : ''; };
  const passes = [
    { key: (s) => String(s.raw || '') },
    { key: linkKey },
    { key: nameKey, alone: true },
    { key: (s) => inCountry(s, withoutRemark(s.raw)) },
    { key: (s) => inCountry(s, serverIdentity(s, true)) },
    { key: (s) => inCountry(s, serverIdentity(s)) },
    { key: nameKey },
    { key: shapeKey },
    { key: accountKey },
    { key: (s) => serverIdentity(s), accept: (o, f) => !flagOf(o.name) || !flagOf(f.name) }
  ];
  for (const { key, alone, accept } of passes) {
    const byKey = new Map();
    panel.forEach((o, i) => {
      if (taken.has(i)) return;
      const k = key(o);
      if (!k) return;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(i);
    });
    const keys = list.map((f, j) => (match[j] === null ? key(f) : ''));
    const asked = new Map();
    for (const k of keys) if (k) asked.set(k, (asked.get(k) || 0) + 1);
    list.forEach((f, j) => {
      const k = keys[j];
      const q = k && byKey.get(k);
      if (!q || !q.length) return;
      if (alone && (q.length > 1 || asked.get(k) > 1)) return;
      const at = accept ? q.findIndex((i) => accept(panel[i], f)) : 0;
      if (at < 0) return;
      const [i] = q.splice(at, 1);
      taken.add(i);
      match[j] = i;
    });
  }
  return list.map((f, j) => (match[j] === null ? f : carryOver(old[match[j]], f, said[match[j]])));
}

/**
 * The User-Agent a subscription is fetched with (plan 06 I1, the owner's OQ-27,
 * D-044). A panel picks its answer by it: to `v2rayNG/1.9.5` common panels send
 * the base64 link list and the Subscription-Userinfo header — the most
 * compatible choice [Assumption: v2rayNG is the client panels are written for;
 * not tried against each panel]; to `XrayClient/1.0 (subscription)`, what the
 * desktop always sent, some answer with an array of full Xray configs
 * (jsonImport.js). Each subscription has its own (`userAgent`, one of these
 * ids); a record without one is fetched with the default, v2rayNG — what
 * Android always sent. The desktop's records from before were given
 * `xrayclient` (migrateStoredSub), so none of them fetches anything new until
 * its user picks another. tests/fixtures/subscription/http-policy.json holds
 * these, and Android's Subscriptions.USER_AGENTS is held to the same file.
 */
const USER_AGENTS = Object.freeze({ v2rayng: 'v2rayNG/1.9.5', xrayclient: 'XrayClient/1.0 (subscription)' });
const DEFAULT_USER_AGENT = 'v2rayng';
/** The header for a subscription's `userAgent` id: the default for none, or one this version does not know. */
function userAgentOf(id) {
  return Object.prototype.hasOwnProperty.call(USER_AGENTS, id) ? USER_AGENTS[id] : USER_AGENTS[DEFAULT_USER_AGENT];
}

/**
 * A stored subscription in the shape this version reads (plan 06 I1 and I9).
 * The desktop wrote neither key in some records — a store from before, an old
 * backup — and read a missing `autoUpdate` as off (startAuto filtered on it) and
 * sent XrayClient to every panel. Both rules are Android's now: a missing
 * `autoUpdate` is on, a missing `userAgent` is the default. So such a record is
 * given what it ran with — `autoUpdate` as it read then, `userAgent:
 * 'xrayclient'` — and no subscription is switched on, or fetched with another
 * agent, without its user choosing it. The very same object when there is
 * nothing to do.
 */
function migrateStoredSub(sub) {
  if (!sub || typeof sub !== 'object') return sub;
  const hasAuto = typeof sub.autoUpdate === 'boolean';
  const hasAgent = typeof sub.userAgent === 'string';
  if (hasAuto && hasAgent) return sub;
  const out = Object.assign({}, sub);
  if (!hasAuto) out.autoUpdate = Boolean(sub.autoUpdate);
  if (!hasAgent) out.userAgent = 'xrayclient';
  return out;
}

/**
 * Whether auto-update should fetch `sub` now — Android's SubRefresh.due (plan
 * 06 I9, the owner's OQ-23, D-038): its own switch is on (missing counts as on,
 * as on Android; migrateStoredSub gave the desktop's old records an explicit
 * value) and its last ATTEMPT, good or bad, is at least `maxAgeMs` old. A
 * refresh that failed waits out the interval like one that worked, and so does
 * one made by hand.
 */
function autoUpdateDue(sub, now, maxAgeMs) {
  if (!sub || sub.autoUpdate === false) return false;
  const last = Math.max(Number(sub.lastUpdated) || 0, Number(sub.lastTried) || 0);
  return now - last >= maxAgeMs;
}

/**
 * How often the auto-update timer looks for a subscription that is due. Each
 * subscription is still fetched once per interval at most (autoUpdateDue); the
 * tick only decides how soon after it falls due — a store that was off for a
 * day fetches minutes after the start, not a whole interval later.
 */
const AUTO_TICK_MS = 5 * 60 * 1000;

/** No subscription comes near this; a portal, a mistake or a hostile server can. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
/**
 * The whole fetch — every redirect and every byte — against one clock. The
 * socket's idle timeout alone never fires for a server that trickles a byte at
 * a time, and the hourly refresh would wait on it for ever.
 */
const FETCH_DEADLINE_MS = 60000;

/**
 * Where a redirect leads, resolved against the URL that sent it. Refused when
 * it would leave https for plain http: whoever answered the TLS request with a
 * 302 (a captive portal, anyone on the path) must not get the next request —
 * the subscription's secret URL — in the clear.
 */
function redirectTarget(from, location) {
  const next = new URL(location, from);
  if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new Error('refused redirect to ' + next.protocol);
  if (new URL(from).protocol === 'https:' && next.protocol === 'http:') throw new Error('refused redirect from https to http');
  return next.toString();
}

/**
 * Fetch a URL following redirects; resolves with { body, headers }.
 * opts: timeout (idle, ms), deadline (whole fetch, ms), maxBytes, redirects,
 * userAgent (an id of USER_AGENTS; the default when absent).
 */
function fetchUrl(url, opts = {}) {
  const timeout = opts.timeout || 15000;
  const maxBytes = opts.maxBytes || MAX_BODY_BYTES;
  const redirects = opts.redirects == null ? 5 : opts.redirects;
  const deadlineAt = opts.deadlineAt || Date.now() + (opts.deadline || FETCH_DEADLINE_MS);
  return new Promise((resolve, reject) => {
    let mod;
    try { mod = url.startsWith('https') ? https : http; }
    catch { return reject(new Error('invalid url')); }

    let req = null, done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(clock);
      if (err) { if (req) req.destroy(); reject(err); } else resolve(value);
    };
    const clock = setTimeout(() => finish(new Error('the subscription took too long to download')),
      Math.max(0, deadlineAt - Date.now()));
    const tooLarge = () => new Error(`the subscription is too large (over ${Math.round(maxBytes / 1048576)} MB)`);

    req = mod.get(url, {
      timeout,
      headers: { 'User-Agent': userAgentOf(opts.userAgent) }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return finish(new Error('too many redirects'));
        let next;
        try { next = redirectTarget(url, res.headers.location); } catch (e) { return finish(e); }
        return finish(null, fetchUrl(next, Object.assign({}, opts, { redirects: redirects - 1, deadlineAt })));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return finish(new Error('HTTP ' + res.statusCode));
      }
      if (parseInt(res.headers['content-length'], 10) > maxBytes) return finish(tooLarge());
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) return finish(tooLarge());
        chunks.push(c);
      });
      res.on('end', () => finish(null, { body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      res.on('error', (e) => finish(e));
    });
    req.on('timeout', () => finish(new Error('timeout')));
    req.on('error', (e) => finish(e));
  });
}

/**
 * Parse the standard `Subscription-Userinfo` header that many panels send:
 *   upload=455; download=1234; total=10737418240; expire=1700000000
 * Returns { upload, download, total, expire } (bytes / unix-seconds) or null.
 */
function parseUserinfo(h) {
  if (!h) return null;
  const out = {};
  for (const part of String(h).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (/^\d+$/.test(v)) out[k] = Number(v);
  }
  if (!('upload' in out || 'download' in out || 'total' in out || 'expire' in out)) return null;
  return { upload: out.upload || 0, download: out.download || 0, total: out.total || 0, expire: out.expire || 0 };
}

/**
 * Download + parse a subscription. Returns { servers, errors, usage }.
 * Each server gets subId attached. `opts.userAgent`: the subscription's own
 * (USER_AGENTS), the default when absent.
 */
async function fetchSubscription(url, subId, opts) {
  const { body, headers } = await fetchUrl(url, { userAgent: opts && opts.userAgent });
  const { servers, errors, unread } = parseMany(body);
  for (const s of servers) s.subId = subId;
  const usage = parseUserinfo(headers['subscription-userinfo']);
  return { servers, errors, usage, unread: unread || {} };
}

/**
 * `all` with `subId`'s servers replaced by `servers`, in the place the
 * subscription's servers had: a refresh does not move a list to the end
 * (plan 06 I5; Android's SubRefresh.replace). Everything before the first of
 * them is someone else's and stays before; a subscription that had none
 * (its first refresh, or every server of it deleted) goes at the end, as before.
 */
function replaceSubServers(all, subId, servers) {
  const at = all.findIndex((s) => s && s.subId === subId);
  const rest = all.filter((s) => !(s && s.subId === subId));
  return at < 0 ? rest.concat(servers) : rest.slice(0, at).concat(servers, rest.slice(at));
}

class SubscriptionManager {
  /**
   * @param {object} opts
   *   getSubs()        -> array of sub records
   *   setSubs(arr)     -> persist sub records
   *   getServers()     -> array of all servers
   *   setServers(arr)  -> persist servers
   *   onUpdate(sub, info) -> notify renderer
   *   onError(sub, error) -> an AUTOMATIC refresh failed (a refresh by hand
   *                          rejects to its caller instead)
   *   fetch(url, subId)   -> optional, fetchSubscription's shape (tests)
   */
  constructor(opts) {
    this.opts = opts;
    this.timer = null;
    // the subscriptions an automatic refresh is fetching: a slow one is not started twice
    this.inFlight = new Set();
  }

  list() { return this.opts.getSubs(); }

  async add(url, name) {
    const subs = this.opts.getSubs();
    const id = uid();
    const sub = {
      id,
      name: name || hostnameOf(url) || 'Subscription',
      url,
      lastUpdated: null,
      serverCount: 0,
      autoUpdate: true,
      // a new subscription asks as v2rayNG, the most compatible (I1; the user can change it on its card)
      userAgent: DEFAULT_USER_AGENT
    };
    subs.push(sub);
    this.opts.setSubs(subs);
    const res = await this.refresh(id);
    return { sub: this.list().find(s => s.id === id), ...res };
  }

  /**
   * Replace the servers belonging to a sub with freshly fetched ones. A server
   * still in the subscription keeps its id and the user's own settings on it
   * (see reconcileServers).
   */
  async refresh(subId) {
    const before = this.opts.getSubs().find(s => s.id === subId);
    if (!before) throw new Error('subscription not found');

    let got;
    try {
      got = await (this.opts.fetch || fetchSubscription)(before.url, subId, { userAgent: before.userAgent });
      // Nothing usable came back — a captive portal's page, an empty body, a
      // panel's error, a format we do not read. That is a failed refresh, not a
      // subscription that has no servers: keep every server it had.
      if (!got.servers.length) {
        const why = got.errors.length
          ? `${got.errors.length} line(s) not understood — ${got.errors[0].error}`
          : 'no server links in the response';
        throw new Error(`the subscription returned no usable servers (${why}); the servers you had are kept`);
      }
    } catch (e) {
      // the attempt is remembered, so auto-update waits out the interval before the next (autoUpdateDue)
      this.noteFailure(subId, e);
      throw e;
    }
    const { servers: parsed, errors, usage, unread } = got;

    // Read the store again: other refreshes, an edit or a removal may have
    // landed while this one was on the network. A subscription removed in the
    // meantime stays removed — its servers are not written back.
    const subs = this.opts.getSubs();
    const sub = subs.find(s => s.id === subId);
    if (!sub) throw new Error('subscription not found');

    // keep manually-added servers (no subId) + servers from OTHER subs — and this
    // subscription's where they were in the list (replaceSubServers)
    const all = this.opts.getServers();
    const fresh = reconcileServers(all.filter(s => s.subId === subId), parsed);
    this.opts.setServers(replaceSubServers(all, subId, fresh));

    sub.lastUpdated = Date.now();
    sub.lastTried = sub.lastUpdated;
    delete sub.lastError;
    sub.serverCount = fresh.length;
    sub.usage = usage || null;   // { upload, download, total, expire } or null
    this.opts.setSubs(subs);

    // keys its links carry that this app does not read (parser.unreadLinkKeys): the caller says them, once per refresh
    if (this.opts.onUpdate) this.opts.onUpdate(sub, { added: fresh.length, errors: errors.length, unread: unread || {} });
    return { added: fresh.length, errors, unread: unread || {} };
  }

  async refreshAll() {
    const subs = this.opts.getSubs();
    const results = [];
    for (const sub of subs) {
      try {
        const r = await this.refresh(sub.id);
        results.push({ id: sub.id, ok: true, added: r.added });
      } catch (e) {
        results.push({ id: sub.id, ok: false, error: e.message });
      }
    }
    return results;
  }

  remove(subId) {
    const subs = this.opts.getSubs().filter(s => s.id !== subId);
    this.opts.setSubs(subs);
    // drop its servers too
    const servers = this.opts.getServers().filter(s => s.subId !== subId);
    this.opts.setServers(servers);
    return subs;
  }

  /**
   * A failed attempt, recorded on the subscription as it is stored now (the
   * fetch may have taken a minute): when (`lastTried`) and why (`lastError`).
   * Android keeps the same two (SubRefresh.failed).
   */
  noteFailure(subId, e) {
    try {
      const subs = this.opts.getSubs();
      const sub = subs.find(s => s.id === subId);
      if (!sub) return;
      sub.lastTried = Date.now();
      sub.lastError = String((e && e.message) || e || 'failed').slice(0, 300);
      this.opts.setSubs(subs);
    } catch { /* the store's own failure: the refresh's error is what the caller hears */ }
  }

  /**
   * Refresh, every interval, the subscriptions that are due (autoUpdateDue: the
   * switch on, the last attempt an interval old) — a failed one waits out the
   * interval too, as on Android (plan 06 I9). A refresh that fails is handed to
   * onError — it used to vanish, so a subscription whose server had been
   * blocked for days still looked merely "updated N hours ago".
   */
  startAuto(intervalMinutes = 60) {
    this.stopAuto();
    const maxAgeMs = Math.max(5, Number(intervalMinutes) || 60) * 60 * 1000;
    this.timer = setInterval(() => this.autoTick(maxAgeMs), Math.min(AUTO_TICK_MS, maxAgeMs));
    if (this.timer.unref) this.timer.unref();
  }

  /** One look: every due subscription not already being fetched, refreshed. */
  autoTick(maxAgeMs, now = Date.now()) {
    const subs = this.opts.getSubs().filter(s => s && !this.inFlight.has(s.id) && autoUpdateDue(s, now, maxAgeMs));
    for (const s of subs) {
      this.inFlight.add(s.id);
      this.refresh(s.id).catch((e) => {
        try { if (this.opts.onError) this.opts.onError(s, e); } catch { /* a listener's own failure */ }
      }).finally(() => this.inFlight.delete(s.id));
    }
    return subs.map(s => s.id);
  }

  stopAuto() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  setAutoUpdate(subId, enabled) {
    const subs = this.opts.getSubs();
    const sub = subs.find(s => s.id === subId);
    if (sub) { sub.autoUpdate = enabled; this.opts.setSubs(subs); }
    return sub;
  }

  /** The User-Agent `subId` is fetched with from now on: an id of USER_AGENTS; anything else is refused. */
  setUserAgent(subId, agent) {
    if (!Object.prototype.hasOwnProperty.call(USER_AGENTS, agent)) throw new Error('unknown User-Agent: ' + String(agent).slice(0, 40));
    const subs = this.opts.getSubs();
    const sub = subs.find(s => s.id === subId);
    if (sub) { sub.userAgent = agent; this.opts.setSubs(subs); }
    return sub;
  }
}

function hostnameOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

module.exports = {
  SubscriptionManager, fetchSubscription, reconcileServers, replaceSubServers, fetchUrl, redirectTarget, MAX_BODY_BYTES, serverIdentity,
  USER_AGENTS, DEFAULT_USER_AGENT, userAgentOf, migrateStoredSub, autoUpdateDue, AUTO_TICK_MS
};
