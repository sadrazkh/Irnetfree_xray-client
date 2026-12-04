'use strict';
/*
 * The add dialogs (plan 03 Part C step C3): WireGuard, + WARP (WireGuard or
 * MASQUE) and the SOCKS / HTTP proxy. Moved here unchanged from app.js and
 * loaded right before it.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later, from a click.
 */

/* ----------------------------- WireGuard add ----------------------------- */
$('#btnWgOpen').onclick = () => {
  const box = $('#wgBox');
  box.hidden = !box.hidden;
  $('#importBox').hidden = true;
  $('#proxyBox').hidden = true;
};
$('#btnWgCancel').onclick = () => { $('#wgBox').hidden = true; };

/* Load a WireGuard .conf into the form. Electron opens a native dialog; the
   headless build has no dialog, so fall back to a hidden file input. */
$('#btnWgPickConf').onclick = async () => {
  let text = '';
  try {
    const res = await window.api.pickWireguardConf();
    if (res && res.ok) text = res.text;
    else if (res && res.canceled) return;
  } catch {}
  if (!text) text = await pickLocalFile('.conf,.txt');
  if (!text) return;
  await fillWgFormFromConf(text);
};

/**
 * Browser fallback: a throwaway <input type="file"> resolved to its text.
 * Resolves '' when nothing was picked — a cancelled dialog fires no 'change' at
 * all, and a promise that never settles would hang the caller's await forever.
 */
function pickLocalFile(accept) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;

    let settled = false;
    function finish(text) {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onWindowFocus);
      resolve(text);
    }
    // Last resort for engines that fire neither 'change' nor 'cancel': the picker
    // is modal, so the window getting focus back means it closed. The delay lets
    // a real 'change'/'cancel' (which arrive right after focus) win the race.
    function onWindowFocus() { setTimeout(() => finish(''), 1500); }

    inp.addEventListener('cancel', () => finish(''));
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      if (!f) return finish('');
      const fr = new FileReader();
      fr.onload = () => finish(String(fr.result || ''));
      fr.onerror = () => finish('');
      fr.readAsText(f);
    });
    window.addEventListener('focus', onWindowFocus, { once: true });
    inp.click();
  });
}

/** Fill the WireGuard form from .conf text. Parsing happens in main. */
async function fillWgFormFromConf(text) {
  // The call answers { ok: false } for a conf it could not parse, but the bridge
  // itself REJECTS when the RPC fails (the headless one throws on a non-JSON
  // response). Both mean the same thing to the user, so both land on the hint —
  // otherwise a reject here would be an unhandled promise rejection.
  let res;
  try {
    res = await window.api.parseWireguardConf(text);
  } catch (e) {
    $('#wgConfHint').textContent = (e && e.message) || t('wg.confFailed');
    return;
  }
  if (!res || !res.ok) { $('#wgConfHint').textContent = (res && res.error) || t('wg.confFailed'); return; }
  const f = res.fields;
  $('#wgName').value = f.name || '';
  $('#wgEndpoint').value = f.endpoint || '';
  $('#wgPrivate').value = f.privateKey || '';
  $('#wgPublic').value = f.publicKey || '';
  $('#wgAddress').value = f.address || '';
  $('#wgAllowed').value = f.allowedIPs || '0.0.0.0/0, ::/0';
  $('#wgPsk').value = f.presharedKey || '';
  $('#wgMtu').value = f.mtu || 1420;
  $('#wgReserved').value = f.reserved || '';
  $('#wgDns').value = f.dns || '';
  $('#wgConfHint').textContent = t('wg.confLoaded');
}

$('#btnWgAdd').onclick = async () => {
  const fields = {
    name: $('#wgName').value.trim(),
    endpoint: $('#wgEndpoint').value.trim(),
    privateKey: $('#wgPrivate').value.trim(),
    publicKey: $('#wgPublic').value.trim(),
    address: $('#wgAddress').value.trim(),
    allowedIPs: $('#wgAllowed').value.trim(),
    presharedKey: $('#wgPsk').value.trim(),
    mtu: $('#wgMtu').value,
    reserved: $('#wgReserved').value.trim(),
    dns: $('#wgDns').value.trim()
  };
  if (!fields.endpoint || !fields.privateKey || !fields.publicKey) {
    return toast(t('t.wgMissing'), 'err');
  }
  // Endpoint must be the PUBLIC server (host:port), not the local tunnel address.
  if (fields.endpoint.includes('/') || !/:\d{2,5}$/.test(fields.endpoint)) {
    return toast(t('t.wgBadEndpoint'), 'err');
  }
  const res = await window.api.addWireguard(fields);
  state.servers = res.servers;
  if (!state.selectedServerId) state.selectedServerId = res.server.id;
  renderServers(); renderPicker(); renderChains(); renderAdvanced();
  $('#wgBox').hidden = true;
  ['wgName', 'wgEndpoint', 'wgPrivate', 'wgPublic', 'wgAddress', 'wgAllowed', 'wgPsk', 'wgReserved', 'wgDns'].forEach(id => { $('#' + id).value = ''; });
  $('#wgMtu').value = 1420;
  toast(t('t.wgAdded'), 'ok');
};

/* ----------------------------- + WARP (WireGuard or MASQUE) ----------------------------- */
// .superpowers/sdd/masque/design.md §5-6, warp-wg/design.md §1-3 and §8: one
// or more WARP accounts — registered here (warp.js, in main or on the router)
// or brought in from a WireGuard .conf or link, usque or an Xray outbound —
// become a WireGuard server each (for a Chain: a chain each too, the hop
// first) or one MASQUE server per HTTP version. The dialog is drawn from
// `warpForm`; servers:addWarp does the work and does not stream, so its steps
// read pending until it answers, then done, with one box per account made.

