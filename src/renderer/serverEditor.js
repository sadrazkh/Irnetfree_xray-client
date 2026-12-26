'use strict';
/*
 * The server editor (plan 03 Part C step C2): the edit modal, the copy / QR
 * share link, a JSON server's form and the full editor (Simple and Pro over
 * one draft, serverFields.js). Moved here unchanged from app.js and loaded
 * right before it.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later, from a click.
 */

/* ----------------------------- edit server modal ----------------------------- */
let editOriginal = null;
let editClearPin = false;   // "clear pin" pressed in the open edit form

// TUIC and AnyTLS (['tuic', 'anytls'] below, written out where it is asked: the
// tests lift these functions one by one) are sing-box's alone — serverFields.singboxOnly:
// no core to pick, TLS always, no transport.
function readServerFields(s) {
  const ob = s.outbound || {};
  const st = ob.streamSettings || {};
  const f = {
    name: s.name, address: s.address, port: s.port,
    // `raw` is tcp under its newer name, and the select has no option for it
    network: (st.network === 'raw' ? 'tcp' : st.network) || 'tcp', security: st.security || 'none',
    sni: '', host: '', path: '', fp: '', pbk: '', sid: '', alpn: '',
    allowInsecure: false, cred: '', method: '',
    fragment: ob._fragment || '',
    noise: ob._noise || '',
    cipherSuites: (st.tlsSettings && st.tlsSettings.cipherSuites) || '',
    finalMask: st.finalmask ? JSON.stringify(st.finalmask) : '',
    // TUIC / AnyTLS: sing-box, whatever the record says (engineChoice) — the select shows that one
    engine: ['tuic', 'anytls'].includes(s.protocol) ? 'sing-box' : (s.engine || 'xray'),
    certPin: s.certPin || '',
    ech: '', echOutbound: '', pcs: '', vcn: '', pqv: '', hy2Obfs: '', hy2Ports: ''
  };

  if (s.protocol === 'vless' || s.protocol === 'vmess') {
    const u = ob.settings && ob.settings.vnext && ob.settings.vnext[0] && ob.settings.vnext[0].users[0];
    if (u) f.cred = u.id || '';
  } else if (s.protocol === 'trojan') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    if (srv) f.cred = srv.password || '';
  } else if (s.protocol === 'shadowsocks') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    if (srv) { f.cred = srv.password || ''; f.method = srv.method || ''; }
  } else if (s.protocol === 'hysteria2') {
    f.cred = (st.hysteriaSettings && st.hysteriaSettings.auth) || '';
    const masks = (st.finalmask && Array.isArray(st.finalmask.udp)) ? st.finalmask.udp : [];
    const sal = masks.find(m => m && m.type === 'salamander');
    const hop = masks.find(m => m && m.type === 'udphop');
    f.hy2Obfs = (sal && sal.settings && sal.settings.password) || '';
    f.hy2Ports = hop && hop.settings ? String(hop.settings.remotePorts || '') : '';
  } else if (s.protocol === 'tuic' || s.protocol === 'anytls') {
    // the password is the form's credential; TUIC's uuid is drawn from the table under it (renderSimpleExtras)
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    f.cred = (srv && srv.password) || '';
    f.tuicUuid = (srv && srv.uuid) || '';
  } else if (s.protocol === 'socks' || s.protocol === 'http') {
    const srv = ob.settings && ob.settings.servers && ob.settings.servers[0];
    const u = srv && srv.users && srv.users[0];
    f.pxUser = u ? (u.user || '') : '';
    f.pxPass = u ? (u.pass || '') : '';
  } else if (s.protocol === 'wireguard') {
    f.cred = (ob.settings && ob.settings.secretKey) || '';
    const peer = ob.settings && ob.settings.peers && ob.settings.peers[0];
    f.wgPub = peer ? peer.publicKey : '';
    f.wgPsk = peer ? (peer.preSharedKey || '') : '';
    f.wgAddr = (ob.settings && ob.settings.address || []).join(',');
    f.wgMtu = (ob.settings && ob.settings.mtu) || 1420;
    f.wgReserved = (ob.settings && ob.settings.reserved || []).join(',');
    f.wgAllowed = (peer && peer.allowedIPs || []).join(', ');
    // One field, as wg-quick writes it: resolvers first, then search domains.
    f.wgDns = [...(Array.isArray(s.dns) ? s.dns : []), ...(Array.isArray(s.dnsDomains) ? s.dnsDomains : [])].join(', ');
  } else if (s.protocol === 'masque') {
    // its HTTP version (the core's rule on the ALPN), a Basic user and password,
    // or a WARP account — which the Simple view only summarises
    const ms = st.masqueSettings || {};
    const w = ms.warp && typeof ms.warp === 'object' ? ms.warp : null;
    f.masqueHttp = sfTable().masqueHttpOf(st.tlsSettings);
    f.masqueUser = ms.user || '';
    f.masquePass = ms.pass || '';
    f.warpAddress = w ? [].concat(w.address || []).join(', ') : '';
    f.warp = !!w;
  }

  // transport details
  if (st.wsSettings) { f.path = st.wsSettings.path || ''; f.host = (st.wsSettings.headers && st.wsSettings.headers.Host) || ''; }
  else if (st.grpcSettings) { f.path = st.grpcSettings.serviceName || ''; f.host = st.grpcSettings.authority || ''; }
  else if (st.httpSettings) { f.path = st.httpSettings.path || ''; f.host = (st.httpSettings.host || []).join(','); }
  else if (st.xhttpSettings) { f.path = st.xhttpSettings.path || ''; f.host = st.xhttpSettings.host || ''; }
  else if (st.httpupgradeSettings) { f.path = st.httpupgradeSettings.path || ''; f.host = st.httpupgradeSettings.host || ''; }
  else if (st.tcpSettings && st.tcpSettings.header && st.tcpSettings.header.request) {
    const r = st.tcpSettings.header.request;
    f.path = (r.path && r.path[0]) || '';
    f.host = (r.headers && r.headers.Host && r.headers.Host[0]) || '';
  }
  if (st.tlsSettings) {
    f.sni = st.tlsSettings.serverName || '';
    f.allowInsecure = !!st.tlsSettings.allowInsecure;
    f.fp = st.tlsSettings.fingerprint || '';
    f.alpn = (st.tlsSettings.alpn || []).join(',');
    if (!f.host && st.tlsSettings.serverName) f.host = '';
    f.ech = st.tlsSettings.echConfigList || '';
    f.echOutbound = st.tlsSettings.echOutbound ? JSON.stringify(st.tlsSettings.echOutbound, null, 2) : '';
    f.pcs = st.tlsSettings.pinnedPeerCertSha256 || '';
    f.vcn = st.tlsSettings.verifyPeerCertByName || '';
  } else if (st.realitySettings) {
    f.sni = st.realitySettings.serverName || '';
    f.fp = st.realitySettings.fingerprint || '';
    f.pbk = st.realitySettings.publicKey || '';
    f.sid = st.realitySettings.shortId || '';
    f.pqv = st.realitySettings.mldsa65Verify || '';
  }
  return f;
}

// Anti-DPI noise: preset keywords the dropdown maps to; anything else is Custom.
const NOISE_PRESET_KEYS = ['random', 'faketls', 'fakehello'];

// Populate the noise <select> + custom text field from a stored spec.
function setNoiseFields(noise) {
  const sel = $('#edNoise'); const custom = $('#edNoiseCustom');
  if (!sel) return;
  const nz = String(noise || '').trim();
  const key = nz.toLowerCase();
  // A preset keeps its own spelling (`fakehello`, `FakeTLS`): mapped onto the
  // nearest option, a save that changed nothing would rewrite it.
  if (!nz) { selectValue(sel, 'off'); if (custom) custom.value = ''; }
  else if (NOISE_PRESET_KEYS.includes(key)) { selectValue(sel, nz); if (custom) custom.value = ''; }
  else { selectValue(sel, 'custom'); if (custom) custom.value = nz; }
  syncNoiseCustom();
}

// Read the effective noise spec from the dropdown (+ custom field when Custom).
function readNoiseField() {
  const sel = $('#edNoise'); if (!sel) return '';
  const v = sel.value;
  if (v === 'off') return '';
  if (v === 'custom') return ($('#edNoiseCustom').value || '').trim();
  return v; // preset keyword, expanded at build time
}

// Show the custom spec input only when the dropdown is set to Custom (and shown: MASQUE over HTTP/2 takes no noise).
function syncNoiseCustom() {
  const sel = $('#edNoise'); if (!sel) return;
  const wrap = $('#edNoiseWrap');
  show('#edNoiseCustomRow', sel.value === 'custom' && !(wrap && wrap.hidden));
}

/* --------------------- copy / QR share link (carries ALL settings) --------------------- */
async function copyServerLink(id) {
  try {
    const link = await window.api.serverLink(id);
    if (!link) return toast('—', 'err');
    await copyText(link);
    toast(t('t.copied') || 'Copied ✓', 'ok');
  } catch (e) { toast('copy failed', 'err'); }
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
}
/**
 * A JSON server's QR carries its config as minified JSON — when it is small
 * enough to scan. 1,700 bytes is about version 30 at level L (137 modules):
 * the 320px box (.qr-image, less its padding and the quiet zone) then keeps
 * 2 px per module, which a phone camera can still resolve; the largest code
 * (2,953 bytes, 177 modules) gets 1.6 px and does not scan. Above the limit
 * nothing is drawn, and the dialog says so.
 */
const QR_JSON_MAX_BYTES = 1700;

/**
 * The text a QR encodes for a JSON server: the config minified, with every
 * non-ASCII character written as a \uXXXX escape. The QR library keeps one
 * byte per character (the low 8 bits), so a Persian remark or an emoji would
 * come out scrambled; the escape is plain ASCII that any scanner reads, and
 * JSON.parse gives the same config back. ASCII only, so its length is its
 * size in bytes.
 */
function qrJsonText(pretty) {
  let min = pretty;
  try { min = JSON.stringify(JSON.parse(pretty)); } catch {}
  return min.replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/*
 * Scripts a page load does not need, loaded the first time they are: the QR
 * maker (vendor/qrcode.js, 59 KB) only for a QR — most sessions draw none, and
 * every page load used to fetch and parse it. A plain <script> of this origin
 * (the page's CSP: script-src 'self').
 */
const scriptLoads = {};
/** `src` loaded once (a promise of whether it loaded); a failed load is tried again next time. */
function loadScript(src) {
  if (!scriptLoads[src]) {
    scriptLoads[src] = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve(true);
      s.onerror = () => { delete scriptLoads[src]; resolve(false); };
      document.head.appendChild(s);
    });
  }
  return scriptLoads[src];
}
/** The QR maker, there before a QR is drawn: whether it is. */
function loadQr() {
  return typeof qrcode === 'function' ? Promise.resolve(true) : loadScript('vendor/qrcode.js');
}

async function showServerQr(id) {
  await loadQr();
  const link = await window.api.serverLink(id);
  if (!link) return toast('—', 'err');
  const srv = (state.servers || []).find(x => x.id === id);
  // a MASQUE server's link IS its JSON (parser.buildShareLink): the same ASCII-only text and size limit
  const isJson = !!srv && (srv.source === 'json' || srv.protocol === 'masque');
  const text = isJson ? qrJsonText(link) : link;
  const box = $('#qrImage'); box.innerHTML = '';
  try {
    if (isJson && text.length > QR_JSON_MAX_BYTES) throw new Error('too large for a QR');
    const qr = qrcode(0, 'L'); qr.addData(text); qr.make();
    // A scalable SVG, not createImgTag's fixed-size GIF: a long link (an xhttp
    // `extra` object, a WireGuard peer) makes a 350px+ bitmap that overflowed the
    // modal and could not shrink. The SVG takes whatever width the box gives it
    // and stays crisp. margin 16 = the 4 modules of quiet zone the QR spec asks
    // for; 6px was 1.5 modules, which scanners refuse.
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  } catch (e) {
    box.innerHTML = '<p class="hint" style="padding:24px 8px">' + (t(isJson ? 'qr.tooLarge' : 'qr.tooBig') || 'Link too long for a QR — use Copy.') + '</p>';
  }
  // too large to draw: the readable (pretty) JSON stays in the box to copy
  $('#qrLink').value = isJson && text.length > QR_JSON_MAX_BYTES ? link : text;
  $('#qrCopy').textContent = t(isJson ? 'ed.jsonCopy' : 'qr.copy');
  $('#qrModal').hidden = false;
}
if ($('#qrClose')) $('#qrClose').onclick = () => { $('#qrModal').hidden = true; };
if ($('#qrModal')) $('#qrModal').onclick = (e) => { if (e.target === $('#qrModal')) $('#qrModal').hidden = true; };
if ($('#qrCopy')) $('#qrCopy').onclick = () => { copyText($('#qrLink').value); toast(t('t.copied') || 'Copied ✓', 'ok'); };

