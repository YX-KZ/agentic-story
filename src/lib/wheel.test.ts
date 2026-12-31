/**
 * Unit tests for the pure wheel core (Agentic Ink 1.2): validation, override
 * merge, choice-pin parsing, segment assembly, geometry, stick math.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WHEEL,
  DEFAULT_WHEEL_GEOMETRY,
  DETERMINISTIC_FILL_ORDER,
  WHEEL_POSITION_KEYS,
  applyWheelFill,
  assembleWheelSegments,
  beginWheelDrag,
  choiceSegmentsPermitted,
  clampWheelAnchor,
  hitTestWheel,
  layoutSegmentLabel,
  wheelDeadZonePx,
  wheelDragHighlight,
  mergeWheelOverrides,
  parseAxisPair,
  parseWheelPositionValue,
  parseWheelSlotTag,
  resolveWheelMap,
  segmentGeometry,
  staticHintConflicts,
  stickAngleDeg,
  stickMagnitude,
  validateWheelProperty,
  wheelTagToProperty,
  withFillPlaceholders,
  type WheelChoiceInput,
  type WheelSpec,
} from "./wheel";

describe("position values (quoted = verbatim, unquoted = hint)", () => {
  it("parses quoted values as verbatim, stripping the quotes", () => {
    expect(parseWheelPositionValue('"I\'m done talking."')).toEqual({
      text: "I'm done talking.",
      verbatim: true,
    });
  });

  it("parses unquoted values as LLM hints", () => {
    expect(parseWheelPositionValue("refuse, but leave the door open")).toEqual({
      text: "refuse, but leave the door open",
      verbatim: false,
    });
  });

  it("a lone quote character is a hint, not verbatim", () => {
    expect(parseWheelPositionValue('"').verbatim).toBe(false);
  });
});

describe("axis pairs (comma pole pair)", () => {
  it("parses exactly two comma-separated labels", () => {
    expect(parseAxisPair("Back off, Press")).toEqual(["Back off", "Press"]);
  });

  it("rejects one part, three parts, and empty poles", () => {
    expect(parseAxisPair("Press")).toBeNull();
    expect(parseAxisPair("a, b, c")).toBeNull();
    expect(parseAxisPair("a, ")).toBeNull();
  });
});

describe("validateWheelProperty", () => {
  it("accepts every documented property key", () => {
    expect(validateWheelProperty("x", "No, Yes").ok).toBe(true);
    expect(validateWheelProperty("y", "Mean, Nice").ok).toBe(true);
    for (const p of WHEEL_POSITION_KEYS) {
      expect(validateWheelProperty(p, "some hint").ok).toBe(true);
    }
    expect(validateWheelProperty("mood", "tense").ok).toBe(true);
    expect(validateWheelProperty("mode", "interrogation").ok).toBe(true);
    expect(validateWheelProperty("topics", "the alibi, the knife").ok).toBe(true);
    expect(validateWheelProperty("options", "6").ok).toBe(true);
    expect(validateWheelProperty("static", "true").ok).toBe(true);
    expect(validateWheelProperty("show_axes", "false").ok).toBe(true);
    expect(validateWheelProperty("color_code", "true").ok).toBe(true);
  });

  it("rejects bad values with reasons", () => {
    expect(validateWheelProperty("x", "only one pole").ok).toBe(false);
    expect(validateWheelProperty("options", "1").ok).toBe(false);
    expect(validateWheelProperty("options", "9").ok).toBe(false);
    expect(validateWheelProperty("options", "2.5").ok).toBe(false);
    expect(validateWheelProperty("static", "yes").ok).toBe(false);
    expect(validateWheelProperty("banana", "x").ok).toBe(false);
  });
});

describe("resolveWheelMap", () => {
  it("resolves valid presets and drops invalid properties with issues", () => {
    const { wheels, issues } = resolveWheelMap({
      interrogate: {
        x: "Back off, Press",
        y: "Hostile, Sympathetic",
        down: '"I\'m done talking."',
        up: "soften them up",
        mood: "tense",
        options: "6",
        banana: "nope",
      },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ wheel: "interrogate", property: "banana" });
    const spec = wheels.interrogate;
    expect(spec.x).toEqual(["Back off", "Press"]);
    expect(spec.positions.down).toEqual({ text: "I'm done talking.", verbatim: true });
    expect(spec.positions.up).toEqual({ text: "soften them up", verbatim: false });
    expect(spec.mood).toBe("tense");
    expect(spec.options).toBe(6);
  });

  it("flags hint positions on a static preset", () => {
    const { wheels } = resolveWheelMap({
      s: { static: "true", up: "a hint", down: '"Exact."' },
    });
    expect(staticHintConflicts(wheels.s)).toEqual(["up"]);
  });
});

describe("mergeWheelOverrides (per-beat inline tags)", () => {
  it("overrides single positions and properties without touching the base", () => {
    const base: WheelSpec = {
      x: ["No", "Yes"],
      positions: { down: { text: "Base down", verbatim: true } },
      mood: "calm",
    };
    const { spec, issues } = mergeWheelOverrides(base, {
      wheel_up: '"Exact up line."',
      wheel_mood: "tense",
      wheel_options: "4",
      speaker: "sarah", // non-wheel tag ignored
      wheel: "somename", // the apply tag itself is not an override
    });
    expect(issues).toEqual([]);
    expect(spec.positions.up).toEqual({ text: "Exact up line.", verbatim: true });
    expect(spec.positions.down).toEqual({ text: "Base down", verbatim: true });
    expect(spec.mood).toBe("tense");
    expect(spec.options).toBe(4);
    // Base untouched.
    expect(base.positions.up).toBeUndefined();
    expect(base.mood).toBe("calm");
  });

  it("reports invalid override values and keeps the base value", () => {
    const { spec, issues } = mergeWheelOverrides(DEFAULT_WHEEL, {
      wheel_options: "17",
    });
    expect(issues).toHaveLength(1);
    expect(spec.options).toBeUndefined();
  });

  it("accepts wheel_topics in array (comma-list) shape", () => {
    const { spec } = mergeWheelOverrides(DEFAULT_WHEEL, {
      wheel_topics: ["the alibi", "the knife"],
    });
    expect(spec.topics).toEqual(["the alibi", "the knife"]);
  });

  it("maps tag keys to properties (wheelTagToProperty)", () => {
    expect(wheelTagToProperty("wheel_up_left")).toBe("up_left");
    expect(wheelTagToProperty("wheel_x")).toBe("x");
    expect(wheelTagToProperty("wheel_show_axes")).toBe("show_axes");
    expect(wheelTagToProperty("wheel_slot")).toBeNull(); // choice-line pin, not an override
    expect(wheelTagToProperty("wheel_enabled")).toBeNull(); // scene switch, not an override
    expect(wheelTagToProperty("wheel")).toBeNull();
    expect(wheelTagToProperty("theme")).toBeNull();
  });
});

describe("parseWheelSlotTag (raw choice tags)", () => {
  it("parses the raw engine format with authored spacing", () => {
    expect(parseWheelSlotTag(["wheel_slot: right"]).position).toBe("right");
    expect(parseWheelSlotTag(["wheel_slot:left"]).position).toBe("left");
    expect(parseWheelSlotTag(["WHEEL_SLOT: Up"]).position).toBe("up");
  });

  it("ignores other tags and reports malformed pins", () => {
    expect(parseWheelSlotTag(["other: x"]).position).toBeNull();
    const r = parseWheelSlotTag(["wheel_slot: middle"]);
    expect(r.position).toBeNull();
    expect(r.invalid).toEqual(["wheel_slot: middle"]);
  });
});

describe("assembleWheelSegments", () => {
  const choice = (index: number, text: string, pin?: string): WheelChoiceInput => ({
    index,
    text,
    tags: pin ? [`wheel_slot: ${pin}`] : [],
  });

  it("pinned choices claim poles; authored positions fill; rest becomes LLM fill", () => {
    const spec: WheelSpec = {
      x: ["No", "Yes"],
      positions: {
        down: { text: "I'm done talking.", verbatim: true },
        up: { text: "soften them up", verbatim: false },
      },
    };
    const { segments, fillPositions, warnings } = assembleWheelSegments(
      spec,
      [choice(0, "Get in the car", "right"), choice(1, "Walk away", "left")],
      [{ id: "look", label: "Look around" }]
    );
    expect(warnings).toEqual([]);

    const byPosition = Object.fromEntries(segments.map((s) => [s.position, s]));
    expect(byPosition.right).toMatchObject({ kind: "choice", choiceIndex: 0 });
    expect(byPosition.left).toMatchObject({ kind: "choice", choiceIndex: 1 });
    expect(byPosition.down).toMatchObject({ kind: "say", source: "quoted" });
    expect(byPosition.up).toMatchObject({ kind: "say", source: "hint", pendingFill: true });
    // HUD takes the first free deterministic position.
    const hud = segments.find((s) => s.kind === "hud");
    expect(hud).toMatchObject({ hudActionId: "look" });
    // Remaining positions under the cap become fill requests.
    expect(fillPositions.length).toBe(8 - segments.length);
    expect(fillPositions).not.toContain("right");
  });

  it("pinned choice beats authored content on the same position, with a warning", () => {
    const spec: WheelSpec = {
      positions: { right: { text: "Authored.", verbatim: true } },
    };
    const { segments, warnings } = assembleWheelSegments(spec, [choice(0, "Go", "right")], []);
    expect(segments.find((s) => s.position === "right")).toMatchObject({ kind: "choice" });
    expect(warnings.some((w) => w.includes("authored position"))).toBe(true);
  });

  it("second choice pinned to the same position is auto-placed, with a warning", () => {
    const { segments, warnings } = assembleWheelSegments(
      { positions: {} },
      [choice(0, "First", "up"), choice(1, "Second", "up")],
      []
    );
    const first = segments.find((s) => s.choiceIndex === 0);
    const second = segments.find((s) => s.choiceIndex === 1);
    expect(first?.position).toBe("up");
    expect(second?.position).toBe(DETERMINISTIC_FILL_ORDER[0]);
    expect(second?.autoPlaced).toBe(true);
    expect(warnings.some((w) => w.includes("already pinned"))).toBe(true);
  });

  it("static wheels drop hints and request no fill", () => {
    const spec: WheelSpec = {
      static: true,
      positions: {
        left: { text: "Exact.", verbatim: true },
        right: { text: "a hint", verbatim: false },
      },
    };
    const { segments, fillPositions, warnings } = assembleWheelSegments(spec, [], []);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ position: "left", source: "quoted" });
    expect(fillPositions).toEqual([]);
    expect(warnings.some((w) => w.includes("static"))).toBe(true);
  });

  it("honors the options cap with the documented priority", () => {
    const spec: WheelSpec = {
      options: 2,
      positions: { up: { text: "Quoted.", verbatim: true } },
    };
    const { segments, fillPositions } = assembleWheelSegments(
      spec,
      [choice(0, "Pinned", "right"), choice(1, "Loose")],
      [{ id: "h", label: "HUD" }]
    );
    // Cap 2: pinned choice + quoted position wins; loose choice and HUD are out.
    expect(segments).toHaveLength(2);
    expect(segments.map((s) => s.position).sort()).toEqual(["right", "up"]);
    expect(fillPositions).toEqual([]);
  });
});

describe("segmentGeometry", () => {
  it("splits a left/right binary into two halves on the vertical axis", () => {
    const arcs = segmentGeometry(["left", "right"]);
    expect(arcs).toHaveLength(2);
    expect(arcs[0]).toMatchObject({ position: "right", centerDeg: 0, extentDeg: 180 });
    expect(arcs[1]).toMatchObject({ position: "left", centerDeg: 180, extentDeg: 180 });
  });

  it("gives 8 positions the classic 45° slices at their preferred angles", () => {
    const arcs = segmentGeometry([...WHEEL_POSITION_KEYS]);
    expect(arcs).toHaveLength(8);
    for (const arc of arcs) expect(arc.extentDeg).toBe(45);
    expect(arcs.find((a) => a.position === "up")).toMatchObject({ centerDeg: 90 });
    expect(arcs.find((a) => a.position === "down")).toMatchObject({ centerDeg: 270 });
  });

  it("three segments get 120° each in angular order", () => {
    const arcs = segmentGeometry(["down", "right", "left"]);
    expect(arcs.map((a) => a.position)).toEqual(["right", "left", "down"]);
    for (const arc of arcs) expect(arc.extentDeg).toBe(120);
  });
});

describe("controller stick math", () => {
  it("computes magnitude and wheel-convention angles (gamepad y is inverted)", () => {
    expect(stickMagnitude(1, 0)).toBe(1);
    expect(stickAngleDeg(1, 0)).toBe(0); // right
    expect(stickAngleDeg(0, -1)).toBe(90); // stick pushed UP = raw y -1
    expect(stickAngleDeg(-1, 0)).toBe(180); // left
    expect(stickAngleDeg(0, 1)).toBe(270); // down
  });

  it("hit-tests angles against arcs with a dead zone", () => {
    const arcs = segmentGeometry(["left", "right"]);
    expect(hitTestWheel(10, 1, arcs)).toBe("right");
    expect(hitTestWheel(170, 1, arcs)).toBe("left");
    expect(hitTestWheel(10, 0.1, arcs)).toBeNull(); // dead zone
    // Boundary angle resolves to a neighbor, never null.
    expect(hitTestWheel(90, 1, arcs)).not.toBeNull();
  });
});

describe("applyWheelFill (P5c overlay)", () => {
  const base = (): ReturnType<typeof assembleWheelSegments> =>
    assembleWheelSegments(
      {
        positions: {
          down: { text: "I'm done talking.", verbatim: true },
          up: { text: "soften them up", verbatim: false },
        },
      },
      [{ index: 0, text: "Leave", tags: [] }], // auto-placed → right
      []
    );

  it("realizes hints, invents lines, and relocates auto-placed choices", () => {
    const assembled = base();
    expect(assembled.segments.find((s) => s.position === "up")?.pendingFill).toBe(true);
    const filled = applyWheelFill(assembled, {
      fill: [
        { position: "up", text: "Hey, take a breath. I'm on your side.", sentiment: "agree" },
        { position: "down_left", text: "Not a chance.", sentiment: "disagree" },
      ],
      choices: [{ index: 0, position: "left" }],
    });
    const up = filled.segments.find((s) => s.position === "up");
    expect(up).toMatchObject({ source: "hint", sentiment: "agree" });
    expect(up?.pendingFill).toBeUndefined();
    expect(up?.text).toContain("on your side");
    expect(filled.segments.find((s) => s.position === "down_left")).toMatchObject({
      source: "llm",
      kind: "say",
    });
    // The auto-placed choice moved right → left; its old slot is NOT refilled.
    expect(filled.segments.find((s) => s.position === "left")).toMatchObject({
      kind: "choice",
      choiceIndex: 0,
    });
    expect(filled.segments.find((s) => s.position === "right")).toBeUndefined();
    expect(filled.fillPositions).toEqual([]);
  });

  it("never moves a choice onto a concrete segment and keeps quoted text intact", () => {
    const assembled = base();
    const filled = applyWheelFill(assembled, {
      fill: [{ position: "down", text: "OVERWRITE ATTEMPT" }],
      choices: [{ index: 0, position: "down" }],
    });
    const down = filled.segments.find((s) => s.position === "down");
    expect(down).toMatchObject({ kind: "say", source: "quoted", text: "I'm done talking." });
    expect(filled.segments.find((s) => s.choiceIndex === 0)?.position).toBe("right");
  });
});

describe("withFillPlaceholders (stable geometry while the fill runs)", () => {
  const base = (): ReturnType<typeof assembleWheelSegments> =>
    assembleWheelSegments(
      {
        positions: {
          down: { text: "I'm done talking.", verbatim: true },
          up: { text: "soften them up", verbatim: false },
        },
      },
      [{ index: 0, text: "Leave", tags: [] }],
      []
    );

  it("renders every declared fill slot as an unselectable generating placeholder", () => {
    const assembled = base();
    expect(assembled.fillPositions.length).toBeGreaterThan(0);
    const held = withFillPlaceholders(assembled);
    // Geometry is final: concrete + hint + every fill slot, all present now.
    expect(held.segments.length).toBe(assembled.segments.length + assembled.fillPositions.length);
    for (const position of assembled.fillPositions) {
      expect(held.segments.find((s) => s.position === position)).toMatchObject({
        kind: "say",
        source: "llm",
        text: "",
        pendingFill: true,
      });
    }
    // Applying the fill to the ORIGINAL assembly yields the same positions
    // the placeholders held open (populate-in-place, no re-slice).
    const filled = applyWheelFill(assembled, {
      fill: assembled.fillPositions.map((position) => ({ position, text: "line" })),
      choices: [],
    });
    expect(filled.segments.map((s) => s.position).sort()).toEqual(
      held.segments.map((s) => s.position).sort()
    );
  });

  it("is a no-op for static/fully-claimed wheels and never mutates its input", () => {
    const assembled = base();
    const before = JSON.stringify(assembled);
    const held = withFillPlaceholders(assembled);
    expect(JSON.stringify(assembled)).toBe(before);
    expect(held).not.toBe(assembled);
    const none = { ...assembled, fillPositions: [] };
    expect(withFillPlaceholders(none)).toBe(none);
  });
});

describe("choiceSegmentsPermitted", () => {
  it("mirrors the choice-button show_choices gate", () => {
    // always → visible from turn 1
    expect(choiceSegmentsPermitted("always", false, false)).toBe(true);
    // after_max → hidden until the exchange count unlocks the decision
    expect(choiceSegmentsPermitted("after_max", false, false)).toBe(false);
    expect(choiceSegmentsPermitted("after_max", true, false)).toBe(true);
    // never → never in the wheel either
    expect(choiceSegmentsPermitted("never", false, false)).toBe(false);
    expect(choiceSegmentsPermitted("never", true, false)).toBe(false);
    // pure-choice scenes auto-show, matching the buttons
    expect(choiceSegmentsPermitted("after_max", false, true)).toBe(true);
  });

  it("gated-off choices leave their positions to the LLM fill", () => {
    // The component passes [] when the gate is closed — the pinned slot
    // becomes a fill request instead of a choice segment.
    const assembled = assembleWheelSegments(DEFAULT_WHEEL, [], []);
    expect(assembled.segments.some((s) => s.kind === "choice")).toBe(false);
    expect(assembled.fillPositions.length).toBeGreaterThan(0);
  });
});

describe("layoutSegmentLabel", () => {
  /** An 8-segment wheel's arc for one position — the tightest common case. */
  const arc8 = (position: (typeof WHEEL_POSITION_KEYS)[number]) =>
    segmentGeometry([...WHEEL_POSITION_KEYS]).find((a) => a.position === position)!;

  it("keeps short text on one line at the largest tier", () => {
    const l = layoutSegmentLabel("Yes", arc8("right"));
    expect(l.lines).toEqual(["Yes"]);
    expect(l.fontSize).toBe(DEFAULT_WHEEL_GEOMETRY.baseFontSize);
    expect(l.truncated).toBe(false);
  });

  it("wraps a realistic option instead of truncating it", () => {
    const l = layoutSegmentLabel("Take your time. I'm listening.", arc8("right"));
    expect(l.lines.length).toBeGreaterThan(1);
    expect(l.lines.length).toBeLessThanOrEqual(DEFAULT_WHEEL_GEOMETRY.maxLines);
    expect(l.truncated).toBe(false);
    // The whole phrase survives — this is the regression the 16-char
    // shortLabel() truncation used to cause.
    expect(l.lines.join(" ")).toBe("Take your time. I'm listening.");
  });

  it("ellipsizes only once maxLines at minFontSize is exhausted", () => {
    // Forced with an explicit geometry rather than leaning on the shipped
    // defaults: those are hardware-tuned and generous enough (4 lines down to
    // a 2-unit floor) that almost nothing truncates, which would make this
    // assert nothing at all.
    const tight = { ...DEFAULT_WHEEL_GEOMETRY, maxLines: 1, minFontSize: 6 };
    const long =
      "I have been thinking about this for a very long time and I am not sure";
    const l = layoutSegmentLabel(long, arc8("up_right"), tight);
    expect(l.truncated).toBe(true);
    expect(l.lines).toHaveLength(tight.maxLines);
    expect(l.fontSize).toBe(tight.minFontSize);
    expect(l.lines[l.lines.length - 1].endsWith("…")).toBe(true);
  });

  it("gives wide wedges bigger type than narrow ones", () => {
    const [halfArc] = segmentGeometry(["right", "left"]); // 180° halves
    expect(halfArc.extentDeg).toBe(180);
    // A binary wheel's short labels are the clearest case: same text, same
    // ring, and the 180° wedge gets the full wideWedgeBoost.
    const wide = layoutSegmentLabel("Yes", halfArc);
    const narrow = layoutSegmentLabel("Yes", arc8("right"));
    expect(wide.fontSize).toBeGreaterThan(narrow.fontSize);
    expect(wide.fontSize).toBeCloseTo(
      DEFAULT_WHEEL_GEOMETRY.baseFontSize * DEFAULT_WHEEL_GEOMETRY.wideWedgeBoost,
      5
    );
  });

  it("fits a long line in a wide wedge that a narrow one has to shrink for", () => {
    const text = "Take your time. I'm listening.";
    const [halfArc] = segmentGeometry(["right", "left"]);
    const wide = layoutSegmentLabel(text, halfArc);
    const narrow = layoutSegmentLabel(text, arc8("right"));
    expect(wide.truncated).toBe(false);
    expect(narrow.truncated).toBe(false);
    // The wide wedge never has to go smaller than the narrow one to fit.
    expect(wide.fontSize).toBeGreaterThanOrEqual(narrow.fontSize);
  });

  it("hard-splits a word longer than the line budget rather than overflowing", () => {
    const l = layoutSegmentLabel("Supercalifragilisticexpialidocious", arc8("up"));
    expect(l.lines.length).toBeGreaterThan(1);
    // No line may exceed what its own tier's budget allows.
    const budget = Math.ceil(
      (2 * DEFAULT_WHEEL_GEOMETRY.outerR) / (l.fontSize * DEFAULT_WHEEL_GEOMETRY.charAspect)
    );
    for (const line of l.lines) expect(line.length).toBeLessThanOrEqual(budget);
  });

  it("returns no lines for empty text", () => {
    expect(layoutSegmentLabel("", arc8("down")).lines).toEqual([]);
    expect(layoutSegmentLabel("   ", arc8("down")).lines).toEqual([]);
  });

  it("centres the block vertically — firstDy rises as lines are added", () => {
    const one = layoutSegmentLabel("Yes", arc8("right"));
    const many = layoutSegmentLabel("Take your time. I'm listening.", arc8("right"));
    expect(one.lines).toHaveLength(1);
    expect(many.lines.length).toBeGreaterThan(one.lines.length);
    // More lines ⇒ the first baseline starts further above centre.
    expect(many.firstDy).toBeLessThan(one.firstDy);
  });

  it("is resolution-independent — user units mean the same wrap at every size", () => {
    // This is the property that makes the layout unit-testable at all: nothing
    // in the maths knows the rendered pixel size, so a 340px wheel and a 4K TV
    // wrap identically and only the CSS scale differs.
    const text = "Take your time. I'm listening.";
    const a = layoutSegmentLabel(text, arc8("up_left"));
    const b = layoutSegmentLabel(text, arc8("up_left"), { ...DEFAULT_WHEEL_GEOMETRY });
    expect(b.lines).toEqual(a.lines);
    expect(b.fontSize).toBe(a.fontSize);
  });

  it("honours geometry overrides (the /wheel-tester sliders)", () => {
    const text = "Take your time. I'm listening.";
    const base = layoutSegmentLabel(text, arc8("right"));
    expect(base.lines.length).toBeGreaterThan(1);

    // One line allowed, and no room to shrink into — must ellipsize.
    const tight = layoutSegmentLabel(text, arc8("right"), {
      ...DEFAULT_WHEEL_GEOMETRY,
      maxLines: 1,
      minFontSize: 6,
    });
    expect(tight.lines).toHaveLength(1);
    expect(tight.truncated).toBe(true);

    // Bigger type in the same wedge ⇒ fewer characters per line ⇒ more lines.
    const big = layoutSegmentLabel(text, arc8("right"), {
      ...DEFAULT_WHEEL_GEOMETRY,
      baseFontSize: 12,
    });
    expect(big.fontSize).toBeGreaterThan(base.fontSize);
  });

  it("places labels on the segment center angle, pushing tangential wedges out", () => {
    const right = layoutSegmentLabel("Yes", arc8("right"));
    const up = layoutSegmentLabel("Yes", arc8("up"));
    // right: on the +x axis, mid-ring. up: on the -y axis (SVG y-down), pushed
    // outward where its chord is wider.
    expect(right.y).toBeCloseTo(0, 5);
    expect(right.x).toBeGreaterThan(DEFAULT_WHEEL_GEOMETRY.innerR);
    expect(up.x).toBeCloseTo(0, 5);
    expect(up.y).toBeLessThan(0);
    expect(Math.abs(up.y)).toBeGreaterThan(right.x);
  });

  it("keeps every label inside the ring", () => {
    for (const position of WHEEL_POSITION_KEYS) {
      const l = layoutSegmentLabel("Take your time", arc8(position));
      const r = Math.hypot(l.x, l.y);
      const blockHalf = (l.lines.length * l.lineHeight) / 2;
      expect(r - blockHalf).toBeGreaterThanOrEqual(DEFAULT_WHEEL_GEOMETRY.innerR - 1);
      expect(r + blockHalf).toBeLessThanOrEqual(DEFAULT_WHEEL_GEOMETRY.outerR + 1);
    }
  });

  it("clamps the outward push so a TALL block can't hang past the rim", () => {
    // Regression: tangential wedges push their label outward toward the wider
    // chord, but the push was applied before the line count was known — so a
    // 3-line block at `up` sat centred at r≈79.6 and overflowed outerR (92).
    // Every wedge, every segment count, real multi-line text.
    // Swept across the whole slider range of the push, so the clamp is proven
    // rather than the defaults merely happening to land inside the rim.
    for (const labelRadiusBias of [0, 0.27, 0.45, 0.6]) {
      const geom = { ...DEFAULT_WHEEL_GEOMETRY, labelRadiusBias };
      for (const n of [2, 3, 4, 5, 6, 7, 8]) {
        const arcs = segmentGeometry([...WHEEL_POSITION_KEYS].slice(0, n));
        for (const arc of arcs) {
          const l = layoutSegmentLabel("Take your time. I'm listening.", arc, geom);
          const r = Math.hypot(l.x, l.y);
          const blockHalf = (l.lines.length * l.lineHeight) / 2;
          const label = `bias ${labelRadiusBias}, ${n} segments @ ${arc.position}`;
          expect(r + blockHalf, `${label} overflows the rim`).toBeLessThanOrEqual(
            geom.outerR + 0.5
          );
          expect(r - blockHalf, `${label} overlaps the hub`).toBeGreaterThanOrEqual(
            geom.innerR - 0.5
          );
        }
      }
    }
  });

  it("keeps a label ANGULARLY inside its own wedge", () => {
    // What "the slices don't line up" looks like: text crossing a wedge
    // boundary reads as belonging to the neighbouring slice. The constraint is
    // ANGULAR, and it's checked at the text box's CORNERS — the extreme points.
    //
    // Deliberately not a radial/chord check. A `right` wedge's text runs ALONG
    // the radius, so the ring thickness is its width budget and the chord at
    // the label radius says nothing about it; an earlier version of this test
    // compared the two and failed honest layouts.
    for (const n of [2, 3, 4, 5, 6, 7, 8]) {
      const arcs = segmentGeometry([...WHEEL_POSITION_KEYS].slice(0, n));
      for (const arc of arcs) {
        const l = layoutSegmentLabel("Take your time. I'm listening.", arc);
        const widest = Math.max(0, ...l.lines.map((s) => s.length));
        const halfW = (widest * l.fontSize * DEFAULT_WHEEL_GEOMETRY.charAspect) / 2;
        const halfH = (l.lines.length * l.lineHeight) / 2;
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            const px = l.x + sx * halfW;
            const py = l.y + sy * halfH;
            const deg = ((Math.atan2(-py, px) * 180) / Math.PI + 360) % 360;
            let delta = Math.abs(deg - arc.centerDeg);
            if (delta > 180) delta = 360 - delta;
            expect(
              delta,
              `${n} segments @ ${arc.position}: a label corner crosses into the next slice`
            ).toBeLessThanOrEqual(arc.extentDeg / 2 + 1);
          }
        }
      }
    }
  });
});

