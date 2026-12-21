#!/usr/bin/env node
'use strict';
/**
 * Decoy222's two dialMode grammars as the real cores read them (D-051) — the
 * app's src/renderer/dialMode.js held against Xray-PattN itself, string for
 * string, in the `decoy222` CI job:
 *
 *  - Xray-PattN 26.12.20 and newer: `xray tls decoy222 <dialMode>` says whether
 *    the value is valid and how it reads it (strict, transmitfile, method, drop,
 *    the decoy name). Every string of the corpus below goes through it and
 *    through dialMode.parse; a value valid to one and not the other, or read
 *    another way, fails the run.
 *  - Xray-PattN 26.12.14–26.12.15 (no such command): `xray run -test` on a
 *    config carrying the value — its load checks the dialMode (CheckDialMode);
 *    a sample of the corpus.
 *  - and what dialMode.forVersion writes for each core, that core takes: a
 *    26.12.15-style value on 26.12.20, a 26.12.20-style one on 26.12.15 (but
 *    get / post / embed, which have no older form).
 *
 * Usage: node scripts/decoy-grammar.js <xray-pattn ≥ 26.12.20> [<xray-pattn 26.12.14–26.12.15>]
 * Linux (26.12.15 refuses Decoy222 at load anywhere else). Starts no proxy,
 * opens no socket: `tls decoy222` without -addr and `run -test` only read.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const DM = require('../src/renderer/dialMode');

/** Every combination of the parts both grammars have, and the odd strings Go reads step by step. */
function corpus() {
  const out = new Set();
  const pre = ['', 'strict.'];
  const tf = ['', 'transmitfile.'];
  const methods = ['', 'hello.', 'clienthello.', 'swap.', 'fullhello.', 'hellostart.', 'hostname.', 'get.', 'post.', 'embed.'];
  const drops = ['', 'auto.', 'auto-ipopt.', 'ipopt.', 'md5.', '17.', '1.', '255.', '0.', '256.', '017.', '+5.'];
  const names = ['chatgpt.com', 'localhost', 'CDN.Example.COM', '1.2.3.4', 'a_b.example', '01.2.3.4'];
  const hexes = ['160301000102', '0x160301000102', '1603010001', '0X160301000102', '16030100AbCd'];
  for (const p of pre) for (const t of tf) for (const d of drops) {
    for (const m of methods) for (const n of names) out.add(`Decoy222.${p}${t}${m}${d}${n}`);
    for (const h of hexes) out.add(`Decoy222.${p}${t}hex.${d}${h}`);
  }
  for (const s of ['Decoy222.transmitfile.com', 'Decoy222.hostname.com', 'Decoy222.swap.com', 'Decoy222.99999999999999999999.a.example',
    'Decoy222.auto', 'Decoy222.strict', 'Decoy222.chatgpt', 'decoy222.auto.a.example', 'Decoy222.transmitfile.strict.auto.a.example',
    'Decoy222.clienthello.hostname.auto.a.example', 'Decoy222.1.2.3.4', 'Decoy222.hex.auto', 'Decoy222.embed', 'Decoy222.auto-ipopt',
    'Decoy222.constructor.auto.x.com', 'Decoy222.toString.x.com', 'Decoy222.strict.valueOf.17.x.com']) out.add(s);
  return [...out];
}

/** What the app reads of a value in one grammar ('new' for ≥ 26.12.20, 'old' for 26.12.14–15), in `tls decoy222`'s words; null: refused. */
function appReads(v, grammar) {
  const p = DM.parse(v);
  if (!p || p.bad || !p.decoy) return null;
  const d = p.decoy;
  if (d.grammar !== 'both' && d.grammar !== grammar) return null;
  return {
    strict: d.strict, transmitfile: grammar === 'new' && d.transmitFile, method: d.method,
    drop: d.drop === 'ttl' ? 'ttl ' + d.ttl : d.drop, name: d.method === 'hex' ? '' : d.name
  };
}

