'use strict';
/**
 * Xray-PattN's `streamSettings.sockopt.dialMode`, read the way the core reads
 * it (patterniha/Xray-core v26.12.15: transport/internet/dialmode.go
 * parseDialMode, transport/internet/decoy/decoy.go Parse). A ";"-separated
 * list of options for the first writes of a dialed TCP connection:
 *
 *   oob[4|6].<v>[,<v>…]   each value 0–255 sent as an urgent (OOB) byte with one
 *                         of the first writes (Xray-PattN 26.10.27 and newer)
 *   ttl[4|6].<v>[,<v>…]   each of the first writes with that IP TTL / hop limit,
 *                         1–255 (26.11.30 and newer)
 *   Decoy222.[strict.][<method>.]<drop>.<name>
 *                         before the TLS ClientHello a decoy hello whose SNI is
 *                         <name> goes out and dies before the server; the
 *                         kernel's retransmission carries the real one
 *                         (26.12.14 and newer; Linux and Android only)
 *
 * `_` in a list leaves that write as it is. `oob` (`ttl`) cannot be combined
 * with `oob4`/`oob6` (`ttl4`/`ttl6`), each at most once; Decoy222 stands alone
 * and at most once. Decoy222's parts: `strict.` closes a connection that
 * cannot send the decoy instead of sending it plain; <method> clienthello (the
 * default), fullhello, hellostart, hostname or hex (then <name> is the decoy's
 * own bytes in hex, 6 bytes or more); <drop> auto, auto-ipopt, ipopt, md5 or
 * a TTL 1–255 written without a sign or a leading zero; <name> a host name —
 * never an IP literal, letters, digits, `-` and `.` only, no empty label.
 *
 * A value the core would refuse is refused here by name: the editor shows it
 * (serverFields.validate, serverEditor.js), the connect refuses it
 * (src/main/dialModeGate.js) — a Decoy222 typo fails PattN's load, any other
 * fails every dial ("unsupported dialMode") with nothing said in the window.
 *
 * One file for the window (window.DialMode) and for Node, as ruleValues.js
 * is; it touches neither the DOM nor the file system.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DialMode = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const DECOY = 'Decoy222';
  /** The first Xray-PattN that takes each family (the fork's release notes; xrayManager asks the installed one). */
  const SINCE = { oob: '26.10.27', ttl: '26.11.30', decoy: '26.12.14' };
  /** Decoy222's methods (decoy.go methodNames); the first is the default. */
  const METHODS = ['clienthello', 'fullhello', 'hellostart', 'hostname', 'hex'];
  /** Decoy222's drops by name (decoy.go dropNames); a TTL 1–255 is the other kind. */
  const DROPS = ['auto', 'auto-ipopt', 'ipopt', 'md5'];

  /** strings.Cut(s, '.'): what is before the first dot and after it ('' when there is none). */
  function cut(s) {
    const i = s.indexOf('.');
    return i === -1 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)];
  }

  /** strconv.Atoi: an optional sign and decimal digits; null for anything else. */
  function atoi(s) {
    return /^[+-]?\d+$/.test(s) ? Number(s) : null;
  }

  /** Go's net.ParseIP on a dotted quad: four fields 0–255, no leading zero. */
  function isIPv4(s) {
    const p = s.split('.');
    return p.length === 4 && p.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255);
  }

  /** decoy.ValidName: what crypto/tls sends as an SNI — no IP, no trailing dot, no empty label. */
  function validName(name) {
    const s = String(name == null ? '' : name);
    if (!s || s.length > 253 || isIPv4(s)) return false;
    if (s.split('.').some((l) => !l || l.length > 63)) return false;
    return /^[A-Za-z0-9.-]+$/.test(s);
  }

  /** A `<v>[,<v>…]` list: a value min–255 or `_` per write; null when the core would refuse it. */
  function parseList(list, min) {
    if (list === '') return null;
    const steps = [];
    for (const part of list.split(',')) {
      if (part === '_') { steps.push(null); continue; }
      const n = atoi(part);
      if (n === null || n < min || n > 255) return null;
      steps.push(n);
    }
    return steps;
  }

  /**
   * What follows `Decoy222.`: { strict, method, drop, ttl?, name?, hex? }, or
   * null when the core refuses it.
   */
  function parseDecoy(spec) {
    let [word, rest] = cut(spec);
    const out = { strict: false, method: METHODS[0], drop: '' };
    if (word === 'strict') { out.strict = true; [word, rest] = cut(rest); }
    if (METHODS.includes(word)) { out.method = word; [word, rest] = cut(rest); }
    if (DROPS.includes(word)) out.drop = word;
    else if (/^[1-9]\d{0,2}$/.test(word) && Number(word) <= 255) { out.drop = 'ttl'; out.ttl = Number(word); }
    else return null;
    if (out.method === 'hex') {
      // hex.DecodeString, and more than a TLS record header (5 bytes)
      if (!/^([0-9A-Fa-f]{2})+$/.test(rest) || rest.length / 2 <= 5) return null;
      out.hex = rest.toLowerCase();
      return out;
    }
    if (!validName(rest)) return null;
    out.name = rest.toLowerCase();
    return out;
  }

  /**
   * A dialMode as the core reads it. null for none (empty or blank);
   * `{ bad, part? }` for one it refuses — bad: 'unknown' (an option it has not
   * got), 'list' (a value out of range), 'decoy' (Decoy222's parts), 'twice'
   * (an option given twice, or `oob` beside `oob4`/`oob6`), 'alone' (Decoy222
   * beside oob or ttl); otherwise `{ oob: [{ family, steps }], ttl: […],
   * decoy: {…} | null }` — family '', '4' or '6', a step null for `_`.
   * The editor trims what it stores; the core does not, so neither does this.
   */
  function parse(v) {
    const s = v == null ? '' : String(v);
    if (!s.trim()) return null;
    const out = { oob: [], ttl: [], decoy: null };
    const seen = new Set();
    for (const entry of s.split(';')) {
      if (entry.indexOf(DECOY + '.') === 0) {
        const d = parseDecoy(entry.slice(DECOY.length + 1));
        if (!d) return { bad: 'decoy', part: entry };
        if (seen.has(DECOY)) return { bad: 'twice', part: DECOY };
        out.decoy = d;
        seen.add(DECOY);
        continue;
      }
      const [head, list] = cut(entry);
      const m = entry.indexOf('.') === -1 ? null : /^(oob|ttl)([46]?)$/.exec(head);
      if (!m) return { bad: 'unknown', part: entry };
      const [, name, family] = m;
      if (seen.has(name + family)) return { bad: 'twice', part: name + family };
      seen.add(name + family);
      const steps = parseList(list, name === 'ttl' ? 1 : 0);
      if (!steps) return { bad: 'list', part: entry };
      out[name].push({ family, steps });
    }
    for (const name of ['oob', 'ttl']) {
      if (seen.has(name) && (seen.has(name + '4') || seen.has(name + '6'))) return { bad: 'twice', part: name };
    }
    if (out.decoy && seen.size > 1) return { bad: 'alone', part: DECOY };
    return out;
  }

  /** The families a parsed dialMode uses, in SINCE's order: 'oob', 'ttl', 'decoy'. */
  function families(p) {
    if (!p || p.bad) return [];
    return ['oob', 'ttl', 'decoy'].filter((f) => (f === 'decoy' ? !!p.decoy : p[f].length > 0));
  }

  /** The i18n key the editor says a refusal with (i18n.js `edit.err.dialMode*`). */
  function reasonKey(bad) {
    if (bad === 'decoy') return 'edit.err.dialModeDecoy';
    if (bad === 'alone') return 'edit.err.dialModeAlone';
    if (bad === 'twice') return 'edit.err.dialModeTwice';
    return 'edit.err.dialMode';
  }

  /** Does this text name Decoy222 at all (the core's own test before it parses: CheckDialMode)? */
  function namesDecoy(v) {
    return String(v == null ? '' : v).toLowerCase().indexOf(DECOY.toLowerCase()) !== -1;
  }

  return { DECOY, SINCE, METHODS, DROPS, parse, parseDecoy, validName, families, reasonKey, namesDecoy };
}));
