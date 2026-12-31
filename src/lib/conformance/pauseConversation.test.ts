// 1.x conformance: a `...` after a conversation beat
// (stories/conformance_pause_conversation_test, Agentic Ink 1.13).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.
//
// Engine-level lock of the tag surface the rule stands on. The PLAY behavior
// (input opens, Continue any time, tap when the replies run out, the box
// clears) is the mounted interaction proof:
// src/lib/components/pauseConversationPattern.test.ts.

import { describe, expect, it } from "vitest";
import { walkFixture } from "./walk";

describe("conformance: a `...` after a conversation beat", () => {
  it("the conversation beat's tags ride the `...` step, with # exchanges_aware:", async () => {
    const r = await walkFixture("conformance_pause_conversation_test");
    expect(r.reachedEnd).toBe(true);

    const pause = r.steps.find((s) => s.tags.llm_scoring !== undefined);
    expect(pause).toBeDefined();
    expect(pause!.text.trim()).toBe("...");
    expect(pause!.knot).toBe("challenge");
    expect(pause!.tags.beat).toBe("Challenge them to a poem. Tell them they get two tries.");
    expect(pause!.tags.max_exchanges).toBe("2");
    expect(pause!.tags.exchanges_aware).toBe("true");
    expect(pause!.tags.score_var).toBe("poem_score");
  });

  it("the `...` is a stopping point: the closing narration comes after it", async () => {
    const r = await walkFixture("conformance_pause_conversation_test");
    const texts = r.steps.map((s) => s.text.trim());
    const pauseAt = texts.indexOf("...");
    expect(pauseAt).toBeGreaterThanOrEqual(0);
    expect(texts.indexOf("The vendor lets the moment hang.")).toBeGreaterThan(pauseAt);
  });

  it("a speak-once beat + `...` keeps its one-line tap; # exchanges_aware: is per-beat", async () => {
    const r = await walkFixture("conformance_pause_conversation_test");
    const verdict = r.steps.find((s) => s.knot === "verdict" && s.tags.beat !== undefined);
    expect(verdict).toBeDefined();
    expect(verdict!.text.trim()).toBe("...");
    expect(verdict!.tags.max_exchanges).toBe("0");
    expect(verdict!.tags.exchanges_aware).toBeUndefined();
  });
});
