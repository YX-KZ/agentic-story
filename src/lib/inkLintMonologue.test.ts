// Lint rules for planned monologues (Agentic Ink 1.8) — see
// checkMonologuePlanUsage in inkLint.ts.
import { describe, expect, it } from "vitest";
import { lintInkSource, type LintFinding } from "./inkLint";

const rules = (findings: LintFinding[]) => findings.map((f) => f.rule);

const CLEAN = [
  'VAR _agentic_ink_schema = "2.0"',
  "=== confrontation ===",
  "# speaker: mara",
  "# type: monologue",
  "# max_statements: 10",
  "# words: 10",
  "# gap: 3 locked",
  "# max_interrupts: 2",
  "# goal: the player says the password",
  "# on_goal: -> released",
  "# input_var: outburst",
  "# on_interrupt: decide",
  "# option: plea, begs for mercy -> spared",
  "# option: insult, mocks the speaker -> death",
  "# beat: Confront the player.",
  "# mark: Introduce yourself",
  "# mark: How she died [statements: 3]",
  "# mark: Blame the player [words: 5, hold: 6]",
  '# mark: "I blame you." [hold: 4]',
  "...",
  "-> released",
  "=== released ===",
  "Done.",
  "-> END",
  "=== spared ===",
  "-> END",
  "=== death ===",
  "-> END",
];

describe("lintInkSource — planned monologues", () => {
  it("accepts the full authoring shape (including # option: owned by on_interrupt: decide)", () => {
    expect(lintInkSource(CLEAN.join("\n"))).toEqual([]);
  });

  it("flags # mark: outside a monologue knot", () => {
    const src = ["=== chat ===", "# speaker: mara", "# beat: Hi.", "# mark: Introduce yourself", "-> END"].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["mark-without-monologue"]);
    expect(findings[0].line).toBe(4);
  });

  it("flags an override block that does not parse", () => {
    const src = ["=== m ===", "# type: monologue", "# mark: Blame them [wrods: 5]", "-> END"].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["mark-bracket-syntax"]);
    expect(findings[0].message).toContain("unknown key");
  });

  it("flags an outline that cannot fit # max_statements:", () => {
    const src = [
      "=== m ===",
      "# type: monologue",
      "# max_statements: 3",
      "# mark: A [statements: 2]",
      '# mark: "B"',
      "# mark: C",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["monologue-plan-overflow"]);
    expect(findings[0].message).toContain("at least 4");
  });

  it("flags a bad # gap: value", () => {
    const src = ["=== m ===", "# type: monologue", "# gap: 3s", "# mark: A", "-> END"].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["bad-gap-value"]);
    const ok = ["=== m ===", "# type: monologue", "# gap: 2.5", "# mark: A", "-> END"].join("\n");
    expect(lintInkSource(ok)).toEqual([]);
  });

  it("flags # on_goal: without # goal:", () => {
    const src = ["=== m ===", "# type: monologue", "# max_interrupts: 1", "# on_goal: -> out", "# mark: A", "-> END", "=== out ===", "-> END"].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["on-goal-without-goal"]);
  });

  it("flags exit diverts to undeclared knots (on_goal and on_interrupt), accepts stitch paths", () => {
    const src = [
      "=== m ===",
      "# type: monologue",
      "# max_interrupts: 1",
      "# goal: x",
      "# on_goal: -> nowhere",
      "# on_interrupt: -> also_nowhere",
      "# mark: A",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["monologue-divert-unknown-knot", "monologue-divert-unknown-knot"]);
    expect(findings.map((f) => f.tag)).toEqual(["on_goal", "on_interrupt"]);

    const ok = [
      "=== m ===",
      "# type: monologue",
      "# max_interrupts: 1",
      "# on_interrupt: -> scene.part",
      "# mark: A",
      "-> END",
      "=== scene ===",
      "= part",
      "-> END",
    ].join("\n");
    expect(lintInkSource(ok)).toEqual([]);
  });

  it("flags an interrupt handler with no budget, and decide with no options", () => {
    const noBudget = ["=== m ===", "# type: monologue", '# on_interrupt: "Not now."', "# mark: A", "-> END"].join("\n");
    expect(rules(lintInkSource(noBudget))).toEqual(["interrupt-handler-without-budget"]);

    const zero = ["=== m ===", "# type: monologue", "# max_interrupts: 0", "# on_interrupt: Answer briefly.", "# mark: A", "-> END"].join("\n");
    expect(rules(lintInkSource(zero))).toEqual(["interrupt-handler-without-budget"]);

    const noOptions = ["=== m ===", "# type: monologue", "# max_interrupts: 1", "# on_interrupt: decide", "# mark: A", "-> END"].join("\n");
    expect(rules(lintInkSource(noOptions))).toEqual(["interrupt-decide-without-options"]);
  });

  it("still flags orphan # option: lines when neither # decide: nor on_interrupt: decide owns them", () => {
    const src = ["=== m ===", "# type: monologue", "# max_interrupts: 1", "# on_interrupt: -> out", "# option: a, b -> out", "# mark: A", "-> END", "=== out ===", "-> END"].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["decide-without-options"]);
  });

  it("treats two monologue stitches in one knot as two outlines (sticky settings carry across)", () => {
    const src = [
      "=== letters ===",
      "# type: monologue",
      "# max_statements: 6",
      "= letter_a",
      "# speaker: a",
      "# mark: Open [statements: 2]",
      "# mark: Middle [statements: 3]",
      "# mark: Close",
      "...",
      "-> END",
      "= letter_b",
      "# speaker: b",
      "# mark: Open [statements: 2]",
      "# mark: Middle [statements: 3]",
      "# mark: Close",
      "...",
      "-> END",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);

    // A stitch that overflows on its own still warns.
    const over = src.replace("# mark: Close\n...\n-> END\n= letter_b", "# mark: Close\n# mark: Extra\n...\n-> END\n= letter_b");
    expect(rules(lintInkSource(over))).toEqual(["monologue-plan-overflow"]);
  });

  it("validates the generic number grammars of the new sticky tags", () => {
    const src = ["=== m ===", "# type: monologue", "# words: ten", "# max_interrupts: -1", "# max_statements: 31", "# mark: A", "-> END"].join("\n");
    const found = rules(lintInkSource(src));
    expect(found.filter((r) => r === "bad-number")).toHaveLength(3);
  });
});
