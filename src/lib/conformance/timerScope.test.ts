// 1.0 conformance: timer scope (stories/conformance_timer_scope_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: timer scope", () => {
  it("carries # timer_scope: as a per-knot sticky, overridable mid-knot", async () => {
    const r = await walkFixture("conformance_timer_scope_test");

    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("bomb_room");
    expect(r.visitedKnots).toContain("hallway");
    expect(r.visitedKnots).toContain("stitch_room");
    expect(r.visitedKnots).toContain("finale");
    // Timer-runtime-only paths; a headless walk never enters them.
    expect(r.visitedKnots).not.toContain("boom");
    expect(r.visitedKnots).not.toContain("hallway_flavor");

    // Explicit story scope rides with the timer family.
    const bombRoom = stepWithText(r, "This bomb keeps ticking");
    expect(bombRoom.tags.timer_scope).toBe("story");
    expect(bombRoom.tags.timer).toBe("bomb");
    expect(bombRoom.tags.timer_duration).toBe("60");
    expect(bombRoom.tags.timer_fail).toBe("-> boom");

    // Sticky cleared on knot change: no tag here means the knot default.
    const hallway = stepWithText(r, "The hallway timer is knot-scoped");
    expect(hallway.tags.timer_scope).toBeUndefined();
    expect(hallway.tags.timer).toBe("idle");

    // Stitch scope inside a stitch, then overridden within the same knot.
    const first = stepWithText(r, "Only this stitch owns the glance timer.");
    expect(first.tags.timer_scope).toBe("stitch");
    expect(first.tags.timer).toBe("glance");

    const second = stepWithText(r, "The scope is overridable mid-knot");
    expect(second.tags.timer_scope).toBe("knot");

    // Cleared again on the next knot change.
    const finale = stepWithText(r, "No scope tag here");
    expect(finale.tags.timer_scope).toBeUndefined();
  });
});
