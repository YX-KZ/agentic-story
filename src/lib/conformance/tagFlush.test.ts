// 1.x conformance: contentless-knot tag flush (stories/conformance_tagflush_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.

import { describe, expect, it } from "vitest";
import { walkFixture, stepWithText } from "./walk";

describe("conformance: contentless-knot tag flush", () => {
  it("flushes tags at knot exit, before the destination's logic runs", async () => {
    const r = await walkFixture("conformance_tagflush_test", {
      // Stand-in for a real tag handler (StoryPlayer's outfit_series
      // processing): observe the flushed tag, write the variable the router
      // reads. If the flush arrived late (riding on the router's own text
      // line), the conditional would already have evaluated with gate == 0.
      onStep: (content, engine) => {
        if (content.tags.outfit_series !== undefined) {
          engine.setVariable("gate", 1);
        }
      },
    });

    expect(r.reachedEnd).toBe(true);

    // The flush step: empty text, the contentless knot's tag visible. The
    // pointer has already followed the divert, so the step reports the
    // destination knot — but its logic has NOT run yet.
    const flushStep = r.steps.find(
      (s) => s.text === "" && s.tags.outfit_series !== undefined
    );
    expect(flushStep).toBeDefined();
    expect(flushStep!.tags.outfit_series).toBe("+1");
    expect(flushStep!.knot).toBe("router");

    // The router's conditional saw the probe's write: document order held.
    stepWithText(r, "Routed with the flushed value.");
    expect(r.steps.some((s) => s.text.includes("Routed too early"))).toBe(false);

    // Stitch-local ride-through unchanged: the knot-level # speaker: attaches
    // to the stitch's first line, with no separate flush step before it.
    const localLine = stepWithText(r, "Local ride line.");
    expect(localLine.tags.speaker).toBe("guide");
    const localIndex = r.steps.indexOf(localLine);
    for (let i = 0; i < localIndex; i++) {
      expect(r.steps[i].tags.speaker).toBeUndefined();
    }
  });
});
