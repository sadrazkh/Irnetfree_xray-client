'use strict';
/*
 * Chains, groups and the pool (plan 03 Part C step C5): the named proxy
 * chains, the chains & groups page, the group editor, the proxy pool, and a
 * group's members live (the box over a group while connected). Moved here
 * unchanged from app.js and loaded right before it. What a chain or a group
 * connects to is built by the hosts (src/main/groups.js, configBuilder.js),
 * not here.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later, from a click.
 */

/* ----------------------------- proxy chains (named, first-class) ----------------------------- */
/**
 * A server by its id — or a group (v1.27) by its, as the record main makes of
 * it (groups.groupRecord, protocol 'group'): a target like a server wherever
 * one is used, while at least one of its members is still here. With none
 * left it is gone, like a deleted server.
 */
function srvById(id) {
  const s = state.servers.find(x => x.id === id);
  if (s) return s;
  const g = (state.groups || []).find(x => x && x.id === id);
  const size = g ? (g.members || []).filter(m => m && state.servers.some(x => x.id === m.id)).length : 0;
  return size ? { id: g.id, name: g.name, protocol: 'group', address: '', port: 0, group: { strategy: g.strategy, size } } : undefined;
}

function newChainId() { return 'chain-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

async function persistChains() {
  // prune missing members; keep order
  state.chains = state.chains.map(c => ({ id: c.id, name: c.name, members: (c.members || []).filter(srvById) }));
  await window.api.setChains(state.chains);
  renderChains();
  renderPicker();   // chains become selectable on home once they have ≥2 hops
  renderAdvanced(); // refresh routing target dropdowns that include chains
  renderPool();     // pool target dropdowns include chains too
}

$('#btnAddChain').onclick = () => {
  const n = state.chains.length + 1;
  const id = newChainId();
  state.chains.push({ id, name: (window.i18n.lang === 'en' ? 'Chain ' : 'زنجیره ') + n, members: [] });
  // a new chain opens: its hops are added from its own pick list
  cgSetOpen('c:' + id, true);
  persistChains();
};

function renderChains() {
  const wrap = $('#chainsWrap');
  if (!wrap) return;
  // where each pick list was scrolled to: an added hop draws every card again
  const scrolls = {};
  for (const l of $$('#chainsWrap .cg-picker-list')) if (l.dataset.chain && l.scrollTop) scrolls[l.dataset.chain] = l.scrollTop;
  wrap.innerHTML = '';
  const empty = $('#chainsEmpty');
  if (empty) empty.hidden = state.chains.length > 0;
  cgAutoOpen();
  const lists = [];

  state.chains.forEach((chain) => {
    chain.members = (chain.members || []).filter(srvById);
    const card = document.createElement('div');
    card.className = 'card chain-card cg-card';
    card.dataset.chainId = chain.id;   // the routing page's flow tree opens a chain by it

    const tl = pingResultLabel((state.pings[chain.id] || {}).tcp);
    const rl = pingResultLabel((state.pings[chain.id] || {}).real);
    const ready = chain.members.length >= 2;
    // its share link comes with routing profiles (the same back end writes both)
    const share = Array.isArray(state.profiles)
      ? `<button class="icon-btn ch-share" title="${escapeHtml(t('rp.copyLink'))}" aria-label="${escapeHtml(t('rp.copyLink'))}"${ready ? '' : ' disabled'}>🔗</button>`
      : '';

    // v1.28: the head is the whole card when folded — its name, a line of its hops, its readings and buttons
    card.innerHTML = `
      <div class="chain-card-head">
        <button class="cg-chev" type="button" title="${escapeHtml(t('cg.toggle'))}" aria-label="${escapeHtml(t('cg.toggle'))}" aria-expanded="false">◀</button>
        <span class="proto-badge proto-chain">⛓</span>
        <div class="cg-title">
          <input class="input chain-name" value="${escapeHtml(chain.name)}" />
          <span class="cg-sum"></span>
        </div>
        <span class="chain-pings">
          <span class="pi-ping-ico" title="${escapeHtml(t('ping.tcp'))}">⚡</span><span class="chain-ping ${tl.cls}" data-pbase="chain-ping" data-ping="${escapeHtml(chain.id)}">${tl.txt}</span>
          <span class="pi-ping-ico" title="${escapeHtml(t('ping.real'))}">⏱</span><span class="chain-ping ${rl.cls}" data-pbase="chain-ping" data-ping-real="${escapeHtml(chain.id)}">${rl.txt}</span>
        </span>
        <span class="srv-usage" data-usage="chain:${escapeHtml(chain.id)}" title="${escapeHtml(t('srv.usage'))}">${usageLabel('chain:' + chain.id)}</span>
        <div class="chain-card-actions">
          <button class="icon-btn ch-ping" title="${escapeHtml(t('chain.ping'))}">⚡</button>
          <button class="icon-btn ch-connect" title="${escapeHtml(t('power.connect'))}"${ready ? '' : ' disabled'}>▶</button>
          ${share}
          <button class="icon-btn ch-del" title="${escapeHtml(t('chain.delete'))}">🗑</button>
        </div>
      </div>
      <div class="cg-body">
        <div class="chain-flow">
          <div class="flow-node fixed">${escapeHtml(t('chain.client'))}</div>
          <span class="flow-arrow">→</span>
          <div class="chain-nodes"></div>
          <span class="flow-arrow">→</span>
          <div class="flow-node fixed">${escapeHtml(t('chain.internet'))}</div>
        </div>
        <div class="chain-min ${ready ? '' : 'warn'}">${escapeHtml(ready ? '' : t('chain.empty'))}</div>
        <div class="cg-picker">
          <div class="cg-picker-head">
            <span class="field-label">${escapeHtml(t('chain.available'))}</span>
            <input class="input cg-search" dir="auto" placeholder="${escapeHtml(t('ss.search'))}" aria-label="${escapeHtml(t('chain.available'))}" />
          </div>
          <div class="cg-picker-list"></div>
        </div>
      </div>`;
    cgWireHead(card, card.querySelector('.chain-card-head'), 'c:' + chain.id);
    cgChainSum(card.querySelector('.cg-sum'), chain);

    // name edit
    const nameInput = card.querySelector('.chain-name');
    nameInput.onchange = () => { chain.name = nameInput.value.trim() || chain.name; persistChains(); };

    // actions
    card.querySelector('.ch-ping').onclick = () => pingServer(chain.id);
    connectGlyph(card.querySelector('.ch-connect')).onclick = () => { if (ready) connect(chain.id); };
    const shareBtn = card.querySelector('.ch-share');
    if (shareBtn) shareBtn.onclick = () => { if (ready) shareRouting('chain', chain.id); };
    card.querySelector('.ch-del').onclick = () => {
      state.chains = state.chains.filter(c => c.id !== chain.id);
      if (state.selectedServerId === chain.id) state.selectedServerId = null;
      persistChains();
    };

    // ordered member nodes (draggable)
    const nodes = card.querySelector('.chain-nodes');
    chain.members.forEach((id, idx) => {
      const s = srvById(id);
      const grp = s.protocol === 'group';   // a group (v1.27) as a hop: «⧉ name»
      const node = document.createElement('div');
      node.className = 'flow-node chain-node';
      node.draggable = true;
      node.dataset.idx = idx;
      node.innerHTML = `
        <span class="proto-badge proto-${escapeHtml(s.protocol)}">${escapeHtml(grp ? '⧉' : s.protocol)}</span>
        <span class="cn-name">${escapeHtml(s.name)}</span>
        <button class="cn-remove" title="${escapeHtml(t('chain.removeHop'))}">✕</button>`;
      node.querySelector('.cn-remove').onclick = (e) => { e.stopPropagation(); chain.members.splice(idx, 1); persistChains(); };
      // the hop carries its chain: one dropped on another chain's card must not reorder that chain
      // (the bare index did — it was spliced out of whichever chain it landed on)
      node.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('application/x-irnetfree-hop', JSON.stringify({ chain: chain.id, idx }));
        e.dataTransfer.effectAllowed = 'move';
        node.classList.add('dragging');
      });
      node.addEventListener('dragend', () => node.classList.remove('dragging'));
      // only a hop may be dropped here (text dragged in from elsewhere is not)
      node.addEventListener('dragover', (e) => { if (Array.from(e.dataTransfer.types || []).includes('application/x-irnetfree-hop')) e.preventDefault(); });
      node.addEventListener('drop', (e) => {
        e.preventDefault();
        let hop = null;
        try { hop = JSON.parse(e.dataTransfer.getData('application/x-irnetfree-hop') || 'null'); } catch { hop = null; }
        if (!hop || hop.chain !== chain.id) return;
        const from = Number(hop.idx);
        if (!Number.isInteger(from) || from < 0 || from >= chain.members.length || from === idx) return;
        const [moved] = chain.members.splice(from, 1);
        chain.members.splice(idx, 0, moved);
        persistChains();
      });
      nodes.appendChild(node);
      if (idx < chain.members.length - 1) {
        const arrow = document.createElement('span');
        arrow.className = 'flow-arrow small';
        arrow.textContent = '→';
        nodes.appendChild(arrow);
      }
    });
    if (!chain.members.length) {
      const ph = document.createElement('div');
      ph.className = 'chain-nodes-empty';
      ph.textContent = t('chain.addFromBelow');
      nodes.appendChild(ph);
    }

    // «افزودن حلقه» (v1.28): every server by where it came from, then the groups —
    // a hop like a server, while a member of each is here; one already in THIS
    // chain is dimmed. Its own scroll, so a long list never stretches the page.
    const list = card.querySelector('.cg-picker-list');
    const search = card.querySelector('.cg-search');
    list.dataset.chain = chain.id;
    search.value = cgSearch[chain.id] || '';
    const fill = () => cgFillPicker(list, {
      query: search.value, withGroups: true,
      isIn: (id) => chain.members.includes(id), inText: t('cg.inChain'),
      onPick: (id) => { if (!chain.members.includes(id)) { chain.members.push(id); persistChains(); } }
    });
    search.oninput = () => { cgSearch[chain.id] = search.value; fill(); };
    // filled when the card is open (cgPaintCard, below and whenever it opens): a folded
    // card's list of every server was built for nobody, for every chain on each redraw
    list.cgFill = fill;
    lists.push(list);

    wrap.appendChild(card);
    cgPaintCard(card);
  });
  // once every card is in: a scroll set before then would lay out half a page
  for (const l of lists) if (scrolls[l.dataset.chain]) l.scrollTop = scrolls[l.dataset.chain];
  // the page's other half: the groups, whose members are servers too
  renderGroups();
}

