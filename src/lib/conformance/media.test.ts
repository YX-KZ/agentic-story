// 1.0 conformance: media selection & options (stories/conformance_media_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { parseMediaOptions } from "../storyPlayerHelpers";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: media", () => {
  it("carries the selector, all companion options, cycling, and sfx", async () => {
    const r = await walkFixture("conformance_media_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["gallery", "cycling", "reel", "gallery_done"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Semantic selector with $var$ expansion + the search-shaping options,
    // parsed through the REAL MediaOptions parser StoryPlayer uses.
    const gallery = stepWithText(r, "The gallery shows a matching image.");
    expect(gallery.tags.media).toBe("a sunset over the water");
    expect(gallery.tags.sfx).toBe("waves.mp3");
    const searchOpts = parseMediaOptions(gallery.tags);
    expect(searchOpts.transition).toBe("fade");
    expect(searchOpts.effect).toBe("sepia");
    expect(searchOpts.threshold).toBeCloseTo(0.25);
    expect(searchOpts.not).toBe("night, indoor");
    expect(searchOpts.from).toBe("story");
    expect(searchOpts.type).toBe("photo");
    expect(searchOpts.fit).toBe("cover");

    // Per-beat cycle directives: present on their own step, gone on the next.
    const nextStep = stepWithText(r, "The playlist advanced one step.");
    expect(nextStep.tags.media_next).toBe("true");
    const prevStep = stepWithText(r, "And back again.");
    expect(prevStep.tags.media_next).toBeUndefined();
    expect(prevStep.tags.media_prev).toBe("true");

    // Video playback options (file selector form).
    const reel = stepWithText(r, "A video segment plays on a loop.");
    expect(reel.tags.media).toBe("intro.mp4");
    const videoOpts = parseMediaOptions(reel.tags);
    expect(videoOpts.loop).toBe("true");
    expect(videoOpts.start).toBe("0:05");
    expect(videoOpts.end).toBe("0:12");
    expect(videoOpts.persistent).toBe(true);
  });
});
