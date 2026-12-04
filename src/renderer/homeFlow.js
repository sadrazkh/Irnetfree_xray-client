'use strict';
/*
 * Home's traffic path (plan 03 Part C step C6): the home flow (what the live
 * connection sends where, drawn as columns and lines) and the inspector beside
 * it. Moved here unchanged from app.js and loaded right before it; the status
 * events that redraw it stay in app.js.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later.
 */

/* ---------------------------- the traffic path ---------------------------- */

/** Short label for a routing target, in the user's language. */
function targetLabel(target) {
  if (!target || target === 'direct') return t('path.direct');
  if (target === 'block') return t('path.block');
  if (target === 'chain') return '⛓';
  if (String(target).indexOf('chain:') === 0) {
    const c = (state.chains || []).find(x => x.id === String(target).slice(6));
    return '⛓ ' + (c ? c.name : '—');
  }
  // a server, or a group (v1.27) — «⧉ name»
  const s = srvById(target);
  return s ? (s.protocol === 'group' ? '⧉ ' : '') + s.name : '—';
}


/** The outbound tag configBuilder will have given a routing target. */
function outboundTagFor(target) {
  if (!target || target === 'direct') return 'direct';
  if (target === 'block') return 'block';
  if (target === 'chain') return 'out-chain';
  if (String(target).indexOf('chain:') === 0) return 'out-chain-' + String(target).slice(6);
  return 'out-' + target;
}

/** A base's key inside configBuilder's tags: the server's id, or 'chain-<cid>' for a chain. */
function baseKeyOf(base) {
  return String(base).indexOf('chain:') === 0 ? 'chain-' + String(base).slice(6) : String(base);
}

/** The tag of a target dialled through a base: 'out-<id>@<baseKey>' / 'out-chain-<cid>@<baseKey>'. */
function viaTagFor(target, base) { return outboundTagFor(target) + '@' + baseKeyOf(base); }

/** A base's own outbound (its exit, shared by everything through it): 'base-<id>' / 'base-chain-<cid>'. */
function baseTagFor(base) { return 'base-' + baseKeyOf(base); }

/** First of `tags` the core actually reported, so single/chain ('proxy') and
 *  advanced ('out-…') plans can share one lookup. */
function pickTag(per, tags) {
  for (const tg of tags) if (per && per[tg]) return tg;
  return tags[0];
}

/** A traffic caption element bound to an outbound tag. */
function trafficSpan(tags) {
  const el = document.createElement('span');
  el.className = 'pr-traffic';
  el.dataset.tags = tags.join(',');
  el.textContent = '—';
  return el;
}

/**
 * What is going where — the routing page's flow tree, minimal: this device →
 * the rules → ⚓ the base they ride on → the targets, each target with its own
 * traffic and every line in its target's colour, so what goes direct, what
 * rides the base and what goes anywhere else never mix.
 *
 * Two things it must get right, both of which it used to get wrong:
 *
 *  1. It follows the CONFIG THAT IS SELECTED, not the settings. Advanced rules
 *     are drawn only when the advanced entry is the one being connected —
 *     picking a single server used to still show the rule fan-out, which is
 *     why the picture looked unrelated to the choice above it.
 *  2. Every target carries ITS OWN traffic, read per outbound from the core's
 *     counters, so "how much went through this config" is answerable at a
 *     glance instead of being one grand total for everything at once.
 *
 * Built on a status change and on a settings save — NEVER on a stats tick. The
 * per-second update is applyPathTraffic(), which only writes text into the
 * captions this function created; the lines follow the boxes (drawHomeFlow).
 */
