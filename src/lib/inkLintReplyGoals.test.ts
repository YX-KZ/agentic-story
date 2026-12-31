// Lint rules for conversation goals (Agentic Ink 1.15) — see checkReplyGoals
// in inkLint.ts.
import { describe, expect, it } from "vitest";
import { lintInkSource, type LintFinding } from "./inkLint";

const rules = (findings: LintFinding[]) => findings.map((f) => f.rule);

const CLEAN = [
  'VAR _agentic_ink_schema = "2.0"',
  "=== counter ===",
  "-> chat",
  "= chat",
  "# speaker: vendor",
  "# type: conversation",
  "# max_exchanges: 5",
  "# after_exchanges: 5 -> closing",
  "# on_reply: decide",
  "# option: buy, says they want to buy something -> shop",
  "# option: praise, says something nice about the store -> praised",
  "# beat: Make small talk.",
  "+ [I want to buy something] -> shop",
  "= praised",
  "{ praised > 1: -> chat }",
  "# stat: vendor, standing, +5",
  "# speaker: vendor",
  "# max_exchanges: 0",
  "# beat: Show a little pride.",
  "-> chat",
  "= closing",
  "# speaker: vendor",
  "# max_exchanges: 0",
  "# beat: Ask if they are going to buy something.",
  "+ [I want to buy something] -> shop",
  "=== shop ===",
  "Rung up.",
  "-> END",
].join("\n");

describe("lint: conversation goals (# on_reply: decide)", () => {
  it("the authoring shape is clean", () => {
    expect(lintInkSource(CLEAN)).toEqual([]);
  });

  it("# on_reply: decide owns its # option: lines (no orphan finding)", () => {
    expect(rules(lintInkSource(CLEAN))).not.toContain("decide-without-options");
  });

  it("reply-decide-without-options: nothing to listen for", () => {
    const src = CLEAN.split("\n").filter((l) => !l.startsWith("# option:")).join("\n");
    expect(rules(lintInkSource(src))).toEqual(["reply-decide-without-options"]);
  });

  it("the options must ride the same beat, not a sibling stitch", () => {
    const src = [
      "=== counter ===",
      "-> chat",
      "= chat",
      "# speaker: vendor",
      "# max_exchanges: 5",
      "# on_reply: decide",
      "# beat: Make small talk.",
      "+ [Leave] -> END",
      "= elsewhere",
      "# decide: x",
      "# option: a, something -> chat",
      "-> chat",
    ].join("\n");
    expect(rules(lintInkSource(src))).toContain("reply-decide-without-options");
  });

  it("reply-goal-unknown-target: a goal that names no knot or stitch", () => {
    const src = CLEAN.replace("-> praised", "-> praized");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["reply-goal-unknown-target"]);
    expect(findings[0].message).toContain("praized");
  });

  it("knot.stitch targets resolve", () => {
    const src = CLEAN.replace("store -> praised", "store -> counter.praised");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("an option with no divert is the open-conversation lane, not a finding", () => {
    const src = CLEAN.replace(
      "# beat: Make small talk.",
      "# option: chat, anything else\n# beat: Make small talk.",
    );
    expect(lintInkSource(src)).toEqual([]);
  });

  it("reply-decide-without-conversation: a speak-once beat never hears a line", () => {
    const src = [
      "=== counter ===",
      "# speaker: vendor",
      "# max_exchanges: 0",
      "# on_reply: decide",
      "# option: buy, wants to buy -> shop",
      "# beat: Say hello.",
      "+ [Buy] -> shop",
      "=== shop ===",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["reply-decide-without-conversation"]);
  });

  it("reply-decide-without-conversation: a monologue takes # on_interrupt: decide instead", () => {
    const src = [
      "=== speech ===",
      "# speaker: vendor",
      "# type: monologue",
      "# on_reply: decide",
      "# option: buy, wants to buy -> shop",
      "# mark: Tell the story.",
      "...",
      "-> shop",
      "=== shop ===",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toContain("reply-decide-without-conversation");
    expect(findings.find((f) => f.rule === "reply-decide-without-conversation")!.message).toContain("on_interrupt");
  });

  it("an unknown # on_reply: value is a bad enum value", () => {
    const src = CLEAN.replace("# on_reply: decide", "# on_reply: route");
    expect(rules(lintInkSource(src))).toContain("bad-enum-value");
  });
});
