'use strict';
/*
 * The routing page (plan 03 Part C step C4): advanced (graphical) routing, the
 * routing profiles, the flow tree (rules → bases → targets), moving its rows,
 * and the share links (irnetfree://routing/…). Moved here unchanged from
 * app.js and loaded right before it. What a profile connects to is built by
 * the hosts (src/main/routingProfiles.js, configBuilder.js), not here.
 *
 * A classic script, not a module: its functions and top-level names are the
 * page's, as they were in app.js. Its top-level statements run before app.js
 * has loaded, so they may use only what an earlier script declares (ui.js: $,
 * $$, t, toast) or this file itself; everything else they reach is called
 * later, from a click.
 */

/* ----------------------------- advanced (graphical) routing ----------------------------- */
const RULE_TYPES = ['ip', 'domain', 'port', 'process'];

/** Fetch the running-process list for the routing picker, then re-render. */
async function loadProcList() {
  try {
    const res = await window.api.listProcesses();
    state.procList = (res && res.ok) ? (res.processes || []) : [];
  } catch { state.procList = []; }
  renderAdvanced();
}

/**
 * <option>s for a process <select>, ensuring the current value is present.
 *
 * Two consumers, two different values off the same list. The advanced routing
 * rules store the process NAME the OS reports ('chrome') — that is what the IP
 * cache and the saved rules key on, and it must not change. The per-app TUN
 * list needs the image file's leaf name ('chrome.exe'), because that is the
 * only thing sing-box's `process_name` rule matches: `{ exe: true }`.
 */
function processOptions(selected, opts = {}) {
  const valueOf = (p) => (opts && opts.exe ? (p.exe || p.name) : p.name);
  const out = [`<option value="">${escapeHtml(t('proc.pick'))}</option>`];
  for (const p of state.procList) {
    const value = valueOf(p);
    const label = p.count ? `${value} (${p.count})` : value;
    out.push(`<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`);
  }
  // current value that's no longer running
  if (selected && !state.procList.some(p => valueOf(p) === selected)) {
    out.push(`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`);
  }
  return out.join('');
}

/** [{value,label,pile?}] of routing targets — direct/block first, then every config by its pile (configOptions; `current` its). */
function targetOptionList(current) {
  return [
    { value: 'direct', label: t('adv.direct') },
    { value: 'block', label: t('adv.block') },
    ...configOptions(null, current)
  ];
}

/**
 * A routing profile's target picker: "⚓ exit at the base" first while it has a
 * base (or while `current` already is it — then said as broken), then every
 * server, ready chain, direct and block.
 */
function profileTargetOptions(prof, current) {
  const opts = targetOptionList(current);
  if (!prof) return opts;
  if (prof.base) opts.unshift({ value: TARGET_BASE, label: '⚓ ' + t('rp.exitAtBase').replace('{base}', () => refName(prof.base)) });
  else if (current === TARGET_BASE) opts.unshift({ value: TARGET_BASE, label: '⚠ ' + t('rp.exitAtBaseNone') });
  return opts;
}

let advDefaultSel = null;

/**
 * A searchable, scrollable dropdown (same feel as the home picker) for choosing
 * a routing target. Returns the element; call .getValue() to read the choice.
 * In its search box ↑ / ↓ move a highlight over the rows, Enter picks it, Esc closes.
 *
 * The click that closes it from outside is listened for only while it is open:
 * renderAdvanced, renderProfileExtras and renderPool build these again on every
 * subscription update, and a listener added per select for its whole life kept
 * every one ever built — its menu and its options — for as long as the window ran.
 */
function makeSearchSelect({ options, value, onChange }) {
  const wrap = document.createElement('div');
  wrap.className = 'ss';
  const cur = document.createElement('button');
  cur.type = 'button';
  cur.className = 'ss-current';
  const menu = document.createElement('div');
  menu.className = 'ss-menu';
  menu.hidden = true;
  const search = document.createElement('input');
  search.className = 'input ss-search';
  search.placeholder = t('ss.search');
  const list = document.createElement('div');
  list.className = 'ss-list';
  menu.appendChild(search); menu.appendChild(list);
  wrap.appendChild(cur); wrap.appendChild(menu);

  let current = value;
  const labelFor = (v) => { const o = options.find(x => x.value === v); return o ? o.label : '—'; };
  // closed too, a server says where it comes from: «name · its subscription»
  const pileOf = (v) => { const o = options.find(x => x.value === v); return o && o.pile && o.pile.key !== 'chains' && o.pile.key !== 'groups' ? o.pile.name : ''; };
  const renderCur = () => {
    const p = pileOf(current);
    cur.innerHTML = `<span class="ss-cur-label">${escapeHtml(labelFor(current))}${p ? `<span class="ss-cur-pile"> · ${escapeHtml(p)}</span>` : ''}</span><span class="ss-caret">▾</span>`;
  };
  const onOutside = (e) => { if (!wrap.contains(e.target)) close(); };
  const close = () => { menu.hidden = true; document.removeEventListener('click', onOutside); };
  const pick = (o) => { current = o.value; renderCur(); close(); if (onChange) onChange(current); };
  // the rows drawn, in order, and the one the arrow keys are on (-1: none)
  let rows = [];
  let hi = -1;
  const mark = (i, scroll) => {
    if (rows[hi]) rows[hi].el.classList.remove('hi');
    hi = i >= 0 && i < rows.length ? i : -1;
    const r = rows[hi];
    if (!r) return;
    r.el.classList.add('hi');
    if (scroll && r.el.scrollIntoView) r.el.scrollIntoView({ block: 'nearest' });
  };
  const renderList = (f) => {
    f = (f || '').toLowerCase();
    list.innerHTML = '';
    rows = [];
    hi = -1;
    const items = options.filter(o => o.label.toLowerCase().includes(f) || String(o.value).toLowerCase().includes(f)
      || (o.pile && o.pile.name.toLowerCase().includes(f)));
    if (!items.length) { list.innerHTML = `<div class="ss-empty">${escapeHtml(t('ss.none'))}</div>`; return; }
    // configs under the pile they come from (configOptions): a head per pile, folded as the
    // pickers remember — a search shows every match, the pile of the current choice stays open;
    // a head that cannot fold now has no toggle (a click on it wrote a fold every other picker showed)
    const folds = pileFolds();
    const curOpt = options.find(x => x.value === current);
    const curPile = curOpt && curOpt.pile ? curOpt.pile.key : null;
    const count = {};
    for (const o of items) if (o.pile) count[o.pile.key] = (count[o.pile.key] || 0) + 1;
    let pile = null;
    let folded = false;
    for (const o of items) {
      if (o.pile && (!pile || pile.key !== o.pile.key)) {
        pile = o.pile;
        const key = pile.key;
        const canFold = !f && key !== curPile;
        folded = canFold && folds.has(key);
        const was = folded;
        list.appendChild(pileHead('ss-pile', pile, count[key], folded, canFold ? () => { setPileFold(key, !was); renderList(search.value); } : null));
      }
      if (o.pile && folded) continue;
      const it = document.createElement('div');
      it.className = 'ss-item' + (o.value === current ? ' active' : '') + (o.pile ? ' in-pile' : '');
      it.textContent = o.label;
      it.onclick = () => pick(o);
      list.appendChild(it);
      rows.push({ el: it, o });
    }
    // the keys start from the current choice — while searching, from the first match
    mark(f ? 0 : rows.findIndex(r => r.o.value === current), false);
  };
  const open = () => {
    menu.hidden = false;
    document.addEventListener('click', onOutside);
    search.value = '';
    renderList('');
    setTimeout(() => search.focus(), 0);
  };
  cur.onclick = (e) => { e.stopPropagation(); menu.hidden ? open() : close(); };
  search.oninput = () => renderList(search.value);
  search.onclick = (e) => e.stopPropagation();
  search.onkeydown = (e) => {
    if (!e) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      const down = e.key === 'ArrowDown';
      // from none: the first (↓) or the last (↑); then one step, stopping at either end
      mark(hi < 0 ? (down ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, hi + (down ? 1 : -1))), true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[hi]) pick(rows[hi].o);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      cur.focus();
    }
  };
  renderCur();
  wrap.getValue = () => current;
  return wrap;
}

/**
 * The WireGuard a routing target ends in, if any: the server itself, or the
 * last member of a chain. Anything else (direct, block, a VLESS…) → null.
 */
function wgOfTarget(target) {
  if (!target || target === 'direct' || target === 'block') return null;
  let s = null;
  if (String(target).startsWith('chain:')) {
    const members = chainMembers(state.chains.find(x => 'chain:' + x.id === target));
    s = members[members.length - 1] || null;
  } else s = srvById(target);
  return s && s.protocol === 'wireguard' ? s : null;
}

/** The peer's AllowedIPs, trimmed. */
function wgAllowedIPs(s) {
  const ob = (s && s.outbound) || {};
  const peer = ob.settings && ob.settings.peers && ob.settings.peers[0];
  return ((peer && peer.allowedIPs) || []).map(a => String(a).trim()).filter(Boolean);
}

/** AllowedIPs worth suggesting: the split ranges, never the full-tunnel entries. */
function wgSuggestedRanges(s) { return wgAllowedIPs(s).filter(a => !/\/0$/.test(a)); }

/**
 * The dashed note under a routing row whose target ends in a WireGuard: the
 * ranges its AllowedIPs already names, and where its internal names resolve.
 * `onUse` fills the row's value with those ranges — omit it for the default
 * target, which has no value to fill (then only the notes are shown).
 * Returns null when the target is not a WireGuard, or has nothing to say.
 */
function wgSuggestEl(s, opts) {
  if (!s) return null;
  const { value, onUse } = opts || {};
  const ranges = wgSuggestedRanges(s);
  const dns = (Array.isArray(s.dns) ? s.dns : []).filter(Boolean);
  const showRanges = !!onUse && ranges.length > 0;
  // only /0 entries: the tunnel takes everything, so there is no range to offer
  const fullTunnel = !!onUse && wgAllowedIPs(s).length > 0 && !ranges.length;
  // as the DEFAULT, a split-tunnel WireGuard drops every destination outside
  // its ranges — the warning that matters there
  const splitDefault = !onUse && ranges.length > 0;
  if (!showRanges && !fullTunnel && !splitDefault && !dns.length) return null;

  const el = document.createElement('div');
  el.className = 'adv-suggest';
  const list = ranges.join(', ');
  const bare = (v) => String(v || '').replace(/\s+/g, '');
  let html = '';
  if (showRanges) {
    html += `<span>🧭 ${escapeHtml(t('adv.sugRanges'))}: <code>${escapeHtml(list)}</code></span>`;
    html += bare(value) === bare(list)
      ? `<span class="adv-suggest-applied">✓ ${escapeHtml(t('adv.sugApplied'))}</span>`
      : `<button class="btn ghost adv-suggest-use">${escapeHtml(t('adv.sugUse'))}</button>`;
  }
  if (fullTunnel) html += `<div class="adv-suggest-line">${escapeHtml(t('adv.sugFullTunnel'))}</div>`;
  if (splitDefault) {
    const r = `<code>${escapeHtml(list)}</code>`;
    html += `<div class="adv-suggest-line">⚠ ${escapeHtml(t('adv.sugSplitDefault')).replace('{ranges}', () => r)}</div>`;
  }
  if (dns.length) {
    // task 2 resolves internal names through whichever target owns that DNS
    const addr = `<code>${escapeHtml(dns.join(', '))}</code>`;
    html += `<div class="adv-suggest-line">${escapeHtml(t('adv.sugDns')).replace('{dns}', () => addr)}</div>`;
    if (!(Array.isArray(s.dnsDomains) ? s.dnsDomains : []).length) {
      html += `<div class="adv-suggest-line">${escapeHtml(t('adv.sugDomains'))}</div>`;
    }
  }
  el.innerHTML = html;
  const use = el.querySelector('.adv-suggest-use');
  if (use) use.onclick = () => onUse(list);
  return el;
}

/**
 * Refresh only the note under the default target, so re-rendering it does not
 * disturb the dropdown the user just picked from.
 */
