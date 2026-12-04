'use strict';
/**
 * The connection as ONE fact, for both hosts (plan 01 Part B step 3): every
 * status event folded into the host's `conn` (noteStatus), the snapshot a
 * window or a web page seeds itself from on every load (connSnapshot — a reload
 * while connected used to start on "disconnected" with no event ever coming to
 * correct it), and whether a core may be replaced now (coreChangeBlocked).
 *
 *   createConnState({ conn, live, killSwitchState, onTransition })
 *
 *   conn             the host's state object, mutated in place
 *   live             getters over the host's own state: recovering,
 *                    recoverTimer, connectsInFlight, xray, tun, store and
 *                    routeWatch (routeWatch.js)
 *   killSwitchState  () => { enabled, armed, blocking }: the desktop's
 *                    Windows firewall block, the router's nft table
 *   onTransition(p)  after a state change was folded in — the service records
 *                    its cause, a log-ring line and the kill switch's state;
 *                    nothing on the desktop
 *
 * What only the router has stays the router's: 'waiting' (a boot connect
 * waiting for the WAN) is never sent on the desktop, and `conn.cause` is set
 * by the service's onTransition alone (the desktop's stays null).
 */

const oneLine = (s) => String(s == null ? '' : s).replace(/\s*[\r\n]+\s*/g, ' | ').slice(0, 1000);

function createConnState(ctx) {
  const { conn, live } = ctx;

  /** The status event just told to the window or the clients, folded into `conn`. */
  function noteStatus(p) {
    if (!p || !p.state) return;
    const { recovering } = live;
    switch (p.state) {
      case 'connecting':
        // the rebuild inside a recovery is still the recovery, and a boot retry still "waiting"
        Object.assign(conn, { state: recovering ? 'reconnecting' : 'connecting', reason: null, attempt: recovering ? conn.attempt : 0, retryAt: null, since: null, serverId: p.serverId || conn.serverId, tun: false });
        break;
      case 'waiting':
        Object.assign(conn, { state: 'waiting', reason: p.reason == null ? conn.reason : oneLine(p.reason), attempt: p.attempt || 0, retryAt: p.retryInMs == null ? null : Date.now() + p.retryInMs, since: null, serverId: p.serverId || conn.serverId, tun: false });
        break;
      case 'connected':
        Object.assign(conn, { state: 'connected', reason: null, attempt: 0, retryAt: null, since: Date.now(), serverId: p.serverId || null, label: p.label || null, engine: p.engine || null, tun: !!p.tun });
        break;
      case 'reconnecting':
        Object.assign(conn, { state: 'reconnecting', reason: p.reason == null ? null : oneLine(p.reason), attempt: p.attempt || 0, retryAt: p.retryInMs ? Date.now() + p.retryInMs : null, since: null, tun: false });
        break;
      case 'reconnect-failed':
        Object.assign(conn, { state: p.proxyUp ? 'connected' : 'error', reason: p.reason == null ? null : oneLine(p.reason), attempt: 0, retryAt: null, since: p.proxyUp ? conn.since : null, tun: false });
        break;
      case 'error':
        Object.assign(conn, { state: 'error', reason: oneLine(p.message || p.error || 'error'), attempt: 0, retryAt: null, since: null, tun: false });
        break;
      case 'disconnected':
        Object.assign(conn, { state: 'disconnected', reason: null, attempt: 0, retryAt: null, since: null, serverId: null, label: null, engine: null, tun: false });
        break;
      default: return;   // cleanup-failed: the state before it stands
    }
    if (ctx.onTransition) ctx.onTransition(p);
  }

  /** The connection, as one fact: app:init.conn, the first event of every /events stream, LuCI's status. */
  function connSnapshot() {
    const { routeWatch } = live;
    return {
      state: conn.state, reason: conn.reason, cause: conn.cause, attempt: conn.attempt,
      retryInMs: conn.retryAt == null ? null : Math.max(0, conn.retryAt - Date.now()),
      since: conn.since, serverId: conn.serverId, label: conn.label, engine: conn.engine, tun: conn.tun,
      routeNotice: routeWatch.notice(),
      killSwitch: ctx.killSwitchState()
    };
  }

  /**
   * A core is never replaced under a connection (the version picker's
   * 'cores:install'): a core or a tunnel up, a connect in flight, a recovery
   * between its attempts, or the window told anything but disconnected or an
   * error — on a router also a boot connect waiting for the WAN.
   */
  function coreChangeBlocked() {
    const { connectsInFlight, recovering, recoverTimer, xray, tun, store } = live;
    return connectsInFlight.size > 0 || recovering || !!recoverTimer
      || !!store.get('activeServerId', null)
      || !!(xray && xray.running) || !!(tun && tun.active)
      || ['connecting', 'reconnecting', 'connected'].includes(conn.state) || conn.state === 'waiting';
  }

  return { noteStatus, connSnapshot, coreChangeBlocked };
}

module.exports = { createConnState, oneLine };
