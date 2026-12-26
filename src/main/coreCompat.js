'use strict';
/**
 * One config, the core that runs it.
 *
 * The 2026 cores moved two transports' settings around, release by release,
 * and each move refuses (or silently drops) the shape before it:
 *
 *  - mKCP. Up to 26.1.23 the header and the seed are `kcpSettings.header` /
 *    `.seed`. From 26.1.31 the core REFUSES those two keys ("mkcp header &
 *    seed removed") and takes them as finalmask udp masks: `header-<type>`
 *    plus `mkcp-original` (no seed) or `mkcp-aes128gcm` (the seed as its
 *    password). From 26.6.1 those masks are gone again, folded into one type,
 *    `mkcp-legacy` ({ header } or { value }). From 26.9.30 the old keys are
 *    merely ignored — and a server reached without its seed is never reached.
 *  - Hysteria's port hopping. Up to 26.3.x it is `hysteriaSettings.udphop`;
 *    from 26.3.23 `finalmask.quicParams.udpHop`; from 26.9.9 a udp mask of its
 *    own, `udphop` — and each newer core ignores the older key without a word,
 *    so the hopping just stops.
 *  - XDNS (a DNS tunnel as a finalmask udp mask, `xdns`). Up to 26.10.3 a domain
 *    is `{ name }` and a resolver `{ type: 'udp'|'tcp', settings: { addr } }`;
 *    from 26.10.5 (XTLS/Xray-core#7090) a domain is `{ names: [...] }` and a
 *    resolver `{ addrs: ['1.1.1.1', 'tcp://8.8.8.8:53'] }`. Each core ignores the
 *    other's keys: the config builds, and every dial fails "empty domains".
 *
 * And Xray-PattN's Decoy222 (v1.50.0, D-051): its dialMode grammar changed in
 * 26.12.20 — hellostart, hostname and auto-ipopt are refused there, and hello,
 * swap, a drop left out, transmitfile and 0x are new. src/renderer/dialMode.js
 * forVersion writes a Decoy222 part the way the running core reads it — and
 * leaves its cut3 / cut4 out before 26.12.25, which reads it as a name (D-053).
 *
 * And at the end of 2026 the OUTBOUNDS themselves (v1.48.1):
 *
 *  - Where a proxy outbound keeps its server. The nested form —
 *    `settings.vnext[0]` + `users[0]` (vless, vmess), `settings.servers[0]`
 *    (trojan, shadowsocks, socks, http) — is a load error from Xray-PattN
 *    26.11.30 and in the official core after 26.11.9 (XTLS/Xray-core#7505,
 *    #7599): only the flat form is read, `settings: { address, port, id, … }`.
 *    The flat form is read for every one of those protocols since 25.10.15
 *    (#5144; VLESS since 25.9.10, #5101), so it is what every core from
 *    25.10.15 on gets, and an older one gets the nested form — whichever of
 *    the two the config was written in (the app's own records are nested; a
 *    JSON config from a newer client may be flat).
 *  - Mux. The outbound's own `mux` object is IGNORED from 26.11.24 (#7364) —
 *    a line in the core's log, and no Mux. It is `settings.multiplex` there,
 *    of VLESS and VMess only (Trojan and Shadowsocks have none any more), and
 *    its fields were renamed once more (#4231, Xray-PattN 26.12.14):
 *    `concurrency` / `xudpConcurrency` → `maxInnerConns` / `xudpMaxInnerConns`,
 *    no alias kept. The core ignores a JSON field it does not know, so both
 *    names are written and every core from 26.11.24 reads its own. A `mux` on
 *    any other outbound is dropped there (compatNotes says so for the log).
 *
 * A stored record keeps a link's own terms (kcp: `kcpSettings.header`/`seed`)
 * or the NEWEST core's form (hysteria: the `udphop` mask). Which core runs a
 * config is only known when it is started — the official core, the patterniha
 * fork, a version the user picked in Required files — so this runs then, on
 * the finished config, with that core's version. Masks a link brought in its
 * own `fm` are translated the same way. The patterniha fork's version numbers
 * follow upstream's (it is upstream plus a patch), so one table serves both.
 *
 * Pure: the input is never changed; with nothing to do the same object comes
 * back. An unknown version ('' — the core could not be asked) is taken as the
 * newest: the shape every current download speaks.
 */

