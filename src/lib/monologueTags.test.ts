import { describe, expect, it } from "vitest";
import { classifyOnInterrupt, GAP_PRESETS, parseGapTag, parseMarkTag } from "./monologueTags";
import { TIMER_DURATION_PRESETS } from "./inkTagRegistry";

describe("parseMarkTag", () => {
  it("returns a plain direction unchanged", () => {
    expect(parseMarkTag("Introduce yourself")).toEqual({ text: "Introduce yourself", verbatim: false });
  });

  it("peels a trailing override block with every known key", () => {
    expect(parseMarkTag("Blame the player for her death [words: 5, hold: 6]")).toEqual({
      text: "Blame the player for her death",
      verbatim: false,
      words: 5,
      hold: 6,
    });
    expect(parseMarkTag("How she died [statements: 3]")).toMatchObject({ text: "How she died", statements: 3 });
    expect(parseMarkTag("Pause here [hold: 2.5]")).toMatchObject({ hold: 2.5 });
  });

  it("treats a double-quoted value as verbatim (straight or curly quotes), with or without overrides", () => {
    expect(parseMarkTag('"I blame you for the death of my sister." [hold: 4]')).toEqual({
      text: "I blame you for the death of my sister.",
      verbatim: true,
      hold: 4,
    });
    expect(parseMarkTag("“Not now.”")).toEqual({ text: "Not now.", verbatim: true });
  });

  it("leaves non-override brackets in the text and reports why", () => {
    const unknown = parseMarkTag("Say the name [[Lena]]");
    expect(unknown.text).toBe("Say the name [[Lena]]");
    expect(unknown.bracketError).toBeUndefined();

    const typo = parseMarkTag("Blame them [wrods: 5]");
    expect(typo.text).toBe("Blame them [wrods: 5]");
    expect(typo.bracketError).toContain("unknown key");

    const bad = parseMarkTag("Blame them [words: five]");
    expect(bad.text).toBe("Blame them [words: five]");
    expect(bad.bracketError).toContain("whole number");

    const suffix = parseMarkTag("Blame them [hold: 3s]");
    expect(suffix.bracketError).toContain("plain number");
  });

  it("ignores a quote that is not the whole value", () => {
    const m = parseMarkTag('Say "hello" warmly');
    expect(m.verbatim).toBe(false);
    expect(m.text).toBe('Say "hello" warmly');
  });
});

describe("parseGapTag", () => {
  it("accepts seconds, decimals and the locked flag", () => {
    expect(parseGapTag("3")).toEqual({ seconds: 3, locked: false });
    expect(parseGapTag("2.5 locked")).toEqual({ seconds: 2.5, locked: true });
    expect(parseGapTag("1 LOCKED")).toEqual({ seconds: 1, locked: true });
  });

  it("accepts a duration preset (case-insensitive), with or without locked", () => {
    expect(parseGapTag("very_short")).toEqual({ preset: "very_short", locked: false });
    expect(parseGapTag("Short locked")).toEqual({ preset: "short", locked: true });
    // There is no zero preset — leave the gap out for tap-to-continue.
    expect(parseGapTag("instant")).toBeNull();
    expect(parseGapTag("soon")).toBeNull();
  });

  it("knows exactly the timer duration presets", () => {
    expect([...GAP_PRESETS]).toEqual([...TIMER_DURATION_PRESETS]);
  });

  it("rejects suffixes and junk", () => {
    expect(parseGapTag("3s")).toBeNull();
    expect(parseGapTag("500ms")).toBeNull();
    expect(parseGapTag("locked")).toBeNull();
    expect(parseGapTag("")).toBeNull();
  });
});

describe("classifyOnInterrupt", () => {
  it("recognises the four lanes", () => {
    expect(classifyOnInterrupt("decide")).toEqual({ kind: "decide" });
    expect(classifyOnInterrupt("Decide")).toEqual({ kind: "decide" });
    expect(classifyOnInterrupt("-> judge_outburst")).toEqual({ kind: "divert", knot: "judge_outburst" });
    expect(classifyOnInterrupt("->scene.part")).toEqual({ kind: "divert", knot: "scene.part" });
    expect(classifyOnInterrupt('"Not now."')).toEqual({ kind: "quote", text: "Not now." });
    expect(classifyOnInterrupt("Answer in one dry sentence, then resume.")).toEqual({
      kind: "direction",
      text: "Answer in one dry sentence, then resume.",
    });
  });

  it("treats an empty value as absent", () => {
    expect(classifyOnInterrupt("   ")).toBeNull();
  });
});
