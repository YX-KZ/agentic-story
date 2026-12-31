// 1.6 conformance: outfit menu (stories/conformance_outfit_menu_test).
// ADDITIVE-FOREVER once released: extend with new fixtures/tests, never edit.
//
// Engine-level walk (no StoryPlayer, no overlay): locks the # outfit_menu: /
// # outfit_menu_for: tag surface (title $var$ expansion, per-beat clearing)
// and the <slot>_request_desc VAR joining the four 1.3 <slot>_request_* VARs.
// The pick/commit runtime is covered by outfitController.test.ts and the
// mounted outfitMenuPattern.test.ts.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./walk";

describe("conformance: outfit menu", () => {
  it("carries the outfit_menu tag surface and the five <slot>_request_* VARs", async () => {
    const r = await walkFixture("conformance_outfit_menu_test");

    expect(r.reachedEnd).toBe(true);
    // open_menu is a contentless logic knot — its tags flush at knot exit
    // without a content step of its own, so it never registers in
    // visitedKnots; the tag assertions below are its lock.
    for (const knot of ["wardrobe", "confirm_pick", "ending"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }

    // # outfit_menu: expands $occasion$ in its title (expandable tag) and
    // carries its slot-target companion.
    const menuSteps = stepsWithTag(r, "outfit_menu");
    expect(menuSteps.length, "exactly one step should carry # outfit_menu:").toBe(1);
    expect(menuSteps[0].tags.outfit_menu).toBe("Pick a look for the gala");
    expect(menuSteps[0].tags.outfit_menu_for).toBe("dresser");

    // Per-beat lifecycle: the flush step (empty text, reported at the
    // destination knot) carries the tag; the destination's CONTENT step does
    // not — the tag never leaks onto the confirmation beat.
    expect(menuSteps[0].text).toBe("");
    const confirmStep = r.steps.find((s) => s.knot === "confirm_pick" && s.text.length > 0);
    expect(confirmStep).toBeDefined();
    expect(confirmStep!.tags.outfit_menu).toBeUndefined();

    // All five <slot>_request_* result VARs are auto-injected (desc is 1.6).
    for (const v of [
      "dresser_request_outcome",
      "dresser_request_outfit",
      "dresser_request_label",
      "dresser_request_reason",
      "dresser_request_desc",
    ]) {
      expect(r.engine.getVariable(v), v).not.toBeNull();
    }
  });
});