/** `xray tls decoy222`'s answer in the same words; null for a refusal (its exit code). */
function coreSays(stdout) {
  const line = (k) => { const m = new RegExp(`^${k}: (.*)$`, 'm').exec(stdout); return m ? m[1].trim() : ''; };
  if (line('dialMode') !== 'valid') return null;
  return {
    strict: line('strict') === 'true', transmitfile: line('transmitfile').startsWith('true'), method: line('method'),
    drop: line('drop'), name: line('decoy name')
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function run(bin, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

async function versionOf(bin) {
  const r = await run(bin, ['version']);
  const m = /Xray (\d+\.\d+\.\d+)/.exec(r.stdout);
  return m ? m[1] : '';
}

/** A config the core loads with this dialMode on a TLS VLESS outbound (flat: 26.11.30 and newer refuse the nested form). */
function configWith(dialMode) {
  return {
    log: { loglevel: 'warning' },
    outbounds: [{
      tag: 'proxy', protocol: 'vless',
      settings: { address: '10.0.0.1', port: 443, id: '00000000-0000-4000-8000-0000000000d2', encryption: 'none' },
      streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName: 'a.example', fingerprint: 'chrome' }, sockopt: { dialMode } }
    }]
  };
}

async function loads(bin, dialMode, dir, k) {
  const f = path.join(dir, `c${k}.json`);
  fs.writeFileSync(f, JSON.stringify(configWith(dialMode)));
  const r = await run(bin, ['run', '-test', '-c', f], 30000);
  return r.code === 0;
}

async function main() {
  const [newBin, oldBin] = process.argv.slice(2);
  if (!newBin) { console.error('usage: node scripts/decoy-grammar.js <xray-pattn ≥ 26.12.20> [<xray-pattn 26.12.14–26.12.15>]'); process.exit(2); }
  const bad = [];
  const all = corpus();
  const nv = await versionOf(newBin);
  console.log(`corpus: ${all.length} strings · new core ${nv || '?'}${oldBin ? '' : ' (no old core given)'}`);
  if (!nv || DM.SINCE.decoy2 && /^\d/.test(nv) && cmp(nv, DM.SINCE.decoy2) < 0) { console.error(`the first core must be Xray-PattN ${DM.SINCE.decoy2} or newer (it says "${nv}")`); process.exit(2); }

  // 26.12.20: every string, as `tls decoy222` reads it
  let valid = 0;
  await pool(all, 8, async (v) => {
    const r = await run(newBin, ['tls', 'decoy222', v]);
    const core = r.code === 0 ? coreSays(r.stdout) : null;
    const app = appReads(v, 'new');
    if (core) valid++;
    if (!same(core, app)) bad.push(`${nv} reads ${JSON.stringify(v)} as ${JSON.stringify(core)}, the app as ${JSON.stringify(app)}`);
  });
  console.log(`${nv}: ${valid} valid, ${all.length - valid} refused`);

  // what forVersion writes for 26.12.20, 26.12.20 takes — the load itself on a sample too
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irnf-decoy-grammar-'));
  try {
    const appValid = all.filter((v) => { const p = DM.parse(v); return p && !p.bad && p.decoy; });
    await pool(appValid, 8, async (v) => {
      const w = DM.forVersion(v, nv);
      const r = await run(newBin, ['tls', 'decoy222', w]);
      if (r.code !== 0) bad.push(`${nv} refuses forVersion(${JSON.stringify(v)}) = ${JSON.stringify(w)}: ${r.stderr.trim().split('\n').pop()}`);
    });
    const sample = all.filter((_, i) => i % 9 === 0);
    await pool(sample, 6, async (v, k) => {
      const ok = await loads(newBin, v, dir, 'n' + k);
      if (ok !== !!appReads(v, 'new')) bad.push(`${nv} run -test ${ok ? 'loads' : 'refuses'} ${JSON.stringify(v)}, the app ${appReads(v, 'new') ? 'takes' : 'refuses'} it`);
    });
    console.log(`${nv}: forVersion of ${appValid.length} values taken back; run -test on ${sample.length}`);

    // 26.12.14–15: run -test on a sample; forVersion's old form loads
    if (oldBin) {
      const ov = await versionOf(oldBin);
      if (!ov || cmp(ov, DM.SINCE.decoy) < 0 || cmp(ov, DM.SINCE.decoy2) >= 0) { console.error(`the second core must be Xray-PattN ${DM.SINCE.decoy}–26.12.19 (it says "${ov}")`); process.exit(2); }
      const oldSample = all.filter((v, i) => i % 5 === 0 || /hellostart|hostname|auto-ipopt|fullhello|clienthello/.test(v) && i % 2 === 0);
      await pool(oldSample, 6, async (v, k) => {
        const ok = await loads(oldBin, v, dir, 'o' + k);
        if (ok !== !!appReads(v, 'old')) bad.push(`${ov} run -test ${ok ? 'loads' : 'refuses'} ${JSON.stringify(v)}, the app ${appReads(v, 'old') ? 'takes' : 'refuses'} it`);
      });
      const toOld = appValid.filter((v, i) => i % 3 === 0 && !DM.NEW_ONLY.includes(DM.parse(v).decoy.method));
      await pool(toOld, 6, async (v, k) => {
        const w = DM.forVersion(v, ov);
        if (!(await loads(oldBin, w, dir, 'w' + k))) bad.push(`${ov} refuses forVersion(${JSON.stringify(v)}) = ${JSON.stringify(w)}`);
      });
      console.log(`${ov}: run -test on ${oldSample.length}; forVersion of ${toOld.length} values loads`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (bad.length) {
    console.error(`\n${bad.length} mismatch(es):`);
    for (const b of bad.slice(0, 40)) console.error('  ' + b);
    process.exit(1);
  }
  console.log('the app reads Decoy222 as the cores do');
}

/** x.y.z compared as numbers. */
function cmp(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

module.exports = { corpus, appReads, coreSays, configWith };