const WARP_SEEN_KEY = 'irnf.warpSeen';
const WARP_TERMS_URL = 'https://www.cloudflare.com/application/terms/';
/** Cloudflare's MASQUE edges (warp.js DEFAULT_ENDPOINTS): HTTP/3, then HTTP/2. */
const WARP_EDGES = { v4: ['162.159.198.1', '162.159.198.2'], v6: ['2606:4700:103::1', '2606:4700:103::2'] };
/** Cloudflare's WireGuard edge as a sign-up names it, v4 and v6, on WARP's own port. */
const WARP_WG_EDGE = { v4: '162.159.192.1', v6: '2606:4700:d0::a29f:c001', port: 2408 };
/** A WARP+ key: three groups of eight (warp.js LICENSE_RE). */
const WARP_LICENSE_RE = /^[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}$/;
const WARP_IMPORT_PH = '{\n  "private_key": "MHcCAQEE…",\n  "endpoint_v4": "162.159.198.1", "endpoint_h2_v4": "162.159.198.2",\n  "endpoint_pub_key": "-----BEGIN PUBLIC KEY-----…",\n  "ipv4": "172.16.0.2", "ipv6": "2606:4700:110:…"\n}';
const WARP_WG_IMPORT_PH = '[Interface]\nPrivateKey = …\nAddress = 172.16.0.2/32, 2606:4700:110:…/128\n\n[Peer]\nPublicKey = bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=\nEndpoint = 162.159.192.1:2408';
/** The P-256 curve's OID (1.2.840.10045.3.1.7) in DER: a PKCS#8 or SEC1 key of that curve carries it. */
const P256_OID = '\x06\x08\x2a\x86\x48\xce\x3d\x03\x01\x07';
let warpForm = null;   // the dialog: its choices, then phase 'running', then 'done' with the answer

function warpFresh() {
  return {
    kind: 'wireguard', way: 'new', route: 'direct', count: '1', licenses: '', importText: '', wgImport: '',
    // MASQUE's step 2
    http: 'both', endpoint: 'auto', address: '', cover: '', antiDpi: true,
    // WireGuard's: a Chain behind one of the servers (or chains), or straight to Cloudflare
    use: 'chain', chainWith: '', wgEndpoint: 'auto', wgAddress: '', wgAntiDpi: true,
    phase: 'form', error: '', res: null, args: null
  };
}

function warpShown() { const m = $('#warpModal'); return !!m && !m.hidden; }

/** + WARP: the other add boxes close (one add form at a time), the dialog opens — on its last choices, unless it finished. */
function openWarp() {
  for (const id of ['#importBox', '#wgBox', '#proxyBox']) { const box = $(id); if (box) box.hidden = true; }
  if (!warpForm || warpForm.phase === 'done') warpForm = warpFresh();
  try { localStorage.setItem(WARP_SEEN_KEY, '1'); } catch { /* only costs the dot coming back */ }
  $('#btnWarpOpen').classList.remove('is-new');
  $('#warpModal').hidden = false;
  renderWarp();
}

function closeWarp() { $('#warpModal').hidden = true; }

/** The WARP+ keys in their box: one a line, trimmed, blank lines dropped. */
function warpLicenses(text) { return String(text == null ? '' : text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean); }

/** How many accounts the form makes (design §1): its count, 1–10, raised to the number of keys; an import is one. */
function warpCount(w) {
  if (w.way === 'import') return 1;
  const asked = Math.min(10, Math.max(1, Math.floor(Number(w.count)) || 1));
  return Math.min(10, Math.max(asked, warpLicenses(w.licenses).length));
}

/**
 * What a WireGuard WARP can ride for a Chain: the servers but an HTTP proxy
 * (it carries no UDP), then the chains whose last hop — the one WARP rides —
 * is not one, as 'chain:<id>' and marked as a chain. A chain is offered only
 * when every hop is a saved server: main's resolveHop (warp.js) refuses a group
 * hop or one that is gone, so a chain with one would only fail at Create.
 */
function warpHops() {
  const servers = state.servers || [];
  // the servers under their pile (the subscription), as every picker lists them
  const opts = [];
  for (const g of serverGroups()) {
    const pile = { key: groupKey(g.id), name: g.name, ico: g.id ? '🔗' : '✎' };
    for (const s of g.items) if (s && s.protocol !== 'http') opts.push({ value: s.id, label: s.name || s.id, pile });
  }
  const chainPile = { key: 'chains', name: t('pile.chains'), ico: '⛓' };
  for (const c of state.chains || []) {
    const members = (c.members || []).filter(Boolean).map((id) => servers.find((s) => s.id === id));
    if (members.length && members.every(Boolean) && members[members.length - 1].protocol !== 'http') opts.push({ value: 'chain:' + c.id, label: '⛓ ' + (c.name || c.id), pile: chainPile });
  }
  return opts;
}

/** The first hop the form stands on: the one picked while it is still there, else the selected server (or chain), else the first. */
function warpHop(w, hops) {
  const opts = hops || warpHops();
  const has = (v) => !!v && opts.some((o) => o.value === v);
  const sel = state.selectedServerId;
  if (has(w.chainWith)) return w.chainWith;
  if (has(sel)) return sel;
  if (sel && has('chain:' + sel)) return 'chain:' + sel;
  return opts.length ? opts[0].value : '';
}

/**
 * servers:addWarp's arguments (warp-wg/design.md §1), from the dialog: the
 * kind; new accounts (how to reach the sign-up, how many, the WARP+ keys) or
 * an imported one (the pasted text); then WireGuard's Chain, or its endpoint
 * and noise — or MASQUE's HTTP version, endpoint, cover domain, anti-DPI.
 */
function warpArgs(w) {
  const kind = w.kind === 'masque' ? 'masque' : 'wireguard';
  const a = { kind, mode: w.way === 'import' ? 'import' : 'new' };
  if (a.mode === 'import') a.importText = String((kind === 'masque' ? w.importText : w.wgImport) || '');
  else {
    a.via = w.route === 'proxy' ? 'proxy' : 'direct';
    a.count = warpCount(w);
    a.licenses = warpLicenses(w.licenses);
  }
  if (kind === 'wireguard') {
    a.use = w.use === 'direct' ? 'direct' : 'chain';
    if (a.use === 'chain') a.chainWith = warpHop(w);
    else {
      a.endpoint = ['auto', 'v6', 'custom'].includes(w.wgEndpoint) ? w.wgEndpoint : 'auto';
      if (a.endpoint === 'custom') a.address = String(w.wgAddress || '').trim();
      a.antiDpi = w.wgAntiDpi !== false;
    }
    return a;
  }
  a.http = ['h3', 'h2', 'both'].includes(w.http) ? w.http : 'both';
  a.endpoint = ['auto', 'v6', 'custom'].includes(w.endpoint) ? w.endpoint : 'auto';
  if (a.endpoint === 'custom') a.address = String(w.address || '').trim();
  a.cover = String(w.cover || '').trim();
  a.antiDpi = w.antiDpi !== false;
  return a;
}

