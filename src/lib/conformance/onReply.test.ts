// 1.x conformance: conversation goals — # on_reply: decide
// (stories/conformance_on_reply_test, Agentic Ink 1.15).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing this one.
//
// Engine-level lock of the tag surface and of the step boundaries a goal's
// stitch relies on. The PLAY behavior (the typed line is classified, the
// stitch answers, the conversation resumes with its reply count) is the
// mounted interaction proof: src/lib/components/replyGoalsPattern.test.ts.

import { describe, expect, it } from "vitest";
import { parseDialogueBeat, type StoryContent } from "../inkEngine";
import { createConformanceEngine, readFixture } from "./walk";

async function openConversation() {
  const engine = createConformanceEngine(readFixture("conformance_on_reply_test"));
  const chat = await engine.continueAsync();
  return { engine, chat };
}

/** Enter a goal's stitch the way the player does: as its own step. */
async function detour(engine: ReturnType<typeof createConformanceEngine>, stitch: string) {
  engine.jumpToKnot(stitch, { ownStep: true });
  const steps: StoryContent[] = [];
  for (let i = 0; i < 4; i++) {
    const step = await engine.continueAsync();
    steps.push(step);
    if (step.choices.length > 0) break;
  }
  return steps;
}

describe("conformance: # on_reply: decide", () => {
  it("rides its conversation beat with the # option: lines", async () => {
    const { chat } = await openConversation();
    expect(chat.tags.on_reply).toBe("decide");
    expect(chat.tags.max_exchanges).toBe("5");
    expect(chat.tags.beat).toBe("Make small talk across the counter. What you know: nothing yet.");
    expect(chat.choices.map((c) => c.text)).toEqual(["I want to buy something"]);

    const beat = parseDialogueBeat(chat.tags);
    expect(beat.onReplyDecide).toBe(true);
    expect(beat.options).toEqual([
      "buy, says they want to buy something -> shop",
      "praise, says something nice about the store -> praised",
      "drinks, asks about the drinks -> about_drinks",
    ]);
  });

  it("a goal's stitch plays as its own step, then the conversation beat is read again", async () => {
    const { engine } = await openConversation();
    const steps = await detour(engine, "praised");

    expect(steps).toHaveLength(2);
    const [reaction, back] = steps;
    // The stitch's own tags, not merged into the conversation's.
    expect(reaction.lineTags.beat).toBe("A compliment. Show a little pride.");
    expect(reaction.lineTags.max_exchanges).toBe("0");
    expect(reaction.lineTags.on_reply).toBeUndefined();
    expect(reaction.tags._stats).toEqual(["vendor, standing, +5"]);
    expect(reaction.choices).toHaveLength(0);

    // Back on the conversation: its beat, its goals, its button.
    expect(back.lineTags.on_reply).toBe("decide");
    expect(back.lineTags.max_exchanges).toBe("5");
    expect(back.lineTags.beat).toBe("Make small talk across the counter. What you know: nothing yet.");
    expect(parseDialogueBeat(back.tags).options).toHaveLength(3);
    expect(back.choices.map((c) => c.text)).toEqual(["I want to buy something"]);
  });

  it("a stitch that guards itself returns without a step of its own", async () => {
    const { engine } = await openConversation();
    await detour(engine, "praised");
    const again = await detour(engine, "praised");

    expect(again).toHaveLength(1);
    expect(again[0].lineTags.on_reply).toBe("decide");
    expect(again[0].lineTags._stats).toBeUndefined();
    expect(again[0].choices).toHaveLength(1);
  });

  it("what the stitch changed reaches the conversation beat it returns to", async () => {
    const { engine } = await openConversation();
    const [answer, back] = await detour(engine, "about_drinks");

    expect(answer.lineTags.beat).toBe(
      "They asked about the drinks. Answer from what you know: cola is 3 dollars, ginger beer is homemade."
    );
    expect(back.lineTags.beat).toBe(
      "Make small talk across the counter. What you know: cola is 3 dollars, ginger beer is homemade."
    );
  });

  it("only a stitch entered as its own step is split — a plain jump keeps ride-through", async () => {
    const { engine } = await openConversation();
    engine.jumpToKnot("praised");
    const merged = await engine.continueAsync();
    // The stitch's tags rode into the conversation's line: one step, and the
    // conversation's beat is the one that survives.
    expect(merged.lineTags._stats).toEqual(["vendor, standing, +5"]);
    expect(merged.lineTags.on_reply).toBe("decide");
    expect(merged.lineTags.beat).toContain("Make small talk");
    expect(merged.choices).toHaveLength(1);
  });

  it("a goal that leaves the knot ends the conversation", async () => {
    const { engine } = await openConversation();
    engine.jumpToKnot("shop", { ownStep: true });
    const step = await engine.continueAsync();
    expect(step.text).toBe("The vendor rings you up.");
    expect(step.currentKnot).toBe("shop");
  });
});