function renderDefaultSuggest() {
  const body = $('#advBody');
  const defRow = body && body.querySelector('.adv-default');
  if (!defRow) return;
  body.querySelectorAll('.adv-suggest-default').forEach(n => n.remove());
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  const def = (prof ? prof.def : state.settings.routeDefault) || (state.servers[0] && state.servers[0].id) || 'direct';
  const el = wgSuggestEl(wgOfTarget(prof ? atBase(def, prof) : def), {});
  if (!el) return;
  el.classList.add('adv-suggest-default');
  defRow.insertAdjacentElement('afterend', el);
}

function renderAdvanced() {
  const wrap = $('#advRules');
  const body = $('#advBody');
  const optAdv = $('#optAdvanced');
  const defMount = $('#advDefaultMount');
  if (!wrap || !optAdv || !defMount) return;

  optAdv.checked = !!state.settings.advancedRouting;
  if (body) body.hidden = !state.settings.advancedRouting;

  // Routing profiles: the list, and the draft of the one being edited (its rule
  // edits wait for Save, as today's did). null on a back end without them —
  // then everything below is today's single advanced routing.
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  renderProfileBar();

  // "…and apply the routing mode too": show which mode that currently is, so
  // the switch is not a promise the user has to go and verify somewhere else.
  const useMode = $('#optAdvUseMode');
  if (useMode) {
    useMode.checked = prof ? !!prof.useMode : !!state.settings.advancedUseMode;
    const now = $('#advUseModeNow');
    if (now) {
      const mode = state.settings.routingMode || 'global';
      const btn = document.querySelector(`#routingSeg .seg-btn[data-mode="${mode}"]`);
      now.hidden = !useMode.checked;
      now.textContent = t('adv.useMode.now').replace('{mode}', (btn && btn.textContent.trim()) || mode);
    }
  }
  // custom rules only apply to the simple modes (configBuilder ignores them under
  // advanced routing) — don't show an editor for something that has no effect
  const simple = $('#simpleRulesCard');
  if (simple) simple.hidden = !!state.settings.advancedRouting;

  // (profiles but none at all: the editor is hidden, and there is nothing to list)
  const rules = prof ? prof.rules : Array.isArray(state.profiles) ? [] : (state.settings.routeRules || []);
  wrap.innerHTML = '';
  if (!rules.length) {
    wrap.innerHTML = `<div class="empty small">${escapeHtml(t('adv.empty'))}</div>`;
  }
  let hasProc = false;
  rules.forEach((r, idx) => {
    if (r.type === 'process') hasProc = true;
    const row = document.createElement('div');
    row.className = 'adv-rule';
    row.dataset.idx = String(idx);   // the flow tree's rule nodes open their row by it
    // a profile's proxy target can dial through a base: its "via" picker
    const viaOn = !!prof && !takesNoVia(r.target);
    const viaCell = viaOn
      ? `<span class="adv-via"><span class="adv-via-label">${escapeHtml(t('rp.via'))}</span><span class="adv-via-mount"></span></span>`
      : '';
    const typeOpts = RULE_TYPES.map(tp =>
      `<option value="${tp}"${tp === r.type ? ' selected' : ''}>${escapeHtml(t('adv.type.' + tp))}</option>`).join('');
    // process rules use a dropdown of running processes; ip/domain get a
    // datalist of common geoip/geosite tokens so the user can pick instead of
    // memorizing them; others a plain free-text value.
    const listAttr = r.type === 'ip' ? ' list="geoipList"' : r.type === 'domain' ? ' list="geositeList"' : '';
    const valueCell = r.type === 'process'
      ? `<select class="select adv-value adv-proc">${processOptions(r.value)}</select>
         <button class="icon-btn adv-proc-refresh" title="${escapeHtml(t('proc.refresh'))}">⟳</button>`
      : `<input class="input adv-value"${listAttr} dir="ltr" placeholder="${escapeHtml(t('adv.valuePh'))}" value="${escapeHtml(r.value || '')}" />`;
    // the grip: the row is dragged by it (the inputs keep their own mouse), Alt+↑/↓ on it moves the rule
    row.innerHTML = `
      <span class="adv-grip" draggable="true" tabindex="0" role="button" aria-label="${escapeHtml(t('rp.dragRule'))}" title="${escapeHtml(t('rp.dragRule'))}">⠿</span>
      <select class="select adv-type">${typeOpts}</select>
      ${valueCell}
      <span class="adv-arrow">→</span>
      <span class="adv-target-mount"></span>
      ${viaCell}
      <button class="icon-btn adv-del" title="${escapeHtml(t('adv.removeRule'))}">🗑</button>`;
    row.querySelector('.adv-type').onchange = (e) => {
      rules[idx].type = e.target.value;
      if (e.target.value === 'process' && !state.procList.length) loadProcList();
      else renderAdvanced();
    };
    const valEl = row.querySelector('.adv-value');
    // An IP or port value no core reads is left out of the config
    // (ruleValues.js) — said here, where it can be fixed, as it is typed: a
    // type changed from domain to IP keeps its value, and example.com is no IP.
    // The note is made only when there is something to say (below the row).
    let unreadable = null;
    const unreadableText = () => {
      // (ruleValues.js sets the global RuleValues; a page without it says nothing)
      const list = typeof RuleValues === 'object' && RuleValues ? RuleValues.unusable(rules[idx].type, rules[idx].value) : [];
      return list.length ? t(rules[idx].type === 'port' ? 'adv.badPorts' : 'adv.badIps').replace('{list}', list.slice(0, 3).join(', ')) : '';
    };
    const sayUnreadable = () => {
      const said = unreadableText();
      if (!unreadable && said) {
        unreadable = document.createElement('div');
        unreadable.className = 'adv-warn';
        row.insertAdjacentElement('afterend', unreadable);
      }
      if (unreadable) { unreadable.hidden = !said; unreadable.textContent = said; }
    };
    // the flow tree follows the value as it is typed (its rules are the draft)
    if (r.type === 'process') valEl.onchange = (e) => { rules[idx].value = e.target.value; if (prof) renderFlowSoon(); };
    else valEl.oninput = (e) => { rules[idx].value = e.target.value; sayUnreadable(); if (prof) renderFlowSoon(); };
    const refresh = row.querySelector('.adv-proc-refresh');
    if (refresh) refresh.onclick = () => loadProcList();
    // searchable target dropdown (handles long config lists)
    row.querySelector('.adv-target-mount').appendChild(
      makeSearchSelect({
        options: profileTargetOptions(prof, r.target), value: r.target,
        // re-render so the AllowedIPs note follows the new target (the dropdown
        // has already closed itself by the time onChange runs)
        onChange: (v) => { rules[idx].target = v; renderAdvanced(); }
      })
    );
    if (viaOn) {
      row.querySelector('.adv-via-mount').appendChild(makeSearchSelect({
        options: viaOptionList(prof, r.target, r.via), value: r.via || 'inherit',
        onChange: (v) => { rules[idx].via = v; renderAdvanced(); }
      }));
    }
    row.querySelector('.adv-del').onclick = () => { rules.splice(idx, 1); renderAdvanced(); };
    wrap.appendChild(row);
    const unreadableNow = unreadableText();
    if (unreadableNow) {
      unreadable = document.createElement('div');
      unreadable.className = 'adv-warn';
      unreadable.textContent = unreadableNow;
      wrap.appendChild(unreadable);
    }
    // a target or a base that is gone: the rule says so, in the danger colour
    const why = prof ? ruleProblem(r, prof) : '';
    if (why) {
      row.classList.add('danger');
      const warn = document.createElement('div');
      warn.className = 'adv-warn';
      warn.textContent = '⚠ ' + t(why);
      wrap.appendChild(warn);
    }
    // when the target ends in a WireGuard, offer its ranges and say where its
    // internal names resolve
    const sug = wgSuggestEl(wgOfTarget(prof ? atBase(r.target, prof) : r.target), {
      value: r.value,
      onUse: (list) => { rules[idx].type = 'ip'; rules[idx].value = list; renderAdvanced(); }
    });
    if (sug) wrap.appendChild(sug);
  });
  // a rule dragged by its grip above or below another, or moved with Alt+↑/↓ on the
  // grip: the real order — this list IS the order the core matches (a draft's edit
  // like any other: Save applies it; today's settings, as a delete there)
  wireRowDrag(wrap, [...wrap.children].filter(c => c.classList.contains('adv-rule')), {
    scope: 'adv',
    keyOf: (row) => row.dataset.idx,
    handleOf: (row) => row.querySelector('.adv-grip'),
    onMove: (from, to, side) => moveRuleRow(rules, Number(from), Number(to), side)
  });

  // default target — searchable dropdown
  const def = (prof ? prof.def : state.settings.routeDefault) || (state.servers[0] && state.servers[0].id) || 'direct';
  defMount.innerHTML = '';
  advDefaultSel = makeSearchSelect({
    options: profileTargetOptions(prof, def), value: def,
    onChange: (v) => {
      if (prof) { prof.def = v; renderProfileExtras(); renderFlowTree(); }
      else state.settings.routeDefault = v;
      renderDefaultSuggest();
    }
  });
  defMount.appendChild(advDefaultSel);
  renderDefaultSuggest();
  // a profile's default via and its base sit next to the default target
  renderProfileExtras();
  renderFlowTree();

  // process-routing options panel (only when a process rule exists)
  const procOpts = $('#procOpts');
  if (procOpts) {
    procOpts.hidden = !hasProc;
    const watch = $('#optProcWatch');
    if (watch) watch.checked = !!state.settings.procRouteWatch;
  }
}

$('#optAdvanced').onchange = async () => {
  const on = $('#optAdvanced').checked;
  const extra = { advancedRouting: on };
  const seed = (state.servers[0] && state.servers[0].id) || 'direct';
  // Seed a default target so the 🧭 entry is immediately usable on the home page.
  if (on && !Array.isArray(state.profiles) && !state.settings.routeDefault) extra.routeDefault = seed;
  await saveSettings(extra);
  // …with profiles: the first one, when none of them could be connected yet
  if (on && Array.isArray(state.profiles) && state.profiles[0] && !state.profiles.some(profileReady)) {
    await patchProfile(state.profiles[0].id, { def: seed });
  }
  renderAdvanced();
  renderPicker();
  toast(on ? t('t.advOn') : t('t.advOff'), 'ok');
};

// Saved on its own rather than with the Save button: it changes nothing about
// the rules, and leaving it pending would make the mode note lie about what the
// next connect will do. With profiles it is the edited profile's own.
$('#optAdvUseMode').onchange = async () => {
  const on = $('#optAdvUseMode').checked;
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  if (prof) await patchProfile(prof.id, { useMode: on });
  else await saveSettings({ advancedUseMode: on });
  updateGuardRows();   // a country bypass under the rules is a direct route too
  renderAdvanced();
};

$('#btnAddRule').onclick = () => {
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  const rules = prof ? prof.rules : (state.settings.routeRules || (state.settings.routeRules = []));
  const firstTarget = (state.servers[0] && state.servers[0].id) || 'direct';
  rules.push({ type: 'ip', value: '', target: firstTarget });
  renderAdvanced();
};

/* process-routing options */
$('#optProcWatch').onchange = async () => {
  // saveSettings offers the reconnect when this is changed while connected
  await saveSettings({ procRouteWatch: $('#optProcWatch').checked });
};
$('#btnClearProcCache').onclick = async () => {
  await window.api.clearProcCache();
  toast(t('proc.cacheCleared'), 'ok');
};
// load the running-process list when opening Routing (for the process picker)
const routingNav = document.querySelector('.nav-item[data-view="routing"]');
if (routingNav) routingNav.addEventListener('click', () => {
  if (advPlans().some(p => (p.rules || []).some(r => r && r.type === 'process'))) loadProcList();
  // the flow tree was drawn while the page was hidden: its lines need the real boxes
  drawFlowSoon();
});

/**
 * Ask the core whether the geo codes in these rules exist in the installed data
 * files, and say which do not.
 *
 * One unknown code — `geosite:ir`, which the app itself used to suggest, is not
 * in geosite.dat at all — makes the core refuse the ENTIRE config, and its
 * message ("code not found in geosite.dat: IR") reads like the geo files are
 * missing. Catching it where the rule is written is the difference between a
 * typo and a connection that will not come up.
 */
