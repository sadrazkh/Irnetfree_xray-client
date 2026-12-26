/**
 * The editor's dialMode card (v1.51.0): Xray-PattN's dialMode chosen part by
 * part instead of typed — off, the Decoy222 SNI spoof, OOB bytes, a TTL per
 * write, or a value of one's own — with the text it makes beside it, editable
 * and read back into the parts (dialMode.js model / compose). In the Pro view's
 * Advanced tab and under the Simple view's patterniha fields (serverEditor.js).
 *
 * One's own decoy names and ready-made values are kept in the settings
 * (`dialModeNames`, `dialModePresets`: nothing a running connection is built
 * from). "Find one that works" measures the ways one after another for the
 * server as the form holds it (channel dialmode:try, src/main/dialModeTry.js).
 *
 * Shares the page's scope with serverEditor.js, as the scripts split out of
 * app.js do: `editDraft`, edNode, appendSome, saveSettings, toast, t.
 * The card's own state lives in the draft (`_dm`; a save drops `_` keys), so
 * it survives a tab switch and goes with the draft.
 */

/** A choice's line under it: its own key, by what is chosen. */
const dmText = (k, slots) => Object.entries(slots || {}).reduce((s, [n, v]) => s.replace('{' + n + '}', v), t('edit.dm.' + k));

/** The person's own decoy names and values, as they are kept. */
function dmOwn() {
  const s = (typeof state === 'object' && state && state.settings) || {};
  return { names: window.DialMode.ownNames(s.dialModeNames), presets: window.DialMode.ownPresets(s.dialModePresets) };
}

/** The parts a kind starts with when it is chosen for the first time. */
function dmStart(kind, text) {
  if (kind === 'decoy') return { kind, method: 'hello', drop: 'auto', ttl: '', name: dmOwn().names[0] || window.DialMode.NAMES[0], hex: '', cut: '', strict: false, transmitFile: false };
  if (kind === 'oob') return { kind, list: '0' };
  if (kind === 'ttl') return { kind, list: '10' };
  if (kind === 'custom') return { kind, text: text || '' };
  return { kind: 'off' };
}

/** The draft's card state: its parts are the text's, unless the card itself wrote that text. */
function dmState(d) {
  const DM = window.DialMode;
  const text = String(d.dialMode == null ? '' : d.dialMode).trim();
  if (!d._dm) d._dm = { m: DM.model(text), keep: {}, more: false, naming: false, run: null, paint: null };
  else if (DM.compose(d._dm.m) !== text) d._dm.m = DM.model(text);
  return d._dm;
}

/** The fine-tuning said in one line: the drop, the cut and what is switched on. */
function dmTuned(m) {
  const out = [m.drop === 'ttl' ? 'TTL ' + (m.ttl || '?') : m.drop];
  if (m.cut && window.DialMode.CUT_METHODS.includes(m.method)) out.push(m.cut);
  if (m.strict) out.push('strict');
  if (m.transmitFile) out.push('transmitfile');
  return out.join(' · ');
}

