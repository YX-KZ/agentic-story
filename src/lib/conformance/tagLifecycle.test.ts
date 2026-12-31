// 1.0 conformance: tag lifecycle (stories/conformance_tags_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { walkFixture, stepWithText } from "./walk";

describe("conformance: tag lifecycle", () => {
  it("sticky persists in-knot, per-beat clears, knot change wipes the slate", async () => {
    const r = await walkFixture("conformance_tags_test");

    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("lifecycle_scene");
    expect(r.visitedKnots).toContain("clean_slate");

    // The beat step: per-beat + sticky + dynamic-family tags all visible,
    // with $var$ expanded in the prose-tag allowlist.
    const beatStep = r.steps.find((s) => s.tags.beat !== undefined);
    expect(beatStep).toBeDefined();
    expect(beatStep!.tags.beat).toBe("Welcome the visitor in a warm tone.");
    expect(beatStep!.tags.beat_guide).toBe("Keep it under ten words.");
    expect(beatStep!.tags.direction_guide).toBe("Speak plainly at all times.");
    expect(beatStep!.tags.interjection_topics_guide).toBe("art, history");
    expect(beatStep!.tags.speaker).toBe("guide");
    expect(beatStep!.tags.type).toBe("conversation");
    expect(beatStep!.tags.max_exchanges).toBe("0");
    expect(beatStep!.tags.room).toEqual(["guide"]);

    // Next content step in the same knot: per-beat tags (beat, beat_guide)
    // cleared; sticky tags (speaker, direction_guide, interjection topics)
    // persist.
    const proseStep = stepWithText(r, "Sticky tags persist");
    expect(proseStep.tags.beat).toBeUndefined();
    expect(proseStep.tags.beat_guide).toBeUndefined();
    expect(proseStep.tags.speaker).toBe("guide");
    expect(proseStep.tags.direction_guide).toBe("Speak plainly at all times.");
    expect(proseStep.tags.interjection_topics_guide).toBe("art, history");

    // Knot change: ALL of it is gone.
    const freshStep = stepWithText(r, "A fresh knot starts");
    expect(freshStep.tags.speaker).toBeUndefined();
    expect(freshStep.tags.direction_guide).toBeUndefined();
    expect(freshStep.tags.interjection_topics_guide).toBeUndefined();
    expect(freshStep.tags.room).toBeUndefined();
  });
});
