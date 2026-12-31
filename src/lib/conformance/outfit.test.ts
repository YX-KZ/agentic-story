// 1.0 conformance: outfits (stories/conformance_outfit_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { computeOutfitSeriesStep } from "../storyPlayerHelpers";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: outfits", () => {
  it("carries the outfit tag family and the injected <slot>_outfit* VAR set", async () => {
    const seriesValues: string[] = [];
    const r = await walkFixture("conformance_outfit_test", {
      onStep: (content) => {
        if (typeof content.tags.outfit_series === "string") {
          seriesValues.push(content.tags.outfit_series);
        }
      },
    });

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["dressing_room", "ladder", "curtain"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // The semantic-outfit beat carries selector + target + exclusions.
    const pick = stepWithText(r, "The wardrobe team picks a stage look.");
    expect(pick.tags.outfit).toBe("something for the stage");
    expect(pick.tags.outfit_for).toBe("dresser");
    expect(pick.tags.outfit_not).toBe("casual, plain");

    // outfit_series is per-beat: each declaration fires exactly once, in
    // document order, with the frozen plain-delta grammar.
    expect(seriesValues).toEqual(["+1", "3"]);

    // Both frozen forms round-trip through the REAL step parser
    // (dice/ran are # stat:-only and rejected here).
    expect(computeOutfitSeriesStep("+1", 1, 5)).toEqual({ next: 2, wasClamped: false });
    expect(computeOutfitSeriesStep("3", 2, 5)).toEqual({ next: 3, wasClamped: false });
    expect(computeOutfitSeriesStep("+2d6", 1, 5)).toBeNull();

    // Every character slot gets the auto-injected outfit VAR set.
    for (const varName of [
      "dresser_outfit",
      "dresser_outfit_label",
      "dresser_outfit_folder",
      "dresser_outfit_index",
      "dresser_outfit_count",
      "dresser_outfit_at_start",
      "dresser_outfit_at_end",
      "dresser_name",
    ]) {
      expect(r.engine.getVariable(varName), varName).not.toBeNull();
    }
  });
});
