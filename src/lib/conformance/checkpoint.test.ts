// 1.7 conformance: checkpoints (stories/conformance_checkpoint_test).
// ADDITIVE-FOREVER once released: extend with new fixtures/tests, never edit.
//
// Engine-level walk (no StoryPlayer, no save backend): locks the
// # checkpoint: tag surface — prose label, per-beat clearing, and the
// deliberate NON-expansion of $var$ markers (the label's slug is the slot
// identity; expansion would fork one checkpoint into per-cast slots). The
// silent slot write, the Continue-dialog chapter list, and the death screen's
// Continue button are the mounted checkpointPattern test's job.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./walk";

describe("conformance: checkpoint", () => {
  it("carries per-beat literal checkpoint labels", async () => {
    const r = await walkFixture("conformance_checkpoint_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["chapter_one", "interlude", "chapter_two", "ending"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }

    // Exactly the two authored checkpoints, in story order.
    const checkpointSteps = stepsWithTag(r, "checkpoint");
    expect(checkpointSteps.map((s) => s.knot)).toEqual(["chapter_one", "chapter_two"]);
    expect(checkpointSteps[0].tags.checkpoint).toBe("Chapter One");

    // NOT expandable: the $hero$ marker stays literal in the label — this
    // assertion is the lock on that contract.
    expect(checkpointSteps[1].tags.checkpoint).toBe("Chapter Two — $hero$ Rises");

    // Per-beat lifecycle: the segments between/after the checkpoints never
    // carry the tag.
    for (const knot of ["interlude", "ending"]) {
      const step = r.steps.find((s) => s.knot === knot && s.text.length > 0);
      expect(step, knot).toBeDefined();
      expect(step!.tags.checkpoint, knot).toBeUndefined();
    }
  });
});
