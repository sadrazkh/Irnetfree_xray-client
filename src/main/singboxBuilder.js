'use strict';
/**
 * Translate one server (our internal Xray-shaped model) into a sing-box config.
 *
 * Used only for configs whose per-config engine is 'sing-box'. sing-box is run
 * as an alternate core (see engines.js) for its stronger anti-DPI TLS stack:
 * uTLS (a realistic "fake" ClientHello fingerprint), TLS fragmentation, ECH,
 * Reality. To keep the rest of the app untouched, sing-box exposes the SAME
 * local SOCKS/HTTP inbounds on the SAME ports the Xray config would — so TUN
 * (tun2socks), the system proxy, the kill switch and entry-address logic all
 * keep working. (Live traffic stats come from Xray's API and are simply absent
 * for sing-box configs.)
 *
 * Scope: single-server proxying (vless/vmess/trojan/shadowsocks/socks/http,
 * hysteria2) with tcp/ws/grpc/http/httpupgrade transport and tls/reality (and
 * ECH). WireGuard, kcp/xhttp and chains stay on Xray (the caller falls back).
 * Throws `UnsupportedEngineConfig` when it can't translate, so the caller can
 * fall back to the default core — except for TUIC and AnyTLS, which only
 * sing-box has (engineChoice.isSingboxOnly): for those the caller refuses the
 * connect, saying why, instead.
 */

const { ssPluginOf } = require('./parser');
const { applyDirectPortsSingbox } = require('./directPorts');
const { takesCut } = require('./helloCut');
const { spoofTlsFields } = require('./sniSpoof');

class UnsupportedEngineConfig extends Error {}

/**
 * sing-box's own hello cut: `tls.record_fragment` (1.12+) writes the ClientHello
 * as several TLS records in one go — what the app's `tlshello,100-200,0` dialer
 * does on Xray (helloCut.js). Measured on sing-box 1.14.4 against a real Xray
 * reader (sniffing on, Route Only off) with a relay putting the TCP segments
 * back together, as a tunnel's far end does: a whole hello was read and the
 * real site dialled; `tls.fragment` passed only while its pieces arrived
 * 500 ms apart and died once they were one write again; `record_fragment`
 * passed with the whole hello in one write, and the real site was never
 * dialled. So this, never `fragment`, is the cut here.
 *
 * `cutHello` (the path reads names: main.js pathCut) and the same conditions as
 * Xray's (takesCut: a config with its own fragment, ECH, a dial mode or a hop in
 * front of it keeps what it has). Written only for a sing-box known to take the
 * field — one that does not refuses the whole config at load (`sing-box check`
 * on 1.14.4: unknown field) — by the binary's version (`singboxVersion`,
 * tunSingbox.singboxVersionOf), as dns_mode is; unknown: left out.
 */
const RECORD_FRAGMENT_SINCE = [1, 12];
function singboxRecordFragment(version) {
  const m = /(\d+)\.(\d+)\.\d+/.exec(String(version == null ? '' : version));
  if (!m) return false;
  const major = Number(m[1]), minor = Number(m[2]);
  return major > RECORD_FRAGMENT_SINCE[0] || (major === RECORD_FRAGMENT_SINCE[0] && minor >= RECORD_FRAGMENT_SINCE[1]);
}
/** Does this build cut the hello of `ob` (an Xray-shaped outbound; `ss` the stream settings it is judged by)? */
function cutsHello(s, ob, ss) {
  return !!(s && s.cutHello && singboxRecordFragment(s.singboxVersion) && takesCut(Object.assign({}, ob, { streamSettings: ss })));
}