function renderTrafficPath(stateStr) {
  const host = $('#trafficPath');
  if (!host) return;
  const s = state.settings || {};
  const live = stateStr === 'connected';
  // While a tunnel is up, draw what is ACTUALLY running. While idle, draw what
  // the picker is pointing at — `activeServerId` survives in the store as
  // "last connected", so preferring it when disconnected made the diagram
  // ignore the config the user had just chosen.
  const busy = stateStr === 'connected' || stateStr === 'connecting';
  const id = busy
    ? (state.activeServerId || state.selectedServerId)
    : (state.selectedServerId || state.activeServerId);
  // …its rows as this viewer laid them out (a drag on a row: moveHomeFlowRow)
  hfModel = applyFlowOrder(homeFlowModel(id), homeOrderKey(id));
  // the exit IP is whatever the last check found — read from the readout that
  // already holds it rather than keeping a second copy in sync
  const ipEl = $('#statIp');
  const ip = ipEl && ipEl.textContent !== '—' ? ipEl.textContent : '';
  host.replaceChildren(buildHomeFlow(hfModel, { live, ip, mode: s.tunMode ? 'TUN' : 'SOCKS/HTTP' }));
  // rows not in the real order: say so, with the way back; and the switch by the title
  const redraw = () => renderTrafficPath(stateStr);
  const note = flowOrderNote(hfModel, redraw);
  if (note) host.appendChild(note);
  mountFlowOrderBar($('#pathOrderMount'), redraw);
  applyPathTraffic(lastPerOutbound);
  // the routing page's flow tree is live only while its profile is the one up
  applyFlowTraffic(lastPerOutbound);
  // the multi-internet card's live share bars go with the connection (multiWan.js)
  if (window.multiWanCard) window.multiWanCard.connection(live);
  if (window.lanUsersPage) window.lanUsersPage.connection(live);   // …and the Users page's live rates
  if (window.connsPage) window.connsPage.connection(live);   // …and the tunnel's connections, app by app
  drawHomeFlowSoon();
  // the running groups (v1.28): none unless connected (the next tick says which); a node
  // carrying one gets its share bar, its count and its box; the card of what connected opens
  gmOnStatus(stateStr);
}

let hfModel = null;   // the home flow on screen (its lines are drawn from it)
let hfColumns = null;  // watches its columns: when their boxes move, the lines are drawn again

/** How many of a profile's own rule nodes the home flow shows before "+N more". */
const HOME_FLOW_RULES = 4;
/**
 * The hue of proxy lane `n` (1, 2, …): five chosen ones — sky, violet, amber,
 * pink, coral — then the golden angle for as many more as a profile has,
 * never near direct's green or block's red. The theme picks the lightness.
 */
function laneHue(n) {
  const CHOSEN = [212, 268, 38, 325, 18];
  if (n >= 1 && n <= CHOSEN.length) return CHOSEN[n - 1];
  let h = Math.round((212 + (n - 1) * 137.508) % 360);
  for (let i = 0; i < 12 && ((h >= 80 && h <= 175) || h >= 345 || h <= 10); i++) h = (h + 47) % 360;
  return h;
}

/**
 * The home flow as data: { groups, bases, targets, edges, more } — the shapes
 * of flowModel (routing page), plus `lane` on every target and edge (its
 * target's colour: 'direct', 'block', or 'c1'…'c5' in order of appearance)
 * and the device's own edge to every rule ('o' → group).
 *
 *   a routing profile  its flow (flowModel: the app's own rules, the bases,
 *                      "exit at the base"), its own rules cut at
 *                      HOME_FLOW_RULES with the rest counted in `more`
 *   the pool           an entry per local port
 *   a chain or server  the simple mode's: ads → block, the local network →
 *                      direct, the mode's country → direct, everything else →
 *                      the config (direct in the direct mode); a raw JSON
 *                      server in proxy mode runs its own routing: just it
 */
