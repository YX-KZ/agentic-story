// Conformance: # media_random (random pick over the media_next pool).
// ADDITIVE to the frozen 1.0 media suite — extend by adding new fixtures/tests,
// never by editing the 1.0 ones (conformance_media_test / media.test.ts).

import { describe, expect, it } from "vitest";
import { stepWithText, stepsWithTag, walkFixture } from "./walk";

describe("conformance: media_random", () => {
  it("carries the per-beat random cycle directive and its function twin", async () => {
    const r = await walkFixture("conformance_media_random_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["shuffle", "shuffle_fn", "shuffle_done"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Per-beat cycle directive: present on its own step, gone on the next.
    const first = stepWithText(r, "A random image from the pool appears.");
    expect(first.tags.media_random).toBe("true");
    const second = stepWithText(r, "Another random image replaces it.");
    expect(second.tags.media_random).toBe("true");

    // It clears between beats — never leaks onto a later step that didn't fire it.
    const closing = stepWithText(r, "The random wing closes.");
    expect(closing.tags.media_random).toBeUndefined();

    // Exactly the two authored # media_random steps carry the tag.
    expect(stepsWithTag(r, "media_random")).toHaveLength(2);

    // The ~ media_random() programmer door binds and the walk continues past it.
    expect(stepWithText(r, "The programmer door shuffles too.")).toBeDefined();
  });
});
