import { describe, expect, it } from "vitest";
import { parseMarkTag } from "$lib/monologueTags";
import {
  buildAckPrompt,
  buildGoalJudgePrompt,
  buildMonologuePlan,
  buildMonologueRubric,
  createNumberedListParser,
  DEFAULT_ACK_DIRECTION,
  estimatePlanMaxTokens,
  parseGoalJudgeReply,
} from "./monologuePlan";
import { GOAL_EVAL_RULES } from "$lib/dialoguePrompt";

const marks = (...raw: string[]) => raw.map(parseMarkTag);

describe("buildMonologuePlan", () => {
  it("mark-less: max_statements statements (default 5), gap after the first", () => {
    const plan = buildMonologuePlan({ gap: { seconds: 3, locked: false } });
    expect(plan.statements).toHaveLength(5);
    expect(plan.statements.map((s) => s.preDelayMs)).toEqual([0, 3000, 3000, 3000, 3000]);
    expect(plan.statements.every((s) => s.markIndex === -1)).toBe(true);
    expect(plan.timed).toBe(true);
    expect(buildMonologuePlan({}).timed).toBe(false);
  });

  it("a preset gap rides each gap statement by name; a [hold:] still wins", () => {
    const plan = buildMonologuePlan({
      marks: marks("A", "B [hold: 4]", "C"),
      gap: { preset: "very_short", locked: false },
    });
    expect(plan.timed).toBe(true);
    expect(plan.gapMs).toBe(0);
    expect(plan.gapPreset).toBe("very_short");
    expect(plan.statements.map((s) => s.preDelayPreset)).toEqual([undefined, undefined, "very_short"]);
    expect(plan.statements.map((s) => s.preDelayMs)).toEqual([0, 4000, 0]);
  });

  it("marks without an explicit count: one statement per mark", () => {
    const plan = buildMonologuePlan({ marks: marks("A", "B", '"C"') });
    expect(plan.statements.map((s) => s.markIndex)).toEqual([0, 1, 2]);
    expect(plan.statements[2].verbatim).toBe("C");
    expect(plan.warnings).toEqual([]);
  });

  it("spreads an explicit count evenly, extras to earlier marks, pins and verbatims fixed", () => {
    const plan = buildMonologuePlan({
      maxStatements: 10,
      defaultWords: 10,
      marks: marks(
        "Introduce yourself",
        "Talk about your sister",
        "How she died [statements: 3]",
        "Blame the player [words: 5, hold: 6]",
        '"I blame you." [hold: 4]'
      ),
      gap: { seconds: 3, locked: true },
    });
    // 10 total: pin 3 + verbatim 1 = 4 fixed; 6 over 3 unpinned = 2 each.
    expect(plan.statements.map((s) => s.markIndex)).toEqual([0, 0, 1, 1, 2, 2, 2, 3, 3, 4]);
    expect(plan.statements.map((s) => s.targetWords)).toEqual([10, 10, 10, 10, 10, 10, 10, 5, 5, undefined]);
    // Pre-delays: first statement 0; holds on a mark's FIRST statement; gap elsewhere.
    expect(plan.statements.map((s) => s.preDelayMs)).toEqual([0, 3000, 3000, 3000, 3000, 3000, 3000, 6000, 3000, 4000]);
    expect(plan.statements[9].verbatim).toBe("I blame you.");
    expect(plan.warnings).toEqual([]);

    const uneven = buildMonologuePlan({ maxStatements: 7, marks: marks("A", "B", "C") });
    expect(uneven.statements.map((s) => s.markIndex)).toEqual([0, 0, 0, 1, 1, 2, 2]);
  });

  it("warns and grows when the outline cannot fit the count", () => {
    const plan = buildMonologuePlan({ maxStatements: 3, marks: marks("A [statements: 2]", '"B"', "C", "D") });
    expect(plan.statements.map((s) => s.markIndex)).toEqual([0, 0, 1, 2, 3]);
    expect(plan.warnings[0]).toContain("too small");
  });

  it("honours the 30 cap", () => {
    const plan = buildMonologuePlan({ maxStatements: 40 });
    expect(plan.statements).toHaveLength(30);
    expect(plan.warnings[0]).toContain("cap");
  });

  it("a hold on the first statement delays it even without a gap", () => {
    const plan = buildMonologuePlan({ marks: marks("A [hold: 2]", "B") });
    expect(plan.statements.map((s) => s.preDelayMs)).toEqual([2000, 0]);
  });
});