function homeFlowModel(id) {
  const s = state.settings || {};
  let m;
  let more = 0;
  if (id === ADV_ID || String(id).startsWith(ADV_ID + ':')) {
    const prof = profileOfSel(id) || { id: '', rules: s.routeRules || [], def: s.routeDefault, defVia: 'inherit', base: null, useMode: !!s.advancedUseMode };
    m = flowModel(prof);
    // its own rules beyond HOME_FLOW_RULES are counted, not drawn — and so is whatever only they lead to
    const own = m.groups.filter(g => !g.sys && !g.isDefault);
    const cut = new Set(own.slice(HOME_FLOW_RULES).map(g => g.key));
    more = own.slice(HOME_FLOW_RULES).reduce((n, g) => n + g.idxs.length, 0);
    const groups = m.groups.filter(g => !cut.has(g.key));
    const kept = new Set(groups.map(g => g.to));
    const targets = m.targets.filter(t => kept.has(t.key));
    const edges = m.edges.filter(e => (e.from.startsWith('b:') ? kept.has(e.to) : !cut.has(e.from)));
    const baseKeys = new Set(edges.filter(e => e.from.startsWith('b:')).map(e => e.from).concat(edges.filter(e => e.to.startsWith('b:')).map(e => e.to)));
    m = { groups, targets, bases: m.bases.filter(b => baseKeys.has(b.key)), edges, prof };
  } else if (id === POOL_ID) {
    m = { groups: [], targets: [], bases: [], edges: [] };
    const seen = {};
    for (const e of poolEnabledValid()) {
      const key = 't:' + e.target;
      if (!seen[key]) {
        const kind = String(e.target).startsWith('chain:') ? 'chain' : (srvById(e.target) || {}).protocol === 'group' ? 'group' : 'server';
        seen[key] = { key, kind, ref: e.target, via: null, why: refProblem(e.target), tags: [outboundTagFor(e.target)] };
        m.targets.push(seen[key]);
      }
      const g = { key: 'p' + e.socksPort, kind: 'rule', pool: true, port: e.socksPort, name: e.name, idxs: [], items: [], target: e.target, via: null, to: key };
      m.groups.push(g);
      m.edges.push({ from: g.key, to: key, danger: !!seen[key].why });
    }
  } else {
    const chain = chainById(id);
    const srv = chain ? null : srvById(id);
    const raw = !!srv && srv.jsonMode === 'raw' && !s.tunMode;
    const mode = s.routingMode || 'global';
    const exit = mode === 'direct' && !raw ? 'direct' : (chain ? 'chain:' + chain.id : (srv ? srv.id : ''));
    const targets = {};
    const target = (ref) => {
      if (!targets[ref]) {
        const kind = ref === 'direct' || ref === 'block' ? ref : chain && ref === 'chain:' + chain.id ? 'chain'
          : srv && srv.protocol === 'group' && ref === srv.id ? 'group' : 'server';
        const tags = !ref ? [] : ref === 'direct' ? ['direct'] : ref === 'block' ? ['block'] : ['proxy', outboundTagFor(ref)];
        targets[ref] = { key: 't:' + (ref || 'none'), kind: ref ? kind : 'none', ref, via: null, why: '', tags, chain: kind === 'chain' ? chain : null };
      }
      return targets[ref];
    };
    const groups = [];
    const geo = geoReady();
    const add = (g) => { groups.push(Object.assign({ kind: 'rule', idxs: [], items: [], via: null, to: target(g.target).key }, g)); };
    if (!raw) {
      if (s.blockAds && geo) add({ key: 'sys-ads', sys: 'ads', target: 'block' });
      add({ key: 'sys-lan', sys: 'lan', target: 'direct' });
      if (geo && (mode === 'bypass-ir' || mode === 'bypass-cn')) add({ key: 'sys-' + (mode === 'bypass-ir' ? 'ir' : 'cn'), sys: mode === 'bypass-ir' ? 'ir' : 'cn', target: 'direct' });
    }
    add({ key: 'def', isDefault: true, target: exit });
    const ordered = [];
    for (const g of groups) { const t = targets[g.target]; if (!ordered.includes(t)) ordered.push(t); }
    m = { groups, targets: ordered, bases: [], edges: groups.map(g => ({ from: g.key, to: g.to, danger: false })) };
  }
  // the device starts every line
  m.edges = m.groups.map(g => ({ from: 'o', to: g.key, danger: false })).concat(m.edges);
  // one colour per target: direct and block keep theirs, every other one a lane of its own (p1, p2, … without end)
  let n = 0;
  const laneOf = {}, hueOf = {};
  for (const t of m.targets) {
    t.lane = t.kind === 'direct' ? 'direct' : t.kind === 'block' ? 'block' : t.kind === 'none' ? 'none' : 'p' + (++n);
    t.hue = t.lane.charAt(0) === 'p' ? laneHue(n) : null;
    laneOf[t.key] = t.lane;
    hueOf[t.key] = t.hue;
  }
  const groupTo = {};
  for (const g of m.groups) groupTo[g.key] = g.to;
  for (const e of m.edges) {
    // a rule's line is its target's colour; a base's line to a target, that target's
    const tk = e.from === 'o' ? groupTo[e.to] : e.from.startsWith('b:') ? e.to : groupTo[e.from];
    e.lane = laneOf[tk] || 'none';
    e.hue = hueOf[tk] == null ? null : hueOf[tk];
  }
  m.more = more;
  return m;
}

/** Give a home-flow box its target's colour: direct / block / none by class, a proxy lane by its hue. */
function paintLane(el, target) {
  const lane = target ? target.lane : 'none';
  if (/^p\d+$/.test(lane)) {
    el.classList.add('lane-p');
    if (el.style && typeof el.style.setProperty === 'function') el.style.setProperty('--lane-h', String(target.hue));
    else if (el.style) el.style['--lane-h'] = String(target.hue);
  } else el.classList.add('lane-' + (lane === 'direct' || lane === 'block' ? lane : 'none'));
}