/* ----------------------------- the chains & groups page (v1.28) ----------------------------- */
// .superpowers/sdd/groups-ui/design.md §1 and the approved sample (mockups/chains-groups.html):
// two tabs with their counts, the head button following the tab, open / close all; every
// chain and group card folds to its head — chevron, name, a one-line summary, its readings
// and buttons. The tab, each card's state and the pick list's folds are remembered in this
// window (localStorage, as the Servers page's folds are). The card of what is connected
// opens by itself — a group's too, once it runs — and stays as the user leaves it after.

/** The page's choices: { tab, open: { 'c:<chain id>' | 'g:<group id>': open? }, pick: { pile key: folded? } }. */
const CG_KEY = 'irnetfree.chainsGroups';
const cgState = loadCgState();
/** What the search of each chain's pick list holds (by chain id): it survives the redraw an added hop makes. */
const cgSearch = {};
function loadCgState() {
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const flags = (v) => { const out = {}; for (const [k, b] of Object.entries(obj(v))) if (typeof b === 'boolean') out[k] = b; return out; };
  try {
    const v = obj(JSON.parse(localStorage.getItem(CG_KEY) || '{}'));
    return { tab: v.tab === 'groups' ? 'groups' : 'chains', open: flags(v.open), pick: flags(v.pick) };
  } catch { return { tab: 'chains', open: {}, pick: {} }; }
}
function saveCgState() {
  try { localStorage.setItem(CG_KEY, JSON.stringify(cgState)); } catch { /* only costs remembering it */ }
}

/** Groups need a back end that stores them (groups:set): without one there is no groups tab. */
function cgCanGroups() { return !!(window.api && typeof window.api.setGroups === 'function'); }

/** The tab on show — the other one when an extension (modules.js) leaves only it. */
function cgTab() {
  const off = state.modsOff || {};
  const groups = cgCanGroups() && !off.groups;
  return groups && (cgState.tab === 'groups' || off.chains) ? 'groups' : 'chains';
}

/** The tabs (active, their counts — Persian digits in Persian), the pane of the one on show and its head button. */
function cgApplyTab() {
  const tab = cgTab();
  for (const [id, name] of [['cgTabChains', 'chains'], ['cgTabGroups', 'groups']]) {
    const b = $('#' + id);
    if (!b) continue;
    b.classList.toggle('active', tab === name);
    b.setAttribute('aria-selected', String(tab === name));
  }
  const show = (id, on) => { const el = $('#' + id); if (el) el.hidden = !on; };
  show('cgTabGroups', cgCanGroups());
  show('cgPaneChains', tab === 'chains');
  show('cgPaneGroups', tab === 'groups');
  show('btnAddChain', tab === 'chains');
  show('btnAddGroup', tab === 'groups');
  const count = (id, n) => { const el = $('#' + id); if (el) el.textContent = warpNum(n); };
  count('cgCountChains', (state.chains || []).length);
  count('cgCountGroups', (state.groups || []).length);
}

function cgSetTab(tab) {
  cgState.tab = tab === 'groups' ? 'groups' : 'chains';
  saveCgState();
  cgApplyTab();
}

/** Is card `key` open — what the user left it at; folded until opened. */
function cgIsOpen(key) { return cgState.open[key] === true; }

/** The card of `key` on screen, if drawn. */
function cgCardOf(key) {
  const id = String(key).slice(2);
  return String(key).startsWith('g:')
    ? $$('#groupsWrap .cg-card').find(c => c.dataset.groupId === id) || null
    : $$('#chainsWrap .cg-card').find(c => c.dataset.chainId === id) || null;
}

/** A card shows its state: open or folded to its head, and its chevron says which. */
function cgPaintCard(card) {
  if (!card) return;
  const open = cgIsOpen(card.dataset.cg);
  card.classList.toggle('open', open);
  const chev = card.querySelector('.cg-chev');
  if (chev) chev.setAttribute('aria-expanded', String(open));
  // a chain's pick list is filled the first time its card is open (renderChains leaves a folded one empty)
  const list = open ? card.querySelector('.cg-picker-list') : null;
  if (list && list.cgFill && !list.firstChild) list.cgFill();
}

/** Every card on the page shows its state. */
function cgPaintAll() {
  for (const c of $$('#chainsWrap .cg-card')) cgPaintCard(c);
  for (const c of $$('#groupsWrap .cg-card')) cgPaintCard(c);
}

/** Open or fold card `key`; remembered, and the card on screen follows. */
function cgSetOpen(key, open) {
  cgState.open[key] = !!open;
  saveCgState();
  cgPaintCard(cgCardOf(key));
}

/** «همه را باز کن» / «همه را ببند»: every card of the tab on show. */
function cgAll(open) {
  const wrap = cgTab() === 'groups' ? '#groupsWrap' : '#chainsWrap';
  for (const card of $$(wrap + ' .cg-card')) cgState.open[card.dataset.cg] = !!open;
  saveCgState();
  cgPaintAll();
}

/** The way to one card from elsewhere (the flow, its box): its tab, the card open. */
function cgReveal(tab, key) {
  cgSetTab(tab);
  cgSetOpen(key, true);
}

/** Forget the cards of chains and groups that are gone. */
function cgPrune() {
  const here = new Set((state.chains || []).map(c => 'c:' + c.id).concat((state.groups || []).filter(Boolean).map(g => 'g:' + g.id)));
  let gone = false;
  for (const k of Object.keys(cgState.open)) if (!here.has(k)) { delete cgState.open[k]; gone = true; }
  if (gone) saveCgState();
}

let cgConnKey = null;              // the connection the cards in use were opened for
const cgOpened = new Set();        // …and the cards it has opened by itself

/**
 * The owner's choice: the card of what is connected opens by itself — the chain
 * or group connected, and any group that runs (a rule's target, a hop, a base) —
 * once per connection. Closed again by hand, it stays closed until the next one.
 */
function cgAutoOpen() {
  const k = state.connected && state.activeServerId ? String(state.activeServerId) : null;
  if (k !== cgConnKey) { cgConnKey = k; cgOpened.clear(); }
  if (!k) return;
  const keys = [];
  if ((state.chains || []).some(c => c.id === k)) keys.push('c:' + k);
  if (grpById(k)) keys.push('g:' + k);
  for (const g of gmLive) if (g && grpById(g.groupId)) keys.push('g:' + g.groupId);
  let changed = false;
  for (const key of keys) {
    if (cgOpened.has(key)) continue;
    cgOpened.add(key);
    if (cgState.open[key] !== true) { cgState.open[key] = true; changed = true; }
  }
  if (changed) { saveCgState(); cgPaintAll(); }
}

/** A card's head folds it: a click anywhere on it but its buttons (the chevron is one of it), the name being typed or a link. */
function cgWireHead(card, head, key) {
  card.dataset.cg = key;
  head.onclick = (e) => {
    for (let n = e && e.target; n && n !== head; n = n.parentNode) {
      const tag = String(n.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'A' || (tag === 'BUTTON' && !(n.classList && n.classList.contains('cg-chev')))) return;
    }
    cgSetOpen(key, !cgIsOpen(key));
  };
}

/** A chain's hops on one line, in the reading direction: «A ← ⧉ G ← B»; none yet, said. */
function cgChainSum(el, chain) {
  if (!el) return;
  el.textContent = '';
  const hops = chainMembers(chain);
  if (!hops.length) { el.textContent = t('cg.noHops'); return; }
  hops.forEach((s, i) => {
    if (i) el.append(' ' + flowArrow() + ' ');
    el.appendChild(edNode('b', { text: (s.protocol === 'group' ? '⧉ ' : '') + s.name }));
  });
}

/**
 * Fill a pick list — the chain editor's «افزودن حلقه», the group editor's «+ کانفیگ» —
 * in piles like the Servers page: the hand-added configs, each subscription by
 * its name, then the groups (`o.withGroups`). A pile's fold is remembered
 * (cgState.pick); a subscription starts folded when there is more than one pile,
 * the rest open; a folded pile builds no rows. A search shows only what matches
 * — by name or address — and unfolds the piles that hold it.
 *   o.isIn(id)   a row already in: dimmed, saying `o.inText`
 *   o.skip(id)   a row not offered at all
 *   o.onPick(id) one picked
 *   o.empty      what to say when there is nothing to offer
 * → how many rows match.
 */
function cgFillPicker(list, o) {
  list.textContent = '';
  const q = String(o.query || '').trim().toLowerCase();
  const piles = serverGroups().map(g => ({ key: groupKey(g.id), name: g.name, ico: g.id ? '🔗' : '✎', items: g.items }));
  // the groups only with their extension installed (modules.js); a hop already in stays in its chain
  if (o.withGroups && !(state.modsOff || {}).groups) piles.push({ key: 'groups', name: t('grp.title'), ico: '⧉', items: (state.groups || []).map(g => srvById(g && g.id)).filter(Boolean) });
  const offer = piles.map(p => Object.assign(p, { items: p.items.filter(s => !(o.skip && o.skip(s.id))) })).filter(p => p.items.length);
  if (!offer.length) {
    list.appendChild(edNode('div', { class: 'empty small', text: o.empty || t('grp.noServers') }));
    return 0;
  }
  const match = (s) => !q || String(s.name || '').toLowerCase().includes(q) || String(s.address || '').toLowerCase().includes(q);
  let shown = 0;
  for (const p of offer) {
    const items = p.items.filter(match);
    if (!items.length) continue;
    shown += items.length;
    list.appendChild(cgPile(p, items, offer.length > 1, !!q, o));
  }
  if (!shown) list.appendChild(edNode('div', { class: 'empty small', text: t('ss.none') }));
  return shown;
}