describe("buildMonologueRubric", () => {
  it("renders one 📍 line per mark range, legend once, verbatim with 💬", () => {
    const plan = buildMonologuePlan({
      maxStatements: 10,
      defaultWords: 10,
      marks: marks("Introduce yourself", "Talk about your sister", "How she died [statements: 3]", "Blame the player [words: 5]", '"I blame you."'),
    });
    const rubric = buildMonologueRubric(plan, { pronouns: "she/her", hasBeat: true });
    expect(rubric).toContain("🗣 MONOLOGUE · 10 statements · hit every 📍 in order · 🔤N = about N words · 💬 = say exactly this · pronouns=she/her");
    expect(rubric).toContain("📍1-2 🔤10: Introduce yourself");
    expect(rubric).toContain("📍3-4 🔤10: Talk about your sister");
    expect(rubric).toContain("📍5-7 🔤10: How she died");
    expect(rubric).toContain("📍8-9 🔤5: Blame the player");
    expect(rubric).toContain('📍10 💬 "I blame you."');
    // The worked example's line must be exactly as long as its 🔤 says: small
    // models copy the example's length more than the number (measured
    // 2026-11-03 — a 6-word sample pinned every model at ~7 words).
    const example = rubric.match(/e\.g\. 📍1 🔤(\d+): .*? → 1\. (.+)\n/);
    expect(example).not.toBeNull();
    expect(example![2].trim().split(/\s+/)).toHaveLength(Number(example![1]));
    expect(rubric).toContain("within ±3 words of its 🔤, never under half");
    expect(rubric).toContain("Each 📍 is a cue, not the line");
    expect(rubric).not.toContain("Shorter beats longer");
    expect(rubric).toContain('"dialogue" = the 10 statements as a numbered list, one per line.');
    expect(rubric).toContain("Delivery markup works here exactly as in conversation: !!yell!!, ((whisper)), [[key name]].");
    expect(rubric.endsWith("\n\n")).toBe(true);
  });

  it("mark-less legacy shape points at the scene direction and omits unused legend tokens", () => {
    const rubric = buildMonologueRubric(buildMonologuePlan({ maxStatements: 4 }), { hasBeat: true });
    expect(rubric).toContain("📍1-4: follow the 🎬 Scene Direction");
    expect(rubric).not.toContain("🔤N");
    expect(rubric).not.toContain("💬 =");
  });
});

describe("estimatePlanMaxTokens", () => {
  it("scales with word targets and clamps", () => {
    expect(estimatePlanMaxTokens(buildMonologuePlan({ maxStatements: 1, defaultWords: 5 }))).toBe(120);
    const ten = estimatePlanMaxTokens(buildMonologuePlan({ maxStatements: 10, defaultWords: 10 }));
    expect(ten).toBe(270);
    expect(estimatePlanMaxTokens(buildMonologuePlan({ maxStatements: 30, defaultWords: 60 }))).toBe(1500);
  });
});

describe("interjection prompts", () => {
  it("ack prompt lists said/remaining marks and uses the default or authored direction", () => {
    const p = buildAckPrompt({
      standingDirection: "Standing direction: be cold.\n\n",
      beat: "Confront them.",
      said: ["I am Mara."],
      remaining: [{ text: "Blame them", verbatim: false }, { text: "I blame you.", verbatim: true }],
      playerText: "wait, what?",
      jsonReminder: "\n\n⚠️ JSON",
    });
    expect(p).toContain("Standing direction: be cold.");
    expect(p).toContain("🎬 Scene Direction: Confront them.");
    expect(p).toContain('📍1 "I am Mara."');
    expect(p).toContain('📍2 Blame them 📍3 💬 "I blame you."');
    expect(p).toContain('🧑 Player interjected: "wait, what?"');
    expect(p).toContain(`🗣 ${DEFAULT_ACK_DIRECTION}`);
    expect(p.endsWith("⚠️ JSON")).toBe(true);

    const directed = buildAckPrompt({ standingDirection: "", beat: "", said: [], remaining: [], playerText: "x", direction: "Answer dryly.", jsonReminder: "" });
    expect(directed).toContain("🗣 Answer dryly.");
    expect(directed).not.toContain("Scene Direction");
  });

  it("goal judge prompt carries the shared rubric; replies parse leniently and default to false", () => {
    const p = buildGoalJudgePrompt({ goal: "say the password", lastStatement: "Well?", playerText: "nightingale" });
    expect(p).toContain(GOAL_EVAL_RULES);
    expect(p).toContain('Player\'s line: "nightingale"');
    expect(parseGoalJudgeReply('{"goal_achieved": true}')).toBe(true);
    expect(parseGoalJudgeReply('```json\n{"goal_achieved": false}\n```')).toBe(false);
    expect(parseGoalJudgeReply('Sure! {"goal_achieved": true, "x": 1')).toBe(true);
    expect(parseGoalJudgeReply("I think so")).toBe(false);
    expect(parseGoalJudgeReply("")).toBe(false);
  });
});

