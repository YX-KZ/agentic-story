/**
 * Timer Manager tests
 *
 * Uses fake timers for deterministic testing.
 * requestAnimationFrame is polyfilled by vitest/jsdom.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TimerManager, buildPresetRanges, type TimerHandle, type TimerOptions } from "./timer";
import type { TimerRanges } from "./bridge";

const DEFAULT_RANGES: TimerRanges = {
  very_short: { min: 1, max: 3 },
  short: { min: 8, max: 15 },
  medium: { min: 15, max: 30 },
  long: { min: 30, max: 70 },
  very_long: { min: 60, max: 120 },
  marathon: { min: 150, max: 400 },
};

/** Create a timer that the test expects to be valid (non-null handle). */
function mustCreate(manager: TimerManager, options: TimerOptions): TimerHandle {
  const handle = manager.create(options);
  if (!handle) throw new Error(`timer creation unexpectedly failed: ${JSON.stringify(options)}`);
  return handle;
}

// Mock the transparency store to avoid import issues in test env
vi.mock("./stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

// Polyfill requestAnimationFrame/cancelAnimationFrame for test environment
// These need to work with vi.advanceTimersByTime
let rafCallbacks: Map<number, FrameRequestCallback> = new Map();
let rafId = 0;

function mockRaf(cb: FrameRequestCallback): number {
  const id = ++rafId;
  // Schedule callback via setTimeout so fake timers can advance it
  const timeoutId = setTimeout(() => {
    rafCallbacks.delete(id);
    cb(performance.now());
  }, 16); // ~60fps
  rafCallbacks.set(id, cb);
  return id;
}

function mockCancelRaf(id: number): void {
  rafCallbacks.delete(id);
}

describe("TimerManager", () => {
  let manager: TimerManager;

  beforeEach(() => {
    vi.useFakeTimers();
    rafCallbacks.clear();
    rafId = 0;
    // Install mock RAF
    vi.stubGlobal('requestAnimationFrame', mockRaf);
    vi.stubGlobal('cancelAnimationFrame', mockCancelRaf);
    vi.stubGlobal('performance', { now: () => Date.now() });
    manager = new TimerManager();
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("Duration resolution", () => {
    it("resolves numeric durations directly", () => {
      expect(manager.resolveDuration(5000)).toBe(5000);
    });

    it("resolves preset strings to a fresh draw inside the default ranges", () => {
      const within = (name: string, lo: number, hi: number) => {
        for (let i = 0; i < 25; i++) {
          const v = manager.resolveDuration(name)!;
          expect(v).toBeGreaterThanOrEqual(lo);
          expect(v).toBeLessThanOrEqual(hi);
        }
      };
      within("very_short", 1000, 3000);
      within("short", 8000, 15000);
      within("medium", 15000, 30000);
      within("long", 30000, 70000);
      within("very_long", 60000, 120000);
      within("marathon", 150000, 400000);
      // No zero preset: a story that wants no wait has no timer.
      expect(manager.resolveDuration("instant")).toBeNull();
    });

    it("draws a different duration on each start (random within the range)", () => {
      const seen = new Set<number>();
      for (let i = 0; i < 20; i++) seen.add(manager.resolveDuration("medium")!);
      expect(seen.size).toBeGreaterThan(1);
    });

    it("looks presets up case-insensitively (lint already does)", () => {
      const v = manager.resolveDuration("SHORT")!;
      expect(v).toBeGreaterThanOrEqual(8000);
      expect(v).toBeLessThanOrEqual(15000);
    });

    it("resolves numeric strings", () => {
      expect(manager.resolveDuration("42000")).toBe(42000);
    });

    it("returns null for suffixed and garbage strings (no instant timer)", () => {
      // parseFloat("10s") === 10 would have made this a 10ms timer.
      expect(manager.resolveDuration("10s")).toBeNull();
      expect(manager.resolveDuration("500ms")).toBeNull();
      expect(manager.resolveDuration("soon")).toBeNull();
      expect(manager.resolveDuration({ min: "10s", max: 5000 })).toBeNull();
    });

    it("create() rejects unresolvable durations with a null handle", () => {
      expect(manager.create({ type: 'countdown', duration: "10s" })).toBeNull();
      expect(manager.getActiveTimers()).toHaveLength(0);
    });

    it("applySettings() re-reads preset ranges and appearance mid-session", () => {
      expect(manager.getAppearance()).toBeUndefined();
      manager.applySettings({
        ranges: { ...DEFAULT_RANGES, medium: { min: 20, max: 20 } },
        pause_on_blur: false,
        appearance: { position: 'top_right' },
      });
      expect(manager.resolveDuration("medium")).toBe(20000);
      expect(manager.getAppearance()).toEqual({ position: 'top_right' });
    });

    it("resolves the player's ranges from settings (seconds, fractions allowed)", () => {
      const custom = new TimerManager({
        ranges: { ...DEFAULT_RANGES, short: { min: 2.3, max: 2.5 } },
        pause_on_blur: false,
      });
      for (let i = 0; i < 20; i++) {
        const v = custom.resolveDuration("short")!;
        expect(v).toBeGreaterThanOrEqual(2300);
        expect(v).toBeLessThanOrEqual(2500);
      }
      custom.destroy();
    });

    it("sanitizes ranges: reversed pairs swap, negatives clamp, missing presets keep defaults", () => {
      const ranges = buildPresetRanges({
        ranges: { ...DEFAULT_RANGES, long: { min: 90, max: 40 }, short: { min: -3, max: 4 } },
        pause_on_blur: false,
      });
      expect(ranges.long).toEqual({ minMs: 40000, maxMs: 90000 });
      expect(ranges.short).toEqual({ minMs: 0, maxMs: 4000 });
      expect(buildPresetRanges(undefined).marathon).toEqual({ minMs: 150000, maxMs: 400000 });
    });

    it("resolves random range duration within bounds", () => {
      const results: number[] = [];
      for (let i = 0; i < 20; i++) {
        results.push(manager.resolveDuration({ min: 1000, max: 5000 })!);
      }
      for (const r of results) {
        expect(r).toBeGreaterThanOrEqual(1000);
        expect(r).toBeLessThanOrEqual(5000);
      }
    });

    it("resolves random range with preset strings (short's min to long's max)", () => {
      for (let i = 0; i < 20; i++) {
        const result = manager.resolveDuration({ min: "short", max: "long" })!;
        expect(result).toBeGreaterThanOrEqual(8000);
        expect(result).toBeLessThanOrEqual(70000);
      }
    });
  });

  describe("Position and appearance", () => {
    it("defaults position to 'bottom' and carries it through to state", () => {
      mustCreate(manager, { type: 'countdown', duration: 5000 });
      mustCreate(manager, { type: 'countdown', duration: 5000, position: 'top_right' });
      const states = manager.getActiveTimers();
      expect(states[0].position).toBe('bottom');
      expect(states[1].position).toBe('top_right');
    });

    it("exposes user appearance overrides from settings, or undefined when unset", () => {
      expect(manager.getAppearance()).toBeUndefined();
      const custom = new TimerManager({
        ranges: DEFAULT_RANGES,
        pause_on_blur: false,
        appearance: { position: 'bottom', opacity: 0.8, high_contrast: true },
      });
      expect(custom.getAppearance()).toEqual({ position: 'bottom', opacity: 0.8, high_contrast: true });
      custom.destroy();
    });
  });

  describe("Countdown timer", () => {
    it("completes after duration", () => {
      const onComplete = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 1000,
        onComplete,
      });
      handle.start();

      expect(handle.isRunning()).toBe(true);

      // Advance past the duration (16ms frames)
      vi.advanceTimersByTime(1100);

      expect(onComplete).toHaveBeenCalledOnce();
    });

    it("fires onTick once per second", () => {
      const onTick = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 3000,
        onTick,
      });
      handle.start();

      // Advance 2.5 seconds
      vi.advanceTimersByTime(2600);

      // Should have fired for seconds 2, 1 (and possibly 0)
      expect(onTick).toHaveBeenCalled();
      // The tick values should be decreasing remaining ms
      const calls = onTick.mock.calls.map((c) => c[0]);
      for (const remaining of calls) {
        expect(remaining).toBeGreaterThanOrEqual(0);
        expect(remaining).toBeLessThanOrEqual(3000);
      }
    });

    it("fires warning at the ms threshold", () => {
      const onWarning = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 10000,
        warningAt: 3000, // 3 seconds remaining (ms — function args are ms)
        onWarning,
      });
      handle.start();

      // Advance 6 seconds (4s remaining, above threshold)
      vi.advanceTimersByTime(6000);
      expect(onWarning).not.toHaveBeenCalled();

      // Advance to 7.5s elapsed (2.5s remaining, below 3s threshold)
      vi.advanceTimersByTime(1600);
      expect(onWarning).toHaveBeenCalledOnce();
    });

    it("treats small ms values literally (no fraction heuristic — # timer_warning: 1 is 1 second at the tag site, 1000ms here)", () => {
      const onWarning = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 10000,
        warningAt: 1, // 1 MILLISECOND — legal, nearly-instant threshold
        onWarning,
      });
      handle.start();

      // 9.9s elapsed → 100ms remaining, still above a 1ms threshold.
      vi.advanceTimersByTime(9900);
      expect(onWarning).not.toHaveBeenCalled();
    });
  });

  describe("Countup timer", () => {
    it("elapsed increases over time", () => {
      const handle = mustCreate(manager, {
        type: 'countup',
        duration: 0, // no max
      });
      handle.start();

      vi.advanceTimersByTime(2000);

      // Elapsed should be roughly 2000ms (within RAF frame accuracy)
      expect(handle.getElapsed()).toBeGreaterThan(1500);
    });

    it("fires onMax when maxDuration reached", () => {
      const onMax = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countup',
        duration: 2000,
        onMax,
      });
      handle.start();

      vi.advanceTimersByTime(2100);

      expect(onMax).toHaveBeenCalledOnce();
    });
  });

  describe("Pause and resume", () => {
    it("pause stops countdown, resume continues", () => {
      const onComplete = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 2000,
        onComplete,
      });
      handle.start();

      // Advance 500ms
      vi.advanceTimersByTime(500);
      expect(handle.isPaused()).toBe(false);

      // Pause
      handle.pause();
      expect(handle.isPaused()).toBe(true);
      const elapsedAtPause = handle.getElapsed();

      // Advance 5 seconds while paused
      vi.advanceTimersByTime(5000);
      expect(onComplete).not.toHaveBeenCalled();

      // Resume
      handle.resume();
      expect(handle.isPaused()).toBe(false);

      // Advance remaining time + buffer
      vi.advanceTimersByTime(2000);
      expect(onComplete).toHaveBeenCalledOnce();
    });
  });

  describe("Cancel", () => {
    it("fires onCancel callback", () => {
      const onCancel = vi.fn();
      const onComplete = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 5000,
        onCancel,
        onComplete,
      });
      handle.start();
      vi.advanceTimersByTime(500);

      handle.cancel();
      expect(onCancel).toHaveBeenCalledOnce();

      // Should NOT complete
      vi.advanceTimersByTime(10000);
      expect(onComplete).not.toHaveBeenCalled();
    });
  });

  describe("addTime", () => {
    it("extends remaining time on countdown", () => {
      const onComplete = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 1000,
        onComplete,
      });
      handle.start();

      // Advance 500ms
      vi.advanceTimersByTime(500);

      // Add 2 seconds
      handle.addTime(2000);
      expect(handle.getDuration()).toBe(3000); // 1000 + 2000

      // Advance original remaining (500ms) — should NOT complete yet
      vi.advanceTimersByTime(600);
      expect(onComplete).not.toHaveBeenCalled();

      // Advance the added time
      vi.advanceTimersByTime(2000);
      expect(onComplete).toHaveBeenCalledOnce();
    });
  });

  describe("Bulk operations", () => {
    it("stopAll kills all timers without firing events", () => {
      const onCancel1 = vi.fn();
      const onCancel2 = vi.fn();
      const h1 = mustCreate(manager, { type: 'countdown', duration: 5000, onCancel: onCancel1 });
      const h2 = mustCreate(manager, { type: 'countdown', duration: 5000, onCancel: onCancel2 });
      h1.start();
      h2.start();
      vi.advanceTimersByTime(100);

      manager.stopAll();

      expect(onCancel1).not.toHaveBeenCalled();
      expect(onCancel2).not.toHaveBeenCalled();
      expect(manager.getActiveTimers()).toHaveLength(0);
    });

    it("cancelAll fires onCancel for each", () => {
      const onCancel1 = vi.fn();
      const onCancel2 = vi.fn();
      const h1 = mustCreate(manager, { type: 'countdown', duration: 5000, onCancel: onCancel1 });
      const h2 = mustCreate(manager, { type: 'countdown', duration: 5000, onCancel: onCancel2 });
      h1.start();
      h2.start();

      manager.cancelAll();

      expect(onCancel1).toHaveBeenCalledOnce();
      expect(onCancel2).toHaveBeenCalledOnce();
      expect(manager.getActiveTimers()).toHaveLength(0);
    });

    it("pauseAll and resumeAll affect all running timers", () => {
      const h1 = mustCreate(manager, { type: 'countdown', duration: 5000 });
      const h2 = mustCreate(manager, { type: 'countdown', duration: 5000 });
      h1.start();
      h2.start();

      manager.pauseAll();
      expect(h1.isPaused()).toBe(true);
      expect(h2.isPaused()).toBe(true);

      manager.resumeAll();
      expect(h1.isPaused()).toBe(false);
      expect(h2.isPaused()).toBe(false);
    });
  });

  describe("Timer persists across simulated knot change", () => {
    it("timer keeps running regardless of external state changes", () => {
      const onComplete = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown',
        duration: 2000,
        onComplete,
      });
      handle.start();

      // Advance halfway
      vi.advanceTimersByTime(1000);
      expect(handle.isRunning()).toBe(true);

      // "Knot change" — timer system is unaffected (framework level)
      // Just verify the timer is still in the manager
      expect(manager.getActiveTimers()).toHaveLength(1);

      // Complete
      vi.advanceTimersByTime(1200);
      expect(onComplete).toHaveBeenCalledOnce();
    });
  });

  describe("Serialize and restore", () => {
    it("serializes and restores timer state", () => {
      const h1 = mustCreate(manager, { type: 'countdown', duration: 5000, name: 'bomb' });
      h1.start();
      vi.advanceTimersByTime(1000);

      const state = manager.serialize();
      expect(state).toHaveLength(1);
      expect(state[0].name).toBe('bomb');
      expect(state[0].elapsedMs).toBeGreaterThan(500);

      // Create new manager and restore
      const manager2 = new TimerManager();
      manager2.restore(state);
      const restored = manager2.getActiveTimers();
      expect(restored).toHaveLength(1);
      expect(restored[0].name).toBe('bomb');
      manager2.destroy();
    });
  });

  describe("Timer scope (stopOutOfScope)", () => {
    it("knot-scoped timer stops silently on knot change; no callbacks fire", () => {
      const onComplete = vi.fn();
      const onCancel = vi.fn();
      const h = mustCreate(manager, {
        type: 'countdown', duration: 10000, name: 'idle',
        scope: 'knot', ownerPath: 'alley',
        onComplete, onCancel,
      });
      h.start();

      // Same knot: survives
      expect(manager.stopOutOfScope('alley', 'alley.wait')).toHaveLength(0);
      expect(manager.getActiveTimers()).toHaveLength(1);

      // Different knot: silently retired
      const stopped = manager.stopOutOfScope('street', 'street');
      expect(stopped).toHaveLength(1);
      expect(stopped[0].name).toBe('idle');
      expect(stopped[0].scope).toBe('knot');
      expect(manager.getActiveTimers()).toHaveLength(0);
      expect(onComplete).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
    });

    it("stitch-scoped timer stops on stitch change within the same knot", () => {
      const h = mustCreate(manager, {
        type: 'countdown', duration: 10000, name: 'blink',
        scope: 'stitch', ownerPath: 'alley.wait',
      });
      h.start();

      expect(manager.stopOutOfScope('alley', 'alley.wait')).toHaveLength(0);
      const stopped = manager.stopOutOfScope('alley', 'alley.leave');
      expect(stopped).toHaveLength(1);
      expect(stopped[0].ownerPath).toBe('alley.wait');
    });

    it("story-scoped timer survives every location change", () => {
      const h = mustCreate(manager, {
        type: 'countdown', duration: 60000, name: 'bomb',
        scope: 'story', ownerPath: 'plant_bomb',
      });
      h.start();
      expect(manager.stopOutOfScope('escape_route', 'escape_route')).toHaveLength(0);
      expect(manager.stopOutOfScope(null, null)).toHaveLength(0);
      expect(manager.getActiveTimers()).toHaveLength(1);
    });

    it("non-story scope without an owner falls back to story scope (with warning)", () => {
      const h = mustCreate(manager, {
        type: 'countdown', duration: 10000, name: 'orphan',
        scope: 'knot', ownerPath: null,
      });
      h.start();
      expect(manager.getActiveTimers()[0].scope).toBe('story');
      expect(manager.stopOutOfScope('elsewhere', 'elsewhere')).toHaveLength(0);
    });

    it("stopOutOfScope on a completed-this-frame timer is a no-op", () => {
      const onComplete = vi.fn();
      const h = mustCreate(manager, {
        type: 'countdown', duration: 100, name: 'quick',
        scope: 'knot', ownerPath: 'alley',
        onComplete,
      });
      h.start();
      vi.advanceTimersByTime(200); // completes and is deleted by tick()
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(manager.stopOutOfScope('street', 'street')).toHaveLength(0);
      expect(onComplete).toHaveBeenCalledTimes(1); // never double-fires
    });

    it("RAF loop stops when the map empties via stopOutOfScope", () => {
      const h = mustCreate(manager, {
        type: 'countdown', duration: 10000, name: 'only',
        scope: 'knot', ownerPath: 'alley',
      });
      h.start();
      manager.stopOutOfScope('street', 'street');
      expect(manager.getActiveTimers()).toHaveLength(0);
      // Advancing time after the loop stopped must not throw or resurrect
      vi.advanceTimersByTime(1000);
      expect(manager.getActiveTimers()).toHaveLength(0);
    });

    it("restore() defaults legacy (pre-scope) states to story scope", () => {
      const legacyState = {
        id: 'timer_9', name: 'old_save', type: 'countdown' as const,
        durationMs: 5000, elapsedMs: 1000, paused: false, running: true,
        visible: true, style: 'bar' as const, position: 'bottom' as const,
        urgency: 'color_shift' as const, warningFired: false,
      };
      // Deliberately missing scope/ownerPath (old save format)
      const manager2 = new TimerManager();
      manager2.restore([legacyState as unknown as import("./timer").TimerState]);
      const restored = manager2.getActiveTimers();
      expect(restored).toHaveLength(1);
      expect(restored[0].scope).toBe('story');
      expect(manager2.stopOutOfScope('anywhere', 'anywhere')).toHaveLength(0);
      manager2.destroy();
    });

    it("serialize round-trips scope and ownerPath", () => {
      mustCreate(manager, {
        type: 'countdown', duration: 5000, name: 'scoped',
        scope: 'stitch', ownerPath: 'knot.stitch',
      }).start();
      const manager2 = new TimerManager();
      manager2.restore(manager.serialize());
      const restored = manager2.getActiveTimers();
      expect(restored[0].scope).toBe('stitch');
      expect(restored[0].ownerPath).toBe('knot.stitch');
      manager2.destroy();
    });
  });

  describe("Idle mode (# timer_idle: silence clock)", () => {
    it("reset() restores full remaining and re-arms the warning", () => {
      const onWarning = vi.fn();
      const handle = mustCreate(manager, {
        type: 'countdown', duration: 2000, warningAt: 1000, onWarning,
      });
      handle.start();
      vi.advanceTimersByTime(1500);
      expect(onWarning).toHaveBeenCalledOnce();
      expect(handle.getRemaining()).toBeLessThan(1000);

      handle.reset();
      expect(handle.getRemaining()).toBe(2000);
      vi.advanceTimersByTime(1500);
      expect(onWarning).toHaveBeenCalledTimes(2); // re-armed after reset
    });

    it("resetIdleTimers() restarts running idle timers, leaves plain timers alone", () => {
      const idle = mustCreate(manager, { type: 'countdown', duration: 3000, idle: true });
      const plain = mustCreate(manager, { type: 'countdown', duration: 3000 });
      idle.start();
      plain.start();
      vi.advanceTimersByTime(1000);

      manager.resetIdleTimers();
      expect(idle.getRemaining()).toBe(3000);
      expect(plain.getRemaining()).toBeLessThan(3000);
    });

    it("idleResetProbe pins the idle timer at full (character speaking), then counts down when quiet", () => {
      let busy = true;
      manager.idleResetProbe = () => busy;
      const onComplete = vi.fn();
      const idle = mustCreate(manager, { type: 'countdown', duration: 1000, idle: true, onComplete });
      const plain = mustCreate(manager, { type: 'countdown', duration: 1000 });
      idle.start();
      plain.start();

      // Busy: idle stays pinned at full while the plain timer runs out.
      vi.advanceTimersByTime(2000);
      expect(onComplete).not.toHaveBeenCalled();
      expect(idle.getRemaining()).toBe(1000);

      // Quiet: silence counts from zero, completes after its full duration.
      busy = false;
      vi.advanceTimersByTime(1100);
      expect(onComplete).toHaveBeenCalledOnce();
    });

    it("idleFreezeProbe holds the value (hidden UI) and resumes without resetting", () => {
      let hidden = false;
      manager.idleFreezeProbe = () => hidden;
      const onComplete = vi.fn();
      const idle = mustCreate(manager, { type: 'countdown', duration: 2000, idle: true, onComplete });
      idle.start();

      vi.advanceTimersByTime(1000);
      const heldRemaining = idle.getRemaining();
      // ~1000ms remain (16ms RAF frame quantization) — partially elapsed.
      expect(heldRemaining).toBeGreaterThan(0);
      expect(heldRemaining).toBeLessThan(2000);

      hidden = true;
      vi.advanceTimersByTime(5000);
      expect(onComplete).not.toHaveBeenCalled();
      expect(idle.getRemaining()).toBe(heldRemaining); // held, not reset

      hidden = false;
      vi.advanceTimersByTime(heldRemaining + 200);
      expect(onComplete).toHaveBeenCalledOnce(); // resumed where it was
    });

    it("probes never touch non-idle timers", () => {
      manager.idleResetProbe = () => true;
      manager.idleFreezeProbe = () => true;
      const onComplete = vi.fn();
      mustCreate(manager, { type: 'countdown', duration: 500, onComplete }).start();
      vi.advanceTimersByTime(700);
      expect(onComplete).toHaveBeenCalledOnce();
    });

    it("idle flag round-trips serialize/restore; legacy saves restore as plain", () => {
      mustCreate(manager, { type: 'countdown', duration: 5000, name: 'silence', idle: true }).start();
      const manager2 = new TimerManager();
      manager2.restore(manager.serialize());
      expect(manager2.getActiveTimers()[0].idle).toBe(true);
      manager2.destroy();
    });
  });
});
