'use strict';
/**
 * Which throwaway config a latency test runs, and on which core.
 *
 * A test measures the path the connection would take, so a single server whose
 * connection runs on sing-box — its own choice in the edit form, or a
 * Hysteria2 with a certificate only sing-box can accept (engineChoice
 * .needsInsecureCore) — is measured on sing-box when it is installed. On
 * Xray it would report an error for a server that connects fine. Everything
 * else (and a server sing-box cannot translate) is measured on an Xray-format
 * core, as before.
 *
 * TUIC and AnyTLS have no Xray at all (engineChoice.isSingboxOnly): measured
 * on sing-box or refused, saying why, as their connect is — sing-box not
 * installed, a router, a pinned certificate; inside a chain or a group the
 * Xray test config refuses them by name (configBuilder.cloneOut).
 *
 * A target with Xray-PattN's dialMode (OOB bytes, TTLs, the Decoy222 SNI
 * spoof) is measured on Xray-PattN, as its connect runs (xrayManager
 * .validateWithFallback): the official core would dial without it. A Decoy222
 * one is refused, saying why, where its connect is (dialModeGate.js: Windows
 * and macOS, a fragment, a later hop …), and always tested on a core of its
 * own — Xray-PattN refuses a whole config over one such outbound on a
 * platform without it, which would take a batch down with it.
 */
const { chooseEngine, testEngineFor, planServers, isSingboxOnly, singboxOnlyError } = require('./engineChoice');
const { engineFormat } = require('./engines');
const { buildTestConfig } = require('./configBuilder');
const { buildSingboxConfig } = require('./singboxBuilder');
const { masqueHttpOf } = require('../renderer/serverFields');
const { dialModeIn, aloneIn, decoyPlanRefusal, decoyConfigRefusal } = require('./dialModeGate');

/** The Xray-format core a test of `target` (a server, a group, a chain) runs on: Xray-PattN for a dialMode. */
function testEngineOf(target, defaultEngine) {
  if (dialModeIn(target)) return 'xray-pattn';
  return testEngineFor(chooseEngine(Array.isArray(target) ? { mode: 'chain', chain: target } : { mode: 'single', server: target }, defaultEngine));
}

/**
 * @param target  a server record, or a chain (an array of them)
 * @param port    the local SOCKS port the test listens on
 * @param opts    { defaultEngine, hasSingbox, dnsRemote, router, lang, cutHello, singboxVersion, platform } — cutHello and
 *                singboxVersion: the path reads names (helloCut.js), so a test cuts the hello as the live core does, on
 *                sing-box by its version; platform: process.platform when not given (a Decoy222's, dialModeGate.js)
 * @returns { engine, config, single } — `single`: this target needs a core of its own (no batching)
 */
function latencyTest(target, port, opts = {}) {
  const isChain = Array.isArray(target);
  const plan = isChain ? { mode: 'chain', chain: target } : { mode: 'single', server: target };
  const engine = chooseEngine(plan, opts.defaultEngine);
  const sb = { socksPort: port, httpPort: 0, dnsRemote: opts.dnsRemote, logLevel: 'error', cutHello: !!opts.cutHello, singboxVersion: opts.singboxVersion };
  if (!isChain && isSingboxOnly(target)) {
    if (opts.router) throw new Error(singboxOnlyError(target, 'router', opts.lang));
    if (!opts.hasSingbox) throw new Error(singboxOnlyError(target, 'missing', opts.lang));
    try {
      return { engine: 'sing-box', config: buildSingboxConfig(target, sb), single: true };
    } catch { throw new Error(singboxOnlyError(target, 'pin', opts.lang)); }
  }
  // a dialMode Xray-PattN would refuse, or Decoy222 where it cannot run: the row says why, as the connect would
  // (dialModeGate.js) — a malformed one too, which names no Decoy222 the parse could read
  const decoy = aloneIn(target);
  const platform = opts.platform || process.platform;
  if (dialModeIn(target)) {
    const why = decoyPlanRefusal(plan, { lang: opts.lang }, { platform });
    if (why) throw new Error(why);
  }
  if (!isChain && opts.hasSingbox && engineFormat(engine) === 'sing-box') {
    try {
      const config = buildSingboxConfig(target, sb);
      return { engine: 'sing-box', config, single: true };
    } catch { /* a server sing-box cannot carry is measured on Xray */ }
  }
  const config = buildTestConfig(target, port, opts.cutHello ? { cutHello: true } : undefined);
  if (dialModeIn(target)) {
    const why = decoyConfigRefusal(config, { platform, lang: opts.lang, servers: planServers(plan) });
    if (why) throw new Error(why);
  }
  return { engine: dialModeIn(target) ? 'xray-pattn' : testEngineFor(engine), config, single: decoy };
}

/**
 * Does this target's test need a core of its own (see latencyTest)? Builds a
 * config only for a server that would run on sing-box. A TUIC / AnyTLS — or a
 * group holding one — always does: in a batch its refusal (latencyTest, or the
 * Xray test config's) would take every other target of the batch down with it;
 * so does a Decoy222 one, a chain's too (dialModeGate.js: refused, or the whole
 * config refused by Xray-PattN where it has none).
 */
function testsAlone(target, opts = {}) {
  if (aloneIn(target)) return true;
  if (Array.isArray(target)) return false;
  if (planServers({ mode: 'single', server: target }).some(isSingboxOnly)) return true;
  if (!opts.hasSingbox) return false;
  return engineFormat(chooseEngine({ mode: 'single', server: target }, opts.defaultEngine)) === 'sing-box' &&
    latencyTest(target, 1, opts).single;
}

/**
 * A server that has no TCP port to knock on: WireGuard and Hysteria2 listen
 * on UDP only, so a TCP ping of them says nothing at all about the server
 * (it failed for every one of them). The real-delay test still measures them.
 * MASQUE likewise over HTTP/3 (QUIC); over HTTP/2 it is TCP like any other.
 * TUIC is QUIC too; AnyTLS is TLS over TCP, knocked on like any other.
 */
function udpOnly(server) {
  const ob = server && server.outbound;
  const p = server && ((ob && ob.protocol) || server.protocol);
  if (p === 'masque') return masqueHttpOf(ob && ob.streamSettings && ob.streamSettings.tlsSettings) !== 'h2';
  return p === 'wireguard' || p === 'hysteria' || p === 'hysteria2' || p === 'tuic';
}

module.exports = { latencyTest, testsAlone, testEngineOf, udpOnly };