const KCP_MASKS_SINCE = '26.1.31';
const KCP_LEGACY_MASK_SINCE = '26.6.1';
const QUIC_PARAMS_SINCE = '26.3.23';
const UDPHOP_MASK_SINCE = '26.9.9';
const XDNS_NAMES_SINCE = '26.10.5';
const FLAT_OUTBOUND_SINCE = '25.10.15';
const MULTIPLEX_SINCE = '26.11.24';

const DialMode = require('../renderer/dialMode');

/** "24.12.31" below "26.3.27", compared as numbers. No x.y.z in it (unknown) is never below anything. */
function below(v, min) {
  const parse = (s) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(s || '')); return m ? m.slice(1, 4).map(Number) : null; };
  const a = parse(v), b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/** A link's mKCP header type → the core's name for it ('' = none). */
const KCP_HEADERS = { srtp: 'srtp', utp: 'utp', 'wechat-video': 'wechat', wechat: 'wechat', dtls: 'dtls', wireguard: 'wireguard', dns: 'dns' };
function kcpHeaderName(t) {
  return KCP_HEADERS[String(t == null ? '' : t).trim().toLowerCase()] || '';
}

const clone = (o) => JSON.parse(JSON.stringify(o));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * An mKCP mask in neutral terms: { crypto: 'original' } / { crypto: 'aes', password }
 * / { header, value }. null for any other mask (noise, header-custom, …).
 */
function readKcpMask(m) {
  if (!isObj(m)) return null;
  const s = isObj(m.settings) ? m.settings : {};
  if (m.type === 'mkcp-original') return { crypto: 'original' };
  if (m.type === 'mkcp-aes128gcm') return { crypto: 'aes', password: String(s.password || '') };
  if (m.type === 'mkcp-legacy') {
    if (s.header) return { header: kcpHeaderName(s.header) || String(s.header).toLowerCase(), value: String(s.value || '') };
    return s.value ? { crypto: 'aes', password: String(s.value) } : { crypto: 'original' };
  }
  const h = /^header-(dns|dtls|srtp|utp|wechat|wireguard)$/.exec(String(m.type || ''));
  if (h) return { header: h[1], value: h[1] === 'dns' ? String(s.domain || '') : '' };
  return null;
}

/** A neutral mKCP mask in the form `version` takes. */
function writeKcpMask(k, version) {
  if (!below(version, KCP_LEGACY_MASK_SINCE)) {
    if (k.crypto === 'original') return { type: 'mkcp-legacy' };
    if (k.crypto === 'aes') return { type: 'mkcp-legacy', settings: { value: k.password } };
    const settings = { header: k.header };
    if (k.header === 'dns' && k.value) settings.value = k.value;
    return { type: 'mkcp-legacy', settings };
  }
  if (k.crypto === 'original') return { type: 'mkcp-original' };
  if (k.crypto === 'aes') return { type: 'mkcp-aes128gcm', settings: { password: k.password } };
  return k.header === 'dns' && k.value
    ? { type: 'header-dns', settings: { domain: k.value } }
    : { type: 'header-' + k.header };
}

/** mKCP: the link's header and seed, and any mKCP masks, in the form this core takes. Mutates `ss`; true when it changed. */
function adaptKcp(ss, version) {
  const ks = isObj(ss.kcpSettings) ? ss.kcpSettings : null;
  const fm = isObj(ss.finalmask) ? ss.finalmask : null;
  const udp = fm && Array.isArray(fm.udp) ? fm.udp : [];
  const hasLegacyKeys = !!ks && ('header' in ks || 'seed' in ks);
  const masks = udp.map(readKcpMask);
  if (!hasLegacyKeys && !masks.some(Boolean)) return false;

  if (below(version, KCP_MASKS_SINCE)) {
    // Before finalmask: the masks' content goes back into kcpSettings.
    if (!masks.some(Boolean)) return false;
    const k = ss.kcpSettings = Object.assign({}, ks);
    for (const m of masks) {
      if (!m) continue;
      if (m.crypto === 'aes') k.seed = m.password;
      else if (m.header) k.header = m.header === 'dns' && m.value ? { type: 'dns', domain: m.value } : { type: m.header === 'wechat' ? 'wechat-video' : m.header };
    }
    const rest = udp.filter((_, i) => !masks[i]);
    if (rest.length) ss.finalmask = Object.assign({}, fm, { udp: rest });
    else if (fm) {
      const others = Object.assign({}, fm); delete others.udp;
      if (Object.keys(others).length) ss.finalmask = others; else delete ss.finalmask;
    }
    return true;
  }

  // The link's own header and seed, as masks — unless the link already brought
  // its masks (`fm`), which say the same thing in the server's own words.
  let list = udp.slice();
  if (hasLegacyKeys) {
    const header = kcpHeaderName(ks.header && typeof ks.header === 'object' ? ks.header.type : ks.header);
    const domain = ks.header && typeof ks.header === 'object' ? String(ks.header.domain || '') : '';
    const seed = String(ks.seed == null ? '' : ks.seed);
    const k = Object.assign({}, ks);
    delete k.header; delete k.seed;
    ss.kcpSettings = k;
    if (!masks.some(Boolean)) {
      // applied first to what is sent: the encryption, then the header
      const synth = [seed ? { type: 'mkcp-aes128gcm', settings: { password: seed } } : { type: 'mkcp-original' }];
      if (header) synth.push(header === 'dns' && domain ? { type: 'header-dns', settings: { domain } } : { type: 'header-' + header });
      list = [...synth, ...list];
    }
  }
  list = list.map((m) => { const k = readKcpMask(m); return k ? writeKcpMask(k, version) : m; });
  ss.finalmask = Object.assign({}, fm, { udp: list });
  return true;
}

