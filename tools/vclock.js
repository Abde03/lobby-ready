// Dev only: a virtual clock for the trailer recorder (tools/record-trailer.mjs).
// Injected into every frame before the page's own scripts. Time stands still
// until the recorder calls window.__vt.step(ms): that advances the clock, runs
// due timers and animation frames, and moves CSS animations and transitions
// to the new time. Each step becomes exactly one frame of the video, so the
// result is smooth no matter how slow the capture is.
(() => {
  const top = window.top;
  const V = window === top ? (window.__vt = { t: 0, docs: [], step: null }) : top.__vt;
  if (!V) return;

  const epoch = Date.now();
  const rafs = new Map();
  const timers = new Map();
  let nextId = 1;

  performance.now = () => V.t;
  Date.now = () => epoch + V.t;
  window.requestAnimationFrame = (fn) => {
    const id = nextId++;
    rafs.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = (id) => rafs.delete(id);
  const addTimer = (fn, ms, args, every) => {
    if (typeof fn !== 'function') return 0;
    const id = nextId++;
    const wait = Math.max(0, Number(ms) || 0);
    timers.set(id, { at: V.t + wait, fn, args, every: every ? Math.max(1, wait) : 0 });
    return id;
  };
  window.setTimeout = (fn, ms, ...args) => addTimer(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => addTimer(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = (id) => timers.delete(id);
  window.requestIdleCallback = (fn) => addTimer(() => fn({ didTimeout: false, timeRemaining: () => 8 }), 1, [], false);
  window.cancelIdleCallback = (id) => timers.delete(id);

  const born = new WeakMap();
  const run = (fn, ...a) => {
    try {
      fn(...a);
    } catch (err) {
      console.error(err);
    }
  };

  V.docs.push({
    win: window,
    step() {
      // Timers that are due, in time order (callbacks may add more).
      for (let guard = 0; guard < 1000; guard++) {
        let due = null;
        let dueId = 0;
        for (const [id, tm] of timers) {
          if (tm.at <= V.t && (!due || tm.at < due.at)) {
            due = tm;
            dueId = id;
          }
        }
        if (!due) break;
        if (due.every) due.at += due.every;
        else timers.delete(dueId);
        run(due.fn, ...due.args);
      }
      // One animation frame.
      const cbs = [...rafs.values()];
      rafs.clear();
      for (const cb of cbs) run(cb, V.t);
      // CSS animations and transitions follow the virtual clock.
      for (const a of document.getAnimations()) {
        let t0 = born.get(a);
        if (t0 === undefined) {
          t0 = V.t;
          born.set(a, t0);
        }
        a.pause();
        a.currentTime = V.t - t0;
      }
    },
  });

  if (window === top) {
    V.step = (ms) => {
      V.t += ms;
      for (const d of V.docs) {
        if (d.win.closed) continue;
        run(() => d.step());
      }
    };
  }
})();
