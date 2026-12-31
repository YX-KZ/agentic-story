// 1.1 conformance: screen effects (stories/conformance_screen_effects_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.x ones.

import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd } from "./walk";

describe("conformance: screen effects", () => {
  it("auto-injects screen_shake/screen_flash and passes positional ms args through", async () => {
    const engine = createConformanceEngine(readFixture("conformance_screen_effects_test"));

    // Handlers registered after creation win (continueAsync resolves through
    // the live handler map) — capture the exact positional arguments.
    const calls: Array<{ fn: string; args: unknown[] }> = [];
    engine.registerAsyncHandler("screen_shake", async (...args: unknown[]) => {
      calls.push({ fn: "screen_shake", args });
      return "";
    });
    engine.registerAsyncHandler("screen_flash", async (...args: unknown[]) => {
      calls.push({ fn: "screen_flash", args });
      return "";
    });

    const r = await walkToEnd(engine);
    expect(r.reachedEnd).toBe(true);
    expect(r.visitedKnots.has("quake")).toBe(true);
    expect(r.visitedKnots.has("lightning")).toBe(true);

    // Positional, fixed-arity, durations in MILLISECONDS — frozen signatures.
    expect(calls).toEqual([
      { fn: "screen_shake", args: [0.8, 500] },
      { fn: "screen_flash", args: ["white", 120] },
    ]);
  });
});
