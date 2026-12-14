'use strict';
/**
 * Xray-PattN's dialMode at the connect and at a test: what the core would
 * refuse, or silently not do, refused here by name in the app's language
 * (D-010) — the second SNI spoof above all, `Decoy222` (D-050).
 *
 * Decoy222 (patterniha/Xray-core v26.12.14+, transport/internet/decoy): before
 * the TLS ClientHello a decoy hello naming another host goes out and dies
 * before the server; the kernel's retransmission carries the real one. What
 * the core says about it (infra/conf/transport_sockopt.go, dialmode.go):
 *
 *  - Linux and Android only: anywhere else the config is refused at load
 *    ("works only on Linux and Android") — the whole config, every server of
 *    a group, a chain or the pool with it. The desktop on Windows or macOS
 *    refuses it here and names the SNI spoof extension (sing-box, sniSpoof.js)
 *    or the router; Linux desktops and the OpenWrt router (`linux` too) run it.
 *  - not with tcpFastOpen or tcpMptcp (refused at load);
 *  - not with oob or ttl in the same dialMode (refused at load; dialMode.js);
 *  - on an outbound with a dialerProxy it "does nothing" and only warns: the
 *    decoy acts on the socket the outbound dials itself. So it may sit on a
 *    server connected alone, a chain's FIRST hop (later hops dial the one
 *    before; the chain relay, configBuilder.relayHopDials, only ever moves a
 *    dial that already had a dialerProxy — never a first hop's), a group's
 *    member, the pool's and a routing rule's own servers, a LAN user's own
 *    server — never a later hop, a target riding a base, or a server whose
 *    Fragment / Noise field builds a dialer it dials through
 *    (configBuilder.applyFragments). The structure is read off the config
 *    that will run (decoyConfigRefusal), not guessed from the plan.
 *  - not under a finalmask that splits the ClientHello (`fragment`): the
 *    decoy is cut from a whole hello. The app's own hello cut (helloCut.js)
 *    never touches an outbound with any dialMode (`cuttable`).
 *  - a TLS ClientHello over TCP (TLS or REALITY over tcp, ws, grpc,
 *    httpupgrade, xhttp — not mKCP, not XHTTP over HTTP/3): anything else
 *    has no hello to cut a decoy from and is sent plain (or closed, strict).
 *  - and not beside the sing-box SNI spoof on the same record: that one runs
 *    the config on sing-box, which has no dialMode (singboxBuilder.spoofHello).
 *
 * The versions (26.10.27 oob, 26.11.30 ttl, 26.12.14 Decoy222) are asked of
 * the installed Xray-PattN by xrayManager.validateWithFallback, as before.
 *
 * Pure: the platform is the caller's (`opts.platform`, process.platform when
 * not given) — shared by main.js, service.js and latencyTest.js.
 */

const DM = require('../renderer/dialMode');
const { spoofsSni } = require('./sniSpoof');
const { planServers } = require('./engineChoice');

/** The transports a Decoy222 hello rides (the core's names and their aliases). */
const DECOY_NETWORKS = new Set(['tcp', 'raw', 'ws', 'websocket', 'grpc', 'gun', 'httpupgrade', 'xhttp', 'splithttp']);
/** The outbounds whose own stream carries the TLS hello; a freedom (a JSON config's direct with Decoy222) carries the app's. */
const PROXY_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** An outbound's dialMode text ('' for none). */
function dialModeOf(o) {
  const so = isObj(o) && isObj(o.streamSettings) && isObj(o.streamSettings.sockopt) ? o.streamSettings.sockopt : null;
  return so && typeof so.dialMode === 'string' && so.dialMode.trim() ? so.dialMode : '';
}

/** Every outbound a record dials with: its own, and a JSON server's helpers. */
function outboundsOf(server) {
  if (!isObj(server)) return [];
  return [server.outbound, ...(Array.isArray(server.extraOutbounds) ? server.extraOutbounds : [])].filter(isObj);
}

/** The Decoy222 option a record asks for (dialMode.js parseDecoy's), or null. */
function decoyOf(server) {
  for (const o of outboundsOf(server)) {
    const p = DM.parse(dialModeOf(o));
    if (p && !p.bad && p.decoy) return p.decoy;
  }
  return null;
}

/** Does any server of a test target — a server, a group, a chain (an array) — dial with a dialMode? */
function dialModeIn(target) {
  const plan = Array.isArray(target) ? { mode: 'chain', chain: target } : { mode: 'single', server: target };
  return planServers(plan).some((s) => outboundsOf(s).some((o) => !!dialModeOf(o)));
}

