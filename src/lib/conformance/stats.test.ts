// 1.0 conformance: stats & scoring (stories/conformance_stats_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.
//
// REVISED 2026-07 (pre-1.0, one-time break, user sign-off): built-in stats
// collapsed to standing/willing and # affinity_target: → # standing_target:.
// The frozen surface locked here (delta grammar, _stats accumulation, the
// llm_scoring family, STORY_STAT) is unchanged — only the carrier stat names.

import { describe, expect, it } from "vitest";
import { parseDelta } from "../storyPlayerHelpers";
import { walkFixture } from "./walk";

describe("conformance: stats & scoring", () => {
  it("accumulates multi-stat deltas and carries the scoring tag family", async () => {
    const r = await walkFixture("conformance_stats_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["stats_scene", "scored", "stats_done"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Four # stat: tags in one segment accumulate into _stats, in order.
    const statStep = r.steps.find((s) => s.tags._stats !== undefined);
    expect(statStep).toBeDefined();
    expect(statStep!.tags._stats).toEqual([
      "guard, standing, +5",
      "guard, willing, -1d4",
      "guard, resolve, =10",
      "guard, patience, +ran(1,3)",
    ]);

    // Every frozen delta form round-trips through the REAL parser.
    expect(parseDelta("+5")).toEqual({ value: 5, isAbsolute: false });
    expect(parseDelta("=10")).toEqual({ value: 10, isAbsolute: true });
    const dice = parseDelta("-1d4");
    expect(dice.isAbsolute).toBe(false);
    expect(dice.value).toBeGreaterThanOrEqual(-4);
    expect(dice.value).toBeLessThanOrEqual(-1);
    const ran = parseDelta("+ran(1,3)");
    expect(ran.value).toBeGreaterThanOrEqual(1);
    expect(ran.value).toBeLessThanOrEqual(3);

    // The scoring companion family arrives together on the scored knot.
    const scored = r.steps.find((s) => s.tags.llm_scoring !== undefined);
    expect(scored).toBeDefined();
    expect(scored!.tags.llm_scoring).toBe("true");
    expect(scored!.tags.score_hints).toBe("+5 kindness, -5 rudeness.");
    expect(scored!.tags.score_var).toBe("total_score");
    expect(scored!.tags.score_range).toBe("0-10");
    expect(scored!.tags.standing_target).toBe("guard");
    expect(scored!.tags.score_hidden).toBe("false");
    expect(scored!.tags.score_label).toBe("Kindness");

    // llm_scoring stories get the scoring result VARs injected (P2C.4).
    expect(r.engine.getVariable("total_score")).not.toBeNull();

    // STORY_STAT declared, mirror VAR injected, bare read works in the
    // conditional (the increment external is stubbed, so the mirror stays 0
    // headlessly — persistence itself is the Bridge's job).
    expect(r.engine.getStoryStats()).toEqual(["visits"]);
    expect(r.engine.getVariable("_story_stat_visits")).not.toBeNull();
    expect(r.steps.some((s) => s.text.includes("The lifetime counter is readable"))).toBe(true);
  });
});