/** Hysteria: port hopping (and the bandwidth) where this core reads them. Mutates `ss`; true when it changed. */
function adaptHysteria(ss, version) {
  const fm = isObj(ss.finalmask) ? ss.finalmask : null;
  if (!fm) return false;
  const udp = Array.isArray(fm.udp) ? fm.udp : [];
  const qp = isObj(fm.quicParams) ? fm.quicParams : null;
  const hopIdx = udp.findIndex(m => isObj(m) && m.type === 'udphop');
  const hopMask = hopIdx === -1 ? null : udp[hopIdx];
  const oldHop = qp && isObj(qp.udpHop) ? qp.udpHop : null;
  // the hopping in neutral terms, from whichever form the config has it in
  let hop = null;
  if (hopMask) {
    const s = isObj(hopMask.settings) ? hopMask.settings : {};
    hop = { ports: s.remotePorts, interval: s.interval };
  } else if (oldHop) {
    hop = { ports: oldHop.ports, interval: oldHop.interval };
  }

  if (!below(version, UDPHOP_MASK_SINCE)) {
    if (!oldHop) return false;
    const q = Object.assign({}, qp); delete q.udpHop;
    const out = Object.assign({}, fm);
    if (Object.keys(q).length) out.quicParams = q; else delete out.quicParams;
    if (!hopMask && hop && hop.ports != null && hop.ports !== '') {
      out.udp = [...udp, { type: 'udphop', settings: { mode: 'intervalLocal,intervalRemote', interval: hop.interval != null ? String(hop.interval) : '30', remotePorts: hop.ports } }];
    }
    ss.finalmask = out;
    return true;
  }

  if (!hopMask) return false;
  const out = Object.assign({}, fm, { udp: udp.filter((_, i) => i !== hopIdx) });
  if (!out.udp.length) delete out.udp;
  const legacy = { ports: hop.ports };
  if (hop.interval != null && hop.interval !== '') legacy.interval = hop.interval;
  if (!below(version, QUIC_PARAMS_SINCE)) {
    out.quicParams = Object.assign({}, qp, { udpHop: legacy });
  } else {
    // Before quicParams the hopping and the bandwidth were hysteriaSettings'.
    const hs = ss.hysteriaSettings = Object.assign({}, ss.hysteriaSettings, { udphop: legacy });
    if (qp) {
      if (qp.brutalUp) hs.up = qp.brutalUp;
      if (qp.brutalDown) hs.down = qp.brutalDown;
      if (qp.congestion) hs.congestion = qp.congestion;
      delete out.quicParams;
    }
  }
  if (Object.keys(out).length) ss.finalmask = out; else delete ss.finalmask;
  return true;
}

/** Does this stream carry an XDNS mask? */
function hasXdns(ss) {
  const fm = isObj(ss.finalmask) ? ss.finalmask : null;
  return !!fm && Array.isArray(fm.udp) && fm.udp.some((m) => isObj(m) && m.type === 'xdns');
}

