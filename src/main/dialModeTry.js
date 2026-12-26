'use strict';
/**
 * The editor's "find one that works" (v1.51.0, src/renderer/dialModeCard.js):
 * one dialMode measured for the server being edited, as the form holds it now
 * and without saving anything. Both hosts answer the channel `dialmode:try`
 * with this; `measure` is theirs (testRecordDelay: a throwaway core on a free
 * port, one request through it).
 *
 * The answer must be about the dialMode, so what would hide it is said first:
 * no Xray-PattN installed (the test would fall back to the official core,
 * which ignores the key and answers as if it worked), or one too old for this
 * value (every dial fails). The window asks for Decoy222s with `strict`
 * (dialMode.js strictly): one whose decoy cannot go ahead is closed, never
 * sent plain, so an answer means the decoy went out.
 */
const DM = require('../renderer/dialMode');
const { applyServerEdits, createServer } = require('./parser');
const { pattnOobNeeds, pattnNeedOf, versionBelow, PATTN_NEED_SINCE } = require('./xrayManager');

/** The record a try measures: the stored server with the form's fields — or a new one made of them — and this dialMode. */
function tryRecord(req, servers) {
  const fields = Object.assign({}, req.fields && typeof req.fields === 'object' ? req.fields : {}, { dialMode: String(req.dialMode == null ? '' : req.dialMode).trim() });
  if (!req.id) return createServer(fields);
  const server = (Array.isArray(servers) ? servers : []).find((s) => s && s.id === req.id);
  if (!server) throw new Error('not found');
  if (server.source === 'json') throw new Error('a JSON config is edited as JSON');
  return applyServerEdits(server, fields);
}

/**
 * req: { id, fields, dialMode } — id '' for a server not saved yet (fields.protocol says what it is);
 * deps: { servers, measure(record), pattnVersion() → '' when it is not installed, platform }.
 * Answers { ok, ms, error, why? } — why: 'record' (the form makes no server), 'bad' (a dialMode the
 * core refuses), 'noPattn', 'old' (with `need` and `version`).
 */
async function tryDialMode(req, deps) {
  const r = req && typeof req === 'object' ? req : {};
  const no = (why, more) => Object.assign({ ok: false, ms: null, error: '', why }, more);
  const parsed = DM.parse(String(r.dialMode == null ? '' : r.dialMode).trim());
  if (parsed && parsed.bad) return no('bad');
  let rec;
  try { rec = tryRecord(r, deps.servers); } catch (e) { return no('record', { error: (e && e.message) || String(e) }); }
  if (parsed) {
    const version = String(await deps.pattnVersion() || '');
    if (!version) return no('noPattn');
    const missing = pattnOobNeeds({ outbounds: [rec.outbound] }, deps.platform || process.platform).filter((n) => versionBelow(version, PATTN_NEED_SINCE[n]));
    if (missing.length) return no('old', { need: pattnNeedOf(missing), version });
  }
  const got = await deps.measure(rec) || {};
  return { ok: !!got.ok, ms: got.ok ? got.ms : null, error: got.ok ? '' : String(got.error || '') };
}

module.exports = { tryDialMode, tryRecord };
