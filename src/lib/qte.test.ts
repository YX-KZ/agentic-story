/**
 * QTE System tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QteManager } from "./qte";

vi.mock("./stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

describe("QteManager", () => {
  let manager: QteManager;

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new QteManager();
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
  });

  describe("Prompt QTE", () => {
    it("succeeds on correct input", async () => {
      const onSuccess = vi.fn();
      const resultPromise = manager.prompt({
        action: 'confirm',
        duration: 3000,
        onSuccess,
      });

      // Simulate correct input
      manager.handleInput('confirm');

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(result.result).toBe('success');
      expect(onSuccess).toHaveBeenCalledOnce();
    });

    it("fails on timeout", async () => {
      const onFail = vi.fn();
      const resultPromise = manager.prompt({
        action: 'confirm',
        duration: 2000,
        onFail,
      });

      // Don't press anything, just wait
      vi.advanceTimersByTime(2100);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.result).toBe('timeout');
      expect(onFail).toHaveBeenCalledOnce();
    });

    it("with 3 attempts — fail first two, succeed on third", async () => {
      const onAttemptFail = vi.fn();
      const onSuccess = vi.fn();
      const resultPromise = manager.prompt({
        action: 'R',
        duration: 5000,
        attempts: 3,
        onSuccess,
        onAttemptFail,
      });

      // Wrong input twice
      manager.handleInput('L');
      expect(onAttemptFail).toHaveBeenCalledTimes(1);
      expect(onAttemptFail).toHaveBeenCalledWith(2); // 2 remaining

      manager.handleInput('U');
      expect(onAttemptFail).toHaveBeenCalledTimes(2);
      expect(onAttemptFail).toHaveBeenCalledWith(1); // 1 remaining

      // Correct on third
      manager.handleInput('R');

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(onSuccess).toHaveBeenCalledOnce();
      expect(result.attemptsUsed).toBe(2); // 2 failed attempts
    });

    it("fails after exhausting all attempts", async () => {
      const onFail = vi.fn();
      const resultPromise = manager.prompt({
        action: 'R',
        duration: 5000,
        attempts: 2,
        onFail,
      });

      manager.handleInput('L'); // Wrong
      manager.handleInput('U'); // Wrong — out of attempts

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.result).toBe('fail');
      expect(onFail).toHaveBeenCalledOnce();
    });
  });

  describe("Time penalty", () => {
    it("reduces remaining time on each fail", async () => {
      const resultPromise = manager.prompt({
        action: 'R',
        duration: 3000,
        attempts: 10,
        timePenalty: 1500, // 1.5s per fail
      });

      // Two wrong inputs: 3000 - 1500 - 1500 = 0
      manager.handleInput('L');
      manager.handleInput('U');

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.result).toBe('timeout');
    });
  });

  describe("Timing multiplier", () => {
    it("scales duration by multiplier", async () => {
      const slowManager = new QteManager({
        enabled: true,
        timing_multiplier: 2.0, // Double the time
        visual_cues: true,
        audio_cues: true,
        haptic_feedback: true,
      });

      const onFail = vi.fn();
      const resultPromise = slowManager.prompt({
        action: 'confirm',
        duration: 1000, // 1s → scaled to 2s
        onFail,
      });

      // After 1.5s (would have timed out at 1s without multiplier)
      vi.advanceTimersByTime(1500);
      expect(onFail).not.toHaveBeenCalled();

      // After 2.1s — now it should timeout
      vi.advanceTimersByTime(600);
      expect(onFail).toHaveBeenCalledOnce();

      await resultPromise;
      slowManager.destroy();
    });
  });

  describe("Enabled = false auto-succeeds", () => {
    it("auto-succeeds prompt", async () => {
      const disabledManager = new QteManager({
        enabled: false,
        timing_multiplier: 1.0,
        visual_cues: true,
        audio_cues: true,
        haptic_feedback: true,
      });

      const onSuccess = vi.fn();
      const result = await disabledManager.prompt({
        action: 'confirm',
        duration: 3000,
        onSuccess,
      });

      expect(result.success).toBe(true);
      expect(onSuccess).toHaveBeenCalledOnce();
      disabledManager.destroy();
    });

    it("auto-succeeds sequence", async () => {
      const disabledManager = new QteManager({
        enabled: false,
        timing_multiplier: 1.0,
        visual_cues: true,
        audio_cues: true,
        haptic_feedback: true,
      });

      const result = await disabledManager.sequence({
        actions: ['U', 'D', 'L', 'R'],
        timeBetween: 1000,
      });

      expect(result.success).toBe(true);
      disabledManager.destroy();
    });
  });

  describe("Sequence QTE", () => {
    it("succeeds on correct order", async () => {
      const onSuccess = vi.fn();
      const onProgress = vi.fn();
      const resultPromise = manager.sequence({
        actions: ['U', 'D', 'L'],
        timeBetween: 2000,
        onSuccess,
        onProgress,
      });

      manager.handleInput('U');
      expect(onProgress).toHaveBeenCalledWith(1);

      manager.handleInput('D');
      expect(onProgress).toHaveBeenCalledWith(2);

      manager.handleInput('L');

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(onSuccess).toHaveBeenCalledOnce();
    });

    it("fails on wrong order", async () => {
      const onFail = vi.fn();
      const resultPromise = manager.sequence({
        actions: ['U', 'D', 'L'],
        timeBetween: 2000,
        attempts: 1, // Only one attempt
        onFail,
      });

      manager.handleInput('D'); // Wrong — expected U

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(onFail).toHaveBeenCalledOnce();
    });

    it("fires attempt-fail callback before the final failure", async () => {
      const onAttemptFail = vi.fn();
      const onFail = vi.fn();
      const resultPromise = manager.sequence({
        actions: ['U', 'D', 'L'],
        timeBetween: 2000,
        attempts: 2,
        onAttemptFail,
        onFail,
      });

      manager.handleInput('R');
      expect(onAttemptFail).toHaveBeenCalledTimes(1);
      expect(onAttemptFail).toHaveBeenCalledWith(1);

      manager.handleInput('R');

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(onAttemptFail).toHaveBeenCalledTimes(2);
      expect(onAttemptFail).toHaveBeenLastCalledWith(0);
      expect(onFail).toHaveBeenCalledOnce();
    });
  });

  describe("Mash QTE", () => {
    it("succeeds when target count reached", async () => {
      const onSuccess = vi.fn();
      const onProgress = vi.fn();
      const resultPromise = manager.mash({
        action: 'confirm',
        duration: 5000,
        targetPresses: 5,
        onSuccess,
        onProgress,
      });

      for (let i = 0; i < 5; i++) {
        manager.handleInput('confirm');
      }

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(result.presses).toBe(5);
      expect(onSuccess).toHaveBeenCalledOnce();
    });

    it("fails when target not reached in time", async () => {
      const onFail = vi.fn();
      const resultPromise = manager.mash({
        action: 'confirm',
        duration: 1000,
        targetPresses: 100,
        onFail,
      });

      // Only press a few times
      manager.handleInput('confirm');
      manager.handleInput('confirm');

      vi.advanceTimersByTime(1100);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(onFail).toHaveBeenCalledOnce();
    });

    it("ignores wrong button presses for target count", async () => {
      const onSuccess = vi.fn();
      const resultPromise = manager.mash({
        action: 'confirm',
        duration: 5000,
        targetPresses: 3,
        onSuccess,
      });

      // Wrong presses don't count toward target, but ARE counted in total presses
      manager.handleInput('L');       // Wrong — ignored for target
      manager.handleInput('confirm'); // Correct: 1/3
      manager.handleInput('R');       // Wrong — ignored for target
      manager.handleInput('confirm'); // Correct: 2/3
      manager.handleInput('confirm'); // Correct: 3/3 — success!

      const result = await resultPromise;
      expect(result.success).toBe(true);
      // Total presses includes all inputs
      expect(result.presses).toBe(5);
      expect(onSuccess).toHaveBeenCalledOnce();
    });
  });

  describe("Choice QTE", () => {
    it("succeeds on valid choice", async () => {
      const onChoice = vi.fn();
      const resultPromise = manager.choice({
        options: { up: 'Jump', down: 'Duck', left: 'Dodge' },
        duration: 3000,
        onChoice,
      });

      manager.handleInput('U'); // up

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(result.result).toBe('up');
      expect(onChoice).toHaveBeenCalledWith('up');
    });

    it("times out if no choice made", async () => {
      const onTimeout = vi.fn();
      const resultPromise = manager.choice({
        options: { up: 'Jump', down: 'Duck' },
        duration: 2000,
        onTimeout,
      });

      vi.advanceTimersByTime(2100);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.result).toBe('timeout');
      expect(onTimeout).toHaveBeenCalledOnce();
    });
  });
});