/** A resolver of the newer form ('1.1.1.1', 'tcp://8.8.8.8', '[2606:4700::1111]:53') → the older { type, addr: host:port }. */
function olderResolver(a) {
  const text = String(a == null ? '' : a).trim();
  const m = /^([a-z]+):\/\/(.*)$/i.exec(text);
  const type = m ? m[1].toLowerCase() : 'udp';
  const hp = (m ? m[2] : text).replace(/\/.*$/, '');
  if (/^\[[^\]]*\]:\d+$/.test(hp) || /^[^:]+:\d+$/.test(hp)) return { type, addr: hp };
  if (/^\[[^\]]*\]$/.test(hp)) return { type, addr: hp + ':53' };
  return { type, addr: hp.includes(':') ? `[${hp}]:53` : hp + ':53' };
}

/** XDNS: its domains and resolvers in the form this core reads. Mutates `ss`; true when it changed. */
function adaptXdns(ss, version) {
  const fm = ss.finalmask;
  const plural = !below(version, XDNS_NAMES_SINCE);
  let changed = false;
  const udp = fm.udp.map((m) => {
    if (!isObj(m) || m.type !== 'xdns' || !isObj(m.settings)) return m;
    const st = m.settings;
    const domains = Array.isArray(st.domains) ? st.domains : [];
    const resolvers = Array.isArray(st.resolvers) ? st.resolvers : [];
    let next;
    if (plural) {
      const oldDomain = (d) => isObj(d) && d.name != null && d.names == null;
      const oldResolver = (r) => isObj(r) && r.addrs == null && (r.type != null || isObj(r.settings));
      if (!domains.some(oldDomain) && !resolvers.some(oldResolver)) return m;
      next = Object.assign({}, st, {
        domains: domains.map((d) => {
          if (!oldDomain(d)) return d;
          const o = Object.assign({}, d, { names: [String(d.name)] });
          delete o.name;
          return o;
        }),
        resolvers: resolvers.map((r) => {
          if (!oldResolver(r)) return r;
          const addr = isObj(r.settings) && r.settings.addr != null ? String(r.settings.addr) : '';
          return { addrs: addr ? [`${String(r.type || 'udp').toLowerCase()}://${addr}`] : [] };
        })
      });
    } else {
      const newDomain = (d) => isObj(d) && Array.isArray(d.names);
      const newResolver = (r) => isObj(r) && Array.isArray(r.addrs);
      if (!domains.some(newDomain) && !resolvers.some(newResolver)) return m;
      next = Object.assign({}, st, {
        domains: domains.flatMap((d) => {
          if (!newDomain(d)) return [d];
          const rest = Object.assign({}, d);
          delete rest.names;
          return d.names.map((n) => Object.assign({ name: String(n) }, rest));
        }),
        resolvers: resolvers.flatMap((r) => {
          if (!newResolver(r)) return [r];
          return r.addrs.map((a) => { const o = olderResolver(a); return { type: o.type, settings: { addr: o.addr } }; });
        })
      });
    }
    changed = true;
    return Object.assign({}, m, { settings: next });
  });
  if (changed) ss.finalmask = Object.assign({}, fm, { udp });
  return changed;
}

/* ------------------------- the outbound's own shape ------------------------- */

/** The protocols whose server sits in `vnext` (with a user) and those whose server sits in `servers`. */
const VNEXT = new Set(['vless', 'vmess']);
const SERVERS = new Set(['trojan', 'shadowsocks', 'socks', 'http']);
/** socks and http keep the account in `servers[0].users[0]`; trojan and shadowsocks in the server itself. */
const SERVER_USERS = new Set(['socks', 'http']);
/** The only outbounds with Mux from MULTIPLEX_SINCE on. */
const MULTIPLEX = VNEXT;
/** What the core takes for an enabled mux that names no concurrency (its own default, app/proxyman). */
const MUX_DEFAULT = 8;

/** A protocol name as the core compares it (lower case: a hand-written "VLESS" is the same outbound). */
const proto = (o) => String((o && o.protocol) || '').toLowerCase();
const only = (l) => (Array.isArray(l) && l.length === 1 && isObj(l[0]) ? l[0] : null);
const without = (o, ...keys) => { const c = Object.assign({}, o); for (const k of keys) delete c[k]; return c; };

/**
 * The flat settings of a nested outbound; null when it is not nested, or not
 * in the one shape that has a flat form: exactly one server, at most one user
 * (the app never writes more — a config that does is left for the core to
 * speak about).
 */