/** …and with a Decoy222 one? */
function decoyIn(target) {
  const plan = Array.isArray(target) ? { mode: 'chain', chain: target } : { mode: 'single', server: target };
  return planServers(plan).some((s) => !!decoyOf(s));
}

/**
 * Must a test of this target run on a core of its own? Yes when one of its
 * dialModes names Decoy222 or does not parse: Xray-PattN refuses such a config
 * at load (CheckDialMode), and in a batch that refusal would take every other
 * target down with it.
 */
function aloneIn(target) {
  const plan = Array.isArray(target) ? { mode: 'chain', chain: target } : { mode: 'single', server: target };
  return planServers(plan).some((s) => outboundsOf(s).some((o) => {
    const dm = dialModeOf(o);
    if (!dm) return false;
    const p = DM.parse(dm);
    return !p || !!p.bad || DM.namesDecoy(dm);
  }));
}

/** tcpFastOpen as the core reads it: true, or a number above 0, turns it on. */
const tfoOn = (v) => v === true || (typeof v === 'number' && v > 0);

/** A finalmask that splits the ClientHello over TCP (a `fragment` TCP mask). */
function cutsHello(fm) {
  return isObj(fm) && Array.isArray(fm.tcp) && fm.tcp.some((m) => isObj(m) && String(m.type || '').toLowerCase() === 'fragment');
}

/** Does this outbound send a TLS ClientHello over TCP on its own socket? */
function tlsOverTcp(o) {
  const ss = isObj(o.streamSettings) ? o.streamSettings : {};
  const sec = String(ss.security || 'none').toLowerCase();
  if (sec !== 'tls' && sec !== 'reality') return false;
  const net = String(ss.network || 'tcp').toLowerCase();
  if (!DECOY_NETWORKS.has(net)) return false;
  const alpn = [].concat((isObj(ss.tlsSettings) && ss.tlsSettings.alpn) || []).map((a) => String(a).toLowerCase());
  return !((net === 'xhttp' || net === 'splithttp') && alpn.length > 0 && alpn.every((a) => a === 'h3'));
}

/**
 * What is wrong with one outbound's dialMode on `platform`, or null:
 * { why, detail? } — why one of 'syntax' (detail: the value), 'platform'
 * (detail: the platform), 'tfo', 'fragment', 'noise', 'tls', 'dialer'.
 * `structural`: the config's own outbound, so a dialerProxy counts (the plan's
 * records have none of their own but a JSON server's).
 */
function outboundProblem(o, platform, structural) {
  const dm = dialModeOf(o);
  if (!dm) return null;
  const p = DM.parse(dm);
  if (p && p.bad) return { why: 'syntax', detail: dm.trim(), bad: p.bad };
  if (!p || !p.decoy) return null;
  if (platform !== 'linux' && platform !== 'android') return { why: 'platform', detail: platform };
  const ss = isObj(o.streamSettings) ? o.streamSettings : {};
  const so = isObj(ss.sockopt) ? ss.sockopt : {};
  if (tfoOn(so.tcpFastOpen) || so.tcpMptcp === true) return { why: 'tfo' };
  if (o._fragment || cutsHello(ss.finalmask) || cutsHello(ss.finalMask)) return { why: 'fragment' };
  if (o._noise) return { why: 'noise' };
  if (PROXY_PROTOCOLS.has(o.protocol) && !tlsOverTcp(o)) return { why: 'tls' };
  if (structural && typeof so.dialerProxy === 'string' && so.dialerProxy) return { why: 'dialer', detail: so.dialerProxy };
  return null;
}

/**
 * Why a plan cannot run its dialModes, in `settings.lang`, or null — every
 * record it dials (a group's members, a chain's hops, the pool's and the
 * rules' targets), before a core is chosen: one the core would refuse
 * (`syntax`), Decoy222 beside the sing-box SNI spoof on the same record (its
 * extension installed: that record would run on sing-box), on a platform that
 * has none, or beside what it cannot work with. Where it sits in the config —
 * a dialerProxy — is decoyConfigRefusal's.
 * opts: { platform } (process.platform when not given).
 */
function decoyPlanRefusal(plan, settings, opts = {}) {
  const platform = opts.platform || process.platform;
  const lang = settings && settings.lang;
  for (const s of planServers(plan)) {
    const outs = outboundsOf(s);
    const syntax = outs.map((o) => outboundProblem(o, 'linux', false)).find((pr) => pr && pr.why === 'syntax');
    if (syntax) return decoyError(s, 'syntax', lang, syntax.detail, syntax.bad);
    if (decoyOf(s) && spoofsSni(s, settings)) return decoyError(s, 'sniSpoof', lang);
    for (const o of outs) {
      const pr = outboundProblem(o, platform, false);
      if (pr) return decoyError(s, pr.why, lang, pr.detail, pr.bad);
    }
  }
  return null;
}

