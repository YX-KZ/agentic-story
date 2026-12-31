/**
 * Metronome Engine tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MetronomeManager } from "./metronome";

vi.mock("./stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

describe("MetronomeManager", () => {
  let manager: MetronomeManager;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('performance', { now: () => Date.now() });
    manager = new MetronomeManager();
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("Basic operation", () => {
    it("fires onBeat at correct intervals for 120 BPM (~500ms)", () => {
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 120,
        onBeat,
      });
      handle.start();

      // First beat fires immediately on start
      expect(onBeat).toHaveBeenCalledTimes(1);

      // Advance 525ms — second beat should fire (scheduler runs every 25ms)
      vi.advanceTimersByTime(525);
      expect(onBeat).toHaveBeenCalledTimes(2);

      // Advance another 500ms — third beat
      vi.advanceTimersByTime(500);
      expect(onBeat).toHaveBeenCalledTimes(3);

      handle.stop();
    });

    it("passes beat number and accent to onBeat", () => {
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 120,
        timeSignature: [4, 4],
        accentPattern: [3, 1, 2, 1],
        onBeat,
      });
      handle.start();

      // Beat 1 (accented: 3)
      expect(onBeat).toHaveBeenCalledWith(1, 3);

      // Advance to beat 2
      vi.advanceTimersByTime(525);
      expect(onBeat).toHaveBeenCalledWith(2, 1);

      // Advance to beat 3
      vi.advanceTimersByTime(500);
      expect(onBeat).toHaveBeenCalledWith(3, 2);

      // Advance to beat 4
      vi.advanceTimersByTime(500);
      expect(onBeat).toHaveBeenCalledWith(4, 1);

      handle.stop();
    });
  });

  describe("maxBeats stop condition", () => {
    it("stops after N beats", () => {
      const onBeat = vi.fn();
      const onComplete = vi.fn();
      const handle = manager.create({
        bpm: 120,
        maxBeats: 4,
        onBeat,
        onComplete,
      });
      handle.start();

      // Advance enough time for 6 beats
      vi.advanceTimersByTime(3000);

      // Should have stopped at 4
      expect(onBeat).toHaveBeenCalledTimes(4);
      expect(onComplete).toHaveBeenCalledOnce();
      expect(handle.isRunning()).toBe(false);
    });
  });

  describe("maxDuration stop condition", () => {
    it("stops after N ms", () => {
      const onBeat = vi.fn();
      const onComplete = vi.fn();
      const handle = manager.create({
        bpm: 120,        // 500ms per beat
        maxDuration: 1200, // Should get ~2-3 beats
        onBeat,
        onComplete,
      });
      handle.start();

      vi.advanceTimersByTime(2000);

      expect(onComplete).toHaveBeenCalledOnce();
      // Should have fired 2-3 beats before duration elapsed
      const beatCount = onBeat.mock.calls.length;
      expect(beatCount).toBeGreaterThanOrEqual(2);
      expect(beatCount).toBeLessThanOrEqual(4);
    });
  });

  describe("maxBeats vs maxDuration — whichever first wins", () => {
    it("maxBeats wins when it's hit first", () => {
      const onComplete = vi.fn();
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 120,          // 500ms per beat
        maxBeats: 2,       // 2 beats = ~1000ms
        maxDuration: 5000, // 5 seconds — won't be reached
        onBeat,
        onComplete,
      });
      handle.start();

      vi.advanceTimersByTime(3000);

      expect(onBeat).toHaveBeenCalledTimes(2);
      expect(onComplete).toHaveBeenCalledOnce();
    });

    it("maxDuration wins when it's hit first", () => {
      const onComplete = vi.fn();
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 60,           // 1000ms per beat
        maxBeats: 100,     // Won't be reached
        maxDuration: 1500, // 1.5 seconds — ~1-2 beats
        onBeat,
        onComplete,
      });
      handle.start();

      vi.advanceTimersByTime(3000);

      expect(onComplete).toHaveBeenCalledOnce();
      expect(onBeat.mock.calls.length).toBeLessThan(100);
    });
  });

  describe("setBpm", () => {
    it("changes interval without restart", () => {
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 60, // 1000ms per beat
        onBeat,
      });
      handle.start();

      // First beat immediate
      expect(onBeat).toHaveBeenCalledTimes(1);

      // Advance 1050ms — second beat at 60 BPM
      vi.advanceTimersByTime(1050);
      expect(onBeat).toHaveBeenCalledTimes(2);

      // Change to 120 BPM (500ms per beat)
      handle.setBpm(120);
      expect(handle.getBpm()).toBe(120);

      // Advance 550ms — should get a beat at the new rate
      vi.advanceTimersByTime(550);
      const beatsAfterChange = onBeat.mock.calls.length;
      expect(beatsAfterChange).toBeGreaterThanOrEqual(3);

      handle.stop();
    });

    it("speed-up late in the interval waits for the next grid point — no immediate fire", () => {
      const onBeat = vi.fn();
      const handle = manager.create({ bpm: 60, onBeat }); // 1000ms grid at 0
      handle.start();
      expect(onBeat).toHaveBeenCalledTimes(1);

      // 800ms after beat 1 — beat 2 (grid 1000) hasn't fired yet
      vi.advanceTimersByTime(800);
      expect(onBeat).toHaveBeenCalledTimes(1);

      // Change to 120 BPM. New grid from last beat: 500 (passed), 1000, 1500…
      // The passed 500 point must be skipped, not fired right away.
      handle.setBpm(120);
      vi.advanceTimersByTime(50);
      expect(onBeat).toHaveBeenCalledTimes(1);

      // Next beat lands on the 1000ms grid point (fires within lookahead)
      vi.advanceTimersByTime(50);
      expect(onBeat).toHaveBeenCalledTimes(2);

      // And continues at the new 500ms spacing
      vi.advanceTimersByTime(500);
      expect(onBeat).toHaveBeenCalledTimes(3);

      handle.stop();
    });

    it("slow-down re-spaces the next beat to the new interval", () => {
      const onBeat = vi.fn();
      const handle = manager.create({ bpm: 120, onBeat }); // 500ms grid at 0
      handle.start();
      expect(onBeat).toHaveBeenCalledTimes(1);

      // 200ms in, slow to 60 BPM — next beat moves to the 1000ms grid point
      vi.advanceTimersByTime(200);
      handle.setBpm(60);

      // Nothing at the old 500ms point
      vi.advanceTimersByTime(450);
      expect(onBeat).toHaveBeenCalledTimes(1);

      // Beat 2 at the 1000ms point (fires within lookahead)
      vi.advanceTimersByTime(250);
      expect(onBeat).toHaveBeenCalledTimes(2);

      handle.stop();
    });

    it("BPM change inside the lookahead window never double-fires", () => {
      const onBeat = vi.fn();
      const handle = manager.create({ bpm: 120, onBeat }); // 500ms grid at 0
      handle.start();

      // Beat 2 (grid 500) fires early at ~400ms via the 100ms lookahead,
      // leaving lastBeatTime (500) in the future relative to now (410).
      vi.advanceTimersByTime(410);
      expect(onBeat).toHaveBeenCalledTimes(2);

      // Speeding up now must not re-anchor backwards and refire the 500 point.
      handle.setBpm(240); // 250ms interval → next grid point is 750
      vi.advanceTimersByTime(90); // now = 500
      expect(onBeat).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(175); // now = 675, beat at 750 within lookahead
      expect(onBeat).toHaveBeenCalledTimes(3);

      handle.stop();
    });

    it("a long stall skips missed beats instead of burst-firing catch-up", () => {
      const onBeat = vi.fn();
      const handle = manager.create({ bpm: 120, onBeat }); // 500ms grid
      handle.start();
      vi.advanceTimersByTime(410);
      expect(onBeat).toHaveBeenCalledTimes(2);

      // Simulate a 3s main-thread stall: wall clock jumps, no ticks ran
      vi.setSystemTime(Date.now() + 3000);
      vi.advanceTimersByTime(50);

      // One re-anchored beat at most — never a machine-gun burst of ~6
      const afterStall = onBeat.mock.calls.length;
      expect(afterStall).toBeLessThanOrEqual(3);

      // Steady grid resumes at 500ms spacing
      vi.advanceTimersByTime(1000);
      expect(onBeat.mock.calls.length).toBeLessThanOrEqual(afterStall + 2);

      handle.stop();
    });
  });

  describe("stop", () => {
    it("kills metronome, no more beats fire", () => {
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 120,
        onBeat,
      });
      handle.start();

      vi.advanceTimersByTime(525);
      const beatsBeforeStop = onBeat.mock.calls.length;

      handle.stop();

      vi.advanceTimersByTime(5000);
      expect(onBeat).toHaveBeenCalledTimes(beatsBeforeStop);
    });
  });

  describe("Accented beats", () => {
    it("fires correct accent pattern per measure", () => {
      const onBeat = vi.fn();
      const handle = manager.create({
        bpm: 120,
        timeSignature: [3, 4], // 3/4 time
        accentPattern: [3, 1, 1],
        onBeat,
      });
      handle.start();

      // First measure: beats 1, 2, 3
      vi.advanceTimersByTime(1100);

      // Beat 1: accent 3
      expect(onBeat).toHaveBeenCalledWith(1, 3);
      // Beat 2: accent 1
      expect(onBeat).toHaveBeenCalledWith(2, 1);
      // Beat 3: accent 1
      expect(onBeat).toHaveBeenCalledWith(3, 1);

      handle.stop();
    });

    it("fires onMeasure at measure boundaries", () => {
      const onMeasure = vi.fn();
      const handle = manager.create({
        bpm: 120,
        timeSignature: [4, 4],
        onMeasure,
      });
      handle.start();

      // Measure 1 starts immediately (beat 1)
      expect(onMeasure).toHaveBeenCalledWith(1);

      // Advance through beats 2, 3, 4, and into beat 5 (measure 2)
      vi.advanceTimersByTime(2050);
      expect(onMeasure).toHaveBeenCalledWith(2);

      handle.stop();
    });
  });

  describe("Sound playback", () => {
    it("plays metro_click / metro_accent through the metronome category", () => {
      const play = vi.fn();
      const soundManager = new MetronomeManager(undefined, { play });
      const handle = soundManager.create({
        bpm: 120,
        timeSignature: [4, 4],
        accentPattern: [3, 1, 2, 1],
      });
      handle.start();

      // Beat 1 (accent 3) → accent sound
      expect(play).toHaveBeenCalledWith('metro_accent', 'metronome');

      // Beat 2 (accent 1) → click
      vi.advanceTimersByTime(525);
      expect(play).toHaveBeenLastCalledWith('metro_click', 'metronome');

      // Beat 3 (accent 2) → accent sound
      vi.advanceTimersByTime(500);
      expect(play).toHaveBeenLastCalledWith('metro_accent', 'metronome');

      soundManager.destroy();
    });

    it("plays nothing when sound is 'none'", () => {
      const play = vi.fn();
      const soundManager = new MetronomeManager(undefined, { play });
      const handle = soundManager.create({ bpm: 120, sound: 'none' });
      handle.start();

      vi.advanceTimersByTime(1100);
      expect(play).not.toHaveBeenCalled();

      soundManager.destroy();
    });

    it("beats fine without a sound player (visual-only)", () => {
      const onBeat = vi.fn();
      const handle = manager.create({ bpm: 120, onBeat });
      handle.start();

      vi.advanceTimersByTime(525);
      expect(onBeat).toHaveBeenCalledTimes(2);

      handle.stop();
    });
  });

  describe("Bulk operations", () => {
    it("stopAll kills all metronomes", () => {
      const onBeat1 = vi.fn();
      const onBeat2 = vi.fn();
      const h1 = manager.create({ bpm: 120, onBeat: onBeat1 });
      const h2 = manager.create({ bpm: 60, onBeat: onBeat2 });
      h1.start();
      h2.start();

      vi.advanceTimersByTime(100);
      manager.stopAll();

      const count1 = onBeat1.mock.calls.length;
      const count2 = onBeat2.mock.calls.length;

      vi.advanceTimersByTime(5000);
      expect(onBeat1).toHaveBeenCalledTimes(count1);
      expect(onBeat2).toHaveBeenCalledTimes(count2);
      expect(manager.getActiveMetronomes()).toHaveLength(0);
    });
  });
});