function flatSettings(o) {
  const st = isObj(o && o.settings) ? o.settings : null;
  if (!st) return null;
  if (VNEXT.has(proto(o))) {
    if (!('vnext' in st)) return null;
    const peer = only(st.vnext);
    if (!peer || (peer.users != null && !(Array.isArray(peer.users) && peer.users.length <= 1))) return null;
    const user = Array.isArray(peer.users) && isObj(peer.users[0]) ? peer.users[0] : {};
    return Object.assign(without(st, 'vnext'), without(peer, 'users'), user);
  }
  if (SERVERS.has(proto(o))) {
    if (!('servers' in st)) return null;
    const peer = only(st.servers);
    if (!peer) return null;
    if (!SERVER_USERS.has(proto(o))) return Object.assign(without(st, 'servers'), peer);
    if (peer.users != null && !(Array.isArray(peer.users) && peer.users.length <= 1)) return null;
    const user = Array.isArray(peer.users) && isObj(peer.users[0]) ? peer.users[0] : {};
    return Object.assign(without(st, 'servers'), without(peer, 'users'), user);
  }
  return null;
}

/** The nested settings of a flat outbound; null when it is not flat (or not one of the six protocols). */
function nestedSettings(o) {
  const st = isObj(o && o.settings) ? o.settings : null;
  if (!st || st.address == null || 'vnext' in st || 'servers' in st) return null;
  const peer = { address: st.address, port: st.port };
  if (VNEXT.has(proto(o))) {
    // everything else is the user's (id, flow, encryption, security, level, email, …) — but the Mux, which stays the outbound's
    const user = without(st, 'address', 'port', 'multiplex');
    const out = { vnext: [Object.assign(peer, { users: [user] })] };
    if ('multiplex' in st) out.multiplex = st.multiplex;
    return out;
  }
  if (!SERVERS.has(proto(o))) return null;
  if (!SERVER_USERS.has(proto(o))) return { servers: [Object.assign({}, st)] };
  // socks, http: the account is user / pass (+ level, email); what else the settings hold (http's headers) stays theirs
  const ACCOUNT = ['user', 'pass', 'level', 'email'];
  const rest = without(st, 'address', 'port', ...ACCOUNT);
  if (st.user != null && st.user !== '') {
    const user = {};
    for (const k of ACCOUNT) if (k in st) user[k] = st[k];
    peer.users = [user];
  }
  return Object.assign(rest, { servers: [peer] });
}

/**
 * An outbound in the NESTED form — `vnext` / `servers` — whatever form it came
 * in: the form every stored record has and every reader of one expects
 * (the server editor's paths, the share links, the sing-box builder). A flat
 * `settings.multiplex` comes back as the outbound's `mux`. The same object
 * when there is nothing to do; never changes its input.
 */