async function warnAboutGeoCodes(rules) {
  if (!window.api || !window.api.checkGeoRules) return;
  let res = null;
  try { res = await window.api.checkGeoRules(rules); } catch { return; }
  if (!res || !res.checked || !res.bad || !res.bad.length) return;
  toast(t('adv.geoBad').replace('{codes}', res.bad.join('، ')), 'err');
}

$('#btnSaveAdv').onclick = async () => {
  // a routing profile: its draft becomes the saved profile (routing:setProfiles)
  if (Array.isArray(state.profiles)) {
    const rules = await saveProfileDraft();
    if (!rules) return;
    if ($('#optAdvanced').checked !== !!state.settings.advancedRouting) await saveSettings({ advancedRouting: $('#optAdvanced').checked });
    updateGuardRows();
    renderAdvanced();
    renderPicker();
    $('#advSavedHint').textContent = t('saved');
    setTimeout(() => ($('#advSavedHint').textContent = ''), 1800);
    toast(t('t.advSaved') + ' (' + rules.length + ')', 'ok');
    await warnAboutGeoCodes(rules);
    return;
  }
  // collect from current state (kept in sync by the row handlers) + default select
  const rules = (state.settings.routeRules || [])
    .map(r => ({ type: r.type, value: (r.value || '').trim(), target: r.target }))
    .filter(r => r.value && r.target);
  const routeDefault = advDefaultSel ? advDefaultSel.getValue() : (state.settings.routeDefault || 'direct');
  await saveSettings({
    routeRules: rules, routeDefault,
    advancedRouting: $('#optAdvanced').checked,
    advancedUseMode: $('#optAdvUseMode').checked
  });
  state.settings.routeRules = rules;
  updateGuardRows();   // a `direct` target here contradicts the strict guard too
  renderAdvanced();
  renderPicker();
  $('#advSavedHint').textContent = t('saved');
  setTimeout(() => ($('#advSavedHint').textContent = ''), 1800);
  toast(t('t.advSaved') + ' (' + rules.length + ')', 'ok');
  await warnAboutGeoCodes(rules);
};

/* ----------------------------- routing profiles ----------------------------- */
// Several advanced routings ("profiles"), each with its own rules, default and
// an optional base that its proxy targets dial through. The list is the main
// process's (routing:profiles). On a back end without it state.profiles stays
// null, and every function here leaves today's single advanced routing as it was.

/** The profile a selection connects: '__advanced__' = the first, '__advanced__:<id>' = that one; null otherwise or without profiles. */
function profileOfSel(id) {
  if (!Array.isArray(state.profiles) || id == null) return null;
  if (id === ADV_ID) return state.profiles[0] || null;
  const s = String(id);
  if (!s.startsWith(ADV_ID + ':')) return null;
  const pid = s.slice(ADV_ID.length + 1);
  return state.profiles.find(p => p.id === pid) || null;
}

/** A profile the home picker offers: it has rules or a default. */
function profileReady(p) { return !!p && ((p.rules || []).length > 0 || !!p.def); }

/** The name an advanced-routing selection goes by: its profile's, else "Advanced routing". */
function advSelName(id) {
  const p = profileOfSel(id);
  return (p && p.name) || t('picker.advanced');
}

/** Everything advanced routing holds: the profiles, or today's settings as one. */
function advPlans() {
  if (Array.isArray(state.profiles)) return state.profiles;
  const s = state.settings || {};
  return [{ rules: s.routeRules || [], def: s.routeDefault, useMode: !!s.advancedUseMode }];
}

/** A target that ends where it is: direct, block (or none at all). */
function terminalTarget(tg) { return !tg || tg === 'direct' || tg === 'block'; }

/** A target that never rides on a base: direct, block, none — and the base itself ("exit at the base"). */
function takesNoVia(tg) { return terminalTarget(tg) || tg === TARGET_BASE; }

/** What a target dials: "exit at the base" is the profile's base (null without one); anything else is itself. */
function atBase(tg, prof) { return tg === TARGET_BASE ? ((prof && prof.base) || null) : tg; }

/**
 * A profile as the renderer keeps it: { id, name, rules, def, defVia, useMode,
 * base } (anything else the back end sent rides along untouched). A via is
 * kept only where it means something — on a proxy target, and not 'inherit',
 * which is what a missing one says — so a saved profile and its draft compare
 * equal however either was written.
 */
function normalizeUiProfile(p) {
  const src = (p && typeof p === 'object') ? p : {};
  const rules = (Array.isArray(src.rules) ? src.rules : []).filter(r => r && typeof r === 'object').map((r) => {
    const out = { type: r.type, value: r.value == null ? '' : String(r.value), target: r.target ? String(r.target) : '' };
    if (!takesNoVia(out.target) && r.via && r.via !== 'inherit') out.via = String(r.via);
    return out;
  });
  const def = src.def ? String(src.def) : '';
  return Object.assign({}, src, {
    id: String(src.id || ''),
    name: String(src.name || ''),
    rules,
    def,
    defVia: !takesNoVia(def) && src.defVia && src.defVia !== 'inherit' ? String(src.defVia) : 'inherit',
    useMode: !!src.useMode,
    base: src.base ? String(src.base) : null
  });
}

/**
 * The profiles, from init's data when main sends them there, else asked for.
 * null when the back end has none: the bridge is missing, or its handler is
 * (Electron's "No handler registered", the service's "unknown channel").
 */
async function loadRoutingProfiles(data) {
  if (data && Array.isArray(data.routingProfiles)) return data.routingProfiles.map(normalizeUiProfile);
  if (!window.api || typeof window.api.routingProfiles !== 'function') return null;
  try {
    const res = await window.api.routingProfiles();
    const list = Array.isArray(res) ? res : (res && res.profiles);
    return Array.isArray(list) ? list.map(normalizeUiProfile) : null;
  } catch { return null; }
}

function newProfileId() { return 'rp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

/** `name`, or "name (2)", "name (3)"… — the first that no other profile (but `exceptId`) goes by. */
function uniqueProfileName(name, exceptId) {
  const want = String(name || '').trim() || t('picker.advanced');
  const taken = new Set((state.profiles || []).filter(p => p.id !== exceptId).map(p => p.name));
  if (!taken.has(want)) return want;
  const stem = want.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const next = `${stem} (${n})`;
    if (!taken.has(next)) return next;
  }
}

/* The draft: the profile being edited. Its rules, default, default via and
   base wait for Save, as today's rule edits do; its name and "apply the
   routing mode too" are saved the moment they change. */
let rpDraft = null;

/** The draft of the profile the routing page edits (the first when none is chosen); null without profiles. */
function advDraft() {
  if (!Array.isArray(state.profiles)) return null;
  let p = state.profiles.find(x => x.id === state.profileSel);
  if (!p) { p = state.profiles[0] || null; state.profileSel = p ? p.id : null; }
  if (!p) { rpDraft = null; return null; }
  if (!rpDraft || rpDraft.id !== p.id) rpDraft = normalizeUiProfile(JSON.parse(JSON.stringify(p)));
  return rpDraft;
}

/** What Save writes of a profile. */
function draftKey(p) {
  const n = normalizeUiProfile(p);
  return JSON.stringify([n.rules, n.def, n.defVia, n.base]);
}

/** Whether the draft holds edits that are not saved. */
function draftDirty() {
  if (!rpDraft || !Array.isArray(state.profiles)) return false;
  const saved = state.profiles.find(p => p.id === rpDraft.id);
  return !!saved && draftKey(rpDraft) !== draftKey(saved);
}

/** Leave the draft: at once when nothing in it is unsaved, else only once the user says so. */
function confirmDiscardDraft() {
  return !draftDirty() || window.confirm(t('rp.discard'));
}

/**
 * The base a rule's target dials through — the default's too, as { target:
 * def, via: defVia }: its own via, else ('inherit') the profile's base. None
 * for 'none', for direct and block, and for a target that IS that base
 * ("exit at the base", or the base's own server or chain).
 */
function ruleVia(r, prof) {
  const target = r && r.target;
  if (takesNoVia(target)) return null;
  const v = r.via;
  const via = !v || v === 'inherit' ? ((prof && prof.base) || null) : (v === 'none' ? null : v);
  return via && via !== target ? via : null;
}

/**
 * Why a target or a base cannot be dialled — an i18n key, '' when it can: a
 * server gone, a chain gone or short; "exit at the base" of a profile (`prof`)
 * without a base, or whose base is gone.
 */
function refProblem(ref, prof) {
  if (ref === TARGET_BASE) {
    const base = prof && prof.base;
    return !base ? 'rp.why.noBase' : refProblem(base) ? 'rp.why.baseGone' : '';
  }
  if (terminalTarget(ref)) return '';
  if (String(ref).startsWith('chain:')) return chainReady(chainById(String(ref).slice(6))) ? '' : 'rp.why.chainGone';
  return srvById(ref) ? '' : 'rp.why.serverGone';
}

/** What is wrong with one rule of a profile ('' when nothing): its target, else the base it dials through. */
function ruleProblem(r, prof) {
  const own = refProblem(r && r.target, prof);
  if (own) return own;
  const via = ruleVia(r, prof);
  return via && refProblem(via) ? 'rp.why.baseGone' : '';
}

/** Whether a profile could not be connected as it stands: a rule, its default or its base points at nothing. */
function profileBroken(p) {
  if (!p) return false;
  if ((p.rules || []).some(r => r && String(r.value || '').trim() && ruleProblem(r, p))) return true;
  const def = p.def || (state.servers[0] && state.servers[0].id) || 'direct';
  return !!ruleProblem({ target: def, via: p.defVia }, p) || !!(p.base && refProblem(p.base));
}

/** The name of a server or chain reference, plain ('—' when it is gone). "Exit at the base" needs its profile (`prof`). */
function refName(ref, prof) {
  if (ref === TARGET_BASE) return prof && prof.base ? refName(prof.base) : '—';
  if (String(ref).startsWith('chain:')) {
    const c = chainById(String(ref).slice(6));
    return c ? c.name : '—';
  }
  const s = srvById(ref);
  return s ? s.name : '—';
}

/**
 * [{value,label}] for a via picker: the profile's base (inherit, named), none,
 * the current choice when it is gone (so the picker shows it rather than a
 * blank), then every server and ready chain but the target itself. The gone
 * one has no pile: after the piles it would sit under the last head, folded
 * or not, as if it were one of that pile's configs.
 */
function viaOptionList(prof, target, current) {
  const base = prof && prof.base;
  const opts = [
    { value: 'inherit', label: base ? t('rp.viaInherit').replace('{base}', () => targetLabel(base)) : t('rp.viaInheritNone') },
    { value: 'none', label: t('rp.viaNone') }
  ];
  const piled = poolTargetOptions(current).filter(o => o.value !== target);
  if (current && !opts.some(o => o.value === current) && !piled.some(o => o.value === current)) opts.push({ value: current, label: '⚠ ' + targetLabel(current) });
  return opts.concat(piled);
}

/** [{value,label}] for the base picker: none, a gone current one (before the piles, as in viaOptionList), then every server and ready chain. */
function baseOptionList(current) {
  const opts = [{ value: '', label: t('rp.baseNone') }];
  const piled = poolTargetOptions(current);
  if (current && !piled.some(o => o.value === current)) opts.push({ value: current, label: '⚠ ' + targetLabel(current) });
  return opts.concat(piled);
}

/**
 * Write the list (routing:setProfiles) and take the back end's answer as the
 * truth. `opts.select` moves the editor to that profile, `opts.resetDraft`
 * drops the draft (it is what was just saved). An edit of the profile that is
 * up is saved, not live: main says so in pendingReconnect, and a key that is
 * new there brings the same offer to reconnect a settings save does.
 */