/* ---------- a JSON server's edit form: the config itself, no link fields ---------- */
let editJsonMode = 'full';   // the Full / Raw switch of the open JSON form

/** Show the JSON form or the link form in the edit modal (never both). */
function setEditKind(isJson) {
  show('#edJsonWrap', isJson);
  show('#edLinkFields', !isJson);
  show('#edAddrWrap', !isJson);       // the name stays, alone in its row
  $('#edNameRow').classList.toggle('single', isJson);
}

/** The reason a save was refused, under the editor; null clears it. */
function showJsonError(reason) {
  const el = $('#edJsonError');
  if (!el) return;
  const text = reason === null || reason === undefined ? '' : (t('ed.jsonInvalid') + (reason ? ': ' + reason : ''));
  el.textContent = text;
  el.hidden = !text;
  if (text) {
    toast(text, 'err');
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
}

/**
 * One of jsonInfo's rules, in words: "<match> → <to>". The core writes neutral
 * tokens — match `*` for the rule that catches everything left over (else its
 * conditions joined with " + "), to `balancer:<tag>` for a balancer and empty
 * for none. The other condition words are the config's own and stay as written.
 */
function jsonRuleText(r) {
  const m = r && r.match != null ? String(r.match) : '';
  const to = r && r.to != null ? String(r.to) : '';
  const match = m === '*' ? t('ed.jsonNaAll') : (m || '?');
  const target = !to ? '—' : to.startsWith('balancer:') ? t('ed.jsonNaBalancer').replace('{tag}', () => to.slice(9)) : to;
  return match + ' → ' + target;
}

/**
 * What full mode leaves unused, from the record's jsonInfo: the config's own
 * routing rules (each "match → to"), and a line each for its DNS, balancers and
 * observatory. Shown in full mode only — raw runs all of it. Values are the
 * config's own text, so they go in as text nodes, never as markup.
 */
function renderJsonInfo(info, mode) {
  const box = $('#edJsonInfo');
  if (!box) return;
  box.innerHTML = '';
  const i = info || {};
  const rules = Array.isArray(i.rules) ? i.rules : [];
  const list = document.createElement('ul');
  list.className = 'ed-json-list';
  const item = (text) => {
    const li = document.createElement('li');
    li.textContent = text;
    list.appendChild(li);
    return li;
  };
  if (rules.length) {
    const li = item(t('ed.jsonNaRules').replace('{n}', () => String(rules.length)));
    const sub = document.createElement('ul');
    sub.className = 'ed-json-rules';
    for (const r of rules) {
      const row = document.createElement('li');
      const text = document.createElement('bdi');
      text.dir = 'ltr';
      text.textContent = jsonRuleText(r);
      row.appendChild(text);
      sub.appendChild(row);
    }
    li.appendChild(sub);
  }
  if (i.dns) item(t('ed.jsonNaDns'));
  if (i.balancers) item(t('ed.jsonNaBalancers'));
  if (i.observatory) item(t('ed.jsonNaObservatory'));
  if (list.children.length) {
    const head = document.createElement('div');
    head.className = 'field-label';
    head.textContent = t('ed.jsonNotApplied');
    box.appendChild(head);
    box.appendChild(list);
  }
  box.hidden = mode !== 'full' || !list.children.length;
}

/** Full / Raw: the switch, its one line, and the not-applied summary that only full has. */
function setJsonMode(mode) {
  editJsonMode = mode === 'raw' ? 'raw' : 'full';
  $$('#edJsonMode .seg-btn').forEach((b) => {
    const on = b.dataset.jsonMode === editJsonMode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  $('#edJsonHelp').textContent = t(editJsonMode === 'raw' ? 'ed.jsonRawHelp' : 'ed.jsonFullHelp');
  // the router's web UI keeps the Raw option, but the router always runs the full form
  const note = $('#edJsonRouterNote');
  const onRouter = state.flavor === 'openwrt';
  note.textContent = onRouter ? t('ed.jsonRawRouter') : '';
  note.hidden = !(onRouter && editJsonMode === 'raw');
  renderJsonInfo(editOriginal && editOriginal.jsonInfo, editJsonMode);
}

/** The language changed with a JSON edit form open: say its help line and summary again. */
function refreshJsonFormLang() {
  if (editDraft && $('#editModal') && !$('#editModal').hidden) {
    if (editView === 'pro') renderEditPro(); else { renderSimpleExtras(); renderMasqueSimple(); fillMoreInPro(); if (editDraft.protocol === 'masque') updateSpoofLabels(); }
    $('#edFootNote').textContent = editView === 'pro' ? t('edit.localNote') : '';
    if (editNew) $('#edTitle').textContent = t('edit.newTitle');
  }
  // editingId first: setLang also runs at start-up, before the edit state below exists
  if (!state.editingId || !editOriginal || editOriginal.source !== 'json') return;
  setJsonMode(editJsonMode);
}

function openEditJson(s) {
  $('#edName').value = s.name || '';
  $('#edJson').value = JSON.stringify(s.json || {}, null, 2);
  showJsonError(null);
  setJsonMode(s.jsonMode);
  $('#editModal').hidden = false;
  $('#edJson').scrollTop = 0;
}

/** { name, jsonMode, json } for a save — or null, with the reason on screen, when the text is not a JSON object. */
function collectJsonFields() {
  let json;
  try { json = JSON.parse($('#edJson').value); }
  catch (e) { showJsonError(e && e.message ? e.message : String(e)); return null; }
  if (!json || typeof json !== 'object' || Array.isArray(json)) { showJsonError(t('ed.jsonNotObject')); return null; }
  showJsonError(null);
  return { name: $('#edName').value, jsonMode: editJsonMode, json };
}

$$('#edJsonMode .seg-btn').forEach((b) => { b.onclick = () => setJsonMode(b.dataset.jsonMode); });
/** Copy JSON: what is in the editor (edits included), pretty as shown. */
async function copyEditJson() {
  await copyText($('#edJson').value);
  toast(t('t.copied') || 'Copied ✓', 'ok');
}
if ($('#edJsonCopy')) $('#edJsonCopy').onclick = copyEditJson;

function openEdit(id) {
  const s = state.servers.find(x => x.id === id);
  if (!s) return;
  state.editingId = id;
  editOriginal = s;
  setEditKind(s.source === 'json');
  // the WARP account it was made from, read-only, above both views
  renderWarpAccount(s.source === 'json' ? null : s);
  editNew = false;
  editBad = null;
  $('#edTitle').textContent = t('edit.title');
  if (s.source === 'json') {
    // a JSON server is its config: one form, no Simple or Pro
    editDraft = null;
    show('#edView', false); show('#edPro', false); show('#edSimple', true); show('#edMoreInPro', false);
    $('#edHeadProto').textContent = '';
    $('#edFootNote').textContent = '';
    return openEditJson(s);
  }
  const f = readServerFields(s);
  const proto = s.protocol;
  fillEditForm(f, proto);
  // The certificate pinned on first use stands in for "allow insecure" now
  // (certPin.js). Shown abbreviated, the full hash in the tooltip; clearing it
  // makes the next connect read the certificate again.
  editClearPin = false;
  $('#edCertPin').textContent = f.certPin ? f.certPin.slice(0, 6) + '…' + f.certPin.slice(-4) : '';
  $('#edCertPin').title = f.certPin || '';

  // credential label per protocol
  const credLabel = $('#edCredLabel');
  const isStd = (proto === 'vless' || proto === 'vmess' || proto === 'trojan');
  const isHy2 = proto === 'hysteria2';
  credLabel.textContent = proto === 'wireguard' ? t('wg.privateKey')
    : (proto === 'vless' || proto === 'vmess') ? t('edit.uuid')
    : t('edit.password');

  // for WireGuard, the generic address/port ARE the public endpoint (host:port)
  $('#edAddrLabel').textContent = proto === 'wireguard' ? t('wg.endpointHost') : t('edit.address');
  $('#edPortLabel').textContent = proto === 'wireguard' ? t('wg.endpointPort') : t('edit.port');

  // toggle protocol-specific sections
  const isWg = proto === 'wireguard';
  const isSs = proto === 'shadowsocks';
  const isProxy = proto === 'socks' || proto === 'http';
  const isMasque = proto === 'masque';
  // TUIC / AnyTLS: always TLS, no transport to pick, sing-box alone
  const isSb = ['tuic', 'anytls'].includes(proto);
  show('#edTransportRow', isStd);
  show('#edTlsRow', isStd || isHy2 || isMasque || isSb);
  show('#edPathRow', isStd);
  show('#edPattWrap', isStd);
  show('#edInsecureRow', isStd || isHy2 || isSb);
  show('#edInsecureHint', isStd || isHy2 || isSb);
  // Hysteria2 is QUIC: no first-use pin — what the switch does there is its own;
  // TUIC's and AnyTLS's is sing-box's insecure, never a pin
  $('#edInsecureHint').textContent = t(isHy2 ? 'edit.insecureHintHy2' : isSb ? 'edit.insecureHintSb' : 'edit.insecureHint');
  show('#edCertPinRow', (isStd || isHy2) && !!f.certPin);
  show('#edHy2Row', isHy2);
  show('#edWgExtra', isWg);
  show('#edProxyRow', isProxy);
  // socks/http carry no single "credential" field — user/pass live in edProxyRow;
  // MASQUE's (a user and password, or a WARP account) are its own block
  show('#edCredWrap', !isProxy && !isMasque);
  show('#edMasqueRow', isMasque);
  show('#edMasqueAuth', isMasque);
  // MASQUE runs on Xray or Xray-PattN — sing-box has no MASQUE (the parser never stores it);
  // TUIC and AnyTLS on sing-box alone (no Xray core has them)
  for (const v of ['xray', 'xray-pattn', 'sing-box']) {
    const o = $('#edEngine') && $('#edEngine').querySelector(`option[value="${v}"]`);
    if (!o) continue;
    const off = (isMasque && v === 'sing-box') || (isSb && v !== 'sing-box');
    o.hidden = off; o.disabled = off;
  }
  show('#edEngineHint', !isMasque && !isSb);
  show('#edEngineHintMasque', isMasque);
  show('#edEngineHintTuic', proto === 'tuic');
  show('#edEngineHintAnytls', proto === 'anytls');
  $('#edRealityRow').hidden = !(isStd && $('#edSecurity').value === 'reality');
  updateSpoofLabels();

  // one draft for both views, opened in the view used last
  editDraft = draftOf(s);
  editView = savedEditView();
  editTab = 'protocol';
  show('#edView', true);
  show('#edMoreInPro', true);
  $('#edHeadProto').textContent = PROTO_NAMES[proto] || proto;
  showEditView();

  $('#editModal').hidden = false;
}

/**
 * Put a record's form view (readServerFields) into the edit form. What this
 * shows is what a save sends back, so a save that changes nothing changes
 * nothing — the main process records a field as the user's edit only when
 * the submitted value differs from the shown one (parser.applyServerEdits).
 */
function fillEditForm(f, proto) {
  $('#edName').value = f.name || '';
  $('#edAddress').value = f.address || '';
  $('#edPort').value = f.port || '';
  $('#edCred').value = f.cred || '';
  $('#edNetwork').value = f.network || 'tcp';
  $('#edSecurity').value = f.security || 'none';
  $('#edSni').value = f.sni || '';
  $('#edHost').value = f.host || '';
  $('#edPath').value = f.path || '';
  selectValue($('#edFp'), f.fp || '');
  $('#edPbk').value = f.pbk || '';
  $('#edSid').value = f.sid || '';
  $('#edFragment').value = f.fragment || '';
  setNoiseFields(f.noise || '');
  if ($('#edCipherSuites')) $('#edCipherSuites').value = f.cipherSuites || '';
  if ($('#edFinalMask')) $('#edFinalMask').value = f.finalMask || '';
  syncSimplePresets();
  if ($('#edEngine')) selectValue($('#edEngine'), f.engine || 'xray');
  $('#edInsecure').checked = !!f.allowInsecure;
  $('#edEch').value = f.ech || '';
  $('#edPcs').value = f.pcs || '';
  $('#edVcn').value = f.vcn || '';
  $('#edPqv').value = f.pqv || '';
  $('#edHy2Obfs').value = f.hy2Obfs || '';
  $('#edHy2Ports').value = f.hy2Ports || '';

  if (proto === 'socks' || proto === 'http') {
    $('#edProxyUser').value = f.pxUser || '';
    $('#edProxyPass').value = f.pxPass || '';
  }

  if (proto === 'wireguard') {
    $('#edWgPub').value = f.wgPub || '';
    $('#edWgAddr').value = f.wgAddr || '';
    $('#edWgPsk').value = f.wgPsk || '';
    $('#edWgMtu').value = f.wgMtu || 1420;
    $('#edWgReserved').value = f.wgReserved || '';
    $('#edWgAllowed').value = f.wgAllowed || '';
    $('#edWgDns').value = f.wgDns || '';
  }

  if (proto === 'masque') {
    $('#edMasqueUser').value = f.masqueUser || '';
    $('#edMasquePass').value = f.masquePass || '';
    setMasqueHttpForm(f.masqueHttp);
  } else if (['tuic', 'anytls'].includes(proto)) {
    // sing-box has no noise dialer; AnyTLS's fragment is its own ClientHello split, TUIC (QUIC) has none
    show('#edFragmentWrap', proto === 'anytls');
    show('#edNoiseWrap', false);
    syncNoiseCustom();
  } else {
    // every other protocol takes both anti-DPI fields
    show('#edFragmentWrap', true);
    show('#edNoiseWrap', true);
    syncNoiseCustom();
  }
}

/**
 * The Simple form's MASQUE HTTP version: its two cards, and the one anti-DPI
 * field that version takes — a fragment cuts TCP (HTTP/2), noise goes before
 * UDP (HTTP/3); the parser drops the other (checkMasque).
 */
function setMasqueHttpForm(v) {
  const http = v === 'h2' ? 'h2' : 'h3';
  const box = $('#edMasqueHttp');
  box.dataset.value = http;
  for (const b of box.querySelectorAll('[data-masque-http]')) {
    const on = b.dataset.masqueHttp === http;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  show('#edFragmentWrap', http === 'h2');
  show('#edNoiseWrap', http === 'h3');
  syncNoiseCustom();
}

/**
 * Set a <select>, adding the value as an option of its own when the record
 * holds one the markup does not list (a fingerprint like `qq`, an engine from
 * a link): otherwise the select reads back as another value, and a save that
 * changed nothing would rewrite it. Options added for an earlier record go.
 */
function selectValue(sel, v) {
  if (!sel) return;
  for (const o of [...sel.querySelectorAll('option[data-own]')]) o.remove();
  if (v && ![...sel.options].some(o => o.value === v)) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v;
    o.dataset.own = '1';
    sel.appendChild(o);
  }
  sel.value = v;
}

function show(sel, on) { const el = $(sel); if (el) el.hidden = !on; }

/**
 * Make the SNI section speak the truth for the current security+transport, so
 * the user knows exactly what to type (and the "two SNIs" confusion is gone):
 *  - REALITY  → SNI must match the server's serverNames (not a free fake)
 *  - TLS + ws/grpc/xhttp/h2 (frontable) → Front SNI (censor+CDN see this) + Host = real backend
 *  - TLS + tcp → SNI must match the server certificate
 *  - none → no TLS SNI at all (section hidden)
 */
function updateSpoofLabels() {
  // MASQUE is always TLS, with no transport to front: its SNI alone, one wide
  // field — the pin, ECH and the rest of TLS are in the Pro view
  const isMasque = !!editOriginal && editOriginal.protocol === 'masque';
  $('#edTlsRow').classList.toggle('single', isMasque);
  if (isMasque) {
    show('#edSpoofHead', false); show('#edTlsRow', true); show('#edTlsExtra', false); show('#edPqvRow', false);
    show('#edHideSniRow', false); show('#edSpoofHint', false);
    updateHideSniNote();
    $('#edSniLabel').textContent = t('sf.sni');
    const hostWrap = $('#edHostWrap'); if (hostWrap) hostWrap.style.display = 'none';
    return;
  }
  const isStd = editOriginal && ['vless', 'vmess', 'trojan'].includes(editOriginal.protocol);
  // Hysteria2 is always TLS (over QUIC), with no transport of its own to pick —
  // and so are TUIC (QUIC) and AnyTLS (TLS over TCP)
  const isHy2 = !!editOriginal && editOriginal.protocol === 'hysteria2';
  const isSb = !!editOriginal && ['tuic', 'anytls'].includes(editOriginal.protocol);
  const quic = isHy2 || (isSb && editOriginal.protocol === 'tuic');
  const sec = isHy2 || isSb ? 'tls' : ($('#edSecurity').value || 'none');
  const net = quic ? 'quic' : isSb ? 'tcp' : ($('#edNetwork').value || 'tcp');
  const on = (isStd || isHy2 || isSb) && (sec === 'tls' || sec === 'reality');
  show('#edSpoofHead', on); show('#edTlsRow', on);
  show('#edTlsExtra', on && sec === 'tls');
  // a pin is what replaced Allow Insecure on Xray — but sing-box, TUIC's and AnyTLS's only core, keeps none
  const pcsHint = $('#edPcsHint');
  if (pcsHint) pcsHint.textContent = t(isSb ? 'sf.pcs.hint.' + editOriginal.protocol : 'edit.pcsHint');
  show('#edPqvRow', isStd && sec === 'reality');
  // the TLS fragment splits a TCP ClientHello: nothing to split in QUIC
  show('#edHideSniRow', on && !quic);
  updateHideSniNote();   // follows the switch row, shown or not
  const hintEl = $('#edSpoofHint'); if (hintEl) hintEl.hidden = !on;
  if (!on) return;

  const frontable = ['ws', 'grpc', 'xhttp', 'splithttp', 'h2', 'http', 'httpupgrade'].includes(net);
  let head, sni, hint, showHost;
  if (sec === 'reality') { head = 'spoof.realityTitle'; sni = 'spoof.realitySni'; hint = 'spoof.realityHint'; showHost = false; }
  else if (frontable) { head = 'spoof.frontTitle'; sni = 'spoof.frontSni'; hint = 'spoof.frontHint'; showHost = true; }
  else { head = 'spoof.tlsTitle'; sni = 'spoof.tlsSni'; hint = 'spoof.tlsHint'; showHost = false; }

  $('#edSpoofHeadText').textContent = t(head);
  $('#edSniLabel').textContent = t(sni);
  $('#edHostLabel').textContent = t('spoof.frontHost');
  $('#edSpoofHint').textContent = t(hint);
  const hostWrap = $('#edHostWrap'); if (hostWrap) hostWrap.style.display = showHost ? '' : 'none';

  // bypass controls (all TLS/reality): the Hide-SNI toggle reflects the
  // fragment state.
  $('#edHideSniLabel').textContent = t('spoof.hideSni');
  $('#edHideSni').checked = !!($('#edFragment').value || '').trim();
}

/**
 * A server that already fragments its ClientHello with finalmask (the
 * patterniha subscriptions) gets a second, generic fragmenter in front of it
 * when Hide SNI is turned on — say so under the switch, while the form's
 * finalmask is non-empty and the switch is showing.
 */
function updateHideSniNote() {
  const row = $('#edHideSniRow');
  const fm = $('#edFinalMask');
  show('#edHideSniFmNote', !!(row && !row.hidden && fm && (fm.value || '').trim()));
}

// The default SNI-hiding fragment (patterniha-style: fragment the ClientHello
// so DPI can't read the SNI). Editable later in Advanced → Fragment.
const HIDE_SNI_FRAGMENT = 'tlshello,100-200,10-20';

$('#edSecurity').onchange = () => {
  const isStd = editOriginal && ['vless', 'vmess', 'trojan'].includes(editOriginal.protocol);
  $('#edRealityRow').hidden = !(isStd && $('#edSecurity').value === 'reality');
  updateSpoofLabels();
};
$('#edNetwork').onchange = () => updateSpoofLabels();
if ($('#edFinalMask')) $('#edFinalMask').oninput = updateHideSniNote;

/**
 * The Simple view's presets: cipherSuites' and finalmask's pickers in the
 * markup, beside their inputs — [field id, input, picker], each with the
 * table's field.
 */
function simplePresetPairs() {
  const F = sfTable();
  return [['cipherSuites', '#edCipherSuites', '#edCipherSuitesPreset'], ['finalMask', '#edFinalMask', '#edFinalMaskPreset']]
    .map(([id, input, pick]) => ({ fld: F && F.FIELDS.find((f) => f.id === id), inp: $(input), sel: $(pick) }))
    .filter((p) => p.fld && (p.fld.presets || []).length && p.inp && p.sel);
}

/**
 * Filled once from the table (presetPicker, as the Pro view's): a pick writes
 * the input as typing would — its own input handlers run (the Hide-SNI note)
 * — and typing says which preset it holds. fillEditForm says it again for a
 * record's values (syncSimplePresets).
 */
function wireSimplePresets() {
  for (const { fld, inp, sel } of simplePresetPairs()) {
    const pre = presetPicker(fld, sel, (v) => { inp.value = v; inp.dispatchEvent(new Event('input')); }, () => inp.value);
    inp.addEventListener('input', () => pre.sync());
  }
}
function syncSimplePresets() {
  for (const { fld, inp, sel } of simplePresetPairs()) sel.value = sfTable().presetOf(fld, inp.value);
}
wireSimplePresets();
// Hide-SNI toggle drives the (advanced) Fragment field with a sensible default.
if ($('#edHideSni')) $('#edHideSni').onchange = () => {
  const frag = $('#edFragment');
  if ($('#edHideSni').checked) { if (!frag.value.trim()) frag.value = HIDE_SNI_FRAGMENT; }
  else frag.value = '';
};

function closeEdit() {
  $('#editModal').hidden = true;
  state.editingId = null; editOriginal = null; editClearPin = false;
  editNew = false; editDraft = null; editBad = null;
}

// The pin goes when the form is saved; until then the row just disappears.
$('#edCertPinClear').onclick = () => { editClearPin = true; show('#edCertPinRow', false); };
for (const b of document.querySelectorAll('#edView [data-edit-view]')) b.onclick = () => setEditView(b.dataset.editView);
if ($('#btnManualOpen')) $('#btnManualOpen').onclick = openNewServer;
$('#editClose').onclick = closeEdit;
$('#editCancel').onclick = closeEdit;
$('#editModal').onclick = (e) => { if (e.target === $('#editModal')) closeEdit(); };
if ($('#edNoise')) $('#edNoise').onchange = syncNoiseCustom;
for (const b of document.querySelectorAll('#edMasqueHttp [data-masque-http]')) b.onclick = () => setMasqueHttpForm(b.dataset.masqueHttp);

/**
 * What a save sends: every field of the form, read back from the inputs that
 * fillEditForm() filled. `orig` is the record being edited.
 */
function collectEditFields(orig, clearPin) {
  const proto = orig.protocol;
  const fields = {
    name: $('#edName').value,
    address: $('#edAddress').value,
    port: $('#edPort').value,
    fragment: $('#edFragment').value.trim(),  // '' clears it
    noise: readNoiseField(),                  // '' clears it
    engine: $('#edEngine') ? $('#edEngine').value : 'xray'
  };
  const cred = $('#edCred').value.trim();
  if (proto === 'vless' || proto === 'vmess') { if (cred) fields.uuid = cred; }
  else if (['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls'].includes(proto)) { if (cred) fields.password = cred; }
  else if (proto === 'wireguard') { if (cred) fields.privateKey = cred; }

  if (['vless', 'vmess', 'trojan'].includes(proto)) {
    fields.network = $('#edNetwork').value;
    fields.security = $('#edSecurity').value;
    fields.sni = $('#edSni').value.trim();
    fields.host = $('#edHost').value.trim();
    const p = $('#edPath').value.trim();
    fields.path = p; fields.serviceName = p;
    fields.fp = $('#edFp').value.trim() || 'chrome';
    fields.pbk = $('#edPbk').value.trim();
    fields.sid = $('#edSid').value.trim();
    fields.allowInsecure = $('#edInsecure').checked;
    if (clearPin) fields.clearCertPin = true;
    // patterniha custom-TLS: cipherSuites + finalMask ('' clears them)
    fields.cipherSuites = $('#edCipherSuites') ? $('#edCipherSuites').value.trim() : '';
    fields.finalMask = $('#edFinalMask') ? $('#edFinalMask').value.trim() : '';
    // preserve alpn from original (no field for it)
    const shown = readServerFields(orig);
    if (shown.alpn) fields.alpn = shown.alpn;
    // newer TLS / REALITY knobs ('' clears them)
    fields.ech = $('#edEch').value.trim();
    fields.pcs = $('#edPcs').value.trim();
    fields.vcn = $('#edVcn').value.trim();
    fields.pqv = $('#edPqv').value.trim();
  } else if (proto === 'hysteria2') {
    fields.sni = $('#edSni').value.trim();
    fields.allowInsecure = $('#edInsecure').checked;
    if (clearPin) fields.clearCertPin = true;
    fields.ech = $('#edEch').value.trim();
    fields.pcs = $('#edPcs').value.trim();
    fields.vcn = $('#edVcn').value.trim();
    fields.obfsPassword = $('#edHy2Obfs').value.trim();
    fields.mport = $('#edHy2Ports').value.trim();
  } else if (['tuic', 'anytls'].includes(proto)) {
    // TLS's basics; TUIC's uuid and knobs (and AnyTLS's fingerprint) are table
    // fields under the form (renderSimpleExtras), already in the draft
    fields.sni = $('#edSni').value.trim();
    fields.allowInsecure = $('#edInsecure').checked;
    fields.ech = $('#edEch').value.trim();
    fields.pcs = $('#edPcs').value.trim();
    fields.vcn = $('#edVcn').value.trim();
  } else if (proto === 'wireguard') {
    fields.publicKey = $('#edWgPub').value.trim();
    // `address` above is the ENDPOINT host (#edAddress); the interface address
    // is its own key. Sending both under `address` is what overwrote the
    // endpoint with "10.66.10.42/32" and stopped the core from starting.
    fields.localAddress = $('#edWgAddr').value.trim();
    fields.dns = $('#edWgDns').value.trim();
    fields.presharedKey = $('#edWgPsk').value.trim();
    fields.mtu = $('#edWgMtu').value;
    fields.reserved = $('#edWgReserved').value.trim();
    fields.allowedIPs = $('#edWgAllowed').value.trim();
  } else if (proto === 'socks' || proto === 'http') {
    fields.username = $('#edProxyUser').value.trim();
    fields.password = $('#edProxyPass').value.trim();
  } else if (proto === 'masque') {
    fields.sni = $('#edSni').value.trim();
    const http = $('#edMasqueHttp').dataset.value;
    if (http) fields.masqueHttp = http;
    // a WARP account takes no user and password: the form shows neither for one
    if (!$('#edMasqueCred').hidden) {
      fields.masqueUser = $('#edMasqueUser').value.trim();
      fields.masquePass = $('#edMasquePass').value.trim();
    }
  }

  return fields;
}

/**
 * Is server `id` part of the connection that is up right now — the server
 * itself, a member of the live chain, or a target of the live pool or advanced
 * plan (resolved the way the main process builds them)? A save only writes the
 * store: the running tunnel keeps the record it was built from until a
 * reconnect, so an edit of a live server is not live yet.
 */
function serverInLivePlan(id) {
  const live = state.activeServerId;
  if (!id || !live || !state.connected) return false;
  if (live === id) return true;
  // a group (v1.27) dials each of its members: an edit of one is an edit of the group
  const groupHas = (gid) => (state.groups || []).some(g => g && g.id === gid && (g.members || []).some(m => m && m.id === id));
  if (groupHas(live)) return true;
  const chainHas = (cid) => {
    const c = (state.chains || []).find(x => x.id === cid);
    return !!(c && (c.members || []).some(m => m === id || groupHas(m)));
  };
  const targetHas = (tg) => tg === id || groupHas(tg)
    || (tg === 'chain' && (state.chain || []).includes(id))
    || (String(tg).startsWith('chain:') && chainHas(String(tg).slice(6)));
  if (live === '__chain__') return (state.chain || []).includes(id);
  // the pool runs the entries that are enabled AND have a port (as main builds it)
  if (live === '__pool__') return (state.pool || []).some(e => e && e.enabled && e.socksPort && targetHas(e.target));
  if (live === '__advanced__' || String(live).startsWith('__advanced__:')) {
    const s = state.settings || {};
    const first = (state.servers || [])[0];
    if (Array.isArray(state.profiles)) {
      // the routing profile that is up: its targets, its rules' vias and its base all dial
      const p = profileOfSel(live);
      if (!p) return false;
      const refs = [...p.rules.map(r => r && r.target), p.def || (first && first.id) || 'direct',
        ...p.rules.map(r => r && r.via), p.defVia, p.base];
      return refs.filter(v => v && v !== 'inherit' && v !== 'none').some(targetHas);
    }
    const def = s.routeDefault || (first && first.id) || 'direct';
    return [...(s.routeRules || []).map(r => r && r.target), def].some(targetHas);
  }
  return chainHas(live);
}

/* ---------- the full editor: Simple and Pro over one draft (serverFields.js) ---------- */
// docs/superpowers/specs/2026-10-12-server-editor-design.md. The Simple view is
// the form above, with what it lacked (flow, VLESS Encryption, the VMess cipher,
// the Shadowsocks method) drawn from the table into #edSimpleExtra; the Pro view
// is the whole table, in five tabs, drawn into #edPro. Both read and write ONE
// draft — field id → what the form holds — so switching never loses a value,
// and a save sends all of it (parser.applyServerEdits keeps what did not change).

let editDraft = null;       // field id → text, or a boolean for a switch
let editView = 'simple';    // 'simple' | 'pro' — the last one used, remembered
let editTab = 'protocol';   // the Pro view's open tab
let editNew = false;        // a server made from scratch: Pro, Basics first
let editBad = null;         // { id, tab } of the field a save refused, marked until it changes
const EDIT_VIEW_KEY = 'irnf.editView';
const PROTO_NAMES = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'Shadowsocks', hysteria2: 'Hysteria2', tuic: 'TUIC', anytls: 'AnyTLS', masque: 'MASQUE', wireguard: 'WireGuard', socks: 'SOCKS5', http: 'HTTP' };
/** The picker's «new» tag (the sample's): protocols this release added. */
const NEW_PROTOCOLS = ['masque', 'tuic', 'anytls'];
/** The fields of a WARP account (MASQUE): all three or none. */
const WARP_FIELDS = ['warpPrivateKey', 'warpPublicKey', 'warpAddress'];

/** append(), leaving out what is not there: DOM append() writes null as the text "null". */
function appendSome(node, ...kids) { node.append(...kids.filter((k) => k != null && k !== false)); return node; }

/** The field table (serverFields.js, loaded before this file). */
function sfTable() { return window.ServerFields; }

/** The view the editor opens in: the one used last. */
function savedEditView() {
  try { return localStorage.getItem(EDIT_VIEW_KEY) === 'pro' ? 'pro' : 'simple'; } catch { return 'simple'; }
}

/** A small element: `props` as attributes (`text` → textContent), `kids` appended. */
function edNode(tag, props, kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(kids || [])) if (c != null) appendSome(n, c);
  return n;
}

/** A record's values in the table's terms — what parser.editFields says, read here. */
function draftOf(s) {
  const F = sfTable();
  const f = readServerFields(s);
  const p = s.protocol;
  const d = {
    protocol: p, name: f.name || '', address: f.address || '', port: f.port != null ? String(f.port) : '',
    engine: f.engine || 'xray', fragment: f.fragment || '', noise: f.noise || '',
    cipherSuites: f.cipherSuites || '', finalMask: f.finalMask || '',
    network: f.network || 'tcp', security: ['hysteria2', 'masque', 'tuic', 'anytls'].includes(p) ? 'tls' : (f.security || 'none'),
    // MASQUE writes the fingerprint where the form says one (parser.applyServerEdits): none stays none
    sni: f.sni || '', host: f.host || '', path: f.path || '', fp: f.fp || (p === 'masque' ? '' : 'chrome'), pbk: f.pbk || '', sid: f.sid || '',
    alpn: f.alpn || '', allowInsecure: !!f.allowInsecure, ech: f.ech || '', echOutbound: f.echOutbound || '', pcs: f.pcs || '', vcn: f.vcn || '', pqv: f.pqv || ''
  };
  if (p === 'vless' || p === 'vmess') d.uuid = f.cred || '';
  if (['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls'].includes(p)) d.password = f.cred || '';
  if (p === 'tuic') d.uuid = f.tuicUuid || '';
  if (p === 'hysteria2') Object.assign(d, { obfsPassword: f.hy2Obfs || '', mport: f.hy2Ports || '' });
  if (p === 'wireguard') {
    Object.assign(d, {
      privateKey: f.cred || '', publicKey: f.wgPub || '', localAddress: f.wgAddr || '', presharedKey: f.wgPsk || '',
      mtu: f.wgMtu != null ? String(f.wgMtu) : '', reserved: f.wgReserved || '', allowedIPs: f.wgAllowed || '', dns: f.wgDns || ''
    });
  }
  if (p === 'socks' || p === 'http') Object.assign(d, { username: f.pxUser || '', password: f.pxPass || '' });
  Object.assign(d, F.specialsOf(s));
  const ctx = F.contextOf(s);
  for (const fld of F.PATH_FIELDS) if (F.fieldApplies(fld, ctx)) d[fld.id] = F.toForm(fld, F.getPath(s, fld.path));
  return d;
}

/** A new server's draft: the protocol's defaults, and what the form had in common with another protocol. */
function newDraft(protocol, keep) {
  const F = sfTable();
  const d = {
    protocol, name: '', address: '', port: '443', engine: 'xray', fragment: '', noise: '', cipherSuites: '', finalMask: '',
    network: 'tcp', security: protocol === 'hysteria2' ? 'tls' : 'none', sni: '', host: '', path: '', fp: 'chrome', pbk: '', sid: '',
    alpn: '', allowInsecure: false, ech: '', echOutbound: '', pcs: '', vcn: '', pqv: '', uuid: '', password: '', username: '',
    flow: '', encryption: 'none', vmessSecurity: 'auto', alterId: '0', method: F.SS_METHODS[0], uot: protocol === 'shadowsocks',
    plugin: '', headerType: 'none', grpcMode: 'gun', xhttpMode: 'auto', kcpHeader: 'none', kcpSeed: '', spx: '',
    privateKey: '', publicKey: '', localAddress: '', presharedKey: '', allowedIPs: '0.0.0.0/0, ::/0', reserved: '', mtu: '1420', dns: '',
    obfsPassword: '', mport: '', hopInterval: '', up: '', down: '', mux: ''
  };
  if (protocol === 'wireguard') d.port = '51820';
  if (protocol === 'socks') d.port = '1080';
  if (protocol === 'http') d.port = '8080';
  // MASQUE: over TLS always, HTTP/3 until told otherwise, the core's own fingerprint; a WARP account is added in its card
  if (protocol === 'masque') Object.assign(d, { network: 'masque', security: 'tls', fp: '', masqueHttp: 'h3' });
  // TUIC (QUIC) and AnyTLS: over TLS always, on sing-box alone; TUIC's knobs at sing-box's defaults
  if (protocol === 'tuic') Object.assign(d, { network: 'udp', security: 'tls', engine: 'sing-box', tuicCongestion: '', tuicUdpRelay: '', tuicZeroRtt: false, tuicHeartbeat: '', tuicDisableSni: false });
  if (protocol === 'anytls') Object.assign(d, { security: 'tls', engine: 'sing-box' });
  if (keep) for (const k of ['name', 'address']) if (keep[k]) d[k] = keep[k];
  return d;
}

/** The draft's protocol / transport / security, in the table's terms. */
function draftCtx() {
  const d = editDraft || {};
  const tlsOnly = ['hysteria2', 'masque', 'tuic', 'anytls'].includes(d.protocol);
  return { protocol: d.protocol, network: d.network || 'tcp', security: tlsOnly ? 'tls' : (d.security || 'none') };
}

/** MASQUE: does the draft hold a WARP account? The card's switch once touched, else whether one of its fields is filled. */
function masqueWarpOn(d) {
  if (!d) return false;
  if (d._warpOn != null) return !!d._warpOn;
  return WARP_FIELDS.some((k) => String(d[k] == null ? '' : d[k]).trim() !== '');
}

/**
 * Is this field part of the form right now? The table says, and TCP's Host and
 * path only with its HTTP header. MASQUE: the anti-DPI field of its HTTP
 * version only (a fragment over HTTP/2, noise over HTTP/3); a WARP account's
 * fields while its card is on — and then no user or password, and the host,
 * path and headers only when they hold something (WARP's own are the default).
 */
function fieldShown(fld) {
  const F = sfTable();
  const ctx = draftCtx();
  if (!F.fieldApplies(fld, ctx)) return false;
  // a field of an extension not installed (modules.js): not drawn — its value stays in the draft and is
  // saved as it was. (The editor also runs without the page's state, in its tests: nothing hidden then.)
  if (fld.module && typeof state === 'object' && (state.modsOff || {})[fld.module]) return false;
  if ((fld.id === 'host' || fld.id === 'path') && ctx.network === 'tcp') return editDraft.headerType === 'http';
  // sing-box has no noise dialer; AnyTLS's fragment is its own ClientHello split, TUIC (QUIC) has none (parser.checkSingboxOnly)
  if (['tuic', 'anytls'].includes(ctx.protocol) && (fld.id === 'noise' || (fld.id === 'fragment' && ctx.protocol === 'tuic'))) return false;
  if (ctx.protocol === 'masque') {
    const h2 = editDraft.masqueHttp === 'h2';
    if (fld.id === 'fragment') return h2;
    if (fld.id === 'noise') return !h2;
    const warp = masqueWarpOn(editDraft);
    if (WARP_FIELDS.includes(fld.id)) return warp;
    if (fld.id === 'masqueUser' || fld.id === 'masquePass') return !warp;
    if (['masqueHost', 'masquePath', 'masqueHeaders'].includes(fld.id)) return !warp || String(editDraft[fld.id] || '').trim() !== '';
  }
  return true;
}

/** A field's label: by protocol or transport where it reads differently (a Hysteria2 password, gRPC's Host). */
function fieldLabel(fld) {
  const ctx = draftCtx();
  for (const k of [`sf.${fld.id}.${ctx.protocol}`, `sf.${fld.id}.${ctx.network}`, `sf.${fld.id}`]) {
    const v = t(k);
    if (v !== k) return v;
  }
  return fld.id;
}

/** An option's label: its own key where it has one (`_` = the empty one), else the value itself. */
function optionLabel(fld, o) {
  if (!fld.optionLabels || (fld.optionLabels !== 'all' && o)) return o;
  const k = `sfo.${fld.id}.${o || '_'}`;
  const v = t(k);
  return v === k ? (o || '—') : v;
}

/**
 * A field's hint: by context first where it reads differently — a MASQUE
 * server's with a WARP account (`sf.<id>.hint.warp`), over its HTTP version
 * (`.h3` / `.h2`), any MASQUE one (`.masque`), another protocol's own
 * (`sf.<id>.hint.<protocol>`: TUIC's and AnyTLS's pin, core and insecure) —
 * then the table's own.
 */
function fieldHint(fld) {
  const ctx = draftCtx();
  const keys = [];
  if (ctx.protocol === 'masque') {
    if (masqueWarpOn(editDraft)) keys.push(`sf.${fld.id}.hint.warp`);
    keys.push(`sf.${fld.id}.hint.${editDraft.masqueHttp === 'h2' ? 'h2' : 'h3'}`, `sf.${fld.id}.hint.masque`);
  } else if (ctx.protocol) keys.push(`sf.${fld.id}.hint.${ctx.protocol}`);
  if (fld.hint) keys.push(`sf.${fld.id}.hint`);
  for (const k of keys) {
    const v = t(k);
    if (v !== k) return v;
  }
  return '';
}

/** A group's heading: by protocol where it reads differently (MASQUE's finalmask is no patterniha's). */
function groupLabel(group) {
  const k = `sfg.${group}.${draftCtx().protocol}`;
  const v = t(k);
  return v !== k ? v : t('sfg.' + group);
}

/** The draft changed: what it shows may have too (a new transport, a protocol, MASQUE's HTTP version or WARP card). */
function draftChanged(id) {
  if (editBad && editBad.id === id) editBad = null;
  if (['protocol', 'network', 'security', 'headerType', 'masqueHttp', 'warp'].includes(id)) {
    if (editView === 'pro') renderEditPro(); else renderSimpleExtras();
  }
  if (id === 'protocol' || id === 'network' || id === 'security' || id === 'address') renderEditTabs();
}

/** The label row of a field: its name, its technical key, and the "this device only" tag. */
function fieldHead(fld, forId) {
  return edNode('label', { class: 'field-label', for: forId }, [
    edNode('span', { text: fieldLabel(fld) }), ' ',
    edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key }),
    fld.local ? edNode('span', { class: 'ed-local', title: t('edit.localTip'), text: t('edit.local') }) : null
  ]);
}

