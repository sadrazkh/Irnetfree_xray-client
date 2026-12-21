'use strict';
/**
 * Xray-PattN's `streamSettings.sockopt.dialMode`, read the way the core reads
 * it (patterniha/Xray-core: transport/internet/dialmode.go parseDialMode,
 * transport/internet/decoy/decoy.go Parse). A ";"-separated list of options
 * for the first writes of a dialed TCP connection:
 *
 *   oob[4|6].<v>[,<v>…]   each value 0–255 sent as an urgent (OOB) byte with one
 *                         of the first writes (Xray-PattN 26.10.27 and newer)
 *   ttl[4|6].<v>[,<v>…]   each of the first writes with that IP TTL / hop limit,
 *                         1–255 (26.11.30 and newer)
 *   Decoy222.…            before the TLS ClientHello a decoy naming another host
 *                         goes out and dies before the server; the kernel's
 *                         retransmission carries the real one (26.12.14 and newer)
 *
 * `_` in a list leaves that write as it is. `oob` (`ttl`) cannot be combined
 * with `oob4`/`oob6` (`ttl4`/`ttl6`), each at most once; Decoy222 stands alone
 * and at most once.
 *
 * Decoy222 has two grammars (D-051):
 *
 *   26.12.14–26.12.15  Decoy222.[strict.][<method>.]<drop>.<name>
 *       method clienthello (the default), fullhello, hellostart, hostname, hex;
 *       drop auto, auto-ipopt, ipopt, md5 or a TTL 1–255 — always said.
 *   26.12.20 and newer Decoy222.[strict.][transmitfile.][<method>.][<drop>.]<name>
 *       method hello (= clienthello, the default), swap (= fullhello), hex, get,
 *       post, embed; drop auto (the default), ipopt, md5 or a TTL 1–255 — when
 *       it is left out the name must hold a dot. hellostart, hostname and
 *       auto-ipopt are gone (the core refuses them); `auto` falls back to ipopt
 *       and md5 itself now. embed takes auto or a TTL only. transmitfile: on
 *       Windows the TransmitFile path even as administrator (no WinDivert).
 *       A hex decoy may start with 0x. Windows joins Linux and Android; embed
 *       (the decoy inside the real hello's own uTLS ClientHello) runs anywhere.
 *
 * A value either grammar takes is taken here (`parse`), and `forVersion`
 * writes it the way the installed core reads it at the last step (coreCompat):
 * a 26.12.15-style value on 26.12.20 (hellostart/hostname → swap, auto-ipopt →
 * auto), a 26.12.20-style one on 26.12.15 where it can be said there (hello →
 * clienthello, swap → fullhello, the default drop said, transmitfile and 0x
 * left out). get, post and embed have no older form: they need 26.12.20
 * (`decoyNeed`). <name> is a host name — never an IP literal, letters, digits,
 * `-` and `.` only, no empty label; the hex method's is the decoy's own bytes,
 * 6 bytes or more.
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
  /**
   * The first Xray-PattN that takes each family (the fork's release notes; xrayManager asks the
   * installed one): `decoy2` is Decoy222's second grammar, Windows, and get / post / embed.
   */
  const SINCE = { oob: '26.10.27', ttl: '26.11.30', decoy: '26.12.14', decoy2: '26.12.20' };
  /** Decoy222's methods from 26.12.20 (decoy.go methods); the first is the default. */
  const METHODS = ['hello', 'swap', 'hex', 'get', 'post', 'embed'];
  /** 26.12.15's names that 26.12.20 still reads (decoy.go methods' `old`). */
  const ALIASES = { clienthello: 'hello', fullhello: 'swap' };
  /** 26.12.15's methods that 26.12.20 refuses, and what is written for them there. */
  const GONE_METHODS = { hellostart: 'swap', hostname: 'swap' };
  /** Decoy222's drops by name from 26.12.20 (decoy.go dropWords); a TTL 1–255 is the other kind. */
  const DROPS = ['auto', 'ipopt', 'md5'];
  /** 26.12.15's drop that 26.12.20 refuses: its `auto` falls back to ipopt and md5 itself. */
  const GONE_DROPS = { 'auto-ipopt': 'auto' };
  /** 26.12.15's grammar: its methods (clienthello the default) and drops (decoy.go methodNames / dropNames). */
  const OLD = { methods: ['clienthello', 'fullhello', 'hellostart', 'hostname', 'hex'], drops: ['auto', 'auto-ipopt', 'ipopt', 'md5'] };
  /** The methods with no 26.12.15 form: they need SINCE.decoy2. */
  const NEW_ONLY = ['get', 'post', 'embed'];
  /** map[k] for the map's own keys only: a label such as "constructor" is a name's first label, never an alias (Go's switch). */
  const own = (map, k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : undefined);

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

  /** A decoy's own bytes as hex.DecodeString reads them, more than a TLS record header (5 bytes); lower-cased, or null. */
  function hexBytes(s) {
    return /^([0-9A-Fa-f]{2})+$/.test(s) && s.length / 2 > 5 ? s.toLowerCase() : null;
  }

  /**
   * strconv.Atoi on a drop word: an int64 (a sign allowed, leading zeros too), else null —
   * a number past int64 is no number to Go, so the word is part of the name.
   */
  function atoi64(s) {
    if (!/^[+-]?\d+$/.test(s)) return null;
    const n = BigInt(s);
    return n > 9223372036854775807n || n < -9223372036854775808n ? null : Number(n);
  }

  /**
   * What follows `Decoy222.` as 26.12.15's decoy.Parse reads it:
   * { strict, method, drop, ttl?, name?, hex?, words } or null. `words`: as written.
   */
  function parseOld(spec) {
    let [word, rest] = cut(spec);
    const out = { strict: false, transmitFile: false, method: 'clienthello', drop: '' };
    const words = { method: '', drop: '' };
    if (word === 'strict') { out.strict = true; [word, rest] = cut(rest); }
    if (OLD.methods.includes(word)) { out.method = words.method = word; [word, rest] = cut(rest); }
    if (OLD.drops.includes(word)) out.drop = word;
    else if (/^[1-9]\d{0,2}$/.test(word) && Number(word) <= 255) { out.drop = 'ttl'; out.ttl = Number(word); }
    else return null;
    words.drop = word;
    if (out.method === 'hex') {
      const h = hexBytes(rest);
      if (!h) return null;
      out.hex = h;
    } else {
      if (!validName(rest)) return null;
      out.name = rest.toLowerCase();
    }
    out.words = Object.assign(words, { text: rest });
    return out;
  }

  /**
   * What follows `Decoy222.` as 26.12.20's decoy.Parse reads it, step for step:
   * { strict, transmitFile, method, drop, ttl?, name?, hex?, words } or null.
   */
  function parseNew(spec) {
    let [word, rest] = cut(spec);
    const out = { strict: false, transmitFile: false, method: 'hello', drop: 'auto' };
    const words = { method: '', drop: '' };
    if (word === 'strict') { out.strict = true; [word, rest] = cut(rest); }
    if (word === 'transmitfile' && rest.includes('.')) { out.transmitFile = true; [word, rest] = cut(rest); }
    if ((word === 'hellostart' || word === 'hostname') && rest.includes('.')) return null;
    const m = METHODS.includes(word) ? word : own(ALIASES, word);
    if (m && (m === 'hex' || rest.includes('.'))) { out.method = m; words.method = word; [word, rest] = cut(rest); }
    let name = word;
    let said = false;
    if (rest !== '') {
      name = word + '.' + rest;
      if (word === 'auto-ipopt') return null;
      const n = DROPS.includes(word) ? null : atoi64(word);
      if (DROPS.includes(word)) { out.drop = word; said = true; }
      else if (n !== null) {
        if (n < 1 || n > 255 || String(n) !== word) return null;
        out.drop = 'ttl'; out.ttl = n; said = true;
      }
      if (said) { name = rest; words.drop = word; }
    }
    if (out.method === 'embed' && out.drop !== 'auto' && out.drop !== 'ttl') return null;
    if (out.method === 'hex') {
      const h = hexBytes(name.indexOf('0x') === 0 ? name.slice(2) : name);
      if (!h) return null;
      out.hex = h;
    } else {
      if (!validName(name) || (!said && !name.includes('.'))) return null;
      out.name = name.toLowerCase();
    }
    out.words = Object.assign(words, { text: name });
    return out;
  }

  /**
   * What follows `Decoy222.`, read by either grammar — 26.12.20's first:
   * { strict, transmitFile, method, drop, ttl?, name?, hex?, grammar, words } or
   * null when neither core takes it. `grammar`: 'both', 'new' (26.12.20 only)
   * or 'old' (26.12.15 only: hellostart, hostname, auto-ipopt). `method` in
   * 26.12.20's words (hello, swap, …) where it has one — hellostart and
   * hostname are kept; `drop` 'auto', 'ipopt', 'md5', 'ttl' or 'auto-ipopt'.
   */
  function parseDecoy(spec) {
    const s = String(spec == null ? '' : spec);
    const n = parseNew(s);
    const o = parseOld(s);
    if (!n && !o) return null;
    const out = n || o;
    if (!n) out.method = own(ALIASES, out.method) || out.method;
    out.grammar = n && o ? 'both' : (n ? 'new' : 'old');
    return out;
  }

  /** The Xray-PattN a parsed Decoy222 needs, on any OS: SINCE.decoy2 for get, post and embed, else SINCE.decoy. */
  function decoyNeed(d) {
    return d && NEW_ONLY.includes(d.method) ? SINCE.decoy2 : SINCE.decoy;
  }

  /** a < b for x.y.z versions ('' or anything unread: not below). */
  function below(a, b) {
    const pa = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(a || ''));
    const pb = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(b || ''));
    if (!pa || !pb) return false;
    for (let i = 1; i <= 3; i++) if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) < Number(pb[i]);
    return false;
  }

  /** A parsed decoy written in 26.12.20's grammar, its gone words replaced; null when there is nothing to change. */
  function writeNew(d) {
    const method = own(GONE_METHODS, d.words.method) || d.words.method;
    const drop = own(GONE_DROPS, d.words.drop) || d.words.drop;
    const parts = [DECOY, d.strict ? 'strict' : '', method, drop, d.words.text].filter(Boolean);
    return parts.join('.');
  }

  /** A parsed 26.12.20 decoy in 26.12.15's grammar, or null when it has none (get, post, embed). */
  function writeOld(d) {
    if (NEW_ONLY.includes(d.method)) return null;
    const method = d.method === 'hello' ? (d.words.method ? 'clienthello' : '') : (d.method === 'swap' ? 'fullhello' : d.method);
    const drop = d.drop === 'ttl' ? String(d.ttl) : d.drop;
    const name = d.method === 'hex' ? d.hex : d.words.text;
    return [DECOY, d.strict ? 'strict' : '', method, drop, name].filter(Boolean).join('.');
  }

  /**
   * A dialMode written the way Xray-PattN `version` reads it: its Decoy222
   * part in that core's grammar where the other one wrote it (see the top);
   * anything else, a value neither grammar reads, a version not read or one
   * older than SINCE.decoy — as it is. A part with no form there (get, post or
   * embed below 26.12.20) is left as it is too: the connect asks for the newer
   * core first (xrayManager, decoyNeed).
   */
  function forVersion(v, version) {
    const s = v == null ? '' : String(v);
    // the x.y.z wherever the version string has it ("Xray 26.12.20 (…)", "v26.12.20"), as below() then reads it
    const at = /\d+\.\d+\.\d+/.exec(String(version || ''));
    if (!at) return s;
    version = at[0];
    if (!s.trim() || !namesDecoy(s) || below(version, SINCE.decoy)) return s;
    const p = parse(s);
    if (!p || p.bad || !p.decoy) return s;
    const d = p.decoy;
    const neu = !below(version, SINCE.decoy2);
    if (neu ? d.grammar !== 'old' : d.grammar !== 'new') return s;
    const said = neu ? writeNew(d) : writeOld(d);
    if (!said) return s;
    const ok = neu ? parseNew(said.slice(DECOY.length + 1)) : parseOld(said.slice(DECOY.length + 1));
    return ok ? s.split(';').map((e) => (e.indexOf(DECOY + '.') === 0 ? said : e)).join(';') : s;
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

  return {
    DECOY, SINCE, METHODS, ALIASES, GONE_METHODS, DROPS, GONE_DROPS, NEW_ONLY,
    parse, parseDecoy, parseOld, parseNew, decoyNeed, forVersion, validName, families, reasonKey, namesDecoy
  };
}));