async function persistProfiles(list, opts = {}) {
  let res = null;
  try { res = await window.api.setRoutingProfiles(list); }
  catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
  if (!res || res.ok === false) {
    toast(t('t.failed') + (res && res.error ? ': ' + res.error : ''), 'err');
    return false;
  }
  const before = (state.pendingReconnect || []).slice();
  state.profiles = (Array.isArray(res.profiles) ? res.profiles : list).map(normalizeUiProfile);
  if (opts.select) state.profileSel = opts.select;
  if (opts.resetDraft) rpDraft = null;
  if (Array.isArray(res.pendingReconnect)) setPending(res.pendingReconnect);
  afterProfilesChanged();
  if (state.connected && (state.pendingReconnect || []).some(k => !before.includes(k))) await promptApplySettings();
  return true;
}

/** Everything drawn from the profiles: the routing page, the picker, the home path and the guard note. */
function afterProfilesChanged() {
  renderAdvanced();
  renderPicker();
  refreshConnLabels();
  updateGuardRows();
}

/** Change fields of a saved profile at once (its name, useMode or default), and the draft's with it. */
async function patchProfile(id, patch) {
  if (!Array.isArray(state.profiles)) return false;
  const list = state.profiles.map(p => (p.id === id ? normalizeUiProfile(Object.assign({}, p, patch)) : p));
  if (rpDraft && rpDraft.id === id) Object.assign(rpDraft, patch);
  const ok = await persistProfiles(list);
  if (!ok && rpDraft && rpDraft.id === id) {
    const saved = state.profiles.find(p => p.id === id);
    if (saved) for (const k of Object.keys(patch)) rpDraft[k] = saved[k];
    renderAdvanced();
  }
  return ok;
}

/** Save: the draft's rules (the empty ones dropped), default, default via and base. Resolves to the saved rules, or null. */
async function saveProfileDraft() {
  const d = Array.isArray(state.profiles) ? advDraft() : null;
  if (!d) return null;
  const rules = d.rules
    .map(r => Object.assign({ type: r.type, value: String(r.value || '').trim(), target: r.target }, r.via ? { via: r.via } : {}))
    .filter(r => r.value && r.target);
  const def = (advDefaultSel && advDefaultSel.getValue()) || d.def;
  const useMode = $('#optAdvUseMode') ? !!$('#optAdvUseMode').checked : !!d.useMode;
  const next = normalizeUiProfile(Object.assign({}, d, { rules, def, useMode }));
  const list = state.profiles.map(p => (p.id === d.id ? next : p));
  return (await persistProfiles(list, { resetDraft: true })) ? next.rules : null;
}

async function addProfile() {
  if (!Array.isArray(state.profiles) || !confirmDiscardDraft()) return;
  const p = normalizeUiProfile({
    id: newProfileId(),
    name: uniqueProfileName(t('rp.newName').replace('{n}', state.profiles.length + 1)),
    rules: [], def: (state.servers[0] && state.servers[0].id) || 'direct', defVia: 'inherit', useMode: false, base: null
  });
  await persistProfiles([...state.profiles, p], { select: p.id, resetDraft: true });
}

async function renameProfile(id, name) {
  const p = (state.profiles || []).find(x => x.id === id);
  const clean = String(name || '').trim();
  if (!p || !clean || clean === p.name) { renderProfileBar(); return; }
  await patchProfile(id, { name: uniqueProfileName(clean, id) });
  // the field still has focus, so the redraw left it alone: show the name it got ("Work (2)")
  const saved = (state.profiles || []).find(x => x.id === id);
  const field = $('#rpName');
  if (saved && field && state.profileSel === id) field.value = saved.name;
}

/** A copy of the saved profile, named "<name> (2)", right after it — and edited next. */
async function duplicateProfile(id) {
  const p = (state.profiles || []).find(x => x.id === id);
  if (!p || !confirmDiscardDraft()) return;
  const copy = normalizeUiProfile(Object.assign(JSON.parse(JSON.stringify(p)), { id: newProfileId(), name: uniqueProfileName(p.name) }));
  const list = state.profiles.slice();
  list.splice(list.indexOf(p) + 1, 0, copy);
  await persistProfiles(list, { select: copy.id, resetDraft: true });
}

async function deleteProfile(id) {
  const p = (state.profiles || []).find(x => x.id === id);
  if (!p) return;
  if (state.profiles.length <= 1) { toast(t('rp.lastOne'), 'warn'); return; }
  if (!window.confirm(t('rp.confirmDelete').replace('{name}', () => p.name))) return;
  const list = state.profiles.filter(x => x.id !== id);
  await persistProfiles(list, { select: list[0].id, resetDraft: true });
}

/** The default profile is the first: what plain '__advanced__' (LuCI, an older selection) connects. */
async function makeDefaultProfile(id) {
  const p = (state.profiles || []).find(x => x.id === id);
  if (!p || state.profiles[0] === p) return;
  await persistProfiles([p, ...state.profiles.filter(x => x !== p)]);
}

function selectProfileForEdit(id) {
  if (id === state.profileSel || !confirmDiscardDraft()) return;
  state.profileSel = id;
  rpDraft = null;
  renderAdvanced();
}

/** A <span> of `cls` holding `text`, appended to `parent`. */
function spanIn(parent, cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  parent.appendChild(s);
  return s;
}

/** The profile list (tabs: ★ the default, ● the one up, the danger colour for one that points at nothing) and the edited one's head. */
function renderProfileBar() {
  const bar = $('#rpBar');
  const list = $('#rpList');
  const head = $('#rpHead');
  if (!bar || !list || !head) return;
  const on = Array.isArray(state.profiles);
  const prof = on ? advDraft() : null;
  bar.hidden = !on;
  head.hidden = !prof;
  const empty = $('#rpEmpty');
  if (empty) empty.hidden = !on || !!prof;
  const editor = $('#advEditor');
  if (editor) editor.hidden = on && !prof;
  list.innerHTML = '';
  if (!on) return;
  list.setAttribute('aria-label', t('rp.listLabel'));
  state.profiles.forEach((p, i) => {
    const active = !!prof && p.id === prof.id;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rp-tab' + (active ? ' active' : '') + (profileBroken(p) ? ' danger' : '');
    b.dataset.id = p.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', active ? 'true' : 'false');
    spanIn(b, 'rp-tab-ico', '🧭');
    spanIn(b, 'rp-tab-name', p.name || t('picker.advanced'));
    if (i === 0) spanIn(b, 'rp-tab-def', '★').title = t('rp.isDefault');
    if (profileLive(p.id)) spanIn(b, 'rp-tab-live', '●').title = t('rp.flowLive');
    b.onclick = () => selectProfileForEdit(p.id);
    list.appendChild(b);
  });
  if (!prof) return;
  const saved = state.profiles.find(p => p.id === prof.id) || prof;
  const nameIn = $('#rpName');
  if (nameIn && document.activeElement !== nameIn) nameIn.value = saved.name;
  const isDefault = state.profiles[0] === saved;
  $('#rpDefBadge').hidden = !isDefault;
  $('#btnRpDefault').hidden = isDefault;
  for (const [sel, key] of [['#btnRpDup', 'rp.duplicate'], ['#btnRpShare', 'rp.copyLink'], ['#btnRpDel', 'rp.delete']]) {
    const el = $(sel);
    el.title = t(key);
    el.setAttribute('aria-label', t(key));
  }
  const del = $('#btnRpDel');
  del.disabled = state.profiles.length <= 1;
  if (del.disabled) del.title = t('rp.lastOne');
  refreshRpStart();
}

/**
 * The ▶ of the routing being edited, as a config card has one: connected, the tunnel is rebuilt for it (connectOnce) and
 * an armed kill switch seals the gap. On the live one it disconnects, as a config's does.
 */
function refreshRpStart() {
  const btn = $('#btnRpStart');
  if (!btn) return;
  const d = Array.isArray(state.profiles) ? advDraft() : null;
  if (!d) return;
  const busy = !!state.connecting;
  const live = profileLive(d.id);
  btn.textContent = busy ? '■ ' + t('power.cancel') : live ? '■ ' + t('power.disconnect') : '▶ ' + t('power.connect');
  btn.title = busy ? t('power.cancelHint') : live ? t('power.disconnect') : t('rp.startHint');
  btn.setAttribute('aria-label', btn.title);
  const saved = state.profiles.find(p => p.id === d.id);
  btn.disabled = !busy && !live && !(profileReady(d) || profileReady(saved));
}

async function startProfile() {
  if (state.connecting) return cancelConnect();
  const d = Array.isArray(state.profiles) ? advDraft() : null;
  if (!d) return;
  if (profileLive(d.id)) return disconnect();
  // what is on screen is what starts
  if (draftDirty() && !(await saveProfileDraft())) return;
  return connect(ADV_ID + ':' + d.id);
}

/** Next to the default target: its via picker (a proxy default only) and the profile's base picker. */
function renderProfileExtras() {
  const viaWrap = $('#advDefVia');
  const viaMount = $('#advDefViaMount');
  const baseRow = $('#advBaseRow');
  const baseMount = $('#advBaseMount');
  if (!viaWrap || !viaMount || !baseRow || !baseMount) return;
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  viaMount.innerHTML = '';
  baseMount.innerHTML = '';
  baseRow.hidden = !prof;
  const def = prof ? ((advDefaultSel && advDefaultSel.getValue()) || prof.def) : '';
  viaWrap.hidden = !prof || takesNoVia(def);
  const why = $('#advBaseWhy');
  if (!prof) { if (why) why.hidden = true; return; }
  if (!takesNoVia(def)) {
    viaMount.appendChild(makeSearchSelect({
      options: viaOptionList(prof, def, prof.defVia), value: prof.defVia || 'inherit',
      onChange: (v) => { prof.defVia = v; renderFlowTree(); }
    }));
  }
  baseMount.appendChild(makeSearchSelect({
    options: baseOptionList(prof.base), value: prof.base || '',
    // every "inherit" label and every rule's danger note follow the base
    onChange: (v) => { prof.base = v || null; renderAdvanced(); }
  }));
  const k = prof.base ? refProblem(prof.base) : '';
  if (why) {
    why.hidden = !k;
    why.textContent = k ? '⚠ ' + t('rp.why.baseGone') : '';
  }
}

/* ------------------------- the flow tree (rules → bases → targets) ------------------------- */

/** The glyph of a rule type in the flow tree. */
function ruleTypeIcon(type) {
  return type === 'ip' ? '📍' : type === 'port' ? '🔌' : type === 'process' ? '⚙' : '🌐';
}

/** A group's values, short: the first two, how many more, and all of them (the tooltip). */
function ruleSummary(items) {
  const all = [];
  for (const it of items || []) {
    for (const v of String((it && it.value) || '').split(',')) {
      const s = v.trim();
      if (s) all.push(s);
    }
  }
  return { text: all.slice(0, 2).join(', '), more: Math.max(0, all.length - 2), full: all.join(', ') };
}

/**
 * The rules the app lays around a profile's own (configBuilder, advanced
 * plan), in the order the core matches them: ads → block before the user's
 * rules (while ad blocking is on); after them the local network → direct
 * (always), then the routing mode's country → direct when the profile
 * applies the mode ("Iran direct"). `at`: 'before' | 'after' the user's rules.
 */
function appRouteRules(prof) {
  const s = state.settings || {};
  const out = [];
  // without the geo files the core has no geo rule at all (configBuilder's `geo`)
  const geo = geoReady();
  if (s.blockAds && geo) out.push({ sys: 'ads', at: 'before', target: 'block' });
  out.push({ sys: 'lan', at: 'after', target: 'direct' });
  const mode = s.routingMode || 'global';
  if (geo && prof && prof.useMode && (mode === 'bypass-ir' || mode === 'bypass-cn')) out.push({ sys: mode === 'bypass-ir' ? 'ir' : 'cn', at: 'after', target: 'direct' });
  return out;
}

/** Are the geo files there (the geosite/geoip rules exist only with them)? Not known yet: yes. */
function geoReady() {
  const a = state.assets;
  return !a || !!(a.geoip && a.geosite);
}