/** VLESS Encryption read back: the auth, its mode, 0-RTT or 1-RTT — or why it is not one. */
function encryptionChips(box, v) {
  const r = sfTable().readEncryption(v);
  box.textContent = '';
  if (!r) return;
  if (r.bad) { appendSome(box, edNode('span', { class: 'bad', text: '✗ ' + t(r.bad) })); return; }
  const pq = r.auth === 'ML-KEM-768';
  appendSome(box, 
    edNode('span', { class: pq ? 'pq' : '' }, [t('edit.enc.auth').replace('{v}', ''), edNode('bdi', { text: r.auth + (pq ? ' — ' + t('edit.enc.pq') : '') })]),
    edNode('span', {}, [t('edit.enc.mode').replace('{v}', ''), edNode('bdi', { text: r.mode })]),
    edNode('span', {}, [edNode('bdi', { text: r.rtt === '0rtt' ? '0-RTT' : '1-RTT' })]),
    r.padded ? edNode('span', { text: t('edit.enc.padding') }) : null
  );
}

/**
 * What Xray-PattN reads of a dialMode (serverFields.readDialMode → src/renderer/dialMode.js), under
 * the field as it is typed: its OOB bytes, its TTLs, the Decoy222 name — or, in red, why the core
 * would refuse it. A Decoy222 also says what this host makes of it (src/main/dialModeGate.js refuses
 * the same at the connect, the record is kept for the router): macOS runs embed only; Windows needs
 * Xray-PattN 26.12.20 and, as administrator, loads its WinDivert driver unless transmitfile; md5
 * there needs that driver. And the grammar: 26.12.15's words (written anew for 26.12.20 at the
 * connect) or get / post / embed (26.12.20 and newer only).
 */
