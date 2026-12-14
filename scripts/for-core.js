'use strict';
/**
 * A config as the core that is about to run it takes it — for the probes.
 *
 * The app never hands a core the config its builder wrote: xrayManager.forCore
 * first writes it for that core's version (coreCompat.adaptForCore — where a
 * proxy outbound keeps its server, nested or flat; its Mux; mKCP's and
 * Hysteria's masks). A probe that spawns a core itself does the same through
 * here, or it would test a config no user ever runs: Xray-PattN from 26.11.30
 * refuses the nested outbound the builder writes.
 *
 *   forCore(exe, config) → the config for the core at `exe`
 *
 * The version is asked of the core once per file (`<exe> version`); a core
 * that does not say one gets the newest form, as in the app. A sing-box
 * config (its outbounds say `type`, not `protocol`) comes back as it is.
 */
const { spawnSync } = require('child_process');
const { adaptForCore } = require('../src/main/coreCompat');

const versions = new Map();

/** The first x.y.z `<exe> version` prints; '' when it prints none. */
function coreVersion(exe) {
  const key = String(exe || '');
  if (!versions.has(key)) {
    let said = '';
    try {
      const r = spawnSync(key, ['version'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      said = `${r.stdout || ''}${r.stderr || ''}`;
    } catch { /* no version: the newest form */ }
    const m = /(\d+\.\d+\.\d+)/.exec(said);
    versions.set(key, m ? m[1] : '');
  }
  return versions.get(key);
}

function forCore(exe, config) {
  const outs = config && Array.isArray(config.outbounds) ? config.outbounds : [];
  if (!outs.some((o) => o && typeof o.protocol === 'string')) return config;
  return adaptForCore(config, coreVersion(exe));
}

module.exports = { forCore, coreVersion };