/** One box of the home flow: its number (a rule's, a pool port), icon, words; the rest as the caller adds it. */
function homeFlowNode(cls, key, icon, label, idx) {
  const el = document.createElement('div');
  el.className = 'mf-node ' + cls;
  el.dataset.key = key;
  if (idx) spanIn(el, 'mf-idx', idx);
  if (icon) spanIn(el, 'mf-ico', icon);
  spanIn(el, 'mf-label', label);
  return el;
}

/** The home flow on screen: four columns (three without a base), the lines drawn under them once laid out. */
function buildHomeFlow(m, { live, ip, mode }) {
  const grid = document.createElement('div');
  grid.className = 'mf' + (m.bases.length ? '' : ' no-bases') + (live ? ' live' : '');
  const column = (name) => {
    const col = document.createElement('div');
    col.className = 'mf-col';
    col.dataset.col = name;
    grid.appendChild(col);
    return col;
  };
  // this device, with the session's live speed (the stats tick writes #pathCapIn)
  const origin = homeFlowNode('mf-origin', 'o', '', '🖥 ' + t('path.device'));
  spanIn(origin, 'mf-meta', mode);
  const cap = spanIn(origin, 'mf-speed', '');
  cap.id = 'pathCapIn';
  column('origin').appendChild(origin);

  const prof = m.prof || null;
  const rules = column('rules');
  const byKey = {};
  for (const tg of m.targets) byKey[tg.key] = tg;
  for (const g of m.groups) {
    let el;
    if (g.sys) {
      const [icon, label, note] = appRuleWords(g.sys);
      el = homeFlowNode('mf-rule app', g.key, icon, t(label));
      el.title = t(label) + ' (' + t(note) + ')';
    } else if (g.isDefault) {
      el = homeFlowNode('mf-rule rest', g.key, '↓', t('path.rest'));
    } else if (g.pool) {
      el = homeFlowNode('mf-rule', g.key, '', g.name || 'SOCKS', ':' + g.port);
    } else {
      const sum = ruleSummary(g.items);
      const nums = g.idxs.map(i => String(i + 1).padStart(2, '0'));
      el = homeFlowNode('mf-rule', g.key, [...new Set(g.items.map(it => it.type))].map(ruleTypeIcon).join(''), sum.text || '—',
        nums.length > 1 ? nums[0] + '–' + nums[nums.length - 1] : nums[0]);
      el.querySelector('.mf-label').dir = 'ltr';
      if (sum.more) spanIn(el, 'mf-more', '+' + sum.more);
      el.title = sum.full;
    }
    paintLane(el, byKey[g.to]);
    // the stacked (narrow) layout has no lines: this says where the rule goes instead
    spanIn(el, 'mf-to', flowArrow() + ' ' + homeFlowTo(g, prof));
    el.title = (el.title || el.querySelector('.mf-label').textContent) + ' ' + flowArrow() + ' ' + homeFlowTo(g, prof);
    // the grip (first in the row by its CSS order); the app's own rows and the default
    // move on screen only: their place in the core is fixed
    if (m.orderKey) {
      spanIn(el, 'mf-grip', '⠿');
      if (g.sys || g.isDefault) el.title += ' — ' + t('rp.sysFixed');
    }
    rules.appendChild(el);
  }
  const ruleRows = [...rules.children];
  if (m.more) spanIn(rules, 'mf-morerules', t('path.andMore').replace('{n}', m.more));
  // a row dragged above or below another (or Alt+↑/↓ on it): moveHomeFlowRow — the display
  // order, or in the real-order mode a rule's real place, saved at once (there is no draft here)
  if (m.orderKey) {
    wireRowDrag(rules, ruleRows, { scope: 'mf:' + m.orderKey, keyOf: (n) => n.dataset.key, onMove: (from, to, side) => moveHomeFlowRow(from, to, side) });
  }

  if (m.bases.length) {
    const bases = column('bases');
    for (const b of m.bases) {
      const el = homeFlowNode('mf-base' + (b.why ? ' danger' : ''), b.key, '⚓', refName(b.ref));
      el.title = refName(b.ref) + ' — ' + t('rp.base') + (b.why ? ' — ' + t(b.why) : '');
      if (m.orderKey) { spanIn(el, 'mf-grip', '⠿'); el.title += ' — ' + t('rp.sysFixed'); }
      bases.appendChild(el);
    }
    // the bases: their order on screen only, never the routing
    if (m.orderKey) {
      wireRowDrag(bases, [...bases.children], { scope: 'mfb:' + m.orderKey, keyOf: (n) => n.dataset.key, onMove: (from, to, side) => moveHomeBaseRow(from, to, side) });
    }
  }

  const targets = column('targets');
  for (const tg of m.targets) {
    const icon = tg.kind === 'direct' ? '↗' : tg.kind === 'block' ? '⛔' : tg.kind === 'exit' ? '🌐' : tg.kind === 'chain' ? '⛓' : tg.kind === 'group' ? '⧉' : '🛡';
    const label = tg.kind === 'direct' ? t('path.direct') : tg.kind === 'block' ? t('path.block')
      : tg.kind === 'exit' ? t('path.exitHere') : tg.kind === 'none' ? t('path.noServer')
        : tg.chain ? tg.chain.name : refName(tg.ref, prof);
    const el = homeFlowNode('mf-target' + (tg.why ? ' danger' : ''), tg.key, icon, label);
    paintLane(el, tg);
    // a chain says its hops when asked, a group (v1.27) its configs; a target behind a base, which one
    const ch = tg.chain || (String(tg.ref).startsWith('chain:') ? chainById(String(tg.ref).slice(6)) : null);
    const hops = ch ? chainMembers(ch).map(x => (x.protocol === 'group' ? '⧉ ' : '') + x.name).join(' ' + flowArrow() + ' ')
      : tg.kind === 'group' ? grpMemberNames(tg.ref) : '';
    el.title = [label, hops, tg.via ? t('rp.viaBase').replace('{base}', () => refName(tg.via)) : '', tg.why ? t(tg.why) : ''].filter(Boolean).join(' — ');
    // block carries nothing worth counting
    if (tg.kind !== 'block' && tg.tags.length) el.appendChild(trafficSpan(tg.tags));
    targets.appendChild(el);
  }

  const layer = document.createElement('div');
  layer.className = 'mf-edges';
  layer.setAttribute('aria-hidden', 'true');
  grid.appendChild(layer);
  // the boxes move when a column does (a font arriving, a label growing): the lines follow every one of them
  if (hfColumns) hfColumns.disconnect();
  if (typeof ResizeObserver !== 'undefined') {
    hfColumns = new ResizeObserver(() => drawHomeFlowSoon());
    for (const col of grid.children) if (col.classList && col.classList.contains('mf-col')) hfColumns.observe(col);
  }

  const foot = document.createElement('div');
  foot.className = 'mf-foot';
  spanIn(foot, 'mf-exit', '🌐 ' + t('path.internet'));
  spanIn(foot, 'mf-ip', live ? (ip || '—') : t('path.offline'));
  grid.appendChild(foot);
  return grid;
}

