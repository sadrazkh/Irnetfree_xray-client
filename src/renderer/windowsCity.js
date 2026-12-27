'use strict';
// Desktop and Full OpenWrt share City. Reuse the real picker, connection, safety notices and live
// readouts. The illustration only follows IP checks, never a server label.
const windowCity = (() => {
  let enabled = false;
  let canMini = false;
  let session = 0;
  let request = 0;
  let timer;
  let expiry;
  let info = null;
  let art = null;
  let lastKey = '';
  let lastMode = '';
  let lastStatus = '';
  let full = 'simple';
  const mini = () => document.body.dataset.uiMode === 'mini';
  const dark = () => document.documentElement.dataset.theme !== 'light';

  function sync() {
    if (!mini()) return;
    const busy = state.connecting;
    $('#miniStatus').textContent = $('#connState').textContent;
    $('#miniTime').textContent = $('#tbUptime').textContent || '00:00:00';
    $('#miniAction').textContent = t(state.connected ? 'power.disconnect' : 'power.connect');
    $('#miniAgain').disabled = !state.connected || busy || $('#btnReconnect').disabled;
    $('#miniCore').textContent = state.activeEngine || state.settings.defaultEngine || '';
    $('#miniPing').disabled = busy;
    $('#miniLocation').disabled = busy;
    $('#miniAuto').disabled = busy;
  }

  function labels() {
    const fa = window.i18n.lang === 'fa';
    const code = art?.country || '';
    const name = (fa && art?.fa) || art?.name || (art ? '' : info?.city) || '';
    let country = info?.country || '';
    if (code) {
      try { country = new Intl.DisplayNames([fa ? 'fa' : 'en'], { type: 'region' }).of(code) || country; }
      catch { /* a provider supplied no usable ISO country */ }
    }
    const label = [...new Set([name, country].filter(Boolean))].join(' · ');
    const flag = code ? flagEmoji(code) : '';
    $('#geoFlag').textContent = flag;
    $('#geoText').textContent = label || t('geo.unknown');
    $('#connGeo').title = info?.isp || '';
    $('#connGeo').hidden = !info;
    $('#miniPlace').title = label;
    $('#miniPlace').textContent = info ? [flag, label || t('geo.unknown')].filter(Boolean).join(' ') : t('btn.checkIp');
    $('#miniIp').textContent = info?.ip || '—';
    $('#miniTheme').textContent = dark() ? '☼' : '☾';
    sync();
  }

  async function paint() {
    const code = info?.countryCode || '';
    const name = info?.city || '';
    const key = JSON.stringify([code, name, dark(), info?.lat, info?.lon]);
    if (key === lastKey) return labels();
    lastKey = key;
    art = null;
    const image = $('#cityPicture');
    image.hidden = true;
    labels();
    try {
      const result = await window.api.cityArt(code, name, dark(), info?.lat, info?.lon);
      if (lastKey !== key) return;
      if (!result?.image) throw new Error('City unavailable');
      art = result;
      $('#cityScene').hidden = false;
      image.src = art.image;
      image.hidden = false;
      labels();
    } catch {
      // A missing asset must not stop the connection or hide the IP.
      if (key !== lastKey) return;
      lastKey = '';
      art = { name };
      $('#cityScene').hidden = true;
      labels();
    }
  }
  function show(next) {
    clearTimeout(expiry);
    info = next;
    $('#cityScene').classList.toggle('located', !!next);
    paint();
    if (next && !state.connected) {
      expiry = setTimeout(() => { $('#statIp').textContent = '—'; show(null); }, 60000);
    }
  }
  function status(value, server) {
    const key = JSON.stringify([value, value === 'connected' ? server : null]);
    if (key !== lastStatus) {
      lastStatus = key;
      session++;
      clearTimeout(timer);
      $('#statIp').textContent = '—';
      show(null);
    }
    queueMicrotask(sync);
  }
  function schedule() {
    clearTimeout(timer);
    const token = session;
    timer = setTimeout(() => {
      if (session === token && state.connected && !state.connecting) checkIp(3, true);
    }, 1200);
  }
  function beginCheck() {
    if (!enabled) return () => true;
    clearTimeout(timer);
    if (state.connecting) return () => false;
    const seq = ++request;
    const token = session;
    const tunneled = state.connected;
    return () => seq === request && token === session && state.connected === tunneled && !state.connecting;
  }

  function mode(m) {
    const small = m === 'mini';
    if (!small) full = m;
    else if (!lastMode && state.settings.cityFullMode === 'advanced') full = 'advanced';
    if (small && !$('#view-home').classList.contains('active')) showView('home');
    if (lastMode !== m) {
      closePicker();
      window.api.setMini(small);
      lastMode = m;
      $('.content').scrollTop = 0;
    }
    for (const id of ['miniQuick', 'miniAction', 'miniTheme', 'miniExpand', 'miniCore']) $('#' + id).hidden = !small;
    $('#btnUiMode').textContent = t('ui.' + m) + ' ▾';
    $('#btnUiMode').title = t('city.mode');
    for (const el of $$('#cityModes button')) el.setAttribute('aria-pressed', String(el.dataset.choice === m));
    labels();
  }
  function select(m) {
    closeMenu();
    if (m === lastMode) return;
    const previous = lastMode;
    applyUiMode(m);
    const prefs = { uiMode: m, cityFullMode: full };
    saveSettings(prefs).catch(() => {
      if (lastMode === m) applyUiMode(previous);
      toast(t('t.error'), 'err');
    });
  }
  function expand() { select(full); }
  function closeMenu() {
    $('#cityModes').hidden = true;
    $('#btnUiMode').setAttribute('aria-expanded', 'false');
  }
  function menu() {
    const el = $('#cityModes');
    if (!el.hidden) return closeMenu();
    el.hidden = false;
    const box = $('#btnUiMode').getBoundingClientRect();
    el.style.left = Math.max(6, Math.min(innerWidth - el.offsetWidth - 6, box.x)) + 'px';
    el.style.top = box.bottom + 5 + 'px';
    $('#btnUiMode').setAttribute('aria-expanded', 'true');
    el.querySelector('[aria-pressed=true]')?.focus();
  }

  function install(allowMini) {
    if (enabled) return;
    enabled = true;
    canMini = allowMini;
    document.body.dataset.city = canMini ? 'windows' : 'standard';
    $('#cityScene').hidden = false;
    new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    paint();
    if (!canMini) return;
    $('#btnUiMode').setAttribute('aria-controls', 'cityModes');
    $('#btnUiMode').setAttribute('aria-expanded', 'false');
    for (const el of $$('#cityModes button')) el.onclick = () => select(el.dataset.choice);
    document.addEventListener('click', e => {
      if (!e.target.closest('#cityModes, #btnUiMode')) closeMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('#cityModes').hidden) { closeMenu(); $('#btnUiMode').focus(); }
    });
    window.addEventListener('resize', closeMenu);
    $('#miniExpand').onclick = expand;
    $('#miniAuto').onclick = () => connectAuto();
    $('#miniPing').onclick = () => $('#btnQuickPing').click();
    $('#miniAgain').onclick = () => $('#btnReconnect').click();
    $('#miniServers').onclick = e => { e.stopPropagation(); $('#pickerBtn').click(); };
    $('#miniLocation').onclick = () => $('#btnCheckIp').click();
    $('#miniTheme').onclick = () => {
      $('#themeSelect').value = dark() ? 'light' : 'dark';
      $('#themeSelect').dispatchEvent(new Event('change'));
    };
    const observer = new MutationObserver(sync);
    for (const id of ['connState', 'tbUptime', 'btnReconnect']) {
      observer.observe($('#' + id), { childList: true, attributes: true, attributeFilter: ['disabled'] });
    }
  }
  return { get canMini() { return canMini; }, get enabled() { return enabled; }, install, showLabels: labels, mode, menu, expand, beginCheck, schedule, status, show };
})();
