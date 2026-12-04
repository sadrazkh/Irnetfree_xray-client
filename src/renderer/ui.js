'use strict';
/*
 * The renderer's small shared helpers, loaded right after i18n.js and before
 * every other script (plan 03 Part C step C1, UI-13). Moved here unchanged from
 * app.js: `$`, `$$`, `t`, the toast, the byte/speed/time formatters and
 * escapeHtml. They stay globals, so app.js and the scripts split out of it call
 * them as before; window.IRNF_UI (at the end) hands the same ones to the
 * modules that keep their own scope (connections.js, lanUsers.js, …).
 *
 * A classic script: what it declares at its top level is shared with every
 * later one, so no later non-IIFE script may declare `$` or `t` again (a
 * load-time SyntaxError, a dead window: D-027).
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const t = (k) => window.i18n.t(k);

/* ----------------------------- helpers ----------------------------- */
function toast(msg, kind = '', ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast'; }, ms);
}

/**
 * A toast that carries one button — for a message whose fix is a single click
 * ("not applied yet — Reconnect"). It stays up longer than a plain toast, the
 * button runs `run` and takes the toast away, and the next plain toast()
 * replaces it like any other. Hiding drops only `show`: the toast fades out
 * where it stood (and is click-through again) instead of jumping back to the
 * plain toast's position mid-fade.
 */
function toastAction(msg, label, run, kind = 'warn', ms = 12000) {
  const el = $('#toast');
  const hide = () => { el.className = 'toast has-action ' + kind; };
  el.textContent = '';
  const text = document.createElement('span');
  text.textContent = msg;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn small toast-action';
  btn.textContent = label;
  btn.onclick = () => { clearTimeout(toast._t); hide(); run(); };
  el.append(text, btn);
  el.className = 'toast show has-action ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(hide, ms);
}

function pingClass(ms) {
  if (ms < 0) return 'ping-bad';
  if (ms < 200) return 'ping-good';
  if (ms < 600) return 'ping-mid';
  return 'ping-bad';
}

function fmtBytes(n) {
  n = Number(n) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];   // PB: a WARP+ account's premium_data
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  // Bytes are whole; everything else keeps ONE decimal so the text width stays
  // stable as values cross B↔KB↔MB (prevents the traffic cards from resizing).
  return (i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + units[i];
}
function fmtSpeed(n) { return fmtBytes(n) + '/s'; }

/** Human duration from seconds (days / hours / minutes). */
function fmtDuration(sec) {
  sec = Math.max(0, sec);
  const d = Math.floor(sec / 86400);
  if (d >= 1) return d + ' ' + t('sub.days');
  const h = Math.floor(sec / 3600);
  if (h >= 1) return h + ' ' + t('sub.hours');
  return Math.floor(sec / 60) + ' ' + t('sub.mins');
}

/** Data-usage + expiry progress bars for a subscription (from Subscription-Userinfo). */
function subUsageHtml(sub) {
  const u = sub.usage;
  if (!u) return '';
  let html = '';
  const used = (u.upload || 0) + (u.download || 0);
  if (u.total && u.total > 0) {
    const pct = Math.min(100, Math.round(used / u.total * 100));
    const cls = pct >= 90 ? 'bad' : pct >= 70 ? 'mid' : 'good';
    html += `
      <div class="sub-usage">
        <div class="sub-usage-row"><span>${escapeHtml(t('sub.data'))}</span><span dir="ltr">${fmtBytes(used)} / ${fmtBytes(u.total)} · ${pct}%</span></div>
        <div class="usage-bar"><div class="usage-fill ${cls}" style="width:${pct}%"></div></div>
      </div>`;
  } else if (used > 0) {
    html += `<div class="sub-usage"><div class="sub-usage-row"><span>${escapeHtml(t('sub.data'))}</span><span dir="ltr">${fmtBytes(used)} · ${escapeHtml(t('sub.unlimited'))}</span></div></div>`;
  }
  if (u.expire && u.expire > 0) {
    const remSec = u.expire - Date.now() / 1000;
    const remDays = remSec / 86400;
    const expired = remSec <= 0;
    const pct = expired ? 0 : Math.min(100, Math.round(Math.min(remDays, 30) / 30 * 100));
    const cls = expired || remDays < 3 ? 'bad' : remDays < 7 ? 'mid' : 'good';
    const label = expired ? t('sub.expired') : `${fmtDuration(remSec)} ${t('sub.left')}`;
    html += `
      <div class="sub-usage">
        <div class="sub-usage-row"><span>${escapeHtml(t('sub.time'))}</span><span dir="ltr">${escapeHtml(label)}</span></div>
        <div class="usage-bar"><div class="usage-fill ${cls}" style="width:${pct}%"></div></div>
      </div>`;
  }
  return html;
}

function timeAgo(ts) {
  if (!ts) return t('t.never');
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return s + ' ' + t('t.secAgo');
  if (s < 3600) return Math.floor(s / 60) + ' ' + t('t.minAgo');
  if (s < 86400) return Math.floor(s / 3600) + ' ' + t('t.hrAgo');
  return Math.floor(s / 86400) + ' ' + t('t.dayAgo');
}

/* country code (ISO-2) -> flag emoji */
function flagEmoji(cc) {
  if (!cc || cc.length !== 2) return '🏳️';
  const A = 0x1f1e6;
  return String.fromCodePoint(
    A + cc.toUpperCase().charCodeAt(0) - 65,
    A + cc.toUpperCase().charCodeAt(1) - 65
  );
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

/*
 * The same helpers for the scripts that keep their own scope (UI-13): one copy
 * of what connections.js, lanUsers.js, multiWan.js, siteUsage.js, … each wrote
 * again. bytesText is fmtBytes, so binary units go up to PB (their copies
 * stopped at TB). el is (tag, className, text); diagnostics.js's own el is
 * (tag, text, className) and stays its own.
 */
window.IRNF_UI = (() => {
  const fill = (s, map) => String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : m));
  const lang = () => (window.i18n && window.i18n.lang) || document.documentElement.lang || 'fa';
  /** An element with its classes and, as text, its words. */
  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null && text !== '') n.textContent = String(text);
    return n;
  }
  function button(className, text) {
    const b = el('button', className, text);
    b.type = 'button';
    return b;
  }
  /** Left to right inside a Persian line: names, addresses, bytes. */
  function ltr(n) { n.setAttribute('dir', 'ltr'); return n; }
  return Object.freeze({ t, fill, lang, el, button, ltr, bytesText: fmtBytes, rateText: fmtSpeed, escapeHtml });
})();