/** One pile of a pick list: its head folds it (a button with aria-expanded, its count always on it). */
function cgPile(p, items, many, searching, o) {
  const kept = cgState.pick[p.key];
  const folded = !searching && (typeof kept === 'boolean' ? kept : many && p.key.startsWith('sub:'));
  const wrap = edNode('div', { class: 'srv-group' + (folded ? ' folded' : ''), 'data-group': p.key });
  const toggle = edNode('button', { type: 'button', class: 'srv-group-toggle', title: t('srv.groupToggle'), 'aria-expanded': String(!folded) }, [
    edNode('span', { class: 'srv-group-chev', 'aria-hidden': 'true', text: '▾' }),
    edNode('span', { class: 'srv-group-ico', 'aria-hidden': 'true', text: p.ico }),
    edNode('span', { class: 'srv-group-name', text: p.name }),
    edNode('span', { class: 'srv-group-count', text: String(items.length) })]);
  const body = edNode('div', { class: 'srv-group-body' });
  body.hidden = folded;
  const fill = () => { for (const s of items) body.appendChild(cgPickRow(s, o)); };
  if (!folded) fill();
  toggle.onclick = () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    // a fold made while searching is the search's, not remembered
    if (!searching) { cgState.pick[p.key] = !open; saveCgState(); }
    toggle.setAttribute('aria-expanded', String(open));
    wrap.classList.toggle('folded', !open);
    body.hidden = !open;
    if (open && !body.children.length) fill();
  };
  wrap.append(edNode('div', { class: 'srv-group-head' }, [toggle]), body);
  return wrap;
}

/** One row of a pick list: its badge, name and address (a group: how many configs), «+ افزودن» — or dimmed, already in. */
function cgPickRow(s, o) {
  const grp = s.protocol === 'group';
  const inside = !!(o.isIn && o.isIn(s.id));
  const addr = grp ? grpCountText(s.group.size) : grpAddrText(null, s);
  const add = edNode('button', { type: 'button', class: 'cg-add', disabled: inside, text: inside ? o.inText : t('cg.add') });
  const row = edNode('div', { class: 'cg-pick' + (inside ? ' in' : ''), 'data-srv': s.id }, [
    edNode('span', { class: 'proto-badge proto-' + s.protocol, text: grp ? '⧉' : s.protocol }),
    edNode('span', { class: 'srv-name', text: s.name }),
    addr ? edNode('span', { class: 'cg-addr' + (grp ? ' ui' : ''), dir: grp ? null : 'ltr', text: addr }) : null,
    add]);
  // the whole row picks (its button is the keyboard's way in): one already in, nothing
  if (!inside) row.onclick = () => o.onPick(s.id);
  return row;
}

/** A server's card on the Servers page — its pile unfolded, scrolled to and lit up for a moment (a group member's row, the flow's box). */
function revealServer(id) {
  const s = state.servers.find(x => x.id === id);
  if (!s) return false;
  showView('servers');
  const key = groupKey(s.subId);
  if (foldedGroups.has(key)) { setGroupFolded(key, false); renderServers(); }
  flushCards();   // its card may be in a slice still to come
  flashInto($$('#serverList .server-card').find(c => c.dataset.srvId === id) || null);
  return true;
}

/* ----------------------------- groups (v1.27): several configs used as one ----------------------------- */
// .superpowers/sdd/groups/design.md §1 and §5. A group is several saved servers
// used together as one config: each new connection goes out through one member
// (round-robin unless the group says otherwise) and a member that is down is
// skipped. Its id is a target like a server id everywhere (srvById) — the home
// picker, advanced routing, a profile's base, the pool, a chain's hop. Main
// stores the list (groups:set); a member may carry its own address, the same
// server dialled at a clean IP with its SNI and Host kept.

/** The three ways a group spreads the connections; anything else is the first. */
const GROUP_STRATEGIES = ['roundRobin', 'leastPing', 'random'];

/** A member as §1 stores it: its server's id, and the address (and port) it is dialled at when it has its own. */
function grpMember(m) {
  const out = { id: String(m.id) };
  const address = String(m.address == null ? '' : m.address).trim();
  if (address) {
    out.address = address;
    const port = Number(m.port);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) out.port = port;
  }
  return out;
}

/** A group as §1 stores it — { id, name, strategy, members } and nothing else; null for something that is not one. */
function normalizeUiGroup(g) {
  if (!g || typeof g !== 'object' || !g.id) return null;
  return {
    id: String(g.id),
    name: String(g.name == null ? '' : g.name),
    strategy: GROUP_STRATEGIES.includes(g.strategy) ? g.strategy : 'roundRobin',
    members: (Array.isArray(g.members) ? g.members : []).filter(m => m && typeof m === 'object' && m.id).map(grpMember),
    // the config its traffic takes when no member answers (a WARP, say); none: the first member
    ...(g.fallback ? { fallback: String(g.fallback) } : {})
  };
}

/** The groups, from init's data when main sends them there, else asked for; [] on a back end without them. */
async function loadGroups(data) {
  const clean = (list) => list.map(normalizeUiGroup).filter(Boolean);
  if (data && Array.isArray(data.groups)) return clean(data.groups);
  if (!window.api || typeof window.api.listGroups !== 'function') return [];
  try {
    const list = await window.api.listGroups();
    return Array.isArray(list) ? clean(list) : [];
  } catch { return []; }
}

