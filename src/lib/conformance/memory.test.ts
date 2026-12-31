// 1.0 conformance: memory control (stories/conformance_memory_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: memory control", () => {
  it("carries the read/write-split tag family with the frozen enums", async () => {
    const r = await walkFixture("conformance_memory_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["dream", "recall_shaping", "horizon"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // no_memory is the cutscene shorthand (sticky within its knot).
    const dream = stepWithText(r, "A dream leaves no trace");
    expect(dream.tags.no_memory).toBe("true");
    expect(dream.tags.speaker).toBe("keeper");

    // The finer-grained read/write split + image-context suppression.
    const shaped = stepWithText(r, "recalls only this story");
    expect(shaped.tags.memory_scope).toBe("story");
    expect(shaped.tags.memory_store).toBe("off");
    expect(shaped.tags.no_image_context).toBe("true");
    // The previous knot's no_memory did NOT leak.
    expect(shaped.tags.no_memory).toBeUndefined();

    // The playthrough-boundary signpost is per-beat on the terminal knot.
    const horizon = stepWithText(r, "playthrough boundary");
    expect(horizon.tags.memory_horizon).toBe("true");
  });
});
