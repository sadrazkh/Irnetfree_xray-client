'use strict';
/*
 * The servers (plan 03 Part C step C8): the Servers page's list and its
 * folded groups, the unified picker on Home (selection, import, delete) and
 * the pings. Moved here unchanged from app.js and loaded right before it;
 * connecting stays in app.js.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later.
 */

/* ----------------------------- servers ----------------------------- */
// Compact latency: drop the "ms", show seconds for slow results, × for failure.
function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '×';
  return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : String(ms);
}
function pingLabel(id) {
  const p = state.pings[id] || {};
  const tcp = p.tcp;
  if (!tcp || tcp.na) return { txt: '—', cls: '' };
  return { txt: tcp.ok ? fmtMs(tcp.ms) : '×', cls: pingClass(tcp.ok ? tcp.ms : -1) };
}

/** Label for any ping result ({ ok, ms } or undefined). */
function pingResultLabel(res) {
  // `na`: nothing to measure this way (a UDP-only server has no TCP port)
  if (!res || res.na) return { txt: '—', cls: '' };
  return { txt: res.ok ? fmtMs(res.ms) : '×', cls: pingClass(res.ok ? res.ms : -1) };
}

/*
 * The ping cells (a server's card, a picker row, a chain's or a group's card)
 * are painted from state.pings in ONE pass over the page per frame, however
 * many results came in: a test of 500 servers used to scan the whole page
 * about ten times per server. A cell whose test is running shows '...'
 * (pingBusy); the quality dot is colour only, from the TCP result.
 */
/** A cell's data-* name → the result it shows. */
const PING_CELLS = { ping: 'tcp', pingReal: 'real', pingUp: 'upload' };
/** The cells of a test now running, by target id: a Set of 'tcp' | 'real' | 'upload'. */
const pingBusy = new Map();
/** The targets whose cells wait for the next frame. */
const pingDirty = new Set();
let pingFrame = 0;

/** Paint the cells of the targets in `ids` (a Set of ids), everywhere they are drawn, in one pass. */
function paintPings(ids) {
  if (!ids || !ids.size) return;
  const labels = new Map();
  for (const el of $$('[data-ping],[data-ping-real],[data-ping-up],[data-ping-dot]')) {
    const d = el.dataset;
    const key = d.ping != null ? 'ping' : d.pingReal != null ? 'pingReal' : d.pingUp != null ? 'pingUp' : 'pingDot';
    const id = d[key];
    if (!ids.has(id)) continue;
    if (!labels.has(id)) {
      const p = state.pings[id] || {};
      labels.set(id, { tcp: pingResultLabel(p.tcp), real: pingResultLabel(p.real), upload: pingResultLabel(p.upload) });
    }
    const l = labels.get(id);
    if (key === 'pingDot') { el.className = 'q-dot' + (l.tcp.cls ? ' ' + l.tcp.cls : ''); continue; }
    const kind = PING_CELLS[key];
    const base = d.pbase || 'srv-ping';
    const busy = pingBusy.get(id);
    if (busy && busy.has(kind)) { el.textContent = '...'; el.className = base; continue; }
    el.textContent = l[kind].txt;
    el.className = base + (l[kind].cls ? ' ' + l[kind].cls : '');
  }
}
function flushPings() {
  pingFrame = 0;
  const ids = new Set(pingDirty);
  pingDirty.clear();
  paintPings(ids);
}
/** `id`'s cells are painted with the next frame, together with every other result that came in meanwhile. */
function paintPingsSoon(id) {
  pingDirty.add(String(id));
  if (pingFrame) return;
  pingFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(flushPings) : setTimeout(flushPings, 16);
}

/** `id`'s results are in state.pings: its cells show them, everywhere (none of them '...' any more). */
function applyPingDisplays(id) {
  pingBusy.delete(String(id));
  paintPingsSoon(id);
}

/**
 * The servers list, GROUPED BY WHERE EACH CONFIG CAME FROM.
 *
 * Subscription servers already carry `subId` (subscription.js sets it so a
 * refresh can replace them), but the list showed one flat run of cards — with
 * two subscriptions and a few hand-added configs there was no way to tell what
 * belonged to what, or which of them the next refresh was about to replace.
 *
 * Hand-added configs come first: they are the ones a user curates by hand, and
 * the only ones that survive every refresh.
 */
/**
 * How much has EVER gone through a config, in one short string. Empty when
 * nothing has, so a config that has never been used carries no column at all
 * rather than a row of zeroes.
 */
function usageLabel(id) {
  const u = (state.usage || {})[id];
  if (!u || (!u.down && !u.up)) return '';
  return `↓${escapeHtml(fmtBytes(u.down))}<span class="u-sep">·</span>↑${escapeHtml(fmtBytes(u.up))}`;
}

function serverGroups() {
  const byId = new Map((state.subscriptions || []).map(x => [x.id, x]));
  const manual = [];
  const groups = new Map();          // subId -> { name, items }
  for (const s of state.servers) {
    if (!s.subId) { manual.push(s); continue; }
    if (!groups.has(s.subId)) {
      const sub = byId.get(s.subId);
      // A subscription can be deleted while its servers stay behind. Name the
      // group honestly rather than tipping them into the hand-added pile, where
      // the next refresh would look like it had lost them.
      groups.set(s.subId, { name: sub ? sub.name : t('srv.subGone'), sub: sub || null, items: [] });
    }
    groups.get(s.subId).items.push(s);
  }
  const out = [];
  if (manual.length) out.push({ id: '', name: t('srv.manual'), sub: null, items: manual });
  for (const [id, g] of groups) out.push({ id, name: g.name, sub: g.sub, items: g.items });
  return out;
}

/**
 * Every config a picker offers, in the piles the Servers page shows — the
 * hand-added ones, each subscription by its name, then the ready chains and
 * the groups — so a choice always says where it comes from:
 * [{ value, label, pile: { key, name, ico } }]. `keep(server)`: which servers.
 * The chains and the groups only with their extension installed (modules.js)
 * — or the one a picker already holds (`current`: a value or a list of them),
 * which must not turn into «—».
 */
function configOptions(keep, current) {
  const out = [];
  const off = state.modsOff || {};
  const held = new Set([].concat(current == null ? [] : current).map(String));
  for (const g of serverGroups()) {
    const pile = { key: groupKey(g.id), name: g.name, ico: g.id ? '🔗' : '✎' };
    for (const s of g.items) if (!keep || keep(s)) out.push({ value: s.id, label: s.name, pile });
  }
  const chainPile = { key: 'chains', name: t('pile.chains'), ico: '⛓' };
  for (const c of state.chains) if (chainReady(c) && (!off.chains || held.has('chain:' + c.id))) out.push({ value: 'chain:' + c.id, label: '⛓ ' + c.name, pile: chainPile });
  // a group (v1.27) by its bare id, like a server, while a member of it is here
  const groupPile = { key: 'groups', name: t('pile.groups'), ico: '⧉' };
  for (const g of state.groups || []) if (srvById(g.id) && (!off.groups || held.has(g.id))) out.push({ value: g.id, label: '⧉ ' + g.name, pile: groupPile });
  return out;
}

/** The piles folded in the pickers (the Servers page keeps its own): remembered under irnf.pileFold, never required. */
function pileFolds() {
  try { return new Set(JSON.parse(localStorage.getItem('irnf.pileFold') || '[]')); } catch { return new Set(); }
}
function setPileFold(key, folded) {
  const s = pileFolds();
  if (folded) s.add(key); else s.delete(key);
  try { localStorage.setItem('irnf.pileFold', JSON.stringify([...s])); } catch { /* only costs the memory */ }
}

/**
 * A pile's head in a picker: chevron, icon, name, count — a click, or Enter / Space
 * on it, folds or opens it. Without `onToggle` it only names the pile: one that
 * cannot fold now (it holds the current choice, or a search shows every match).
 *
 * `onToggle` draws the list again, which is the head's parent and its scroller:
 * the scroll stays where it was (it jumped to the top), and a toggle from the
 * keyboard puts the focus on the new head of the same pile.
 */
function pileHead(cls, pile, count, folded, onToggle) {
  const head = document.createElement('div');
  head.className = cls + (folded ? ' folded' : '') + (onToggle ? '' : ' pile-fixed');
  head.dataset.pile = pile.key;
  head.innerHTML = '<span class="srv-group-chev" aria-hidden="true">▾</span><span class="pile-ico" aria-hidden="true"></span><span class="pile-name"></span><span class="srv-group-count"></span>';
  head.querySelector('.pile-ico').textContent = pile.ico;
  head.querySelector('.pile-name').textContent = pile.name;
  head.querySelector('.srv-group-count').textContent = String(count);
  if (!onToggle) return head;
  head.setAttribute('role', 'button');
  head.setAttribute('tabindex', '0');
  head.setAttribute('aria-expanded', String(!folded));
  const toggle = (byKey) => {
    const box = head.parentNode;
    const top = box ? box.scrollTop : 0;
    onToggle();
    if (!box) return;
    box.scrollTop = top;
    if (byKey) for (const c of box.children) if (c !== head && c.dataset && c.dataset.pile === pile.key) { c.focus(); break; }
  };
  head.onclick = (e) => { e.stopPropagation(); toggle(false); };
  head.onkeydown = (e) => {
    if (!e || (e.key !== 'Enter' && e.key !== ' ')) return;
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    toggle(true);
  };
  return head;
}