/** A refusal in the window's words: `warp.err.<code>`, `{msg}` the detail it carries (Cloudflare's own, the reason). */
function warpErrorText(res) {
  const r = res || {};
  const code = r.code && t('warp.err.' + r.code) !== 'warp.err.' + r.code ? r.code : 'failed';
  const msg = String(r.detail || r.error || '').trim() || '—';
  return t('warp.err.' + code).replace('{msg}', () => msg);
}

/** What went half right (`warp.warn.<code>`): shown with the servers made. */
function warpWarningTexts(res) {
  return ((res && res.warnings) || []).map((w) => {
    const k = 'warp.warn.' + (w && w.code);
    const msg = String((w && w.message) || '').trim() || '—';
    return t(k) !== k ? t(k).replace('{msg}', () => msg) : msg;
  });
}

/** A batch that stopped early (`res.stopped`): how many of how many were made, and why. */
function warpStoppedText(res, a) {
  const st = (res && res.stopped) || {};
  const made = st.made != null ? st.made : ((res && res.accounts) || []).length;
  const wanted = st.wanted != null ? st.wanted : (a && a.count) || made;
  return warpFill('warp.stopped', { made: warpNum(made), wanted: warpNum(wanted), reason: warpErrorText(st) });
}

/** A translated line with its {slots} filled in as plain text (numbers, names). */
function warpFill(key, vals) { return t(key).replace(/\{(\w+)\}/g, (m, k) => (vals && vals[k] != null ? String(vals[k]) : m)); }

