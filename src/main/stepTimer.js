'use strict';
/**
 * How long each step of a connect or a disconnect took, said in one log line
 * (plan 02 task W0). Every speed task on the connect path needs a before and
 * an after, and nothing recorded how long a step took. The hosts write the
 * line only at log level `debug`, so the default log is unchanged.
 *
 *   const timing = stepTimer('start');   // the first step is open from here
 *   timing.step('pins');                 // closes the open step, opens 'pins'
 *   timing.line('connect timings')       // closes the open step:
 *     'connect timings: start 3ms, pins 812ms, total 0.8s'
 *
 * A step runs from its mark to the next mark (or to read() / line()), so the
 * steps add up to the total. A name marked again adds to its first entry: the
 * line names each step once, in the order they were first marked.
 *
 * Pure: the clock is injected (Date.now when none is given).
 */

/**
 * @param {string} [first] the step open from the start (none: the time before
 *   the first mark counts in the total only)
 * @param {() => number} [now] the clock, in milliseconds
 */
function stepTimer(first, now = Date.now) {
  const t0 = now();
  const order = [];
  const spent = new Map();
  let open = first || null;
  let at = t0;
  const close = (t) => {
    if (open !== null) {
      if (!spent.has(open)) { spent.set(open, 0); order.push(open); }
      spent.set(open, spent.get(open) + (t - at));
    }
    at = t;
  };
  const timer = {
    /** Ends the open step and starts `name`. */
    step(name) {
      close(now());
      open = name;
      return timer;
    },
    /** { steps: [[name, ms], …], total } as of now; the open step stays open. */
    read() {
      const t = now();
      close(t);
      return { steps: order.map((name) => [name, spent.get(name)]), total: t - t0 };
    },
    /** `<prefix>: name 12ms, …, total 6.4s` */
    line(prefix) {
      const { steps, total } = timer.read();
      return `${prefix}: ${[...steps.map(([name, ms]) => `${name} ${ms}ms`), `total ${(total / 1000).toFixed(1)}s`].join(', ')}`;
    }
  };
  return timer;
}

module.exports = { stepTimer };