/**
 * The config that will run, read for what decoyPlanRefusal cannot see: a
 * Decoy222 on an outbound that dials through another (a chain's later hop, a
 * target riding a base, a dialer), where the core ignores it — and a raw JSON
 * config's own outbounds, whatever they carry. The message names the record
 * (`opts.servers`: the plan's, matched by their dialMode and address) or the
 * outbound's tag. opts: { platform, lang, servers }.
 */
function decoyConfigRefusal(config, opts = {}) {
  const platform = opts.platform || process.platform;
  const outs = (config && Array.isArray(config.outbounds) ? config.outbounds : []).filter(isObj);
  for (const o of outs) {
    if (!dialModeOf(o)) continue;
    const pr = outboundProblem(o, platform, true);
    if (pr) return decoyError({ name: nameOf(o, opts.servers) }, pr.why, opts.lang, pr.detail, pr.bad);
  }
  return null;
}

/** The address an outbound dials (vnext / servers / a flat settings), lower-cased; '' for none. */
function addressOf(o) {
  const st = isObj(o && o.settings) ? o.settings : {};
  const first = (Array.isArray(st.vnext) && st.vnext[0]) || (Array.isArray(st.servers) && st.servers[0]) || st;
  return String((isObj(first) && first.address) || '').toLowerCase();
}

/** The record a config outbound came from — the same dialMode, at the same address where one is known — or its tag. */
function nameOf(o, servers) {
  const dm = dialModeOf(o).trim();
  const list = (Array.isArray(servers) ? servers : []).filter(isObj);
  const same = list.filter((s) => outboundsOf(s).some((x) => dialModeOf(x).trim() === dm));
  const at = same.find((s) => outboundsOf(s).some((x) => addressOf(x) && addressOf(x) === addressOf(o)));
  const hit = at || same[0];
  return String((hit && hit.name) || o.tag || 'config');
}

const PLATFORM_NAMES = { win32: 'Windows', darwin: 'macOS' };

/**
 * Why a dialMode cannot run, in the app's language (en, else Persian):
 *  - 'syntax':   the core refuses the value (`detail`: it; `bad`: dialMode.js's reason)
 *  - 'platform': Decoy222 on Windows or macOS (`detail`: the platform)
 *  - 'sniSpoof': Decoy222 and the sing-box SNI spoof on one record
 *  - 'tfo':      Decoy222 with TCP Fast Open or Multipath TCP
 *  - 'fragment': Decoy222 with the Fragment field or a finalmask fragment
 *  - 'noise':    Decoy222 with the Noise field
 *  - 'tls':      Decoy222 on a server with no TLS hello over TCP
 *  - 'dialer':   Decoy222 on an outbound that dials through another (`detail`: its tag)
 */