/* ------------------- folded groups (remembered per window) ------------------- */
// The groups the user folded, by key ('manual', 'sub:<id>'). Kept the way the
// theme is — in this window's storage, and per browser on the router — and
// open is the default, so a group nobody folded (a new subscription too) shows
// its servers.
const FOLDED_KEY = 'irnetfree.foldedGroups';
const foldedGroups = loadFoldedGroups();
function loadFoldedGroups() {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []);
  } catch { return new Set(); }
}
function setGroupFolded(key, folded) {
  if (folded) foldedGroups.add(key); else foldedGroups.delete(key);
  try { localStorage.setItem(FOLDED_KEY, JSON.stringify([...foldedGroups])); } catch { /* only costs remembering it */ }
}
/** A group's key: the subscription it came from, or the hand-added pile. */
function groupKey(subId) { return subId ? 'sub:' + subId : 'manual'; }

/**
 * A subscription's quota and time left, short enough for its group head:
 * { data, time, level } — empty strings for what it does not report; `level`
 * by the thresholds subUsageHtml() colours its bars with ('' | 'mid' | 'bad').
 * `data` is figures only (it is set left-to-right in both languages): an
 * unlimited quota reads "1.5 GB / ∞".
 */
function subUsageBrief(sub) {
  const out = { data: '', time: '', level: '' };
  const u = sub && sub.usage;
  if (!u) return out;
  const used = (u.upload || 0) + (u.download || 0);
  let pct = 0;
  if (u.total > 0) {
    pct = Math.round(used / u.total * 100);
    out.data = `${fmtBytes(used)} / ${fmtBytes(u.total)}`;
  } else if (used > 0) {
    out.data = `${fmtBytes(used)} / ∞`;
  }
  let days = Infinity;
  if (u.expire > 0) {
    const rem = u.expire - Date.now() / 1000;
    days = rem / 86400;
    out.time = rem <= 0 ? t('sub.expired') : `${fmtDuration(rem)} ${t('sub.left')}`;
  }
  out.level = (pct >= 90 || days < 3) ? 'bad' : (pct >= 70 || days < 7) ? 'mid' : '';
  return out;
}

function renderServers() {
  const list = $('#serverList');
  // the cards' shared menu goes with the card it was opened on; the slices of the last draw with it
  closeSrvMenu();
  cardSlices.length = 0;
  list.innerHTML = '';
  $('#serverEmpty').hidden = state.servers.length > 0;

  const groups = serverGroups().map((g) => (state.sortByPing ? Object.assign({}, g, { items: inPingOrder(g.items) }) : g));
  // no headings when there is nothing to tell apart
  const labelled = groups.length > 1 || !!(groups[0] && groups[0].id);
  if (!labelled) {
    for (const g of groups) appendCards(list, g.items);
    return;
  }
  groups.forEach((g, n) => list.appendChild(serverGroup(g, n)));
  refreshSelection();   // a folded group holding the selection says so on its head
}

/*
 * A list of hundreds of cards is built a slice at a time: the first CARD_SLICE
 * at once (more than a window shows, and every list of a usual size whole),
 * the rest one slice per frame, so the page answers in between. A redraw
 * drops the slices of the one before it (renderServers); what needs a card
 * now (a reveal, a scroll to it) builds the rest first (flushCards).
 */
const CARD_SLICE = 60;
const cardSlices = [];   // [{ box, items, at }]: what is still to be built, in order
let cardFrame = 0;
/** The cards of `items` into `box`: a slice now, the rest frame by frame. */
function appendCards(box, items) {
  for (const s of items.slice(0, CARD_SLICE)) box.appendChild(serverCard(s));
  if (items.length <= CARD_SLICE) return;
  cardSlices.push({ box, items, at: CARD_SLICE });
  if (!cardFrame) cardFrame = requestAnimationFrame(nextCardSlice);
}
function nextCardSlice() {
  cardFrame = 0;
  const job = cardSlices[0];
  if (!job) return;
  for (const s of job.items.slice(job.at, job.at + CARD_SLICE)) job.box.appendChild(serverCard(s));
  job.at += CARD_SLICE;
  if (job.at >= job.items.length) cardSlices.shift();
  if (cardSlices.length) cardFrame = requestAnimationFrame(nextCardSlice);
}
/** Every card still waiting for its frame, built now. */
function flushCards() {
  for (const job of cardSlices) for (const s of job.items.slice(job.at)) job.box.appendChild(serverCard(s));
  cardSlices.length = 0;
}

/**
 * How a server's last test ranks it: 0 real delay answered, 1 only TCP did, 2
 * not tested, 3 tested and nothing answered. With the time it took, for the
 * first two. The same order as bestServerId.
 */
function pingRank(p) {
  const real = p && p.real, tcp = p && p.tcp;
  if (real && real.ok) return [0, real.ms];
  if (tcp && tcp.ok) return [1, tcp.ms];
  return (real && !real.na) || (tcp && !tcp.na) ? [3, 0] : [2, 0];
}

/** `items` with the fastest first: never the stored order, and ties and untested stay as they were. */
function sortByPing(items, pings) {
  return items.map((s, i) => ({ s, i, r: pingRank(pings[s.id]) }))
    .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.i - b.i)
    .map((x) => x.s);
}

/** Take the order as the tests now say: when it is turned on, and when a whole test ends. A row's own test moves nothing under the pointer. */
function rememberPingOrder() {
  state.pingOrder = new Map(sortByPing(state.servers, state.pings).map((s, i) => [s.id, i]));
}
function inPingOrder(items) {
  const at = (s) => { const p = state.pingOrder ? state.pingOrder.get(s.id) : undefined; return p == null ? Infinity : p; };
  return items.map((s, i) => ({ s, i, p: at(s) })).sort((a, b) => (a.p === b.p ? a.i - b.i : a.p - b.p)).map((x) => x.s);
}

/** The ids whose address or port changed: a panel that rotates keeps the id, so the old test no longer says anything about it. */
function movedServerIds(before, after) {
  const was = new Map((before || []).map((s) => [s.id, `${s.address}:${s.port}`]));
  return (after || []).filter((s) => was.has(s.id) && was.get(s.id) !== `${s.address}:${s.port}`).map((s) => s.id);
}

/** A subscription's refresh is in: the list, without the tests that were of another address. */
function takeRefreshedServers(next) {
  for (const id of movedServerIds(state.servers, next)) { delete state.pings[id]; delete pingAt[id]; }
  state.servers = next;
  renderTryNext();   // the config it offers may be one the panel just dropped
}

/**
 * One group of the list. Its head folds it — a button with aria-expanded, the
 * count always on it — and a subscription's head carries that subscription's
 * own refresh, and its quota and time left when it reports them, so it can be
 * looked after from here (adding and editing stay on the Subscriptions page).
 * Any group of two or more configs also carries 📶 (test them all) and ⚡
 * (connect to the fastest of them).
 * A folded group builds no cards until it is opened: a 300-server
 * subscription folded away costs one row.
 */
function serverGroup(g, n) {
  const key = groupKey(g.id);
  const open = !foldedGroups.has(key);
  const wrap = document.createElement('div');
  wrap.className = 'srv-group' + (open ? '' : ' folded');
  wrap.dataset.group = key;

  const head = document.createElement('div');
  head.className = 'srv-group-head';
  const toggle = document.createElement('button');
  toggle.className = 'srv-group-toggle';
  toggle.type = 'button';
  toggle.innerHTML = `<span class="srv-group-chev" aria-hidden="true">▾</span>
    <span class="srv-group-ico" aria-hidden="true">${g.id ? '🔗' : '✎'}</span>
    <span class="srv-group-name"></span><span class="srv-group-count"></span>`;
  toggle.querySelector('.srv-group-name').textContent = g.name;
  toggle.querySelector('.srv-group-count').textContent = String(g.items.length);
  toggle.title = t('srv.groupToggle');
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-controls', 'srvGroup' + n);
  head.appendChild(toggle);

  if (g.sub) {
    const brief = subUsageBrief(g.sub);
    if (brief.data || brief.time) {
      const meta = document.createElement('span');
      meta.className = 'srv-group-meta' + (brief.level ? ' ' + brief.level : '');
      meta.title = t('sub.lastUpdate') + ': ' + timeAgo(g.sub.lastUpdated);
      for (const [text, dir] of [[brief.data, 'ltr'], [brief.time, '']]) {
        if (!text) continue;
        const part = document.createElement('span');
        if (dir) part.dir = dir;
        part.textContent = text;
        meta.appendChild(part);
      }
      head.appendChild(meta);
    }
  }

  // 📶 tests every config of the group, ⚡ connects to its fastest (connectAuto);
  // with one config there is nothing to rank or to choose between
  if (g.items.length >= 2) {
    const ids = g.items.map(s => s.id);
    const ping = document.createElement('button');
    ping.className = 'icon-btn srv-group-ping';
    ping.type = 'button';
    ping.textContent = '📶';
    ping.title = t('srv.groupPing');
    ping.setAttribute('aria-label', ping.title);
    ping.onclick = () => { ping.disabled = true; pingMany(ids).finally(() => { ping.disabled = false; }); };
    const fast = document.createElement('button');
    fast.className = 'icon-btn srv-group-fastest';
    fast.type = 'button';
    fast.textContent = '⚡';
    fast.title = t('srv.groupFastest');
    fast.setAttribute('aria-label', fast.title);
    fast.onclick = () => connectAuto({ ids, name: g.name });
    head.appendChild(ping);
    head.appendChild(fast);
  }

  if (g.sub) {
    const refresh = document.createElement('button');
    refresh.className = 'icon-btn srv-group-refresh';
    refresh.type = 'button';
    refresh.textContent = '⟳';
    refresh.title = t('srv.subRefresh');
    refresh.setAttribute('aria-label', refresh.title);
    refresh.onclick = () => {
      refresh.disabled = true;
      refreshSub(g.id).finally(() => { refresh.disabled = false; });
    };
    head.appendChild(refresh);
  }
  wrap.appendChild(head);

  const body = document.createElement('div');
  body.className = 'srv-group-body';
  body.id = 'srvGroup' + n;
  body.hidden = !open;
  if (open) appendCards(body, g.items);
  wrap.appendChild(body);

  toggle.onclick = () => {
    const nowOpen = toggle.getAttribute('aria-expanded') !== 'true';
    setGroupFolded(key, !nowOpen);
    toggle.setAttribute('aria-expanded', String(nowOpen));
    wrap.classList.toggle('folded', !nowOpen);
    body.hidden = !nowOpen;
    if (nowOpen && !body.firstChild) appendCards(body, g.items);
  };
  return wrap;
}

