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
 * Decoy222 has three grammars (D-051, D-053):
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
 *   26.12.25 and newer the same with [cut3|cut4.] before the method: how the real
 *       hello is cut into TLS records — cut4 (the default) always cuts its server
 *       name too, cut3 only when the name comes after the first cut. With hello or
 *       hex only; cut1 and cut2 are refused. 26.12.20 reads the word as the
 *       name's first label ("cut4.chatgpt.com"), so it is left out there.
 *
 * A value either grammar takes is taken here (`parse`), and `forVersion`
 * writes it the way the installed core reads it at the last step (coreCompat):
 * a 26.12.15-style value on 26.12.20 (hellostart/hostname → swap, auto-ipopt →
 * auto), a 26.12.20-style one on 26.12.15 where it can be said there (hello →
 * clienthello, swap → fullhello, the default drop said, transmitfile and 0x
 * left out), a cut left out before 26.12.25. get, post and embed have no older
 * form: they need 26.12.20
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
   * installed one): `decoy2` is Decoy222's second grammar, Windows, and get / post / embed;
   * `cut` its cut3 / cut4 word — a Decoy222 without one runs on any of them.
   */
  const SINCE = { oob: '26.10.27', ttl: '26.11.30', decoy: '26.12.14', decoy2: '26.12.20', cut: '26.12.25' };
  /** Decoy222's methods from 26.12.20 (decoy.go methods); the first is the default. */
  const METHODS = ['hello', 'swap', 'hex', 'get', 'post', 'embed'];
  /** 26.12.15's names that 26.12.20 still reads (decoy.go methods' `old`). */
  const ALIASES = { clienthello: 'hello', fullhello: 'swap' };
  /** 26.12.15's methods that 26.12.20 refuses, and what is written for them there. */
  const GONE_METHODS = { hellostart: 'swap', hostname: 'swap' };
  /** Decoy222's drops by name from 26.12.20 (decoy.go dropWords); a TTL 1–255 is the other kind. */
  const DROPS = ['auto', 'ipopt', 'md5'];
  /** How the real hello is cut into TLS records, from 26.12.25 (decoy.go cutWords); none said is cut4. */
  const CUTS = ['cut3', 'cut4'];
  /** The cuts the core refuses by name, and the methods that take one (decoy.go Parse). */
  const GONE_CUTS = ['cut1', 'cut2'];
  const CUT_METHODS = ['hello', 'hex'];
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
    const out = { strict: false, transmitFile: false, cut: '', method: 'clienthello', drop: '' };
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
   * What follows `Decoy222.` as 26.12.25's decoy.Parse reads it, step for step
   * (26.12.20's is the same without the cut): { strict, transmitFile, cut,
   * method, drop, ttl?, name?, hex?, words } or null.
   */
  function parseNew(spec) {
    let [word, rest] = cut(spec);
    const out = { strict: false, transmitFile: false, cut: '', method: 'hello', drop: 'auto' };
    const words = { method: '', drop: '' };
    if (word === 'strict') { out.strict = true; [word, rest] = cut(rest); }
    if (word === 'transmitfile' && rest.includes('.')) { out.transmitFile = true; [word, rest] = cut(rest); }
    if (CUTS.includes(word) && rest.includes('.')) { out.cut = word; [word, rest] = cut(rest); }
    if ((GONE_CUTS.includes(word) || word === 'hellostart' || word === 'hostname') && rest.includes('.')) return null;
    const m = METHODS.includes(word) ? word : own(ALIASES, word);
    if (m && (m === 'hex' || rest.includes('.'))) { out.method = m; words.method = word; [word, rest] = cut(rest); }
    if (out.cut && !CUT_METHODS.includes(out.method)) return null;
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
   * What follows `Decoy222.`, read by either grammar — the newest first:
   * { strict, transmitFile, cut, method, drop, ttl?, name?, hex?, grammar, words }
   * or null when neither core takes it. `grammar`: 'both', 'new' (26.12.20 only)
   * or 'old' (26.12.15 only: hellostart, hostname, auto-ipopt). `method` in
   * 26.12.20's words (hello, swap, …) where it has one — hellostart and
   * hostname are kept; `drop` 'auto', 'ipopt', 'md5', 'ttl' or 'auto-ipopt';
   * `cut` '' when none is said.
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

  /**
   * A parsed decoy written in 26.12.20's grammar: its gone words replaced, no cut (that core reads the word as
   * a name's label). Where leaving the cut out would make the core read the next word as something else ("cut4.
   * strict.a.example" names strict.a.example), the method and the drop are said.
   */
  function writeNew(d) {
    const method = own(GONE_METHODS, d.words.method) || d.words.method;
    const drop = own(GONE_DROPS, d.words.drop) || d.words.drop;
    const head = [DECOY, d.strict ? 'strict' : '', d.transmitFile ? 'transmitfile' : ''];
    const said = head.concat(method, drop, d.words.text).filter(Boolean).join('.');
    const back = parseNew(said.slice(DECOY.length + 1));
    if (!d.cut || (back && back.strict === d.strict && back.transmitFile === d.transmitFile && back.method === d.method && back.drop === d.drop && back.name === d.name)) return said;
    return head.concat(d.method, d.drop === 'ttl' ? String(d.ttl) : d.drop, d.words.text).filter(Boolean).join('.');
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
   * older than SINCE.decoy — as it is. A cut is left out below SINCE.cut. A part
   * with no form there (get, post or embed below 26.12.20) is left as it is too:
   * the connect asks for the newer core first (xrayManager, decoyNeed).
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
    const uncut = !!d.cut && below(version, SINCE.cut);
    if (neu ? d.grammar !== 'old' && !uncut : d.grammar !== 'new') return s;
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

  /* --------------------- the editor's builder: a value in parts, and back --------------------- */

  /** The decoy names the builder offers beside one's own: big sites; one that opens without a VPN on the person's network is the one to pick. */
  const NAMES = ['chatgpt.com', 'www.google.com', 'www.microsoft.com', 'www.cloudflare.com', 'www.speedtest.net'];
  /** The most names and presets of one's own that are kept. */
  const OWN_MAX = 40;

  /**
   * A dialMode in the parts the editor's builder shows (dialModeCard.js; on Android DialModeCard.kt):
   *   { kind: 'off' }
   *   { kind: 'decoy', method, drop, ttl, name, hex, cut, strict, transmitFile } — ttl '' unless the
   *       drop is 'ttl'; name '' for the hex method, hex '' for any other; 26.12.15's gone words in
   *       26.12.20's (hostname → swap, auto-ipopt → auto)
   *   { kind: 'oob' | 'ttl', list } — one option for both families; list as typed, "0,_,8"
   *   { kind: 'custom', text } — anything else: several options, oob4 / ttl6, a value the core refuses
   */
  function model(v) {
    const s = String(v == null ? '' : v).trim();
    const p = parse(s);
    if (!p) return { kind: 'off' };
    if (p.bad) return { kind: 'custom', text: s };
    if (p.decoy) {
      const d = p.decoy;
      return {
        kind: 'decoy', method: own(GONE_METHODS, d.method) || d.method, drop: own(GONE_DROPS, d.drop) || d.drop, ttl: d.drop === 'ttl' ? String(d.ttl) : '',
        name: d.name || '', hex: d.hex || '', cut: d.cut, strict: d.strict, transmitFile: d.transmitFile
      };
    }
    const only = p.oob.length + p.ttl.length === 1 ? (p.oob[0] || p.ttl[0]) : null;
    if (only && !only.family) return { kind: p.oob.length ? 'oob' : 'ttl', list: only.steps.map((n) => (n === null ? '_' : String(n))).join(',') };
    return { kind: 'custom', text: s };
  }

  /**
   * The parts, as a dialMode: what model() reads back. The drop is always said, so every Xray-PattN reads the
   * name as a name; the default method and cut are not. A part left empty or out of range stays in the text as
   * it is ("Decoy222.auto."), for parse() to refuse by name. What does not go together is left out: a cut with
   * a method that takes none, embed with md5 or ipopt (auto is written).
   */
  function compose(m) {
    const o = m || {};
    const words = (v) => String(v == null ? '' : v).trim();
    if (o.kind === 'oob' || o.kind === 'ttl') return o.kind + '.' + words(o.list).replace(/\s+/g, '');
    if (o.kind === 'custom') return words(o.text);
    if (o.kind !== 'decoy') return '';
    const method = METHODS.includes(o.method) ? o.method : 'hello';
    let drop = o.drop === 'ttl' ? (words(o.ttl) || '0') : (DROPS.includes(o.drop) ? o.drop : 'auto');
    if (method === 'embed' && o.drop !== 'ttl') drop = 'auto';
    const head = [DECOY, o.strict ? 'strict' : '', o.transmitFile ? 'transmitfile' : '',
      CUTS.includes(o.cut) && CUT_METHODS.includes(method) ? o.cut : '', method === 'hello' ? '' : method, drop].filter(Boolean);
    return head.join('.') + '.' + words(method === 'hex' ? o.hex : o.name);
  }

  /** One's own decoy names as they are kept: lower-cased host names the core takes with a dot in them, none twice, none of NAMES. */
  function ownNames(list) {
    const out = [];
    for (const v of Array.isArray(list) ? list : []) {
      const n = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (validName(n) && n.includes('.') && !NAMES.includes(n) && !out.includes(n) && out.length < OWN_MAX) out.push(n);
    }
    return out;
  }

  /** One's own dialModes as they are kept: { name, value }, each a value the core takes, none twice; a nameless one is named by its value. */
  function ownPresets(list) {
    const out = [];
    for (const v of Array.isArray(list) ? list : []) {
      const value = v && typeof v.value === 'string' ? v.value.trim() : '';
      const p = parse(value);
      if (!p || p.bad || out.some((x) => x.value === value) || out.length >= OWN_MAX) continue;
      out.push({ name: (typeof v.name === 'string' ? v.name.trim().slice(0, 40) : '') || value, value });
    }
    return out;
  }

  /**
   * The Decoy222s the editor's "find one that works" tries for one decoy name, in this order: { id, value }.
   * Each keeps the rest of `m` (transmitfile). md5 is left out where Windows has no driver for it (`noMd5`);
   * `embedOnly`: macOS, where the core runs nothing else.
   */
  function ways(m, opts) {
    const o = opts || {};
    const base = { kind: 'decoy', name: m && m.name, transmitFile: !!(m && m.transmitFile), strict: false, cut: '', drop: 'auto' };
    const list = [
      ['hello', {}], ['cut3', { cut: 'cut3' }], ['swap', { method: 'swap' }], ['md5', { drop: 'md5' }], ['ipopt', { drop: 'ipopt' }],
      ['get', { method: 'get' }], ['post', { method: 'post' }], ['embed', { method: 'embed' }]
    ];
    return list.filter(([id]) => (o.embedOnly ? id === 'embed' : !(id === 'md5' && (o.noMd5 || base.transmitFile))))
      .map(([id, more]) => ({ id, value: compose(Object.assign({ method: 'hello' }, base, more)) }));
  }

  /** The same Decoy222 with `strict`: a connection its decoy cannot go ahead of is closed, never sent plain — what a test of it asks. */
  function strictly(v) {
    const m = model(v);
    return m.kind === 'decoy' ? compose(Object.assign(m, { strict: true })) : String(v == null ? '' : v);
  }

  return {
    DECOY, SINCE, METHODS, ALIASES, GONE_METHODS, DROPS, GONE_DROPS, NEW_ONLY, CUTS, CUT_METHODS, NAMES, OWN_MAX,
    parse, parseDecoy, parseOld, parseNew, decoyNeed, forVersion, validName, families, reasonKey, namesDecoy,
    model, compose, ownNames, ownPresets, ways, strictly
  };
}));
