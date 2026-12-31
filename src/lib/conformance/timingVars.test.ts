// 1.11 conformance: timing tags take $var$ (stories/conformance_timing_vars_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: timing $var$", () => {
  it("expands $var$ in the six timing tags and leaves literals and the gate arrow intact", async () => {
    const r = await walkFixture("conformance_timing_vars_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["tempo", "gated_set", "named_timer", "rest"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Values computed by ~ lines on the same step are the ones the tags see:
    // bpm 18, 8 reps → 8 * 60 / 18 + 5 = 31 (Ink integer division).
    const tempo = stepWithText(r, "The beat starts at a computed tempo.");
    expect(tempo.tags.metronome_bpm).toBe("18");
    expect(tempo.tags.metronome_beats).toBe("8");
    expect(tempo.tags.metronome_duration).toBe("31");

    // Gate form: only the $name$ is rewritten; the arrow and target survive.
    const gated = stepWithText(r, "The set runs against a computed clock.");
    expect(gated.tags.timer).toBe("31 -> rest");
    expect(gated.tags.timer_idle).toBe("30 -> rest");

    // Named form + a variable duration.
    const named = stepWithText(r, "A named hold timer reads its length from a variable.");
    expect(named.tags.timer).toBe("plank");
    expect(named.tags.timer_duration).toBe("30");

    // Literal values are unchanged by the expansion pass.
    const rest = stepWithText(r, "Literal values still read verbatim.");
    expect(rest.tags.metronome_bpm).toBe("60");
    expect(rest.tags.metronome_stop).toBe("true");
    expect(rest.tags.timer).toBeUndefined();
  });
});