/**
 * What a card says beside a server's name, never stored: `WARP` for a server
 * made from a WARP account (its `warp`, either protocol, or a MASQUE outbound
 * holding one) — `WARP+` when the account is WARP+ — and a MASQUE server's
 * HTTP version (`h3` / `h2`, serverFields.masqueHttpOf — the core's own rule).
 */
function srvTags(s) {
  if (!s) return [];
  const st = (s.outbound && s.outbound.streamSettings) || {};
  const ms = st.masqueSettings || {};
  const acct = s.warp && typeof s.warp === 'object' ? s.warp : null;
  const tags = [];
  if (acct || (s.protocol === 'masque' && ms.warp && typeof ms.warp === 'object')) tags.push(acct && acct.warpPlus ? 'WARP+' : 'WARP');
  if (s.protocol === 'masque') tags.push(sfTable().masqueHttpOf(st.tlsSettings));
  return tags;
}

/**
 * The words of a server card, escaped, once per language: a list of 500 used
 * to ask t() 6,000 times per draw. (They are t(…) as the card is built:
 * applyI18n ran before it, so data-i18n-title alone left an English
 * placeholder until the next language switch.)
 */
function cardWords() {
  const lang = window.i18n ? window.i18n.lang : '';
  if (cardWords.cache && cardWords.cache.lang === lang) return cardWords.cache;
  const keys = { selected: 'srv.selected', jsonRaw: 'ed.jsonRaw', jsonFull: 'ed.jsonFull', jsonBadge: 'srv.jsonBadge', tcp: 'ping.tcp', real: 'ping.real',
    upload: 'ping.upload', usage: 'srv.usage', usageClick: 'srv.usageClick', quickPing: 'btn.quickPing', more: 'srv.more' };
  const w = { lang };
  for (const [name, key] of Object.entries(keys)) w[name] = escapeHtml(t(key));
  cardWords.cache = w;
  return w;
}

/**
 * One server's card. It carries no handler of its own: one listener on the
 * list answers every card (onServerListClick), and its ⋯ opens the one menu
 * every card shares (#srvMenu, fillSrvMenu) — 31 elements and 9 closures a
 * card, before.
 */
function serverCard(s) {
  const w = cardWords();
  const card = document.createElement('div');
  const isActive = s.id === state.activeServerId && state.connected;
  const isSel = s.id === state.selectedServerId;
  card.className = 'server-card' + (isActive ? ' active' : '') + (isSel ? ' selected' : '');
  card.dataset.srvId = s.id;

  const tl = pingResultLabel((state.pings[s.id] || {}).tcp);
  const rl = pingResultLabel((state.pings[s.id] || {}).real);
  const ul = pingResultLabel((state.pings[s.id] || {}).upload);
  // always in the markup, hidden when not selected: refreshSelection() can
  // then move it between cards without rebuilding either of them
  const selBadge = `<span class="sel-badge"${isSel ? '' : ' hidden'}>✓ ${w.selected}</span>`;
  // A JSON config (source 'json'): the badge says so and, on hover, how it runs
  const isJson = s.source === 'json';
  const jsonRaw = isJson && s.jsonMode === 'raw';
  const jsonBadge = isJson
    ? ` <span class="proto-badge proto-json json-badge${jsonRaw ? ' raw' : ''}" title="${jsonRaw ? w.jsonRaw : w.jsonFull}">${w.jsonBadge}</span>`
    : '';
  // what the record is, beside its name: WARP (WARP+), and the HTTP version (MASQUE)
  const tags = srvTags(s);
  const tagsHtml = tags.length
    ? `<span class="srv-tags">${tags.map((x) => `<span class="srv-tag${x.startsWith('WARP') ? ' warp' : ''}" dir="ltr">${escapeHtml(x)}</span>`).join('')}</span>`
    : '';

  card.innerHTML = `
    <span class="q-dot ${tl.cls}" data-ping-dot="${escapeHtml(s.id)}"></span>
    <span class="proto-badge proto-${escapeHtml(s.protocol)}">${escapeHtml(s.protocol)}</span>
    <div class="srv-info">
      <div class="srv-name">${escapeHtml(s.name)}${tagsHtml} ${selBadge}</div>
      <div class="srv-addr">${escapeHtml(s.address)}:${escapeHtml(s.port)}${jsonBadge}</div>
    </div>
    <div class="stat-group">
      <span class="stat" title="${w.tcp}"><i>TCP</i><b class="stat-v ${tl.cls}" data-pbase="stat-v" data-ping="${escapeHtml(s.id)}">${tl.txt}</b></span>
      <span class="stat" title="${w.real}"><i>↓</i><b class="stat-v ${rl.cls}" data-pbase="stat-v" data-ping-real="${escapeHtml(s.id)}">${rl.txt}</b></span>
      <span class="stat" title="${w.upload}"><i>↑</i><b class="stat-v ${ul.cls}" data-pbase="stat-v" data-ping-up="${escapeHtml(s.id)}">${ul.txt}</b></span>
    </div>
    <span class="srv-usage" data-usage="${escapeHtml(s.id)}" title="${w.usage} — ${w.usageClick}">${usageLabel(s.id)}</span>
    <div class="srv-actions">
      <button class="icon-btn ping-srv" data-i18n-title="btn.quickPing" title="${w.quickPing}">⚡</button>
      <button class="icon-btn connect-srv" title="▶">▶</button>
      <button class="icon-btn srv-more-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="srvMenu" data-i18n-title="srv.more" title="${w.more}">⋯</button>
    </div>`;
  connectGlyph(card.querySelector('.connect-srv'));
  return card;
}

/**
 * Every card's clicks, by what was clicked: the body or the protocol badge
 * selects the server (in step with the home picker), ⚡ tests it, ▶ connects,
 * the lifetime figure is its own clear button. The ⋯ is the document's
 * (openMoreMenu): nothing here.
 */
function onServerListClick(e) {
  const at = (sel) => (e.target && e.target.closest ? e.target.closest(sel) : null);
  const card = at('.server-card[data-srv-id]');
  if (!card) return;
  const id = card.dataset.srvId;
  if (at('.srv-more-btn')) return;
  if (at('.ping-srv')) { e.stopPropagation(); pingServer(id); return; }
  if (at('.connect-srv')) { e.stopPropagation(); connect(id); return; }
  if (at('.srv-usage')) { e.stopPropagation(); clearUsageFor(id); return; }
  if (at('.srv-info') || at('.proto-badge')) selectServer(id);
}
$('#serverList').addEventListener('click', onServerListClick);

/**
 * Selection changed: toggle the class and the badge on the cards that exist.
 * Rebuilding the whole list for one click reset the scroll position and,
 * under a large subscription, cost hundreds of nodes per keystroke.
 */
function refreshSelection() {
  const sel = state.selectedServerId;
  $$('#serverList .server-card[data-srv-id]').forEach((card) => {
    const on = card.dataset.srvId === sel;
    card.classList.toggle('selected', on);
    const badge = card.querySelector('.sel-badge');
    if (badge) badge.hidden = !on;
  });
  // a folded group has no cards to mark: its head says it holds the selection
  const selSrv = srvById(sel);
  // (a group of configs — v1.27 — lives in no subscription's pile)
  const selGroup = selSrv && selSrv.protocol !== 'group' ? groupKey(selSrv.subId) : null;
  $$('#serverList .srv-group[data-group]').forEach((g) => g.classList.toggle('has-sel', g.dataset.group === selGroup));
}

