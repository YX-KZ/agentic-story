// 1.9 conformance: media effect lists (stories/conformance_media_effect_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { mediaEffectToCssFilter } from "../mediaEffects";
import { parseMediaOptions } from "../storyPlayerHelpers";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: media effects", () => {
  it("carries effect lists with strengths through the tag and renders the 1.0 bare form unchanged", async () => {
    const r = await walkFixture("conformance_media_effect_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["flashback", "graded", "plain", "effects_done"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Space-separated list, one effect with a strength: the tag value passes
    // through the REAL MediaOptions parser verbatim, and the grammar turns
    // it into a CSS filter list in the author's order.
    const flashback = stepWithText(r, "A black-and-white memory, slightly soft.");
    expect(flashback.tags.media).toBe("old_photo.jpg");
    const flashbackOpts = parseMediaOptions(flashback.tags);
    expect(flashbackOpts.effect).toBe("grayscale blur(1px)");
    expect(flashbackOpts.transition).toBe("fade");
    expect(mediaEffectToCssFilter(flashbackOpts.effect)).toBe("grayscale(1) blur(1px)");

    // Comma list, every effect with an explicit strength (number and percent).
    const graded = stepWithText(r, "A comma list with explicit strengths.");
    const gradedOpts = parseMediaOptions(graded.tags);
    expect(gradedOpts.effect).toBe("sepia(0.5), contrast(120%)");
    expect(mediaEffectToCssFilter(gradedOpts.effect)).toBe("sepia(0.5) contrast(120%)");

    // The 1.0 single name still maps to its built-in strength.
    const plain = stepWithText(r, "The 1.0 bare name keeps its built-in strength.");
    expect(parseMediaOptions(plain.tags).effect).toBe("blur");
    expect(mediaEffectToCssFilter("blur")).toBe("blur(3px)");
    expect(mediaEffectToCssFilter("sepia")).toBe("sepia(0.8)");
  });
});
