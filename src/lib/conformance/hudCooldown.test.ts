// 1.17 conformance: HUD cooldowns + multi-id enable/disable
// (stories/conformance_hud_cooldown_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: HUD cooldowns (1.17)", () => {
  it("carries every # hud_cooldown: of a beat, message and [time] token intact", async () => {
    const r = await walkFixture("conformance_hud_cooldown_test");

    expect(r.reachedEnd).toBe(true);
    // Action knots are entered only via HUD button execution, never by flow.
    expect(r.visitedKnots).not.toContain("flip_action");

    const deck = stepWithText(r, "Three buttons sit on the HUD, two of them on a cooldown.");
    expect(deck.tags._hud_actions).toHaveLength(3);
    expect(deck.tags._hud_cooldowns).toEqual([
      "flip, 5",
      "scan, 2.5, Scanner cooling, back in [time]s",
    ]);
  });

  it("hud_disable / hud_enable take a comma list and add up across tags", async () => {
    const r = await walkFixture("conformance_hud_cooldown_test");

    const dark = stepWithText(r, "Two buttons go dark in one tag.");
    expect(dark.tags._hud_disables).toEqual(["flip, scan"]);
    expect(dark.tags.hud_disable).toBe("flip, scan");

    const back = stepWithText(r, "Two tags bring them back.");
    expect(back.tags._hud_enables).toEqual(["flip", "scan"]);
    // Per-beat: the disable of the previous beat is gone.
    expect(back.tags._hud_disables).toBeUndefined();

    // The 1.0 single-id shape is unchanged.
    const hail = stepWithText(r, "One id still works the old way.");
    expect(hail.tags.hud_disable).toBe("hail");
    expect(hail.tags._hud_disables).toEqual(["hail"]);
  });
});
