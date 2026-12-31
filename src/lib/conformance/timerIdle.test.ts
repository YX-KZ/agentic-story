// 1.2 conformance: idle timer / silence clock (stories/conformance_timer_idle_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.x ones.

import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd, stepWithText } from "./walk";

describe("conformance: timer_idle (silence clock)", () => {
  it("surfaces the gate grammar per-beat, clears after its step, shares sticky timer settings", async () => {
    const engine = createConformanceEngine(readFixture("conformance_timer_idle_test"));

    const r = await walkToEnd(engine);
    expect(r.reachedEnd).toBe(true);

    // The gate grammar surfaces verbatim on the step where it is authored:
    // numeric seconds with a bare-stitch target…
    expect(stepWithText(r, "host waits").tags.timer_idle).toBe("20 -> moving_on");
    // …and preset durations with a dotted target.
    expect(stepWithText(r, "lights dim").tags.timer_idle).toBe("short -> epilogue.done");

    // Per-beat: the tag never lingers into later steps (runtime reset/freeze
    // behavior is StoryPlayer state, locked by the mounted pattern test).
    expect(stepWithText(r, "Nothing stirs").tags.timer_idle).toBeUndefined();
    expect(stepWithText(r, "Time to move").tags.timer_idle).toBeUndefined();

    // The idle timer shares the sticky timer_* settings surface: the
    // # timer_visible: false above it stays sticky through the knot.
    expect(stepWithText(r, "Nothing stirs").tags.timer_visible).toBe("false");
  });
});
