// 1.0 conformance: salient memories (stories/conformance_salient_memory_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: salient memories", () => {
  it("carries # memory_event / # memory_recall with $var$ expansion, per-beat clearing, and the routing VARs", async () => {
    const r = await walkFixture("conformance_salient_memory_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["reunion", "battle", "dream_within", "finale"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Story-level routing declaration: read once at session open by the
    // player ("both" | "story_only" | "character_only" | "off").
    expect(r.engine.getVariable("_memory_outcome")).toBe("story_only");
    expect(r.engine.getMetadata().memory_outcome).toBe("story_only");

    // Opt-in count VAR: author declares it, StoryPlayer populates it at load.
    // Headless (no memory session) it keeps its declared default, and the
    // fixture's conditional takes the fresh-visitor branch.
    expect(r.engine.getVariable("keeper_memory_count")).toBe(0);
    stepWithText(r, "looks up at a stranger"); // fresh-visitor branch taken
    const reunion = stepWithText(r, "glances up from the ledger");
    expect(reunion.tags.memory_recall).toBe("outcome"); // reserved value, verbatim

    // Authored key memory: $var$-expanded prose, per-beat.
    const battle = stepWithText(r, "The stacks shudder");
    expect(battle.tags.memory_event).toBe(
      "The player defeated the archive beast with 87 points."
    );
    const settled = stepWithText(r, "Dust settles");
    expect(settled.tags.memory_event).toBeUndefined(); // cleared on next step

    // Inside # no_memory: the tag still parses (storage suppression is a
    // runtime StoryPlayer behavior, not an engine one).
    const dream = stepWithText(r, "victory that never happened");
    expect(dream.tags.no_memory).toBe("true");
    expect(dream.tags.memory_event).toBe(
      "This dream event is suppressed at runtime and stored nowhere."
    );

    // Semantic recall query: free prose, $var$-expanded.
    const finale = stepWithText(r, "about to mention something");
    expect(finale.tags.memory_recall).toBe(
      "what happened during the battle with the archive beast"
    );
  });
});
