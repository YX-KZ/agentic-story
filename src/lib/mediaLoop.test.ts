import { describe, it, expect } from "vitest";
import { shouldLoopVideo } from "./mediaLoop";

/**
 * Simulate a full playthrough and return how many times the clip plays.
 *
 * Mirrors the runtime: the clip autoplays once, then each time it reaches the
 * end we ask shouldLoopVideo() whether to replay (incrementing the replay
 * counter when we do). This is the exact loop both video handlers run.
 */
function countPlays(videoLoopMode: boolean | number, cap = 1000): number {
  let plays = 1; // initial autoplay
  let loopCount = 0;
  while (shouldLoopVideo(videoLoopMode, loopCount)) {
    loopCount++;
    plays++;
    if (plays >= cap) break; // guard against infinite loops in the test
  }
  return plays;
}

describe("shouldLoopVideo", () => {
  it("loops forever when mode is true", () => {
    expect(shouldLoopVideo(true, 0)).toBe(true);
    expect(shouldLoopVideo(true, 9999)).toBe(true);
    // An infinite clip never stops on its own — it hits the test cap.
    expect(countPlays(true, 50)).toBe(50);
  });

  it("never loops when mode is false (play once)", () => {
    expect(shouldLoopVideo(false, 0)).toBe(false);
    expect(countPlays(false)).toBe(1);
  });

  it("plays a counted loop exactly N times total", () => {
    // # media_loop: 3 → the clip is seen exactly 3 times, then stops.
    expect(countPlays(3)).toBe(3);
    expect(countPlays(1)).toBe(1);
    expect(countPlays(2)).toBe(2);
    expect(countPlays(5)).toBe(5);
  });

  it("makes the replay decision at each boundary for N=3", () => {
    // 3 total plays = 2 replays: replay after play 1 and play 2, stop after 3.
    expect(shouldLoopVideo(3, 0)).toBe(true); // after 1st play → replay (2nd)
    expect(shouldLoopVideo(3, 1)).toBe(true); // after 2nd play → replay (3rd)
    expect(shouldLoopVideo(3, 2)).toBe(false); // after 3rd play → stop
  });

  it("treats loop: 1 and loop: 0 as a single play (no replay)", () => {
    expect(shouldLoopVideo(1, 0)).toBe(false);
    expect(shouldLoopVideo(0, 0)).toBe(false);
    expect(countPlays(1)).toBe(1);
    expect(countPlays(0)).toBe(1);
  });
});