/**
 * The connection came, went or moved (a status event, a snapshot): the card of
 * what is live is marked, with the class serverCard() draws, on the cards that
 * exist; nothing is rebuilt. The play button of each card is setConnUI's
 * (refreshConnectControls).
 */
function refreshActive() {
  const live = state.connected && state.activeServerId != null ? String(state.activeServerId) : null;
  $$('#serverList .server-card[data-srv-id]').forEach((card) => card.classList.toggle('active', card.dataset.srvId === live));
}

/** Lifetime totals changed: rewrite the spans that show them, nothing else. */
function applyUsageDisplays() {
  $$('[data-usage]').forEach((el) => { el.innerHTML = usageLabel(el.dataset.usage); });
}

/**
 * Forget what one config has ever carried, or all of them (`id` null). The
 * user's own "start over": a subscription that changed hands, a server that
 * was only ever a test. The configs themselves are untouched.
 */
async function clearUsageFor(id) {
  if (!window.api.clearUsage) return;
  if (id != null && !usageLabel(id)) return;             // nothing to clear
  if (!window.confirm(t(id == null ? 'confirm.clearUsageAll' : 'confirm.clearUsageOne'))) return;
  const res = await window.api.clearUsage(id);
  state.usage = (res && res.totals) || {};
  applyUsageDisplays();
  toast(t('t.usageCleared'), 'ok');
}

/* ----------------------------- unified picker (home) ----------------------------- */
const ADV_ID = '__advanced__';
const POOL_ID = '__pool__';
/** "Exit at the base": a routing target that is the profile's own base (routingProfiles.TARGET_BASE) — it follows the base. */
const TARGET_BASE = 'base';
/** The picker's "Auto" row: not a selection but an action — test, then connect to the fastest. */
const AUTO_ID = '__auto__';

/** When each target's last test finished — a group's ⚡ trusts results younger than GROUP_FRESH_MS. */
const pingAt = {};
const GROUP_FRESH_MS = 3 * 60 * 1000;

/**
 * The fastest tested server — of `ids` when given (a group's ⚡), else of every
 * server: real delay first (it proves the tunnel carries traffic), the TCP
 * handshake as the fallback for servers that only have that. A real delay
 * that was tried and FAILED is no candidate at all (plan 06 I3, as Android's
 * Fastest.score): it fell back to the handshake, and when every real test
 * failed ⚡ connected to the quickest handshake — a server it had just
 * measured as carrying nothing. null when nothing in it has been tested, or
 * nothing answered — the caller runs the test first, or says so.
 */
function bestServerId(ids) {
  const pool = ids ? ids.map(srvById).filter(Boolean) : state.servers;
  const scored = pool.map((s) => {
    const p = state.pings[s.id] || {};
    if (p.real && !p.real.ok) return { id: s.id, key: null };
    const real = p.real && p.real.ok ? p.real.ms : null;
    const tcp = p.tcp && p.tcp.ok ? p.tcp.ms : null;
    return { id: s.id, key: real != null ? real : (tcp != null ? 100000 + tcp : null) };
  }).filter(x => x.key != null).sort((a, b) => a.key - b.key);
  return scored.length ? scored[0].id : null;
}

/**
 * ⚡: test, then connect to the fastest — of every server (the picker's Auto
 * row: tested only when nothing ever was, as before), or of one group
 * (`scope` = { ids, name }: a group head's ⚡ and the "Fastest — <subscription>"
 * rows), tested again unless all of it was tested in the last GROUP_FRESH_MS.
 */
async function connectAuto(scope) {
  if (state.connecting) {
    // The picker's ⚡ Auto row is the Cancel while connecting (it says so:
    // power.cancelHint). A group's ⚡ and a "⚡ Fastest — <subscription>" row
    // keep their connect label, so a tap there must not quietly cancel the
    // connect in flight: it says what is happening instead.
    if (!scope) return cancelConnect();
    return toast(t('t.autoGroupBusy'), 'warn');
  }
  const ids = scope ? scope.ids : null;
  let best = bestServerId(ids);
  const stale = !!scope && ids.some((id) => !(pingAt[id] > Date.now() - GROUP_FRESH_MS));
  if (!best || stale) { await pingMany(ids || state.servers.map(s => s.id)); best = bestServerId(ids); }
  if (!best) return toast(t(scope ? 't.autoGroupNone' : 't.autoNone'), 'err');
  // The test takes a while. A connect that began meanwhile (another ⚡, a ▶) is
  // the later choice, and connect() below would be its Cancel: leave it be.
  if (scope && state.connecting) return;
  const s = srvById(best);
  const label = scope ? t('picker.autoSub').replace('{name}', () => scope.name) : t('picker.auto');
  toast(`${label} → ${s ? s.name : best}`, 'ok');
  // Already on the group's fastest: connect() would be that connection's toggle.
  if (scope && state.connected && state.activeServerId === best) return;
  return connect(best);
}
function chainById(id) { return state.chains.find(c => c.id === id); }
function isChainId(id) { return !!chainById(id); }
function chainMembers(c) { return ((c && c.members) || []).map(srvById).filter(Boolean); }
function chainReady(c) { return chainMembers(c).length >= 2; }
function anyChainReady() { return state.chains.some(chainReady); }
function isPseudo(id) { return id === ADV_ID || String(id).startsWith(ADV_ID + ':') || id === POOL_ID || isChainId(id); }

/** A pool target ('chain:<id>' or a server id) that currently resolves. */
function poolTargetValid(target) {
  if (!target) return false;
  if (String(target).startsWith('chain:')) return chainReady(chainById(String(target).slice(6)));
  return !!srvById(target);
}
/** Enabled pool entries with a valid target + port (connectable). */
function poolEnabledValid() {
  return state.pool.filter(e => e.enabled && e.socksPort && poolTargetValid(e.target));
}
function poolReady() { return poolEnabledValid().length > 0; }
/**
 * Whether advanced routing can be connected: `id` one selection of it
 * ('__advanced__' = the first profile, '__advanced__:<id>' = that one), or —
 * without `id` — any of it. With routing profiles a profile counts once it has
 * rules or a default; without them (an older back end) today's settings do,
 * and a profile id means nothing.
 */
function advancedReady(id) {
  if (!state.settings.advancedRouting) return false;
  if (!Array.isArray(state.profiles)) {
    if (id !== undefined && id !== ADV_ID) return false;
    return ((state.settings.routeRules || []).length > 0) || !!state.settings.routeDefault;
  }
  return id === undefined ? state.profiles.some(profileReady) : profileReady(profileOfSel(id));
}

/**
 * Which config the picker points at: the first of `candidates` that can still
 * be selected (`valid`), else the first server, else nothing. Pure — the order
 * of the candidates is the caller's (see init and keepSelectionValid).
 */
function resolveSelection(candidates, valid, servers) {
  for (const id of candidates || []) if (id && valid(id)) return id;
  return (servers && servers[0] && servers[0].id) || null;
}

/** Whether `id` can be connected right now: a server, a ready chain, advanced routing or the pool once set up. */
function selectable(id) {
  if (id === ADV_ID || String(id).startsWith(ADV_ID + ':')) return advancedReady(id);
  if (id === POOL_ID) return poolReady();
  if (isChainId(id)) return chainReady(chainById(id));
  return !!srvById(id);
}

/**
 * The selection survives a restart (main's selectedServerId). Checked whenever
 * the picker is drawn — which every change of what can be selected ends in —
 * so one that is gone falls back to the live connection, the same subscription,
 * the last one made, then the first server; and whatever it is now goes to main
 * when it moved.
 */
function keepSelectionValid() {
  if (selectable(state.selectedServerId)) {
    const picked = state.servers.find(s => s.id === state.selectedServerId);
    state.selectedSub = (picked && picked.subId) || null;
  }
  const sibling = state.selectedSub ? state.servers.find(s => s.subId === state.selectedSub) : null;
  const id = resolveSelection([state.selectedServerId, state.activeServerId, sibling && sibling.id, state.lastServerId], selectable, state.servers);
  if (id !== state.selectedServerId) {
    state.selectedServerId = id;
    refreshSelection();
  }
  if (id !== state.savedSelection && window.api.setSelection) {
    state.savedSelection = id;
    Promise.resolve(window.api.setSelection(id)).catch(() => { state.savedSelection = undefined; });
  }
}

/** Whether `id` is what the live connection runs: '__advanced__' and its first profile are one. */
function isLiveSelection(id) {
  if (!state.connected) return false;
  if (state.activeServerId === id) return true;
  const p = profileOfSel(id);
  return !!p && profileLive(p.id);
}

function selectServer(id) {
  state.selectedServerId = id;
  refreshSelection();
  renderPicker();
  // the path draws the SELECTED config's route, so it follows this choice
  refreshConnLabels();
  // immediate ping feedback for the chosen target (chains ping too; skip adv/pool)
  if (id && id !== ADV_ID && id !== POOL_ID && !String(id).startsWith(ADV_ID + ':') && !state.pings[id]) pingServer(id);
}

/** The picker's menu is not what the state says any more: built again when it next opens (openPicker). */
let pickerStale = true;

