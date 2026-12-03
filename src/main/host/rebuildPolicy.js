'use strict';
/**
 * How often a connection is rebuilt by itself, and when that stops: one policy
 * for both hosts (plan 01 TWIN-15; the reconnect plan's H3 and D6).
 *
 * Before this there were two answers to one question. The desktop counted the
 * drops in a sliding window (dropBudget.js: three in five minutes, the next
 * one is given up on). The service looked at how long ago its last rebuild
 * held (`lastRebuilt` / `crashWindowMs` / `backoffAfter`: a drop soon after a
 * rebuild continues that rebuild's backoff). A third was about to be written
 * for a tunnel that is up and passes nothing (the stall rebuild). They are the
 * same policy with different numbers, so they are one object here and each
 * host hands in its numbers:
 *
 *   backoffMs      the waits between a recovery's attempts
 *   endless        past the last wait: keep the last one (a router: nobody is
 *                  there to press a button) or give up (null)
 *   dropLimit      drops allowed inside dropWindowMs (Infinity: not counted)
 *   crashWindowMs  a drop this soon after a rebuild that held continues that
 *                  rebuild's backoff (0: every drop starts at the first attempt)
 *   stallGapMs     the least time between two rebuilds of a tunnel that is up
 *                  and does not answer (the owner's D6: the router's 10 minutes)
 *
 * Pure: the clock is injected, nothing here touches a timer or a host.
 */
const { DropBudget } = require('../dropBudget');

const STALL_GAP_MS = 10 * 60 * 1000;
const BACKOFF_MS = [2000, 5000, 15000];

/** Each host's numbers. The service's are its timing table's defaults (service.js `T`), which a test may replace. */
const POLICIES = {
  desktop: { backoffMs: BACKOFF_MS, endless: false, dropLimit: 3, dropWindowMs: 5 * 60 * 1000, crashWindowMs: 0, stallGapMs: STALL_GAP_MS },
  server: { backoffMs: BACKOFF_MS, endless: false, dropLimit: Infinity, dropWindowMs: 0, crashWindowMs: 120000, stallGapMs: STALL_GAP_MS },
  router: { backoffMs: [2000, 5000, 15000, 30000, 60000], endless: true, dropLimit: Infinity, dropWindowMs: 0, crashWindowMs: 120000, stallGapMs: STALL_GAP_MS }
};

/** The recovery reason of a tunnel that is up and passes nothing (the stall watch). */
const STALLED = 'tunnel-stalled';

function createRebuildPolicy(params = {}, { now = Date.now } = {}) {
  const P = Object.assign({}, POLICIES.desktop, params);
  const budget = Number.isFinite(P.dropLimit) ? new DropBudget({ limit: P.dropLimit, windowMs: P.dropWindowMs, now }) : null;
  let last = null;              // the last rebuild that held: { at, attempt }
  let stalledAt = -Infinity;    // the last stall rebuild

  /** The wait before attempt `i + 1` after attempt `i` did not hold; null: give up. */
  function backoffAfter(i) {
    if (P.endless) return P.backoffMs[Math.min(i, P.backoffMs.length - 1)];
    const ms = P.backoffMs[i];
    return ms == null ? null : ms;
  }

  /**
   * A drop. → { action: 'rebuild', attempt: 0 }           rebuild it now
   *           { action: 'wait', waitMs, attempt, sinceMs } the same trouble continuing: after the wait, as that attempt
   *           { action: 'give-up', why, sinceMs }          'budget' (too many in the window) | 'crash-loop' (no wait left)
   */
  function onDrop() {
    if (budget && !budget.take()) return { action: 'give-up', why: 'budget', sinceMs: null };
    const sinceMs = last ? now() - last.at : Infinity;
    if (sinceMs >= P.crashWindowMs) return { action: 'rebuild', attempt: 0, sinceMs };
    const waitMs = backoffAfter(last.attempt);
    if (waitMs == null) return { action: 'give-up', why: 'crash-loop', sinceMs };
    return { action: 'wait', waitMs, attempt: last.attempt + 1, sinceMs };
  }

  return {
    params: P,
    backoffAfter,
    onDrop,
    /** The desktop's question: may this drop be rebuilt? (its policy never waits: crashWindowMs is 0) */
    take: () => onDrop().action !== 'give-up',
    /** A recovery brought the connection back, on this attempt. */
    rebuilt(attempt) { last = { at: now(), attempt }; },
    /** The last rebuild that held, or null. */
    lastRebuilt: () => last,
    /** A connection made afresh (a connect by hand, the boot's): no crash history. The stall gap stands. */
    forget() { last = null; },
    /**
     * A tunnel that is up and does not answer: may it be rebuilt now? At most
     * one per stallGapMs — a server that is down for an hour must not cost a
     * rebuild every few minutes on top. → { ok, sinceMs }
     */
    takeStall() {
      const sinceMs = now() - stalledAt;
      if (sinceMs < P.stallGapMs) return { ok: false, sinceMs };
      stalledAt = now();
      return { ok: true, sinceMs };
    },
    /** A Reconnect by hand: the next stall may be rebuilt at once. */
    resetStall() { stalledAt = -Infinity; },
    /**
     * A rebuild that came up and does not answer (the verify after it): is it
     * tried again through the backoff? Not a stall's own rebuild — it is no
     * worse than what it replaced, and the stall gap decides the next one —
     * and, where the backoff never ends, not past its table: from there the
     * connection is kept as built and left to the stall watch.
     */
    retryVerifyMiss(reason, attempt) {
      if (reason === STALLED) return false;
      return !P.endless || attempt < P.backoffMs.length - 1;
    },
    /** The user's own connect, reconnect or disconnect: everything starts over. */
    reset() { if (budget) budget.reset(); last = null; stalledAt = -Infinity; }
  };
}

module.exports = { createRebuildPolicy, POLICIES, STALLED, STALL_GAP_MS };
