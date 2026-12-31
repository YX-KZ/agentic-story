// 1.2 conformance: dialogue wheel (stories/conformance_wheel_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.x ones.

import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd, stepWithText } from "./walk";
import { resolveWheelMap } from "../wheel";
import { WHEEL_STATE_VAR } from "../inkPreprocessor";

describe("conformance: dialogue wheel", () => {
  it("exposes the WHEELS block, surfaces wheel tags per-beat, pins choices, injects the persistence VAR", async () => {
    const engine = createConformanceEngine(readFixture("conformance_wheel_test"));

    // The WHEELS block is stripped by the preprocessor and surfaced raw via
    // getWheels(); wheel.ts resolveWheelMap validates the declared values.
    const raw = engine.getWheels();
    expect(Object.keys(raw).sort()).toEqual(["fixed", "interrogate"]);
    expect(raw.interrogate.x).toBe("Back off, Press");

    const { wheels, issues } = resolveWheelMap(raw);
    expect(issues).toEqual([]);
    expect(wheels.interrogate.x).toEqual(["Back off", "Press"]);
    expect(wheels.interrogate.y).toEqual(["Hostile", "Sympathetic"]);
    // Quoted = verbatim line; unquoted = LLM hint.
    expect(wheels.interrogate.positions.down).toEqual({
      text: "I'm done talking.",
      verbatim: true,
    });
    expect(wheels.interrogate.positions.up).toEqual({
      text: "soften them up",
      verbatim: false,
    });
    expect(wheels.interrogate.mood).toBe("tense");
    expect(wheels.interrogate.topics).toEqual(["the alibi", "the missing knife"]);
    expect(wheels.interrogate.options).toBe(6);
    expect(wheels.fixed.static).toBe(true);
    expect(wheels.fixed.positions.left).toEqual({ text: "No.", verbatim: true });

    // The RAW # wheel_slot: choice-tag format — pinned here before any parser
    // existed: in-bracket and bare-text forms attach; the raw string keeps
    // the authored "key: value" spacing; untagged choices carry no tags.
    let pressingChoices: Array<{ text: string; tags: string[] }> = [];
    const r = await walkToEnd(engine, {
      onStep: (content) => {
        if (content.choices.length > 0 && pressingChoices.length === 0) {
          pressingChoices = content.choices.map((c) => ({ text: c.text, tags: [...c.tags] }));
        }
      },
    });
    expect(r.reachedEnd).toBe(true);
    expect(pressingChoices.map((c) => c.text)).toEqual([
      "Get in the car",
      "Walk away",
      "Ask about the money",
    ]);
    expect(pressingChoices[0].tags).toEqual(["wheel_slot: right"]);
    expect(pressingChoices[1].tags).toEqual(["wheel_slot: left"]);
    expect(pressingChoices[2].tags).toEqual([]);

    // The # wheel: tag surfaces on the step where it is authored…
    expect(stepWithText(r, "suspect leans back").tags.wheel).toBe("interrogate");
    expect(stepWithText(r, "One question remains").tags.wheel).toBe("fixed");
    // …the EMPTY value (reset door) surfaces as an empty string…
    expect(stepWithText(r, "night gives no answers").tags.wheel).toBe("");
    // …and clears per-beat: it never lingers into later steps or knots (the
    // applied preset's GLOBAL stickiness is StoryPlayer state, not tag state).
    expect(stepWithText(r, "clock on the wall").tags.wheel).toBeUndefined();

    // Inline wheel_* overrides surface per-beat where authored, then clear.
    const overrideStep = stepWithText(r, "lamp hums");
    expect(overrideStep.tags.wheel_right).toBe('"Yes. Show me."');
    expect(overrideStep.tags.wheel_mood).toBe("cold");
    expect(stepWithText(r, "night gives no answers").tags.wheel_right).toBeUndefined();

    // The persistence VAR is auto-declared when a WHEELS block exists; it
    // stays blank in a headless walk (StoryPlayer writes it on apply).
    expect(r.engine.getVariable(WHEEL_STATE_VAR)).toBe("");
  });
});