/** An app rule's glyph and words: [icon, label key, note key]. */
function appRuleWords(sys) {
  return sys === 'ads' ? ['🚫', 'rp.sys.ads', 'rp.sys.adsNote']
    : sys === 'lan' ? ['🏠', 'rp.sys.lan', 'rp.sys.lanNote']
    : sys === 'ir' ? ['🇮🇷', 'rp.sys.ir', 'rp.sys.modeNote']
    : ['🇨🇳', 'rp.sys.cn', 'rp.sys.modeNote'];
}

/**
 * A profile's flow, as data. Left to right (RTL mirrors it), the way traffic
 * goes — from here, through a base, to where it leaves:
 *   groups  — the rules in the order the core matches them: the app's own
 *             (ads before the user's; the local network and the routing
 *             mode's country after), the user's (consecutive ones to the same
 *             target and base as one node), then the default as "everything
 *             else";
 *   bases   — each drawn once, between the rules and the targets: every rule
 *             through it points at it, and it points on at each target;
 *   targets — one node per target and base it dials through (a server used
 *             both directly and via a base is two: two outbounds). "Exit at
 *             the base" is the base's own exit (kind 'exit').
 * Edges run rule → base → target, or rule → target without a base; direct and
 * block end where they are. A target or base that is gone carries `why` (an
 * i18n key) and its edges are danger. `tags` are the outbounds whose live
 * counters a node shows.
 */
function flowModel(prof) {
  const groups = [], targets = [], bases = [], edges = [];
  const tIndex = {}, bIndex = {}, drawn = new Set();
  const edge = (from, to, danger) => {
    const k = from + '\u0000' + to;
    if (drawn.has(k)) return;
    drawn.add(k);
    edges.push({ from, to, danger: !!danger });
  };
  const baseNode = (ref, first) => {
    const key = 'b:' + ref;
    if (!bIndex[key]) {
      bIndex[key] = { key, kind: 'base', ref, why: refProblem(ref) ? 'rp.why.baseGone' : '', tags: [baseTagFor(ref)], first, into: 0 };
      bases.push(bIndex[key]);
    }
    return bIndex[key];
  };
  const targetNode = (ref, via, first) => {
    const key = 't:' + ref + (via ? '@' + via : '');
    if (!tIndex[key]) {
      const exit = ref === TARGET_BASE;
      const base = exit ? (prof.base || null) : via;
      const kind = exit ? 'exit' : ref === 'direct' || ref === 'block' ? ref
        : String(ref).startsWith('chain:') ? 'chain' : (srvById(ref) || {}).protocol === 'group' ? 'group' : 'server';
      // "exit at the base" is the base's own outbound, dialled directly
      const tags = exit ? (base ? [outboundTagFor(base)] : []) : [via ? viaTagFor(ref, via) : outboundTagFor(ref)];
      tIndex[key] = { key, kind, ref, via: base, why: refProblem(ref, prof), tags, first };
      targets.push(tIndex[key]);
      if (base) {
        const b = baseNode(base, first);
        b.into++;
        edge(b.key, key, !!b.why || !!tIndex[key].why);
      }
    }
    return tIndex[key];
  };
  // a rule's line enters at the base it rides on, else at its target
  const ruleEdge = (g, tn) => edge(g.key, tn.via ? 'b:' + tn.via : tn.key, !!tn.why || (!!tn.via && !!bIndex['b:' + tn.via].why));
  const appRule = (r) => {
    const tn = targetNode(r.target, null, null);
    const g = { key: 'sys-' + r.sys, kind: 'rule', sys: r.sys, isDefault: false, idxs: [], items: [], target: r.target, via: null, to: tn.key };
    groups.push(g);
    ruleEdge(g, tn);
  };
  const app = appRouteRules(prof);
  app.filter(r => r.at === 'before').forEach(appRule);
  (prof.rules || []).forEach((r, idx) => {
    // a row still being written (no value yet) does nothing — Save drops it
    if (!r || !r.target || !String(r.value || '').trim()) return;
    const via = ruleVia(r, prof);
    const last = groups[groups.length - 1];
    if (last && !last.sys && last.target === r.target && last.via === via && last.idxs[last.idxs.length - 1] === idx - 1) {
      last.idxs.push(idx);
      last.items.push({ type: r.type, value: r.value });
      return;
    }
    const tn = targetNode(r.target, via, idx);
    const g = { key: 'g' + idx, kind: 'rule', isDefault: false, idxs: [idx], items: [{ type: r.type, value: r.value }], target: r.target, via, to: tn.key };
    groups.push(g);
    ruleEdge(g, tn);
  });
  app.filter(r => r.at === 'after').forEach(appRule);
  // what the builder takes when no default is set: the first server, else direct
  const def = prof.def || (state.servers[0] && state.servers[0].id) || 'direct';
  const dv = ruleVia({ target: def, via: prof.defVia }, prof);
  const dt = targetNode(def, dv, 'def');
  const dg = { key: 'def', kind: 'rule', isDefault: true, idxs: [], items: [], target: def, via: dv, to: dt.key };
  groups.push(dg);
  ruleEdge(dg, dt);
  return { profileId: prof.id, groups, targets, bases, edges };
}

let rfModel = null;   // the flow tree on screen (its edges are drawn from it)

/** A node of the flow tree: a real button (keyboard-reachable), keyed for its edges. */
function flowButton(cls, key) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'rf-node ' + cls;
  b.dataset.key = key;
  return b;
}

/** Where a rule leads, in words: "<base> → <target>" ("exit at the base": "<base> → out from there"). */
function flowRuleTo(g, prof) {
  if (g.target === TARGET_BASE) {
    return prof && prof.base ? '⚓ ' + refName(prof.base) + ' ' + flowArrow() + ' ' + t('rp.exitHere') : t('rp.exitAtBaseNone');
  }
  const to = g.target === 'direct' ? t('adv.direct') : g.target === 'block' ? t('adv.block') : refName(g.target);
  return g.via ? '⚓ ' + refName(g.via) + ' ' + flowArrow() + ' ' + to : to;
}

function flowRuleNode(g, prof) {
  const b = flowButton('rf-rule' + (g.isDefault ? ' rf-default' : '') + (g.sys ? ' rf-app' : ''), g.key);
  const to = flowRuleTo(g, prof);
  // the grip: every row moves (wireRowDrag); the app's own and the default only on screen
  spanIn(b, 'rf-grip', '⠿');
  if (g.sys) {
    const [icon, label, note] = appRuleWords(g.sys);
    spanIn(b, 'rf-ico', icon);
    spanIn(b, 'rf-label', t(label));
    // where it comes from, on its own line: the label keeps the room it has
    spanIn(b, 'rf-sub', t(note));
    b.title = t(label) + ' → ' + to + ' — ' + t(note) + ' — ' + t('rp.sysFixed');
  } else if (g.isDefault) {
    spanIn(b, 'rf-ico', '↓');
    spanIn(b, 'rf-label', t('rp.everythingElse'));
    b.title = t('rp.everythingElse') + ' → ' + to + ' — ' + t('rp.sysFixed');
  } else {
    const nums = g.idxs.map(i => String(i + 1).padStart(2, '0'));
    spanIn(b, 'rf-idx', nums.length > 1 ? nums[0] + '–' + nums[nums.length - 1] : nums[0]);
    spanIn(b, 'rf-ico', [...new Set(g.items.map(it => it.type))].map(ruleTypeIcon).join(''));
    const sum = ruleSummary(g.items);
    spanIn(b, 'rf-label', sum.text || '—').dir = 'ltr';
    if (sum.more) spanIn(b, 'rf-more', '+' + sum.more);
    b.title = sum.full + ' → ' + to;
  }
  // the narrow (stacked) layout has no lines: this says where the rule goes instead
  spanIn(b, 'rf-to', flowArrow() + ' ' + to);
  b.setAttribute('aria-label', b.title);
  b.onclick = () => flowNodeClick(g);
  return b;
}

/** A base or a target node: what it is, the base it is reached through, why it is broken, its live speed. */
function flowRefNode(n) {
  const isBase = n.kind === 'base';
  const terminal = n.kind === 'direct' || n.kind === 'block';
  const cls = isBase ? 'rf-base' : 'rf-target to-' + (terminal ? n.kind : n.kind === 'exit' ? 'exit' : 'proxy');
  const b = flowButton(cls + (n.why ? ' danger' : ''), n.key);
  const icon = isBase ? '⚓' : n.kind === 'exit' ? '🌐' : n.kind === 'direct' ? '↗' : n.kind === 'block' ? '⛔' : n.kind === 'chain' ? '⛓' : n.kind === 'group' ? '⧉' : '🛡';
  const label = n.kind === 'direct' ? t('adv.direct') : n.kind === 'block' ? t('adv.block')
    : n.kind === 'exit' ? t('rp.exitHere') : refName(n.ref);
  spanIn(b, 'rf-ico', icon);
  spanIn(b, 'rf-label', label);
  const parts = [label];
  if (isBase) {
    spanIn(b, 'rf-tag', t('rp.base'));
    parts.push(t('rp.base'));
  } else if (n.via) {
    const via = (n.kind === 'exit' ? t('rp.fromBase') : t('rp.viaBase')).replace('{base}', () => refName(n.via));
    spanIn(b, 'rf-sub', via);
    parts.push(via);
  }
  if (n.why) {
    spanIn(b, 'rf-why', '⚠ ' + t(n.why));
    parts.push(t(n.why));
  }
  // block carries nothing worth counting
  if (n.kind !== 'block' && n.tags.length) spanIn(b, 'rf-traffic', '').dataset.tags = n.tags.join(',');
  b.title = parts.join(' — ');
  b.setAttribute('aria-label', b.title);
  b.onclick = () => flowNodeClick(n);
  return b;
}

/** Draw the flow tree of the profile being edited — its draft, so an edit shows before it is saved. */
function renderFlowTree() {
  const wrap = $('#rpFlowWrap');
  const host = $('#rpFlow');
  if (!wrap || !host) return;
  const prof = Array.isArray(state.profiles) ? advDraft() : null;
  wrap.hidden = !prof;
  host.innerHTML = '';
  rfModel = prof ? applyFlowOrder(flowModel(prof), prof.id) : null;
  // the switch by the title: what a move of a row changes
  mountFlowOrderBar($('#rpFlowOrder'), renderFlowTree);
  if (!rfModel) return;
  const grid = document.createElement('div');
  grid.className = 'rf' + (rfModel.bases.length ? '' : ' no-bases');
  const column = (cls, label) => {
    const box = document.createElement('div');
    box.className = 'rf-colwrap';
    spanIn(box, 'rf-head', label);
    const col = document.createElement('div');
    col.className = 'rf-col ' + cls;
    col.setAttribute('role', 'group');
    col.setAttribute('aria-label', label);
    box.appendChild(col);
    grid.appendChild(box);
    return col;
  };
  // in the order traffic takes them: the rule, the base it rides on, where it leaves
  const rulesCol = column('rf-rules', t('rp.colRules'));
  for (const g of rfModel.groups) rulesCol.appendChild(flowRuleNode(g, prof));
  // a row dragged above or below another (or Alt+↑/↓ on it): its display order; in the
  // real-order mode a rule of the user's own reorders the draft's rules, as the editor does
  const model = rfModel;
  wireRowDrag(rulesCol, [...rulesCol.children], {
    scope: 'rf:' + prof.id,
    keyOf: (n) => n.dataset.key,
    onMove: (from, to, side) => moveFlowRow(model, prof, from, to, side, {
      real: flowRealOrder(),
      onRules: (rules) => { prof.rules = rules; renderAdvanced(); },
      redraw: renderFlowTree
    })
  });
  if (rfModel.bases.length) {
    const basesCol = column('rf-bases', t('rp.colBases'));
    for (const n of rfModel.bases) {
      const el = flowRefNode(n);
      el.title += ' — ' + t('rp.sysFixed');
      basesCol.appendChild(el);
    }
    // the bases: their order on screen only, never the routing
    wireRowDrag(basesCol, [...basesCol.children], {
      scope: 'rfb:' + prof.id,
      keyOf: (n) => n.dataset.key,
      onMove: (from, to, side) => moveBaseRow(model, from, to, side, renderFlowTree)
    });
  }
  const targetsCol = column('rf-targets', t('rp.colTargets'));
  for (const n of rfModel.targets) targetsCol.appendChild(flowRefNode(n));
  // the lines: one SVG under the nodes, drawn once the boxes are laid out
  const layer = document.createElement('div');
  layer.className = 'rf-edges';
  layer.setAttribute('aria-hidden', 'true');
  grid.appendChild(layer);
  host.appendChild(grid);
  // rows not in the real order: the hint under the editor must not mislead
  const note = flowOrderNote(rfModel, renderFlowTree);
  if (note) host.appendChild(note);
  applyFlowTraffic(lastPerOutbound);
  // a node carrying a running group (v1.28): drawn again, marked again — its box follows it
  gmDecorateFlows();
  drawFlowSoon();
}

