// 1.12 conformance: # gap: takes a duration preset (stories/conformance_gap_preset_test).
// ADDITIVE-FOREVER once 2.0 ships: extend with new fixtures/tests, never edit.
//
// Engine-level walk (no LLM): locks the raw tag values and how the engine's
// gap grammar (parseGapTag, used by parseDialogueSettings) reads them. The playout (a standard timer drawing from the
// player's range each wait) is covered by player/monologue.test.ts and
// player/inkTimerTag.test.ts.

import { describe, expect, it } from "vitest";
import { parseGapTag } from "$lib/monologueTags";
import { stepWithText, stepsWithTag, walkFixture } from "./walk";

describe("conformance: # gap: presets", () => {
  it("accepts a preset (optionally locked), keeps [hold:] in seconds, and clears on knot change", async () => {
    const r = await walkFixture("conformance_gap_preset_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["preset_speech", "locked_preset", "plain_scene"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    const [quick, slow] = stepsWithTag(r, "mark");
    expect(quick.tags.gap).toBe("very_short");
    expect(parseGapTag(quick.tags.gap as string)).toEqual({ preset: "very_short", locked: false });
    expect(quick.tags._marks).toEqual(["The door", "The window [hold: 2]", '"The clock is wrong."']);

    expect(slow.tags.gap).toBe("short locked");
    expect(parseGapTag(slow.tags.gap as string)).toEqual({ preset: "short", locked: true });

    // Knot-sticky: the next knot has no gap and no monologue.
    const plain = stepWithText(r, "The gap does not follow you here.");
    expect(plain.tags.gap).toBeUndefined();
    expect(plain.tags.type).toBeUndefined();
  });
});
