// 1.x conformance: player identity VARs (stories/conformance_player_identity_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing shipped ones.

import { describe, expect, it } from "vitest";
import { stepWithText, walkFixture } from "./walk";
import { PLAYER_IDENTITY_VARS } from "../inkTagRegistry";

describe("conformance: player identity VARs", () => {
  it("declares, sets, reads back, and never broadcasts the _player_* family", async () => {
    const r = await walkFixture("conformance_player_identity_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["intake", "concourse"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // The engine reads the live values — the identity prompt section's
    // source of truth (story VARs beat the settings sheet).
    expect(r.engine.getVariable("_player_name")).toBe("Star-Captain Nova");
    expect(r.engine.getVariable("_player_pronouns")).toBe("she/her");
    expect(r.engine.getVariable("_player_persona")).toBe("a decorated void-fleet captain");
    expect(r.engine.getVariable("_player_known")).toBe("guide");

    // {var} prose expansion works like any Ink VAR.
    stepWithText(r, "Star-Captain Nova may proceed");

    // Underscore rule: framework-meaningful VARs are never broadcast into
    // the story-variable map (they reach prompts only through the identity
    // section, by design).
    const broadcast = Object.keys(r.engine.getStoryVariables());
    for (const name of PLAYER_IDENTITY_VARS) {
      expect(broadcast).not.toContain(name);
    }
  });

  // Added with the known-by-default flip: `_player_unknown` is the author's
  // per-character denial switch (with `_player_known` re-granting over it).
  it("declares, sets, clears, and never broadcasts _player_unknown", async () => {
    const r = await walkFixture("conformance_player_unknown_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["masked", "unmasking"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // The mid-story flip: masked set it to "all"; the unmasking cleared it.
    expect(r.engine.getVariable("_player_unknown")).toBe("");
    // The re-grant partner survives untouched.
    expect(r.engine.getVariable("_player_known")).toBe("guide");

    const broadcast = Object.keys(r.engine.getStoryVariables());
    expect(broadcast).not.toContain("_player_unknown");
  });
});