/** The arrow of a flow's words, the way the page reads: → in English, ← in Persian. */
function flowArrow() {
  return typeof document !== 'undefined' && document.documentElement && document.documentElement.dir === 'rtl' ? '←' : '→';
}

/** Where a rule of the home flow leads, in words: "⚓ base → target". */
function homeFlowTo(g, prof) {
  const ar = ' ' + flowArrow() + ' ';
  if (g.target === TARGET_BASE) return prof && prof.base ? '⚓ ' + refName(prof.base) + ar + t('path.exitHere') : t('rp.exitAtBaseNone');
  const to = !g.target ? t('path.noServer') : g.target === 'direct' ? t('path.direct') : g.target === 'block' ? t('path.block') : targetLabel(g.target);
  return g.via ? '⚓ ' + refName(g.via) + ar + to : to;
}

/** Draw the home flow's lines from where its boxes landed — each in its target's colour. Nothing while hidden. */
function drawHomeFlow() {
  const host = $('#trafficPath');
  const grid = host && host.querySelector ? host.querySelector('.mf') : null;
  const layer = grid ? grid.querySelector('.mf-edges') : null;
  if (!layer || !hfModel || typeof grid.getBoundingClientRect !== 'function') return;
  const box = grid.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const rects = {};
  for (const n of grid.querySelectorAll('.mf-node')) rects[n.dataset.key] = n.getBoundingClientRect();
  const rtl = getComputedStyle(grid).direction === 'rtl';
  const w = Math.ceil(box.width), h = Math.ceil(box.height);
  // each line's colour: direct / block / none by name, a proxy lane by its hue (a number)
  const paint = {};
  for (const e of hfModel.edges) {
    const hue = Number(e.hue);
    paint[e.from + '>' + e.to] = /^(direct|block|none)$/.test(e.lane) ? `lane-${e.lane}"`
      : (e.hue != null && Number.isFinite(hue) ? `lane-p" style="--lane-h:${Math.round(hue)}"` : 'lane-none"');
  }
  const bases = [...grid.querySelectorAll('.mf-base')].map(n => n.getBoundingClientRect());
  // everything below is a literal, a number or one of the lane names above
  layer.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" focusable="false">` +
    flowEdgePaths(hfModel.edges, rects, box, rtl, bases)
      .map(line => `<path d="${line.d}" class="mf-edge${line.danger ? ' danger' : ''} ${paint[line.from + '>' + line.to]}/>`).join('') +
    '</svg>';
}

