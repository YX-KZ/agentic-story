// warmth_test story + the stat-ladder resolver.
//
// Deterministic (no LLM): unit-tests the ladder floor step-function, and walks
// the two-axis harness story to END. The live prompt injection of the resolved
// band text (buildStatLadderLines in StoryPlayer) is exercised in the app; here
// we lock the resolution logic and the story's flow.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";
import { resolveLadderBand } from "./statLadder";

describe("statLadder resolution", () => {
  // Same shape as an authored [standing] ladder (ascending, floor -100).
  const ladder = [
    { from: -100, text: "cold" },
    { from: -50, text: "wary" },
    { from: 0, text: "neutral" },
    { from: 50, text: "warm" },
    { from: 100, text: "devoted" },
  ];

  it("resolves the largest band whose 'from' is <= value (floor step-function)", () => {
    expect(resolveLadderBand(ladder, -100)).toBe("cold");
    expect(resolveLadderBand(ladder, -60)).toBe("cold");
    expect(resolveLadderBand(ladder, -50)).toBe("wary"); // exact lower boundary
    expect(resolveLadderBand(ladder, -1)).toBe("wary");
    expect(resolveLadderBand(ladder, 0)).toBe("neutral");
    expect(resolveLadderBand(ladder, 30)).toBe("neutral");
    expect(resolveLadderBand(ladder, 50)).toBe("warm");
    expect(resolveLadderBand(ladder, 99)).toBe("warm");
    expect(resolveLadderBand(ladder, 100)).toBe("devoted");
  });

  it("returns null for an absent or empty ladder", () => {
    expect(resolveLadderBand(undefined, 0)).toBeNull();
    expect(resolveLadderBand([], 0)).toBeNull();
  });
});

describe("warmth_test story", () => {
  const source = readFileSync("stories/warmth_test/warmth_test.ink", "utf8");

  it("compiles through the preprocessor and engine", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(source);
    if (!loaded) console.error(engine.getCompileErrors());
    expect(loaded).toBe(true);
  });

  it("plays through the two-axis harness to END", async () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(source)).toBe(true);

    // Stub the slot readers StoryPlayer normally binds.
    engine.bindExternalFunction("standing", () => 40);
    engine.bindExternalFunction("willing", () => -20);
    engine.bindExternalFunction("familiar", () => 0);
    engine.bindExternalFunction("stat", () => 55); // tipsy -> "buzzed" band
    engine.bindAsyncHandlers();

    const visitedKnots = new Set<string>();
    let reachedEnd = false;
    for (let step = 0; step < 100; step++) {
      const content = await engine.continueAsync();
      if (content.currentKnot) visitedKnots.add(content.currentKnot);
      if (content.isEnd) {
        reachedEnd = true;
        break;
      }
      if (engine.isPausedOnAsync()) continue;
      if (!content.canContinue && content.choices.length > 0) {
        // Pick "Head out" (the last choice) to exit instead of looping the chat.
        engine.choose(content.choices.length - 1);
      }
    }

    expect(reachedEnd).toBe(true);
    for (const knot of ["chat", "leave"]) {
      expect(visitedKnots).toContain(knot);
    }
  });
});