function decoyError(server, why, lang, detail, bad) {
  const name = String((server && server.name) || 'config');
  const en = lang === 'en';
  switch (why) {
    case 'syntax': {
      const what = {
        decoy: en ? 'Decoy222’s parts: Decoy222.[strict.][method.]<auto|auto-ipopt|ipopt|md5|1–255>.<host name>' : 'اجزای Decoy222: Decoy222.[strict.][روش.]<auto|auto-ipopt|ipopt|md5|1 تا 255>.<نام دامنه>',
        alone: en ? 'Decoy222 stands alone, once — not with oob or ttl' : 'Decoy222 تنها و یک بار می‌آید — نه با oob یا ttl',
        twice: en ? 'an option given twice, or oob/ttl beside its 4/6 form' : 'گزینه‌ای دو بار، یا oob/ttl کنار شکل 4/6 خودش',
        list: en ? 'a value out of range: oob bytes 0–255, ttl 1–255, or _' : 'مقداری بیرون از بازه: بایت oob از 0 تا 255، ttl از 1 تا 255، یا _'
      }[bad] || (en ? 'an option Xray-PattN does not have: oob, ttl or Decoy222' : 'گزینه‌ای که Xray-PattN ندارد: oob، ttl یا Decoy222');
      return en
        ? `"${name}": its dialMode "${detail}" is not one Xray-PattN takes (${what}) — it would fail every connection. Fix it in its editor (Advanced → dialMode).`
        : `«${name}»: dialModeِ «${detail}» را Xray-PattN قبول نمی‌کند (${what}) — همهٔ اتصال‌ها شکست می‌خورد. در ویرایشگرش (پیشرفته ← dialMode) درستش کن.`;
    }
    case 'platform': {
      const os = PLATFORM_NAMES[detail] || String(detail || '');
      return en
        ? `"${name}" uses Decoy222 (its dialMode), Xray-PattN’s SNI spoof, which works only on Linux and on the router — not on ${os}. Here, use the SNI spoof extension (sing-box) for this config instead, or run it on the router.`
        : `«${name}» از Decoy222 (در dialModeاش) استفاده می‌کند، جعل SNIِ Xray-PattN، که فقط روی لینوکس و روتر کار می‌کند — نه روی ${os}. این‌جا به‌جایش افزونهٔ جعل SNI (sing-box) را برای این کانفیگ روشن کن، یا آن را روی روتر اجرا کن.`;
    }
    case 'sniSpoof':
      return en
        ? `"${name}" has two SNI spoofs on: Decoy222 (its dialMode, Xray-PattN) and SNI spoof (sing-box) — one connection can carry one. Keep one: clear the dialMode (Advanced) or turn SNI spoof off (Security).`
        : `«${name}» دو جعل SNI روشن دارد: Decoy222 (در dialMode، با Xray-PattN) و جعل SNI (با sing-box) — یک اتصال فقط یکی را می‌برد. یکی را نگه دار: dialMode را پاک کن (پیشرفته) یا جعل SNI را خاموش کن (امنیت).`;
    case 'tfo':
      return en
        ? `"${name}": Decoy222 cannot run with TCP Fast Open or Multipath TCP (Xray-PattN refuses the config) — turn them off in its editor (Advanced → Socket).`
        : `«${name}»: Decoy222 با TCP Fast Open یا Multipath TCP اجرا نمی‌شود (Xray-PattN کانفیگ را رد می‌کند) — در ویرایشگرش (پیشرفته ← سوکت) خاموششان کن.`;
    case 'fragment':
      return en
        ? `"${name}": Decoy222 cannot run with a fragment that cuts the ClientHello (its Fragment field or a finalmask fragment) — the decoy is cut from a whole hello. Remove one of them.`
        : `«${name}»: Decoy222 با فرگمنتی که ClientHello را می‌بُرد (فیلد فرگمنت یا fragmentِ finalmask) اجرا نمی‌شود — فریب از یک ClientHelloِ کامل ساخته می‌شود. یکی را بردار.`;
    case 'noise':
      return en
        ? `"${name}": Decoy222 cannot run with Noise — the noise dials the server through another outbound, and Decoy222 works only on the outbound that dials it itself. Remove one of them.`
        : `«${name}»: Decoy222 با نویز اجرا نمی‌شود — نویز از راه یک outboundِ دیگر به سرور وصل می‌شود و Decoy222 فقط روی outboundی کار می‌کند که خودش وصل می‌شود. یکی را بردار.`;
    case 'tls':
      return en
        ? `"${name}": Decoy222 replaces a TLS ClientHello sent over TCP, and this config sends none (no TLS or REALITY, or mKCP / HTTP/3) — clear its dialMode.`
        : `«${name}»: Decoy222 جای ClientHelloِ TLS روی TCP را می‌گیرد و این کانفیگ چنین چیزی نمی‌فرستد (بدون TLS یا REALITY، یا mKCP / HTTP/3) — dialModeاش را پاک کن.`;
    case 'dialer':
      return en
        ? `"${name}": Decoy222 works only on the outbound that dials the server itself, and here it dials through another (${detail || 'a dialer'}): a later hop of a chain, a target riding a base, or a dialer — Xray-PattN would ignore it there. Put it on the chain’s first hop, or connect the server alone.`
        : `«${name}»: Decoy222 فقط روی outboundی کار می‌کند که خودش به سرور وصل می‌شود، و این‌جا از راه یکی دیگر (${detail || 'یک dialer'}) وصل می‌شود: هاپِ بعدیِ یک زنجیره، مقصدی روی یک پایه، یا یک dialer — Xray-PattN آن‌جا نادیده‌اش می‌گیرد. آن را روی هاپ اول زنجیره بگذار، یا سرور را تنها وصل کن.`;
    default:
      return en ? `"${name}": its dialMode cannot run.` : `«${name}»: dialModeاش اجرا نمی‌شود.`;
  }
}

module.exports = {
  DECOY_NETWORKS, dialModeOf, decoyOf, dialModeIn, decoyIn, aloneIn, outboundProblem, decoyPlanRefusal, decoyConfigRefusal, decoyError
};