describe("wheelDeadZonePx / beginWheelDrag / wheelDragHighlight", () => {
  const arcs = segmentGeometry([...WHEEL_POSITION_KEYS]);
  const bounds = { width: 1000, height: 800 };

  /** Derived from the shipped hub, not restated — these are tuned values. */
  const hubFraction = DEFAULT_WHEEL_GEOMETRY.innerR / 200;

  it("scales the dead zone with the rendered wheel, with a floor", () => {
    // Tracks the DRAWN hub rather than a fixed pixel count.
    expect(wheelDeadZonePx(1000)).toBeCloseTo(1000 * hubFraction, 5);
    expect(wheelDeadZonePx(400)).toBeCloseTo(400 * hubFraction, 5);
    expect(wheelDeadZonePx(1000)).toBeGreaterThan(wheelDeadZonePx(400));
    // Floored so a tiny/collapsed wheel still has a usable cancel target.
    expect(wheelDeadZonePx(50)).toBe(24);
  });

  it("clamps the anchor and remembers the raw start point", () => {
    const drag = beginWheelDrag({ x: 5, y: 5 }, 300, bounds);
    expect(drag.start).toEqual({ x: 5, y: 5 });
    expect(drag.anchor).toEqual({ x: 158, y: 158 });
    expect(drag.deadZonePx).toBeCloseTo(300 * hubFraction, 5);
  });

  it("gate 1: a finger that hasn't MOVED never highlights, even off-center", () => {
    // The corner-press case: the wheel is clamped away from the finger, so the
    // finger is already far from the visual center — but the player hasn't
    // aimed at anything yet.
    const drag = beginWheelDrag({ x: 5, y: 5 }, 300, bounds);
    expect(drag.anchor).not.toEqual(drag.start);
    expect(wheelDragHighlight(drag, { x: 5, y: 5 }, arcs)).toBeNull();
    expect(wheelDragHighlight(drag, { x: 15, y: 10 }, arcs)).toBeNull();
  });

  it("gate 2: aim is measured from the CLAMPED center, not the raw touch", () => {
    const drag = beginWheelDrag({ x: 5, y: 5 }, 300, bounds);
    // On the ring, right of the VISUAL centre (158,158) — not of the raw touch.
    const onRing = (drag.deadZonePx + drag.outerPx) / 2;
    expect(wheelDragHighlight(drag, { x: 158 + onRing, y: 158 }, arcs)).toBe("right");
    expect(wheelDragHighlight(drag, { x: 158, y: 158 - onRing }, arcs)).toBe("up");
  });

  it("releasing back near the visual center cancels", () => {
    const drag = beginWheelDrag({ x: 500, y: 400 }, 300, bounds);
    expect(drag.anchor).toEqual({ x: 500, y: 400 }); // centred, no clamp needed
    const onRing = (drag.deadZonePx + drag.outerPx) / 2;
    expect(wheelDragHighlight(drag, { x: 500 + onRing, y: 400 }, arcs)).toBe("right");
    expect(wheelDragHighlight(drag, { x: 510, y: 405 }, arcs)).toBeNull();
  });

  it("blank space BEYOND the rim is no selection either", () => {
    // The hub is not the only way to back out. On a full-width wheel the rim
    // is a real edge, so a finger dragged off the wheel is pointing at
    // background — releasing there cancels rather than picking whatever
    // direction it happens to lie in.
    const drag = beginWheelDrag({ x: 500, y: 400 }, 300, bounds);
    const justInside = drag.outerPx - 2;
    const justOutside = drag.outerPx + 2;
    expect(wheelDragHighlight(drag, { x: 500 + justInside, y: 400 }, arcs)).toBe("right");
    expect(wheelDragHighlight(drag, { x: 500 + justOutside, y: 400 }, arcs)).toBeNull();
    expect(wheelDragHighlight(drag, { x: 500 + drag.outerPx * 4, y: 400 }, arcs)).toBeNull();
  });

  it("the rim scales with the rendered wheel", () => {
    const small = beginWheelDrag({ x: 500, y: 400 }, 200, bounds);
    const big = beginWheelDrag({ x: 500, y: 400 }, 800, bounds);
    expect(big.outerPx).toBeGreaterThan(small.outerPx);
    // Mid-ring on the big wheel — which is past the small wheel's rim entirely.
    const dist = (big.deadZonePx + big.outerPx) / 2;
    expect(dist).toBeGreaterThan(small.outerPx);
    const p = { x: 500 + dist, y: 400 };
    expect(wheelDragHighlight(small, p, arcs)).toBeNull();
    expect(wheelDragHighlight(big, p, arcs)).toBe("right");
  });

  it("a bigger wheel widens the dead zone the drag gates use", () => {
    const small = beginWheelDrag({ x: 500, y: 400 }, 200, bounds);
    const big = beginWheelDrag({ x: 500, y: 400 }, 800, bounds);
    const p = { x: 560, y: 400 }; // 60px out
    // 60px clears a 200px wheel's hub (38px) but not an 800px wheel's (152px).
    expect(wheelDragHighlight(small, p, arcs)).toBe("right");
    expect(wheelDragHighlight(big, p, arcs)).toBeNull();
  });
});

describe("clampWheelAnchor", () => {
  const bounds = { width: 1000, height: 800 };

  it("leaves a centred long-press alone", () => {
    expect(clampWheelAnchor({ x: 500, y: 400 }, 300, bounds)).toEqual({ x: 500, y: 400 });
  });

  it("pulls every edge in by exactly half the wheel plus the margin", () => {
    expect(clampWheelAnchor({ x: 0, y: 0 }, 300, bounds, 8)).toEqual({ x: 158, y: 158 });
    expect(clampWheelAnchor({ x: 1000, y: 800 }, 300, bounds, 8)).toEqual({ x: 842, y: 642 });
  });

  it("centres rather than inverting when the wheel is larger than the bound", () => {
    // 900px wheel in an 800px-tall player: no valid range, so centre on y.
    const p = clampWheelAnchor({ x: 20, y: 20 }, 900, bounds);
    expect(p.y).toBe(400);
    expect(p.x).toBe(458);
  });
});
