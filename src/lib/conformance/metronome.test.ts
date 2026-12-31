// 1.0 conformance: metronome (stories/conformance_metronome_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: metronome", () => {
  it("carries tempo/sound (sticky) and stop conditions (per-beat)", async () => {
    const r = await walkFixture("conformance_metronome_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["drum_room", "limited", "quiet"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    const start = stepWithText(r, "The beat starts at ninety.");
    expect(start.tags.metronome_bpm).toBe("90");
    expect(start.tags.metronome_sound).toBe("click");

    // Re-declared tempo on a new knot + per-beat stop conditions together.
    const limited = stepWithText(r, "Eight beats at one-twenty");
    expect(limited.tags.metronome_bpm).toBe("120");
    expect(limited.tags.metronome_beats).toBe("8");
    expect(limited.tags.metronome_duration).toBe("4");

    // The function doors (~ metronome_set_bpm / ~ metronome_stop) resolved
    // through the async external path without derailing the walk, and the
    // per-beat stop flag arrives on the final knot.
    const quiet = stepWithText(r, "The room falls quiet.");
    expect(quiet.tags.metronome_stop).toBe("true");
    expect(quiet.tags.metronome_bpm).toBeUndefined();
  });
});
