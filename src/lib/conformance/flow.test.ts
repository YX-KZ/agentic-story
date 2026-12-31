// 1.0 conformance: flow & beats (stories/conformance_flow_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing 1.0 ones.

import { describe, expect, it } from "vitest";
import { walkFixture } from "./walk";

describe("conformance: flow & beats", () => {
  it("carries the goal/exchange grammar and stays walkable without an LLM", async () => {
    const r = await walkFixture("conformance_flow_test");

    expect(r.reachedEnd).toBe(true);
    for (const knot of ["negotiation", "vault", "farewell"]) {
      expect(r.visitedKnots).toContain(knot);
    }

    // The conversation beat carries the full flow-control tag family.
    const ask = r.steps.find((s) => s.tags.goal !== undefined);
    expect(ask).toBeDefined();
    expect(ask!.tags.goal).toBe("The visitor agrees to see the vault.");
    expect(ask!.tags.goal_choice).toBe("[Agree to see the vault]");
    expect(ask!.tags.after_exchanges).toBe("2 -> vault");
    expect(ask!.tags.input_var).toBe("entered_code");
    expect(ask!.tags.max_exchanges).toBe("2");
    expect(ask!.tags.show_choices).toBe("after_max");
    expect(ask!.tags.input).toBe("open");

    // The choice menu offered both branches.
    const choiceStep = r.steps.find((s) => s.choices.length > 0);
    expect(choiceStep).toBeDefined();
    expect(choiceStep!.choices).toEqual(["Agree to see the vault", "Refuse politely"]);

    // The monologue scene declares its mode + statement budget.
    const monologue = r.steps.find((s) => s.tags.type === "monologue");
    expect(monologue).toBeDefined();
    expect(monologue!.tags.max_statements).toBe("2");
    expect(monologue!.tags.speaker).toBe("guide");
  });
});
