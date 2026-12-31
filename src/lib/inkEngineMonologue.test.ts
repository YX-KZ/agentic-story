// Engine-side parsing for planned monologues (Agentic Ink 1.8): the # mark:
// accumulator, the sticky pacing settings, the per-beat exit lanes and the
// marks-only generation point.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DIALOGUE_SETTINGS,
  extractGenerationInfo,
  parseDialogueBeat,
  parseDialogueSettings,
  parseTags,
} from "./inkEngine";

describe("parseTags — # mark: accumulator", () => {
  it("accumulates marks in document order and keeps the last in `mark`", () => {
    const tags = parseTags(["mark: A", "mark: B [words: 5]", 'mark: "C"']);
    expect(tags._marks).toEqual(["A", "B [words: 5]", '"C"']);
    expect(tags.mark).toBe('"C"');
  });
});

describe("parseDialogueSettings — monologue pacing", () => {
  it("parses words, gap, max_interrupts and marks an explicit count", () => {
    const s = parseDialogueSettings(
      { type: "monologue", max_statements: "8", words: "10", gap: "3 locked", max_interrupts: "2" },
      DEFAULT_DIALOGUE_SETTINGS
    );
    expect(s.type).toBe("monologue");
    expect(s.maxStatements).toBe(8);
    expect(s.maxStatementsExplicit).toBe(true);
    expect(s.words).toBe(10);
    expect(s.gap).toEqual({ seconds: 3, locked: true });
    expect(s.maxInterrupts).toBe(2);
  });

  it("defaults: 5 statements for a monologue, no explicit flag, no interrupts/words/gap", () => {
    const s = parseDialogueSettings({ type: "monologue" }, DEFAULT_DIALOGUE_SETTINGS);
    expect(s.maxStatements).toBe(5);
    expect(s.maxStatementsExplicit).toBeUndefined();
    expect(s.maxInterrupts).toBeUndefined();
    expect(s.words).toBeUndefined();
    expect(s.gap).toBeUndefined();
  });

  it("clamps max_statements to 30 and ignores junk", () => {
    expect(parseDialogueSettings({ max_statements: "99" }, DEFAULT_DIALOGUE_SETTINGS).maxStatements).toBe(30);
    const junk = parseDialogueSettings({ words: "ten", gap: "3s", max_interrupts: "-2" }, DEFAULT_DIALOGUE_SETTINGS);
    expect(junk.words).toBeUndefined();
    expect(junk.gap).toBeUndefined();
    expect(junk.maxInterrupts).toBeUndefined();
    expect(parseDialogueSettings({ max_interrupts: "0" }, DEFAULT_DIALOGUE_SETTINGS).maxInterrupts).toBe(0);
  });
});

describe("parseDialogueBeat — monologue exit lanes", () => {
  it("parses marks, input_var, on_goal, on_interrupt and raw options", () => {
    const beat = parseDialogueBeat(
      parseTags([
        "beat: Confront them.",
        "goal: say the password",
        "input_var: outburst",
        "on_goal: -> released",
        "on_interrupt: decide",
        "option: plea, begs -> spared",
        "option: insult, mocks -> death",
        "mark: Introduce yourself",
        'mark: "I blame you." [hold: 4]',
      ])
    );
    expect(beat.beat).toBe("Confront them.");
    expect(beat.goal).toBe("say the password");
    expect(beat.inputVar).toBe("outburst");
    expect(beat.onGoal).toBe("released");
    expect(beat.onInterrupt).toEqual({ kind: "decide" });
    expect(beat.options).toEqual(["plea, begs -> spared", "insult, mocks -> death"]);
    expect(beat.marks).toEqual([
      { text: "Introduce yourself", verbatim: false },
      { text: "I blame you.", verbatim: true, hold: 4 },
    ]);
  });

  it("classifies the other on_interrupt shapes and ignores a malformed on_goal", () => {
    expect(parseDialogueBeat(parseTags(["on_interrupt: -> death"])).onInterrupt).toEqual({ kind: "divert", knot: "death" });
    expect(parseDialogueBeat(parseTags(['on_interrupt: "Not now."'])).onInterrupt).toEqual({ kind: "quote", text: "Not now." });
    expect(parseDialogueBeat(parseTags(["on_interrupt: Answer briefly."])).onInterrupt).toEqual({ kind: "direction", text: "Answer briefly." });
    expect(parseDialogueBeat(parseTags(["on_goal: released"])).onGoal).toBeUndefined();
  });
});

describe("extractGenerationInfo — marks-only monologue", () => {
  it("is a generation point with marks and no beat", () => {
    const info = extractGenerationInfo(parseTags(["speaker: mara", "type: monologue", "mark: A", "mark: B"]));
    expect(info).toEqual({ speaker: "mara", beat: "", goal: undefined, type: "monologue", maxStatements: undefined, marks: ["A", "B"] });
  });

  it("still returns null for a tag set with neither beat nor marks", () => {
    expect(extractGenerationInfo(parseTags(["speaker: mara", "type: monologue"]))).toBeNull();
  });
});