/** A P-256 key, by a cheap look: its base64 (or PEM) holds the curve's OID. */
function looksP256(key) {
  const b64 = String(key == null ? '' : key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (!b64) return false;
  try { return atob(b64).includes(P256_OID); } catch { return false; }
}

/**
 * The account in a pasted text, read back cheaply (warp.js importWarp is the
 * real check): usque's config.json, an Xray WARP outbound (alone, in a list or
 * a whole config) or its warp object. null for nothing pasted.
 */
function warpReadImport(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  let j;
  try { j = JSON.parse(s); } catch { return { notJson: true }; }
  const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  let key, pub, addrs;
  if (plain(j) && (j.private_key != null || j['private-key'] != null)) {
    key = j.private_key != null ? j.private_key : j['private-key'];
    pub = j.endpoint_pub_key || j.public_key || j['public-key'];
    addrs = [j.ipv4 || j.ip, j.ipv6];
  } else {
    const list = Array.isArray(j) ? j : plain(j) && Array.isArray(j.outbounds) ? j.outbounds : plain(j) && j.protocol ? [j] : [];
    const ob = list.find((o) => plain(o) && o.protocol === 'masque' && plain(o.streamSettings) && plain(o.streamSettings.masqueSettings) && plain(o.streamSettings.masqueSettings.warp));
    const w = ob ? ob.streamSettings.masqueSettings.warp : plain(j) && plain(j.warp) ? j.warp : plain(j) && j.privateKey != null ? j : null;
    if (!w) return { noAccount: true };
    key = w.privateKey;
    pub = w.publicKey;
    addrs = [].concat(w.address == null ? [] : w.address);
  }
  const has = (v) => String(v == null ? '' : v).trim() !== '';
  return { key: has(key), p256: looksP256(key), pub: has(pub), addrs: addrs.filter(has).map((a) => String(a).trim()) };
}

/** The read-back chips under the pasted account. */
function warpImportChips(text) {
  const r = warpReadImport(text);
  if (!r) return [];
  if (r.notJson) return [edNode('span', { class: 'dim', text: t('warp.chipNotJson') })];
  if (r.noAccount) return [edNode('span', { class: 'bad', text: t('warp.chipNoAccount') })];
  return warpChips(r, true);
}

/**
 * A pasted WireGuard account, read back cheaply (parser.parseWireguardConf and
 * parseLink are the real check): a .conf — [Interface] and [Peer] — with its
 * endpoint and addresses, or a wireguard:// link with its host. Never its key.
 */
function warpReadWgImport(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  if (/^(?:wireguard|wg):\/\//i.test(s)) {
    const m = /^[a-z]+:\/\/[^@\s]*@([^/?#\s]+)/i.exec(s);
    return { link: true, endpoint: m ? m[1] : '', addrs: [] };
  }
  if (!/^\s*\[Interface\]\s*$/im.test(s) || !/^\s*\[Peer\]\s*$/im.test(s)) return { none: true };
  const val = (k) => { const m = new RegExp('^\\s*' + k + '\\s*=\\s*(.*?)\\s*$', 'im').exec(s); return m ? m[1] : ''; };
  return { conf: true, key: val('PrivateKey') !== '', endpoint: val('Endpoint'), addrs: val('Address').split(/[,\s]+/).filter(Boolean) };
}

/** The read-back chips under a pasted WireGuard account: a .conf or a link seen (or nothing usable), its endpoint, its addresses. */
function warpWgImportChips(text) {
  const r = warpReadWgImport(text);
  if (!r) return [];
  if (r.none) return [edNode('span', { class: 'bad', text: t('warp.chipWgNone') })];
  const chips = [edNode('span', { text: t(r.link ? 'warp.chipWgLink' : 'warp.chipWgConf') })];
  if (r.conf && !r.key) chips.push(edNode('span', { class: 'bad', text: t('warp.chipNoKey') }));
  if (r.endpoint) chips.push(edNode('span', { class: 'info' }, [edNode('bdi', { dir: 'ltr', text: 'Endpoint ' + r.endpoint })]));
  for (const a of r.addrs) {
    const ip = a.replace(/\/\d+$/, '');
    chips.push(edNode('span', { class: 'info' }, [edNode('bdi', { dir: 'ltr', text: (ip.includes(':') ? 'IPv6 ' : 'IPv4 ') + ip })]));
  }
  return chips;
}

/** A number in the page's digits (Persian ones in Persian). */
function warpNum(n) { return String(n); }

/** Bytes as Cloudflare gave them, made human (fmtBytes); none given: —. */
function warpBytes(n) { return typeof n === 'number' && Number.isFinite(n) ? fmtBytes(n) : '—'; }

/** When an account was read, in the page's language; none, or unreadable: —. */
function warpDate(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(window.i18n && window.i18n.lang === 'fa' ? 'fa-IR-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
  } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
}

/** An account's type (account_type) in the window's words, as a chip: WARP+ green, a team blue, free or unknown grey. */
function warpTypeChip(info) {
  const type = ['free', 'limited', 'unlimited', 'team'].includes(info && info.type) ? info.type : 'unknown';
  const cls = type === 'limited' || type === 'unlimited' ? null : type === 'team' ? 'info' : 'dim';
  return edNode('span', { class: 'ed-chips-read warp-acct-type' }, [edNode('span', { class: cls, text: t('warp.type.' + type) })]);
}

/**
 * An account's lines (warp-wg/design.md §2): its WARP+ key — taken (shown by
 * its last four characters), refused (Cloudflare's words) or none — then
 * premium_data, quota and usage under Cloudflare's own names (what each means
 * exactly is not documented: none is called "remaining"), its devices, and the
 * caller's `extra` rows ([label, technical key, value]). A key taken while the
 * account stays free: a note of its own. An imported account: one line.
 */
function warpAccountBody(info, extra) {
  const i = info || {};
  const rows = edNode('dl', { class: 'warp-acct-rows' });
  const row = (label, key, value, cls) => appendSome(rows,
    edNode('dt', {}, [edNode('span', { text: t(label) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: key })]),
    edNode('dd', { class: cls || null }, value));
  const out = [];
  if (i.imported) out.push(edNode('p', { class: 'hint', text: t('warp.acctImported') }));
  else {
    const tail = String(i.licenseTail == null ? '' : i.licenseTail).slice(-4);
    if (i.license === 'applied') row('warp.acctLicense', 'license', richLine(t('warp.licApplied'), { tail: tail ? '…' + tail : '—' }), 'ok');
    else if (i.license === 'refused') row('warp.acctLicense', 'license', richLine(t('warp.licRefused'), { msg: String(i.licenseError || '').trim() || '—' }), 'bad');
    else row('warp.acctLicense', 'license', t('warp.licNone'));
    for (const [label, key, v] of [['warp.acctPremium', 'premium_data', i.premiumData], ['warp.acctQuota', 'quota', i.quota], ['warp.acctUsage', 'usage', i.usage]]) {
      row(label, key, [edNode('bdi', { dir: 'ltr', title: typeof v === 'number' ? v + ' B' : null, text: warpBytes(v) })]);
    }
    row('warp.acctDevices', 'devices', typeof i.devices === 'number' ? warpNum(i.devices) : '—');
  }
  for (const [label, key, value] of extra || []) row(label, key, value);
  if (rows.children.length) out.push(rows);
  if (!i.imported && i.license === 'applied' && i.type === 'free') out.push(edNode('p', { class: 'ed-warn', text: t('warp.licStillFree') }));
  return out;
}

/** One account the call made: its name and type, its lines, its chain, its warnings (`warp.warn.<code>`). */
function warpAccountBox(acc) {
  const a = acc || {};
  const info = a.info && typeof a.info === 'object' ? a.info : {};
  const box = edNode('div', { class: 'ed-card warp-acct' }, [edNode('div', { class: 'ed-card-head' }, [
    edNode('span', { class: 'warp-ico sm', 'aria-hidden': 'true', text: '☁' }),
    edNode('span', { class: 'ttl', dir: 'auto', text: a.name || '—' }),
    info.imported ? null : warpTypeChip(info)])]);
  appendSome(box, ...warpAccountBody(info, a.chainName ? [['warp.acctChain', 'chainName', [edNode('bdi', { dir: 'auto', text: a.chainName })]]] : []));
  for (const text of warpWarningTexts({ warnings: a.warnings })) appendSome(box, edNode('p', { class: 'ed-warn', role: 'alert', text }));
  return box;
}

/**
 * The editor's read-only «WARP account» (warp-wg/design.md §8), above both
 * views: what `server.warp` holds and when it was read — or, imported, that
 * its details are unknown. Hidden for any other server.
 */
function renderWarpAccount(s) {
  const box = $('#edWarpAcct');
  if (!box) return;
  box.textContent = '';
  const info = s && s.warp && typeof s.warp === 'object' ? s.warp : null;
  const known = !!info && (info.imported === true || ['type', 'license', 'deviceId', 'premiumData', 'quota', 'usage', 'devices', 'checkedAt'].some((k) => info[k] != null));
  box.hidden = !known;
  if (!known) return;
  appendSome(box,
    edNode('div', { class: 'ed-card-head' }, [
      edNode('span', { class: 'warp-ico sm', 'aria-hidden': 'true', text: '☁' }),
      edNode('span', {}, [edNode('span', { class: 'ttl', text: t('warp.acctTitle') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'warp' }),
        edNode('br'), edNode('span', { class: 'sub', dir: 'ltr', text: (info.kind || s.protocol) === 'masque' ? 'MASQUE' : 'WireGuard' })]),
      info.imported ? null : warpTypeChip(info)]),
    ...warpAccountBody(info, info.imported ? [] : [['warp.acctChecked', 'checkedAt', warpDate(info.checkedAt)]]),
    info.imported ? null : edNode('p', { class: 'hint', text: t('warp.acctFieldsHint') }));
}

/** One input of the dialog, as an editor field: its label and technical key, the input writing `warpForm[key]`, a hint ({slots} left-to-right). */
function warpField(key, label, techKey, o) {
  const id = 'warp-' + key;
  const inp = edNode(o.area ? 'textarea' : 'input', {
    class: o.area ? 'textarea ed-mono' : 'input', id, dir: 'ltr', spellcheck: 'false', autocomplete: 'off',
    type: o.area ? null : o.type || null, min: o.min, max: o.max,
    placeholder: o.ph || null, rows: o.area ? String(o.rows || 5) : null
  });
  inp.value = warpForm[key] == null ? '' : String(warpForm[key]);
  inp.oninput = () => { warpForm[key] = inp.value; if (o.onInput) o.onInput(inp.value); };
  return edNode('div', { class: 'ed-f' + (o.span ? ' span2' : '') }, [
    edNode('label', { class: 'field-label', for: id }, [edNode('span', { text: t(label) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: techKey })]),
    inp, !o.hint ? edNode('span') : o.slots ? edNode('p', { class: 'hint' }, richLine(t(o.hint), o.slots)) : edNode('p', { class: 'hint', text: t(o.hint) })]);
}

/** A segmented choice of the dialog: a click sets `warpForm[key]` and draws it again; an option marked off cannot be picked. */
function warpSeg(items, key) {
  const box = edNode('div', { class: 'seg ed-seg-wide ui', role: 'radiogroup' });
  for (const [id, label, off] of items) {
    const on = warpForm[key] === id;
    const b = edNode('button', { type: 'button', class: 'seg-btn' + (on ? ' active' : ''), role: 'radio', 'aria-checked': String(on), disabled: !!off, 'data-warp': key + ':' + id, text: label });
    b.onclick = () => { if (off) return; warpForm[key] = id; renderWarp(); };
    appendSome(box, b);
  }
  return box;
}

/**
 * The WARP+ keys read back as they are typed (design §1): how many accounts
 * and which take a key — one key goes to every account, several one each in
 * order and the rest are free, more keys than the count raise it (10 at most).
 * A key is shown by its last four characters only; a malformed line by its number.
 */
function warpLicenseNodes(w) {
  const lines = String(w.licenses == null ? '' : w.licenses).split(/\r?\n/).map((l, i) => ({ line: i + 1, key: l.trim() })).filter((l) => l.key);
  const asked = Math.min(10, Math.max(1, Math.floor(Number(w.count)) || 1));
  const n = warpCount(w);
  const keys = lines.length;
  const plus = Math.min(keys, n);
  let text = !keys ? (n === 1 ? t('warp.lcFreeOne') : warpFill('warp.lcAllFree', { n: warpNum(n) }))
    : keys === 1 ? (n === 1 ? t('warp.lcOneKeyOne') : warpFill('warp.lcOneKey', { n: warpNum(n) }))
    : plus === n ? warpFill('warp.lcEach', { n: warpNum(n) })
    : warpFill('warp.lcSplit', { n: warpNum(n), plus: warpNum(plus), free: warpNum(n - plus) });
  if (n > asked) text += ' ' + t('warp.lcRaised');
  if (keys > 10) text += ' ' + warpFill('warp.lcExtra', { n: warpNum(keys - 10) });
  const chips = edNode('div', { class: 'ed-chips-read' });
  lines.forEach((l, i) => {
    if (!WARP_LICENSE_RE.test(l.key)) appendSome(chips, edNode('span', { class: 'bad', text: warpFill('warp.lcBadLine', { line: warpNum(l.line) }) }));
    else appendSome(chips, edNode('span', { class: i < 10 ? 'info' : 'dim' }, [edNode('bdi', { dir: 'ltr', text: '…' + l.key.slice(-4) })]));
  });
  return [edNode('p', { class: 'hint', text }), chips];
}

/** Step 1, new accounts: how the sign-up goes out, the terms, how many, the WARP+ keys — read back as typed, what Make adds following. */
function warpNewNodes(w) {
  // through the app's own connection only while there is one (warp.js refuses it otherwise: notConnected)
  const connected = !!state.connected;
  if (!connected && w.route === 'proxy') w.route = 'direct';
  const radio = (id, label, sub, off) => {
    const inp = edNode('input', { type: 'radio', name: 'warpRoute', value: id, disabled: off });
    inp.checked = w.route === id;
    inp.onchange = () => { if (inp.checked) w.route = id; };
    return edNode('label', { class: 'warp-radio' + (off ? ' off' : '') }, [inp, edNode('span', {}, [edNode('span', { text: label }), edNode('small', { text: sub })])]);
  };
  const terms = edNode('button', { type: 'button', class: 'ed-pro-link', text: t('warp.tosLink') });
  terms.onclick = () => window.api.openExternal(WARP_TERMS_URL);
  const lc = edNode('div', { class: 'warp-lc', 'aria-live': 'polite' });
  const fill = () => { lc.textContent = ''; appendSome(lc, ...warpLicenseNodes(w)); };
  const typed = () => { fill(); warpRenderFoot(); };
  fill();
  return [
    edNode('p', { class: 'hint' }, richLine(t('warp.newLede'))),
    edNode('div', { class: 'warp-route', role: 'radiogroup' }, [
      radio('direct', t('warp.routeDirect'), t('warp.routeDirectSub'), false),
      radio('proxy', t('warp.routeProxy'), t(connected ? 'warp.routeProxySub' : 'warp.routeProxyOff'), !connected)]),
    edNode('p', { class: 'hint' }, richLine(t('warp.tos'), { terms })),
    edNode('div', { class: 'ed-grid' }, [
      warpField('count', 'warp.count', 'count', { type: 'number', min: 1, max: 10, hint: 'warp.countHint', onInput: typed }),
      warpField('licenses', 'warp.license', 'license', { area: true, rows: 3, ph: t('warp.licensePh'), hint: 'warp.licenseHint', span: true, onInput: typed })]),
    lc];
}

/**
 * WireGuard's step 2: a Chain — WARP behind one of the servers or chains,
 * picked here, the selected one by default — or straight to Cloudflare, with
 * its endpoint and the noise. Nothing to chain through: said, and direct.
 */
function warpTwoWg(w, head) {
  const hops = warpHops();
  if (!hops.length) w.use = 'direct';
  const two = edNode('div', { class: 'warp-step' }, [head, warpSeg([['chain', t('warp.useChain'), !hops.length], ['direct', t('warp.useDirect')]], 'use')]);
  if (!hops.length) appendSome(two, edNode('p', { class: 'hint warn', text: t('warp.hopNone') }));
  if (w.use !== 'direct') {
    // the value wanted is read before the options are made: a select built again starts on its first one
    const cur = warpHop(w, hops);
    // each pile an <optgroup>, so a hop says which subscription it comes from
    const groupsOf = [];
    for (const o of hops) {
      const key = o.pile ? o.pile.key : '';
      if (!groupsOf.length || groupsOf[groupsOf.length - 1].key !== key) groupsOf.push({ key, label: o.pile ? o.pile.ico + ' ' + o.pile.name : '', items: [] });
      groupsOf[groupsOf.length - 1].items.push(o);
    }
    const optOf = (o) => edNode('option', { value: o.value, selected: o.value === cur, text: o.label });
    const sel = edNode('select', { class: 'select', id: 'warp-chainWith' },
      groupsOf.flatMap((g) => (g.label ? [edNode('optgroup', { label: g.label }, g.items.map(optOf))] : g.items.map(optOf))));
    sel.value = cur;
    w.chainWith = cur;
    sel.onchange = () => { w.chainWith = sel.value; };
    appendSome(two, edNode('div', { class: 'ed-grid' }, [edNode('div', { class: 'ed-f span2' }, [
      edNode('label', { class: 'field-label', for: 'warp-chainWith' }, [edNode('span', { text: t('warp.hop') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'chainWith' })]),
      sel, edNode('p', { class: 'hint', text: t('warp.hopHint') })])]));
    return two;
  }
  const ep = w.wgEndpoint;
  const slots = { v4: WARP_WG_EDGE.v4 + ':' + WARP_WG_EDGE.port, v6: '[' + WARP_WG_EDGE.v6 + ']:' + WARP_WG_EDGE.port };
  const epHint = ep === 'v6' ? 'warp.epV6HintWg' : w.way === 'import' ? 'warp.epAutoHintWgImport' : 'warp.epAutoHintWg';
  appendSome(two,
    edNode('p', { class: 'hint', text: t('warp.useDirectHint') }),
    edNode('div', { class: 'warp-ep' }, [
      edNode('div', { class: 'field-label' }, [edNode('span', { text: t('warp.endpoint') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'address:' + WARP_WG_EDGE.port })]),
      warpSeg([['auto', t('warp.epAuto')], ['v6', t('warp.epV6')], ['custom', t('warp.epCustom')]], 'wgEndpoint'),
      ep === 'custom' ? null : edNode('p', { class: 'hint' }, richLine(t(epHint), slots))]));
  if (ep === 'custom') {
    appendSome(two, edNode('div', { class: 'ed-grid' }, [warpField('wgAddress', 'warp.address', 'address', { ph: slots.v4, hint: 'warp.addressHintWg', slots, span: true })]));
  }
  const sw = edNode('input', { type: 'checkbox', id: 'warp-wgAntiDpi' });
  sw.checked = w.wgAntiDpi !== false;
  sw.onchange = () => { w.wgAntiDpi = sw.checked; };
  appendSome(two, edNode('div', { class: 'ed-grid' }, [edNode('div', { class: 'ed-f span2' }, [
    edNode('label', { class: 'ed-switch', for: 'warp-wgAntiDpi' }, [
      edNode('span', { class: 'switch-title' }, [edNode('span', { text: t('warp.antiDpiWg') }), edNode('span', { class: 'ed-key', dir: 'ltr', text: 'noise' })]),
      edNode('span', { class: 'switch' }, [sw, edNode('span', { class: 'slider' })])]),
    edNode('p', { class: 'hint', text: t('warp.antiDpiWgHint') })])]));
  return two;
}

/** MASQUE's step 2, as the sample has it: the HTTP version (or both), the endpoint, a cover domain, anti-DPI. */
function warpTwoMasque(w, head) {
  const edges = w.endpoint === 'v6' ? WARP_EDGES.v6 : WARP_EDGES.v4;
  const two = edNode('div', { class: 'warp-step' }, [head,
    httpCards(w.http, (id) => { w.http = id; renderWarp(); }, true),
    edNode('div', { class: 'warp-ep' }, [
      edNode('div', { class: 'field-label' }, [edNode('span', { text: t('warp.endpoint') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'address:443' })]),
      warpSeg([['auto', t('warp.epAuto')], ['v6', t('warp.epV6')], ['custom', t('warp.epCustom')]], 'endpoint'),
      edNode('p', { class: 'hint' }, richLine(t(w.endpoint === 'v6' ? 'warp.epV6Hint' : 'warp.epAutoHint'), { h3: edges[0], h2: edges[1] }))])]);
  if (w.endpoint === 'custom') {
    appendSome(two, edNode('div', { class: 'ed-grid' }, [warpField('address', 'warp.address', 'address', { ph: WARP_EDGES.v4[1], hint: 'warp.addressHint', span: true })]));
  }
  const sw = edNode('input', { type: 'checkbox', id: 'warp-antiDpi' });
  sw.checked = w.antiDpi !== false;
  sw.onchange = () => { w.antiDpi = sw.checked; };
  appendSome(two,
    edNode('div', { class: 'ed-grid' }, [warpField('cover', 'warp.cover', 'serverName', { ph: t('warp.coverPh'), hint: 'warp.coverHint', span: true })]),
    edNode('div', { class: 'ed-grid' }, [edNode('div', { class: 'ed-f span2' }, [
      edNode('label', { class: 'ed-switch', for: 'warp-antiDpi' }, [
        edNode('span', { class: 'switch-title' }, [edNode('span', { text: t('warp.antiDpi') }), edNode('span', { class: 'ed-key', dir: 'ltr', text: 'noise · fragment' })]),
        edNode('span', { class: 'switch' }, [sw, edNode('span', { class: 'slider' })])]),
      edNode('p', { class: 'hint', text: t('warp.antiDpiHint') })])]));
  return two;
}

/** The form: the kind first (WireGuard for a Chain, or MASQUE), then step 1 the account (new or imported) and step 2 how to connect. */
function warpFormNodes(w) {
  const wg = w.kind !== 'masque';
  const step = (n, key) => edNode('div', { class: 'warp-step-head' }, [edNode('span', { class: 'n', text: warpNum(n) }), t(key)]);
  const one = edNode('div', { class: 'warp-step' }, [step(1, 'warp.step1'), warpSeg([['new', t('warp.wayNew')], ['import', t('warp.wayImport')]], 'way')]);
  if (w.way === 'new') appendSome(one, ...warpNewNodes(w));
  else {
    const chips = edNode('div', { class: 'ed-chips-read', 'aria-live': 'polite' });
    const fill = (text) => { chips.textContent = ''; appendSome(chips, ...(wg ? warpWgImportChips(text) : warpImportChips(text))); };
    fill(wg ? w.wgImport : w.importText);
    appendSome(one,
      edNode('div', { class: 'ed-grid' }, [wg
        ? warpField('wgImport', 'warp.importLabelWg', '[Interface] · [Peer] · wireguard://', { area: true, rows: 7, ph: WARP_WG_IMPORT_PH, hint: 'warp.importHintWg', span: true, onInput: fill })
        : warpField('importText', 'warp.importLabel', 'private_key · endpoint_pub_key · ipv4 · ipv6', { area: true, rows: 5, ph: WARP_IMPORT_PH, hint: 'warp.importHint', span: true, onInput: fill })]),
      chips);
  }
  const two = wg ? warpTwoWg(w, step(2, 'warp.step2')) : warpTwoMasque(w, step(2, 'warp.step2'));
  return [edNode('div', { class: 'warp-kind', role: 'group', 'aria-label': t('warp.kind') }, [warpSeg([['wireguard', t('warp.kindWg')], ['masque', t('warp.kindMasque')]], 'kind')]),
    edNode('p', { class: 'warp-lede' }, richLine(t(wg ? 'warp.ledeWg' : 'warp.lede'))), one, two,
    w.error ? edNode('p', { class: 'warp-error', role: 'alert', text: w.error }) : null];
}

/**
 * The steps the call goes through, pending while it runs and done when it
 * answers (a step Cloudflare left half done says so): new WireGuard accounts'
 * — the X25519 key, the sign-up, WARP on, the WARP+ key (with keys), the
 * account read — new MASQUE ones' (the P-256 key enrolled too), an import's
 * read; then the servers and the chains. Several accounts: said, one after
 * another. Done: a box per account; a batch that stopped early, an alert.
 */
function warpProgressNodes(w) {
  const a = w.args || warpArgs(w);
  const res = w.phase === 'done' ? w.res : null;
  const warned = new Set(((res && res.warnings) || []).map((x) => x && x.code));
  const added = res && Array.isArray(res.added) ? res.added : null;
  const chains = res && Array.isArray(res.addedChains) ? res.addedChains : [];
  const wg = a.kind === 'wireguard';
  const steps = [];   // [what, its technical part, that part's class, the warning that marks it]
  if (a.mode === 'import') steps.push([t('warp.pRead'), wg ? '.conf · wireguard://' : 'usque · Xray']);
  else {
    steps.push([t(wg ? 'warp.pKeyWg' : 'warp.pKey'), t('warp.pKeyAt'), 'ui'], [t('warp.pReg'), 'api.cloudflareclient.com']);
    if (!wg) steps.push([t('warp.pEnroll'), 'secp256r1']);
    steps.push([t('warp.pEnable'), 'warp_enabled', '', 'warpNotEnabled']);
    if (Array.isArray(a.licenses) ? a.licenses.length : a.license) steps.push([t('warp.pLicense'), 'license', '', 'licenseFailed']);
    steps.push([t('warp.pAccount'), 'account · devices', '', 'accountUnread']);
  }
  const names = (list) => list.slice(0, 3).map((x) => x && x.name).join(' / ') + (list.length > 3 ? ' / …' : '');
  if (!added) {
    const chained = wg && a.use === 'chain';
    steps.push(wg ? [t(chained ? 'warp.pAddChain' : 'warp.pAdd'), chained ? 'WARP · Chain' : 'WARP · WireGuard']
      : [t('warp.pAdd'), a.http === 'both' ? 'WARP · H3 / WARP · H2' : 'WARP · ' + String(a.http).toUpperCase()]);
  } else {
    steps.push([added.length === 1 ? t('warp.pAddedOne') : added.length === 2 ? t('warp.pAddedTwo') : warpFill('warp.pAddedN', { n: warpNum(added.length) }), names(added)]);
    if (chains.length) steps.push([chains.length === 1 ? t('warp.pChainOne') : warpFill('warp.pChainsN', { n: warpNum(chains.length) }), names(chains)]);
  }
  const list = edNode('ul', { class: 'warp-progress', role: 'status', 'aria-busy': res ? 'false' : 'true' });
  for (const [text, k, kcls, warn] of steps) {
    const mark = !res ? edNode('span', { class: 'run', text: '◌' }) : warned.has(warn) ? edNode('span', { class: 'warn', text: '!' }) : edNode('span', { class: 'ok', text: '✓' });
    // the technical part at the far end: the span keeps the page's direction (its margin is the line's), the value inside is left-to-right
    appendSome(list, edNode('li', {}, [mark, ' ', text, edNode('span', { class: 'k' + (kcls ? ' ' + kcls : '') }, kcls ? k : [edNode('bdi', { dir: 'ltr', text: k })])]));
  }
  const out = [];
  if (!res && a.mode !== 'import' && a.count > 1) out.push(edNode('p', { class: 'warp-lede', text: warpFill('warp.pBatch', { n: warpNum(a.count) }) }));
  out.push(list);
  if (!res) return out;
  if (res.stopped) out.push(edNode('p', { class: 'ed-warn', role: 'alert', text: warpStoppedText(res, a) }));
  const many = added && added.length > 1;
  out.push(edNode('p', { class: 'warp-lede' }, richLine(t(wg ? (chains.length ? 'warp.doneLedeChain' : many ? 'warp.doneLedeMany' : 'warp.doneLedeOne')
    : a.http === 'both' ? 'warp.doneLede' : many ? 'warp.doneLedeMany' : 'warp.doneLedeOne'))));
  const accounts = Array.isArray(res.accounts) ? res.accounts.filter(Boolean) : [];
  if (accounts.length) {
    out.push(edNode('div', { class: 'warp-accts' }, accounts.map((x) => warpAccountBox(x))));
    if (accounts.some((x) => !(x.info && x.info.imported))) out.push(edNode('p', { class: 'hint', text: t('warp.acctFieldsHint') }));
  } else {
    // an answer without its accounts (before v1.26): the warnings, flattened
    for (const text of warpWarningTexts(res)) out.push(edNode('p', { class: 'ed-warn', role: 'alert', text }));
  }
  return out;
}

/** What Make will add (design §8): WireGuard n servers — and n chains, chained — MASQUE n times one or two servers. */
function warpNoteText(w) {
  const n = warpCount(w);
  const servers = (k) => (k === 1 ? t('warp.noteOne') : k === 2 ? t('warp.noteTwo') : warpFill('warp.noteN', { n: warpNum(k) }));
  if (w.kind === 'masque') return servers(n * (w.http === 'both' ? 2 : 1));
  if (w.use !== 'direct' && warpHops().length) return n === 1 ? t('warp.noteChainOne') : warpFill('warp.noteChain', { n: warpNum(n) });
  return servers(n);
}

/** The dialog's foot: Make (Add, for an import), Cancel and what will be added — or, when done, see them in the list. */
function warpFootNodes(w) {
  if (w.phase === 'done') {
    // a chain made: the first one selected, ready to connect — the list stays one click away
    const chainId = ((w.res && w.res.accounts) || []).map((x) => x && x.chainId).find(Boolean);
    const use = chainId ? edNode('button', { type: 'button', class: 'btn primary', id: 'warpUseChain', text: t('warp.goChain') }) : null;
    if (use) use.onclick = () => warpUseChain(chainId);
    const see = edNode('button', { type: 'button', class: 'btn ' + (use ? 'ghost' : 'primary'), id: 'warpSee', text: t('warp.see') });
    see.onclick = warpSeeInList;
    const close = edNode('button', { type: 'button', class: 'btn ghost', text: t('tb.close') });
    close.onclick = closeWarp;
    return [use, see, close].filter(Boolean);
  }
  const running = w.phase === 'running';
  const go = edNode('button', { type: 'button', class: 'btn primary', id: 'warpGo', disabled: running,
    text: running ? t('warp.working') : t(w.way === 'import' ? 'warp.add' : 'warp.make') });
  go.onclick = runWarp;
  const cancel = edNode('button', { type: 'button', class: 'btn ghost', text: t('btn.cancel') });
  cancel.onclick = closeWarp;
  return [go, cancel, edNode('span', { class: 'ed-foot-note', text: warpNoteText(w) })];
}

/** Draw the dialog's foot again: what Make adds follows the count and the keys as they are typed. */
function warpRenderFoot() {
  const foot = $('#warpFoot');
  if (!foot || !warpForm) return;
  foot.textContent = '';
  appendSome(foot, ...warpFootNodes(warpForm));
}

/** Draw the dialog from `warpForm` — its title too, which names the kind. */
function renderWarp() {
  const body = $('#warpBody');
  if (!body || !$('#warpFoot') || !warpForm) return;
  const title = $('#warpTitle');
  if (title) title.textContent = t(warpForm.kind === 'masque' ? 'warp.title' : 'warp.titleWg');
  body.textContent = '';
  appendSome(body, ...(warpForm.phase === 'form' ? warpFormNodes(warpForm) : warpProgressNodes(warpForm)));
  warpRenderFoot();
}

/**
 * Make (or add): api.addWarp with the dialog's choices. A refusal goes back to
 * the form with its reason; the servers (and chains) made join the lists at
 * once. Closed meanwhile, the dialog says how it ended in a toast instead.
 */
async function runWarp() {
  const w = warpForm;
  if (!w || w.phase === 'running') return;
  w.args = warpArgs(w);
  w.phase = 'running';
  w.error = '';
  renderWarp();
  let res;
  try { res = await window.api.addWarp(w.args); } catch (e) { res = { ok: false, code: 'failed', error: (e && e.message) || String(e) }; }
  if (!res || !res.ok) {
    w.phase = 'form';
    w.error = warpErrorText(res);
    if (warpForm === w && warpShown()) renderWarp(); else toast(w.error, 'err');
    return;
  }
  w.phase = 'done';
  w.res = res;
  if (Array.isArray(res.servers)) state.servers = res.servers;
  // a WireGuard WARP for a Chain: the whole list of chains comes back, the new ones in it
  if (Array.isArray(res.chains)) {
    state.chains = res.chains.map((c) => ({ id: c.id, name: c.name || 'Chain',
      members: (c.members || []).filter((id) => state.servers.some((s) => s.id === id) || (state.groups || []).some((g) => g && g.id === id)) }));
  }
  const added = Array.isArray(res.added) ? res.added : [];
  if (!state.selectedServerId && added[0]) state.selectedServerId = added[0].id;
  renderServers(); renderPicker(); renderChains(); renderPool(); renderAdvanced();
  if (warpForm === w && warpShown()) renderWarp();
  else if (res.stopped) toast(warpStoppedText(res, w.args), 'err');
  else toast(t('t.warpAdded').replace('{names}', () => added.map((s) => s.name).join('، ')), 'ok');
}

/** Done: the list, its first new server selected and scrolled to (its group unfolded). */
/** Done with a chain: it is selected and the home page shows it, one press from connecting. */
function warpUseChain(chainId) {
  closeWarp();
  if (!(state.chains || []).some((c) => c && c.id === chainId)) return;
  showView('home');
  selectServer(chainId);
}

function warpSeeInList() {
  const added = (warpForm && warpForm.res && warpForm.res.added) || [];
  closeWarp();
  showView('servers');
  const first = added[0] && srvById(added[0].id);
  if (!first) return;
  const key = groupKey(first.subId);
  if (foldedGroups.has(key)) { setGroupFolded(key, false); renderServers(); }
  selectServer(first.id);
  flushCards();   // its card may be in a slice still to come
  const card = $$('#serverList .server-card').find((c) => c.dataset.srvId === first.id);
  if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center' });
}

$('#btnWarpOpen').onclick = openWarp;
$('#warpClose').onclick = closeWarp;
$('#warpModal').onclick = (e) => { if (e.target === $('#warpModal')) closeWarp(); };
// the dot on the button until the dialog has been opened once
try { if (!localStorage.getItem(WARP_SEEN_KEY)) $('#btnWarpOpen').classList.add('is-new'); } catch { /* no dot without storage */ }

/* ----------------------------- SOCKS / HTTP proxy add ----------------------------- */
$('#btnProxyOpen').onclick = () => {
  const box = $('#proxyBox');
  box.hidden = !box.hidden;
  $('#importBox').hidden = true;
  $('#wgBox').hidden = true;
};
$('#btnProxyCancel').onclick = () => { $('#proxyBox').hidden = true; };

$('#btnProxyAdd').onclick = async () => {
  const fields = {
    type: $('#pxType').value,
    name: $('#pxName').value.trim(),
    address: $('#pxHost').value.trim(),
    port: $('#pxPort').value,
    username: $('#pxUser').value.trim(),
    password: $('#pxPass').value.trim()
  };
  if (!fields.address || !fields.port) return toast(t('t.proxyMissing'), 'err');
  const res = await window.api.addProxy(fields);
  state.servers = res.servers;
  if (!state.selectedServerId) state.selectedServerId = res.server.id;
  renderServers(); renderPicker(); renderChains(); renderPool();
  $('#proxyBox').hidden = true;
  ['pxName', 'pxHost', 'pxPort', 'pxUser', 'pxPass'].forEach(id => { $('#' + id).value = ''; });
  toast(t('t.proxyAdded'), 'ok');
};