/** The whole card for the draft's dialMode (`fld`: the table's field). */
function dialModeCard(fld) {
  const d = editDraft;
  const DM = window.DialMode;
  const st = dmState(d);
  const plat = typeof state === 'object' && state ? state.platform : '';
  const card = edNode('div', { class: 'ed-card ed-dm span2' + (editBad && editBad.id === fld.id ? ' is-bad' : ''), 'data-field': fld.id });
  // the parts are drawn apart from the text under them: typing in it redraws them, never the input itself
  const kinds = edNode('div', {});
  const parts = edNode('div', { class: 'ed-dm-parts' });
  const finder = edNode('div', {});
  let raw = null;
  let read = null;
  let ready = null;
  const keyed = {};
  /** Remember a control by a key, so a redraw gives the focus back to the one just used. */
  const as = (key, node) => { keyed[key] = node; return node; };

  const typed = () => {
    if (editBad && editBad.id === fld.id) { editBad = null; card.classList.remove('is-bad'); renderEditTabs(); }
  };
  /** The parts → the draft's text, and what hangs on it. */
  const write = () => {
    d.dialMode = DM.compose(st.m);
    typed();
    if (raw) raw.value = d.dialMode;
    if (read) dialModeChips(read, d.dialMode);
    if (ready) drawReady();
  };
  const set = (more, key) => { st.m = Object.assign({}, st.m, more); write(); draw(key); };
  /** A whole value, from a ready-made one or the finder. */
  const take = (value, key) => {
    st.keep[st.m.kind] = st.m;
    st.m = DM.model(value);
    write();
    draw(key);
  };

  const label = (key, tech, forId) => edNode(forId ? 'label' : 'div', { class: 'field-label', for: forId }, [
    edNode('span', { text: dmText(key) }), tech ? ' ' : null, tech ? edNode('span', { class: 'ed-key', dir: 'ltr', text: tech }) : null]);
  const hint = (text) => edNode('p', { class: 'hint', text });
  const input = (key, value, props, onText) => {
    const inp = as(key, edNode('input', Object.assign({ class: 'input', dir: 'ltr', spellcheck: 'false', autocomplete: 'off' }, props)));
    inp.value = value;
    inp.oninput = () => onText(inp.value);
    return inp;
  };
  const seg = (name, options, cur, pick, words) => {
    const box = edNode('div', { class: 'seg ed-seg-wide' + (words ? ' ui' : ''), role: 'radiogroup', 'aria-label': dmText(name) });
    for (const [id, text] of options) {
      const b = as(name + ':' + id, edNode('button', { type: 'button', class: 'seg-btn' + (id === cur ? ' active' : ''), role: 'radio', 'aria-checked': String(id === cur), 'data-dm': name + ':' + id, dir: words ? null : 'ltr', text }));
      b.onclick = () => pick(id);
      appendSome(box, b);
    }
    return box;
  };
  const toggle = (name, on) => {
    const inp = as(name, edNode('input', { type: 'checkbox', 'data-dm': name }));
    inp.checked = !!on;
    inp.onchange = () => set({ [name]: inp.checked }, name);
    return edNode('label', { class: 'ed-switch' }, [
      edNode('span', { class: 'switch-title' }, [edNode('span', {}, [edNode('span', { text: dmText(name) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: name.toLowerCase() }),
        edNode('small', { class: 'ed-dm-sub', text: dmText(name + '.hint') })])]),
      edNode('span', { class: 'switch' }, [inp, edNode('span', { class: 'slider' })])]);
  };
  /** A chip that picks something; with `drop`, a × beside it that takes it off the person's own list. */
  const chip = (key, text, on, pick, drop, title) => {
    const b = as(key, edNode('button', { type: 'button', class: 'ed-chip' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-dm': key, dir: 'ltr', text, title: title || null }));
    b.onclick = pick;
    if (!drop) return b;
    const x = edNode('button', { type: 'button', class: 'ed-chip-x', 'data-dm': 'x-' + key, title: dmText('remove', { name: text }), 'aria-label': dmText('remove', { name: text }), text: '×' });
    x.onclick = drop;
    return edNode('span', { class: 'ed-chip-own', dir: 'ltr' }, [b, x]);
  };
  const keepOwn = async (partial, key) => { await saveSettings(partial, { silent: true }); if (editDraft === d) draw(key); };

  /** The decoy site: what is typed, the names to pick from — the person's own first — and "keep it". */
  function nameRow() {
    const own = dmOwn().names;
    const typedName = () => String(st.m.name || '').trim().toLowerCase();
    const isNew = (n) => DM.validName(n) && n.includes('.') && !DM.NAMES.includes(n) && !own.includes(n);
    const keep = as('keep', edNode('button', { type: 'button', class: 'btn small', 'data-dm': 'keep', text: dmText('keepName'), disabled: !isNew(typedName()) }));
    keep.onclick = () => {
      const n = typedName();
      if (isNew(n)) keepOwn({ dialModeNames: DM.ownNames([n].concat(own)) }, 'name');
    };
    const chips = edNode('div', { class: 'ed-chips', role: 'group', 'aria-label': dmText('name') });
    const paint = () => {
      chips.textContent = '';
      const cur = typedName();
      for (const n of own) appendSome(chips, chip('n-' + n, n, n === cur, () => set({ name: n }, 'n-' + n), () => keepOwn({ dialModeNames: own.filter((x) => x !== n) }, 'name')));
      for (const n of DM.NAMES) appendSome(chips, chip('n-' + n, n, n === cur, () => set({ name: n }, 'n-' + n)));
    };
    const inp = input('name', st.m.name, { id: 'edf-dm-name', placeholder: DM.NAMES[0], 'data-dm': 'name' }, (v) => {
      st.m = Object.assign({}, st.m, { name: v.trim() });
      write();
      keep.disabled = !isNew(typedName());
      paint();
    });
    paint();
    return edNode('div', {}, [label('name', 'SNI', 'edf-dm-name'), edNode('div', { class: 'ed-inline' }, [inp, keep]), chips, hint(dmText('name.hint'))]);
  }

  function hexRow() {
    const inp = input('hex', st.m.hex, { id: 'edf-dm-hex', placeholder: '160301…', 'data-dm': 'hex' }, (v) => { st.m = Object.assign({}, st.m, { hex: v.replace(/\s+/g, '').replace(/^0x/, '') }); write(); });
    return edNode('div', {}, [label('hexBytes', 'hex', 'edf-dm-hex'), inp, hint(dmText('hexBytes.hint'))]);
  }

  /** The method, as cards that each say what they send. */
  function methodRow() {
    const box = edNode('div', { class: 'ed-http three', role: 'radiogroup', 'aria-label': dmText('method') });
    for (const m of DM.METHODS) {
      const on = m === st.m.method;
      const b = as('m-' + m, edNode('button', { type: 'button', class: 'ed-http-opt' + (on ? ' on' : ''), role: 'radio', 'aria-checked': String(on), 'data-dm': 'm-' + m },
        [edNode('span', {}, [edNode('bdi', { dir: 'ltr', text: m })]), edNode('small', { text: dmText('m.' + m) })]));
      b.onclick = () => set({ method: m }, 'm-' + m);
      appendSome(box, b);
    }
    return edNode('div', {}, [label('method', 'method'), box]);
  }

  /** How the decoy dies, how the real hello is cut, strict and transmitfile: folded away, said in one line. */
  function tuneRow() {
    const m = st.m;
    const embed = m.method === 'embed';
    const drops = [['auto', 'auto'], ['md5', 'md5'], ['ipopt', 'ipopt'], ['ttl', 'TTL']].filter(([id]) => !embed || id === 'auto' || id === 'ttl');
    const drop = drops.some(([id]) => id === m.drop) ? m.drop : 'auto';
    const dropSeg = seg('drop', drops, drop, (id) => set({ drop: id, ttl: st.m.ttl || (id === 'ttl' ? '10' : '') }, 'drop:' + id));
    const ttl = drop === 'ttl' ? input('ttl', m.ttl, { class: 'input ed-dm-ttl', inputmode: 'numeric', 'aria-label': 'TTL', 'data-dm': 'ttl' }, (v) => { st.m = Object.assign({}, st.m, { ttl: v.trim() }); write(); sum.textContent = dmTuned(st.m); }) : null;
    const sum = edNode('span', { class: 'ed-key', dir: 'ltr', text: dmTuned(m) });
    const cuts = DM.CUT_METHODS.includes(m.method);
    const box = edNode('details', { class: 'ed-dm-more' }, [
      edNode('summary', { 'data-dm': 'more' }, [edNode('span', { text: dmText('more') }), ' ', sum]),
      edNode('div', { class: 'ed-dm-in' }, [
        edNode('div', {}, [label('drop', 'drop'), edNode('div', { class: 'ed-inline' }, [dropSeg, ttl]), hint(dmText('drop.' + drop + (embed && drop === 'auto' ? '.embed' : '')))]),
        cuts ? edNode('div', {}, [label('cut', 'cut'), seg('cut', [['', dmText('cut.none')], ['cut3', 'cut3'], ['cut4', 'cut4']], m.cut, (id) => set({ cut: id }, 'cut:' + id)), hint(dmText('cut.hint'))]) : null,
        toggle('strict', m.strict),
        plat === 'win32' || m.transmitFile ? toggle('transmitFile', m.transmitFile) : null
      ])]);
    box.open = !!st.more;
    box.ontoggle = () => { st.more = !!box.open; };
    return box;
  }

  function listRow(kind) {
    const inp = input('list', st.m.list, { id: 'edf-dm-list', placeholder: kind === 'oob' ? '0,0' : '1,10', 'data-dm': 'list' }, (v) => { st.m = Object.assign({}, st.m, { list: v }); write(); });
    return edNode('div', {}, [label(kind + 'List', kind, 'edf-dm-list'), inp, hint(dmText(kind + 'List.hint'))]);
  }

  /** The text itself: what the parts make, free to edit; read back into them once it is one the core takes. */
  function rawRow() {
    raw = as('raw', edNode('input', { class: 'input', id: 'edf-' + fld.id, dir: 'ltr', placeholder: fld.placeholder || null, spellcheck: 'false', autocomplete: 'off', 'data-dm': 'raw' }));
    raw.value = String(d.dialMode == null ? '' : d.dialMode);
    raw.oninput = () => {
      d.dialMode = raw.value;
      typed();
      dialModeChips(read, raw.value);
      drawReady();
      const m = DM.model(raw.value);
      // a value typed under "custom" stays there; anywhere else the parts follow one the core takes, and wait for the rest of one it does not
      if (st.m.kind === 'custom') st.m = { kind: 'custom', text: raw.value.trim() };
      else if (m.kind !== 'custom' && m.kind !== 'off') { st.m = m; drawParts(); }
    };
    raw.onchange = () => {
      const m = DM.model(raw.value);
      if (m.kind === 'off') { st.m = m; d.dialMode = ''; draw(); } else if (m.kind !== st.m.kind && st.m.kind !== 'custom') { st.m = m; drawParts(); }
    };
    read = edNode('div', { class: 'ed-enc-read ed-dm-read', 'aria-live': 'polite' });
    dialModeChips(read, raw.value);
    const save = as('save', edNode('button', { type: 'button', class: 'btn small', 'data-dm': 'save', text: dmText('save') }));
    save.onclick = () => {
      const p = DM.parse(String(d.dialMode || '').trim());
      if (!p || p.bad) return toast(t(p ? DM.reasonKey(p.bad) : 'edit.err.dialMode'), 'err');
      st.naming = true;
      draw('presetName');
    };
    return edNode('div', {}, [edNode('label', { class: 'field-label', for: 'edf-' + fld.id }, [edNode('span', { text: dmText('value') }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })]),
      edNode('div', { class: 'ed-inline' }, [raw, save]), st.naming ? nameIt() : null, read]);
  }

  /** A name for the value being kept among the ready-made ones. */
  function nameIt() {
    let name = '';
    const inp = input('presetName', '', { placeholder: dmText('presetName'), 'data-dm': 'presetName', dir: 'auto', maxlength: '40' }, (v) => { name = v; });
    const done = () => {
      st.naming = false;
      const value = String(d.dialMode || '').trim();
      keepOwn({ dialModePresets: DM.ownPresets([{ name, value }].concat(dmOwn().presets.filter((p) => p.value !== value))) }, 'raw');
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape') { e.stopPropagation(); st.naming = false; draw('save'); } };
    const ok = edNode('button', { type: 'button', class: 'btn small primary', 'data-dm': 'saveOk', text: t('btn.save') });
    ok.onclick = done;
    const no = edNode('button', { type: 'button', class: 'btn small ghost', 'data-dm': 'saveNo', text: t('btn.cancel') });
    no.onclick = () => { st.naming = false; draw('save'); };
    return edNode('div', { class: 'ed-inline ed-dm-naming' }, [inp, ok, no]);
  }

  /** The ready-made values: the person's own, then PattNG's (the table's `presets`). */
  function drawReady() {
    ready.textContent = '';
    const cur = String(d.dialMode || '').trim();
    for (const p of dmOwn().presets) {
      appendSome(ready, chip('p-' + p.value, p.name, p.value === cur, () => take(p.value, 'p-' + p.value),
        () => keepOwn({ dialModePresets: dmOwn().presets.filter((x) => x.value !== p.value) }), p.value));
    }
    for (const p of fld.presets || []) appendSome(ready, chip('p-' + p.value, p.name, p.value === cur, () => take(p.value, 'p-' + p.value), null, p.value));
  }
  function readyRow() {
    ready = edNode('div', { class: 'ed-chips', role: 'group', 'aria-label': dmText('ready') });
    drawReady();
    return edNode('div', {}, [label('ready'), ready]);
  }

  /** "Find one that works": the ways of the name chosen, or the names of the way chosen, one after another. */
  function findRow() {
    const box = edNode('div', { class: 'ed-dm-find' });
    const list = edNode('div', { class: 'ed-dm-rows', 'aria-live': 'polite' });
    const busy = () => !!(st.run && !st.run.done);
    const go = (names) => as(names ? 'findNames' : 'find', edNode('button', { type: 'button', class: 'btn small' + (names ? ' ghost' : ''), 'data-dm': names ? 'findNames' : 'find', text: dmText(names ? 'findNames' : 'find') }));
    const ways = go(false);
    const names = st.m.method === 'hex' ? null : go(true);
    const stop = edNode('button', { type: 'button', class: 'btn small ghost', 'data-dm': 'stop', text: dmText('stop') });
    ways.onclick = () => dmFind(d, dmTries(st.m, false, plat));
    if (names) names.onclick = () => dmFind(d, dmTries(st.m, true, plat));
    stop.onclick = () => { if (st.run) st.run.stop = true; st.paint(); };
    // the latest card paints the run: a tab switch redraws the card while it goes on
    st.paint = () => {
      ways.hidden = busy();
      if (names) names.hidden = busy();
      stop.hidden = !busy();
      list.textContent = '';
      if (!st.run) return;
      for (const r of st.run.rows) appendSome(list, dmResult(r, () => take(r.use, 'raw')));
      const said = dmSummary(st.run);
      if (said) appendSome(list, edNode('p', { class: 'hint', text: said }));
    };
    appendSome(box, edNode('div', { class: 'ed-inline ed-dm-go' }, [ways, names, stop]), hint(dmText('find.hint')), list);
    st.paint();
    return box;
  }

  /** The kind, its parts and the finder — all but the text and the ready-made values. */
  function drawParts() {
    const m = st.m;
    kinds.textContent = '';
    parts.textContent = '';
    finder.textContent = '';
    appendSome(kinds, seg('kind', ['off', 'decoy', 'oob', 'ttl', 'custom'].map((k) => [k, dmText('kind.' + k)]), m.kind, (k) => {
      // st.m, not the `m` this was drawn from: a text input changes it without a redraw
      if (k === st.m.kind) return;
      st.keep[st.m.kind] = st.m;
      st.m = k === 'custom' ? dmStart(k, d.dialMode) : (st.keep[k] || dmStart(k));
      write();
      draw('kind:' + k);
    }, true), hint(dmText('what.' + m.kind)));
    if (m.kind === 'decoy') appendSome(parts, m.method === 'hex' ? hexRow() : nameRow(), methodRow(), tuneRow());
    if (m.kind === 'oob' || m.kind === 'ttl') appendSome(parts, listRow(m.kind));
    parts.hidden = m.kind === 'off' || m.kind === 'custom';
    if (m.kind === 'decoy' && window.api && window.api.tryDialMode) appendSome(finder, findRow());
    else st.paint = null;
    finder.hidden = !st.paint;
  }

  function draw(focusKey) {
    for (const k of Object.keys(keyed)) delete keyed[k];
    raw = read = ready = null;
    card.textContent = '';
    drawParts();
    const h = fieldHint(fld);
    appendSome(card, edNode('div', { class: 'ed-card-head' }, [
      edNode('span', {}, [edNode('span', { class: 'ttl', text: fieldLabel(fld) }), ' ', edNode('span', { class: 'ed-key', dir: 'ltr', text: fld.key })])]),
    kinds, parts, st.m.kind !== 'off' ? rawRow() : null, readyRow(), finder);
    if (h) appendSome(card, hint(h));
    if (focusKey && keyed[focusKey] && keyed[focusKey].focus) keyed[focusKey].focus();
  }
  draw();
  return card;
}

/**
 * What the finder tries, in order: the server without a dialMode first (is a spoof
 * needed at all?), then the ways of this name (dialMode.js ways) — or every name with
 * the way chosen. { label, use, ask }: `use` what a click puts in the form (the
 * person's own `strict` kept), `ask` what is measured: with `strict`, so an answer means
 * the decoy went out.
 */
function dmTries(m, names, plat) {
  const DM = window.DialMode;
  const rows = [{ label: dmText('plain'), use: '', ask: '' }];
  const add = (value, label) => {
    const use = m.strict ? DM.strictly(value) : value;
    if (!rows.some((r) => r.use === use)) rows.push({ label, use, ask: DM.strictly(value) });
  };
  if (m.method === 'hex') { add(DM.compose(m), 'hex'); return rows; }
  if (names) for (const n of [m.name].concat(dmOwn().names, DM.NAMES).filter(Boolean)) add(DM.compose(Object.assign({}, m, { name: n })), n);
  else {
    add(DM.compose(m), dmText('now'));
    for (const w of DM.ways(m, { embedOnly: plat === 'darwin' })) add(w.value, dmText('w.' + w.id));
  }
  return rows;
}

/** Run the tries one after another for the draft `d`, painting each as it ends; a closed editor or Stop ends it. */
async function dmFind(d, tries) {
  const st = d._dm;
  if (!st || (st.run && !st.run.done)) return;
  if (editView === 'simple' && !editNew) absorbSimple();
  const wrong = draftProblem();
  if (wrong && wrong.id !== 'dialMode') return showDraftProblem(wrong);
  const fields = Object.assign(draftFields(), editNew ? { protocol: d.protocol } : {});
  const run = { rows: tries.map((r) => Object.assign({ state: 'wait' }, r)), stop: false, done: false };
  const id = editNew ? '' : state.editingId;
  st.run = run;
  const paint = () => { if (editDraft === d && st.paint) st.paint(); };
  for (const r of run.rows) {
    if (run.stop || editDraft !== d) break;
    r.state = 'run';
    paint();
    let got;
    try { got = await window.api.tryDialMode({ id, fields, dialMode: r.ask }); } catch (e) { got = { ok: false, error: (e && e.message) || String(e) }; }
    got = got || {};
    r.state = got.ok ? 'ok' : 'fail';
    r.ms = got.ms;
    r.why = got.why || '';
    r.error = got.why === 'noPattn' ? dmText('noPattn') : got.why === 'old' ? dmText('old', { need: got.need || '', version: got.version || '' }) : String(got.error || '');
    // no Xray-PattN here: none of the others would say anything else
    if (got.why === 'noPattn' || got.why === 'record') run.stop = true;
    paint();
  }
  run.done = true;
  for (const r of run.rows) if (r.state === 'wait') r.state = 'skip';
  paint();
}

/** One line of the finder: what was tried, what came back, and "use it" where it worked. */
function dmResult(r, use) {
  const said = r.state === 'ok' ? Math.round(r.ms) + ' ms' : r.state === 'run' ? dmText('running') : r.state === 'fail' ? (r.why ? '✗' : dmText('noAnswer')) : r.state === 'skip' ? '—' : '…';
  let b = null;
  if (r.state === 'ok') {
    b = edNode('button', { type: 'button', class: 'btn tiny', 'data-dm': 'use', text: dmText('use') });
    b.onclick = use;
  }
  return edNode('div', { class: 'ed-dm-row ' + r.state, title: r.error || null }, [
    edNode('span', { class: 'nm', dir: 'auto', text: r.label }), edNode('code', { dir: 'ltr', text: r.use || '—' }),
    edNode('span', { class: 'ms', dir: 'auto', text: said }), b]);
}

/** What the finished run says under its lines: how many answered — or why none did. */
function dmSummary(run) {
  if (!run.done) return '';
  const unmade = run.rows.find((r) => r.why === 'record');
  if (unmade) return unmade.error;
  const asked = run.rows.filter((r) => r.state === 'ok' || r.state === 'fail');
  const decoys = asked.filter((r) => r.use);
  const ok = decoys.filter((r) => r.state === 'ok');
  if (ok.length) return dmText('some', { ok: String(ok.length), n: String(decoys.length) });
  // one reason for all of them (no Xray-PattN, a fragment beside it) is the answer
  const why = [...new Set(decoys.map((r) => r.why || r.error).filter(Boolean))];
  const first = decoys.find((r) => r.error);
  if (first && why.length === 1 && (first.why || first.error.length > 40)) return first.error;
  if (!decoys.length) return '';
  return dmText(asked.some((r) => !r.use && r.state === 'ok') ? 'noneButPlain' : 'none');
}
