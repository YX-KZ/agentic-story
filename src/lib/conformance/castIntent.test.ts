// Conformance: CHARACTERS-block casting keys (stories/conformance_cast_intent_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { parseCharacterSlots } from "../inkPreprocessor";
import { lintInkSource } from "../inkLint";
import { createConformanceEngine, readFixture, walkToEnd } from "./walk";

describe("conformance: cast intent", () => {
  const source = readFixture("conformance_cast_intent_test");

  it("parses cast / secret / requires / min_stages with implied levels", () => {
    const [warden, inmate, visitor] = parseCharacterSlots(source);

    expect(warden.name).toBe("warden");
    expect(warden.cast).toBe("story");
    expect(warden.secret).toBe(true);
    expect(warden.requires).toBeUndefined();

    expect(inmate.cast).toBe("player");
    expect(inmate.secret).toBeUndefined();
    expect(inmate.requires).toEqual(["outfit", "staged_outfit"]);
    expect(inmate.minStages).toBe(3);

    // Absent cast = player (the launcher default); transitions implies both lower levels.
    expect(visitor.cast).toBeUndefined();
    expect(visitor.requires).toEqual(["outfit", "staged_outfit", "transitions"]);
  });

  it("is lint-clean and plays identically (the keys steer the launcher only)", async () => {
    expect(lintInkSource(source)).toEqual([]);

    const engine = createConformanceEngine(source);
    expect(engine.getMetadata().secret_cast).toBe("true");
    const r = await walkToEnd(engine);
    expect(r.reachedEnd).toBe(true);
    const allText = r.steps.map((s) => s.text).join("\n");
    expect(allText).toContain("The yard is quiet under the floodlights.");
    expect(allText).toContain("The block goes dark.");
  });
});