function buildSingboxConfig(server, settings) {
  const s = Object.assign({ socksPort: 30808, httpPort: 30809, allowLan: false, logLevel: 'warning' }, settings || {});
  const listen = s.allowLan ? '0.0.0.0' : '127.0.0.1';

  const outbound = translateOutbound(server, 'proxy', s);

  const inbounds = [{ type: 'socks', tag: 'socks-in', listen, listen_port: s.socksPort }];
  // a latency test asks for SOCKS alone (httpPort 0): the HTTP port is the live connection's
  if (s.httpPort) inbounds.push({ type: 'http', tag: 'http-in', listen, listen_port: s.httpPort });

  // Explicit DNS via the `direct` outbound. sing-box is a Go binary and on
  // Android can't read the system resolver, so without this the server domain
  // fails to resolve and nothing connects. Resolving through `direct` also keeps
  // the lookup off the tunnel (no chicken-and-egg with the proxy).
  // First remote resolver, in sing-box's own shape (DoH → https, IP → udp).
  const remote = Array.isArray(s.dnsRemote) ? s.dnsRemote : (Array.isArray(s.dns) ? s.dns : []);
  const first = String((remote.find(v => v && String(v).trim()) || '1.1.1.1')).trim();
  const dnsServer = singboxDnsServer(first);

  // the ports that leave outside the VPN (directPorts.js) — none: nothing changes
  return applyDirectPortsSingbox({
    log: { level: singboxLogLevel(s.logLevel), timestamp: false },
    dns: {
      servers: [dnsServer],
      final: 'dns-direct'
    },
    inbounds,
    outbounds: [
      outbound,
      { type: 'direct', tag: 'direct' }
    ],
    // Resolve outbound server domains with dns-direct (an IP server, reached
    // without the proxy) so there's no resolve→proxy→resolve loop.
    route: { final: 'proxy', default_domain_resolver: 'dns-direct' }
  }, s);
}

