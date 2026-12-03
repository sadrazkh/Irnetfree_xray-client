'use strict';
/**
 * What a core can read of a routing rule's IP and port values — advanced
 * routing's rules and the custom rules (plan 06 O5; the Kotlin twin is
 * android/.../core/RuleValues.kt, and tests/fixtures/routing/rule-values.json
 * is the table both sides are held to).
 *
 * Domain values are cleaned elsewhere (sniffRules.normalizeDomains); IP and
 * port values went into the config as typed. One the core cannot read —
 * `example.com` in an IP rule (the rule editor keeps the value when its type
 * changes from domain to IP), `1.2.3.4/33`, `80-` — and Xray refuses the WHOLE
 * config ("invalid IP", "invalid port range"): the tunnel did not come up at
 * all over one rule. Such a value is left out (configBuilder.js), said in the
 * rule editor (app.js) and in the log at connect (unreadableRuleNote).
 *
 * One file for the window (window.RuleValues) and for Node (configBuilder.js
 * requires it), as serverFields.js is.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RuleValues = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  const HEX4 = /^[0-9A-Fa-f]{1,4}$/;

  /** IPv6 as Masque.kt's isIpv6 reads it: hex groups, one `::` at most, an IPv4 tail allowed; no zone. */
  function isIpv6(s0) {
    if (s0.length < 2 || s0.indexOf(':') === -1) return false;
    let s = s0;
    const lastColon = s.lastIndexOf(':');
    if (s.indexOf('.', lastColon) >= 0) {
      // an IPv4 tail: two groups' worth
      if (!V4.test(s.slice(lastColon + 1))) return false;
      s = s.slice(0, lastColon + 1) + '0:0';
    }
    const dbl = s.indexOf('::');
    if (dbl !== s.lastIndexOf('::')) return false;
    if (dbl >= 0) {
      const left = s.slice(0, dbl);
      const right = s.slice(dbl + 2);
      const l = left ? left.split(':') : [];
      const r = right ? right.split(':') : [];
      return l.concat(r).every((g) => HEX4.test(g)) && l.length + r.length <= 7;
    }
    const g = s.split(':');
    return g.length === 8 && g.every((x) => HEX4.test(x));
  }

  /** 4, 6, or 0 for no address (Masque.kt ipFamily). */
  function ipFamily(s) {
    return V4.test(s) ? 4 : isIpv6(s) ? 6 : 0;
  }

  /** An IP rule's value a core reads: an address or a CIDR (IPv4 /0–32, IPv6 /0–128), or a `geoip:` / `ext:` / `ext-ip:` reference. */
  function isIp(v0) {
    const v = String(v0 == null ? '' : v0).trim();
    if (/^(geoip|ext|ext-ip):/i.test(v)) return v.slice(v.indexOf(':') + 1).trim() !== '';
    const slash = v.indexOf('/');
    const host = slash >= 0 ? v.slice(0, slash) : v;
    let prefix = null;
    if (slash >= 0) {
      const p = v.slice(slash + 1);
      if (!/^\d+$/.test(p)) return false;
      prefix = parseInt(p, 10);
    }
    switch (ipFamily(host)) {
      case 4: return prefix == null || (prefix >= 0 && prefix <= 32);
      case 6: return prefix == null || (prefix >= 0 && prefix <= 128);
      default: return false;
    }
  }

  /** A port rule's value a core reads: `443`, or a range `1000-2000` (0–65535, low ≤ high). */
  function isPort(v0) {
    const parts = String(v0 == null ? '' : v0).trim().split('-');
    const num = (s) => {
      const t = s.trim();
      if (!t || t.length > 5 || !/^\d+$/.test(t)) return null;
      const n = parseInt(t, 10);
      return n >= 0 && n <= 65535 ? n : null;
    };
    if (parts.length === 1) return num(parts[0]) != null;
    if (parts.length === 2) { const a = num(parts[0]); const b = num(parts[1]); return a != null && b != null && a <= b; }
    return false;
  }

  /** A rule's values as configBuilder splits them: a list, or a string cut at `,` and `|`; trimmed, the empty ones gone. */
  function valuesOf(v) {
    const list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[|,]/);
    return list.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  }

  /** The values of a rule of `type` a core reads; a domain rule's (and any other's) are another's to clean. */
  function usable(type, vals) {
    const list = valuesOf(vals);
    if (type === 'ip') return list.filter(isIp);
    if (type === 'port') return list.filter(isPort);
    return list;
  }

  /** The values of a rule of `type` that would be left out (usable's complement), as typed. */
  function unusable(type, vals) {
    const list = valuesOf(vals);
    if (type === 'ip') return list.filter((v) => !isIp(v));
    if (type === 'port') return list.filter((v) => !isPort(v));
    return [];
  }

  return { isIp, isPort, usable, unusable, valuesOf };
}));
