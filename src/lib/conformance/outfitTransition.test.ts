// 1.0 conformance: outfit transitions (stories/conformance_outfit_transition_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.
//
// Engine-observable surface: the # outfit_transition knot tag (bare +
// explicit-slot forms), the preprocessor-stamped # _transition_exit: skip
// target, stickiness across stitches, clearing on knot exit, and the injected
// <slot>_outfit_has_transition VAR. The play/skip decision itself is a
// StoryPlayer behavior locked here through its pure cores.

import { describe, expect, it } from "vitest";
import type { Character } from "../bridge";
import { preprocessInk } from "../inkPreprocessor";
import { computeOutfitTransitionPlan, pickTransitionImage } from "../storyPlayerHelpers";
import { findTransitionInto, resolveTransitionFolder } from "../outfitSelector";
import { readFixture, walkFixture } from "./walk";

describe("conformance: outfit transitions", () => {
  it("carries the tag + stamped exit across the knot (stitches included), cleared after", async () => {
    const r = await walkFixture("conformance_outfit_transition_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["start", "armor_hit", "explicit_form", "aftermath"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // Every step inside armor_hit — including the recover stitch reached
    // through a choice — sees the sticky tag AND its stamped exit.
    const armorSteps = r.steps.filter((s) => s.knot === "armor_hit");
    expect(armorSteps.length).toBeGreaterThanOrEqual(2);
    for (const step of armorSteps) {
      expect(step.tags.outfit_transition).toBe("true"); // bare form = valueless flag
      expect(step.tags._transition_exit).toBe("explicit_form");
    }

    // Explicit-slot form carries the slot name; its exit is its own divert.
    const explicitSteps = r.steps.filter((s) => s.knot === "explicit_form");
    expect(explicitSteps.length).toBeGreaterThanOrEqual(1);
    for (const step of explicitSteps) {
      expect(step.tags.outfit_transition).toBe("shifter");
      expect(step.tags._transition_exit).toBe("aftermath");
    }

    // Knot change clears both (sticky, clearedBy: knot).
    const afterSteps = r.steps.filter((s) => s.knot === "aftermath");
    expect(afterSteps.length).toBeGreaterThanOrEqual(1);
    for (const step of afterSteps) {
      expect(step.tags.outfit_transition).toBeUndefined();
      expect(step.tags._transition_exit).toBeUndefined();
    }

    // The injected VAR is declared for every slot and defaults false.
    expect(r.engine.getVariable("shifter_outfit_has_transition")).toBe(false);
  });

  it("preprocessor stamps the exit on the tag line without changing line count", () => {
    const source = readFixture("conformance_outfit_transition_test");
    const result = preprocessInk(source);

    // Append-only: the companion tag rides existing lines.
    const sourceLines = source.split("\n").length;
    const injectedLines = result.injectedRegions.reduce((n, r) => n + r.count, 0);
    expect(result.source.split("\n").length).toBe(sourceLines + injectedLines);

    // Each transition knot's TAG LINE carries its own exit.
    const lines = result.source.split("\n");
    const bareTagLine = lines.find((l) => /#\s*outfit_transition\s*(#|$)/.test(l));
    expect(bareTagLine).toContain("# _transition_exit: explicit_form");
    const explicitTagLine = lines.find((l) => l.includes("outfit_transition: shifter"));
    expect(explicitTagLine).toContain("# _transition_exit: aftermath");
  });

  it("warns (and stamps nothing) when a transition knot has no unconditional final divert", () => {
    const source = [
      "VAR _agentic_ink_schema = \"1.0\"",
      "-> bad",
      "=== bad ===",
      "# outfit_transition",
      "A line.",
      "-> DONE",
    ].join("\n");
    const result = preprocessInk(source);
    expect(result.source).not.toContain("_transition_exit");
    expect(result.warnings.join("\n")).toContain("no unconditional final");
  });

  // ── Pure-core semantics (the StoryPlayer decision, frozen) ────────────────

  const character = {
    id: "shifter",
    path: "/chars/shifter",
    definition_path: "/chars/shifter/shifter.toml",
    images: [],
    definition: {
      name: "Shifter",
      personality: "",
      outfit: {
        items: [
          {
            id: "armor",
            prompt: "plate armor",
            series: [
              { state: 1, label: "pristine", prompt: "pristine plate" },
              { transition: 2, label: "flail hit", beat_hint: "react with pain", prompts: ["struck"] },
              { state: 2, label: "scratched", prompt: "scratched plate" },
              { state: 3, label: "charred", prompt: "charred plate" },
            ],
          },
        ],
      },
    },
  } as unknown as Character;

  it("locks the play/skip decision matrix", () => {
    // Edge with a declared transition + assets → show, advance, hint + labels carried.
    expect(
      computeOutfitTransitionPlan(character, "armor", 1, (f) => f === "/chars/shifter/armor/t2")
    ).toMatchObject({
      kind: "show",
      nextIndex: 2,
      edgeFolderAbs: "/chars/shifter/armor/t2",
      transitionLabel: "flail hit",
      transitionBeatHint: "react with pain",
    });

    // No assets → skip BUT still advance (+1 is the step, played or not).
    expect(computeOutfitTransitionPlan(character, "armor", 1, () => false)).toMatchObject({
      kind: "skip", reason: "no_assets", nextIndex: 2, destLabel: "scratched",
    });

    // No declared transition into 3 → jump cut even with assets everywhere.
    expect(computeOutfitTransitionPlan(character, "armor", 2, () => true)).toMatchObject({
      kind: "skip", reason: "no_assets", nextIndex: 3,
    });

    // at_end → skip, NO advance.
    expect(computeOutfitTransitionPlan(character, "armor", 3, () => true)).toMatchObject({
      kind: "skip", reason: "at_end", nextIndex: 3,
    });

    // Not a series → skip, index untouched.
    expect(computeOutfitTransitionPlan(character, "unknown", 1, () => true)).toMatchObject({
      kind: "skip", reason: "not_series", nextIndex: 1,
    });
  });

  it("locks edge folder + random-pick semantics", () => {
    const item = character.definition.outfit!.items![0];
    expect(findTransitionInto(item, 2)?.label).toBe("flail hit");
    expect(findTransitionInto(item, 3)).toBeNull();
    expect(resolveTransitionFolder(item, 2)).toBe("armor/t2");

    const files = [
      { path: "/chars/shifter/armor/t2/a.png", filename: "a.png" },
      { path: "/chars/shifter/armor/t2/b.png", filename: "b.png" },
      { path: "/chars/shifter/armor/2/state.png", filename: "state.png" },
    ] as never[];
    expect(pickTransitionImage(files, "/chars/shifter/armor/t2", () => 0)?.filename).toBe("a.png");
    expect(pickTransitionImage(files, "/chars/shifter/armor/t2", () => 0.99)?.filename).toBe("b.png");
    expect(pickTransitionImage(files, "/chars/shifter/armor/t9", () => 0)).toBeNull();
  });
});