function nestOutbound(o) {
  if (!isObj(o)) return o;
  const st = nestedSettings(o);
  const mp = isObj(o.settings) && isObj(o.settings.multiplex) && MULTIPLEX.has(proto(o)) ? o.settings.multiplex : null;
  if (!st && !mp) return o;
  const out = Object.assign({}, o, { settings: without(st || o.settings, 'multiplex') });
  const mux = mp && !('mux' in o) ? muxOf(mp) : null;
  if (mux) out.mux = mux;
  return clone(out);
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The reuse limits of the newest multiplex (26.12.14): carried both ways, so a round trip through `mux` keeps them (older cores ignore them). */
const REUSE = ['maxReuseTimes', 'xudpMaxReuseTimes'];

/** `settings.multiplex` (either generation of names) → the outbound-level `mux` of the cores before it; null when it muxes nothing. */
function muxOf(mp) {
  const c = num(mp.maxInnerConns != null ? mp.maxInnerConns : mp.concurrency);
  const x = num(mp.xudpMaxInnerConns != null ? mp.xudpMaxInnerConns : mp.xudpConcurrency);
  if (!(c > 0) && !(x > 0)) return null;
  // the old `mux`: a negative concurrency keeps TCP out of the mux (and a negative xudpConcurrency, UDP)
  const mux = { enabled: true, concurrency: c > 0 ? c : -1 };
  if (x != null) mux.xudpConcurrency = x > 0 ? x : -1;
  if (mp.xudpProxyUDP443) mux.xudpProxyUDP443 = String(mp.xudpProxyUDP443);
  for (const k of REUSE) if (num(mp[k]) != null) mux[k] = num(mp[k]);
  return mux;
}

/**
 * An outbound-level `mux` → `settings.multiplex` under both generations of
 * names; null for one that is off. The new core takes 0 for "this kind of
 * traffic outside the mux" and REFUSES a negative, which the old `mux` used for
 * the same: so a negative becomes 0, and an enabled mux with no concurrency is
 * the old core's default, 8. A mux with only UDP in it stays one.
 */
function multiplexOf(mux) {
  if (!isObj(mux) || !mux.enabled) return null;
  const c = num(mux.concurrency);
  const conns = c == null || c === 0 ? MUX_DEFAULT : (c < 0 ? 0 : c);
  const x = num(mux.xudpConcurrency);
  const xudp = x == null ? null : (x < 0 ? 0 : x);
  if (!(conns > 0) && !(xudp > 0)) return null;
  const mp = { concurrency: conns, maxInnerConns: conns };
  if (xudp != null) { mp.xudpConcurrency = xudp; mp.xudpMaxInnerConns = xudp; }
  if (mux.xudpProxyUDP443) mp.xudpProxyUDP443 = String(mux.xudpProxyUDP443);
  for (const k of REUSE) if (num(mux[k]) != null && num(mux[k]) >= 0) mp[k] = num(mux[k]);
  return mp;
}

/** A `settings.multiplex` someone else wrote, under both generations of names. The same object when it has both. */
function bothNames(mp) {
  const out = Object.assign({}, mp);
  for (const [a, b] of [['concurrency', 'maxInnerConns'], ['xudpConcurrency', 'xudpMaxInnerConns']]) {
    if (out[a] != null && out[b] == null) out[b] = out[a];
    else if (out[b] != null && out[a] == null) out[a] = out[b];
  }
  return Object.keys(out).length === Object.keys(mp).length ? mp : out;
}

/** A mux that puts something through it: TCP (concurrency not negative) or UDP (a positive xudpConcurrency). */
const muxOn = (o) => isObj(o) && isObj(o.mux) && !!o.mux.enabled && (!(num(o.mux.concurrency) < 0) || num(o.mux.xudpConcurrency) > 0);

/** Where the server sits, and where the Mux is said, for this core. Mutates `o`; true when it changed. */
function adaptShape(o, version) {
  let changed = false;
  const flat = !below(version, FLAT_OUTBOUND_SINCE);
  const st = flat ? flatSettings(o) : nestedSettings(o);
  if (st) { o.settings = st; changed = true; }

  if (!below(version, MULTIPLEX_SINCE)) {
    if ('mux' in o) {
      const mp = MULTIPLEX.has(proto(o)) ? multiplexOf(o.mux) : null;
      delete o.mux;
      // a multiplex the config itself says wins over the mux beside it
      if (mp && !(isObj(o.settings) && isObj(o.settings.multiplex))) o.settings = Object.assign({}, o.settings, { multiplex: mp });
      changed = true;
    }
    if (MULTIPLEX.has(proto(o)) && isObj(o.settings) && isObj(o.settings.multiplex)) {
      const mp = bothNames(o.settings.multiplex);
      if (mp !== o.settings.multiplex) { o.settings.multiplex = mp; changed = true; }
    }
  } else if (MULTIPLEX.has(proto(o)) && isObj(o.settings) && isObj(o.settings.multiplex)) {
    const mux = 'mux' in o ? null : muxOf(o.settings.multiplex);
    o.settings = without(o.settings, 'multiplex');
    if (mux) o.mux = mux;
    changed = true;
  }
  return changed;
}

/** Does this outbound's shape depend on the core? One of the six protocols naming a server (or a multiplex), or anything carrying a `mux`. */
function shaped(o) {
  if (!isObj(o)) return false;
  if ('mux' in o) return true;
  const st = o.settings;
  if (!isObj(st) || !(VNEXT.has(proto(o)) || SERVERS.has(proto(o)))) return false;
  return 'vnext' in st || 'servers' in st || st.address != null || 'multiplex' in st;
}

/** Does this stream carry a Decoy222 dialMode — whose grammar is the core's (dialMode.js forVersion)? */
function hasDecoy(ss) {
  return isObj(ss) && isObj(ss.sockopt) && typeof ss.sockopt.dialMode === 'string' && DialMode.namesDecoy(ss.sockopt.dialMode);
}

/** The version a Decoy222 is written for: an unknown one is the newest, as everywhere here. */
const decoyVersion = (version) => (/\d+\.\d+\.\d+/.test(String(version || '')) ? version : DialMode.SINCE.cut);

/** A Decoy222 dialMode in the grammar of the core of `version`. Mutates `ss`; true when it changed. */
function adaptDialMode(ss, version) {
  const dm = ss.sockopt.dialMode;
  const said = DialMode.forVersion(dm, decoyVersion(version));
  if (said === dm) return false;
  ss.sockopt = Object.assign({}, ss.sockopt, { dialMode: said });
  return true;
}

/** Does this outbound hold anything adaptForCore may rewrite? */
function touches(o) {
  if (shaped(o)) return true;
  const ss = o && o.streamSettings;
  if (!isObj(ss)) return false;
  const net = String(ss.network || '').toLowerCase();
  return net === 'kcp' || net === 'mkcp' || net === 'hysteria' || hasXdns(ss) || hasDecoy(ss);
}

/**
 * The config, in the form the core of `version` takes. Every outbound is
 * looked at — its server and its Mux, then its streamSettings; anything else
 * is left as it is.
 */
function adaptForCore(config, version) {
  if (!config || !Array.isArray(config.outbounds)) return config;
  if (!config.outbounds.some(touches)) return config;
  const out = clone(config);
  let changed = false;
  for (const o of out.outbounds) {
    if (!touches(o)) continue;
    if (shaped(o)) changed = adaptShape(o, version) || changed;
    const ss = o.streamSettings;
    if (!isObj(ss)) continue;
    const net = String(ss.network || '').toLowerCase();
    if (net === 'hysteria') changed = adaptHysteria(ss, version) || changed;
    else if (net === 'kcp' || net === 'mkcp') changed = adaptKcp(ss, version) || changed;
    if (hasXdns(ss)) changed = adaptXdns(ss, version) || changed;
    if (hasDecoy(ss)) changed = adaptDialMode(ss, version) || changed;
  }
  return changed ? out : config;
}

/**
 * What adaptForCore changes or takes away that the user would otherwise miss,
 * as lines for the log: a Mux on an outbound the core of `version` has none
 * for (Trojan, Shadowsocks — from MULTIPLEX_SINCE on); a Decoy222 written in
 * another grammar for it. [] when there is nothing.
 */
function compatNotes(config, version) {
  if (!config || !Array.isArray(config.outbounds)) return [];
  const notes = [];
  const v = /\d+\.\d+\.\d+/.test(String(version || '')) ? ' ' + version : '';
  const lost = below(version, MULTIPLEX_SINCE) ? [] : config.outbounds.filter((o) => muxOn(o) && !MULTIPLEX.has(proto(o)));
  if (lost.length) {
    const names = [...new Set(lost.map((o) => `${o.tag || '?'} (${o.protocol})`))];
    notes.push(`Mux is left off for ${names.join(', ')}: this core${v} has Mux for VLESS and VMess only (Xray ${MULTIPLEX_SINCE} and later)`);
  }
  for (const o of config.outbounds) {
    const ss = isObj(o) ? o.streamSettings : null;
    if (!hasDecoy(ss)) continue;
    const dm = ss.sockopt.dialMode;
    const said = DialMode.forVersion(dm, decoyVersion(version));
    if (said === dm) continue;
    const p = DialMode.parse(dm);
    // a cut left out is the only change a 26.12.20 needs; an older core's words changed as well
    const uncut = !!(p && p.decoy && p.decoy.cut) && !below(decoyVersion(version), DialMode.SINCE.decoy2);
    notes.push(`${o.tag || '?'}: dialMode "${dm.trim()}" is written "${said.trim()}" for this core${v} — ${uncut
      ? `${p.decoy.cut} is Xray-PattN ${DialMode.SINCE.cut}'s and newer` : `Xray-PattN changed Decoy222's words in ${DialMode.SINCE.decoy2}`}`);
  }
  return notes;
}

/** Does this config hold anything adaptForCore may rewrite? (Callers skip asking the core its version otherwise.) */
function needsCoreVersion(config) {
  return !!config && Array.isArray(config.outbounds) && config.outbounds.some(touches);
}

module.exports = {
  adaptForCore, needsCoreVersion, compatNotes, nestOutbound, kcpHeaderName,
  KCP_MASKS_SINCE, KCP_LEGACY_MASK_SINCE, QUIC_PARAMS_SINCE, UDPHOP_MASK_SINCE, XDNS_NAMES_SINCE,
  FLAT_OUTBOUND_SINCE, MULTIPLEX_SINCE
};
