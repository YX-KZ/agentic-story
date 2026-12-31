// Loaded before every test file (vitest.config.ts `setupFiles`).

// jsdom stamps requestAnimationFrame callbacks with the time since its window
// was created, while performance.now() counts from the worker's start. A
// browser uses one clock for both, and TimerManager subtracts one from the
// other, so under jsdom every Ink timer ran late by however long the worker had
// taken to get here: a 1 s gate took 3.6 s on a slow start, and longer under a
// full run. Give the callbacks the performance.now() clock, as a browser does.
if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
  const frame = window.requestAnimationFrame.bind(window);
  globalThis.requestAnimationFrame = (callback) => frame(() => callback(performance.now()));
}