function renderPicker() {
  const btnProto = $('#pickerProto');
  const btnName = $('#pickerName');
  const btnPing = $('#pickerPing');
  const menu = $('#pickerMenu');

  // a selection that can no longer be connected (a server deleted or dropped
  // by a refresh, a chain that lost a hop, the pool or advanced routing
  // emptied) falls back — and whatever it is now, main keeps it
  keepSelectionValid();

  const selId = state.selectedServerId;
  const sel = state.servers.find(s => s.id === selId);
  const selChain = chainById(selId);
  // a group (v1.27) is drawn like a chain: its record while a member of it is still here
  const selGrp = (state.groups || []).some(g => g && g.id === selId) ? srvById(selId) : null;
  const hasAny = state.servers.length || anyChainReady() || advancedReady() || poolReady();
  // nothing to connect to yet: Home says what to do (index.html #homeEmpty)
  const homeEmpty = $('#homeEmpty');
  if (homeEmpty) {
    homeEmpty.hidden = !!hasAny;
    $('#view-home').classList.toggle('home-none', !hasAny);
  }
  if (!hasAny) {
    btnProto.hidden = true;
    btnName.textContent = t('picker.none');
    btnPing.textContent = '';
  } else if (selChain && chainReady(selChain)) {
    btnProto.hidden = false;
    btnProto.textContent = '⛓';
    btnProto.className = 'proto-badge proto-chain';
    btnName.textContent = selChain.name;
    const pl = pingLabel(selChain.id);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else if (selGrp) {
    btnProto.hidden = false;
    btnProto.textContent = '⧉';
    btnProto.className = 'proto-badge proto-group';
    btnName.textContent = selGrp.name;
    // a group has no TCP handshake of its own (ping:tcp answers na): its real delay
    const pl = pingResultLabel((state.pings[selGrp.id] || {}).real);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else if (selId === ADV_ID || String(selId).startsWith(ADV_ID + ':')) {
    btnProto.hidden = false;
    btnProto.textContent = '🧭';
    btnProto.className = 'proto-badge proto-advanced';
    btnName.textContent = advSelName(selId);
    btnPing.textContent = '';
  } else if (selId === POOL_ID) {
    btnProto.hidden = false;
    btnProto.textContent = '🧩';
    btnProto.className = 'proto-badge proto-pool';
    btnName.textContent = t('picker.pool') + ' (' + poolEnabledValid().length + ')';
    btnPing.textContent = '';
  } else if (sel) {
    btnProto.hidden = false;
    btnProto.textContent = sel.protocol;
    btnProto.className = 'proto-badge proto-' + sel.protocol;
    btnName.textContent = sel.name;
    const pl = pingLabel(sel.id);
    btnPing.textContent = pl.txt === '—' ? '' : pl.txt;
    btnPing.className = 'picker-ping ' + pl.cls;
  } else {
    btnProto.hidden = true;
    btnName.textContent = t('picker.choose');
    btnPing.textContent = '';
  }

  // The menu is built only while it is open: at 500 servers it is 8,000
  // elements, and most changes (a selection, a ping, a status event) come
  // while nobody is looking at it. Closed, it is only marked; openPicker
  // builds it before it shows.
  if (menu.hidden) { pickerStale = true; return; }
  renderPickerMenu();
}

/**
 * The picker's menu — header (ping all) + the search + special targets +
 * servers. Drawn again on every change while it is open (each letter typed, a
 * refresh, a selection): a search box that had the focus gets it back on the
 * new one, with its caret where it was.
 */
function renderPickerMenu() {
  const menu = $('#pickerMenu');
  pickerStale = false;
  const selId = state.selectedServerId;
  const hasAny = state.servers.length || anyChainReady() || advancedReady() || poolReady();
  // the plain '__advanced__' selection (LuCI, an older store) is the first
  // routing profile, and that profile's row is the one marked
  const selKey = selId === ADV_ID && Array.isArray(state.profiles) && state.profiles[0] ? ADV_ID + ':' + state.profiles[0].id : selId;
  const ae = document.activeElement;
  const typing = !!ae && ae.parentNode === menu && ae.classList.contains('picker-search');
  const caret = typing ? [ae.selectionStart, ae.selectionEnd] : null;
  menu.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'picker-head';
  header.innerHTML = `
    <span class="picker-head-label">${escapeHtml(t('picker.listLabel'))}</span>
    <button class="picker-pingall">⚡ ${escapeHtml(t('btn.pingAll'))}</button>`;
  header.querySelector('.picker-pingall').onclick = (e) => { e.stopPropagation(); pingAllVisible(); };
  menu.appendChild(header);

  // the search (makeSearchSelect's look): a row is kept when its name — or, for a server, its
  // pile's — holds the text; while it is set every pile with a match is open
  const q = String(state.pickerQuery || '').trim().toLowerCase();
  const hit = (...words) => !q || words.some(w => String(w || '').toLowerCase().includes(q));
  let search = null;
  if (hasAny) {
    search = document.createElement('input');
    search.className = 'input ss-search picker-search';
    search.setAttribute('dir', 'auto');
    search.setAttribute('aria-label', t('picker.search'));
    search.placeholder = t('picker.search');
    search.value = state.pickerQuery || '';
    search.oninput = () => { state.pickerQuery = search.value; renderPickerMenu(); };
    // Esc clears the search; on an empty one it closes the menu
    search.onkeydown = (e) => {
      if (!e || e.key !== 'Escape') return;
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      if (search.value) { state.pickerQuery = ''; renderPickerMenu(); } else closePicker();
    };
    menu.appendChild(search);
  }
  let shown = 0;

  const addRow = (id, badgeHtml, name, pingId, isSpecial) => {
    const tl = pingId ? pingResultLabel((state.pings[pingId] || {}).tcp) : null;
    const rl = pingId ? pingResultLabel((state.pings[pingId] || {}).real) : null;
    const ul = pingId ? pingResultLabel((state.pings[pingId] || {}).upload) : null;
    const row = document.createElement('div');
    row.className = 'picker-item' + (isSpecial ? ' picker-special' : '') + (id === selId || id === selKey ? ' active' : '');
    const pingPart = pingId
      ? `<span class="stat-group">` +
          `<span class="stat" title="${escapeHtml(t('ping.tcp'))}"><i>⚡</i><b class="stat-v ${tl.cls}" data-pbase="stat-v" data-ping="${escapeHtml(id)}">${tl.txt}</b></span>` +
          `<span class="stat" title="${escapeHtml(t('ping.real'))}"><i>↓</i><b class="stat-v ${rl.cls}" data-pbase="stat-v" data-ping-real="${escapeHtml(id)}">${rl.txt}</b></span>` +
          `<span class="stat" title="${escapeHtml(t('ping.upload'))}"><i>↑</i><b class="stat-v ${ul.cls}" data-pbase="stat-v" data-ping-up="${escapeHtml(id)}">${ul.txt}</b></span>` +
        `</span>` +
        `<button class="pi-ping-btn" title="${escapeHtml(t('btn.quickPing'))}">⚡</button>`
      : '';
    const dot = pingId ? `<span class="q-dot ${tl.cls}" data-ping-dot="${escapeHtml(id)}"></span>` : '<span class="q-dot"></span>';
    // ▶ starts it from here, as a config card's does: connected, the tunnel is rebuilt for it (connectOnce) and an armed kill switch seals the gap.
    // Not on what is live: there connect() is a disconnect.
    const go = isLiveSelection(id) ? '' : `<button class="pi-ping-btn pi-go" title="${escapeHtml(t('power.connect'))}" aria-label="${escapeHtml(t('power.connect'))}">${state.connecting ? '■' : '▶'}</button>`;
    row.innerHTML = `${dot}${badgeHtml}<span class="pi-name">${escapeHtml(name)}</span>${pingPart}${go}`;
    // closed first: the selection then draws the button alone, not a menu about to go
    row.onclick = () => { closePicker(); selectServer(id); };
    const pb = row.querySelector('.pi-ping-btn:not(.pi-go)');
    if (pb) pb.onclick = (e) => { e.stopPropagation(); pingServer(id); };
    const gb = row.querySelector('.pi-go');
    if (gb) gb.onclick = (e) => { e.stopPropagation(); closePicker(); connect(id); };
    menu.appendChild(row);
    shown++;
  };

  // "Auto": with two or more servers there is something to choose between.
  // Not a selection (the selected target stays what it was) — a click tests
  // and connects, and the picker then shows the server that won. A search
  // leaves it in place: it is an action over every config, not one of them —
  // and refreshConnectControls rewrites the first .picker-auto, which must be it.
  if (state.servers.length >= 2) {
    const row = document.createElement('div');
    row.className = 'picker-item picker-special picker-auto';
    row.innerHTML = `<span class="q-dot"></span><span class="proto-badge proto-auto">⚡</span><span class="pi-name">${escapeHtml(t(state.connecting ? 'power.cancelHint' : 'picker.auto'))}</span>`;
    row.onclick = () => { closePicker(); connectAuto(); };
    menu.appendChild(row);
  }
  // "Fastest — <subscription>": the same ⚡ for one subscription, when there are
  // groups to choose between. The Servers page has the hand-added pile's own.
  const groups = serverGroups();
  if (groups.length >= 2) {
    for (const g of groups) {
      if (!g.id || g.items.length < 2) continue;
      const name = t('picker.autoSub').replace('{name}', () => g.name);
      if (!hit(name)) continue;
      const row = document.createElement('div');
      row.className = 'picker-item picker-special picker-auto picker-auto-sub';
      row.innerHTML = '<span class="q-dot"></span><span class="proto-badge proto-auto">⚡</span><span class="pi-name"></span>';
      row.querySelector('.pi-name').textContent = name;
      row.onclick = () => { closePicker(); connectAuto({ ids: g.items.map(s => s.id), name: g.name }); };
      menu.appendChild(row);
      shown++;
    }
  }
  // an extension not installed (modules.js) offers no row — but the one selected stays
  const off = state.modsOff || {};
  const poolName = t('picker.pool') + ' (' + poolEnabledValid().length + ')';
  if (poolReady() && hit(poolName) && (!off.pool || selId === POOL_ID)) addRow(POOL_ID, '<span class="proto-badge proto-pool">🧩</span>', poolName, null, true);
  if (Array.isArray(state.profiles)) {
    // one 🧭 row per routing profile that has rules or a default
    if (state.settings.advancedRouting) {
      for (const p of state.profiles) {
        const name = p.name || t('picker.advanced');
        if (profileReady(p) && hit(name) && (!off.advancedRouting || selKey === ADV_ID + ':' + p.id)) addRow(ADV_ID + ':' + p.id, '<span class="proto-badge proto-advanced">🧭</span>', name, null, true);
      }
    }
  } else if (advancedReady() && hit(t('picker.advanced')) && (!off.advancedRouting || selId === ADV_ID)) addRow(ADV_ID, '<span class="proto-badge proto-advanced">🧭</span>', t('picker.advanced'), null, true);
  for (const c of state.chains) {
    if (chainReady(c) && hit(c.name) && (!off.chains || c.id === selId)) addRow(c.id, '<span class="proto-badge proto-chain">⛓</span>', c.name, c.id, true);
  }
  // groups (v1.27): «⧉ name · n configs», while a member of it is still here
  for (const g of state.groups || []) {
    const rec = srvById(g.id);
    if (rec && hit(g.name) && (!off.groups || g.id === selId)) addRow(g.id, '<span class="proto-badge proto-group">⧉</span>', g.name + ' · ' + grpCountText(rec.group.size), g.id, true);
  }
  // the servers under the pile they come from (the hand-added ones, each subscription), folded
  // as the pickers remember — the pile of the selected server stays open; one pile needs no head.
  // A head that cannot fold now (that pile, or any while searching) is drawn without a toggle:
  // a click on it wrote a fold this menu did not show, and every other picker did
  const piles = serverGroups();
  const folds = pileFolds();
  for (const g of piles) {
    const key = groupKey(g.id);
    const items = hit(g.name) ? g.items : g.items.filter(s => hit(s.name));
    if (!items.length) continue;
    const canFold = piles.length > 1 && !q && !g.items.some(s => s.id === selId);
    const folded = canFold && folds.has(key);
    if (piles.length > 1) {
      menu.appendChild(pileHead('picker-pile', { key, name: g.name, ico: g.id ? '🔗' : '✎' }, items.length, folded,
        canFold ? () => { setPileFold(key, !folded); renderPickerMenu(); } : null));
    }
    if (folded) continue;
    for (const s of items) {
      addRow(s.id, `<span class="proto-badge proto-${escapeHtml(s.protocol)}">${escapeHtml(s.protocol)}</span>`, s.name, s.id, false);
    }
  }
  if (q && !shown) {
    const none = document.createElement('div');
    none.className = 'ss-empty';
    none.textContent = t('ss.none');
    menu.appendChild(none);
  }
  if (search && typing) {
    search.focus();
    try { search.setSelectionRange(caret[0], caret[1]); } catch { /* a caret is only a nicety */ }
  }
}

/** Ping every server + ready chain + group shown in the picker (TCP + real delay). */
async function pingAllVisible() {
  await pingMany([...state.servers.map(s => s.id), ...state.chains.filter(chainReady).map(c => c.id),
    ...(state.groups || []).filter(g => srvById(g.id)).map(g => g.id)]);
}

function openPicker() {
  if (!(state.servers.length || anyChainReady() || advancedReady() || poolReady())) return;
  // it opens on everything: a search left from the last time is not kept; and
  // what changed while it was closed (renderPicker only marked it) is built now
  if (state.pickerQuery || pickerStale) { state.pickerQuery = ''; renderPickerMenu(); }
  const menu = $('#pickerMenu');
  menu.hidden = false;
  // ready to type into — but not on a touch screen (the router's page), where the keyboard would cover the list
  const search = menu.querySelector('.picker-search');
  const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  if (search && !touch) setTimeout(() => search.focus(), 0);
}
function closePicker() { $('#pickerMenu').hidden = true; }
$('#pickerBtn').onclick = (e) => {
  e.stopPropagation();
  const m = $('#pickerMenu');
  m.hidden ? openPicker() : closePicker();
};
document.addEventListener('click', (e) => {
  if (!$('#serverPicker').contains(e.target)) closePicker();
});

$('#btnAddOpen').onclick = () => { $('#importBox').hidden = !$('#importBox').hidden; };
$('#btnHomeAdd').onclick = () => { showView('servers'); $('#importBox').hidden = false; $('#importText').focus(); };
$('#btnHomeSub').onclick = () => { showView('subs'); $('#subAddBox').hidden = false; $('#subUrl').focus(); };

/*
 * The ⋯ menus: a row's less common actions, and the toolbar's. Fixed to the
 * window, as a list's edge would clip them. Listening while the click goes down
 * closes a menu even under the buttons that stop their click from bubbling.
 */
/** The ⋯ of a server card the shared menu (#srvMenu) is open for. */
let srvMenuOpener = null;
/** The menu a ⋯ opens: the toolbar's own, beside it; a server card's, the one #srvMenu every card shares. */
function moreMenuOf(btn) {
  return btn.closest && btn.closest('.server-card[data-srv-id]') ? $('#srvMenu') : btn.nextElementSibling;
}
function closeMoreMenus() {
  $$('.srv-menu').forEach((m) => {
    if (m.hidden) return;
    m.hidden = true;
    const opener = m.id === 'srvMenu' ? srvMenuOpener : m.previousElementSibling;
    if (opener) opener.setAttribute('aria-expanded', 'false');
  });
}
/** The shared menu goes with its card (a redraw of the list). */
function closeSrvMenu() {
  const m = $('#srvMenu');
  if (!m || m.hidden) return;
  m.hidden = true;
  if (srvMenuOpener) srvMenuOpener.setAttribute('aria-expanded', 'false');
}
/**
 * What Copy and QR give for server `s`, by their i18n keys: the config itself
 * for a JSON server, the share link otherwise, which for MASQUE is its
 * one-line JSON too (no client has a standard link for it).
 */
function srvMenuKeys(s) {
  const isJson = !!s && s.source === 'json';
  const isMasque = !!s && s.protocol === 'masque';
  return { copy: isJson ? 'ed.jsonCopy' : isMasque ? 'srv.copyJson' : 'btn.copy', qr: isMasque ? 'btn.qrJson' : 'btn.qr' };
}
/** The shared menu, for server `s`: its id, and each item's title and words in the window's language. */
function fillSrvMenu(menu, s) {
  menu.dataset.srvId = s ? s.id : '';
  const keys = srvMenuKeys(s);
  for (const [cls, key] of [['edit-srv', 'btn.edit'], ['copy-srv', keys.copy], ['qr-srv', keys.qr], ['del-srv', 'srv.delete']]) {
    const item = menu.querySelector('.' + cls);
    if (!item) continue;
    item.setAttribute('data-i18n-title', key);
    item.title = t(key);
    const words = item.querySelector('span');
    if (words) { words.setAttribute('data-i18n', key); words.textContent = t(key); }
  }
}
function openMoreMenu(btn) {
  const menu = moreMenuOf(btn);
  if (menu.id === 'srvMenu') {
    srvMenuOpener = btn;
    fillSrvMenu(menu, srvById(btn.closest('.server-card[data-srv-id]').dataset.srvId));
  }
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect();
  const fromStart = document.documentElement.dir === 'rtl' ? window.innerWidth - r.right : r.left;
  menu.style.insetInlineStart = Math.max(8, Math.min(fromStart, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  const below = r.bottom + 4 + menu.offsetHeight <= window.innerHeight - 8;
  menu.style.top = Math.max(8, below ? r.bottom + 4 : r.top - menu.offsetHeight - 4) + 'px';
  // the shared menu is not next to its ⋯ in the page: opened from the keyboard, the focus goes into it (Tab no longer would)
  if (menu.id === 'srvMenu' && btn.matches && btn.matches(':focus-visible')) {
    const first = menu.querySelector('button');
    if (first) first.focus();
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest ? e.target.closest('.srv-more-btn') : null;
  const menu = btn ? moreMenuOf(btn) : null;
  // the shared menu is open for this ⋯ only when it was this one that opened it
  const wasOpen = !!menu && !menu.hidden && (menu.id !== 'srvMenu' || srvMenuOpener === btn);
  closeMoreMenus();
  if (btn && !wasOpen) openMoreMenu(btn);
}, true);
// the shared menu's items, on the server it was opened for (the click itself has closed it, above)
$('#srvMenu').addEventListener('click', (e) => {
  const item = e.target && e.target.closest ? e.target.closest('button') : null;
  const id = $('#srvMenu').dataset.srvId;
  if (!item || !id) return;
  e.stopPropagation();
  if (item.classList.contains('edit-srv')) openEdit(id);
  else if (item.classList.contains('copy-srv')) copyServerLink(id);
  else if (item.classList.contains('qr-srv')) showServerQr(id);
  else if (item.classList.contains('del-srv')) deleteServer(id);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Esc in the shared menu gives the focus back to the ⋯ that opened it
  const inside = document.activeElement && document.activeElement.closest && document.activeElement.closest('#srvMenu');
  closeMoreMenus();
  if (inside && srvMenuOpener && srvMenuOpener.isConnected) srvMenuOpener.focus();
});
window.addEventListener('scroll', closeMoreMenus, true);
window.addEventListener('resize', closeMoreMenus);
$('#btnImportCancel').onclick = () => { $('#importBox').hidden = true; $('#importText').value = ''; };

// v2rayN-style HTTP proxy share link (`http://[b64creds@]host:port#name`): no
// path, no query. Everything else that starts with http(s):// is a subscription.
// The userinfo is either a standard-alphabet base64 blob (which may contain '/')
// or a plain `user:pass`; the host never contains a '/', so a subscription URL
// with an '@' in its path still fails to match.
// Keep in sync with HTTP_PROXY_LINK in src/main/parser.js.
const HTTP_PROXY_LINK = /^http:\/\/(?:(?:[A-Za-z0-9+/=]+|[^/?#\s@]+)@)?[^/?#\s@]+:\d{1,5}(?:#\S*)?$/i;

/**
 * Text that opens like a JSON document: an object, or an array of them. Only a
 * routing hint — whether it is a config at all is parseMany's call (main side),
 * which also reads a WireGuard `[Interface]` blob first (smartImport checks that
 * before this, so an `[` here is never a .conf).
 */
function looksLikeJsonText(text) {
  // \x7b is "{" — an escape, so the tests that cut functions out of this file by counting braces keep their count
  return /^\s*[\[\x7b]/.test(String(text || ''));
}

/** The first import error's reason, short enough for a toast ('' when there is none). */
function importErrorReason(errors) {
  const e = (errors || [])[0];
  let why = e ? String((e && e.error) || (typeof e === 'string' ? e : '')) : '';
  // a link refused by name (parser.js linkError) carries its i18n key: said in the user's language
  if (e && typeof e === 'object' && e.key && t(e.key) !== e.key) {
    why = Object.entries(e.vars || {}).reduce((s, [k, v]) => s.split('{' + k + '}').join(String(v)), t(e.key));
  }
  return why.length > 140 ? why.slice(0, 137) + '…' : why;
}

/**
 * Smart import: figures out what was pasted and routes it correctly.
 *  - http(s) lines  -> added & fetched as subscriptions (auto-update capable)
 *  - vless/vmess/…  -> imported as servers
 *  - http proxy link -> imported as a server (see HTTP_PROXY_LINK above)
 *  - base64 blob    -> decoded & imported as servers (handled by parseMany)
 *  - JSON config(s) -> sent whole to parseMany (one server per config, or per balancer outbound)
 *  - irnetfree://routing/… -> a routing profile's or a chain's share link: its own preview, then import
 * Mixed input works too (URLs become subs, the rest become servers).
 */
async function smartImport(text, subName = '') {
  text = String(text || '').trim();
  if (!text) return;
  // A routing or chain share link carries servers, chains and a profile in one
  // line: nothing is written before its preview has been seen and accepted.
  if (/^irnetfree:\/\/routing\//i.test(text)) return openRoutingImport(text);
  // A pasted WireGuard .conf is one multi-line config, not a list of links —
  // hand the whole blob to parseMany (main-side) before the per-line split.
  if (/^\s*\[interface\]/im.test(text) && /^\s*\[peer\]/im.test(text)) {
    const res = await window.api.importServers(text);
    state.servers = res.servers;
    if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
    renderServers(); renderPicker(); renderChains(); renderPool();
    const failed = (res.errors || []).length;
    toast(failed ? `${t('t.failed')}: ${res.errors[0].error}` : t('t.wgAdded'), failed ? 'err' : 'ok');
    return;
  }
  // Pasted JSON — one Xray / sing-box config, or an array of them — is one
  // document: it goes to the main process exactly as typed, never split into
  // lines (parseMany reads it before it looks for links).
  if (looksLikeJsonText(text)) {
    const res = await window.api.importServers(text);
    state.servers = res.servers;
    if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
    renderServers(); renderPicker(); renderChains(); renderPool();
    const errCount = (res.errors || []).length;
    const why = importErrorReason(res.errors);
    const added = res.added || 0;
    toast(added ? `${added} ${t('t.serversAdded')}` + (errCount ? ` (${errCount} ${t('t.errors')}${why ? ': ' + why : ''})` : '')
      : (why ? `${t('t.failed')}: ${why}` : t('t.nothingFound')), added ? 'ok' : 'err');
    return;
  }
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const isSubUrl = (l) => /^https?:\/\//i.test(l) && !HTTP_PROXY_LINK.test(l);
  const urlLines = lines.filter(isSubUrl);
  const configText = lines.filter(l => !isSubUrl(l)).join('\n');

  let subCount = 0, subAdded = 0, srvAdded = 0, errCount = 0, firstWhy = '';

  for (const url of urlLines) {
    try { const res = await window.api.addSub(url, subName); subCount++; subAdded += res.added || 0; }
    catch (e) { errCount++; }
  }
  if (urlLines.length) {
    // two reads that do not wait on each other: one round trip instead of two (a router's page)
    const [subs, servers] = await Promise.all([window.api.listSubs(), window.api.listServers()]);
    state.subscriptions = subs;
    state.servers = servers;
  }
  if (configText && /\S/.test(configText)) {
    const res = await window.api.importServers(configText);
    state.servers = res.servers;
    srvAdded = res.added || 0;
    errCount += (res.errors || []).length;
    firstWhy = importErrorReason(res.errors);
  }

  if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
  renderServers(); renderPicker(); renderSubs(); renderChains(); renderPool();

  const parts = [];
  if (subCount) parts.push(`${subCount} ${t('t.subAddedShort')} • ${subAdded} ${t('sub.servers')}`);
  if (srvAdded || (configText && !subCount)) parts.push(`${srvAdded} ${t('t.serversAdded')}`);
  const ok = subCount || srvAdded;
  // the first error's reason rides along: "Clash YAML is not supported — use the
  // subscription link" is the whole point of that refusal
  const msg = (parts.join(' • ') || t('t.nothingFound')) + (errCount ? ` (${errCount} ${t('t.errors')}${firstWhy ? ': ' + firstWhy : ''})` : '');
  toast(msg, ok ? 'ok' : 'err');
  return { subCount, subAdded, srvAdded, errCount };
}

$('#btnImport').onclick = async () => {
  const text = $('#importText').value.trim();
  if (!text) return;
  $('#importHint').textContent = t('t.fetching');
  await smartImport(text);
  $('#importHint').textContent = '';
  $('#importText').value = '';
  $('#importBox').hidden = true;
};

/* Global paste (Ctrl+V) anywhere outside a text field — instantly add whatever
   is on the clipboard (config link OR subscription URL). Makes adding faster. */
document.addEventListener('paste', (e) => {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
  const cd = e.clipboardData || window.clipboardData;
  const text = cd && cd.getData('text');
  if (!text || !text.trim()) return;
  // ignore unrelated clipboard text; a .conf blob counts as importable too, and
  // so does a routing / chain share link (smartImport opens its preview)
  const looksImportable = /^(https?:\/\/|vless:\/\/|vmess:\/\/|trojan:\/\/|ss:\/\/|socks:\/\/|socks5:\/\/|wireguard:\/\/|wg:\/\/|tuic:\/\/|anytls:\/\/|hysteria2:\/\/|hy2:\/\/|irnetfree:\/\/routing\/)/im.test(text.trim())
    || /[A-Za-z0-9+/=]{24,}/.test(text.trim())
    || (/^\s*\[interface\]/im.test(text) && /^\s*\[peer\]/im.test(text))
    || (looksLikeJsonText(text) && text.includes('"outbounds"'));   // an Xray / sing-box config
  if (!looksImportable) return;
  e.preventDefault();
  toast(t('t.pasteDetected'));
  smartImport(text.trim());
});

/*
 * A link opened with the app (src/main/deepLink.js). Anyone can make a browser
 * open one, so each is asked about first, and it never connects. A routing share
 * link has its own preview, which is that question.
 */
async function offerDeepLink(link) {
  if (link.kind === 'routing') return openRoutingImport(link.text);
  const what = link.kind === 'sub' ? link.host : [link.scheme, link.name].filter(Boolean).join(' — ');
  if (!window.confirm(t(link.kind === 'sub' ? 'link.confirmSub' : 'link.confirmConfig').replace('{what}', () => what))) return;
  showView(link.kind === 'sub' ? 'subs' : 'servers');
  await smartImport(link.text, link.kind === 'sub' ? link.name : '');
}
async function takeDeepLinks() {
  if (!window.api.takeDeepLinks) return;
  for (const link of (await window.api.takeDeepLinks()) || []) await offerDeepLink(link);
}

async function deleteServer(id) {
  const index = state.servers.findIndex(s => s.id === id);
  const undo = { record: state.servers[index], index, pings: state.pings[id], selected: state.selectedServerId === id,
    hops: state.chains.map(c => [c.id, (c.members || []).indexOf(id)]).filter(([, at]) => at !== -1) };
  state.servers = await window.api.deleteServer(id);
  delete state.pings[id];
  // the picker falls back to the live connection, the last one made, then the first server (keepSelectionValid)
  if (state.selectedServerId === id) state.selectedServerId = null;
  // prune the deleted server from any named chains
  const inAnyChain = state.chains.some(c => (c.members || []).includes(id));
  if (inAnyChain) {
    state.chains = state.chains.map(c => ({ ...c, members: (c.members || []).filter(x => x !== id) }));
    await window.api.setChains(state.chains);
  }
  renderServers(); renderAdvanced();
  renderPicker();
  renderChains();
  renderPool();
  if (undo.record && window.api.restoreServer) {
    toastAction(t('t.serverDeleted').replace('{name}', () => undo.record.name), t('btn.undo'), () => undoDeleteServer(undo), 'ok');
  }
}

/** The server back where it stood, in the chains it was in, and selected if it was. */
async function undoDeleteServer({ record, index, pings, selected, hops }) {
  // its subscription went in those seconds: it comes back as a config of its own, not one no refresh would ever reach
  const orphan = record.subId && !(state.subscriptions || []).some(s => s.id === record.subId);
  state.servers = await window.api.restoreServer(orphan ? Object.assign({}, record, { subId: undefined }) : record, index);
  if (pings) state.pings[record.id] = pings;
  if (hops.length) {
    state.chains = state.chains.map((c) => {
      const hop = hops.find(([id]) => id === c.id);
      if (!hop || (c.members || []).includes(record.id)) return c;
      const members = (c.members || []).slice();
      members.splice(Math.min(hop[1], members.length), 0, record.id);
      return { ...c, members };
    });
    await window.api.setChains(state.chains);
  }
  if (selected) state.selectedServerId = record.id;
  renderServers(); renderAdvanced();
  renderPicker();
  renderChains();
  renderPool();
}

$('#btnClearServers').onclick = async () => {
  if (!state.servers.length) return;
  if (!window.confirm(t('confirm.clearServers').replace('{n}', () => state.servers.length))) return;
  state.servers = await window.api.clearServers();
  state.pings = {};
  state.selectedServerId = null;
  state.chains = state.chains.map(c => ({ ...c, members: [] }));
  await window.api.setChains(state.chains);
  renderServers();
  renderPicker();
  renderChains();
  renderPool();
  renderAdvanced();   // every target is gone: the rules and the flow tree say so
  toast(t('t.allServersDeleted'));
};

/* ----------------------------- ping ----------------------------- */
// A config's TCP ping can be open even when the config is dead; the REAL delay
// actually dials through the config (a throwaway xray) and times a request — so
// a real-delay number is proof the config truly works. We measure & show BOTH
// everywhere (server cards, picker rows, chain cards).
function setPingPending(id) {
  pingBusy.set(String(id), new Set(['tcp', 'real', 'upload']));
  paintPingsSoon(id);
}

// Mark ONLY the cell of the phase currently being measured, so it's obvious
// whether the download (⏱/↓) or the upload (↑) test is running right now.
function setPhasePending(id, attr) {
  const kind = { 'data-ping': 'tcp', 'data-ping-real': 'real', 'data-ping-up': 'upload' }[attr];
  if (!kind) return;
  const key = String(id);
  if (!pingBusy.has(key)) pingBusy.set(key, new Set());
  pingBusy.get(key).add(kind);
  paintPingsSoon(id);
}

/** Ping ONE target: TCP, then real DOWNLOAD delay, then UPLOAD delay. */
async function pingServer(id) {
  setPingPending(id);
  const tcp = await window.api.pingTcp(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp });
  applyPingDisplays(id);
  setPhasePending(id, 'data-ping-real');           // ← testing download now
  const real = await window.api.pingReal(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  setPhasePending(id, 'data-ping-up');             // ← testing upload now
  const upload = await window.api.pingUpload(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { upload });
  applyPingDisplays(id);
  if (id === state.selectedServerId) renderPicker();
  return { tcp, real, upload };
}

async function pingTcpOnly(id) {
  const tcp = await window.api.pingTcp(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp });
  applyPingDisplays(id);
  return tcp;
}
async function pingRealOnly(id) {
  const real = await window.api.pingReal(id);
  state.pings[id] = Object.assign(state.pings[id] || {}, { real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  return real;
}

/** Ping many: TCP for all in parallel, then real delay for all through ONE
 * throwaway core per engine (see ping:realMany). Falls back to one core per
 * target when the backend is older than this renderer. */
async function pingMany(ids) {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return;
  toast(t('t.pingingAll'));
  ids.forEach(setPingPending);
  await Promise.all(ids.map(pingTcpOnly));
  ids.forEach((id) => setPhasePending(id, 'data-ping-real'));
  if (window.api.pingRealMany) {
    const res = await window.api.pingRealMany(ids);
    for (const id of ids) {
      state.pings[id] = Object.assign(state.pings[id] || {}, { real: (res && res[id]) || { ok: false, error: 'no result' } });
      pingAt[id] = Date.now();
      applyPingDisplays(id);
    }
  } else {
    for (const id of ids) await pingRealOnly(id);
  }
  renderPicker();
  // the list moves once, when the results are all in: not under the pointer while they arrive
  if (state.sortByPing) { rememberPingOrder(); renderServers(); }
  toast(t('t.testDone'), 'ok');
}

$('#btnPingAll').onclick = () => pingMany(state.servers.map(s => s.id));
function paintSortToggle() { $('#btnSortPing').setAttribute('aria-pressed', String(state.sortByPing)); }
$('#btnSortPing').onclick = () => {
  state.sortByPing = !state.sortByPing;
  try { localStorage.setItem('irnf.srvSort', state.sortByPing ? 'ping' : 'list'); } catch { /* only costs the choice */ }
  paintSortToggle();
  rememberPingOrder();
  renderServers();
};
$('#btnClearUsage').onclick = () => clearUsageFor(null);

/* quick ping (home) — fills the TCP ping + Real delay cards for one target */
async function quickPing(id) {
  if (!id || id === ADV_ID || id === POOL_ID || String(id).startsWith(ADV_ID + ':')) return;
  $('#statTcp').textContent = '...';
  $('#statReal').textContent = '...';
  const tcp = await window.api.pingTcp(id);
  $('#statTcp').textContent = tcp.ok ? tcp.ms + 'ms' : (tcp.na ? '—' : t('t.error'));
  const real = await window.api.pingReal(id);
  $('#statReal').textContent = real.ok ? real.ms + 'ms' : t('t.error');
  state.pings[id] = Object.assign(state.pings[id] || {}, { tcp, real });
  pingAt[id] = Date.now();
  applyPingDisplays(id);
  renderPicker();
}
$('#btnQuickPing').onclick = () => {
  const id = state.selectedServerId;
  if (!id) return toast(t('t.noServerSel'), 'err');
  quickPing(id);
};

/* IP check + geo description. `retries` re-tries on failure because a freshly
   connected proxy/chain may need a moment before traffic flows. */
async function checkIp(retries = 0, quiet = false) {
  const current = windowCity.beginCheck();
  if (!current()) return { ok: false };
  $('#statIp').textContent = '...';
  let info = { ok: false };
  for (let i = 0; i <= retries; i++) {
    if (!current()) return { ok: false };
    try { info = await window.api.checkIp(state.connected); }
    catch { info = { ok: false }; }
    if (!current()) return { ok: false };
    if (info.ok) break;
    if (i < retries) await new Promise(r => setTimeout(r, 1300));
  }
  if (info.ok) {
    const flag = flagEmoji(info.countryCode);
    $('#statIp').textContent = `${flag} ${info.ip}`;
    showGeo(info);
    if (!quiet) toast(`IP: ${info.ip} — ${info.country || ''} (${info.isp || ''})`, 'ok');
  } else {
    $('#statIp').textContent = t('t.error');
    hideGeo();
    if (!quiet) toast(t('t.ipFailed') + ': ' + (info.error || ''), 'err');
  }
  return info;
}
$('#btnDiagnostics').onclick = () => window.IRNFDiagnostics.open();
$('#btnCheckIp').onclick = () => checkIp(1);

function showGeo(info) {
  if (windowCity.enabled) return windowCity.show(info);
  const box = $('#connGeo');
  const parts = [info.country, info.city, info.isp].filter(Boolean);
  $('#geoFlag').textContent = flagEmoji(info.countryCode);
  $('#geoText').textContent = parts.length ? parts.join(' • ') : t('geo.unknown');
  box.hidden = false;
}
function hideGeo() {
  $('#connGeo').hidden = true;
  if (windowCity.enabled) windowCity.show(null);
}