function singboxLogLevel(x) {
  const v = String(x || 'warning').toLowerCase();
  if (v === 'warning') return 'warn';
  if (['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'panic'].includes(v)) return v;
  return 'warn';
}

/** Our Xray-shaped server model -> one sing-box outbound object. `opts`: { cutHello, singboxVersion } (cutsHello), { modules, sniSpoofRandom } (spoofHello). */
function translateOutbound(server, tag, opts) {
  const ob = server.outbound || {};
  const proto = server.protocol;
  const server_addr = server.address;
  const server_port = server.port;
  const ss = ob.streamSettings || {};

  const base = { tag, server: server_addr, server_port };
  let out;

  // Xray-PattN's Decoy222 SNI spoof (dialModeGate.js): sing-box has no dialMode, and translated without it the
  // spoof the record asked for would be gone without a word — it runs on Xray (PattN), as what sing-box cannot carry does
  if (ss.sockopt && typeof ss.sockopt.dialMode === 'string' && /decoy222/i.test(ss.sockopt.dialMode)) {
    throw new UnsupportedEngineConfig('sing-box: Decoy222 (Xray-PattN’s dialMode) is not supported (use Xray-PattN)');
  }

  if (proto === 'vless') {
    const u = user(ob);
    // Xray's VLESS Encryption (mlkem768x25519plus): sing-box has no such
    // thing — dialled without it the server would never answer
    if (u.encryption && u.encryption !== 'none') throw new UnsupportedEngineConfig('sing-box: VLESS Encryption is not supported (use Xray)');
    out = Object.assign({ type: 'vless', uuid: u.id || '', flow: u.flow || undefined }, base);
    // sing-box needs packet_encoding for vless UDP; xrudp is the common default
    out.packet_encoding = 'xudp';
  } else if (proto === 'vmess') {
    const u = user(ob);
    out = Object.assign({ type: 'vmess', uuid: u.id || '', security: u.security || 'auto', alter_id: u.alterId || 0 }, base);
  } else if (proto === 'trojan') {
    const srv = firstServer(ob);
    out = Object.assign({ type: 'trojan', password: srv.password || '' }, base);
  } else if (proto === 'shadowsocks') {
    const srv = firstServer(ob);
    out = Object.assign({ type: 'shadowsocks', method: srv.method || '', password: srv.password || '' }, base);
    // A plugin's transport (parser.ssStream) goes back to being the plugin:
    // sing-box runs obfs-local and v2ray-plugin itself, and its Shadowsocks
    // takes no transport or TLS of its own.
    const plugin = ssPluginOf(ss);
    if (plugin) {
      const i = plugin.indexOf(';');
      out.plugin = i === -1 ? plugin : plugin.slice(0, i);
      if (i !== -1) out.plugin_opts = plugin.slice(i + 1);
    } else if ((ss.network && !['tcp', 'raw'].includes(String(ss.network).toLowerCase())) || (ss.security && ss.security !== 'none')) {
      throw new UnsupportedEngineConfig(`sing-box: Shadowsocks over '${ss.network}'/${ss.security || 'none'} is not supported (use Xray)`);
    }
    return prune(out);
  } else if (proto === 'socks') {
    const srv = firstServer(ob);
    const cred = (srv.users && srv.users[0]) || {};
    out = Object.assign({ type: 'socks', version: '5' }, base);
    if (cred.user) { out.username = cred.user; out.password = cred.pass || ''; }
  } else if (proto === 'http') {
    const srv = firstServer(ob);
    const cred = (srv.users && srv.users[0]) || {};
    out = Object.assign({ type: 'http' }, base);
    if (cred.user) { out.username = cred.user; out.password = cred.pass || ''; }
  } else if (proto === 'hysteria2') {
    return translateHysteria2(server, tag);
  } else if (proto === 'tuic') {
    return translateTuic(server, tag);
  } else if (proto === 'anytls') {
    return translateAnytls(server, tag, opts);
  } else {
    throw new UnsupportedEngineConfig(`sing-box: protocol '${proto}' not supported (use Xray)`);
  }

  const tls = translateTls(ss, server_addr, server.certPin);
  if (tls) {
    // sing-box (1.12+) splits the ClientHello itself: the link's fragment
    // setting asks for exactly that. Its sizes and delays are Xray's knobs;
    // sing-box picks its own.
    if (ob._fragment) tls.fragment = true;
    // the path reads names: the hello as several records (cutsHello) — a config with its own fragment keeps its own
    if (cutsHello(opts, ob, ss)) tls.record_fragment = true;
    spoofHello(tls, server, opts);
    out.tls = tls;
  }

  // Reject transports sing-box can't express so the caller falls back to Xray
  // instead of silently dialing plain TCP (which would just fail to connect).
  const net = (ss.network || 'tcp').toLowerCase();
  if (!['tcp', 'raw', 'ws', 'grpc', 'http', 'h2', 'httpupgrade'].includes(net)) {
    throw new UnsupportedEngineConfig(`sing-box: '${net}' transport not supported (use Xray)`);
  }
  // RAW's HTTP header obfuscation has no sing-box counterpart: dialled as
  // plain TCP it would only fail. Xray carries it.
  const hdr = ss.tcpSettings && ss.tcpSettings.header;
  if ((net === 'tcp' || net === 'raw') && hdr && hdr.type === 'http') {
    throw new UnsupportedEngineConfig('sing-box: the TCP HTTP header is not supported (use Xray)');
  }
  const transport = translateTransport(ss);
  if (transport) out.transport = transport;

  // strip undefined keys so the JSON is clean
  return prune(out);
}

/**
 * Hysteria2 — our record keeps it in the Xray core's shape (parser.js); this
 * is sing-box's: the password, the salamander obfuscation, port hopping as a
 * list of `from:to` ranges, the bandwidth in Mbps.
 */
function translateHysteria2(server, tag) {
  const ob = server.outbound || {};
  const ss = ob.streamSettings || {};
  const fm = ss.finalmask || {};
  const masks = Array.isArray(fm.udp) ? fm.udp : [];
  const sal = masks.find(m => m && m.type === 'salamander');
  const hop = masks.find(m => m && m.type === 'udphop');
  const qp = fm.quicParams || {};
  const out = {
    type: 'hysteria2', tag,
    server: server.address,
    server_port: server.port,
    password: (ss.hysteriaSettings && ss.hysteriaSettings.auth) || ''
  };
  const ports = hop && hop.settings ? String(hop.settings.remotePorts || '').split(',').map(p => p.trim()).filter(Boolean) : [];
  if (ports.length) {
    // sing-box takes `server_ports` instead of server_port, each a range
    out.server_ports = ports.map(p => (p.includes('-') ? p.replace('-', ':') : `${p}:${p}`));
    delete out.server_port;
    const iv = parseInt(String(hop.settings.interval || ''), 10);
    if (iv > 0) out.hop_interval = iv + 's';
  }
  if (sal && sal.settings && sal.settings.password) out.obfs = { type: 'salamander', password: sal.settings.password };
  const mbps = (v) => { const m = /^(\d+(?:\.\d+)?)\s*m/i.exec(String(v || '')); return m ? Math.round(Number(m[1])) : 0; };
  if (mbps(qp.brutalUp)) out.up_mbps = mbps(qp.brutalUp);
  if (mbps(qp.brutalDown)) out.down_mbps = mbps(qp.brutalDown);
  const tls = translateTls(ss, server.address, server.certPin) || { enabled: true, server_name: server.address };
  // QUIC: no uTLS fingerprint, and the ALPN is Hysteria's own unless the link named one
  delete tls.utls;
  out.tls = tls;
  return prune(out);
}

/**
 * TUIC (v5) — sing-box's alone (engineChoice.isSingboxOnly). The record keeps
 * Xray's shape (parser.js): servers[0] carries the uuid, the password and
 * TUIC's own knobs, '' / false where sing-box's default applies (cubic,
 * native, no 0-RTT, its 10 s heartbeat). QUIC: no uTLS, and the ALPN is h3
 * unless the link named one — what a TUIC server expects. A pinned
 * certificate throws, as everywhere here (translateTls): the caller says so,
 * and there is no Xray to fall back to.
 */
function translateTuic(server, tag) {
  const ob = server.outbound || {};
  const ss = ob.streamSettings || {};
  const srv = firstServer(ob);
  const out = { type: 'tuic', tag, server: server.address, server_port: server.port, uuid: srv.uuid || '', password: srv.password || '' };
  if (['bbr', 'cubic', 'new_reno'].includes(srv.congestionControl)) out.congestion_control = srv.congestionControl;
  if (['native', 'quic'].includes(srv.udpRelayMode)) out.udp_relay_mode = srv.udpRelayMode;
  if (srv.zeroRtt === true) out.zero_rtt_handshake = true;
  if (/^\d+(\.\d+)?(ms|s|m|h)$/.test(String(srv.heartbeat || ''))) out.heartbeat = srv.heartbeat;
  const tls = translateTls(Object.assign({}, ss, { security: 'tls' }), server.address, server.certPin);
  delete tls.utls;
  if (!tls.alpn) tls.alpn = ['h3'];
  if (ss.tlsSettings && ss.tlsSettings.disableSni) tls.disable_sni = true;
  out.tls = tls;
  return prune(out);
}

/**
 * AnyTLS (sing-box 1.12+) — TLS over TCP, so uTLS as for any TLS outbound
 * here, and the link's fragment as sing-box's own ClientHello split. Its
 * idle-session knobs are left at sing-box's defaults.
 */
function translateAnytls(server, tag, opts) {
  const ob = server.outbound || {};
  const ss = Object.assign({}, ob.streamSettings || {}, { security: 'tls' });
  const out = { type: 'anytls', tag, server: server.address, server_port: server.port, password: firstServer(ob).password || '' };
  const tls = translateTls(ss, server.address, server.certPin);
  if (ob._fragment) tls.fragment = true;
  if (cutsHello(opts, ob, ss)) tls.record_fragment = true;   // TLS over TCP: cut like any other (cutsHello)
  spoofHello(tls, server, opts);
  out.tls = tls;
  return prune(out);
}

/**
 * SNI spoof (src/main/sniSpoof.js): sing-box 1.14's `tls.spoof` — one of the
 * record's names, picked at random per build — and `tls.spoof_method` where
 * the record names one other than sing-box's default. Written only when the
 * extension is installed in `opts.modules` and the record asks for it; off,
 * nothing is touched. `opts.sniSpoofRandom` (a number in [0, 1)) fixes the
 * pick for a test. The caller makes sure the binary is 1.14+ and the process
 * elevated (main.js / service.js) — an older sing-box refuses the field.
 */
function spoofHello(tls, server, opts) {
  const fields = spoofTlsFields(server, opts, opts && opts.sniSpoofRandom);
  if (!fields) return;
  // the patterniha core's masks have no sing-box form: a spoofing config that carries them is refused, never run without them
  const ob = (server && server.outbound) || {};
  const ss = ob.streamSettings || {};
  if (ob._noise || ss.finalmask || ss.finalMask || (ss.sockopt && ss.sockopt.dialMode)) {
    throw new UnsupportedEngineConfig('sing-box: SNI spoof runs on sing-box, which has none of this config’s patterniha masks (noise, final mask or dial mode) — turn one or the other off');
  }
  Object.assign(tls, fields);
}

/**
 * A certificate pin is a promise that no other certificate is taken: the
 * link's `pcs` (pinnedPeerCertSha256: the SHA-256 of the certificate) or `vcn`
 * (verifyPeerCertByName: the certificate checked against another name), or
 * the one learnt on first use (server.certPin, certPin.js — the Xray config
 * merges it into pinnedPeerCertSha256). sing-box can keep none of them: it
 * pins a PUBLIC KEY (certificate_public_key_sha256), not a certificate, and
 * has nothing like `vcn`. Skipping its check instead — as this did until
 * v1.35.1 — accepted ANY certificate on a pinned server: a man in the middle
 * unnoticed. So such a server is not sing-box's: this throws, and the caller
 * runs it on Xray, which keeps all three, and says why in the connect log
 * (main.js / service.js "— using Xray"; a ping measures it on Xray too).
 * Every protocol this file translates runs on Xray but TUIC and AnyTLS, which
 * have no other core: a pinned one of those cannot run at all, and the
 * connect says so by name (engineChoice.singboxOnlyError 'pin'). Not a pin:
 * `allowInsecure` alone (the Hysteria2 that asked for it with no pin is
 * sing-box's on purpose — engineChoice.needsInsecureCore — and so is a TUIC
 * or AnyTLS one: certPin.wantsPin never learns a pin for them).
 */
function pinnedTls(t, certPin) {
  return !!(String(t.pinnedPeerCertSha256 || '').trim() || String(t.verifyPeerCertByName || '').trim() || String(certPin || '').trim());
}

function translateTls(ss, addr, certPin) {
  const security = (ss.security || 'none').toLowerCase();
  if (security !== 'tls' && security !== 'reality') return null;

  const t = ss.tlsSettings || ss.realitySettings || {};
  if (security === 'tls' && pinnedTls(t, certPin)) {
    throw new UnsupportedEngineConfig('this server\'s certificate is pinned (pcs, vcn or pinned on first use), and sing-box could only check it by accepting any certificate');
  }
  const tls = { enabled: true };
  tls.server_name = t.serverName || addr;
  if (t.allowInsecure) tls.insecure = true;
  const alpn = normalizeAlpn(t.alpn);
  if (alpn.length) tls.alpn = alpn;

  // uTLS = a realistic (mimicked) ClientHello fingerprint.
  const fp = t.fingerprint || 'chrome';
  tls.utls = { enabled: true, fingerprint: fp };

  if (security === 'reality') {
    const r = ss.realitySettings || {};
    tls.reality = { enabled: true, public_key: r.publicKey || '', short_id: r.shortId || '' };
  }
  const ech = security === 'tls' ? singboxEch(t.echConfigList) : null;
  if (ech) tls.ech = ech;
  return tls;
}

/**
 * Encrypted Client Hello in sing-box's terms. A base64 ECHConfigList goes in
 * as the PEM block sing-box reads; the DNS form (`name+udp://1.1.1.1`) has
 * sing-box look the HTTPS record up itself — of `name` (query_server_name),
 * through its own resolver (the `dns-direct` server of this config): it has no
 * way to name a resolver per outbound.
 */
function singboxEch(list) {
  const s = String(list || '').trim();
  if (!s) return null;
  const sep = s.indexOf('://');
  if (sep === -1) {
    return { enabled: true, config: ['-----BEGIN ECH CONFIGS-----', s, '-----END ECH CONFIGS-----'] };
  }
  const plus = s.indexOf('+');
  const ech = { enabled: true };
  if (plus > 0 && plus < sep) ech.query_server_name = s.slice(0, plus);
  return ech;
}

function translateTransport(ss) {
  const net = (ss.network || 'tcp').toLowerCase();
  if (net === 'ws') {
    const w = ss.wsSettings || {};
    const tr = { type: 'ws' };
    // `/path?ed=2048` is Xray's early data: sing-box wants it spelt out
    let p = w.path || '';
    const ed = /[?&]ed=(\d+)/.exec(p);
    if (ed) {
      p = p.replace(/([?&])ed=\d+&?/, '$1').replace(/[?&]$/, '');
      tr.max_early_data = parseInt(ed[1], 10);
      tr.early_data_header_name = 'Sec-WebSocket-Protocol';
    }
    if (p) tr.path = p;
    const host = w.host || (w.headers && (w.headers.Host || w.headers.host));
    if (host) tr.headers = { Host: host };
    return tr;
  }
  if (net === 'httpupgrade') {
    const h = ss.httpupgradeSettings || {};
    const tr = { type: 'httpupgrade' };
    if (h.host) tr.host = h.host;
    if (h.path) tr.path = h.path;
    return tr;
  }
  if (net === 'grpc') {
    const g = ss.grpcSettings || {};
    return { type: 'grpc', service_name: g.serviceName || '' };
  }
  if (net === 'http' || net === 'h2') {
    const h = ss.httpSettings || {};
    const tr = { type: 'http' };
    if (h.path) tr.path = h.path;
    if (h.host) tr.host = Array.isArray(h.host) ? h.host : [h.host];
    return tr;
  }
  // tcp / raw -> no transport block
  return null;
}

/* --------------------------------- helpers --------------------------------- */
function user(ob) {
  return (ob.settings && ob.settings.vnext && ob.settings.vnext[0] && ob.settings.vnext[0].users && ob.settings.vnext[0].users[0]) || {};
}
function firstServer(ob) {
  return (ob.settings && ob.settings.servers && ob.settings.servers[0]) || {};
}
function normalizeAlpn(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  return String(v).split(',').map(x => x.trim()).filter(Boolean);
}
function prune(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/** One resolver entry → a sing-box 1.12+ DNS server object. */
function singboxDnsServer(entry) {
  const m = entry.match(/^https(?:\+local)?:\/\/([^/:?#]+)(?::(\d+))?(\/[^?#]*)?/i);
  if (m) {
    const srv = { type: 'https', tag: 'dns-direct', server: m[1] };
    if (m[2]) srv.server_port = parseInt(m[2], 10);
    if (m[3]) srv.path = m[3];
    return srv;
  }
  return { type: 'udp', tag: 'dns-direct', server: entry };
}

module.exports = { buildSingboxConfig, translateOutbound, singboxRecordFragment, UnsupportedEngineConfig };
