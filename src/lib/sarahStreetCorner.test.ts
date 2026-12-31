/**
 * Playthrough coverage for the shipped linear sample
 * (stories/_sarah_street_corner/). It is the finished example the
 * authoring kit's shape-linear recipe points at, so every route must reach
 * END: the shop spine, the credit route, and the debt route. It also
 * showcases the persistent tab: the NUMBER in STORY_STAT vendor_debt, the
 * STORY in # memory_event: stamps, recalled with # memory_recall: event.
 */
import { describe, expect, it } from "vitest";
import { createConformanceEngine, readFixture, stepsWithTag, walkToEnd } from "./conformance/walk";

/** The STORY_STAT mirror VAR the preprocessor generates for vendor_debt. */
const TAB = "_story_stat_vendor_debt";

const STORY = "_sarah_street_corner";

/** First choice of the debt confrontation (entrance.debt_confrontation). */
const PAY_UP = "Pay up - here's your money";

/** Pick the first choice whose label contains one of `prefer`, else choice 0. */
function preferring(...prefer: string[]) {
  return (choices: string[]) => {
    for (const want of prefer) {
      const i = choices.findIndex((c) => c.includes(want));
      if (i >= 0) return i;
    }
    return 0;
  };
}

describe("_sarah_street_corner sample", () => {
  it("narrates whoever is cast, by first name and in their own pronouns", async () => {
    const lines = async (identity: { displayName: string; firstName: string; pronouns: string }) => {
      const engine = createConformanceEngine(readFixture(STORY));
      engine.setSlotWordSource((owner) => (owner === "vendor" ? identity : null));
      const r = await walkToEnd(engine, {
        maxSteps: 300,
        chooseIndex: preferring("Pay up", "I don't have enough money", "Fine, forget it"),
      });
      return r.steps.map((s) => s.text).join("\n");
    };
    const sarah = await lines({ displayName: "Sarah", firstName: "Sarah", pronouns: "she/her" });
    expect(sarah).toContain("Sarah is watching people pass by.");
    expect(sarah).toContain("Sarah looks you over one more time, making up her mind.");
    const jonah = await lines({ displayName: "Jonah", firstName: "Jonah", pronouns: "he/him" });
    expect(jonah).toContain("Jonah is watching people pass by.");
    expect(jonah).toContain("Jonah looks you over one more time, making up his mind.");
  });

  it("declares the vendor slot as the story's own cast", () => {
    const engine = createConformanceEngine(readFixture(STORY));
    const slots = engine.getCharacterSlots();
    expect(slots.map((s) => s.name)).toEqual(["vendor"]);
    expect(slots[0].default).toBe("sarah_baker_base");
  });

  it("walks the shop spine to END", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), { maxSteps: 300 });
    expect(r.reachedEnd).toBe(true);
    for (const knot of ["entrance", "normal_greeting", "small_talk", "shopping_menu", "payment", "good_exit"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }
  });

  it("walks the credit route to END", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), {
      maxSteps: 300,
      chooseIndex: preferring("Pay up", "I don't have enough money", "Fine, forget it"),
    });
    expect(r.reachedEnd).toBe(true);
    for (const knot of ["eddie_story", "bargaining", "credit_decision"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }
  });

  it("walks the debt route (creative task) to END", async () => {
    const engine = createConformanceEngine(readFixture(STORY));
    engine.jumpToKnot("entrance.debt_confrontation");
    const r = await walkToEnd(engine, {
      maxSteps: 300,
      chooseIndex: preferring("something for you instead", "go get the money"),
    });
    expect(r.reachedEnd).toBe(true);
    // creative_result_check is a contentless router, so it never shows up as a step's knot
    for (const knot of ["creative_task_offer", "debt_not_forgiven", "bad_exit"]) {
      expect(r.visitedKnots, knot).toContain(knot);
    }
  });

  it("every vendor image search is scoped to the cast character, with persistence on", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), { maxSteps: 300 });
    const searches = stepsWithTag(r, "media").filter((s) => s.tags.media !== "street_corner");
    expect(searches.length).toBeGreaterThan(3);
    for (const s of searches) {
      expect(s.tags.media_from, String(s.tags.media)).toBe("vendor");
      expect(s.tags.media_not, "no negative prompts yet (slow)").toBeUndefined();
    }
    expect(stepsWithTag(r, "media_persistent")[0].tags.media_persistent).toBe("true");
  });

  it("with no open tab, the entrance skips the debt confrontation", async () => {
    const r = await walkToEnd(createConformanceEngine(readFixture(STORY)), { maxSteps: 300 });
    expect(r.steps.some((s) => s.choices.includes(PAY_UP))).toBe(false);
    expect(stepsWithTag(r, "memory_recall")).toHaveLength(0);
  });

  it("an open tab from an earlier visit triggers the confrontation with a memory recall", async () => {
    const engine = createConformanceEngine(readFixture(STORY));
    engine.setVariable(TAB, 20);
    const r = await walkToEnd(engine, { maxSteps: 300, chooseIndex: preferring("Pay up") });
    // The confrontation choices sit in a stitch of entrance, NOT their own
    // knot: a knot change clears the text box, which wiped the vendor's
    // "You got my money?" line from above the choices.
    const confrontation = r.steps.find((s) => s.choices.includes(PAY_UP));
    expect(confrontation?.knot).toBe("entrance");
    const [recall] = stepsWithTag(r, "memory_recall");
    expect(recall.tags.memory_recall).toBe("event");
    expect(recall.tags.memory_scope).toBe("story");
    expect(recall.tags.beat).toContain("they owe you 20 dollars");
    // Paying clears the ledger and stamps the payoff as a memory event.
    expect(engine.getVariable(TAB)).toBe(0);
    expect(stepsWithTag(r, "memory_event").map((s) => s.tags.memory_event)).toContain(
      "The player came back to the bodega and paid off their whole tab: 20 dollars, cash."
    );
  });

  it("scored conversations open the input — their beat never rides a '...' pause", async () => {
    // A beat whose tags land on "..." is played as speak-once-and-tap: the
    // input box never opens, the player can't recite the poem or argue for
    // credit, and the judge scores an empty transcript.
    const credit = await walkToEnd(createConformanceEngine(readFixture(STORY)), {
      maxSteps: 300,
      chooseIndex: preferring("I don't have enough money", "Fine, forget it"),
    });
    const debt = createConformanceEngine(readFixture(STORY));
    debt.jumpToKnot("entrance.debt_confrontation");
    const creative = await walkToEnd(debt, {
      maxSteps: 300,
      chooseIndex: preferring("something for you instead", "go get the money"),
    });
    const scored = [...stepsWithTag(credit, "llm_scoring"), ...stepsWithTag(creative, "llm_scoring")];
    expect(scored).toHaveLength(2); // bargaining + creative_task_offer
    for (const s of scored) {
      expect(s.text.trim(), String(s.tags.beat)).not.toBe("...");
      expect(Number(s.tags.max_exchanges)).toBeGreaterThan(0);
    }
    const [challenge] = stepsWithTag(creative, "llm_scoring");
    expect(challenge.tags.standing_target).toBe("vendor");
    expect(challenge.tags.beat).toContain("poem");
    // Two tries, said out loud, and the vendor knows how many are left.
    expect(challenge.tags.max_exchanges).toBe("2");
    expect(challenge.tags.exchanges_aware).toBe("true");
    expect(challenge.tags.beat).toContain("two tries");
    const [bargain] = stepsWithTag(credit, "llm_scoring");
    expect(bargain.tags.exchanges_aware).toBe("true");
  });

  // ── small_talk: one open conversation that listens for goals (1.15) ──

  /** Walk to small_talk's conversation beat (the step with # on_reply:). */
  async function openSmallTalk() {
    const engine = createConformanceEngine(readFixture(STORY));
    for (let i = 0; i < 40; i++) {
      const step = await engine.continueAsync();
      if (step.lineTags.on_reply) return { engine, chat: step };
    }
    throw new Error("never reached small_talk's conversation beat");
  }

  /** Enter a goal's stitch as the player does, and collect until the chat is back. */
  async function playGoal(engine: ReturnType<typeof createConformanceEngine>, stitch: string) {
    engine.jumpToKnot(stitch, { ownStep: true });
    const steps = [];
    for (let i = 0; i < 6; i++) {
      const step = await engine.continueAsync();
      steps.push(step);
      if (step.choices.length > 0) return steps;
    }
    throw new Error(`${stitch} never came back to the conversation`);
  }

  it("small talk is an open conversation: five lines, goals, one button", async () => {
    const { chat } = await openSmallTalk();
    expect(chat.tags.type).toBe("conversation");
    expect(chat.tags.max_exchanges).toBe("5");
    expect(chat.tags.after_exchanges).toBe("5 -> closing_time");
    expect(chat.tags.on_reply).toBe("decide");
    expect(chat.choices.map((c) => c.text)).toEqual(["I want to buy something"]);
    const goals = (chat.tags._options as string[]).map((o) => o.split(",")[0]);
    expect(goals).toEqual(["buy", "stock", "compliment", "insult", "history", "tired"]);
    // The shelves are not in the prompt until someone asks.
    expect(chat.tags.beat).not.toContain("HOTDOG");
  });

  it("each reaction plays as its own moment, once, and returns to the chat", async () => {
    const reactions: [string, string][] = [
      ["proud", "vendor, standing, +5"],
      ["offended", "vendor, standing, -10"],
      ["shop_history", "vendor, standing, +3"],
      ["looks_tired", "vendor, standing, +5"],
    ];
    for (const [stitch, stat] of reactions) {
      const { engine } = await openSmallTalk();
      const steps = await playGoal(engine, stitch);
      const reaction = steps.find((s) => s.lineTags.beat && !s.lineTags.on_reply);
      expect(reaction, stitch).toBeDefined();
      expect(reaction!.lineTags.max_exchanges, stitch).toBe("0");
      expect(reaction!.lineTags._stats, stitch).toEqual([stat]);
      expect(reaction!.lineTags.media_from, stitch).toBe("vendor");
      // ...and the conversation beat is read again, with its goals and button.
      const back = steps.at(-1)!;
      expect(back.lineTags.on_reply, stitch).toBe("decide");
      expect(back.choices.map((c) => c.text), stitch).toEqual(["I want to buy something"]);

      // A second time the stitch steps aside: no stat, straight back.
      const again = await playGoal(engine, stitch);
      expect(again, stitch).toHaveLength(1);
      expect(again[0].lineTags.on_reply, stitch).toBe("decide");
      expect(again[0].lineTags._stats, stitch).toBeUndefined();
    }
  });

  it("asking about the stock answers from the facts and keeps them for follow-ups", async () => {
    const { engine } = await openSmallTalk();
    const steps = await playGoal(engine, "about_stock");
    const answer = steps.find((s) => s.lineTags.beat && !s.lineTags.on_reply)!;
    expect(answer.lineTags.beat).toContain("HOTDOG");
    expect(answer.lineTags.beat).toContain("SODA");
    expect(answer.lineTags._stats).toBeUndefined();
    // Back in the chat, the beat now carries them.
    expect(steps.at(-1)!.lineTags.beat).toContain("HOTDOG");
    // Asking again is never guarded out.
    const again = await playGoal(engine, "about_stock");
    expect(again.some((s) => s.lineTags.beat && !s.lineTags.on_reply)).toBe(true);
  });

  it("out of lines: she asks if they are buying, and the button is the way on", async () => {
    const { engine } = await openSmallTalk();
    engine.jumpToKnot("closing_time");
    const step = await engine.continueAsync();
    expect(step.lineTags.max_exchanges).toBe("0");
    expect(step.lineTags.beat).toContain("You gonna buy something or what?");
    expect(step.choices.map((c) => c.text)).toEqual(["I want to buy something"]);
    engine.choose(0);
    const menu = await engine.continueAsync();
    expect(menu.currentKnot).toBe("shopping_menu");
  });

  it("the challenge is forgiven on how much she liked it (judged score of 3+)", async () => {
    for (const [score, knot] of [[3, "debt_forgiven"], [2, "debt_not_forgiven"]] as const) {
      const engine = createConformanceEngine(readFixture(STORY));
      engine.setVariable(TAB, 15);
      engine.setVariable("debt_amount", 15);
      engine.setVariable("creative_score", score);
      engine.jumpToKnot("creative_result_check");
      const r = await walkToEnd(engine, { maxSteps: 300, chooseIndex: preferring("go get the money") });
      expect(r.visitedKnots, `score ${score}`).toContain(knot);
    }
  });

  it("paying back the tab and paying cash build the vendor's willingness", async () => {
    const engine = createConformanceEngine(readFixture(STORY));
    engine.setVariable(TAB, 20);
    const r = await walkToEnd(engine, { maxSteps: 300, chooseIndex: preferring("Pay up", "Here you go") });
    const stats = r.steps.flatMap((s) => {
      const raw = (s.tags as Record<string, unknown>)._stats ?? s.tags.stat;
      return Array.isArray(raw) ? raw : raw ? [raw] : [];
    });
    expect(stats).toContain("vendor, willing, +10");
    expect(stats).toContain("vendor, willing, +2");
  });

  it("credit adds to whatever is already on the tab", async () => {
    const engine = createConformanceEngine(readFixture(STORY));
    engine.setVariable(TAB, 20);
    engine.setVariable("selected_item", "food");
    engine.setVariable("item_price", 5);
    engine.jumpToKnot("credit_approved");
    const r = await walkToEnd(engine, { maxSteps: 50 });
    expect(engine.getVariable(TAB)).toBe(25);
    const [stamp] = stepsWithTag(r, "memory_event");
    expect(stamp.tags.memory_event).toContain("Their tab now stands at 25 dollars.");
    expect(r.steps.some((s) => s.text.includes("You owe") && s.text.includes("25 dollars"))).toBe(true);
  });
});