/**
 * A click on a node opens what it stands for: a rule its row in the editor,
 * the default its row; a server its edit form, a chain its card. Direct,
 * block and anything gone have no editor — the rule that uses them opens, and
 * a gone base its picker. The app's own rules open their switch (ads, the
 * routing mode); "exit at the base" opens the base picker.
 */
function flowNodeClick(n) {
  if (n.kind === 'rule' && n.sys) {
    const ads = $('#optBlockAds');
    if (n.sys === 'ads') return flashInto(ads && ads.closest ? ads.closest('.switch-row') : null);
    if (n.sys === 'ir' || n.sys === 'cn') return flashInto($('#routingSeg'));
    return undefined;
  }
  if (n.kind === 'rule') return focusAdvRow(n.isDefault ? null : n.idxs[0]);
  if (n.kind === 'exit') return flashInto($('#advBaseRow'), '.ss-current');
  const ref = n.ref;
  if (!n.why && String(ref).startsWith('chain:')) return openChainCard(String(ref).slice(6));
  // a group (v1.27, as a target or a base): its card on the chains & groups page
  if (!n.why && (state.groups || []).some(g => g && g.id === ref)) return openGroupCard(ref);
  if (!n.why && !terminalTarget(ref)) return openEdit(ref);
  if (n.kind === 'base') return flashInto($('#advBaseRow'), '.ss-current');
  return focusAdvRow(n.first === 'def' || n.first == null ? null : n.first);
}

/** Scroll to an element, light it up for a moment and focus `focusSel` inside it. */
function flashInto(el, focusSel) {
  if (!el) return;
  if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
  const f = focusSel && el.querySelector ? el.querySelector(focusSel) : null;
  if (f && f.focus) f.focus({ preventScroll: true });
}

/** A rule's row in the editor (idx null: the default's). */
function focusAdvRow(idx) {
  let el = null;
  if (idx == null) el = $('#advBody') ? $('#advBody').querySelector('.adv-default') : null;
  else el = $$('#advRules .adv-rule').find(r => r.dataset.idx === String(idx)) || null;
  flashInto(el, '.adv-value, .ss-current');
}

/** A chain's card on the chains page — its tab, the card open. */
function openChainCard(cid) {
  showView('chain');
  cgReveal('chains', 'c:' + cid);
  flashInto($$('#chainsWrap .chain-card').find(c => c.dataset.chainId === cid) || null, '.chain-name');
}

/**
 * Each edge as an SVG path, from the boxes of its two nodes (`rects` by key,
 * `box` the tree's own): the source's far side to the target's near side — in
 * RTL the far side is the left — as an S-curve between the columns.
 *
 * `avoid`: boxes a line must not run through (the bases, for a rule that goes
 * straight to its target past their column). A line whose curve would cross
 * one bends around it instead: through the nearest clear height of that
 * column — above it, below it, or a gap between two — level there, so it reads
 * as passing by rather than going in. Without `avoid`, the curves of before.
 */
function flowEdgePaths(edges, rects, box, rtl, avoid) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const PAD = 12;   // the clearance a line keeps from a box it passes
  const blocks = (avoid || []).map(r => ({ l: r.left - box.left - PAD, r: r.right - box.left + PAD, t: r.top - box.top - PAD, b: r.bottom - box.top + PAD }));
  const out = [];
  for (const e of edges || []) {
    const a = rects[e.from], b = rects[e.to];
    if (!a || !b) continue;
    const x1 = (rtl ? a.left : a.right) - box.left;
    const y1 = a.top + a.height / 2 - box.top;
    const x2 = (rtl ? b.right : b.left) - box.left;
    const y2 = b.top + b.height / 2 - box.top;
    const c = (x2 - x1) / 2;
    const curve = `M${r1(x1)} ${r1(y1)} C${r1(x1 + c)} ${r1(y1)} ${r1(x2 - c)} ${r1(y2)} ${r1(x2)} ${r1(y2)}`;
    // the boxes strictly between the two ends (never the ones it starts or ends at)
    const lo = Math.min(x1, x2), hi = Math.max(x1, x2);
    const between = blocks.filter(o => o.l > lo && o.r < hi);
    let d = curve;
    if (between.length) {
      const at = (t) => {
        const u = 1 - t;
        return {
          x: u * u * u * x1 + 3 * u * u * t * (x1 + c) + 3 * u * t * t * (x2 - c) + t * t * t * x2,
          y: u * u * u * y1 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y2
        };
      };
      let hit = false;
      for (let i = 1; i < 32 && !hit; i++) {
        const p = at(i / 32);
        hit = between.some(o => p.x > o.l && p.x < o.r && p.y > o.t && p.y < o.b);
      }
      if (hit) {
        // the clear heights of that column: above the first box, below the last, a gap wide enough between two
        const col = between.slice().sort((p, q) => p.t - q.t);
        const xw = col.reduce((s, o) => s + (o.l + o.r) / 2, 0) / col.length;
        const ys = [col[0].t, col[col.length - 1].b];
        for (let i = 1; i < col.length; i++) if (col[i].t - col[i - 1].b >= 4) ys.push((col[i].t + col[i - 1].b) / 2);
        const straight = y1 + (y2 - y1) * (xw - x1) / ((x2 - x1) || 1);
        const yw = ys.reduce((best, y) => (Math.abs(y - straight) < Math.abs(best - straight) ? y : best), ys[0]);
        // level across the whole column — in before its first box, out after its last — never cutting a corner
        const L = Math.min(...col.map(o => o.l)), R = Math.max(...col.map(o => o.r));
        const wa = x1 < x2 ? L : R, wb = x1 < x2 ? R : L;
        const c1 = (wa - x1) / 2, c2 = (x2 - wb) / 2;
        d = `M${r1(x1)} ${r1(y1)} C${r1(x1 + c1)} ${r1(y1)} ${r1(wa - c1)} ${r1(yw)} ${r1(wa)} ${r1(yw)}` +
          ` L${r1(wb)} ${r1(yw)} C${r1(wb + c2)} ${r1(yw)} ${r1(x2 - c2)} ${r1(y2)} ${r1(x2)} ${r1(y2)}`;
      }
    }
    out.push({ from: e.from, to: e.to, danger: !!e.danger, d });
  }
  return out;
}

/** Draw the tree's lines from where its nodes landed. Nothing while it is hidden — the ResizeObserver draws it when it shows. */
function drawFlowEdges() {
  const host = $('#rpFlow');
  const grid = host && host.querySelector ? host.querySelector('.rf') : null;
  const layer = grid ? grid.querySelector('.rf-edges') : null;
  if (!layer || !rfModel || typeof grid.getBoundingClientRect !== 'function') return;
  const box = grid.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const rects = {};
  for (const n of grid.querySelectorAll('.rf-node')) rects[n.dataset.key] = n.getBoundingClientRect();
  const rtl = getComputedStyle(grid).direction === 'rtl';
  const w = Math.ceil(box.width), h = Math.ceil(box.height);
  // everything below is a literal or a number: the boxes' coordinates
  const head = '<path d="M0 0 L8 4 L0 8 z"/></marker>';
  const markers = '<marker id="rfArrow" class="rf-mark" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">' + head +
    '<marker id="rfArrowBad" class="rf-mark bad" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">' + head;
  layer.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" focusable="false"><defs>${markers}</defs>` +
    flowEdgePaths(rfModel.edges, rects, box, rtl, [...grid.querySelectorAll('.rf-base')].map(n => n.getBoundingClientRect()))
      .map(line => `<path class="rf-edge${line.danger ? ' danger' : ''}" d="${line.d}" marker-end="url(#${line.danger ? 'rfArrowBad' : 'rfArrow'})"/>`).join('') +
    '</svg>';
}

