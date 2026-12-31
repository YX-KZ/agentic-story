/**
 * Playthrough coverage for the shipped open-chat sample (stories/_debrief/).
 * It is the finished example the authoring kit's shape-open-chat recipe
 * points at: every topic must come back to the chat, and the exit must
 * always be reachable.
 */
import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, walkToEnd } from "./conformance/walk";

const STORY = "_debrief";

describe("_debrief sample", () => {
  it("casts one player-picked guest slot", () => {
    const engine = createConformanceEngine(readFixture(STORY));
    expect(engine.getCharacterSlots().map((s) => s.name)).toEqual(["guest"]);
  });

  it("visits both topics, returns to the chat, and ends at farewell", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), {
      chooseIndex: (choices, visited) => {
        const pick = (label: string) => choices.findIndex((c) => c.includes(label));
        if (!visited.has("how_did_i_do")) return pick("How did I do?");
        if (!visited.has("their_opinion_answer")) {
          const i = pick("really think");
          return i >= 0 ? i : pick("Ask something else");
        }
        return pick("done for now");
      },
    });
    expect(r.reachedEnd).toBe(true);
    for (const knot of ["opening", "how_did_i_do", "chat", "their_opinion_answer", "farewell"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }
  });

  it("narrates any guest by first name and in their own pronouns", async () => {
    const text = async (identity: { displayName: string; firstName: string; pronouns: string }) => {
      const engine = createConformanceEngine(readFixture(STORY));
      engine.setSlotWordSource((owner) => (owner === "guest" ? identity : null));
      const r = await walkToEnd(engine, {
        chooseIndex: (choices) => Math.max(0, choices.findIndex((c) => c.includes("done for now"))),
      });
      return r.steps.map((s) => s.text).join("\n");
    };
    const aria = await text({ displayName: "Detective Vale", firstName: "Aria", pronouns: "she/her" });
    expect(aria).toContain("Aria pulls up a chair across from you and sets her drink down.");
    expect(aria).toContain("Aria raises her glass as you go.");
    // A name before a present-tense verb, never a pronoun key: "They raises"
    // is the one thing the keys can't fix.
    const sam = await text({ displayName: "Sam", firstName: "Sam", pronouns: "they/them" });
    expect(sam).toContain("Sam pulls up a chair across from you and sets their drink down.");
    expect(sam).toContain("Sam raises their glass as you go.");
  });

  it("re-picks the guest's picture on every line of each chat knot", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), {
      chooseIndex: (choices, visited) => {
        const pick = (label: string) => choices.findIndex((c) => c.includes(label));
        if (!visited.has("how_did_i_do")) return pick("How did I do?");
        if (!visited.has("chat")) return pick("Ask something else");
        return pick("done for now");
      },
    });
    for (const knot of ["opening", "how_did_i_do", "chat"]) {
      const step = r.steps.find((s) => s.knot === knot && s.tags.media !== undefined);
      expect(step, knot).toBeDefined();
      expect(step!.tags.media_per_line, knot).toBe("true");
    }
    // The farewell is one line and a tap — no search, no per-line picks.
    const bye = r.steps.find((s) => s.knot === "farewell");
    expect(bye?.tags.media_per_line).toBeUndefined();
  });

  it("keeps its sessions out of the outcome/summary recall it reads", () => {
    const engine = createConformanceEngine(readFixture(STORY));
    expect(engine.getMetadata().memory_outcome).toBe("off");
  });
});
