// 1.0 conformance: HUD actions (stories/conformance_hud_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";

describe("conformance: HUD actions", () => {
  it("accumulates declarations and carries the management tags", async () => {
    const r = await walkFixture("conformance_hud_test");

    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots).toContain("bridge_deck");
    expect(r.visitedKnots).toContain("wrap_up");
    // Action knots are entered only via HUD button execution, never by flow.
    expect(r.visitedKnots).not.toContain("scan_action");
    expect(r.visitedKnots).not.toContain("hail_action");

    // Two # hud_action: declarations in one beat accumulate into _hud_actions
    // (id, Label, knot_name grammar), alongside uses + output.
    const deck = stepWithText(r, "Two actions sit on the HUD.");
    expect(deck.tags._hud_actions).toEqual([
      "scan, Scan Area, scan_action",
      "hail, Hail Ship, hail_action",
    ]);
    expect(deck.tags.hud_uses).toBe("scan, 2");
    expect(deck.tags.hud_output).toBe("toast");

    // Per-beat disable → enable by id, each on its own step.
    const jammed = stepWithText(r, "The hail channel jams.");
    expect(jammed.tags.hud_disable).toBe("hail");
    const cleared = stepWithText(r, "It clears again.");
    expect(cleared.tags.hud_enable).toBe("hail");
    expect(cleared.tags.hud_disable).toBeUndefined();

    // hud_clear releases everything on the final knot.
    const wrapUp = stepWithText(r, "The console powers down.");
    expect(wrapUp.tags.hud_clear).toBe("true");
  });
});