let rfDrawPending = false;
/** Draw the lines on the next frame (once, however many renders asked). */
function drawFlowSoon() {
  if (rfDrawPending) return;
  rfDrawPending = true;
  const run = () => { rfDrawPending = false; drawFlowEdges(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

let rfRenderTimer = null;
/** Redraw the tree a moment after the last keystroke in a rule's value. */
function renderFlowSoon() {
  clearTimeout(rfRenderTimer);
  rfRenderTimer = setTimeout(renderFlowTree, 150);
}
// the window, the column or the page resizing moves every node: the lines follow
if (typeof ResizeObserver !== 'undefined' && $('#rpFlow')) new ResizeObserver(() => drawFlowSoon()).observe($('#rpFlow'));

/* ----------------------------- moving the rows of a flow ----------------------------- */
// The rows of the flow tree and of the home path move by the mouse (HTML5 drag
// and drop, our own data type) and by Alt+↑/↓. What a move changes is the
// viewer's choice (irnf.flowRealOrder, off by default): only how the rows are
// laid out on this screen — kept per viewer (irnf.flowOrder, irnf.baseOrder:
// profile id → ordered keys) and never seen by the core — or, for one of the
// user's own rules, the real order of the rules too (the draft on the routing
// page; the saved profile on Home). The app's own rows (ads, the local network,
// the country, "everything else") and the bases only ever move on screen: their
// place in the core is fixed. The rule editor's list is the real order itself.

// irnf.flowOrder: profile id → its rows' display order; irnf.baseOrder: the
// bases'; irnf.flowRealOrder '1': a move of a rule changes the real order too
const FLOW_ORDER_KEY = 'irnf.flowOrder';
const BASE_ORDER_KEY = 'irnf.baseOrder';
const FLOW_REAL_KEY = 'irnf.flowRealOrder';
const FLOW_SIG_KEY = 'irnf.flowOrderSig';
const FLOW_DND = 'application/x-irnetfree-flow';

/** Whether a move of one of the user's rules changes the real order too (the viewer's switch; off by default). */
function flowRealOrder() {
  try { return localStorage.getItem(FLOW_REAL_KEY) === '1'; } catch { return false; }
}
function setFlowRealOrder(on) {
  try { if (on) localStorage.setItem(FLOW_REAL_KEY, '1'); else localStorage.removeItem(FLOW_REAL_KEY); } catch { /* only costs the choice */ }
}

/** The stored orders of one kind (`storeKey`): { id: [keys] }; {} without storage or on anything but an object. */
function storedOrders(storeKey) {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/** The stored order of flow `id` under `storeKey`: its keys, or null. */
function storedOrder(storeKey, id) {
  const v = storedOrders(storeKey)[id];
  return Array.isArray(v) ? v.map(String) : null;
}

/** Remember `keys` as the order of flow `id` under `storeKey` (null or empty: forget it). */
function setStoredOrder(storeKey, id, keys) {
  if (!id) return;
  const all = storedOrders(storeKey);
  if (Array.isArray(keys) && keys.length) all[id] = keys.slice(); else delete all[id];
  try { localStorage.setItem(storeKey, JSON.stringify(all)); } catch { /* only costs the order */ }
}

/**
 * `items` (each with a `key`) laid out by `keys`: the ones `keys` names, in
 * that order, in the places those items held between them; one `keys` does
 * not name keeps its natural place; a key of nothing (gone, stale) is ignored.
 */
function orderByKeys(items, keys) {
  const list = items.slice();
  if (!Array.isArray(keys) || !keys.length) return list;
  const byKey = {};
  for (const it of items) byKey[it.key] = it;
  const known = keys.filter((k, i) => byKey[k] && keys.indexOf(k) === i);
  if (!known.length) return list;
  const slots = [];
  items.forEach((it, i) => { if (known.includes(it.key)) slots.push(i); });
  slots.forEach((slot, n) => { list[slot] = byKey[known[n]]; });
  return list;
}

/**
 * What the user's own rows of `groups` are, in their real order: their values, targets and vias. Row keys are rule
 * positions, so a picture stored over other rules (one deleted, added or edited since) would put the wrong rows in
 * the stored places: it is forgotten when this changes.
 */
function flowSig(groups) {
  const own = (groups || []).filter(g => !g.sys && !g.isDefault && g.idxs && g.idxs.length).sort((a, b) => a.idxs[0] - b.idxs[0]);
  const s = JSON.stringify(own.map(g => [g.items, g.target, g.via || '']));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Flow `m` (flowModel / homeFlowModel) with its rows and bases as viewer laid
 * them out for `id`: `m.groups` and `m.bases` reordered, `m.orderKey` = id,
 * `m.reordered` whether the rows differ from the real order. A stored order
 * that is the real order again (every row named, nothing moved) is forgotten.
 */
function applyFlowOrder(m, id) {
  if (!m) return m;
  m.orderKey = id || '';
  m.reordered = false;
  if (!id) return m;
  let rows = storedOrder(FLOW_ORDER_KEY, id);
  if (rows && (storedOrders(FLOW_SIG_KEY)[id] || '') !== flowSig(m.groups)) { setStoredOrder(FLOW_ORDER_KEY, id, null); rows = null; }
  if (rows) {
    const natural = m.groups;
    const next = orderByKeys(natural, rows);
    if (next.some((g, i) => g !== natural[i])) { m.groups = next; m.reordered = true; }
    else if (rows.length === natural.length && natural.every((g, i) => g.key === rows[i])) setStoredOrder(FLOW_ORDER_KEY, id, null);
  }
  const bases = storedOrder(BASE_ORDER_KEY, id);
  if (bases && Array.isArray(m.bases)) m.bases = orderByKeys(m.bases, bases);
  return m;
}

/** The key a home flow's order is kept under: its profile's id; today's single advanced routing 'adv'; a config's or the pool's its own selection. */
function homeOrderKey(id) {
  if (id == null || id === '') return '';
  const p = profileOfSel(id);
  if (p) return p.id || 'adv';
  if (id === ADV_ID || String(id).startsWith(ADV_ID + ':')) return 'adv';
  return 'sel:' + String(id);
}

/** `keys` with `from` moved to just before or after `to` ('before' | 'after'); null when nothing would change (onto itself, or already there). */
function moveKey(keys, from, to, side) {
  if (from === to || !keys.includes(from) || !keys.includes(to)) return null;
  const list = keys.filter(k => k !== from);
  list.splice(list.indexOf(to) + (side === 'after' ? 1 : 0), 0, from);
  return list.every((k, i) => k === keys[i]) ? null : list;
}

/**
 * Where the user's own groups of `groups` go when their rows read in `order`:
 * `picked` (those groups, in that order), `slots` (the indices their rules
 * hold, ascending), `fill` (the rules' old indices in the new order).
 */
function groupSlots(groups, order) {
  const byKey = {};
  for (const g of groups) byKey[g.key] = g;
  const picked = order.map(k => byKey[k]).filter(g => g && !g.sys && !g.isDefault && g.idxs && g.idxs.length);
  const fill = picked.flatMap(g => g.idxs);
  const slots = fill.slice().sort((a, b) => a - b);
  return { picked, slots, fill };
}

/**
 * `rules` with the grouped ones laid in `order` (keys of `groups`), one group's
 * rules together in their own order; a rule in no group (one still being
 * written, one Home does not show) keeps its index.
 */
function reorderRulesByGroups(rules, groups, order) {
  const { slots, fill } = groupSlots(groups, order);
  const out = rules.slice();
  slots.forEach((slot, n) => { out[slot] = rules[fill[n]]; });
  return out;
}

/**
 * What dropping row `from` before or after row `to` does to flow `m` of
 * `prof`: { keys, rules, real } — the rows' display order; and, with `real`
 * on and `from` one of the user's own rules, the profile's rules reordered
 * (null when they come out the same), the moved group's rules together. The
 * app's rows and "everything else" are display only in both modes. The keys
 * follow the groups to their new first rule. null when nothing changes.
 */
function planFlowMove(m, prof, from, to, side, real) {
  const next = moveKey(m.groups.map(g => g.key), from, to, side);
  if (!next) return null;
  const isOwn = (x) => !!x && !x.sys && !x.isDefault && Array.isArray(x.idxs) && x.idxs.length > 0;
  const g = m.groups.find(x => x.key === from);
  if (!real || !isOwn(g) || !prof) return { keys: next, rules: null, real: false };
  // made on the real order, never on the picture: rows laid out for display alone stay out of it
  const natural = m.groups.filter(isOwn).sort((a, b) => a.idxs[0] - b.idxs[0]).map(x => x.key);
  // dropped by one of the app's rows: by the nearest of the user's rows on the picture, past it the way it was dropped
  let tgt = to, sd = side;
  if (!natural.includes(tgt)) {
    const i = next.indexOf(from);
    const after = next.slice(i + 1).find(k => k !== from && natural.includes(k));
    const before = next.slice(0, i).reverse().find(k => k !== from && natural.includes(k));
    if (after) { tgt = after; sd = 'before'; } else if (before) { tgt = before; sd = 'after'; } else return { keys: next, rules: null, real: false };
  }
  const realNext = moveKey(natural, from, tgt, sd);
  if (!realNext) return { keys: next, rules: null, real: false };
  const old = Array.isArray(prof.rules) ? prof.rules : [];
  const rules = reorderRulesByGroups(old, m.groups, realNext);
  const changed = rules.some((r, i) => r !== old[i]);
  // after a real move the picture is the real order: the stored one is forgotten (keys null)
  return { keys: changed ? null : next, rules: changed ? rules : null, real: changed };
}

/** Remember `keys` as the rows of flow `m` (the stored keys it does not name — rows Home does not show — kept after them). */
function rememberFlowOrder(m, keys) {
  if (!keys) { setStoredOrder(FLOW_ORDER_KEY, m.orderKey, null); return; }
  const old = storedOrder(FLOW_ORDER_KEY, m.orderKey) || [];
  setStoredOrder(FLOW_ORDER_KEY, m.orderKey, keys.concat(old.filter(k => !keys.includes(k))));
  // the rules the picture was made over (flowSig)
  const sigs = storedOrders(FLOW_SIG_KEY);
  sigs[m.orderKey] = flowSig(m.groups);
  try { localStorage.setItem(FLOW_SIG_KEY, JSON.stringify(sigs)); } catch { /* only costs the picture */ }
}

/**
 * Move row `from` before or after `to` in flow `m` of `prof` (the routing
 * page: its draft). The display order is kept for this viewer; a real move
 * (planFlowMove) hands the reordered rules to `onRules`, which redraws; else
 * `redraw()`. Returns the plan, or null when nothing changed.
 */
function moveFlowRow(m, prof, from, to, side, { real, onRules, redraw }) {
  const plan = planFlowMove(m, prof, from, to, side, real);
  if (!plan) return null;
  rememberFlowOrder(m, plan.keys);
  if (plan.rules) onRules(plan.rules); else redraw();
  return plan;
}

/** A base dragged above or below another in flow `m`: its order on screen only (irnf.baseOrder), never the routing. */
function moveBaseRow(m, from, to, side, redraw) {
  const next = moveKey(m.bases.map(b => b.key), from, to, side);
  if (!next) return false;
  setStoredOrder(BASE_ORDER_KEY, m.orderKey, next);
  redraw();
  return true;
}

/**
 * A row of the home path moved (hfModel). There is no draft on Home: in the
 * real-order mode a rule's move saves the profile at once (persistProfiles,
 * which offers to apply it when the profile is up) — unless the routing page
 * holds unsaved edits of that profile, which a save here would drop: then the
 * move is refused with a word. Resolves to what was done (null: nothing).
 */
async function moveHomeFlowRow(from, to, side) {
  const m = hfModel;
  if (!m || !m.orderKey) return null;
  const prof = m.prof && m.prof.id && Array.isArray(state.profiles) ? state.profiles.find(p => p.id === m.prof.id) || null : null;
  const real = flowRealOrder();
  const g = m.groups.find(x => x.key === from);
  const own = !!g && !g.sys && !g.isDefault;
  if (real && own && prof && rpDraft && rpDraft.id === prof.id && draftDirty()) { toast(t('rp.saveFirst'), 'warn'); return null; }
  const plan = planFlowMove(m, prof, from, to, side, real);
  if (!plan) return null;
  if (plan.rules) {
    // the draft was the saved profile (not dirty): it follows the save
    if (rpDraft && rpDraft.id === prof.id) rpDraft = null;
    const next = normalizeUiProfile(Object.assign({}, prof, { rules: plan.rules }));
    if (await persistProfiles(state.profiles.map(p => (p.id === prof.id ? next : p)))) {
      rememberFlowOrder(m, plan.keys);
      toast(t('rp.orderSaved'), 'ok');
    }
  } else rememberFlowOrder(m, plan.keys);
  redrawHomeFlow();
  return plan;
}

/** A base of the home path moved: on screen only. */
function moveHomeBaseRow(from, to, side) {
  return !!hfModel && !!hfModel.orderKey && moveBaseRow(hfModel, from, to, side, redrawHomeFlow);
}

/** Draw the home path again for the state it is in. */
function redrawHomeFlow() {
  renderTrafficPath(state.connected ? 'connected' : state.connecting ? 'connecting' : 'disconnected');
}

/**
 * The rule editor's list: rule `from` moved to just before or after rule `to`
 * — the real order, in place in `rules` (the draft's own array, or today's
 * settings'), the editor drawn again with the moved rule's grip focused (a
 * keyboard move keeps its hands where they were). Nothing onto itself.
 */
function moveRuleRow(rules, from, to, side) {
  const keys = rules.map((_, i) => String(i));
  const next = moveKey(keys, String(from), String(to), side);
  if (!next) return false;
  const copy = next.map(k => rules[Number(k)]);
  rules.splice(0, rules.length, ...copy);
  renderAdvanced();
  const row = $$('#advRules .adv-rule').find(r => r.dataset.idx === String(next.indexOf(String(from))));
  const grip = row ? row.querySelector('.adv-grip') : null;
  if (grip && grip.focus) grip.focus({ preventScroll: true });
  return true;
}

/** 'before' | 'after': the half of row `el` the pointer of drag event `e` is in (rows stack top to bottom in both reading directions). */
function dropSide(e, el) {
  const r = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  return r && typeof e.clientY === 'number' && e.clientY >= r.top + r.height / 2 ? 'after' : 'before';
}

/** Whether a drag carries one of our rows (text dragged in from elsewhere does not). */
function hasFlowData(e) {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes(FLOW_DND);
}

/** Clear the drop indicator off every row in `container`. */
function clearDropMarks(container) {
  for (const el of container.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
}

/**
 * Make `rows` of `container` movable: each dragged (by `handleOf(row)`, the
 * row itself without one) over another shows where it would land — a line
 * above or below that row — and a drop calls `onMove(fromKey, toKey, side)`;
 * so does Alt+ArrowUp / Alt+ArrowDown on a focused handle, with its
 * neighbour. A row dropped onto itself is nothing. `scope` tells one list's
 * rows from another's: a drop on the wrong list is ignored. The handlers are
 * properties (on…), so a row drawn again carries none of the old ones.
 */
function wireRowDrag(container, rows, { scope, keyOf, handleOf, onMove }) {
  const keys = rows.map(keyOf);
  rows.forEach((row, i) => {
    const key = keys[i];
    const handle = (handleOf && handleOf(row)) || row;
    handle.draggable = true;
    if (handle.tagName !== 'BUTTON' && handle.getAttribute('tabindex') == null) handle.setAttribute('tabindex', '0');
    row.classList.add('row-drag');
    handle.ondragstart = (e) => {
      if (!e.dataTransfer) return;
      e.dataTransfer.setData(FLOW_DND, JSON.stringify({ scope, key }));
      e.dataTransfer.effectAllowed = 'move';
      row.classList.add('dragging');
    };
    handle.ondragend = () => { row.classList.remove('dragging'); clearDropMarks(container); };
    row.ondragover = (e) => {
      if (!hasFlowData(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearDropMarks(container);
      if (!row.classList.contains('dragging')) row.classList.add(dropSide(e, row) === 'after' ? 'drop-after' : 'drop-before');
    };
    row.ondragleave = () => row.classList.remove('drop-before', 'drop-after');
    row.ondrop = (e) => {
      if (!hasFlowData(e)) return;
      e.preventDefault();
      clearDropMarks(container);
      let d = null;
      try { d = JSON.parse(e.dataTransfer.getData(FLOW_DND) || 'null'); } catch { d = null; }
      if (!d || d.scope !== scope || String(d.key) === key) return;
      onMove(String(d.key), key, dropSide(e, row));
    };
    handle.onkeydown = (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const j = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (j < 0 || j >= rows.length) return;
      e.preventDefault();
      onMove(key, keys[j], e.key === 'ArrowUp' ? 'before' : 'after');
    };
  });
}

/** The switch by a flow's title: what a move of a row changes — the display only (the default), or the real order of the user's rules too. `onChange` redraws. */
function mountFlowOrderBar(mount, onChange) {
  if (!mount) return;
  mount.innerHTML = '';
  const real = flowRealOrder();
  const bar = document.createElement('div');
  bar.className = 'flow-order';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('rp.orderHint'));
  bar.title = t('rp.orderHint');
  for (const [on, key] of [[false, 'rp.orderDisplay'], [true, 'rp.orderReal']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t(key);
    b.setAttribute('aria-pressed', String(real === on));
    b.onclick = () => { if (flowRealOrder() !== on) { setFlowRealOrder(on); onChange(); } };
    bar.appendChild(b);
  }
  mount.appendChild(bar);
}

/** Under a flow whose rows are not in the real order: a note that this order is for display, and a button that puts the real order back on screen (the bases' too). null when the rows are the real order. */
function flowOrderNote(m, redraw) {
  if (!m || !m.reordered) return null;
  const note = document.createElement('div');
  note.className = 'flow-order-note';
  spanIn(note, 'flow-order-text', '⇅ ' + t('rp.orderNote'));
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn ghost small';
  b.textContent = t('rp.orderReset');
  b.onclick = () => { setStoredOrder(FLOW_ORDER_KEY, m.orderKey, null); setStoredOrder(BASE_ORDER_KEY, m.orderKey, null); redraw(); };
  note.appendChild(b);
  return note;
}

/** Whether profile `id` is the one connected right now. */
function profileLive(id) {
  if (!state.connected || !id) return false;
  const p = profileOfSel(state.activeServerId);
  return !!p && p.id === id;
}

/**
 * Each branch's live speed in the flow tree, from the core's per-outbound
 * counters (a target through a base is 'out-…@<base>', a base 'base-…') —
 * only while the profile on screen is the one up. Text only, like the home path.
 */
function applyFlowTraffic(per) {
  const host = $('#rpFlow');
  if (!host || typeof host.querySelectorAll !== 'function') return;
  const live = !!rfModel && profileLive(rfModel.profileId);
  const grid = host.querySelector('.rf');
  if (grid) grid.classList.toggle('live', live);
  const badge = $('#rpFlowLive');
  if (badge) badge.hidden = !live;
  for (const el of host.querySelectorAll('.rf-traffic')) {
    const v = live && per ? per[String(el.dataset.tags || '').split(',')[0]] : null;
    el.textContent = v ? `↓${fmtSpeed(v.downSpeed)} ↑${fmtSpeed(v.upSpeed)}` : '';
    el.title = v ? `↓${fmtBytes(v.down)} ↑${fmtBytes(v.up)}` : '';
  }
}

$('#btnRpAdd').onclick = () => addProfile();
$('#btnRpDup').onclick = () => duplicateProfile(state.profileSel);
$('#btnRpDel').onclick = () => deleteProfile(state.profileSel);
$('#btnRpDefault').onclick = () => makeDefaultProfile(state.profileSel);
$('#btnRpStart').onclick = () => startProfile();
$('#btnRpShare').onclick = () => shareRouting('profile', state.profileSel);
$('#rpName').onchange = () => renameProfile(state.profileSel, $('#rpName').value);

/* ------------------------- share links (irnetfree://routing/…) ------------------------- */

/** A share link is QR-coded when its text is ≤ 1,700 bytes (the JSON QR's limit, for the same 320px box; the link is ASCII). */
function shareQrFits(link) { return String(link || '').length <= QR_JSON_MAX_BYTES; }

/**
 * "Copy link" of a profile or a chain: main builds the link (it carries every
 * server it needs, in full); the dialog says so before the Copy button.
 */
async function shareRouting(kind, id) {
  const call = kind === 'chain' ? window.api.shareChain : window.api.shareRoutingProfile;
  if (!id || typeof call !== 'function') return toast(t('t.failed'), 'err');
  // the link is built from what is saved
  if (kind !== 'chain' && rpDraft && rpDraft.id === id && draftDirty()) toast(t('rp.shareSaved'), 'warn');
  let res = null;
  try { res = await call(id); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
  if (!res || !res.ok || !res.link) return toast(t('t.failed') + (res && res.error ? ': ' + res.error : ''), 'err');
  await loadQr();   // the dialog draws the link's QR
  openShareModal(kind, res);
}

/** The share dialog: the warning, a QR when the link fits one, the link and its Copy. Returns whether a QR was drawn. */
function openShareModal(kind, res) {
  const link = String(res.link);
  const n = Array.isArray(res.servers) ? res.servers.length : (Number(res.servers) || 0);
  $('#rpShareTitle').textContent = t(kind === 'chain' ? 'rp.shareChainTitle' : 'rp.shareTitle');
  $('#rpShareWarn').textContent = '⚠ ' + t('rp.shareWarn').replace('{n}', n);
  const box = $('#rpShareQr');
  box.innerHTML = '';
  let drawn = false;
  if (shareQrFits(link) && typeof qrcode === 'function') {
    try {
      const qr = qrcode(0, 'L'); qr.addData(link); qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
      drawn = true;
    } catch { drawn = false; }
  }
  if (!drawn) box.innerHTML = `<p class="hint rp-share-big">${escapeHtml(t('qr.tooBig'))}</p>`;
  $('#rpShareLink').value = link;
  $('#rpShareModal').hidden = false;
  return drawn;
}
$('#rpShareClose').onclick = () => { $('#rpShareModal').hidden = true; };
$('#rpShareModal').onclick = (e) => { if (e.target === $('#rpShareModal')) $('#rpShareModal').hidden = true; };
$('#rpShareCopy').onclick = () => { copyText($('#rpShareLink').value); toast(t('t.copied'), 'ok'); };

/* the import: preview first, nothing written before Import */
let rpImportText = '';

/** A count in a summary: an array's length or a number. */
function importCount(v) { return Array.isArray(v) ? v.length : (Number(v) || 0); }

/** The names in a summary list (strings, or { name|key, error }); [] for a bare count. */
function importNames(v) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => {
    if (typeof x === 'string') return x;
    if (!x || typeof x !== 'object') return '';
    return [x.name || x.key || '', x.error || x.reason || ''].filter(Boolean).join(': ');
  }).filter(Boolean);
}

/** Ask main what a pasted link holds, and show it. Resolves to whether the preview opened. */
async function openRoutingImport(text) {
  const link = String(text || '').trim().split(/\s+/)[0];
  const fail = (why) => { toast(t('rp.importFailed').replace('{reason}', () => why || '—'), 'err'); return false; };
  if (!window.api || typeof window.api.routingImportPreview !== 'function') return fail('');
  let res = null;
  try { res = await window.api.routingImportPreview(link); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
  if (!res || !res.ok || !res.summary) return fail(res && res.error);
  rpImportText = link;
  renderImportSummary(res.summary);
  $('#rpImportGo').disabled = false;
  $('#rpImportModal').hidden = false;
  return true;
}

/** The preview: what it is and its name, its rules and chains, the servers already here, the new ones and what could not be read. */
function renderImportSummary(sum) {
  const box = $('#rpImportSum');
  box.innerHTML = '';
  const row = (key, value, names, cls) => {
    const r = document.createElement('div');
    r.className = 'rp-im-row' + (cls ? ' ' + cls : '');
    spanIn(r, 'rp-im-k', t(key));
    spanIn(r, 'rp-im-v', value);
    if (names && names.length) {
      const l = document.createElement('div');
      l.className = 'rp-im-names';
      for (const n of names) {
        const b = document.createElement('bdi');
        b.textContent = n;
        l.appendChild(b);
      }
      r.appendChild(l);
    }
    box.appendChild(r);
  };
  const chain = sum.kind === 'chain';
  row('rp.imKind', t(chain ? 'rp.imKindChain' : 'rp.imKindProfile'));
  if (sum.name) row('rp.imName', String(sum.name));
  if (!chain) row('rp.imRules', String(importCount(sum.rules)));
  row('rp.imChains', String(importCount(sum.chains)), importNames(sum.chains));
  row('rp.imExisting', String(importCount(sum.serversExisting)), importNames(sum.serversExisting));
  row('rp.imNew', String(importCount(sum.serversNew)), importNames(sum.serversNew));
  if (importCount(sum.unreadable)) row('rp.imUnreadable', String(importCount(sum.unreadable)), importNames(sum.unreadable), 'danger');
}

function closeRoutingImport() {
  $('#rpImportModal').hidden = true;
  rpImportText = '';
}

/** Import: main writes it all; the lists come back and every page that draws them is redrawn. */
async function runRoutingImport() {
  if (!rpImportText) return false;
  const go = $('#rpImportGo');
  go.disabled = true;
  let res = null;
  try { res = await window.api.routingImport(rpImportText); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
  go.disabled = false;
  if (!res || !res.ok) {
    toast(t('rp.importFailed').replace('{reason}', () => (res && res.error) || '—'), 'err');
    return false;
  }
  closeRoutingImport();
  await refreshAfterImport(res);
  const a = res.added || {};
  let msg = t('rp.imported').replace('{servers}', importCount(a.servers)).replace('{chains}', importCount(a.chains)).replace('{profiles}', importCount(a.profiles));
  if (res.profileId && !state.settings.advancedRouting) msg += ' — ' + t('rp.importedOff');
  toast(msg, 'ok', 5000);
  return true;
}

/** The servers, chains and profiles after an import: from its answer where it carries them, else asked for. */
async function refreshAfterImport(res) {
  try { state.servers = Array.isArray(res.servers) ? res.servers : await window.api.listServers(); } catch { /* the lists stay as they were */ }
  try {
    const chains = Array.isArray(res.chains) ? res.chains : await window.api.listChains();
    if (Array.isArray(chains)) {
      state.chains = chains.map(c => ({ id: c.id, name: c.name || 'Chain',
        members: (c.members || []).filter(id => state.servers.some(s => s.id === id) || (state.groups || []).some(g => g && g.id === id)) }));
    }
  } catch { /* as above */ }
  const profiles = Array.isArray(res.profiles) ? res.profiles.map(normalizeUiProfile) : await loadRoutingProfiles(null);
  if (profiles) state.profiles = profiles;
  // the imported profile is edited next — unless that would drop unsaved edits
  if (res.profileId && Array.isArray(state.profiles) && state.profiles.some(p => p.id === res.profileId) && !draftDirty()) {
    state.profileSel = res.profileId;
    rpDraft = null;
  }
  if (!state.selectedServerId && state.servers.length) state.selectedServerId = state.servers[0].id;
  renderServers(); renderPicker(); renderChains(); renderPool(); renderAdvanced();
  refreshConnLabels();
  if (res.profileId) showView('routing');
  else if (res.chainId) showView('chain');
}
$('#rpImportGo').onclick = () => runRoutingImport();
$('#rpImportCancel').onclick = closeRoutingImport;
$('#rpImportClose').onclick = closeRoutingImport;
$('#rpImportModal').onclick = (e) => { if (e.target === $('#rpImportModal')) closeRoutingImport(); };
