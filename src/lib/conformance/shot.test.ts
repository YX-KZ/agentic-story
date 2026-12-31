// 1.3 conformance: shots (stories/conformance_shot_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing it.
//
// Engine-level walk (no LLM/media): locks the # shot: tag surface — per-beat
// lifecycle, $var$ hint expansion, and the bare (auto) form. The caption
// match, outfit scoping, and deferred dialogue-match behavior are covered by
// the shotSelector unit tests.

import { describe, expect, it } from "vitest";
import { walkFixture } from "./walk";

describe("conformance: shots", () => {
  it("carries the # shot: tag per-beat with $var$ expansion and a bare form", async () => {
    const r = await walkFixture("conformance_shot_test");

    expect(r.reachedEnd).toBe(true);

    const shotValues = r.steps
      .filter((s) => s.tags.shot !== undefined)
      .map((s) => s.tags.shot as string);

    // Step 1: hint form with $mood$ expanded. Step 3: bare form (empty value).
    // The middle step carries no shot — per-beat clearing.
    expect(shotValues).toEqual(["straining, gritted teeth, final reps", ""]);

    const middle = r.steps.find((s) => s.text.includes("No shot directive"));
    expect(middle?.tags.shot).toBeUndefined();
  });
});