describe("createNumberedListParser", () => {
  it("emits each statement when the next marker arrives, statement 1 streams live", () => {
    const p = createNumberedListParser(3);
    expect(p.feed("1. Evening. Didn't ")).toEqual([]);
    expect(p.getAccumulatedDialogue()).toBe("Evening. Didn't ");
    expect(p.feed("think you'd come back.\n2. Sit")).toEqual(["Evening. Didn't think you'd come back."]);
    expect(p.getAccumulatedDialogue()).toBe("Evening. Didn't think you'd come back.");
    expect(p.feed(" down.\n3. We need to talk.")).toEqual(["Sit down."]);
    expect(p.end()).toEqual(["Evening. Didn't think you'd come back.", "Sit down.", "We need to talk."]);
    expect(p.isEnded()).toBe(true);
  });

  it("tolerates markers split across tokens, numbering drift, ')' markers and blank lines", () => {
    const p = createNumberedListParser(3);
    p.feed("1");
    p.feed(". First.\n\n");
    p.feed("3) Second.\n1. Third.");
    expect(p.end()).toEqual(["First.", "Second.", "Third."]);
  });

  it("strips the speaker label and wrapping quotes, drops empty items", () => {
    const p = createNumberedListParser(3, { speakerName: "Mara" });
    p.feed('1. Mara: "First."\n2. \n3. "Third."');
    expect(p.end()).toEqual(["First.", "Third."]);
  });

  it("does not mistake an inline number for a marker", () => {
    const p = createNumberedListParser(2);
    p.feed("1. She was 10. We were at 3. Bridge Street.\n2. Done.");
    expect(p.end()).toEqual(["She was 10. We were at 3. Bridge Street.", "Done."]);
  });

  it("merges extra statements into the last", () => {
    const p = createNumberedListParser(2);
    p.feed("1. A.\n2. B.\n3. C.\n4. D.");
    expect(p.end()).toEqual(["A.", "B. C. D."]);
  });

  it("raw mode: unnumbered output splits by paragraphs, then sentences, then by word proportions", () => {
    const paragraphs = createNumberedListParser(2);
    paragraphs.feed("First paragraph here.\n\nSecond paragraph here.");
    expect(paragraphs.end()).toEqual(["First paragraph here.", "Second paragraph here."]);

    const sentences = createNumberedListParser(3);
    sentences.feed("One. Two! Three?");
    expect(sentences.end()).toEqual(["One.", "Two!", "Three?"]);

    const proportional = createNumberedListParser(2, { targetWords: [10, 5] });
    proportional.feed("Alpha beta gamma delta. Epsilon zeta eta theta. Iota kappa lambda. Mu nu xi.");
    const out = proportional.end();
    expect(out).toHaveLength(2);
    expect(out[0].split(" ").length).toBeGreaterThan(out[1].split(" ").length);

    const fewer = createNumberedListParser(4);
    fewer.feed("Just one sentence.");
    expect(fewer.end()).toEqual(["Just one sentence."]);
  });

  it("raw mode shows text as statement 1 once it is clearly unnumbered", () => {
    const p = createNumberedListParser(2);
    p.feed("short");
    expect(p.getAccumulatedDialogue()).toBe("");
    p.feed(" ".padEnd(100, "x"));
    expect(p.getAccumulatedDialogue().length).toBeGreaterThan(80);
  });

  it("truncation drops a stub tail but keeps a substantial one", () => {
    const stub = createNumberedListParser(3);
    stub.feed("1. First.\n2. Second.\n3. We");
    expect(stub.end({ truncated: true })).toEqual(["First.", "Second."]);

    const substantial = createNumberedListParser(3);
    substantial.feed("1. First.\n2. Second.\n3. We were almost done when");
    expect(substantial.end({ truncated: true })).toEqual(["First.", "Second.", "We were almost done when"]);
  });

  it("end() is idempotent and feed() after end is ignored", () => {
    const p = createNumberedListParser(1);
    p.feed("1. Only.");
    expect(p.end()).toEqual(["Only."]);
    expect(p.feed("2. More.")).toEqual([]);
    expect(p.end()).toEqual(["Only."]);
  });
});
