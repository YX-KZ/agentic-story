// 1.7 conformance: death (stories/conformance_death_test).
// ADDITIVE-FOREVER once released: extend with new fixtures/tests, never edit.
//
// Engine-level walk (no StoryPlayer): locks the # death: / # death_hint: tag
// surface — prose values, $var$ expansion (both expandable), per-beat
// scoping, and the death knot playing its prose before END. The death screen,
// times_died bookkeeping, and autosave interplay are the mounted
// deathScreenPattern test's job.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./walk";

describe("conformance: death", () => {
  it("carries the expanded death message + hint on the fatal segment only", async () => {
    // Default picker takes choice 0 — the fatal leap.
    const r = await walkFixture("conformance_death_test");

    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("ledge");
    expect(r.visitedKnots).toContain("the_fall");

    // Both tags ride the fatal segment, $var$-expanded (expandable tags).
    const deathSteps = stepsWithTag(r, "death");
    expect(deathSteps.length, "exactly one step should carry # death:").toBe(1);
    expect(deathSteps[0].knot).toBe("the_fall");
    expect(deathSteps[0].tags.death).toBe("The gorge claims Mara.");
    expect(deathSteps[0].tags.death_hint).toBe("Look for the rope bridge next time.");

    // The death knot's prose still plays — the screen only shows at the END
    // settle, after the player reads the fatal beat.
    expect(deathSteps[0].text).toContain("The far side was farther than it looked.");

    // Per-beat scoping: the choice segment before the leap is clean.
    const ledgeStep = r.steps.find((s) => s.knot === "ledge" && s.text.length > 0);
    expect(ledgeStep).toBeDefined();
    expect(ledgeStep!.tags.death).toBeUndefined();
    expect(ledgeStep!.tags.death_hint).toBeUndefined();
  });

  it("keeps the safe branch death-free", async () => {
    const r = await walkFixture("conformance_death_test", {
      chooseIndex: () => 1, // back away
    });
    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("safe_path");
    expect(stepsWithTag(r, "death")).toHaveLength(0);
    expect(stepsWithTag(r, "death_hint")).toHaveLength(0);
  });
});
