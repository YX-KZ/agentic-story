// Playthrough for stories/interrogation_demo (planned monologues, Agentic
// Ink 1.8): compiles, walks to END through the four monologue knots, and
// carries the outline / exit-lane tags the runtime reads. Lint cleanliness
// is covered by storyLint.test.ts; the player-facing behavior by the mounted
// monologuePlanPattern test.

import { describe, expect, it } from "vitest";
import { stepsWithTag, walkFixture } from "./conformance/walk";

describe("interrogation_demo story", () => {
  it("walks to END through every monologue knot and carries the outline tags", async () => {
    const r = await walkFixture("interrogation_demo");
    expect(r.reachedEnd).toBe(true);
    for (const knot of ["cold_open", "the_demand", "silence", "verdict"]) {
      expect(r.visitedKnots.has(knot), knot).toBe(true);
    }

    const demand = stepsWithTag(r, "on_goal")[0];
    expect(demand).toBeDefined();
    expect(demand.tags.type).toBe("monologue");
    expect(demand.tags.max_statements).toBe("6");
    expect(demand.tags.gap).toBe("4");
    expect(demand.tags.max_interrupts).toBe("3");
    expect(demand.tags.on_goal).toBe("-> released");
    expect(demand.tags.on_interrupt).toBe("decide");
    expect(demand.tags._options).toHaveLength(2);
    expect(demand.tags._marks).toEqual([
      "Demand the password, then let the silence sit",
      "Describe, without drama, what happens to people who stay quiet in this room [statements: 2]",
      "Count down from three — one number per statement [statements: 3]",
    ]);

    const lanes = stepsWithTag(r, "on_interrupt").map((s) => s.tags.on_interrupt);
    expect(lanes).toContain("Answer in one dry sentence without raising your voice, then pick up exactly where you left off.");
    expect(lanes).toContain('"Not now."');

    const verdict = stepsWithTag(r, "mark").find((s) => s.tags.gap === "2");
    expect(verdict?.tags._marks).toEqual(["Deliver the verdict in a single breath", '"We are done here."']);
  });
});