function newGroupId() { return 'grp-' + Date.now().toString(36) + Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0'); }

function grpById(id) { return (state.groups || []).find(g => g && g.id === id) || null; }

/** «n configs», the number in Persian digits in Persian. */
function grpCountText(n) { return n === 1 ? t('grp.countOne') : t('grp.count').replace('{n}', () => warpNum(n)); }

/** The members whose server is still here. */
function grpLive(g) { return ((g && g.members) || []).filter(m => state.servers.some(s => s.id === m.id)); }

/** Where a member is dialled, as one would type it: its own address (and port) — else its server's. */
function grpAddrText(m, s) {
  const own = !!(m && m.address);
  const host = String(own ? m.address : (s && s.address) || '');
  const port = own ? m.port : s && s.port;
  if (!host) return '';
  return port ? (host.includes(':') ? '[' + host + ']' : host) + ':' + port : host;
}

/** A group's configs in words, for a tooltip: «name», or «name @ address» for a member with its own address. */
function grpMemberNames(id) {
  return grpLive(grpById(id)).map((m) => {
    const s = state.servers.find(x => x.id === m.id);
    return s.name + (m.address ? ' @ ' + grpAddrText(m, s) : '');
  }).join(' · ');
}

/** Home's line for a selected group: «⧉ name (n configs · how it spreads them)». */
function grpConnText(id) {
  const g = grpById(id);
  if (!g) return t('conn.noServer');
  return '⧉ ' + g.name + ' (' + grpCountText(grpLive(g).length) + ' · ' + t('grp.st.' + g.strategy) + ')';
}

/** The groups' cards — hidden, with their tab, on a back end that cannot store them (no groups:set); then the page's tabs and counts. */
function renderGroups() {
  const wrap = $('#groupsWrap');
  if (!wrap) return;
  const section = $('#groupsSection');
  if (section) section.hidden = !cgCanGroups();
  wrap.innerHTML = '';
  const empty = $('#groupsEmpty');
  if (empty) empty.hidden = (state.groups || []).length > 0;
  for (const g of state.groups || []) wrap.appendChild(groupCard(g));
  cgPrune();
  cgApplyTab();
}

/**
 * One group's card: ⧉ its name, how many configs and how it spreads them —
 * while it runs, its speed and a bar of each config's share — its delay; ping,
 * connect, edit, delete. Opened: a row per config (v1.28, design §1) — the
 * core's health check as a dot, its name and the address it is dialled at, and
 * while it runs its own speed, the check's delay and its share; one that does
 * not answer in red, one whose server is gone in grey. A row goes to its server.
 */
function groupCard(g) {
  const live = grpLive(g);
  const ready = live.length > 0;
  const p = state.pings[g.id] || {};
  const rl = pingResultLabel(p.real);
  const ul = pingResultLabel(p.upload);
  const reading = (ico, key, attr, l) => [edNode('span', { class: 'pi-ping-ico', title: t(key), text: ico }),
    edNode('span', { class: 'chain-ping' + (l.cls ? ' ' + l.cls : ''), 'data-pbase': 'chain-ping', [attr]: g.id, text: l.txt })];
  const usage = edNode('span', { class: 'srv-usage', 'data-usage': g.id, title: t('srv.usage') });
  usage.innerHTML = usageLabel(g.id);
  const btn = (cls, ico, key, off) => edNode('button', { type: 'button', class: 'icon-btn ' + cls, title: t(key), 'aria-label': t(key), disabled: !!off, text: ico });
  const ping = btn('ch-ping grp-ping', '⚡', 'grp.ping', !ready);
  const go = connectGlyph(btn('ch-connect', '▶', 'power.connect', !ready));
  const edit = btn('grp-edit', '✎', 'grp.edit');
  const del = btn('ch-del grp-del', '🗑', 'grp.delete');
  ping.onclick = () => { if (ready) pingServer(g.id); };
  go.onclick = () => { if (ready) connect(g.id); };
  edit.onclick = () => openGroupEditor(g.id);
  del.onclick = () => deleteGroup(g.id);
  // a group has no TCP handshake of its own (ping:tcp answers na): its real delay and its upload
  const chev = edNode('button', { type: 'button', class: 'cg-chev', title: t('cg.toggle'), 'aria-label': t('cg.toggle'), 'aria-expanded': 'false', text: '◀' });
  // while it runs: its speed, and a bar of each config's share (gmFillCard)
  const liveLine = edNode('div', { class: 'gm-live', dir: 'ltr' }, [edNode('span', { class: 'dn' }), edNode('span', { class: 'up' }),
    edNode('span', { class: 'gm-bar', 'aria-hidden': 'true' })]);
  liveLine.hidden = true;
  const head = edNode('div', { class: 'chain-card-head' }, [
    chev,
    edNode('span', { class: 'proto-badge proto-group', text: '⧉' }),
    edNode('div', { class: 'cg-title' }, [
      edNode('span', { class: 'grp-name', text: g.name || '—' }),
      edNode('span', { class: 'grp-meta', text: grpCountText(live.length) + ' · ' + t('grp.st.' + g.strategy) })]),
    liveLine,
    edNode('span', { class: 'chain-pings' }, [...reading('⏱', 'ping.real', 'data-ping-real', rl), ...reading('↑', 'ping.upload', 'data-ping-up', ul)]),
    usage,
    edNode('div', { class: 'chain-card-actions' }, [ping, go, edit, del])]);
  const members = edNode('div', { class: 'gm-list' }, g.members.map(gmCardRow));
  const body = edNode('div', { class: 'cg-body' }, [members,
    ready ? null : edNode('div', { class: 'chain-min warn', text: t(g.members.length ? 'grp.noneLive' : 'grp.noMembers') })]);
  const card = edNode('div', { class: 'card chain-card grp-card cg-card' + (ready ? '' : ' grp-dead') }, [head, body]);
  card.dataset.groupId = g.id;   // the routing page's flow tree opens a group by it
  cgWireHead(card, head, 'g:' + g.id);
  gmFillCard(card, g);
  cgPaintCard(card);
  return card;
}

/** A group's card on the chains & groups page — its tab, the card open (the flow tree's click on a group, the flow's box). */
function openGroupCard(gid) {
  showView('chain');
  cgReveal('groups', 'g:' + gid);
  flashInto($$('#groupsWrap .grp-card').find(c => c.dataset.groupId === gid) || null, '.grp-edit');
}

/** Everything that lists targets, drawn again: the chains (a group is a hop) and the groups, the picker, routing, the pool, home's line. */
function afterGroupsChanged() {
  renderChains();
  renderPicker();
  renderAdvanced();
  renderPool();
  refreshConnLabels();
}

/**
 * Write the list (groups:set, §1's shape) and take the back end's answer — the
 * list as saved, normalized — as the truth. A refusal is said; the lists stay
 * as they were. Resolves to whether it was saved.
 */
async function persistGroups(list) {
  const payload = list.map(normalizeUiGroup).filter(Boolean);
  let res;
  try { res = await window.api.setGroups(payload); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
  if (res && !Array.isArray(res) && res.ok === false) {
    toast(t('grp.err.save').replace('{msg}', () => res.error || '—'), 'err');
    return false;
  }
  const saved = Array.isArray(res) ? res : res && Array.isArray(res.groups) ? res.groups : payload;
  state.groups = saved.map(normalizeUiGroup).filter(Boolean);
  afterGroupsChanged();
  // a group the live connection dials, edited: the banner says it waits for a reconnect ('groups')
  if (state.connected && window.api.pendingReconnect) {
    try { const keys = await window.api.pendingReconnect(); if (Array.isArray(keys)) setPending(keys); } catch { /* the banner stays as it was */ }
  }
  return true;
}

/** Delete a group, once the user says so: it leaves the chains that hold it (as a deleted server does); a selection or target of it falls back. */
async function deleteGroup(id) {
  const g = grpById(id);
  if (!g || !window.confirm(t('grp.confirmDelete').replace('{name}', () => g.name))) return false;
  if (state.chains.some(c => (c.members || []).includes(id))) {
    state.chains = state.chains.map(c => ({ ...c, members: (c.members || []).filter(x => x !== id) }));
    await window.api.setChains(state.chains);
  }
  if (state.selectedServerId === id) state.selectedServerId = null;
  delete state.pings[id];
  const ok = await persistGroups(state.groups.filter(x => x.id !== id));
  if (ok) toast(t('grp.deleted'), 'ok');
  return ok;
}

/* the editor: a dialog over one draft — Save writes it, Cancel forgets it */
let grpForm = null;

function grpShown() { const m = $('#grpModal'); return !!m && !m.hidden; }

/** The editor on group `id`, or on a new one (`id` null): roundRobin, no configs yet. */
function openGroupEditor(id) {
  const g = id ? grpById(id) : null;
  grpForm = {
    id: g ? g.id : null,
    name: g ? g.name : t('grp.newName').replace('{n}', () => warpNum((state.groups || []).length + 1)),
    strategy: g ? g.strategy : 'roundRobin',
    members: g ? g.members.map(m => Object.assign({}, m)) : [],
    fallback: g ? g.fallback || '' : '',
    panel: null, search: '', ipServer: '', ipText: '', ipNote: '', error: ''
  };
  $('#grpModal').hidden = false;
  renderGroupEditor();
}

function closeGroupEditor() { $('#grpModal').hidden = true; grpForm = null; }

/** An IPv4 address, four numbers of 0-255. */
function grpIsV4(h) { return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) && h.split('.').every(n => Number(n) <= 255); }

/** An IPv6 address, as the URL parser reads one. */
function grpIsV6(h) {
  if (!/^[0-9A-Fa-f:.]+$/.test(h) || !h.includes(':')) return false;
  try { new URL('http://[' + h + ']/'); return true; } catch { return false; }
}

/** A host name: dotted labels of letters, digits and dashes, a top label that is not a number. */
function grpIsHost(h) {
  return h.length <= 253 && /^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.?$/.test(h);
}

/** One line of the clean-IP box: { address, port? } — `ip`, `ip:port`, `[v6]:port`, a bare v6, a host name (and :port); null for a blank line, false for one that is none of these. */
function grpParseAddress(line) {
  const s = String(line == null ? '' : line).trim();
  if (!s) return null;
  let host = s, port = '';
  const colons = (s.match(/:/g) || []).length;
  const v6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(s);
  const hp = /^([^:\s]+):(\d{1,5})$/.exec(s);
  if (v6) { host = v6[1]; port = v6[2] || ''; if (!grpIsV6(host)) return false; }
  else if (colons > 1) { if (!grpIsV6(s)) return false; }
  else if (colons === 1) { if (!hp) return false; host = hp[1]; port = hp[2]; }
  if (!host.includes(':') && !grpIsV4(host) && !grpIsHost(host)) return false;
  if (port && !(Number(port) >= 1 && Number(port) <= 65535)) return false;
  return port ? { address: host, port: Number(port) } : { address: host };
}

/** The clean-IP box read: an address for each line it can read (with its line), and the numbers of the lines it cannot — blank lines count, as the user sees them. */
function grpParseAddresses(text) {
  const items = [], bad = [];
  String(text == null ? '' : text).split(/\r?\n/).forEach((l, i) => {
    const a = grpParseAddress(l);
    if (a === false) bad.push(i + 1);
    else if (a) items.push(Object.assign({ line: i + 1 }, a));
  });
  return { items, bad };
}

/** «+ IP تمیز»: one member for each address read, on the server picked — the same one twice is not added; a line that cannot be read stays in the box, said by its number. */
function grpAddIps(f) {
  const id = f.ipServer;
  if (!state.servers.some(s => s.id === id)) return;
  const r = grpParseAddresses(f.ipText);
  const lines = String(f.ipText).split(/\r?\n/);
  let added = 0, dup = 0;
  for (const a of r.items) {
    const m = grpMember({ id, address: a.address, port: a.port });
    if (f.members.some(x => x.id === m.id && x.address === m.address && (x.port || 0) === (m.port || 0))) { dup++; continue; }
    f.members.push(m);
    added++;
  }
  f.ipText = r.bad.map(n => lines[n - 1]).join('\n');
  f.ipNote = [
    added ? t('grp.ipsAdded').replace('{n}', () => warpNum(added)) : '',
    dup ? t('grp.ipsDup').replace('{n}', () => warpNum(dup)) : '',
    r.bad.length ? t('grp.ipsNotAdded').replace('{lines}', () => r.bad.map(warpNum).join(window.i18n && window.i18n.lang === 'fa' ? '، ' : ', ')) : ''
  ].filter(Boolean).join(' ');
  f.error = '';
  renderGroupEditor();
}

/** The name, as a field of the dialog. */
function grpNameNode(f) {
  const inp = edNode('input', { class: 'input', id: 'grp-name', dir: 'auto', autocomplete: 'off', spellcheck: 'false' });
  inp.value = f.name;
  inp.oninput = () => { f.name = inp.value; };
  return edNode('div', { class: 'grp-field' }, [edNode('label', { class: 'field-label', for: 'grp-name', text: t('grp.name') }), inp]);
}

/** How it spreads the connections: three cards, each with its one line. */
function grpStrategyNode(f) {
  const box = edNode('div', { class: 'ed-http three grp-strats', role: 'radiogroup', 'aria-label': t('grp.strategy') });
  for (const id of GROUP_STRATEGIES) {
    const on = f.strategy === id;
    const b = edNode('button', { type: 'button', class: 'ed-http-opt' + (on ? ' on' : ''), role: 'radio', 'aria-checked': String(on), 'data-grp': 'strategy:' + id }, [
      edNode('span', { class: 'ui', text: t('grp.st.' + id) }), edNode('small', { text: t('grp.stLine.' + id) })]);
    b.onclick = () => { f.strategy = id; renderGroupEditor(); };
    box.appendChild(b);
  }
  return edNode('div', { class: 'grp-field' }, [edNode('span', { class: 'field-label' }, [edNode('span', { text: t('grp.strategy') }), ' ',
    edNode('span', { class: 'ed-key', dir: 'ltr', text: 'strategy' })]), box]);
}

/**
 * When no member answers: the first member (the core waits on it), or a
 * config of its own — a WARP above all — that is never probed nor picked
 * while a member answers. Listed by subscription like every config picker; a
 * fallback that is gone is said so, and kept until another is chosen.
 */
function grpFallbackNode(f) {
  const sel = edNode('select', { class: 'select', id: 'grp-fallback' });
  sel.appendChild(edNode('option', { value: '', selected: !f.fallback, text: t('grp.fallbackFirst') }));
  if (f.fallback && !state.servers.some(s => s.id === f.fallback)) sel.appendChild(edNode('option', { value: f.fallback, selected: true, text: '⚠ —' }));
  for (const g of serverGroups()) {
    sel.appendChild(edNode('optgroup', { label: (g.id ? '🔗 ' : '✎ ') + g.name },
      g.items.map(s => edNode('option', { value: s.id, selected: s.id === f.fallback, text: s.name }))));
  }
  sel.value = f.fallback || '';
  sel.onchange = () => { f.fallback = sel.value; };
  return edNode('div', { class: 'grp-field' }, [
    edNode('label', { class: 'field-label', for: 'grp-fallback' }, [edNode('span', { text: t('grp.fallback') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: 'fallback' })]),
    sel, edNode('p', { class: 'hint', text: t('grp.fallbackHint') })]);
}

/** The configs in it: each its server's name and the address it is dialled at, one that is gone said so (and kept until removed), a remove each. */
function grpMembersNode(f) {
  const list = edNode('div', { class: 'grp-members', role: 'list' });
  f.members.forEach((m, i) => {
    const s = state.servers.find(x => x.id === m.id);
    const rm = edNode('button', { type: 'button', class: 'cn-remove', title: t('grp.remove'), 'aria-label': t('grp.remove'), text: '✕' });
    rm.onclick = () => { f.members.splice(i, 1); renderGroupEditor(); };
    const addr = grpAddrText(m, s);
    list.appendChild(edNode('div', { class: 'grp-member' + (s ? '' : ' missing') + (m.address ? ' own' : ''), role: 'listitem' }, [
      edNode('span', { class: 'proto-badge proto-' + (s ? s.protocol : 'gone'), text: s ? s.protocol : '?' }),
      edNode('span', { class: 'grp-mname', text: s ? s.name : t('grp.missing') }),
      addr ? edNode('bdi', { class: 'grp-addr', dir: 'ltr', text: addr }) : null, rm]));
  });
  if (!f.members.length) list.appendChild(edNode('div', { class: 'chain-nodes-empty', text: t('grp.noMembers') }));
  const add = edNode('button', { type: 'button', class: 'btn small' + (f.panel === 'server' ? ' primary' : ''), id: 'grpAddServer', 'aria-expanded': String(f.panel === 'server'), text: t('grp.addServer') });
  const ips = edNode('button', { type: 'button', class: 'btn small' + (f.panel === 'ips' ? ' primary' : ''), id: 'grpAddIps', 'aria-expanded': String(f.panel === 'ips'), text: t('grp.addIps') });
  add.onclick = () => { f.panel = f.panel === 'server' ? null : 'server'; renderGroupEditor(); };
  ips.onclick = () => { f.panel = f.panel === 'ips' ? null : 'ips'; f.ipNote = ''; renderGroupEditor(); };
  return edNode('div', { class: 'grp-field' }, [
    edNode('span', { class: 'field-label' }, [edNode('span', { text: t('grp.members') }), ' ', edNode('span', { class: 'ed-key', text: grpCountText(f.members.length) })]),
    list, edNode('div', { class: 'grp-tools' }, [add, ips])]);
}

/**
 * «+ کانفیگ»: the servers (never a chain or a group), in the pick list's piles
 * (v1.28: by where each came from, folded as the chain editor's are) and
 * searchable; one already in it as itself is not offered again.
 */
function grpServerPanel(f) {
  const search = edNode('input', { class: 'input cg-search', id: 'grp-search', dir: 'auto', autocomplete: 'off', placeholder: t('ss.search'), 'aria-label': t('grp.addServer') });
  search.value = f.search;
  const list = edNode('div', { class: 'cg-picker-list grp-pool' });
  const fill = () => cgFillPicker(list, {
    query: f.search,
    skip: (id) => f.members.some(m => m.id === id && !m.address),
    empty: t(state.servers.length ? 'grp.allIn' : 'grp.noServers'),
    onPick: (id) => { f.members.push({ id }); f.error = ''; renderGroupEditor(); }
  });
  search.oninput = () => { f.search = search.value; fill(); };
  fill();
  // a pick draws the dialog again: the list stays where it was scrolled to
  list.onscroll = () => { f.pickScroll = list.scrollTop; };
  const keep = f.pickScroll;
  if (keep && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { list.scrollTop = keep; });
  return edNode('div', { class: 'grp-panel' }, [search, list]);
}

/** «+ IP تمیز»: ONE server, and its clean addresses, one a line — read back as they are typed, a bad line by its number. */
function grpIpPanel(f) {
  if (!state.servers.length) return edNode('div', { class: 'grp-panel' }, [edNode('div', { class: 'empty small', text: t('grp.noServers') })]);
  if (!state.servers.some(s => s.id === f.ipServer)) {
    const first = f.members.find(m => state.servers.some(s => s.id === m.id));
    f.ipServer = first ? first.id : state.servers[0].id;
  }
  // each subscription an <optgroup>, as every config picker lists them
  const sel = edNode('select', { class: 'select', id: 'grp-ipServer' });
  for (const g of serverGroups()) {
    sel.appendChild(edNode('optgroup', { label: (g.id ? '🔗 ' : '✎ ') + g.name },
      g.items.map(s => edNode('option', { value: s.id, selected: s.id === f.ipServer, text: s.name }))));
  }
  sel.value = f.ipServer;
  sel.onchange = () => { f.ipServer = sel.value; };
  const ta = edNode('textarea', { class: 'textarea ed-mono', id: 'grp-ips', dir: 'ltr', rows: '5', spellcheck: 'false', autocomplete: 'off',
    placeholder: '104.16.1.1\n104.17.2.2:2053\n[2606:4700::1]:443\ncdn.example.com' });
  ta.value = f.ipText;
  const read = edNode('div', { class: 'ed-chips-read grp-ipread', 'aria-live': 'polite' });
  const fill = () => {
    read.textContent = '';
    const r = grpParseAddresses(f.ipText);
    if (r.items.length) read.appendChild(edNode('span', { class: 'info', text: t('grp.ipsRead').replace('{n}', () => warpNum(r.items.length)) }));
    for (const n of r.bad) read.appendChild(edNode('span', { class: 'bad', text: t('grp.ipsBadLine').replace('{line}', () => warpNum(n)) }));
  };
  ta.oninput = () => { f.ipText = ta.value; fill(); };
  fill();
  const add = edNode('button', { type: 'button', class: 'btn primary small', id: 'grpIpsAdd', text: t('grp.ipsAdd') });
  add.onclick = () => grpAddIps(f);
  return edNode('div', { class: 'grp-panel' }, [
    edNode('label', { class: 'field-label', for: 'grp-ipServer', text: t('grp.ipsServer') }), sel,
    edNode('label', { class: 'field-label', for: 'grp-ips', text: t('grp.ipsLabel') }), ta,
    // the three forms left-to-right, inside a Persian line too
    edNode('p', { class: 'hint' }, richLine(t('grp.ipsHint'), { forms: 'ip, ip:port, [v6]:port' })), read,
    edNode('div', { class: 'grp-tools' }, [add, f.ipNote ? edNode('span', { class: 'grp-ipnote', role: 'status', text: f.ipNote }) : null])]);
}

/** Draw the dialog from `grpForm`: its title, the name, the strategy, the configs and how to add them, the hint; Save and Cancel. */
function renderGroupEditor() {
  const body = $('#grpBody');
  const foot = $('#grpFoot');
  if (!body || !foot || !grpForm) return;
  const f = grpForm;
  const title = $('#grpTitle');
  if (title) title.textContent = t(f.id ? 'grp.editTitle' : 'grp.newTitle');
  body.textContent = '';
  appendSome(body, grpNameNode(f), grpStrategyNode(f), grpMembersNode(f),
    f.panel === 'server' ? grpServerPanel(f) : f.panel === 'ips' ? grpIpPanel(f) : null,
    grpFallbackNode(f),
    edNode('p', { class: 'hint grp-hint', text: t('grp.hint') }),
    f.error ? edNode('p', { class: 'warp-error', role: 'alert', text: f.error }) : null);
  foot.textContent = '';
  const save = edNode('button', { type: 'button', class: 'btn primary', id: 'grpSave', text: t('grp.save') });
  save.onclick = saveGroupEditor;
  const cancel = edNode('button', { type: 'button', class: 'btn ghost', id: 'grpCancel', text: t('btn.cancel') });
  cancel.onclick = closeGroupEditor;
  appendSome(foot, save, cancel);
}

/** Save: at least one config that is here; the group as §1 has it, into the list, through groups:set. The dialog stays open on a refusal. */
async function saveGroupEditor() {
  const f = grpForm;
  if (!f) return false;
  if (!grpLive(f).length) {
    f.error = t('grp.err.noMember');
    renderGroupEditor();
    return false;
  }
  const old = f.id ? grpById(f.id) : null;
  const name = String(f.name || '').trim() || (old && old.name) || t('grp.newName').replace('{n}', () => warpNum((state.groups || []).length + 1));
  const next = normalizeUiGroup({ id: f.id || newGroupId(), name, strategy: f.strategy, members: f.members, fallback: f.fallback || '' });
  const list = old ? state.groups.map(g => (g.id === next.id ? next : g)) : [...(state.groups || []), next];
  f.error = '';
  if (!(await persistGroups(list))) return false;
  // its configs may have changed: a delay measured before says nothing about it now
  delete state.pings[next.id];
  if (grpForm === f) closeGroupEditor();
  toast(t('grp.saved'), 'ok');
  return true;
}

$('#btnAddGroup').onclick = () => openGroupEditor(null);
// the page's tabs, and open / close all (v1.28)
$('#cgTabChains').onclick = () => cgSetTab('chains');
$('#cgTabGroups').onclick = () => cgSetTab('groups');
$('#cgOpenAll').onclick = () => cgAll(true);
$('#cgCloseAll').onclick = () => cgAll(false);
$('#grpClose').onclick = closeGroupEditor;
$('#grpModal').onclick = (e) => { if (e.target === $('#grpModal')) closeGroupEditor(); };

/* ----------------------------- proxy pool (multi-config) ----------------------------- */
function newPoolId() { return 'px-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

/** Every local port already claimed (settings + pool entries) — avoid clashes. */
function usedPoolPorts() {
  const set = new Set();
  const sp = parseInt(state.settings.socksPort, 10); if (sp) set.add(sp);
  const hp = parseInt(state.settings.httpPort, 10); if (hp) set.add(hp);
  const ap = parseInt(state.settings.apiPort, 10); if (ap) set.add(ap);   // api inbound (configBuilder reserves it too)
  for (const e of state.pool) {
    if (e.socksPort) set.add(parseInt(e.socksPort, 10));
    if (e.httpPort) set.add(parseInt(e.httpPort, 10));
  }
  return set;
}
/** Next free local port at/after `start` (default 60001). */
function nextPoolPort(start) {
  const used = usedPoolPorts();
  let p = start || 60001;
  while (used.has(p) && p < 65535) p++;
  return p;
}

/** [{value,label,pile}] pool targets — servers by subscription + ready chains + groups (no direct/block). Also the via and base pickers. `current`: configOptions'. */
function poolTargetOptions(current) {
  return configOptions(null, current);
}

async function persistPool() {
  state.pool = state.pool.map(e => ({
    id: e.id, name: e.name, target: e.target,
    socksPort: parseInt(e.socksPort, 10) || 0, httpPort: parseInt(e.httpPort, 10) || 0,
    enabled: !!e.enabled
  }));
  await window.api.setPool(state.pool);
  renderPool();
  renderPicker();   // the 🧩 pool entry becomes selectable once ≥1 entry is valid
}

$('#btnAddPool').onclick = () => {
  const socks = nextPoolPort(60001);
  const http = nextPoolPort(socks + 1);
  const n = state.pool.length + 1;
  const target = (state.servers[0] && state.servers[0].id) || '';
  state.pool.push({
    id: newPoolId(),
    name: (window.i18n.lang === 'en' ? 'Proxy ' : 'پروکسی ') + n,
    target, socksPort: socks, httpPort: http, enabled: true
  });
  persistPool();
};

$('#btnPoolConnect').onclick = () => {
  if (state.connecting) return cancelConnect();
  if (!poolReady()) return toast(t('pool.needOne'), 'err');
  connect(POOL_ID);
};

function renderPool() {
  const wrap = $('#poolWrap');
  if (!wrap) return;
  wrap.innerHTML = '';
  const empty = $('#poolEmpty');
  if (empty) empty.hidden = state.pool.length > 0;
  const opts = poolTargetOptions(state.pool.map(e => e.target));

  state.pool.forEach((entry) => {
    const card = document.createElement('div');
    card.className = 'card pool-card' + (entry.enabled ? '' : ' disabled');
    const valid = poolTargetValid(entry.target);

    card.innerHTML = `
      <div class="pool-card-head">
        <span class="proto-badge proto-pool">🧩</span>
        <input class="input pool-name" value="${escapeHtml(entry.name)}" />
        <label class="switch pool-enable-sw" title="${escapeHtml(t('pool.enable'))}">
          <input type="checkbox" class="pool-enable" ${entry.enabled ? 'checked' : ''} /><span class="slider"></span>
        </label>
        <span class="srv-usage" data-usage="${escapeHtml(entry.target || '')}" title="${escapeHtml(t('srv.usage'))}">${usageLabel(entry.target)}</span>
        <button class="icon-btn pool-del" title="${escapeHtml(t('pool.delete'))}">🗑</button>
      </div>
      <div class="pool-card-body">
        <div class="pool-field pool-target-field">
          <label class="field-label">${escapeHtml(t('pool.target'))}</label>
          <span class="pool-target-mount"></span>
        </div>
        <div class="pool-field">
          <label class="field-label">${escapeHtml(t('pool.socksPort'))}</label>
          <input type="number" class="input pool-socks" dir="ltr" value="${escapeHtml(entry.socksPort || '')}" />
        </div>
        <div class="pool-field">
          <label class="field-label">${escapeHtml(t('pool.httpPort'))}</label>
          <input type="number" class="input pool-http" dir="ltr" value="${escapeHtml(entry.httpPort || '')}" placeholder="—" />
        </div>
      </div>
      <div class="pool-warn ${valid ? '' : 'warn'}">${escapeHtml(valid ? '' : t('pool.invalidTarget'))}</div>`;

    const nameInput = card.querySelector('.pool-name');
    nameInput.onchange = () => { entry.name = nameInput.value.trim() || entry.name; persistPool(); };
    card.querySelector('.pool-enable').onchange = (e) => { entry.enabled = e.target.checked; persistPool(); };
    card.querySelector('.pool-del').onclick = () => {
      state.pool = state.pool.filter(x => x.id !== entry.id);
      if (!poolReady() && state.selectedServerId === POOL_ID) state.selectedServerId = null;
      persistPool();
    };
    const socksIn = card.querySelector('.pool-socks');
    socksIn.onchange = () => { entry.socksPort = parseInt(socksIn.value, 10) || 0; persistPool(); };
    const httpIn = card.querySelector('.pool-http');
    httpIn.onchange = () => { entry.httpPort = parseInt(httpIn.value, 10) || 0; persistPool(); };

    card.querySelector('.pool-target-mount').appendChild(
      makeSearchSelect({ options: opts, value: entry.target, onChange: (v) => { entry.target = v; persistPool(); } })
    );

    wrap.appendChild(card);
  });
}

/* ----------------------------- a group's members, live (v1.28) ----------------------------- */
// .superpowers/sdd/groups-ui/design.md §1–§3. While a config with a group runs,
// the stats event carries `groups`: per running group (its loopback outbound's
// tag in the config, its id, name, strategy) its members with their bytes,
// speeds and the core's health check (alive, delay). The group cards show each
// member's speed and share; a node of the home flow or of the routing page's
// tree that carries a running group gets a thin share bar inside its box and
// «alive/total», and a small box with each member's share — hover opens it, a
// click pins it, a click outside or Esc closes it. The box is position: fixed,
// above the page, so no panel clips it. Without `groups` nothing changes: the
// per-tag speeds (`per`) go on as before.

let gmLive = [];   // the stats event's `groups` while connected; [] otherwise
let gmPop = null;  // the box: { el, node, pinned, timer, sig, parts, host, key }

/** A number of bytes or bytes/s as given; anything else 0. */
function gmNum(v) { return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0; }

/**
 * The running groups a flow node carries (design §3): one of its outbound tags
 * is the group's own, or the group sits on a hop of it (`<tag>-h…`: a group
 * inside a chain).
 */
function groupsForTags(tags, groups) {
  const ts = (tags || []).filter(x => typeof x === 'string' && x);
  return (Array.isArray(groups) ? groups : []).filter(g => g && typeof g.tag === 'string' && Array.isArray(g.members)
    && ts.some(x => g.tag === x || g.tag.startsWith(x + '-h')));
}

/** Members' speeds and bytes, summed: { up, down, upSpeed, downSpeed }. */
function gmSum(members) {
  const out = { up: 0, down: 0, upSpeed: 0, downSpeed: 0 };
  for (const m of members || []) {
    if (!m) continue;
    for (const k of Object.keys(out)) out[k] += gmNum(m[k]);
  }
  return out;
}

/**
 * Whole percents of a group's traffic per member, summing to 100 (largest
 * remainder): by speed while anything moves, else by the bytes since it
 * connected; all 0 while nothing has gone through it. A missing member (null) is 0.
 */
function gmShares(members) {
  const list = members || [];
  const speed = list.map(m => (m ? gmNum(m.downSpeed) + gmNum(m.upSpeed) : 0));
  const w = speed.some(Boolean) ? speed : list.map(m => (m ? gmNum(m.down) + gmNum(m.up) : 0));
  const total = w.reduce((a, b) => a + b, 0);
  if (!total) return list.map(() => 0);
  const raw = w.map(x => x * 100 / total);
  const out = raw.map(Math.floor);
  const order = raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const left = 100 - out.reduce((a, b) => a + b, 0);
  for (let k = 0; k < left; k++) out[order[k][1]]++;
  return out;
}

/**
 * Member `m`'s figures added into `into`, a row that stands for several:
 * bytes and speeds summed; alive where any of them answers, dead where none
 * does and one said so; the best delay of those that have one.
 */
function gmAddInto(into, m) {
  for (const k of ['up', 'down', 'upSpeed', 'downSpeed']) into[k] += gmNum(m[k]);
  if (m.alive === true) into.alive = true;
  else if (m.alive === false && into.alive !== true) into.alive = false;
  if (typeof m.delay === 'number' && Number.isFinite(m.delay)) into.delay = into.delay == null ? m.delay : Math.min(into.delay, m.delay);
}

/**
 * A group's running members as the flow shows them: one row per internet a
 * server rides. Multi-internet writes a server once per link — as many copies
 * of it as the link's share, each a member of its own with one id
 * (multiWan.js); the stats event says which members those are (`serverId`,
 * `link`). They are one row, summed (gmAddInto), `weight` the copies it stands
 * for. Every other member is its own row, as given.
 */
function gmByLink(members) {
  const out = [];
  const rows = new Map();
  for (const m of members || []) {
    if (!m || !m.link) { out.push(m); continue; }
    const key = [m.id, m.address || '', m.port || ''].join('|');
    let row = rows.get(key);
    if (!row) {
      row = Object.assign({}, m, { up: 0, down: 0, upSpeed: 0, downSpeed: 0, alive: null, delay: null, weight: 0 });
      rows.set(key, row);
      out.push(row);
    }
    row.weight++;
    gmAddInto(row, m);
  }
  return out;
}

/**
 * One group's running members, summed over every place it runs (a rule's
 * target and a chain's hop are two) — and, over the internets, a config the
 * links ride is its one row (its `serverId`): null while it does not run.
 */
function gmAggregate(groupId) {
  const inst = gmLive.filter(g => g && g.groupId === groupId && Array.isArray(g.members));
  if (!inst.length) return null;
  const own = (m) => m.serverId || m.id;
  const key = (m) => [own(m), m.address || '', m.port || ''].join('|');
  const out = [];
  for (const g of inst) {
    g.members.forEach((m, i) => {
      if (!m || !m.id) return;
      let into = out[i] && key(out[i]) === key(m) ? out[i] : out.find(x => key(x) === key(m));
      if (!into) {
        into = { id: own(m), name: m.name, address: m.address, port: m.port, up: 0, down: 0, upSpeed: 0, downSpeed: 0, alive: null, delay: null };
        out.push(into);
      }
      gmAddInto(into, m);
    });
  }
  return Object.assign(gmSum(out), { members: out });
}

/**
 * A group's configs as stored, each with its running counterpart (or null): by
 * position among those whose server is here (the core's `T~gm<i>` order), else
 * by id and the address it is dialled at.
 */
function gmPair(g, members) {
  const used = new Set();
  let k = 0;
  return ((g && g.members) || []).map((m) => {
    const s = state.servers.find(x => x.id === m.id) || null;
    if (!s) return { m, s, lm: null };
    const at = String(m.address || s.address || '');
    const free = (x, j) => !!x && !used.has(j) && x.id === m.id;
    let j = free(members[k], k) && (!m.address || String(members[k].address || '') === at) ? k : -1;
    if (j < 0) j = members.findIndex((x, i) => free(x, i) && String(x.address || '') === at && (!m.port || x.port === m.port));
    if (j < 0) j = members.findIndex(free);
    k++;
    if (j < 0) return { m, s, lm: null };
    used.add(j);
    return { m, s, lm: members[j] };
  });
}

/** A share bar's segment colour: shades of the hue, member by member. */
function gmShade(hue, i) {
  const L = [64, 50, 38, 57, 44];
  return 'hsl(' + Math.round(Number(hue) || 0) + ' 72% ' + L[i % L.length] + '%)';
}

/** A share bar: one segment per member with a share, in its shade. */
function gmBarInto(bar, shares, hue) {
  if (!bar) return;
  bar.textContent = '';
  (shares || []).forEach((v, i) => {
    if (!(v > 0)) return;
    const seg = document.createElement('i');
    seg.style.width = v + '%';
    seg.style.background = gmShade(hue, i);
    bar.appendChild(seg);
  });
}

/** The health check's delay: «84 ms», or — before one. */
function gmMs(delay) { return typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 ? Math.round(delay) + ' ms' : '—'; }

/** A row of a group's card for config `m` as stored — its parts, filled by gmFillRow; one whose server is here goes to it. */
function gmCardRow(m) {
  const s = state.servers.find(x => x.id === m.id);
  const addr = grpAddrText(m, s);
  const row = edNode('div', { class: 'gm-row' }, [
    edNode('span', { class: 'gm-dot' }),
    edNode('span', { class: 'gm-who' }, [
      edNode('span', { class: 'proto-badge proto-' + (s ? s.protocol : 'gone'), text: s ? s.protocol : '?' }),
      edNode('span', { class: 'cn-name', text: s ? s.name : t('grp.missing') }),
      addr ? edNode('bdi', { class: 'grp-addr', dir: 'ltr', text: addr }) : null]),
    edNode('span', { class: 'gm-rate', dir: 'ltr' }, [edNode('span', { class: 'dn' }), edNode('span', { class: 'up' })]),
    edNode('span', { class: 'gm-ms', dir: 'ltr', title: t('gm.delay') }),
    edNode('span', { class: 'gm-share', dir: 'ltr', title: t('gm.share') }, [edNode('span', {}, [edNode('i')]), edNode('b')]),
    edNode('span', { class: 'gm-why', text: t(s ? 'gm.dead' : 'gm.missingWhy') })]);
  if (s) {
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.title = t('gm.goTo');
    row.onclick = () => revealServer(m.id);
    row.onkeydown = (e) => { if (e && (e.key === 'Enter' || e.key === ' ')) { if (e.preventDefault) e.preventDefault(); revealServer(m.id); } };
  }
  return row;
}

/** Fill a card's row: its state (missing, not answering, not running, not checked yet), and while it runs its speed, delay and share. */
function gmFillRow(row, p, share) {
  const { m, s, lm } = p;
  const dead = !!lm && lm.alive === false;
  const live = !!lm && !dead;
  row.className = 'gm-row' + (!s ? ' missing' : dead ? ' dead' : !lm ? ' idle' : lm.alive === true ? '' : ' unknown') + (m.address ? ' own' : '');
  const part = (sel) => row.querySelector(sel);
  for (const sel of ['.gm-rate', '.gm-ms', '.gm-share']) part(sel).hidden = !live;
  part('.gm-why').hidden = !!s && !dead;
  part('.gm-dot').title = !s || !lm ? '' : dead ? t('gm.dead') : lm.alive === true ? t('gm.alive') : t('gm.unknown');
  if (!live) return;
  part('.gm-rate .dn').textContent = '↓ ' + fmtSpeed(gmNum(lm.downSpeed));
  part('.gm-rate .up').textContent = '↑ ' + fmtSpeed(gmNum(lm.upSpeed));
  part('.gm-ms').textContent = gmMs(lm.delay);
  part('.gm-share i').style.width = share + '%';
  part('.gm-share b').textContent = share + '%';
}

/** A group card, live: its rows, and on its head the group's speed and a bar of the shares — none while it does not run. */
function gmFillCard(card, g) {
  const agg = gmAggregate(g.id);
  const pairs = gmPair(g, agg ? agg.members : []);
  const shares = gmShares(pairs.map(p => p.lm));
  const rows = card.querySelectorAll('.gm-row');
  pairs.forEach((p, i) => { if (rows[i]) gmFillRow(rows[i], p, shares[i]); });
  const line = card.querySelector('.gm-live');
  if (!line) return;
  line.hidden = !agg;
  if (!agg) return;
  line.querySelector('.dn').textContent = '↓ ' + fmtSpeed(agg.downSpeed);
  line.querySelector('.up').textContent = '↑ ' + fmtSpeed(agg.upSpeed);
  gmBarInto(line.querySelector('.gm-bar'), shares, 212);
}

/** Every group card, live. */
function gmApplyCards() {
  for (const card of $$('#groupsWrap .grp-card')) {
    const g = grpById(card.dataset.groupId);
    if (g) gmFillCard(card, g);
  }
}

/**
 * Mark (or unmark) a flow node as carrying `grps`: a thin share bar inside its
 * box, «alive/total» after its label, and the box on hover / click. The bar is
 * absolutely placed in the box's own padding, so the box keeps its size and the
 * flow's lines still meet it. A routing-tree node's own click (its editor) comes
 * back when it no longer carries one.
 */
function gmMark(el, grps, hue) {
  const rf = el.classList.contains('rf-node');
  if (!grps.length) {
    if (!el._gm) return;
    el._gm = null;
    el.classList.remove('is-group', 'pinned');
    for (const x of el.querySelectorAll('.gm-node-bar, .gm-health')) x.remove();
    el.onclick = el._gmClick || null;
    el.title = el._gmTitle || '';
    if (!rf) {
      el.onkeydown = el._gmKey || null;
      el._gmKey = null;
      el.removeAttribute('role');
      if (!el.classList.contains('row-drag')) el.removeAttribute('tabindex');
    }
    el.removeAttribute('aria-haspopup');
    el.removeAttribute('aria-expanded');
    if (gmPop && gmPop.node === el) gmClose();
    return;
  }
  if (!el._gm) {
    el.classList.add('is-group');
    const label = el.querySelector(rf ? '.rf-label' : '.mf-label');
    const health = document.createElement('span');
    health.className = 'gm-health';
    health.dir = 'ltr';
    if (label && label.nextSibling) el.insertBefore(health, label.nextSibling); else el.appendChild(health);
    const bar = document.createElement('span');
    bar.className = 'gm-bar gm-node-bar';
    bar.setAttribute('aria-hidden', 'true');
    el.appendChild(bar);
    el._gmClick = el.onclick;
    el._gmTitle = el.title;
    el.title = '';   // the box says it all: no tooltip on top of it
    el.onclick = () => gmToggle(el);
    if (!rf) {
      el.setAttribute('tabindex', '0');
      el.setAttribute('role', 'button');
      el._gmKey = el.onkeydown || null;
      el.onkeydown = (e) => {
        if (e && (e.key === 'Enter' || e.key === ' ')) { if (e.preventDefault) e.preventDefault(); gmToggle(el); return; }
        if (el._gmKey) el._gmKey(e);   // the row's own keys (the drag's Alt+arrows)
      };
    }
    el.setAttribute('aria-haspopup', 'dialog');
    el.setAttribute('aria-expanded', String(!!(gmPop && gmPop.node === el)));
    if (!el._gmBound) {
      el._gmBound = true;
      el.addEventListener('mouseenter', () => { if (el._gm) gmHover(el, true); });
      el.addEventListener('mouseleave', () => { if (el._gm) gmHover(el, false); });
    }
  }
  el._gm = { groups: grps, hue: hue == null ? 212 : hue };
  // an internet's copies of a server count once, as the box shows them (gmByLink)
  const members = [].concat(...grps.map(g => gmByLink(g.members).filter(Boolean)));
  const alive = members.filter(m => m.alive !== false).length;
  const health = el.querySelector('.gm-health');
  health.textContent = warpNum(alive) + '/' + warpNum(members.length);
  health.title = t('gm.health').replace('{alive}', () => warpNum(alive)).replace('{total}', () => warpNum(members.length));
  gmBarInto(el.querySelector('.gm-node-bar'), gmShares(gmByLink(grps[0].members)), el._gm.hue);
}

/** One flow's nodes (`sel` in `host`), each marked by the running groups its model node (`nodes`, by key) carries. */
function gmDecorate(host, sel, nodes) {
  if (!host || typeof host.querySelectorAll !== 'function') return;
  const byKey = {};
  for (const n of nodes || []) byKey[n.key] = n;
  for (const el of host.querySelectorAll(sel)) {
    const n = byKey[el.dataset.key];
    const grps = n && n.kind !== 'direct' && n.kind !== 'block' ? groupsForTags(n.tags, gmLive) : [];
    gmMark(el, grps, n ? n.hue : null);
  }
}

/** Both flows marked — the home flow, and the routing page's tree while its profile is the one up — and the box after its node. */
function gmDecorateFlows() {
  gmDecorate($('#trafficPath'), '.mf-target, .mf-base', hfModel ? hfModel.targets.concat(hfModel.bases || []) : null);
  const live = !!rfModel && profileLive(rfModel.profileId);
  gmDecorate($('#rpFlow'), '.rf-target, .rf-base', live ? rfModel.targets.concat(rfModel.bases) : null);
  const p = gmPop;
  if (!p || !p.node || p.el.hidden) return;
  if (!p.node._gm || !p.node.isConnected) {
    // the flow was drawn again: the same node, by its key, if it still carries a group
    const host = $(p.host);
    const again = host ? [...host.querySelectorAll(p.host === '#rpFlow' ? '.rf-node' : '.mf-node')].find(n => n.dataset.key === p.key && n._gm) : null;
    if (!again) return gmClose();
    p.node = again;
    again.classList.toggle('pinned', p.pinned);
    again.setAttribute('aria-expanded', 'true');
  }
  gmRenderPop();
  gmPlace();
}

/** The box, made once: above the page (position: fixed), a dialog named after its groups. */
function gmPopEl() {
  if (gmPop) return gmPop;
  const el = document.createElement('div');
  el.className = 'gm-pop';
  el.setAttribute('role', 'dialog');
  el.hidden = true;
  gmPop = { el, node: null, pinned: false, timer: 0, sig: '', parts: [], host: '', key: '' };
  el.addEventListener('mouseenter', () => clearTimeout(gmPop.timer));
  el.addEventListener('mouseleave', () => gmHover(null, false));
  document.body.appendChild(el);
  return gmPop;
}

/** The pointer on a node (or the box) and off it: open, unpinned; off both, closed a moment later — a pinned box stays. */
function gmHover(node, enter) {
  const p = gmPopEl();
  clearTimeout(p.timer);
  if (enter) {
    if (!p.pinned || p.node === node) gmOpen(node, p.pinned);
    return;
  }
  if (!p.pinned && !p.el.hidden) p.timer = setTimeout(gmClose, 180);
}

/** Open the box on `node`, pinned or not. */
function gmOpen(node, pinned) {
  const p = gmPopEl();
  clearTimeout(p.timer);
  if (p.node && p.node !== node) { p.node.classList.remove('pinned'); p.node.setAttribute('aria-expanded', 'false'); }
  p.node = node;
  p.pinned = !!pinned;
  p.key = node.dataset.key;
  p.host = node.classList.contains('rf-node') ? '#rpFlow' : '#trafficPath';
  node.classList.toggle('pinned', p.pinned);
  node.setAttribute('aria-expanded', 'true');
  gmRenderPop();
  p.el.hidden = false;
  gmPlace();
}

/** Close the box. */
function gmClose() {
  const p = gmPop;
  if (!p) return;
  clearTimeout(p.timer);
  if (p.node) { p.node.classList.remove('pinned'); p.node.setAttribute('aria-expanded', 'false'); }
  p.node = null;
  p.pinned = false;
  p.el.hidden = true;
}

/** A click (or Enter) on a node: pin the box there — or, pinned there already, close it. */
function gmToggle(node) {
  const p = gmPopEl();
  if (p.pinned && p.node === node && !p.el.hidden) return gmClose();
  gmOpen(node, true);
}

/** A row of the box: dot, name (an internet's share, ×N) and address, ↓ speed, share — its parts, filled by gmFillPopRow; one whose server is here goes to it. */
function gmPopRow() {
  const row = edNode('div', { class: 'gm-row' }, [
    edNode('span', { class: 'gm-dot' }),
    edNode('span', { class: 'gm-who' }, [edNode('span', { class: 'cn-name' }), edNode('span', { class: 'gm-x', dir: 'ltr' }), edNode('bdi', { dir: 'ltr' })]),
    edNode('span', { class: 'gm-rate', dir: 'ltr' }, [edNode('span', { class: 'dn' })]),
    edNode('span', { class: 'gm-share', dir: 'ltr' }, [edNode('span', {}, [edNode('i')]), edNode('b')]),
    edNode('span', { class: 'gm-why', text: t('gm.dead') })]);
  const go = () => {
    if (!state.servers.some(s => s.id === row.dataset.id)) return;
    gmClose();
    revealServer(row.dataset.id);
  };
  row.onclick = go;
  row.onkeydown = (e) => { if (e && (e.key === 'Enter' || e.key === ' ')) { if (e.preventDefault) e.preventDefault(); go(); } };
  return row;
}

/** Fill a row of the box from a running member — or an internet's copies of one (gmByLink): its server is the one it goes to, its share ×N. */
function gmFillPopRow(row, m, share) {
  const dead = m.alive === false;
  const id = m.serverId || m.id;
  const here = state.servers.some(s => s.id === id);
  row.dataset.id = id;
  row.className = 'gm-row' + (dead ? ' dead' : m.alive === true ? '' : ' unknown') + (here ? '' : ' gone');
  row.querySelector('.cn-name').textContent = m.name || '—';
  const turns = m.weight > 1 ? m.weight : 0;
  const x = row.querySelector('.gm-x');
  x.hidden = !turns;
  x.textContent = turns ? '×' + warpNum(turns) : '';
  x.title = turns ? t('gm.weight').replace('{n}', () => warpNum(turns)) : '';
  row.querySelector('bdi').textContent = grpAddrText({ address: m.address, port: m.port }, null);
  row.querySelector('.gm-rate').hidden = dead;
  row.querySelector('.gm-share').hidden = dead;
  row.querySelector('.gm-why').hidden = !dead;
  row.querySelector('.gm-rate .dn').textContent = '↓ ' + fmtSpeed(gmNum(m.downSpeed));
  row.querySelector('.gm-share i').style.width = share + '%';
  row.querySelector('.gm-share b').textContent = share + '%';
  if (here) { row.setAttribute('role', 'button'); row.setAttribute('tabindex', '0'); row.title = t('gm.goTo'); }
  else { row.removeAttribute('role'); row.removeAttribute('tabindex'); row.title = ''; }
}

/**
 * The box's content for its node: per group its name, strategy and speed, a
 * row per member — an internet's copies of a server one row (gmByLink); the
 * foot says a row goes to its config and opens the group's card. Drawn whole
 * when its shape changes, else only its figures (a row with the keyboard on
 * it keeps it).
 */
function gmRenderPop() {
  const p = gmPop;
  if (!p || !p.node || !p.node._gm) return;
  const groups = p.node._gm.groups;
  const lists = groups.map(g => gmByLink(g.members));
  const sig = groups.map((g, k) => g.tag + '#' + g.groupId + '#' + lists[k].length).join('|') + '|' + t('gm.popHint');
  if (sig !== p.sig) {
    p.sig = sig;
    p.el.textContent = '';
    p.parts = [];
    groups.forEach((g, k) => {
      const dn = edNode('span', { class: 'dn' });
      const up = edNode('span', { class: 'up' });
      p.el.appendChild(edNode('div', { class: 'gm-pop-head' }, [
        edNode('b', { text: '⧉ ' + (g.name || '—') }),
        edNode('span', { class: 'grp-meta', text: GROUP_STRATEGIES.includes(g.strategy) ? t('grp.st.' + g.strategy) : '' }),
        edNode('span', { class: 'gm-live', dir: 'ltr' }, [dn, up])]));
      const rows = lists[k].map(() => p.el.appendChild(gmPopRow()));
      p.parts.push({ dn, up, rows });
    });
    const foot = edNode('div', { class: 'gm-pop-foot' }, [edNode('span', { text: t('gm.popHint') })]);
    for (const g of groups) {
      if (!grpById(g.groupId)) continue;
      const b = edNode('button', { type: 'button', class: 'gm-open', text: groups.length > 1 ? '⧉ ' + g.name + ' ' + flowArrow() : t('gm.openGroup') });
      b.onclick = () => { gmClose(); openGroupCard(g.groupId); };
      foot.appendChild(b);
    }
    p.el.appendChild(foot);
    p.el.setAttribute('aria-label', groups.map(g => g.name || '—').join(' · '));
  }
  groups.forEach((g, k) => {
    const part = p.parts[k];
    const sum = gmSum(g.members);
    part.dn.textContent = '↓ ' + fmtSpeed(sum.downSpeed);
    part.up.textContent = '↑ ' + fmtSpeed(sum.upSpeed);
    const shares = gmShares(lists[k]);
    lists[k].forEach((m, i) => { if (m && part.rows[i]) gmFillPopRow(part.rows[i], m, shares[i]); });
  });
}

/**
 * Put the box under its node — the reading direction's edge of it — inside the
 * window; above it when there is no room below and there is above. A node no
 * longer on screen (its page left) closes it.
 */
function gmPlace() {
  const p = gmPop;
  if (!p || !p.node || p.el.hidden) return;
  const r = p.node.getBoundingClientRect();
  if (!r.width && !r.height) return gmClose();
  const vw = window.innerWidth || 0, vh = window.innerHeight || 0;
  const w = p.el.offsetWidth || 0, h = p.el.offsetHeight || 0;
  const rtl = document.documentElement && document.documentElement.dir === 'rtl';
  const left = Math.max(8, Math.min(vw - w - 8, rtl ? r.right - w : r.left));
  let top = r.bottom + 8;
  if (top + h > vh - 8 && r.top - 8 - h >= 8) top = r.top - 8 - h;
  p.el.style.left = Math.round(left) + 'px';
  p.el.style.top = Math.round(Math.max(8, top)) + 'px';
}

/** A stats tick: its `groups` (only while connected; none: none), and everything that shows them. */
function gmOnStats(s) {
  const before = gmLive.length;
  gmLive = state.connected && s && Array.isArray(s.groups)
    ? s.groups.filter(g => g && typeof g === 'object' && Array.isArray(g.members))
      .map(g => Object.assign({}, g, { members: g.members.filter(m => m && typeof m === 'object') }))
    : [];
  if (!before && !gmLive.length) return;
  cgAutoOpen();
  gmApplyCards();
  gmDecorateFlows();
}

/** The connection's state drawn (renderTrafficPath): no running groups unless connected; the card of what connected opens. */
function gmOnStatus(stateStr) {
  if (stateStr !== 'connected' || !state.connected) gmLive = [];
  cgAutoOpen();
  gmApplyCards();
  gmDecorateFlows();
}

// the box: a click outside a pinned one closes it, Esc closes it (the keyboard back on its node), it follows its node
document.addEventListener('click', (e) => {
  const p = gmPop;
  if (!p || !p.pinned || p.el.hidden) return;
  if (p.el.contains(e.target) || (p.node && p.node.contains(e.target))) return;
  gmClose();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !gmPop || gmPop.el.hidden) return;
  const node = gmPop.node;
  gmClose();
  if (node && node.focus) node.focus();
});
window.addEventListener('scroll', () => gmPlace(), true);
window.addEventListener('resize', () => gmPlace());