function dialModeChips(box, v) {
  const r = sfTable().readDialMode(v);
  box.textContent = '';
  if (!r) return;
  if (r.bad) { appendSome(box, edNode('span', { class: 'bad', text: '✗ ' + t(r.bad) })); return; }
  const writes = (list) => String(Math.max(0, ...list.map((o) => o.steps.length)));
  if (r.oob.length) appendSome(box, edNode('span', { text: t('edit.dm.oob').replace('{n}', writes(r.oob)) }));
  if (r.ttl.length) appendSome(box, edNode('span', { text: t('edit.dm.ttl').replace('{n}', writes(r.ttl)) }));
  if (!r.decoy) return;
  const d = r.decoy;
  appendSome(box, edNode('span', { class: 'pq', dir: 'auto', text: t('edit.dm.decoy').replace('{name}', d.name || 'hex') }));
  if (d.grammar === 'old') appendSome(box, edNode('span', { text: t('edit.dm.oldWords') }));
  if (d.cut) appendSome(box, edNode('span', { text: t('edit.dm.cutSince').replace('{cut}', d.cut) }));
  // dialMode.js NEW_ONLY: no form before Xray-PattN 26.12.20
  if (['get', 'post', 'embed'].includes(d.method)) appendSome(box, edNode('span', { text: t('edit.dm.needsNew') }));
  const plat = typeof state === 'object' && state ? state.platform : '';
  if (plat === 'darwin' && d.method !== 'embed') appendSome(box, edNode('span', { class: 'bad', text: t('edit.dm.macEmbed') }));
  else if (plat === 'win32' && d.drop === 'md5' && d.transmitFile) appendSome(box, edNode('span', { class: 'bad', text: t('edit.dm.winMd5') }));
  else if (plat === 'win32') appendSome(box, edNode('span', { text: t(d.transmitFile ? 'edit.dm.winTransmit' : 'edit.dm.winDivert') }));
  else if (plat && plat !== 'linux' && plat !== 'win32' && plat !== 'darwin' && d.method !== 'embed') appendSome(box, edNode('span', { class: 'bad', text: t('edit.dm.macEmbed') }));
}

