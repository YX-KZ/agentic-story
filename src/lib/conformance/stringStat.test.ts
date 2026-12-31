// 1.4 conformance: string STORY_STATs (stories/conformance_string_stat_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing shipped ones.
//
// Locks (Agentic Ink 1.4): quoted-default STORY_STAT declaration classifies
// as "text", coexists with numeric stats, .set carries a string literal into
// the mirror synchronously, {STORY_STAT.x} interpolates in prose,
// $STORY_STAT.x$ expands in beat tags, and .set("name", "") clears.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: string STORY_STATs (1.4)", () => {
  it("declares, sets, interpolates, expands, and clears a text stat", async () => {
    const r = await walkFixture("conformance_string_stat_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["fear_scene", "cleared"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Both kinds coexist; the kind map comes from the declared defaults.
    expect(r.engine.getStoryStats()).toEqual(["greatest_fear", "runs"]);
    expect(r.engine.getStoryStatKinds()).toEqual({
      greatest_fear: "text",
      runs: "number",
    });

    // Declared-empty default reads as "" before any write.
    stepWithText(r, "The fear slot starts empty.");

    // .set's first rewritten line assigns the mirror synchronously, so the
    // very next prose line interpolates the new value (the stubbed external
    // is benign headlessly — persistence itself is the Bridge's job).
    stepWithText(r, "Recorded fear: the dark.");

    // $STORY_STAT.<text>$ expands inside a # beat: tag.
    const beatStep = r.steps.find(
      (s) => typeof s.tags.beat === "string" && s.tags.beat.includes("fears the dark")
    );
    expect(beatStep).toBeDefined();

    // Clearing idiom: .set("name", "") — the mirror reads empty again.
    stepWithText(r, "Cleared.");
    stepWithText(r, "String stat conformance complete.");
    expect(r.engine.getVariable("_story_stat_greatest_fear")).toBe("");
  });
});
