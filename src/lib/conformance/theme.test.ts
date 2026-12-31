// 1.1 conformance: themes (stories/conformance_theme_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.x ones.

import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd, stepWithText } from "./walk";
import { resolveThemeMap } from "../theme";
import { THEME_STATE_VAR } from "../inkPreprocessor";

describe("conformance: themes", () => {
  it("exposes the THEMES block, surfaces # theme: per-beat, injects the persistence VAR", async () => {
    const engine = createConformanceEngine(readFixture("conformance_theme_test"));

    // The THEMES block is stripped by the preprocessor and surfaced raw via
    // getThemes(); theme.ts resolveThemeMap validates the declared values.
    const raw = engine.getThemes();
    expect(Object.keys(raw).sort()).toEqual(["noir", "parchment"]);
    expect(raw.noir.font_family).toBe("serif");

    const { themes, issues } = resolveThemeMap(raw);
    expect(issues).toEqual([]);
    expect(themes.noir.textBoxBackground).toBe("101018");
    expect(themes.noir.textBoxOpacity).toBe(0.85);
    expect(themes.noir.speakerLabelStyle).toBe("banner");
    expect(themes.noir.backgroundColor).toBe("05050a");
    expect(themes.parchment.fontColor).toBe("3a2c14");
    expect(themes.parchment.speakerLabelStyle).toBe("none");

    const r = await walkToEnd(engine);
    expect(r.reachedEnd).toBe(true);

    // The tag surfaces on the step where it is authored…
    expect(stepWithText(r, "Rain streaks").tags.theme).toBe("noir");
    expect(stepWithText(r, "letter crackles").tags.theme).toBe("parchment");

    // …and clears per-beat: it never lingers into later steps or knots (the
    // applied theme's GLOBAL stickiness is StoryPlayer state, not tag state).
    expect(stepWithText(r, "case file").tags.theme).toBeUndefined();
    expect(stepWithText(r, "archive stacks").tags.theme).toBeUndefined();

    // The persistence VAR is auto-declared when a THEMES block exists; it
    // stays blank in a headless walk (StoryPlayer writes it on apply).
    expect(r.engine.getVariable(THEME_STATE_VAR)).toBe("");
  });
});
