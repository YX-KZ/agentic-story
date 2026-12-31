// 1.10 conformance: the media_video(source) programmer door
// (stories/conformance_media_video_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { parseMediaOptions } from "../storyPlayerHelpers";
import { createConformanceEngine, readFixture, stepWithText, walkToEnd } from "./walk";

describe("conformance: media_video", () => {
  it("binds media_video(source), passes its argument and the # media_* options set before it", async () => {
    const engine = createConformanceEngine(readFixture("conformance_media_video_test"));
    const calls: Array<{ source: unknown; loop: string | null }> = [];
    engine.registerAsyncHandler("media_video", async (source?: unknown) => {
      calls.push({ source, loop: parseMediaOptions(engine.getCurrentTags()).loop ?? null });
      return "";
    });
    engine.bindAsyncHandlers();

    const r = await walkToEnd(engine);

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["counted_loop", "computed_source", "video_done"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Literal and computed arguments both reach the handler, in story order;
    // the # media_loop: set before the first call is visible to it.
    expect(calls).toEqual([
      { source: "a short looping clip", loop: "3" },
      { source: "rain on a window", loop: null },
    ]);

    // The per-beat option never leaks past the step that set it.
    expect(stepWithText(r, "The computed query reaches the video door.").tags.media_loop).toBeUndefined();
    expect(stepWithText(r, "The video wing closes.").tags.media_loop).toBeUndefined();
  });
});
