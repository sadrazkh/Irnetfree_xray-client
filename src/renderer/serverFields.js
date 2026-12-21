'use strict';
/**
 * Every field the server editor shows — one table for the window (app.js draws
 * the Pro view from it), the record (parser.js reads and writes through it),
 * the router (service.js uses that parser) and Android (ServerFields.kt mirrors
 * it; tests/fixtures/serverFields.json is the copy its test compares with).
 * docs/superpowers/specs/2026-10-12-server-editor-design.md.
 *
 * A field is either `special` — the parser's own code reads and writes it, as
 * it always has (name, address, the credential, the transport and TLS basics)
 * — or has a `path`: a dotted path into the outbound (`settings.vnext.0.users.0.flow`)
 * or, with `@`, into the server record itself (`@mux`). Path fields are read and
 * written generically here: an empty value deletes the key, so the core's own
 * default applies again.
 *
 *   tab      basics | protocol | transport | security | advanced
 *   group    a heading inside the tab (i18n `sfg.<group>`)
 *   kind     text | number | range | select | switch | json | list | chips |
 *            uuid | encryption | protocol | network | security | seg
 *   when     { protocols, networks, securities } — shown and written only then
 *   local    a share link cannot carry it: it stays on this device
 *   simple   also in the Simple view
 *   key      the technical name shown beside the label
 *   options  values; a value shows as itself, but with `optionLabels` the empty
 *            one is labelled `sfo.<id>._` — and with `optionLabels: 'all'`
 *            every one, `sfo.<id>.<value>`
 *   emptyAs  what an empty value is written as, instead of deleting the key
 *   module   the extension it belongs to (src/renderer/modules.js): the editor
 *            does not draw it while that one is not installed; its value is
 *            read and written all the same
 *   platforms  where the field exists at all (modules.js's names: desktop,
 *            router, android); none = everywhere. Android's generated table
 *            leaves out a field that is not its (gen-android-server-fields.js)
 *   presets  [{ name, value }] — a small picker beside a free field: a pick
 *            fills the field with `value` (the form's own text: JSON as one
 *            line), which stays editable; the picker shows the preset the
 *            field holds now (presetOf), none for a value of one's own
 *
 * Labels are `sf.<id>`, hints `sf.<id>.hint` (when `hint: true`), both
 * languages in i18n.js.
 *
 * Loaded as a plain script by the renderer (window.ServerFields, after
 * dialMode.js: window.DialMode) and required by Node; it touches neither the
 * DOM nor the file system.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./dialMode') : root.DialMode);
  if (node) module.exports = api;
  else root.ServerFields = api;
}(typeof self !== 'undefined' ? self : this, function (DialMode) {

  const STREAM = ['vless', 'vmess', 'trojan', 'shadowsocks'];
  const PROTOCOLS = ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls', 'masque', 'wireguard', 'socks', 'http'];
  /** Every protocol that can speak TLS on an Xray core: Hysteria2 and MASQUE never speak anything else. */
  const TLS_ANY = STREAM.concat('hysteria2', 'masque');
  /**
   * TUIC (QUIC) and AnyTLS (TLS over TCP): sing-box's alone, always over TLS.
   * They take the TLS basics sing-box has — SNI, ALPN, allow insecure, ECH, and
   * the pins shown so they can be cleared (sing-box keeps none: a pinned one
   * does not connect) — never the Xray-only TLS knobs (the ECH outbound, the
   * TLS versions and curves, the system CA store).
   */
  const SINGBOX_ONLY = ['tuic', 'anytls'];
  const TLS_BASICS = TLS_ANY.concat(SINGBOX_ONLY);
  /** The transports the editor offers, in the core's own names (`tcp` is RAW). */
  const NETWORKS = ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp', 'kcp'];
  /**
   * uTLS fingerprints, as the cores name them. hellochrome_120 is one of the
   * official core's ModernFingerprints (transport/internet/tls/tls.go, 26.10.31),
   * so it runs on both Xray cores; PattNG lists it right after chrome.
   */
  const FINGERPRINTS = ['chrome', 'hellochrome_120', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized', 'unsafe'];
  const SS_METHODS = ['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
    'aes-128-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'none'];

  /** The securities a protocol takes; none at all → the Security tab is off. */
  function securitiesOf(protocol) {
    if (protocol === 'vless' || protocol === 'trojan') return ['none', 'tls', 'reality'];
    if (protocol === 'vmess' || protocol === 'shadowsocks') return ['none', 'tls'];
    if (protocol === 'hysteria2' || protocol === 'masque' || SINGBOX_ONLY.includes(protocol)) return ['tls'];
    return [];
  }
  /** A protocol only sing-box runs (TUIC, AnyTLS): no core to pick, never in a chain, a group or a rule. */
  const singboxOnly = (protocol) => SINGBOX_ONLY.includes(protocol);
  const hasTransport = (protocol) => STREAM.includes(protocol);

  /**
   * The HTTP version a MASQUE outbound dials, by the core's own rule: HTTP/2
   * over TCP when its ALPN names h2 and not h3, HTTP/3 over QUIC otherwise
   * (no ALPN at all included). `tls` is its tlsSettings.
   */
  function masqueHttpOf(tls) {
    const alpn = [].concat((tls && tls.alpn) || []).join(',').toLowerCase().split(',').map((x) => x.trim());
    return alpn.includes('h2') && !alpn.includes('h3') ? 'h2' : 'h3';
  }

  const XH = 'streamSettings.xhttpSettings.extra.';
  const GR = 'streamSettings.grpcSettings.';
  const KC = 'streamSettings.kcpSettings.';
  const TL = 'streamSettings.tlsSettings.';
  const SO = 'streamSettings.sockopt.';
  const U0 = 'settings.vnext.0.users.0.';
  const MQ = 'streamSettings.masqueSettings.';
  const S0 = 'settings.servers.0.';

  const on = (protocols, networks, securities) => {
    const w = {};
    if (protocols) w.protocols = protocols;
    if (networks) w.networks = networks;
    if (securities) w.securities = securities;
    return w;
  };
  const RANGE = 'range';
  /** The platforms of a field a phone cannot have (the `platforms` key; modules.js's names). */
  const DESKTOP_ROUTER = ['desktop', 'router'];
  /** The transports a spoofed hello can ride: TLS over TCP, in sing-box's own set (singboxBuilder.translateOutbound). */
  const SPOOF_NETWORKS = ['tcp', 'ws', 'grpc', 'httpupgrade'];

  /**
   * PattNG's presets (patterniha's own client), name for name and value for
   * value, for the three patterniha fields. The finalmask ones are JSON as the
   * field holds it (one line): two ClientHello splits of two fragment masks
   * each — a "0" length, which the official 26.3.27 refused ("LengthMin can't
   * be 0"; a config with a finalmask runs on Xray-PattN: xrayManager.usesFinalmask)
   * — 24 noise packets before a UDP handshake, and
   * the fork's `merge` TCP mask (Xray-PattN 26.10.27 and newer only:
   * xrayManager.pattnOobNeeds). The cipherSuites ones are the names joined by
   * ':' (an official-core TLS field too); dialMode's are PattNG's: "oob" (its
   * first, oob.0), and since PattNG's 26.12 builds oob.0,0, ttl.10 (Xray-PattN
   * 26.11.30+) and Decoy222.auto.chatgpt.com (26.12.14+, Linux and the router
   * only — src/renderer/dialMode.js), named by their values.
   */
  const frag = (packets, lengths, delays, maxSplit) => ({ type: 'fragment', settings: { packets, lengths, delays, maxSplit } });
  const tlshello = (a, b, c) => ({ tcp: [frag('tlshello', [a, b, c], ['0'], '0'), frag('1-1', ['114', '1'], ['1'], '11')] });
  const FINALMASK_PRESETS = [
    { name: 'tlshello-0-len (0-104-1-0-0-114-1-1-11)', value: JSON.stringify(tlshello('0', '104', '1')) },
    { name: 'tlshello (6-98-1-0-0-114-1-1-11)', value: JSON.stringify(tlshello('6', '98', '1')) },
    { name: 'udp-noise (rnd-24-1200-1230)', value: JSON.stringify({ udp: [{ type: 'noise', settings: { reset: '28', noise: Array.from({ length: 24 }, () => ({ rand: '1200-1230', delay: '10' })) } }] }) },
    { name: 'merge', value: JSON.stringify({ tcp: [{ type: 'merge', settings: { times: 100, delayMs: 30, maxBytes: 16384 } }] }) }
  ];
  const CIPHER_PRESETS = [
    { name: 'semi-python-cipherSuites', value: ['TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384', 'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384', 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
      'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256', 'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256',
      'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA', 'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA', 'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256', 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256'].join(':') },
    { name: 'real-firefox-cipherSuites', value: ['TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
      'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256', 'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384', 'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
      'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA', 'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA', 'TLS_RSA_WITH_AES_128_GCM_SHA256', 'TLS_RSA_WITH_AES_256_GCM_SHA384',
      'TLS_RSA_WITH_AES_128_CBC_SHA', 'TLS_RSA_WITH_AES_256_CBC_SHA'].join(':') }
  ];
  const DIAL_MODE_PRESETS = [{ name: 'oob', value: 'oob.0' }].concat(['oob.0,0', 'ttl.10', 'Decoy222.auto.chatgpt.com'].map((v) => ({ name: v, value: v })));
  /** The transports a Decoy222 hello rides: a TLS ClientHello over TCP (not mKCP, not QUIC). */
  const DECOY_NETWORKS = ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp'];

  const FIELDS = [
    /* -------------------------------- basics -------------------------------- */
    { id: 'protocol', tab: 'basics', kind: 'protocol', special: true, key: 'protocol' },
    { id: 'name', tab: 'basics', kind: 'text', special: true, key: 'remark', simple: true, span: 2 },
    { id: 'address', tab: 'basics', kind: 'text', special: true, key: 'address', simple: true },
    { id: 'port', tab: 'basics', kind: 'number', special: true, key: 'port', simple: true },

    /* ------------------------------- protocol ------------------------------- */
    { id: 'uuid', tab: 'protocol', kind: 'uuid', special: true, key: 'id', when: on(['vless', 'vmess', 'tuic']), simple: true, span: 2 },
    { id: 'flow', tab: 'protocol', kind: 'select', path: U0 + 'flow', key: 'flow', when: on(['vless']), simple: true,
      options: ['', 'xtls-rprx-vision', 'xtls-rprx-vision-udp443'], optionLabels: true, hint: true },
    { id: 'encryption', tab: 'protocol', kind: 'encryption', path: U0 + 'encryption', key: 'encryption', when: on(['vless']),
      simple: true, emptyAs: 'none', span: 2, hint: true },
    { id: 'vmessSecurity', tab: 'protocol', kind: 'select', path: U0 + 'security', key: 'security', when: on(['vmess']),
      simple: true, emptyAs: 'auto', options: ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'] },
    { id: 'alterId', tab: 'protocol', kind: 'number', path: U0 + 'alterId', key: 'alterId', when: on(['vmess']), simple: true, emptyAs: 0, hint: true },
    { id: 'username', tab: 'protocol', kind: 'text', special: true, key: 'user', when: on(['socks', 'http']), simple: true },
    { id: 'password', tab: 'protocol', kind: 'text', special: true, key: 'password', when: on(['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls', 'socks', 'http']), simple: true, span: 2 },
    { id: 'method', tab: 'protocol', kind: 'select', path: 'settings.servers.0.method', key: 'method', when: on(['shadowsocks']),
      simple: true, options: SS_METHODS },
    { id: 'uot', tab: 'protocol', kind: 'switch', path: 'settings.servers.0.uot', key: 'uot', when: on(['shadowsocks']), local: true },
    { id: 'plugin', tab: 'protocol', kind: 'text', special: true, key: 'plugin', when: on(['shadowsocks']), span: 2, hint: true,
      placeholder: 'obfs-local;obfs=http;obfs-host=bing.com' },
    { id: 'obfsPassword', tab: 'protocol', kind: 'text', special: true, key: 'obfs-password', when: on(['hysteria2']), simple: true },
    { id: 'mport', tab: 'protocol', kind: 'text', special: true, key: 'mport', when: on(['hysteria2']), simple: true, placeholder: '20000-30000' },
    { id: 'hopInterval', tab: 'protocol', kind: RANGE, special: true, key: 'hopInterval', when: on(['hysteria2']), placeholder: '30' },
    { id: 'up', tab: 'protocol', kind: 'text', special: true, key: 'up', when: on(['hysteria2']), placeholder: '50 mbps' },
    { id: 'down', tab: 'protocol', kind: 'text', special: true, key: 'down', when: on(['hysteria2']), placeholder: '200 mbps' },
    // TUIC's own knobs, in sing-box's names; empty = sing-box's default (cubic,
    // native, its 10 s heartbeat) — the record keeps '' / false, never a missing key
    { id: 'tuicCongestion', tab: 'protocol', kind: 'select', path: S0 + 'congestionControl', key: 'congestion_control', when: on(['tuic']), simple: true,
      options: ['', 'bbr', 'cubic', 'new_reno'], optionLabels: true, emptyAs: '' },
    { id: 'tuicUdpRelay', tab: 'protocol', kind: 'select', path: S0 + 'udpRelayMode', key: 'udp_relay_mode', when: on(['tuic']), simple: true,
      options: ['', 'native', 'quic'], optionLabels: true, emptyAs: '', hint: true },
    { id: 'tuicZeroRtt', tab: 'protocol', kind: 'switch', path: S0 + 'zeroRtt', key: 'zero_rtt_handshake', when: on(['tuic']), simple: true, hint: true },
    { id: 'tuicHeartbeat', tab: 'protocol', kind: 'text', path: S0 + 'heartbeat', key: 'heartbeat', when: on(['tuic']), emptyAs: '', placeholder: '10s' },
    { id: 'privateKey', tab: 'protocol', kind: 'text', special: true, key: 'secretKey', when: on(['wireguard']), simple: true, span: 2 },
    { id: 'localAddress', tab: 'protocol', kind: 'list', special: true, key: 'address', when: on(['wireguard']), simple: true },
    { id: 'publicKey', tab: 'protocol', kind: 'text', special: true, key: 'publicKey', when: on(['wireguard']), simple: true },
    { id: 'presharedKey', tab: 'protocol', kind: 'text', special: true, key: 'preSharedKey', when: on(['wireguard']), simple: true },
    { id: 'allowedIPs', tab: 'protocol', kind: 'list', special: true, key: 'allowedIPs', when: on(['wireguard']), simple: true, placeholder: '0.0.0.0/0, ::/0' },
    { id: 'reserved', tab: 'protocol', kind: 'list', special: true, key: 'reserved', when: on(['wireguard']), simple: true, placeholder: '0,0,0' },
    { id: 'mtu', tab: 'protocol', kind: 'number', special: true, key: 'mtu', when: on(['wireguard']), simple: true, placeholder: '1420' },
    { id: 'wgKeepAlive', tab: 'protocol', kind: 'number', path: 'settings.peers.0.keepAlive', key: 'keepAlive', when: on(['wireguard']), local: true, placeholder: '25' },
    { id: 'wgDomainStrategy', tab: 'protocol', kind: 'select', path: 'settings.domainStrategy', key: 'domainStrategy', when: on(['wireguard']), local: true,
      options: ['', 'ForceIP', 'ForceIPv4', 'ForceIPv6', 'ForceIPv4v6', 'ForceIPv6v4'], optionLabels: true },
    { id: 'dns', tab: 'protocol', kind: 'list', special: true, key: 'dns', when: on(['wireguard']), simple: true, span: 2, hint: true,
      placeholder: '192.168.160.1, corp.example' },
    { id: 'httpHeaders', tab: 'protocol', kind: 'json', path: 'settings.headers', key: 'headers', when: on(['http']), local: true, span: 2,
      placeholder: '{"User-Agent": "…"}' },
    // MASQUE (Xray 26.9.30+): IP over HTTP/3 or HTTP/2. The HTTP version is the
    // ALPN the core reads (masqueHttpOf); a server of one's own takes a Basic
    // user and password, a WARP account its key pair and addresses instead
    // (26.10.10+) — host and path then default to WARP's own.
    { id: 'masqueHttp', tab: 'protocol', kind: 'seg', special: true, key: 'alpn', when: on(['masque']), simple: true,
      options: ['h3', 'h2'], optionLabels: 'all', span: 2, hint: true },
    { id: 'masqueUser', tab: 'protocol', kind: 'text', path: MQ + 'user', key: 'user', when: on(['masque']), simple: true },
    { id: 'masquePass', tab: 'protocol', kind: 'text', path: MQ + 'pass', key: 'pass', when: on(['masque']), simple: true },
    { id: 'masqueHost', tab: 'protocol', kind: 'text', path: MQ + 'host', key: 'host', when: on(['masque']), hint: true, placeholder: 'masque.example.com' },
    { id: 'masquePath', tab: 'protocol', kind: 'text', path: MQ + 'path', key: 'path', when: on(['masque']), hint: true, placeholder: '/.well-known/masque/ip/*/*/' },
    { id: 'masqueHeaders', tab: 'protocol', kind: 'json', path: MQ + 'headers', key: 'headers', when: on(['masque']), local: true, span: 2,
      placeholder: '{"User-Agent": "chrome"}' },
    { id: 'warpPrivateKey', tab: 'protocol', group: 'warp', kind: 'text', path: MQ + 'warp.privateKey', key: 'warp.privateKey', when: on(['masque']), span: 2, hint: true },
    { id: 'warpPublicKey', tab: 'protocol', group: 'warp', kind: 'text', path: MQ + 'warp.publicKey', key: 'warp.publicKey', when: on(['masque']), span: 2 },
    { id: 'warpAddress', tab: 'protocol', group: 'warp', kind: 'list', path: MQ + 'warp.address', key: 'warp.address', when: on(['masque']), span: 2,
      placeholder: '172.16.0.2/32, 2606:4700:110:8a36::2/128' },

    /* ------------------------------- transport ------------------------------ */
    { id: 'network', tab: 'transport', kind: 'network', special: true, key: 'network', when: on(STREAM), simple: true, span: 2 },
    { id: 'headerType', tab: 'transport', kind: 'select', special: true, key: 'headerType', when: on(STREAM, ['tcp']), options: ['none', 'http'] },
    { id: 'host', tab: 'transport', kind: 'text', special: true, key: 'host', when: on(STREAM, ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp']), simple: true },
    { id: 'path', tab: 'transport', kind: 'text', special: true, key: 'path', when: on(STREAM, ['tcp', 'ws', 'grpc', 'httpupgrade', 'xhttp']), simple: true },
    { id: 'wsHeartbeat', tab: 'transport', kind: 'number', path: 'streamSettings.wsSettings.heartbeatPeriod', key: 'heartbeatPeriod',
      when: on(STREAM, ['ws']), local: true, placeholder: '0' },
    { id: 'grpcMode', tab: 'transport', kind: 'seg', special: true, key: 'mode', when: on(STREAM, ['grpc']), options: ['gun', 'multi'], span: 2 },
    { id: 'grpcUserAgent', tab: 'transport', kind: 'text', path: GR + 'user_agent', key: 'user_agent', when: on(STREAM, ['grpc']), local: true, span: 2 },
    { id: 'grpcIdleTimeout', tab: 'transport', kind: 'number', path: GR + 'idle_timeout', key: 'idle_timeout', when: on(STREAM, ['grpc']), local: true, placeholder: '60' },
    { id: 'grpcHealthTimeout', tab: 'transport', kind: 'number', path: GR + 'health_check_timeout', key: 'health_check_timeout', when: on(STREAM, ['grpc']), local: true, placeholder: '20' },
    { id: 'grpcInitialWindow', tab: 'transport', kind: 'number', path: GR + 'initial_windows_size', key: 'initial_windows_size', when: on(STREAM, ['grpc']), local: true, placeholder: '0' },
    { id: 'grpcPermitWithoutStream', tab: 'transport', kind: 'switch', path: GR + 'permit_without_stream', key: 'permit_without_stream', when: on(STREAM, ['grpc']), local: true },
    { id: 'xhttpMode', tab: 'transport', kind: 'seg', special: true, key: 'mode', when: on(STREAM, ['xhttp']), options: ['auto', 'packet-up', 'stream-up', 'stream-one'], span: 2 },
    { id: 'xPaddingBytes', tab: 'transport', group: 'extra', kind: RANGE, path: XH + 'xPaddingBytes', key: 'xPaddingBytes', when: on(STREAM, ['xhttp']), placeholder: '100-1000' },
    { id: 'noGRPCHeader', tab: 'transport', group: 'extra', kind: 'switch', path: XH + 'noGRPCHeader', key: 'noGRPCHeader', when: on(STREAM, ['xhttp']) },
    { id: 'scMaxEachPostBytes', tab: 'transport', group: 'extra', kind: RANGE, path: XH + 'scMaxEachPostBytes', key: 'scMaxEachPostBytes', when: on(STREAM, ['xhttp']), placeholder: '1000000' },
    { id: 'scMinPostsIntervalMs', tab: 'transport', group: 'extra', kind: RANGE, path: XH + 'scMinPostsIntervalMs', key: 'scMinPostsIntervalMs', when: on(STREAM, ['xhttp']), placeholder: '30' },
    { id: 'xmuxMaxConcurrency', tab: 'transport', group: 'xmux', kind: RANGE, path: XH + 'xmux.maxConcurrency', key: 'maxConcurrency', when: on(STREAM, ['xhttp']), placeholder: '16-32' },
    { id: 'xmuxMaxConnections', tab: 'transport', group: 'xmux', kind: RANGE, path: XH + 'xmux.maxConnections', key: 'maxConnections', when: on(STREAM, ['xhttp']), placeholder: '0' },
    { id: 'xmuxCMaxReuseTimes', tab: 'transport', group: 'xmux', kind: RANGE, path: XH + 'xmux.cMaxReuseTimes', key: 'cMaxReuseTimes', when: on(STREAM, ['xhttp']), placeholder: '0' },
    { id: 'xmuxHMaxRequestTimes', tab: 'transport', group: 'xmux', kind: RANGE, path: XH + 'xmux.hMaxRequestTimes', key: 'hMaxRequestTimes', when: on(STREAM, ['xhttp']), placeholder: '600-900' },
    { id: 'xmuxHMaxReusableSecs', tab: 'transport', group: 'xmux', kind: RANGE, path: XH + 'xmux.hMaxReusableSecs', key: 'hMaxReusableSecs', when: on(STREAM, ['xhttp']), placeholder: '1800-3000' },
    { id: 'xmuxHKeepAlivePeriod', tab: 'transport', group: 'xmux', kind: 'number', path: XH + 'xmux.hKeepAlivePeriod', key: 'hKeepAlivePeriod', when: on(STREAM, ['xhttp']), placeholder: '0' },
    { id: 'downloadSettings', tab: 'transport', group: 'xmux', kind: 'json', path: XH + 'downloadSettings', key: 'downloadSettings', when: on(STREAM, ['xhttp']), span: 2, hint: true,
      placeholder: '{"address": "…", "port": 443, "network": "xhttp", …}' },
    { id: 'kcpHeader', tab: 'transport', kind: 'select', special: true, key: 'header', when: on(STREAM, ['kcp']), options: ['none', 'srtp', 'utp', 'wechat-video', 'dtls', 'wireguard', 'dns'] },
    { id: 'kcpSeed', tab: 'transport', kind: 'text', special: true, key: 'seed', when: on(STREAM, ['kcp']) },
    { id: 'kcpMtu', tab: 'transport', kind: 'number', path: KC + 'mtu', key: 'mtu', when: on(STREAM, ['kcp']), placeholder: '1350' },
    { id: 'kcpTti', tab: 'transport', kind: 'number', path: KC + 'tti', key: 'tti', when: on(STREAM, ['kcp']), local: true, placeholder: '50' },
    { id: 'kcpUplink', tab: 'transport', kind: 'number', path: KC + 'uplinkCapacity', key: 'uplinkCapacity', when: on(STREAM, ['kcp']), local: true, placeholder: '5' },
    { id: 'kcpDownlink', tab: 'transport', kind: 'number', path: KC + 'downlinkCapacity', key: 'downlinkCapacity', when: on(STREAM, ['kcp']), local: true, placeholder: '20' },
    { id: 'kcpCongestion', tab: 'transport', kind: 'switch', path: KC + 'congestion', key: 'congestion', when: on(STREAM, ['kcp']), local: true },
    { id: 'kcpReadBuffer', tab: 'transport', kind: 'number', path: KC + 'readBufferSize', key: 'readBufferSize', when: on(STREAM, ['kcp']), local: true, placeholder: '2' },
    { id: 'kcpWriteBuffer', tab: 'transport', kind: 'number', path: KC + 'writeBufferSize', key: 'writeBufferSize', when: on(STREAM, ['kcp']), local: true, placeholder: '2' },

    /* ------------------------------- security ------------------------------- */
    { id: 'security', tab: 'security', kind: 'security', special: true, key: 'security', when: on(STREAM), simple: true, span: 2 },
    { id: 'sni', tab: 'security', kind: 'text', special: true, key: 'serverName', when: on(TLS_BASICS, null, ['tls', 'reality']), simple: true },
    // TUIC only: no SNI in its ClientHello at all (sing-box's disable_sni)
    { id: 'tuicDisableSni', tab: 'security', kind: 'switch', path: TL + 'disableSni', key: 'disable_sni', when: on(['tuic']) },
    // MASQUE uses it over HTTP/2 only (uTLS); HTTP/3 is Go's own TLS — and so is TUIC's QUIC
    { id: 'fp', tab: 'security', kind: 'select', special: true, key: 'fingerprint', when: on(STREAM.concat('masque', 'anytls'), null, ['tls', 'reality']), simple: true, options: FINGERPRINTS },
    { id: 'alpn', tab: 'security', kind: 'chips', special: true, key: 'alpn', when: on(STREAM.concat('hysteria2', SINGBOX_ONLY), null, ['tls']), options: ['h3', 'h2', 'http/1.1'], span: 2, hint: true },
    { id: 'pcs', tab: 'security', group: 'certificate', kind: 'text', special: true, key: 'pinnedPeerCertSha256', when: on(TLS_BASICS, null, ['tls']), simple: true, placeholder: 'e3b0c442…, …' },
    { id: 'vcn', tab: 'security', group: 'certificate', kind: 'text', special: true, key: 'verifyPeerCertByName', when: on(TLS_BASICS, null, ['tls']), simple: true, placeholder: 'real.example.com' },
    // never MASQUE's: the core refuses allowInsecure there outright (a pin is the way);
    // TUIC's and AnyTLS's is sing-box's `insecure` — no pin is learnt for them
    { id: 'allowInsecure', tab: 'security', group: 'certificate', kind: 'switch', special: true, key: 'allowInsecure', when: on(STREAM.concat('hysteria2', SINGBOX_ONLY), null, ['tls']), simple: true, span: 2, hint: true },
    // the OS's CA store beside the core's own Mozilla roots (Xray 26.10.10+): a server with a private CA
    { id: 'useSystemCA', tab: 'security', group: 'certificate', kind: 'switch', path: TL + 'useSystemCA', key: 'useSystemCA', when: on(TLS_ANY, null, ['tls']), local: true, span: 2, hint: true },
    { id: 'ech', tab: 'security', group: 'ech', kind: 'text', special: true, key: 'echConfigList', when: on(TLS_BASICS, null, ['tls']), simple: true, span: 2, hint: true,
      placeholder: 'cloudflare-ech.com+udp://1.1.1.1' },
    // PattN's: the outbound the core dials the ECH query through (configBuilder.applyEchOutbounds);
    // its Example button writes echOutboundExample's pair
    { id: 'echOutbound', tab: 'security', group: 'ech', kind: 'json', special: true, key: 'echOutbound', module: 'echOutbound', when: on(TLS_ANY, null, ['tls']), span: 2, hint: true,
      placeholder: '{"protocol":"direct","settings":{"redirect":"1.1.1.1:443"},"streamSettings":{"security":"tls","tlsSettings":{…}}}' },
    { id: 'echForceQuery', tab: 'security', group: 'ech', kind: 'select', path: TL + 'echForceQuery', key: 'echForceQuery', when: on(TLS_ANY, null, ['tls']), local: true,
      options: ['', 'none', 'half', 'full'], optionLabels: true },
    { id: 'minVersion', tab: 'security', group: 'ech', kind: 'select', path: TL + 'minVersion', key: 'minVersion', when: on(TLS_ANY, null, ['tls']), local: true,
      options: ['', '1.0', '1.1', '1.2', '1.3'], optionLabels: true },
    { id: 'maxVersion', tab: 'security', group: 'ech', kind: 'select', path: TL + 'maxVersion', key: 'maxVersion', when: on(TLS_ANY, null, ['tls']), local: true,
      options: ['', '1.0', '1.1', '1.2', '1.3'], optionLabels: true },
    // PattNG's links carry both (`cp`, `esr=1`: parser.js linkSocketKeys); the official core has both too
    { id: 'curvePreferences', tab: 'security', group: 'ech', kind: 'list', path: TL + 'curvePreferences', key: 'curvePreferences · cp', when: on(TLS_ANY, null, ['tls']), span: 2,
      placeholder: 'X25519MLKEM768, X25519' },
    { id: 'enableSessionResumption', tab: 'security', group: 'ech', kind: 'switch', path: TL + 'enableSessionResumption', key: 'enableSessionResumption · esr', when: on(TLS_ANY, null, ['tls']), span: 2, hint: true },
    { id: 'pbk', tab: 'security', kind: 'text', special: true, key: 'publicKey · pbk', when: on(STREAM, null, ['reality']), simple: true, span: 2 },
    { id: 'sid', tab: 'security', kind: 'text', special: true, key: 'shortId · sid', when: on(STREAM, null, ['reality']), simple: true },
    { id: 'spx', tab: 'security', kind: 'text', special: true, key: 'spiderX · spx', when: on(STREAM, null, ['reality']), placeholder: '/' },
    { id: 'pqv', tab: 'security', kind: 'text', special: true, key: 'mldsa65Verify · pqv', when: on(STREAM, null, ['reality']), simple: true, span: 2 },
    // SNI spoof (src/main/sniSpoof.js): a forged ClientHello with a whitelisted name
    // before the real one, in a TCP segment the server drops — sing-box 1.14's
    // tls.spoof / spoof_method, so the config runs on sing-box (engineChoice) with
    // raw-packet rights. TLS over TCP only (sniSpoofRefusal says when not). This
    // device's (no link key exists), desktop and router only: Android cannot send
    // a raw packet without root. Several names: one at random per connect.
    { id: 'sniSpoof', tab: 'security', group: 'sniSpoof', kind: 'switch', path: '@sniSpoof', key: 'spoof', module: 'sniSpoof', platforms: DESKTOP_ROUTER,
      when: on(STREAM.concat('anytls'), null, ['tls', 'reality']), local: true, simple: true, span: 2, hint: true },
    { id: 'sniSpoofNames', tab: 'security', group: 'sniSpoof', kind: 'list', path: '@sniSpoofNames', key: 'spoof', module: 'sniSpoof', platforms: DESKTOP_ROUTER,
      when: on(STREAM.concat('anytls'), null, ['tls', 'reality']), local: true, simple: true, span: 2, hint: true, placeholder: 'www.example.com, cdn.example.net' },
    { id: 'sniSpoofMethod', tab: 'security', group: 'sniSpoof', kind: 'select', path: '@sniSpoofMethod', key: 'spoof_method', module: 'sniSpoof', platforms: DESKTOP_ROUTER,
      when: on(STREAM.concat('anytls'), null, ['tls', 'reality']), local: true, simple: true, span: 2, hint: true,
      options: ['', 'wrong-sequence', 'wrong-checksum', 'wrong-ack', 'wrong-md5', 'wrong-timestamp'], optionLabels: true },

    /* ------------------------------- advanced ------------------------------- */
    // (MASQUE runs on an Xray core only: the parser never stores sing-box for it, engineChoice never picks it;
    // TUIC and AnyTLS on sing-box only — the parser stores no engine for them, the editor shows sing-box alone)
    { id: 'engine', tab: 'advanced', kind: 'select', special: true, key: 'engine', simple: true, options: ['xray', 'xray-pattn', 'sing-box'], optionLabels: 'all', hint: true },
    { id: 'remoteDNS', tab: 'advanced', kind: 'list', path: 'settings.remoteDNS', key: 'remoteDNS', when: on(['masque']), local: true, span: 2, hint: true,
      placeholder: '1.1.1.1, 1.0.0.1' },
    { id: 'mux', tab: 'advanced', group: 'mux', kind: 'select', path: '@mux', key: 'mux', when: on(['vless', 'vmess', 'trojan']), local: true,
      options: ['', 'on', 'off'], optionLabels: 'all', hint: true },
    { id: 'muxConcurrency', tab: 'advanced', group: 'mux', kind: 'number', path: '@muxConcurrency', key: 'concurrency', when: on(['vless', 'vmess', 'trojan']), local: true, placeholder: '8' },
    { id: 'xudpConcurrency', tab: 'advanced', group: 'mux', kind: 'number', path: '@xudpConcurrency', key: 'xudpConcurrency', when: on(['vless', 'vmess', 'trojan']), local: true, placeholder: '16' },
    { id: 'tcpFastOpen', tab: 'advanced', group: 'sockopt', kind: 'switch', path: SO + 'tcpFastOpen', key: 'tcpFastOpen', when: on(STREAM), local: true },
    { id: 'tcpMptcp', tab: 'advanced', group: 'sockopt', kind: 'switch', path: SO + 'tcpMptcp', key: 'tcpMptcp', when: on(STREAM), local: true },
    { id: 'tcpKeepAliveInterval', tab: 'advanced', group: 'sockopt', kind: 'number', path: SO + 'tcpKeepAliveInterval', key: 'tcpKeepAliveInterval', when: on(STREAM), local: true, placeholder: '0' },
    { id: 'tcpKeepAliveIdle', tab: 'advanced', group: 'sockopt', kind: 'number', path: SO + 'tcpKeepAliveIdle', key: 'tcpKeepAliveIdle', when: on(STREAM), local: true, placeholder: '0' },
    { id: 'tcpCongestion', tab: 'advanced', group: 'sockopt', kind: 'select', path: SO + 'tcpCongestion', key: 'tcpCongestion', when: on(STREAM), local: true,
      options: ['', 'bbr', 'cubic', 'reno'], optionLabels: true },
    // PattNG's `tut`: how long sent data may stay unacknowledged before the kernel drops the connection (ms; TCP only)
    { id: 'tcpUserTimeout', tab: 'advanced', group: 'sockopt', kind: 'number', path: SO + 'tcpUserTimeout', key: 'tcpUserTimeout · tut', when: on(STREAM, DECOY_NETWORKS), hint: true, placeholder: '0' },
    // MASQUE: a fragment only over HTTP/2 (TCP), noise only over HTTP/3 (UDP) —
    // the `when` cannot say an HTTP version, so the parser drops the other one
    // and configBuilder.applyFragments never dials it
    { id: 'fragment', tab: 'advanced', group: 'dpi', kind: 'text', special: true, key: 'fragment', module: 'antiDpi', simple: true, placeholder: 'tlshello,100-200,10-20', hint: true },
    { id: 'noise', tab: 'advanced', group: 'dpi', kind: 'text', special: true, key: 'noise', module: 'antiDpi', simple: true, placeholder: 'rand:50-100:0;base64:FgMBAAA=:10-20', hint: true },
    { id: 'cipherSuites', tab: 'advanced', group: 'pattn', kind: 'text', special: true, key: 'cipherSuites · cs', module: 'antiDpi', when: on(STREAM), simple: true, span: 2,
      placeholder: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256', presets: CIPHER_PRESETS },
    // MASQUE's is the official core's own: UDP masks and quicParams over HTTP/3, TCP masks over HTTP/2
    { id: 'finalMask', tab: 'advanced', group: 'pattn', kind: 'json', special: true, key: 'finalmask · fm', module: 'antiDpi', when: on(STREAM.concat('masque')), simple: true, span: 2, hint: true,
      placeholder: '{"tcp":[{"type":"fragment","settings":{"packets":"tlshello","lengths":["3-5"],"delays":["10-20"]}}]}', presets: FINALMASK_PRESETS },
    // Xray-PattN's (transport/internet/dialmode.go; src/renderer/dialMode.js): OOB bytes (26.10.27+), a TTL
    // per write (26.11.30+) or the Decoy222 SNI spoof (26.12.14+, Linux and the router only); the official
    // core has no such key and ignores it, an older PattN refuses it at dial time — a server with one runs
    // on PattN (xrayManager, EngineChoice.kt). PattNG's links carry it (`dialMode`), so it is no longer local
    { id: 'dialMode', tab: 'advanced', group: 'pattn', kind: 'text', path: SO + 'dialMode', key: 'dialMode', module: 'antiDpi', when: on(STREAM), hint: true,
      placeholder: 'oob.0', presets: DIAL_MODE_PRESETS }
  ];

  const TABS = ['basics', 'protocol', 'transport', 'security', 'advanced'];

  /** The record's protocol, transport and security, in the table's terms. */
  function contextOf(server) {
    const ob = (server && server.outbound) || {};
    const st = ob.streamSettings || {};
    const protocol = (server && server.protocol) || ob.protocol || '';
    let network = String(st.network || 'tcp').toLowerCase();
    if (network === 'raw') network = 'tcp';
    else if (network === 'splithttp') network = 'xhttp';
    else if (network === 'mkcp') network = 'kcp';
    if (protocol === 'masque') network = 'masque';   // its transport is its own, whatever a hand-written stream says
    return { protocol: protocol === 'hysteria' ? 'hysteria2' : protocol, network, security: String(st.security || 'none').toLowerCase() };
  }

  /** Does the field belong to this protocol / transport / security? */
  function fieldApplies(field, ctx) {
    const w = field.when;
    if (!w) return true;
    const c = ctx || {};
    if (w.protocols && !w.protocols.includes(c.protocol)) return false;
    if (w.networks && !(hasTransport(c.protocol) && w.networks.includes(c.network))) return false;
    if (w.securities) {
      const sec = c.protocol === 'hysteria2' || c.protocol === 'masque' || singboxOnly(c.protocol) ? 'tls' : c.security;
      if (!w.securities.includes(sec)) return false;
    }
    return true;
  }

  const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const segs = (path) => String(path).split('.');

  /** `@x` → server.x; otherwise the outbound, along the dotted path (numbers index arrays). */
  function getPath(server, path) {
    if (!server) return undefined;
    if (path[0] === '@') return server[path.slice(1)];
    let cur = server.outbound;
    for (const k of segs(path)) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[/^\d+$/.test(k) ? Number(k) : k];
    }
    return cur;
  }

  /**
   * Write `value` at `path`, making the objects (and arrays, for a numeric
   * step) on the way. `undefined` deletes the key, and an object it leaves
   * empty three or more steps down (`extra`, `xmux`) goes too — the containers
   * the core reads (`sockopt`, `kcpSettings`, …) stay as they are.
   */
  function setPath(server, path, value) {
    if (path[0] === '@') {
      const k = path.slice(1);
      if (value === undefined) delete server[k]; else server[k] = value;
      return;
    }
    if (!isPlain(server.outbound)) server.outbound = {};
    const ks = segs(path);
    const trail = [server.outbound];
    let cur = server.outbound;
    for (let i = 0; i < ks.length - 1; i++) {
      const k = /^\d+$/.test(ks[i]) ? Number(ks[i]) : ks[i];
      if (cur[k] == null || typeof cur[k] !== 'object') {
        if (value === undefined) return;   // nothing there to delete
        cur[k] = /^\d+$/.test(ks[i + 1]) ? [] : {};
      }
      cur = cur[k];
      trail.push(cur);
    }
    const leaf = /^\d+$/.test(ks[ks.length - 1]) ? Number(ks[ks.length - 1]) : ks[ks.length - 1];
    if (value !== undefined) { cur[leaf] = value; return; }
    if (Array.isArray(cur)) cur.splice(leaf, 1); else delete cur[leaf];
    for (let i = trail.length - 1; i >= 3; i--) {
      if (isPlain(trail[i]) && !Object.keys(trail[i]).length) {
        const parent = trail[i - 1];
        const k = /^\d+$/.test(ks[i - 1]) ? Number(ks[i - 1]) : ks[i - 1];
        if (isPlain(parent)) delete parent[k];
      } else break;
    }
  }

  /** A stored value as the form shows it: text, or a boolean for a switch. */
  function toForm(field, raw) {
    if (field.kind === 'switch') return raw === true || raw === 'true';
    if (raw == null) return '';
    if (field.kind === 'json') return typeof raw === 'string' ? raw : JSON.stringify(raw);
    if (field.kind === 'list' || field.kind === 'chips') return Array.isArray(raw) ? raw.join(', ') : String(raw);
    return String(raw);
  }

  /** What the form's value is written as; `undefined` deletes the key (or `emptyAs`). */
  function fromForm(field, v) {
    const empty = field.emptyAs !== undefined ? field.emptyAs : undefined;
    if (field.kind === 'switch') return v === true || v === 'true' ? true : undefined;
    const s = typeof v === 'string' ? v.trim() : (v == null ? '' : String(v));
    if (!s) return empty;
    switch (field.kind) {
      case 'number': return Number(s);
      case RANGE: return /^\d+$/.test(s) ? Number(s) : s;
      case 'json': return JSON.parse(s);
      case 'list': case 'chips': {
        const a = s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
        return a.length ? a : empty;
      }
      default: return s;
    }
  }

  /** Why the form's value cannot be written (an i18n key), or null. */
  function validate(field, v) {
    if (field.kind === 'switch') return null;
    const s = typeof v === 'string' ? v.trim() : (v == null ? '' : String(v));
    if (!s) return null;
    if (field.kind === 'number' && !/^\d+$/.test(s)) return 'edit.err.number';
    if (field.kind === RANGE && !/^\d+(-\d+)?$/.test(s)) return 'edit.err.range';
    if (field.kind === 'json') {
      try { if (!isPlain(JSON.parse(s))) return 'edit.err.json'; } catch { return 'edit.err.json'; }
    }
    if (field.kind === 'encryption') { const r = readEncryption(s); if (r && r.bad) return r.bad; }
    if (field.id === 'dialMode') { const r = readDialMode(s); if (r && r.bad) return r.bad; }
    // the core's int32: a larger one fails the JSON, and the whole config with it
    if (field.id === 'tcpUserTimeout' && Number(s) > 2147483647) return 'edit.err.number';
    if (field.id === 'sniSpoofNames' && s.split(/[,\s]+/).filter(Boolean).some((n) => !spoofNameOk(n))) return 'edit.err.sniSpoofName';
    return null;
  }

  /**
   * A name sing-box takes as a spoof (src/main/sniSpoof.js validSpoofName, the
   * same rule): a hostname — never an IP literal, which the core rejects, never
   * a URL or a path.
   */
  function spoofNameOk(name) {
    const s = String(name == null ? '' : name).trim();
    if (!s || s.length > 253 || /[\s/:\\@]/.test(s)) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return false;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.?$/i.test(s);
  }

  /**
   * Why a draft with SNI spoof on cannot be saved as it is (an i18n key), or
   * null: the hello must be TLS over TCP for sing-box to forge one — not XHTTP
   * or mKCP (sing-box has neither), not a plain connection — and at least one
   * name must be given. `ctx` as contextOf / the editor's draft context; `d`
   * the form's values (sniSpoof, sniSpoofNames).
   */
  function sniSpoofRefusal(ctx, d) {
    if (!d || !(d.sniSpoof === true || d.sniSpoof === 'true')) return null;
    const c = ctx || {};
    const sec = c.protocol === 'anytls' ? 'tls' : String(c.security || 'none');
    if (sec !== 'tls' && sec !== 'reality') return { id: 'sniSpoof', why: 'edit.err.sniSpoofTls' };
    if (hasTransport(c.protocol) && !SPOOF_NETWORKS.includes(String(c.network || 'tcp'))) return { id: 'sniSpoof', why: 'edit.err.sniSpoofTransport' };
    if (!hasTransport(c.protocol) && c.protocol !== 'anytls') return { id: 'sniSpoof', why: 'edit.err.sniSpoofTransport' };
    const names = String(d.sniSpoofNames == null ? '' : d.sniSpoofNames).split(/[,\s]+/).filter(Boolean);
    if (!names.length) return { id: 'sniSpoofNames', why: 'edit.err.sniSpoofNames' };
    return null;
  }

  /**
   * Xray-PattN's dialMode read back, as the core reads it (src/renderer/dialMode.js):
   * `oob.<byte>[,<byte>…]` (each byte 0–255 sent as urgent data with one of the
   * first TCP writes), `ttl.<ttl>[,<ttl>…]` (each of the first writes with that
   * IP TTL), their `4`/`6` forms, `;` between options, or a Decoy222 in
   * either of its grammars (26.12.15's or 26.12.20's, dialMode.js) alone. Anything else fails
   * every dial ("unsupported dialMode") or, for Decoy222, PattN's load — so
   * the editor refuses it. { oob, ttl, decoy } or { bad } (an i18n key, and
   * `why`: dialMode.js's reason); null when empty.
   */
  function readDialMode(v) {
    const s = String(v == null ? '' : v).trim();
    const r = DialMode.parse(s);
    if (!r) return null;
    return r.bad ? { bad: DialMode.reasonKey(r.bad), why: r.bad } : r;
  }

  /**
   * Why a draft with a Decoy222 dialMode cannot be saved as it is (an i18n key),
   * or null — what the core (transport_sockopt.go) or the decoy itself cannot
   * work with, said here as the connect would refuse it (src/main/dialModeGate.js):
   * the decoy replaces a TLS ClientHello sent over TCP (TLS or REALITY; not
   * mKCP, not XHTTP over HTTP/3); not with TCP Fast Open or Multipath TCP; not
   * with a fragment that cuts the hello (the Fragment field, a finalmask
   * fragment) or the Noise field (both dial through another outbound, where
   * the decoy is ignored); not beside the sing-box SNI spoof on the same
   * config. embed (Xray-PattN 26.12.20) puts the decoy inside the real hello's
   * uTLS ClientHello: REALITY, or TLS on a fingerprint other than hellogolang / unsafe,
   * and no TCP finalmask at all — the core only warns, and the decoy does
   * nothing. `ctx` as contextOf; `d` the form's values (dialMode, tcpFastOpen,
   * tcpMptcp, fragment, noise, finalMask, alpn, fp, sniSpoof, sniSpoofNames —
   * the caller leaves out what its page does not show).
   */
  function dialModeRefusal(ctx, d) {
    const r = readDialMode(d && d.dialMode);
    if (!r || r.bad || !r.decoy) return null;
    const c = ctx || {};
    const sec = String(c.security || 'none');
    const net = String(c.network || 'tcp');
    const alpn = String(d.alpn == null ? '' : d.alpn).split(/[,\s]+/).filter(Boolean);
    const quic = net === 'xhttp' && alpn.length > 0 && alpn.every((a) => a === 'h3');
    if (!hasTransport(c.protocol) || (sec !== 'tls' && sec !== 'reality') || !DECOY_NETWORKS.includes(net) || quic) return { id: 'dialMode', why: 'edit.err.decoyTls' };
    const on = (v) => v === true || v === 'true';
    if (on(d.tcpFastOpen) || on(d.tcpMptcp)) return { id: 'dialMode', why: 'edit.err.decoyTfo' };
    const filled = (v) => String(v == null ? '' : v).trim() !== '';
    let fm = null;
    try { fm = filled(d.finalMask) ? (typeof d.finalMask === 'string' ? JSON.parse(d.finalMask) : d.finalMask) : null; } catch { fm = null; }
    const cuts = !!fm && Array.isArray(fm.tcp) && fm.tcp.some((m) => !!m && String(m.type || '').toLowerCase() === 'fragment');
    if (filled(d.fragment) || filled(d.noise) || cuts) return { id: 'dialMode', why: 'edit.err.decoyFragment' };
    if (on(d.sniSpoof) && String(d.sniSpoofNames == null ? '' : d.sniSpoofNames).split(/[,\s]+/).some(Boolean)) return { id: 'dialMode', why: 'edit.err.decoySniSpoof' };
    if (r.decoy.method === 'embed') {
      if (sec === 'tls' && ['hellogolang', 'unsafe'].includes(String(d.fp == null ? '' : d.fp).trim().toLowerCase())) return { id: 'dialMode', why: 'edit.err.decoyEmbedTls' };
      if (!!fm && ['tcp', 'tcp4', 'tcp6'].some((k) => Array.isArray(fm[k]) && fm[k].length > 0)) return { id: 'dialMode', why: 'edit.err.decoyEmbedMask' };
    }
    return null;
  }

  /** A JSON value with every object's keys in order: the same mask written in another key order is the same mask. */
  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (isPlain(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }

  /**
   * What a preset is compared by: a JSON field's canonical JSON (null when the
   * text is no JSON at all), cipherSuites' names in their order (spaces around
   * a ':' and an empty name are nothing), any other field's text.
   */
  function presetKey(field, v) {
    const s = typeof v === 'string' ? v.trim() : (v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
    if (!s) return null;
    if (field.kind === 'json') { try { return canonical(JSON.parse(s)); } catch { return null; } }
    if (field.id === 'cipherSuites') return s.split(':').map((x) => x.trim()).filter(Boolean).join(':');
    return s;
  }

  /** The name of the field's preset its value equals ('' for none, or a value of one's own). */
  function presetOf(field, v) {
    const list = (field && field.presets) || [];
    const key = list.length ? presetKey(field, v) : null;
    if (key == null) return '';
    const hit = list.find((p) => presetKey(field, p.value) === key);
    return hit ? hit.name : '';
  }

  /**
   * A VLESS Encryption value (the panel's "Encryption", the client's half):
   * `mlkem768x25519plus.<native|xorpub|random>.<0rtt|1rtt>[.padding…].<key>[.<key>…]`.
   * The last key's length tells the auth: an X25519 public key is 32 bytes
   * (43 in base64url), ML-KEM-768's is 1184. null for `none`.
   */
  function readEncryption(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s || s === 'none') return null;
    const p = s.split('.');
    if (p[0] !== 'mlkem768x25519plus') return { bad: 'edit.err.encPrefix' };
    if (!['native', 'xorpub', 'random'].includes(p[1])) return { bad: 'edit.err.encMode' };
    if (!['0rtt', '1rtt'].includes(p[2])) return { bad: 'edit.err.encRtt' };
    const rest = p.slice(3);
    const key = rest[rest.length - 1] || '';
    if (!/^[A-Za-z0-9_-]{40,}$/.test(key) || rest.some((x) => !/^[A-Za-z0-9_-]+$/.test(x))) return { bad: 'edit.err.encKey' };
    return { auth: key.length > 200 ? 'ML-KEM-768' : 'X25519', mode: p[1], rtt: p[2], padded: rest.length > 1 };
  }

  /**
   * The SIP002 plugin a Shadowsocks stream stands for (parser.ssStream's
   * inverse); '' for plain TCP. Here so the window shows it as the share link
   * writes it.
   */
  function ssPluginOf(st) {
    if (!st) return '';
    const esc = (s) => String(s).replace(/[\\;=,]/g, '\\$&');
    if (st.network === 'ws' && st.wsSettings) {
      const host = (st.wsSettings.headers && (st.wsSettings.headers.Host || st.wsSettings.headers.host)) || '';
      const parts = ['v2ray-plugin', 'mode=websocket'];
      if (st.security === 'tls') parts.push('tls');
      if (host) parts.push('host=' + esc(host));
      parts.push('path=' + esc(st.wsSettings.path || '/'), 'mux=0');
      return parts.join(';');
    }
    const h = st.tcpSettings && st.tcpSettings.header;
    if ((!st.network || st.network === 'tcp' || st.network === 'raw') && h && h.type === 'http') {
      const rq = h.request || {};
      const host = [].concat((rq.headers && rq.headers.Host) || [])[0] || '';
      const uri = [].concat(rq.path || [])[0] || '/';
      return 'obfs-local;obfs=http' + (host ? ';obfs-host=' + esc(host) : '') + (uri !== '/' ? ';obfs-uri=' + esc(uri) : '');
    }
    return '';
  }

  /**
   * The special fields the parser builds the outbound from, read off a record
   * (parser.editFields and the window both show these): TCP's header, gRPC's
   * and XHTTP's mode, mKCP's header and seed, REALITY's spiderX; Hysteria2's
   * hop interval and bandwidth; a Shadowsocks plugin; MASQUE's HTTP version.
   */
  function specialsOf(server) {
    const ob = (server && server.outbound) || {};
    const st = ob.streamSettings || {};
    const ctx = contextOf(server);
    const out = {};
    if (hasTransport(ctx.protocol)) {
      const rs = st.realitySettings || {};
      Object.assign(out, {
        headerType: st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.type === 'http' ? 'http' : 'none',
        grpcMode: st.grpcSettings && st.grpcSettings.multiMode ? 'multi' : 'gun',
        xhttpMode: (st.xhttpSettings && st.xhttpSettings.mode) || 'auto',
        kcpHeader: (st.kcpSettings && st.kcpSettings.header && st.kcpSettings.header.type) || 'none',
        kcpSeed: (st.kcpSettings && st.kcpSettings.seed) || '',
        spx: rs.spiderX || ''
      });
    }
    if (ctx.protocol === 'shadowsocks') out.plugin = ssPluginOf(st);
    if (ctx.protocol === 'hysteria2') {
      const fm = st.finalmask || {};
      const hop = (Array.isArray(fm.udp) ? fm.udp : []).find((m) => m && m.type === 'udphop');
      const qp = fm.quicParams || {};
      out.hopInterval = hop && hop.settings && hop.settings.interval != null ? String(hop.settings.interval) : '';
      out.up = qp.brutalUp || '';
      out.down = qp.brutalDown || '';
    }
    if (ctx.protocol === 'masque') out.masqueHttp = masqueHttpOf(st.tlsSettings);
    return out;
  }

  const PATH_FIELDS = FIELDS.filter((f) => f.path);

  /** Every path field's stored value, by id (raw, as the record has it). */
  function readPathFields(server) {
    const out = {};
    for (const f of PATH_FIELDS) out[f.id] = getPath(server, f.path);
    return out;
  }

  /**
   * Write the path fields onto `server` (after the parser rebuilt what it
   * owns): a submitted value wins, else `kept` — what the record had before the
   * rebuild — so a field the submit did not carry stays as it was. A field that
   * does not apply to the result (a ws heartbeat on a gRPC server) is left out.
   */
  function applyPathFields(server, f, kept) {
    const ctx = contextOf(server);
    for (const field of PATH_FIELDS) {
      const at = getPath(server, field.path);
      if (!fieldApplies(field, ctx)) {
        if (at !== undefined) setPath(server, field.path, undefined);
        continue;
      }
      // the record's own value, untouched, unless the form says something else
      const was = kept ? kept[field.id] : at;
      let value = was;
      const sent = f && f[field.id] != null;
      if (sent && toForm(field, f[field.id]) !== toForm(field, was)) value = fromForm(field, f[field.id]);
      if (JSON.stringify(value) === JSON.stringify(at)) continue;
      setPath(server, field.path, value);
    }
  }

  /**
   * The ECH outbound patterniha published on 2026-10-20 (PattN P34 / PattNG
   * P67): the plain-DNS answer no longer carries the key and DoH to 1.1.1.1 is
   * reset on its SNI, so the query is sent h2c to 1.1.1.1/dns-query and this
   * outbound carries it to 1.1.1.1:443 under TLS with another name, the
   * certificate checked against the resolver's own (`fromMitM`).
   */
  const ECH_OUTBOUND_EXAMPLE = {
    tag: 'tls-repack-dns', protocol: 'direct', settings: { redirect: '1.1.1.1:443' },
    streamSettings: { security: 'tls', tlsSettings: { serverName: 'www.microsoft.com', verifyPeerCertByName: 'fromMitM,www.microsoft.com', alpn: ['fromMitM'], fingerprint: 'chrome' } }
  };

  /**
   * The editor's Example for the ECH outbound: the outbound above, and the ECH
   * value it goes with — asked over h2c of 1.1.1.1, under the name the field
   * already asks for (a query without one asks for the SNI, as before); an
   * empty field or a base64 list gets cloudflare-ech.com, the post's.
   */
  function echOutboundExample(ech) {
    const s = String(ech == null ? '' : ech).trim();
    const sep = s.indexOf('://');
    const plus = s.indexOf('+');
    const name = sep > -1 ? (plus > -1 && plus < sep ? s.slice(0, plus) : '') : 'cloudflare-ech.com';
    return { ech: (name ? name + '+' : '') + 'h2c://1.1.1.1/dns-query', echOutbound: JSON.stringify(ECH_OUTBOUND_EXAMPLE, null, 2) };
  }

  /** Does the field exist on `platform` ('desktop' | 'router' | 'android')? No `platforms`: everywhere. */
  function fieldOnPlatform(field, platform) {
    return !field.platforms || field.platforms.includes(platform);
  }

  return {
    FIELDS, TABS, PROTOCOLS, NETWORKS, FINGERPRINTS, SS_METHODS, PATH_FIELDS, SINGBOX_ONLY, SPOOF_NETWORKS,
    securitiesOf, hasTransport, singboxOnly, masqueHttpOf, contextOf, fieldApplies, fieldOnPlatform,
    getPath, setPath, toForm, fromForm, validate, readEncryption, readDialMode, presetOf, readPathFields, applyPathFields, specialsOf, ssPluginOf,
    spoofNameOk, sniSpoofRefusal, dialModeRefusal,
    ECH_OUTBOUND_EXAMPLE, echOutboundExample, FINALMASK_PRESETS, CIPHER_PRESETS, DIAL_MODE_PRESETS, DECOY_NETWORKS
  };
}));
