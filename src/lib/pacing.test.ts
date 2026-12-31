/**
 * Pacing Controller tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PacingController } from "./pacing";

vi.mock("./stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

describe("PacingController", () => {
  let controller: PacingController;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('performance', { now: () => Date.now() });
    controller = new PacingController();
  });

  afterEach(() => {
    controller.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("Default speed = instant", () => {
    it("text appears immediately", () => {
      const callback = vi.fn();
      controller.feed("Hello, world!", callback);

      // Instant — callback fires immediately with full text
      expect(callback).toHaveBeenCalledWith("Hello, world!", true);
    });
  });

  describe("Slow speed (15 WPM)", () => {
    it("reveals approximately 1 word every 4 seconds", () => {
      controller.setSpeed("slow");
      expect(controller.getSpeed()).toBe("slow");

      const callback = vi.fn();
      const text = "Hello world test text here now please";

      controller.feed(text, callback);

      // At 15 WPM, one word (~6 chars) per 4000ms
      // After 2000ms, should have revealed ~3 chars (half a word)
      vi.advanceTimersByTime(2000);
      const calls = callback.mock.calls;
      const lastCall = calls[calls.length - 1];
      // Should have revealed some but not all
      expect(lastCall[0].length).toBeGreaterThan(0);
      expect(lastCall[0].length).toBeLessThan(text.length);
      expect(lastCall[1]).toBe(false); // Not done yet
    });
  });

  describe("revealAll", () => {
    it("dumps all remaining text", () => {
      controller.setSpeed("slow");
      const callback = vi.fn();
      const text = "This is a long piece of text that takes time to reveal";

      controller.feed(text, callback);

      // Advance a tiny bit
      vi.advanceTimersByTime(500);

      // Reveal all
      controller.revealAll();

      // Last callback should have full text
      const calls = callback.mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(lastCall[0]).toBe(text);
      expect(lastCall[1]).toBe(true);
    });

    it("resolves the active feed promise", async () => {
      controller.setSpeed("slow");
      const callback = vi.fn();
      const resolved = vi.fn();

      controller.feed("This text would normally take a while", callback).then(resolved);
      vi.advanceTimersByTime(500);
      controller.revealAll();

      await vi.runAllTimersAsync();

      expect(resolved).toHaveBeenCalledOnce();
    });
  });

  describe("reset", () => {
    it("returns to instant speed", () => {
      controller.setSpeed("slow");
      expect(controller.getSpeed()).toBe("slow");

      controller.reset();
      expect(controller.getSpeed()).toBe("instant");

      // Text should appear instantly now
      const callback = vi.fn();
      controller.feed("Quick!", callback);
      expect(callback).toHaveBeenCalledWith("Quick!", true);
    });
  });

  describe("Debounce", () => {
    it("advance called twice within 200ms — second call ignored", () => {
      // First advance allowed
      expect(controller.canAdvance()).toBe(true);

      // Immediately again — blocked
      expect(controller.canAdvance()).toBe(false);

      // After debounce window — allowed again
      vi.advanceTimersByTime(controller.getDebounceMs() + 1);
      expect(controller.canAdvance()).toBe(true);
    });
  });

  describe("pause", () => {
    it("resolves after specified ms", async () => {
      const resolved = vi.fn();
      controller.pause(1000).then(resolved);

      expect(resolved).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      // Flush microtask queue
      await vi.runAllTimersAsync();

      expect(resolved).toHaveBeenCalledOnce();
    });
  });

  describe("Fast speed (300 WPM)", () => {
    it("reveals text much faster than slow", () => {
      // Compare slow vs fast over same time window
      const slowCtrl = new PacingController();
      const fastCtrl = new PacingController();

      slowCtrl.setSpeed("slow");
      fastCtrl.setSpeed("fast");

      const text = "The quick brown fox jumps over the lazy dog and keeps on running";
      const slowCb = vi.fn();
      const fastCb = vi.fn();

      slowCtrl.feed(text, slowCb);
      fastCtrl.feed(text, fastCb);

      vi.advanceTimersByTime(1000);

      const slowCalls = slowCb.mock.calls;
      const fastCalls = fastCb.mock.calls;

      // Fast should have revealed more characters
      const slowRevealed = slowCalls[slowCalls.length - 1]?.[0]?.length ?? 0;
      const fastRevealed = fastCalls[fastCalls.length - 1]?.[0]?.length ?? 0;
      expect(fastRevealed).toBeGreaterThan(slowRevealed);

      slowCtrl.destroy();
      fastCtrl.destroy();
    });
  });
});