/** A random v4 UUID — getRandomValues, which a router's plain-http page still has. */
function newUuid() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A field's presets (the table's `presets`: PattNG's finalmask and
 * cipherSuites values) as a small picker beside its control. A pick hands
 * `fill` the preset's value — the field stays free to edit — and the picker
 * shows the preset the control's text (`current()`) equals
 * (serverFields.presetOf: JSON by its canonical form, cipherSuites by its
 * names), its placeholder for a value of one's own; `sync()` says it again
 * after a keystroke. Shared by the Pro view (fieldNode) and the Simple view's
 * two pickers (wireSimplePresets).
 */
function presetPicker(fld, sel, fill, current) {
  const F = sfTable();
  const pick = sel || edNode('select', { class: 'select ed-preset', 'aria-label': t('sf.presets') });
  // the placeholder (the Simple view's markup has its own, an <option data-i18n>) and one option per preset
  if (!sel) appendSome(pick, edNode('option', { value: '', text: t('sf.presets') }));
  for (const p of fld.presets) appendSome(pick, edNode('option', { value: p.name, text: p.name }));
  const sync = () => { pick.value = F.presetOf(fld, current()); };
  pick.onchange = () => {
    const p = fld.presets.find((x) => x.name === pick.value);
    if (p) fill(p.value);
    sync();   // the placeholder picked over a preset's value names that preset again
  };
  sync();
  return { sel: pick, sync };
}

