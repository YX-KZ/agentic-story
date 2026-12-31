import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";

// Ink-safety: the inline style markup must survive compilation as literal text
// (the display layer styles it later — Ink itself never interprets it). The
// STYLES block must be stripped and parsed.
describe("text_styles_test story", () => {
  const source = readFileSync(
    "stories/text_styles_test/text_styles_test.ink",
    "utf8"
  );

  it("compiles and parses the declared custom styles", () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(source)).toBe(true);
    const styles = engine.getTextStyles();
    expect(styles.ghost).toMatchObject({ color: "88ccff", italic: true, float: true });
    expect(styles.banner).toMatchObject({ size: "xl", bold: true });
  });

  it("emits the inline markup verbatim (Ink leaves it untouched)", () => {
    const engine = new InkEngine();
    engine.loadFromSource(source);

    let emitted = "";
    for (let step = 0; step < 50 && engine.canContinue(); step++) {
      emitted += engine.continue().text;
    }

    expect(emitted).toContain("!!HALT — who goes there!!");
    expect(emitted).toContain("((I mean no harm))");
    expect(emitted).toContain("[[Sunblade]]");
    expect(emitted).toContain("@ghost@Something watches from the rafters.@@");
    // The STYLES block comment never reaches the output.
    expect(emitted).not.toContain("STYLES:");
  });
});
