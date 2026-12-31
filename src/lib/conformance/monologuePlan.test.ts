// 1.8 conformance: planned monologues (stories/conformance_monologue_plan_test).
// ADDITIVE-FOREVER once 2.0 ships: extend with new fixtures/tests, never edit.
//
// Engine-level walk (no LLM): locks the # mark: accumulator (document order,
// $var$ expansion, raw [overrides] and quoted verbatim values preserved for
// the plan builder), the sticky # words: / # gap: / # max_interrupts: values,
// # on_goal: and the four # on_interrupt: shapes with their # option:
// companions, and that # type: monologue clears on knot change. Generation,
// the playout gate and interjection routing are covered by
// player/monologuePlan.test.ts, player/monologue.test.ts and the mounted
// monologuePlanPattern test.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./walk";

describe("conformance: planned monologues", () => {
  it("carries the mark outline, pacing settings and interjection lanes", async () => {
    const r = await walkFixture("conformance_monologue_plan_test");

    expect(r.reachedEnd).toBe(true);

    // The outline beat: marks accumulate in document order, $sister$ expands,
    // bracket overrides and quotes are kept RAW (the plan builder parses them).
    const speech = stepsWithTag(r, "mark")[0];
    expect(speech, "a step should carry # mark:").toBeDefined();
    expect(speech.tags._marks).toEqual([
      "Introduce yourself",
      "Talk about your sister Lena",
      "How Lena died in a car accident [statements: 3]",
      "Blame the player for her death [words: 5, hold: 6]",
      '"I blame you for the death of my sister." [hold: 4]',
    ]);
    expect(speech.tags.mark).toBe('"I blame you for the death of my sister." [hold: 4]');
    expect(speech.tags.beat).toBe("Confront the player about your sister's death.");

    // Sticky knot-level settings reach the stitch beat.
    expect(speech.tags.type).toBe("monologue");
    expect(speech.tags.max_statements).toBe("10");
    expect(speech.tags.words).toBe("10");
    expect(speech.tags.gap).toBe("3 locked");
    expect(speech.tags.max_interrupts).toBe("2");

    // Exit lanes: goal + on_goal, decide + its options, input_var.
    const knot = stepsWithTag(r, "on_goal")[0];
    expect(knot.tags.goal).toBe("the player says the password nightingale");
    expect(knot.tags.on_goal).toBe("-> released");
    expect(knot.tags.input_var).toBe("outburst");
    expect(knot.tags.on_interrupt).toBe("decide");
    expect(knot.tags._options).toEqual([
      "plea, begs for mercy or apologises -> spared",
      "insult, mocks or threatens the speaker -> death",
    ]);

    // The other three on_interrupt shapes, each on its own knot.
    const lanes = stepsWithTag(r, "on_interrupt").map((s) => s.tags.on_interrupt);
    expect(lanes).toContain("Answer the question in one dry sentence, then pick up exactly where you were.");
    expect(lanes).toContain('"Not now."');
    expect(lanes).toContain("-> death");

    // # type: monologue is knot-scoped: the knot after `sentence` has no
    // # type: and must NOT inherit it.
    const releasedBeat = stepsWithTag(r, "beat").find((s) => s.tags.beat === "Let them go.");
    expect(releasedBeat, "the released beat should be walked").toBeDefined();
    expect(releasedBeat!.tags.type).toBeUndefined();
    expect(releasedBeat!.tags.max_interrupts).toBeUndefined();
    expect(releasedBeat!.tags.gap).toBeUndefined();
  });
});