/** One field of the draft, as the form shows it; every input writes straight back to the draft. */
function fieldNode(fld) {
  // dialMode is chosen part by part, in a card of its own (dialModeCard.js)
  if (fld.id === 'dialMode') return dialModeCard(fld);
  const d = editDraft;
  const id = 'edf-' + fld.id;
  const bad = editBad && editBad.id === fld.id;
  const wrap = edNode('div', { class: 'ed-f' + (fld.span === 2 || ['seg', 'chips', 'json', 'encryption', 'network', 'security'].includes(fld.kind) ? ' span2' : '') + (bad ? ' is-bad' : ''), 'data-field': fld.id });
  const put = (v) => { d[fld.id] = v; draftChanged(fld.id); };
  const hintText = fieldHint(fld);
  const hint = hintText ? edNode('p', { class: 'hint', text: hintText }) : null;
  const val = d[fld.id] == null ? '' : d[fld.id];
  const isMasque = draftCtx().protocol === 'masque';
  const text = (kind) => {
    const inp = edNode('input', { class: 'input', id, dir: 'ltr', placeholder: fld.placeholder || null, inputmode: kind === 'number' ? 'numeric' : null, spellcheck: 'false' });
    inp.value = String(val);
    inp.oninput = () => { d[fld.id] = inp.value; if (editBad && editBad.id === fld.id) { editBad = null; wrap.classList.remove('is-bad'); renderEditTabs(); } };
    inp.onchange = () => put(inp.value);
    return inp;
  };
  const seg = (options, label) => {
    const box = edNode('div', { class: 'seg ed-seg-wide', role: 'radiogroup', 'aria-label': fieldLabel(fld) });
    for (const o of options) {
      const b = edNode('button', { type: 'button', class: 'seg-btn' + (String(val) === o ? ' active' : ''), role: 'radio', 'aria-checked': String(String(val) === o), dir: 'ltr', text: label ? label(o) : o });
      b.onclick = () => put(o);
      appendSome(box, b);
    }
    return box;
  };
  switch (fld.kind) {
    case 'switch': {
      const inp = edNode('input', { type: 'checkbox', id });
      inp.checked = !!val;
      inp.onchange = () => put(inp.checked);
      appendSome(wrap, edNode('label', { class: 'ed-switch', for: id }, [
        edNode('span', { class: 'switch-title' }, [edNode('span', { text: fieldLabel(fld) }), edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key }),
          fld.local ? edNode('span', { class: 'ed-local', title: t('edit.localTip'), text: t('edit.local') }) : null]),
        edNode('span', { class: 'switch' }, [inp, edNode('span', { class: 'slider' })])
      ]), hint);
      if (fld.id === 'allowInsecure' && editOriginal && editOriginal.certPin && !editClearPin) {
        const pin = edNode('p', { class: 'hint', dir: 'ltr' }, [t('edit.certPinShown').replace('{pin}', editOriginal.certPin.slice(0, 6) + '…' + editOriginal.certPin.slice(-4)) + ' ']);
        const clear = edNode('button', { type: 'button', class: 'btn ghost tiny', text: t('edit.certPinClear') });
        clear.onclick = () => { editClearPin = true; pin.remove(); show('#edCertPinRow', false); };
        appendSome(pin, clear);
        appendSome(wrap, pin);
      }
      return wrap;
    }
    case 'select': {
      const sel = edNode('select', { class: 'select', id });
      let opts = [...fld.options];
      let cur = String(val);
      // MASQUE runs on Xray or Xray-PattN only (sing-box has none); its fingerprint may be none at all — the core's own
      if (isMasque && fld.id === 'engine') { opts = opts.filter((o) => o !== 'sing-box'); if (cur === 'sing-box') cur = 'xray'; }
      // TUIC and AnyTLS on sing-box alone (no Xray core has them): the one choice there is
      if (['tuic', 'anytls'].includes(draftCtx().protocol) && fld.id === 'engine') { opts = ['sing-box']; cur = 'sing-box'; }
      if (isMasque && fld.id === 'fp') opts.unshift('');
      // AnyTLS runs on sing-box, whose uTLS has no hellochrome_120 (one of the Xray cores' fingerprints)
      if (draftCtx().protocol === 'anytls' && fld.id === 'fp') opts = opts.filter((o) => o !== 'hellochrome_120');
      if (cur !== '' && !opts.includes(cur)) opts.push(cur);   // a value the list does not have stays as it is
      for (const o of opts) appendSome(sel, edNode('option', { value: o, text: fld.id === 'fp' && o === '' ? t('sfo.fp._') : optionLabel(fld, o) }));
      sel.value = cur;
      sel.onchange = () => put(sel.value);
      appendSome(wrap, fieldHead(fld, id), sel, hint);
      return wrap;
    }
    case 'json': {
      const ta = edNode('textarea', { class: 'textarea', id, dir: 'ltr', rows: fld.id === 'echOutbound' && String(val).trim() ? '8' : '3', spellcheck: 'false', placeholder: fld.placeholder || null });
      ta.value = String(val);
      // finalmask's presets (PattNG's) under the text: a pick writes its one line of JSON
      const pre = fld.presets && fld.presets.length ? presetPicker(fld, null, (v) => { ta.value = v; put(v); }, () => ta.value) : null;
      ta.oninput = () => { d[fld.id] = ta.value; if (pre) pre.sync(); };
      // the ECH outbound's Example: patterniha's fronted DoH query, and the ECH value it goes with
      let ex = null;
      if (fld.id === 'echOutbound') {
        ex = edNode('button', { type: 'button', class: 'btn ghost small ed-example', text: t('sf.echOutbound.example') });
        ex.onclick = () => {
          Object.assign(d, sfTable().echOutboundExample(d.ech));
          if (editView === 'pro') renderEditPro(); else renderSimpleExtras();
        };
      }
      // one cell for the two: the field is a three-row subgrid (label, control, hint)
      const under = ex || (pre && pre.sel);
      appendSome(wrap, fieldHead(fld, id), under ? edNode('div', { class: 'ed-json' }, [ta, under]) : ta, hint);
      return wrap;
    }
    case 'chips': {
      const on = String(val).split(/[,\s]+/).filter(Boolean);
      const box = edNode('div', { class: 'ed-chips', role: 'group', 'aria-label': fieldLabel(fld) });
      for (const o of fld.options) {
        const b = edNode('button', { type: 'button', class: 'ed-chip' + (on.includes(o) ? ' on' : ''), 'aria-pressed': String(on.includes(o)), dir: 'ltr', text: o });
        b.onclick = () => {
          const next = on.includes(o) ? on.filter((x) => x !== o) : fld.options.filter((x) => x === o || on.includes(x));
          put(next.join(','));
          if (editView === 'pro') renderEditPro(); else renderSimpleExtras();
        };
        appendSome(box, b);
      }
      appendSome(wrap, edNode('div', { class: 'field-label' }, [edNode('span', { text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]), box, hint);
      return wrap;
    }
    case 'seg':
      // MASQUE's HTTP version: the sample's two cards, each saying what it runs over (they carry the hint)
      if (fld.id === 'masqueHttp') {
        appendSome(wrap, edNode('div', { class: 'field-label' }, [edNode('span', { text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]),
          httpCards(String(val) === 'h2' ? 'h2' : 'h3', (o) => put(o)));
        return wrap;
      }
      appendSome(wrap, edNode('div', { class: 'field-label' }, [edNode('span', { text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]), seg(fld.options), hint);
      return wrap;
    case 'network':
      appendSome(wrap, edNode('div', { class: 'field-label' }, [edNode('span', { text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]),
        seg(sfTable().NETWORKS, (o) => t('sfo.network.' + o)));
      return wrap;
    case 'security':
      appendSome(wrap, edNode('div', { class: 'field-label' }, [edNode('span', { text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]),
        seg(sfTable().securitiesOf(draftCtx().protocol), (o) => t('sfo.security.' + o)));
      return wrap;
    case 'uuid': {
      const inp = text('text');
      const gen = edNode('button', { type: 'button', class: 'btn small', text: t('edit.genUuid') });
      gen.onclick = () => { inp.value = newUuid(); d[fld.id] = inp.value; };
      appendSome(wrap, fieldHead(fld, id), edNode('div', { class: 'ed-inline' }, [inp, gen]), hint);
      return wrap;
    }
    case 'encryption': {
      const isOn = d._encOn != null ? d._encOn : (String(val) !== '' && String(val) !== 'none');
      const sel = edNode('select', { class: 'select', id: id + '-mode' }, [
        edNode('option', { value: 'none', text: t('sfo.encMode.none') }), edNode('option', { value: 'mlkem', text: t('sfo.encMode.mlkem') })]);
      sel.value = isOn ? 'mlkem' : 'none';
      const ta = edNode('textarea', { class: 'textarea ed-mono', id, dir: 'ltr', rows: '2', spellcheck: 'false', placeholder: 'mlkem768x25519plus.native.0rtt.…' });
      ta.value = isOn && String(val) !== 'none' ? String(val) : '';
      const chips = edNode('div', { class: 'ed-enc-read', 'aria-live': 'polite' });
      encryptionChips(chips, ta.value);
      const body = edNode('div', { class: 'ed-enc-body', hidden: !isOn }, [
        edNode('label', { class: 'field-label', for: id }, [edNode('span', { text: t('sf.encryptionValue') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'mlkem768x25519plus.…' })]),
        ta, chips, hint]);
      sel.onchange = () => {
        d._encOn = sel.value === 'mlkem';
        body.hidden = !d._encOn;
        d.encryption = d._encOn ? ta.value.trim() : 'none';
      };
      ta.oninput = () => { d.encryption = ta.value.trim(); encryptionChips(chips, d.encryption); };
      appendSome(wrap, edNode('div', { class: 'ed-grid' }, [edNode('div', { class: 'ed-f' }, [fieldHead(fld, id + '-mode'), sel])]), body);
      return wrap;
    }
    default:
      if (fld.id === 'warpPrivateKey' || fld.id === 'warpPublicKey') {
        // a key is long: two lines of monospace, as in the sample
        const ta = edNode('textarea', { class: 'textarea ed-mono', id, dir: 'ltr', rows: '2', spellcheck: 'false', autocomplete: 'off' });
        ta.value = String(val);
        ta.oninput = () => { d[fld.id] = ta.value; if (editBad && editBad.id === fld.id) { editBad = null; wrap.classList.remove('is-bad'); renderEditTabs(); } };
        ta.onchange = () => put(ta.value);
        appendSome(wrap, fieldHead(fld, id), ta, hint);
        return wrap;
      }
      if (fld.presets && fld.presets.length) {
        // cipherSuites' presets (PattNG's) beside the input; typing says which one it holds
        const inp = text(fld.kind);
        const typed = inp.oninput;
        const pre = presetPicker(fld, null, (v) => { inp.value = v; typed(); put(v); }, () => inp.value);
        inp.oninput = () => { typed(); pre.sync(); };
        appendSome(wrap, fieldHead(fld, id), edNode('div', { class: 'ed-inline' }, [inp, pre.sel]), hint);
        return wrap;
      }
      appendSome(wrap, fieldHead(fld, id), text(fld.kind), hint);
      return wrap;
  }
}

/**
 * MASQUE's HTTP version as the sample's cards — HTTP/3 and HTTP/2, each with
 * what it runs over — and, in the + WARP dialog, a third: both (two servers).
 * `pick(id)` on a click.
 */
function httpCards(cur, pick, withBoth) {
  const opts = [['h3', 'HTTP/3', 'masque.h3Desc'], ['h2', 'HTTP/2', 'masque.h2Desc']];
  if (withBoth) opts.push(['both', t('warp.httpBoth'), 'warp.httpBothDesc']);
  const box = edNode('div', { class: 'ed-http' + (withBoth ? ' three' : ''), role: 'radiogroup' });
  for (const [id, name, desc] of opts) {
    const on = id === cur;
    const b = edNode('button', { type: 'button', class: 'ed-http-opt' + (on ? ' on' : ''), role: 'radio', 'aria-checked': String(on), 'data-http': id }, [
      id === 'both' ? edNode('span', { class: 'ui', text: name }) : edNode('span', {}, [edNode('bdi', { dir: 'ltr', text: name })]),
      edNode('small', { text: t(desc) })]);
    b.onclick = () => pick(id);
    appendSome(box, b);
  }
  return box;
}

/** A field MASQUE does not take, shown off with the reason why (the sample's disabled select). */
function offField(label, key, value, why) {
  return edNode('div', { class: 'ed-f' }, [
    edNode('div', { class: 'field-label' }, [edNode('span', { text: label }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: key })]),
    edNode('select', { class: 'select', disabled: true, 'aria-label': label }, [edNode('option', { text: value })]),
    edNode('p', { class: 'hint', text: why })]);
}

/**
 * What a MASQUE server's Pro view shows after a field, beyond the table: the
 * certificate note of a WARP account after vcn, Mux shown off after the core,
 * and the anti-DPI field its HTTP version does not take, off, beside the one it does.
 */
function fieldExtras(fld) {
  if (!editDraft || draftCtx().protocol !== 'masque') return [];
  const h2 = editDraft.masqueHttp === 'h2';
  const byId = (id) => sfTable().FIELDS.find((f) => f.id === id);
  if (fld.id === 'vcn' && masqueWarpOn(editDraft)) return [edNode('p', { class: 'hint span2 ed-gridnote', text: t('masque.certNoteWarp') })];
  if (fld.id === 'engine') return [offField(t('sf.mux'), 'mux', t('masque.muxNone'), t('masque.muxHint'))];
  if (fld.id === 'noise' && !h2) return [offField(fieldLabel(byId('fragment')), 'fragment', t('masque.off'), t('masque.fragmentOffH3'))];
  if (fld.id === 'fragment' && h2) return [offField(fieldLabel(byId('noise')), 'noise', t('masque.off'), t('masque.noiseOffH2'))];
  return [];
}

/**
 * A translated line with **bold** parts and {name} slots: a slot's text goes
 * in isolated left-to-right (an IP, a key, a path inside Persian), a node as it is.
 */
function richLine(text, slots) {
  const out = [];
  for (const part of String(text).split(/(\*\*[^*]+\*\*|\{\w+\})/)) {
    if (!part) continue;
    const b = /^\*\*([^*]+)\*\*$/.exec(part);
    const s = /^\{(\w+)\}$/.exec(part);
    if (b) out.push(edNode('b', { text: b[1] }));
    else if (s && slots && Object.prototype.hasOwnProperty.call(slots, s[1])) {
      const v = slots[s[1]];
      out.push(typeof v === 'string' ? edNode('bdi', { dir: 'ltr', text: v }) : v);
    } else out.push(part);
  }
  return out;
}

/** Fields in a grid, with a heading where a group starts (none inside a card that is its own heading); MASQUE's extras after their field. */
function fieldGrid(list, opts) {
  const heads = !(opts && opts.heads === false);
  const grid = edNode('div', { class: 'ed-grid' });
  let group = null;
  for (const fld of list) {
    if (heads && fld.group && fld.group !== group) {
      appendSome(grid, edNode('div', { class: 'ed-sub span2', text: groupLabel(fld.group) }));
    }
    group = fld.group || null;
    appendSome(grid, fieldNode(fld), ...fieldExtras(fld));
  }
  return grid;
}

/** The WARP account of a MASQUE server: the sample's card — its switch in the head, its three fields under it while on. */
function masqueWarpCard(list) {
  const on = masqueWarpOn(editDraft);
  const sw = edNode('input', { type: 'checkbox', id: 'edf-warp', 'aria-label': t('masque.warpTitle') });
  sw.checked = on;
  sw.onchange = () => setMasqueWarp(sw.checked);
  return edNode('div', { class: 'ed-card', 'data-field': 'warp' }, [
    edNode('div', { class: 'ed-card-head' }, [
      edNode('span', { class: 'warp-ico sm', 'aria-hidden': 'true', text: '☁' }),
      edNode('span', {}, [edNode('span', { class: 'ttl', text: t('masque.warpTitle') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'warp' }),
        edNode('br'), edNode('span', { class: 'sub', text: t('masque.warpOff') })]),
      edNode('label', { class: 'switch', title: 'WARP' }, [sw, edNode('span', { class: 'slider' })])
    ]),
    on && list.length ? fieldGrid(list, { heads: false }) : null
  ]);
}

/**
 * The WARP card's switch. On: its fields (as they were, when it was on before)
 * and no user or password — a WARP account takes none (parser.checkMasque);
 * off: its fields cleared, so the save writes no account. What one side clears
 * the other side's switch gives back.
 */
function setMasqueWarp(on) {
  const d = editDraft;
  const clear = on ? ['masqueUser', 'masquePass'] : WARP_FIELDS;
  const back = on ? WARP_FIELDS : ['masqueUser', 'masquePass'];
  d._stash = Object.assign({}, d._stash);
  for (const k of clear) {
    if (String(d[k] == null ? '' : d[k]) !== '') d._stash[k] = d[k];
    d[k] = '';
  }
  for (const k of back) {
    if (String(d[k] == null ? '' : d[k]) === '' && d._stash[k] != null) { d[k] = d._stash[k]; delete d._stash[k]; }
  }
  d._warpOn = !!on;
  draftChanged('warp');
}

/** MASQUE's Protocol tab, as the sample lays it out: the HTTP version, the WARP card, then a server of one's own's fields. */
function masqueProtocolPane(fields) {
  const warp = masqueWarpOn(editDraft);
  const own = fields.filter((f) => f.id !== 'masqueHttp' && !WARP_FIELDS.includes(f.id));
  const out = [fieldGrid(fields.filter((f) => f.id === 'masqueHttp')), masqueWarpCard(fields.filter((f) => WARP_FIELDS.includes(f.id)))];
  if (own.length) out.push(fieldGrid(own));
  if (warp && !own.some((f) => f.id === 'masqueHost' || f.id === 'masquePath')) {
    out.push(edNode('p', { class: 'hint' }, richLine(t('masque.warpAuto'), { host: 'cloudflareaccess.com', path: '/' })));
  }
  return out;
}

/** MASQUE has no transport of its own: the line its (disabled) Transport tab says. */
function masqueNoTransport() {
  return richLine(t('masque.noTransport'), { over: editDraft && editDraft.masqueHttp === 'h2' ? 'TCP (HTTP/2)' : 'QUIC (HTTP/3)' });
}

/** MASQUE's Security tab head: TLS, the only choice there is, said so. */
function masqueTlsOnly() {
  return edNode('div', { class: 'ed-f' }, [
    edNode('div', { class: 'field-label' }, [edNode('span', { text: t('sf.security') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'security' })]),
    edNode('div', { class: 'seg ed-seg-wide', role: 'radiogroup', 'aria-label': t('sf.security') }, [
      edNode('button', { type: 'button', class: 'seg-btn active', role: 'radio', 'aria-checked': 'true', dir: 'ltr', text: 'TLS' })]),
    edNode('p', { class: 'hint', text: t('masque.tlsOnly') })]);
}

/** The Pro view's tab bar: each tab with what is chosen in it underneath, a dot where a save found something wrong. */
function renderEditTabs() {
  const bar = $('#edTabs');
  if (!bar || !editDraft) return;
  const F = sfTable();
  const ctx = draftCtx();
  const d = editDraft;
  const isMasque = ctx.protocol === 'masque';
  const sub = {
    basics: editNew ? t('edit.tabNew') : (d.address || '—'),
    protocol: (PROTO_NAMES[ctx.protocol] || ctx.protocol) + (isMasque && masqueWarpOn(d) ? ' · WARP' : ''),
    transport: F.hasTransport(ctx.protocol) ? t('sfo.network.' + ctx.network) : '—',
    security: F.securitiesOf(ctx.protocol).length ? ctx.security : '—',
    advanced: 'engine · dpi'
  };
  bar.textContent = '';
  for (const tab of F.TABS) {
    const off = (tab === 'transport' && !F.hasTransport(ctx.protocol)) || (tab === 'security' && !F.securitiesOf(ctx.protocol).length);
    // MASQUE's Transport tab says why it is off, on hover (its transport is its HTTP version)
    const why = off && isMasque && tab === 'transport' ? masqueNoTransport().map((n) => (typeof n === 'string' ? n : n.textContent)).join('') : null;
    const b = edNode('button', {
      type: 'button', class: 'ed-tab' + (tab === editTab ? ' active' : ''), role: 'tab', 'aria-selected': String(tab === editTab),
      'aria-disabled': off ? 'true' : null, 'data-tab': tab, title: why
    }, [edNode('span', { class: 'ed-tab-name' }, [t('edit.tab.' + tab), editBad && editBad.tab === tab ? edNode('span', { class: 'ed-tab-bad', 'aria-hidden': 'true', text: '●' }) : null]),
      edNode('small', { dir: 'ltr', text: sub[tab] })]);
    b.onclick = () => { if (off) return; editTab = tab; renderEditPro(); };
    appendSome(bar, b);
  }
}

/** The Pro view: the open tab's fields, from the table. */
function renderEditPro() {
  const pane = $('#edProPane');
  if (!pane || !editDraft) return;
  const F = sfTable();
  const ctx = draftCtx();
  const name = PROTO_NAMES[ctx.protocol] || ctx.protocol;
  if ((editTab === 'transport' && !F.hasTransport(ctx.protocol)) || (editTab === 'security' && !F.securitiesOf(ctx.protocol).length)) editTab = 'protocol';
  renderEditTabs();
  pane.textContent = '';
  const fields = F.FIELDS.filter((f) => f.tab === editTab && f.kind !== 'protocol' && fieldShown(f));
  if (editTab === 'basics') {
    const picker = edNode('div', { class: 'ed-protos', role: 'radiogroup', 'aria-label': t('sf.protocol') });
    for (const p of F.PROTOCOLS) {
      const on = p === ctx.protocol;
      // MASQUE is the WARP extension's (modules.js): offered only with it — a server that is one stays one
      if (p === 'masque' && !on && typeof state === 'object' && (state.modsOff || {}).warp) continue;
      const fixed = !editNew && !on;
      // the name left-to-right in its own box, the «new» tag beside it, the line under it in the page's direction
      const b = edNode('button', { type: 'button', class: 'ed-proto' + (on ? ' on' : ''), role: 'radio', 'aria-checked': String(on), 'aria-disabled': fixed ? 'true' : null, 'data-proto': p },
        [edNode('span', { class: 'ed-proto-top' }, [edNode('bdi', { dir: 'ltr', text: PROTO_NAMES[p] || p }),
          NEW_PROTOCOLS.includes(p) ? edNode('span', { class: 'ed-new', text: t('edit.protoNew') }) : null]),
        edNode('small', { text: t('sfp.' + p) })]);
      b.onclick = () => {
        if (fixed || on) return;
        editDraft = newDraft(p, editDraft);
        draftChanged('protocol');
      };
      appendSome(picker, b);
    }
    appendSome(pane, edNode('div', { class: 'ed-f' }, [edNode('div', { class: 'field-label', text: t('sf.protocol') }), picker,
      edNode('p', { class: 'hint', text: t(editNew ? 'edit.protoPick' : 'edit.protoFixed') })]));
  }
  const isMasque = ctx.protocol === 'masque';
  if (editTab === 'transport' && !F.hasTransport(ctx.protocol)) {
    appendSome(pane, isMasque ? edNode('p', { class: 'ed-empty' }, [edNode('span', {}, masqueNoTransport())])
      : edNode('p', { class: 'ed-empty', text: t('edit.noTransport').replace('{proto}', name) }));
  } else if (editTab === 'security' && !F.securitiesOf(ctx.protocol).length) appendSome(pane, edNode('p', { class: 'ed-empty', text: t('edit.noSecurity').replace('{proto}', name) }));
  else if (isMasque && editTab === 'protocol') appendSome(pane, ...masqueProtocolPane(fields));
  else {
    if (isMasque && editTab === 'security') appendSome(pane, masqueTlsOnly());
    appendSome(pane, fieldGrid(fields));
  }
  if (editTab === 'security' && ctx.security === 'none' && F.securitiesOf(ctx.protocol).length) appendSome(pane, edNode('p', { class: 'ed-warn', text: t('edit.noTls') }));
  $('#edHeadProto').textContent = name;
}

/** The Simple view's additions: what the form above lacked, for this protocol. */
function renderSimpleExtras() {
  const box = $('#edSimpleExtra');
  if (!box || !editDraft) return;
  const F = sfTable();
  // TUIC's uuid (the form's credential is its password) and its knobs; AnyTLS's fingerprint (it has no transport row)
  const ids = { vless: ['flow', 'encryption'], vmess: ['vmessSecurity', 'alterId'], shadowsocks: ['method'],
    tuic: ['uuid', 'tuicCongestion', 'tuicUdpRelay', 'tuicZeroRtt'], anytls: ['fp'] }[draftCtx().protocol] || [];
  box.textContent = '';
  if (ids.length) appendSome(box, fieldGrid(ids.map((id) => F.FIELDS.find((f) => f.id === id))));
  box.hidden = !ids.length;
  // …and the dialMode card, under the form's own patterniha fields
  const dm = $('#edSimpleDial');
  const fld = F.FIELDS.find((f) => f.id === 'dialMode');
  if (!dm) return;
  dm.textContent = '';
  dm.hidden = !fieldShown(fld);
  if (!dm.hidden) appendSome(dm, dialModeCard(fld));
}

/** The Simple form's inputs, into the draft (the parser's names, as a save sends them). */
function absorbSimple() {
  if (!editDraft || !editOriginal) return;
  const f = collectEditFields(editOriginal, editClearPin);
  delete f.clearCertPin;
  Object.assign(editDraft, f);
}

/** The draft, into the Simple form's inputs. */
function fillSimple() {
  if (!editDraft || !editOriginal) return;
  const d = editDraft;
  const p = editOriginal.protocol;
  fillEditForm({
    name: d.name, address: d.address, port: d.port,
    cred: p === 'wireguard' ? d.privateKey : (p === 'vless' || p === 'vmess') ? d.uuid : d.password,
    network: d.network, security: d.security, sni: d.sni, host: d.host, path: d.path, fp: d.fp, pbk: d.pbk, sid: d.sid,
    fragment: d.fragment, noise: d.noise, cipherSuites: d.cipherSuites, finalMask: d.finalMask, engine: d.engine,
    allowInsecure: d.allowInsecure, ech: d.ech, pcs: d.pcs, vcn: d.vcn, pqv: d.pqv, hy2Obfs: d.obfsPassword, hy2Ports: d.mport,
    pxUser: d.username, pxPass: d.password, wgPub: d.publicKey, wgAddr: d.localAddress, wgPsk: d.presharedKey,
    wgMtu: d.mtu, wgReserved: d.reserved, wgAllowed: d.allowedIPs, wgDns: d.dns,
    masqueHttp: d.masqueHttp, masqueUser: d.masqueUser, masquePass: d.masquePass
  }, p);
  const isStd = ['vless', 'vmess', 'trojan'].includes(p);
  $('#edRealityRow').hidden = !(isStd && $('#edSecurity').value === 'reality');
  updateSpoofLabels();
  renderSimpleExtras();
  renderMasqueSimple();
}

/**
 * The Simple view's MASQUE account: a WARP account's summary — its two keys,
 * its addresses — or the user and password of a server of one's own. The WARP
 * keys themselves are edited in the Pro view.
 */
function renderMasqueSimple() {
  const d = editDraft;
  if (!d || d.protocol !== 'masque') return;
  const warp = masqueWarpOn(d);
  show('#edWarpCard', warp);
  show('#edMasqueCred', !warp);
  const box = $('#edWarpChips');
  box.textContent = '';
  if (warp) {
    const has = (k) => String(d[k] == null ? '' : d[k]).trim() !== '';
    appendSome(box, ...warpChips({ key: has('warpPrivateKey'), pub: has('warpPublicKey'), addrs: String(d.warpAddress || '').split(/[,\s]+/) }));
  }
}

/**
 * A WARP account read back as chips: its device key (P-256 when that is seen),
 * the endpoint's key, then each tunnel address without its /32 or /128 — with
 * its family named when `family` (the + WARP dialog's import).
 */
function warpChips(r, family) {
  const chips = [
    edNode('span', { class: r.key ? null : 'bad', text: t(!r.key ? 'warp.chipNoKey' : r.p256 ? 'warp.chipKeyP256' : 'warp.chipKey') }),
    edNode('span', { class: r.pub ? null : 'bad', text: t(r.pub ? 'warp.chipPub' : 'warp.chipNoPub') })
  ];
  for (const a of r.addrs || []) {
    const ip = String(a == null ? '' : a).trim().replace(/\/\d+$/, '');
    if (!ip) continue;
    // one left-to-right run, the family first: "IPv4 172.16.0.2" in Persian too
    chips.push(edNode('span', { class: 'info' }, [edNode('bdi', { dir: 'ltr', text: (family ? (ip.includes(':') ? 'IPv6 ' : 'IPv4 ') : '') + ip })]));
  }
  return chips;
}

/** The Simple view's last line: everything else is one click away, in the Pro view. */
function fillMoreInPro() {
  const more = $('#edMoreInPro');
  if (!more) return;
  const [a, b] = t(editDraft && editDraft.protocol === 'masque' ? 'edit.moreInPro.masque' : 'edit.moreInPro').split('{link}');
  const go = edNode('button', { type: 'button', class: 'ed-pro-link', text: t('edit.proLink') });
  go.onclick = () => setEditView('pro');
  more.textContent = '';
  appendSome(more, a || '', go, b || '');
}

/** Show the view the editor is in (`editView`). */
function showEditView() {
  const pro = editView === 'pro';
  show('#edSimple', !pro);
  show('#edPro', pro);
  for (const b of document.querySelectorAll('#edView [data-edit-view]')) {
    const on = b.dataset.editView === editView;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  }
  $('#edFootNote').textContent = pro ? t('edit.localNote') : '';
  if (pro && $('#edSimpleDial')) $('#edSimpleDial').textContent = '';   // one dialMode card at a time: its ids are the Pro view's now
  if (pro) renderEditPro(); else { fillSimple(); fillMoreInPro(); }
}

/** Switch views, the draft carried across; remembered for the next time. */
function setEditView(v) {
  if (!editDraft || (v !== 'simple' && v !== 'pro') || v === editView) return;
  if (editView === 'simple') absorbSimple();
  editView = v;
  if (!editNew) { try { localStorage.setItem(EDIT_VIEW_KEY, v); } catch { /* private mode */ } }
  showEditView();
}

/**
 * What a save cannot send, the first thing found: a field the table says is
 * wrong (a number, a range, JSON, the Encryption), an Encryption chosen but
 * empty, a new server's address, port or credential. { id, tab, why } or null.
 */
function draftProblem() {
  const F = sfTable();
  const d = editDraft;
  for (const fld of F.FIELDS) {
    if (!fieldShown(fld)) continue;
    const why = F.validate(fld, d[fld.id]);
    if (why) return { id: fld.id, tab: fld.tab, why };
  }
  if (draftCtx().protocol === 'vless' && d._encOn && !String(d.encryption || '').trim()) return { id: 'encryption', tab: 'protocol', why: 'edit.err.encKey' };
  // SNI spoof on: sing-box must be able to forge the hello — TLS over TCP, and a name (serverFields.sniSpoofRefusal);
  // said here rather than at the connect, which refuses the same by name (sniSpoof.sniSpoofError 'carry')
  const spoofFld = F.FIELDS.find((x) => x.id === 'sniSpoof');
  if (spoofFld && fieldShown(spoofFld)) {
    const r = F.sniSpoofRefusal(draftCtx(), d);
    if (r) return { id: r.id, tab: 'security', why: r.why };
  }
  // a Decoy222 dialMode: a TLS hello over TCP, dialled by its own socket (serverFields.dialModeRefusal) — the
  // connect refuses the same by name (src/main/dialModeGate.js); the sing-box switch counts only where it is shown
  const dmFld = F.FIELDS.find((x) => x.id === 'dialMode');
  if (dmFld && fieldShown(dmFld)) {
    const r = F.dialModeRefusal(draftCtx(), spoofFld && fieldShown(spoofFld) ? d : Object.assign({}, d, { sniSpoof: false }));
    if (r) return { id: r.id, tab: 'advanced', why: r.why };
  }
  // a WARP account is all three of its fields or none (the card's switch is the "none")
  if (draftCtx().protocol === 'masque' && masqueWarpOn(d)) {
    for (const id of WARP_FIELDS) if (!String(d[id] == null ? '' : d[id]).trim()) return { id, tab: 'protocol', why: 'edit.err.required' };
  }
  if (editNew) {
    const need = ['address', 'port'].concat({ vless: ['uuid'], vmess: ['uuid'], trojan: ['password'], shadowsocks: ['password'], hysteria2: ['password'],
      tuic: ['uuid', 'password'], anytls: ['password'], wireguard: ['privateKey', 'publicKey'] }[d.protocol] || []);
    for (const id of need) {
      if (!String(d[id] == null ? '' : d[id]).trim()) return { id, tab: id === 'address' || id === 'port' ? 'basics' : 'protocol', why: 'edit.err.required' };
    }
  }
  return null;
}

/** Say what a save refused, and show it: the Pro view opens its tab. */
function showDraftProblem(p) {
  const fld = sfTable().FIELDS.find((f) => f.id === p.id);
  const label = fld ? fieldLabel(fld) : p.id;
  editBad = { id: p.id, tab: p.tab };
  const msg = p.why === 'edit.err.required' ? t(p.why).replace('{field}', label) : t('edit.err.in').replace('{field}', label).replace('{why}', t(p.why));
  if (editView === 'simple' && !(fld && fld.simple)) { editView = 'pro'; }
  if (editView === 'pro') { editTab = p.tab; showEditView(); } else renderSimpleExtras();
  toast(msg, 'err');
  const at = document.querySelector(`[data-field="${p.id}"]`);
  if (at && at.scrollIntoView) at.scrollIntoView({ block: 'center' });
}

/** The fields a save sends: the whole draft, in the parser's names. */
function draftFields() {
  const f = Object.assign({}, editDraft);
  // the form's own state (`_encOn`, MASQUE's `_warpOn` and what its switch put aside) is no field
  for (const k of Object.keys(f)) if (k[0] === '_') delete f[k];
  delete f.protocol;
  f.serviceName = f.path;   // gRPC's service name is the path field
  if (f.encryption === '' || f.encryption == null) f.encryption = 'none';
  return f;
}

/** Add a server by hand: the Pro view on its Basics tab, the protocol picker first. */
function openNewServer() {
  state.editingId = null;
  editOriginal = null;
  editNew = true;
  editClearPin = false;
  editBad = null;
  editDraft = newDraft('vless');
  editTab = 'basics';
  editView = 'pro';
  setEditKind(false);
  renderWarpAccount(null);
  $('#edTitle').textContent = t('edit.newTitle');
  show('#edView', false);
  showEditView();
  $('#editModal').hidden = false;
}

/** Save a server made from scratch (parser.createServer, in main or the router). */
async function saveNewServer() {
  const problem = draftProblem();
  if (problem) return showDraftProblem(problem);
  const fields = Object.assign(draftFields(), { protocol: editDraft.protocol });
  const res = await window.api.createServer(fields);
  if (!res || !res.ok) return toast((res && res.error) || 'error', 'err');
  state.servers = res.servers;
  renderServers(); renderPicker(); renderChains(); renderPool(); renderAdvanced();
  closeEdit();
  toast(t('t.serverCreated').replace('{name}', res.server.name), 'ok');
}

async function saveEdit() {
  if (editNew) return saveNewServer();
  const id = state.editingId;
  if (!id || !editOriginal) return;
  // a JSON server sends its mode and config, not the link form's fields
  const isJson = editOriginal.source === 'json';
  const proto = editOriginal.protocol;
  let fields;
  if (isJson) fields = collectJsonFields();
  else {
    // the whole draft — the Simple form's inputs taken in first when that is the view open
    if (editView === 'simple') absorbSimple();
    const problem = draftProblem();
    if (problem) return showDraftProblem(problem);
    fields = draftFields();
    if (editClearPin) fields.clearCertPin = true;
  }
  if (!fields) return;   // a JSON form has said why, under the editor

  // the link form's own checks; its inputs are hidden (and stale) for a JSON server
  if (!isJson) {
    // the endpoint field must hold the PUBLIC host — the interface address
    // pasted here is exactly how the record used to get corrupted
    if (proto === 'wireguard' && (!String(fields.address).trim() || String(fields.address).includes('/'))) return toast(t('t.wgBadEndpoint'), 'err');

    // finalmask goes to the core untouched, so catch bad JSON here rather than
    // letting xray refuse the whole config at connect time
    const fmText = String(fields.finalMask || '').trim();
    if (fmText) {
      try { JSON.parse(fmText); }
      catch { return toast(t('edit.finalMaskBad'), 'err'); }
    }
    // an ML-DSA-65 key is 1952 bytes as base64url (2603 characters); the parser
    // leaves anything else out, so say so rather than drop it in silence
    const pqvText = draftCtx().security === 'reality' ? String(fields.pqv || '').trim() : '';
    if (pqvText && !/^[A-Za-z0-9_\-+/]{2603}={0,2}$/.test(pqvText)) return toast(t('edit.pqvBad'), 'err');
  }

  const res = await window.api.updateServer(id, fields);
  if (res.ok) {
    state.servers = res.servers;
    // The service judges an edit against the plan it actually built and keeps
    // it pending ('servers') until a reconnect: the lasting banner from its
    // list, the toast from its verdict. A main that sends neither (older
    // builds) leaves the banner alone, and the renderer reads the plan itself.
    if (Array.isArray(res.pendingReconnect)) setPending(res.pendingReconnect);
    const live = typeof res.live === 'boolean' ? res.live : serverInLivePlan(id);
    renderServers(); renderPicker(); renderChains(); renderPool(); renderAdvanced();
    closeEdit();
    // The edit is in the store, not in the running tunnel: say so, with the
    // one click that applies it (the same leak-free rebuild as the Reconnect
    // button) — a Disconnect + Connect would go direct in between.
    if (live) toastAction(t('t.serverUpdatedLive'), t('btn.reconnect'), doReconnect);
    else toast(t('t.serverUpdated'), 'ok');
  } else if (isJson) {
    // refused (bad JSON, no proxy outbound left…): the reason stays under the editor and the form stays open
    showJsonError(res.error || '');
  } else {
    // the parser's own reason; one that starts with a field's name (MASQUE's
    // checks: "warpPrivateKey: not a P-256 private key") marks that field
    const why = String((res && res.error) || '');
    const m = /^(\w+)[:,\s]/.exec(why);
    const fld = m && ((sfTable() || {}).FIELDS || []).find((f) => f.id === m[1]);
    if (fld) {
      editBad = { id: fld.id, tab: fld.tab };
      if (editView === 'pro') { editTab = fld.tab; renderEditPro(); }
    }
    toast(why ? t('t.failed') + ' — ' + why : t('t.failed'), 'err');
  }
}
$('#editSave').onclick = saveEdit;
