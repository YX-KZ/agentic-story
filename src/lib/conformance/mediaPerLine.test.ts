// 1.16 conformance: per-line reaction picks (stories/conformance_media_per_line_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing it.
//
// Engine-level walk (no LLM/media): locks the # media_per_line: tag surface —
// knot-sticky (on every step of its knot, absent in the next knot) — and the
// built # media_count: option riding the # media: beat. The reaction query,
// pool choice, CLIP-only pool mode and the epoch guard are covered by the
// mediaPlanner / mediaController / conversationReply unit tests.

import { describe, expect, it } from "vitest";
import { stepWithText, stepsWithTag, walkFixture } from "./walk";

describe("conformance: media_per_line", () => {
  it("carries # media_per_line: for the whole knot and # media_count: on the search beat", async () => {
    const r = await walkFixture("conformance_media_per_line_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["talk", "quiet"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // The search beat: description search + its pool size + the per-line flag.
    const first = r.steps.find((s) => s.knot === "talk" && s.tags.media !== undefined);
    expect(first).toBeDefined();
    expect(first!.tags.media).toBe("waist-up shot of the character looking at the camera");
    expect(first!.tags.media_count).toBe("12");
    expect(first!.tags.media_per_line).toBe("true");

    // Knot-sticky: a later step in the same knot still carries the flag.
    const second = stepWithText(r, "The second step still carries the per-line flag.");
    expect(second.tags.media_per_line).toBe("true");

    // Cleared on knot change: the next knot has neither tag.
    const closing = stepWithText(r, "The next knot starts clean");
    expect(closing.tags.media_per_line).toBeUndefined();
    expect(closing.tags.media_count).toBeUndefined();
    expect(closing.tags.media).toBeUndefined();

    // Every step that carries the flag belongs to the talk knot.
    for (const s of stepsWithTag(r, "media_per_line")) expect(s.knot).toBe("talk");
  });
});
