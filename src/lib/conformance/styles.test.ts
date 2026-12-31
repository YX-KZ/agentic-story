// 1.0 conformance: text styles (stories/conformance_styles_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd } from "./walk";

describe("conformance: text styles", () => {
  it("exposes the STYLES block and passes inline markup through literally", async () => {
    const engine = createConformanceEngine(readFixture("conformance_styles_test"));

    // The STYLES block is stripped by the preprocessor and surfaced via
    // getTextStyles() for the display layer.
    const styles = engine.getTextStyles();
    expect(styles.archive_whisper).toBeDefined();

    const r = await walkToEnd(engine);
    expect(r.reachedEnd).toBe(true);

    // Inline markup survives compilation as literal text — the display layer
    // (textMarkup.ts) owns rendering, not Ink.
    const allText = r.steps.map((s) => s.text).join("\n");
    expect(allText).toContain("!!KEEP OUT!!");
    expect(allText).toContain("((quiet now))");
    expect(allText).toContain("[[Codex]]");
    expect(allText).toContain("@archive_whisper@Do not touch it.@@");
  });
});