let hfDrawPending = false;
/** Draw the home flow's lines on the next frame (once, however many renders asked). */
function drawHomeFlowSoon() {
  if (hfDrawPending) return;
  hfDrawPending = true;
  const run = () => { hfDrawPending = false; drawHomeFlow(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}
// the window or the rail resizing moves every box: the lines follow
if (typeof ResizeObserver !== 'undefined' && $('#trafficPath')) new ResizeObserver(() => drawHomeFlowSoon()).observe($('#trafficPath'));

/**
 * Fill every caption from the core's per-outbound counters. Text only — the
 * diagram itself is never rebuilt here, which is what keeps the per-second
 * tick as cheap as it was before the diagram existed.
 */
let lastPerOutbound = {};
function applyPathTraffic(per) {
  lastPerOutbound = per || {};
  for (const el of $$('#trafficPath .pr-traffic')) {
    const tag = pickTag(lastPerOutbound, (el.dataset.tags || '').split(','));
    const v = lastPerOutbound[tag];
    el.textContent = v ? `↓${fmtBytes(v.down)} ↑${fmtBytes(v.up)}` : '—';
    el.title = v ? `↓${fmtSpeed(v.downSpeed)} ↑${fmtSpeed(v.upSpeed)}` : '';
  }
}

/** The always-visible right column. Pure reads of state — no polling. */
function renderInspector() {
  const s = state.settings || {};
  const on = t('ins.on'), off = t('ins.off');
  const set = (id, text, cls) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.remove('on', 'off');
    if (cls) el.classList.add(cls);
  };
  set('#insTun', s.tunMode ? on : off, s.tunMode ? 'on' : 'off');
  set('#insKill', s.killSwitch ? on : off, s.killSwitch ? 'on' : 'off');
  set('#insGuard', s.tunMode ? (s.leakGuard || 'standard') : off, s.tunMode ? 'on' : 'off');
  set('#insIpv6', s.ipv6 ? on : off, s.ipv6 ? 'on' : 'off');
  set('#insSocks', String(s.socksPort || '—'));
  set('#insHttp', String(s.httpPort || '—'));
  set('#insCore', state.activeEngine || (s.defaultEngine === 'xray-pattn' ? 'xray-pattn' : 'xray'));
  const insRouting = $('#insRouting');
  if (insRouting) {
    // the rules of the routing profile in use (connected, else selected, else the first)
    const advProf = Array.isArray(state.profiles)
      ? (profileOfSel(state.activeServerId || state.selectedServerId) || state.profiles[0] || { rules: [] }) : null;
    insRouting.textContent = s.advancedRouting
      ? t('path.rules').replace('{n}', (advProf ? advProf.rules : (s.routeRules || [])).length)
      : (s.routingMode || 'global');
  }
  if (state.flavor === 'openwrt') {
    // the guard row is there only while a stored "strict" is live (applyFlavor),
    // and goes with the save that lowers it
    const guardRow = $('#insGuardRow');
    if (guardRow) guardRow.hidden = s.leakGuard !== 'strict';
    const n = (s.lanBypassMacs || []).length;
    // the LIVE gateway, not the switch: connected (on a router a gateway that
    // did not come up is a failed connect) with the TUN the connection was
    // built with — a switch flipped since is only pending
    const gatewayUp = !!state.connected && (!!s.tunMode !== (state.pendingReconnect || []).includes('tunMode'));
    // a recovery or the boot connect waiting for the WAN is not "the VPN is
    // off": the VPN is on its way back (and an armed kill switch is holding the LAN)
    if (!gatewayUp && state.connecting) set('#insGateway', t('state.connecting'));
    else set('#insGateway', gatewayUp ? t('gw.insWhole') + (n ? ' · ' + t('gw.insDirect').replace('{n}', n) : '') : t('gw.insOff'), gatewayUp ? 'on' : 'off');
  }
}
