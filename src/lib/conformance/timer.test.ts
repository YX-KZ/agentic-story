// 1.0 conformance: timers & QTE config (stories/conformance_timer_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: timers & QTE config", () => {
  it("carries the named-timer family, appearance tags, and QTE trio", async () => {
    const r = await walkFixture("conformance_timer_test");

    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("countdown");
    expect(r.visitedKnots).toContain("made_it");
    // The fail path is timer-runtime-only; a headless walk never enters it.
    expect(r.visitedKnots).not.toContain("too_slow");

    const countdown = stepWithText(r, "The countdown is configured");
    expect(countdown.tags.timer).toBe("escape");
    expect(countdown.tags.timer_duration).toBe("20");
    expect(countdown.tags.timer_fail).toBe("-> too_slow");
    expect(countdown.tags.timer_style).toBe("bar");
    expect(countdown.tags.timer_visible).toBe("true");
    expect(countdown.tags.timer_warning).toBe("5");
    expect(countdown.tags.timer_urgency).toBe("heartbeat");
    expect(countdown.tags.timer_position).toBe("bottom");
    expect(countdown.tags.qte_attempts).toBe("2");
    expect(countdown.tags.qte_time_penalty).toBe("3");
    expect(countdown.tags.qte_fail_effect).toBe("shake");

    // timer_stop is a per-beat flag on the escape knot.
    const madeIt = stepWithText(r, "You beat the clock.");
    expect(madeIt.tags.timer_stop).toBe("true");
    // Sticky appearance tags did not survive the knot change.
    expect(madeIt.tags.timer_style).toBeUndefined();
    expect(madeIt.tags.qte_fail_effect).toBeUndefined();
  });
});
