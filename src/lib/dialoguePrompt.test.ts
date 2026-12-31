import { describe, expect, it } from "vitest";
import {
  type AttributedEntry,
  PRIORITY_FRAMING,
  JSON_REMINDER,
  jsonReminder,
  INTERNAL_CARRY_SYSTEM,
  STYLE_MARKUP_SYSTEM,
  MAX_CONVERSATION_HISTORY,
  compressForPrompt,
  formatRecentExchanges,
  buildActiveSelectionSection,
  buildExchangesLeftSection,
  playerTurnLimit,
  assembleDialoguePrompt,
  buildInterjectionJudgePrompt,
  parseInterjectionVerdict,
  buildWheelFillPrompt,
  parseWheelFill,
  unquoteJsonString,
} from "./dialoguePrompt";

describe("playerTurnLimit", () => {
  it("is # max_exchanges, capped by an # after_exchanges: cut", () => {
    expect(playerTurnLimit(2)).toBe(2);
    expect(playerTurnLimit(5, 2)).toBe(2);
    expect(playerTurnLimit(2, 5)).toBe(2);
  });
  it("infinite is unlimited unless a cut bounds it", () => {
    expect(playerTurnLimit(-1)).toBeNull();
    expect(playerTurnLimit(-1, 4)).toBe(4);
  });
});

describe("buildExchangesLeftSection (# exchanges_aware:)", () => {
  const base = { aware: true, maxExchanges: 2, exchangeCount: 0 };
  it("opener: states the whole budget", () => {
    expect(buildExchangesLeftSection(base)).toBe(
      "⏳ Tries: The player gets 2 tries in this conversation. " +
        "Private pacing note: only mention the count if the 🎬 Scene Direction asks you to.\n\n",
    );
  });
  it("mid-conversation: used and left (singular/plural)", () => {
    expect(buildExchangesLeftSection({ ...base, exchangeCount: 1 })).toContain(
      "The player has used 1 of 2 tries; 1 left after this reply.",
    );
    expect(buildExchangesLeftSection({ ...base, maxExchanges: 1 })).toContain("The player gets 1 try");
  });
  it("last try", () => {
    expect(buildExchangesLeftSection({ ...base, exchangeCount: 2 })).toContain(
      "That was the player's last try (2 of 2).",
    );
  });
  it("empty without the tag, for infinite chats, and for speak-once beats", () => {
    expect(buildExchangesLeftSection({ ...base, aware: false })).toBe("");
    expect(buildExchangesLeftSection({ ...base, maxExchanges: -1 })).toBe("");
    expect(buildExchangesLeftSection({ ...base, maxExchanges: 0 })).toBe("");
  });
});

describe("unquoteJsonString", () => {
  it("strips one pair of wrapping quotes and the escapes inside", () => {
    expect(unquoteJsonString('"rest"')).toBe("rest");
    expect(unquoteJsonString('  "say \\"hi\\""  ')).toBe('say "hi"');
    expect(unquoteJsonString('"back\\\\slash"')).toBe("back\\slash");
  });

  it("leaves unquoted or partially quoted text alone", () => {
    expect(unquoteJsonString("rest")).toBe("rest");
    expect(unquoteJsonString('"unterminated')).toBe('"unterminated');
    expect(unquoteJsonString('"')).toBe('"');
    expect(unquoteJsonString("")).toBe("");
  });
});

const names: Record<string, string> = {
  guard: "Briggs",
  prisoner_b: "Vasquez",
};
const displayNameFor = (slot: string) => names[slot] ?? slot;

describe("formatRecentExchanges — single-party (legacy format)", () => {
  it("renders the exact legacy role-only format", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "Who runs the card game?", addressee: "guard" },
      { role: "assistant", content: "Ask Vasquez, not me.", speaker: "guard", addressee: "player" },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe('  👤 "Who runs the card game?"\n  🗨️ "Ask Vasquez, not me."');
  });

  it("passes system scene markers through unchanged", () => {
    const history: AttributedEntry[] = [
      { role: "system", content: "[Scene transition: yard]" },
      { role: "user", content: "Hello" },
    ];
    const out = formatRecentExchanges(history, { multiParty: false });
    expect(out).toBe('[Scene transition: yard]\n  👤 "Hello"');
  });

  it("compresses long content to 140 chars with ellipsis", () => {
    const long = "x".repeat(300);
    const out = formatRecentExchanges([{ role: "user", content: long }], { multiParty: false });
    expect(out).toBe(`  👤 "${"x".repeat(140)}..."`);
  });

  it("returns empty string for empty history", () => {
    expect(formatRecentExchanges([], { multiParty: false })).toBe("");
  });

  it("only includes the trailing `limit` entries", () => {
    const history: AttributedEntry[] = Array.from({ length: 10 }, (_, i) => ({
      role: "user",
      content: `msg ${i}`,
    }));
    const out = formatRecentExchanges(history, { multiParty: false, limit: 3 });
    expect(out.split("\n")).toHaveLength(3);
    expect(out).toContain("msg 9");
    expect(out).not.toContain("msg 6");
  });
});

describe("formatRecentExchanges — multi-party (attributed format)", () => {
  const history: AttributedEntry[] = [
    { role: "user", content: "Who runs the card game?", addressee: "guard" },
    { role: "assistant", content: "Ask Vasquez, not me.", speaker: "guard", addressee: "player" },
    { role: "user", content: "Well? Who runs it?", addressee: "prisoner_b" },
    { role: "assistant", content: "Maybe I do.", speaker: "prisoner_b", addressee: "player" },
  ];

  it("marks the prompted character's own lines as You (Name)", () => {
    const out = formatRecentExchanges(history, {
      multiParty: true,
      selfSlot: "guard",
      displayNameFor,
    });
    expect(out).toBe(
      [
        '  👤 Player (to Briggs): "Who runs the card game?"',
        '  🗨️ You (Briggs): "Ask Vasquez, not me."',
        '  👤 Player (to Vasquez): "Well? Who runs it?"',
        '  🗨️ Vasquez: "Maybe I do."',
      ].join("\n")
    );
  });

  it("omits (to X) when the addressee is the player", () => {
    const out = formatRecentExchanges(
      [{ role: "assistant", content: "Hi", speaker: "guard", addressee: "player" }],
      { multiParty: true, selfSlot: "prisoner_b", displayNameFor }
    );
    expect(out).toBe('  🗨️ Briggs: "Hi"');
  });

  it("shows (to X) on character-to-character lines (interjections)", () => {
    const out = formatRecentExchanges(
      [{ role: "assistant", content: "Leave him alone.", speaker: "prisoner_b", addressee: "guard" }],
      { multiParty: true, selfSlot: "guard", displayNameFor }
    );
    expect(out).toBe('  🗨️ Vasquez (to Briggs): "Leave him alone."');
  });

  it("renders unattributed assistant lines as Unknown", () => {
    const out = formatRecentExchanges([{ role: "assistant", content: "..." }], {
      multiParty: true,
      displayNameFor,
    });
    expect(out).toBe('  🗨️ Unknown: "..."');
  });

  it("passes system markers through in multi-party mode too", () => {
    const out = formatRecentExchanges(
      [{ role: "system", content: "[Scene transition: yard]" }],
      { multiParty: true, displayNameFor }
    );
    expect(out).toBe("[Scene transition: yard]");
  });
});

describe("formatRecentExchanges — witness scoping", () => {
  it("fixes the cross-scene leak: a character only sees their own scene", () => {
    // The reported bug: Cole (prisoner_a) in cell_a should not see the guard's
    // guard_post lines or its transition marker.
    const history: AttributedEntry[] = [
      { role: "user", content: "Who are you?", addressee: "guard", witnessSlots: ["guard"] },
      {
        role: "assistant",
        content: "Who the hell are you, anyway?",
        speaker: "guard",
        addressee: "player",
        witnessSlots: ["guard"],
      },
      { role: "system", content: "[Scene transition: cell_a]", witnessSlots: ["prisoner_a"] },
      {
        role: "assistant",
        content: "Whittling. Passes time.",
        speaker: "prisoner_a",
        addressee: "player",
        witnessSlots: ["prisoner_a"],
      },
    ];
    const out = formatRecentExchanges(history, {
      multiParty: false,
      selfSlot: "prisoner_a",
      witnessSlot: "prisoner_a",
    });
    expect(out).toContain("Whittling. Passes time.");
    expect(out).toContain("[Scene transition: cell_a]");
    expect(out).not.toContain("Who the hell are you");
    expect(out).not.toContain("guard_post");
  });

  it("always shows entries with undefined witnessSlots (legacy back-compat)", () => {
    const history: AttributedEntry[] = [{ role: "user", content: "legacy line" }];
    const out = formatRecentExchanges(history, { multiParty: false, witnessSlot: "prisoner_a" });
    expect(out).toBe('  👤 "legacy line"');
  });

  it("hides entries with an empty witnessSlots from everyone", () => {
    const history: AttributedEntry[] = [
      { role: "system", content: "[Scene transition: empty]", witnessSlots: [] },
    ];
    expect(
      formatRecentExchanges(history, { multiParty: false, witnessSlot: "guard" })
    ).toBe("");
  });

  it("applies the witness filter BEFORE the trailing-limit slice", () => {
    // Interleaved A/B; with limit 3 and witnessSlot A, the last 3 *A* entries
    // survive — proving filtering precedes the slice (not the other way round).
    const history: AttributedEntry[] = Array.from({ length: 10 }, (_, i) => ({
      role: "user" as const,
      content: `msg ${i}`,
      witnessSlots: [i % 2 === 0 ? "A" : "B"],
    }));
    const out = formatRecentExchanges(history, { multiParty: false, witnessSlot: "A", limit: 3 });
    expect(out.split("\n")).toHaveLength(3);
    expect(out).toContain("msg 4");
    expect(out).toContain("msg 6");
    expect(out).toContain("msg 8");
    expect(out).not.toContain("msg 9"); // B-witnessed
    expect(out).not.toContain("msg 2"); // A but outside the last 3
  });

  it("a mid-scene joiner only sees lines from after they joined", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "before join", addressee: "guard", witnessSlots: ["guard"] },
      {
        role: "user",
        content: "after join",
        addressee: "guard",
        witnessSlots: ["guard", "prisoner_b"],
      },
    ];
    const out = formatRecentExchanges(history, {
      multiParty: true,
      selfSlot: "prisoner_b",
      witnessSlot: "prisoner_b",
      displayNameFor,
    });
    expect(out).toContain("after join");
    expect(out).not.toContain("before join");
  });

  it("does no filtering when witnessSlot is omitted (judge path)", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "only-guard line", witnessSlots: ["guard"] },
      { role: "assistant", content: "only-cole line", speaker: "prisoner_a", witnessSlots: ["prisoner_a"] },
    ];
    const out = formatRecentExchanges(history, { multiParty: false });
    expect(out).toContain("only-guard line");
    expect(out).toContain("only-cole line");
  });

  it("preserves the byte-identical legacy format for surviving entries", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "Who runs the card game?", addressee: "guard", witnessSlots: ["guard"] },
      {
        role: "assistant",
        content: "Ask Vasquez, not me.",
        speaker: "guard",
        addressee: "player",
        witnessSlots: ["guard"],
      },
    ];
    const out = formatRecentExchanges(history, {
      multiParty: false,
      selfSlot: "guard",
      witnessSlot: "guard",
    });
    expect(out).toBe('  👤 "Who runs the card game?"\n  🗨️ "Ask Vasquez, not me."');
  });
});

describe("formatRecentExchanges — navigation choices", () => {
  it("renders a navigation choice as an action (single-party)", () => {
    const out = formatRecentExchanges(
      [{ role: "user", content: "Visit Cole in cell block A", inputMode: "choice", navigation: true }],
      { multiParty: false, selfSlot: "guard" }
    );
    expect(out).toBe("  👤 (action) Visit Cole in cell block A");
  });

  it("renders a navigation choice as an action (multi-party)", () => {
    const out = formatRecentExchanges(
      [{ role: "user", content: "Go to the yard", inputMode: "choice", navigation: true, addressee: "guard" }],
      { multiParty: true, selfSlot: "guard", displayNameFor }
    );
    expect(out).toBe("  👤 Player (action): Go to the yard");
  });

  it("keeps a non-navigation choice/typed line as quoted speech", () => {
    const out = formatRecentExchanges(
      [{ role: "user", content: "Ask about the card game", inputMode: "choice" }],
      { multiParty: false }
    );
    expect(out).toBe('  👤 "Ask about the card game"');
  });
});

describe("formatRecentExchanges — private-thought carry-over", () => {
  // The prompted character's most recent own line carries its `internal` as a
  // "💭 You are thinking:" line beneath it; nothing else ever does.
  it("adds the thought line under the own line in single-party mode", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "Who runs the card game?", addressee: "guard" },
      {
        role: "assistant",
        content: "Ask Vasquez, not me.",
        speaker: "guard",
        addressee: "player",
        internal: "He's fishing. Give him nothing.",
      },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe(
      '  👤 "Who runs the card game?"\n  🗨️ "Ask Vasquez, not me."\n  💭 You are thinking: He\'s fishing. Give him nothing.'
    );
  });

  it("renders no thought when the caller passes no selfSlot (judge / wheel contract)", () => {
    const history: AttributedEntry[] = [
      { role: "assistant", content: "Ask Vasquez, not me.", speaker: "guard", internal: "secret" },
    ];
    expect(formatRecentExchanges(history, { multiParty: false })).toBe('  🗨️ "Ask Vasquez, not me."');
    expect(formatRecentExchanges(history, { multiParty: true, displayNameFor })).toBe(
      '  🗨️ Briggs: "Ask Vasquez, not me."'
    );
  });

  it("annotates You (Name) in multi-party mode but never another character's thought", () => {
    const history: AttributedEntry[] = [
      { role: "assistant", content: "Ask Vasquez, not me.", speaker: "guard", addressee: "player", internal: "He's fishing." },
      { role: "assistant", content: "Maybe I do.", speaker: "prisoner_b", addressee: "player", internal: "Briggs is sweating." },
    ];
    const asGuard = formatRecentExchanges(history, { multiParty: true, selfSlot: "guard", displayNameFor });
    expect(asGuard).toBe(
      '  🗨️ You (Briggs): "Ask Vasquez, not me."\n  💭 You are thinking: He\'s fishing.\n  🗨️ Vasquez: "Maybe I do."'
    );
    expect(asGuard).not.toContain("Briggs is sweating");

    const asVasquez = formatRecentExchanges(history, { multiParty: true, selfSlot: "prisoner_b", displayNameFor });
    expect(asVasquez).toBe(
      '  🗨️ Briggs: "Ask Vasquez, not me."\n  🗨️ You (Vasquez): "Maybe I do."\n  💭 You are thinking: Briggs is sweating.'
    );
    expect(asVasquez).not.toContain("He's fishing");
  });

  it("annotates only the MOST RECENT own line, even when older ones recorded a thought", () => {
    const history: AttributedEntry[] = [
      { role: "assistant", content: "First.", speaker: "guard", addressee: "player", internal: "older thought" },
      { role: "user", content: "And?", addressee: "guard" },
      { role: "assistant", content: "Second.", speaker: "guard", addressee: "player", internal: "newer thought" },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe('  🗨️ "First."\n  👤 "And?"\n  🗨️ "Second."\n  💭 You are thinking: newer thought');
  });

  it("renders nothing when the most recent own line has no thought — no fallback to an older one", () => {
    const history: AttributedEntry[] = [
      { role: "assistant", content: "First.", speaker: "guard", addressee: "player", internal: "older thought" },
      { role: "assistant", content: "Second.", speaker: "guard", addressee: "player" },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe('  🗨️ "First."\n  🗨️ "Second."');
  });

  it("compresses the thought to 120 chars", () => {
    const history: AttributedEntry[] = [
      { role: "assistant", content: "Hm.", speaker: "guard", addressee: "player", internal: "y".repeat(200) },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe(`  🗨️ "Hm."\n  💭 You are thinking: ${"y".repeat(120)}...`);
  });

  it("is byte-identical to the plain form when no entry has a thought", () => {
    const history: AttributedEntry[] = [
      { role: "user", content: "Who runs the card game?", addressee: "guard" },
      { role: "assistant", content: "Ask Vasquez, not me.", speaker: "guard", addressee: "player", internal: undefined },
    ];
    const out = formatRecentExchanges(history, { multiParty: false, selfSlot: "guard" });
    expect(out).toBe('  👤 "Who runs the card game?"\n  🗨️ "Ask Vasquez, not me."');
  });

  it("never reaches the interjection judge or the wheel fill", () => {
    const thoughtful: AttributedEntry[] = [
      { role: "user", content: "Vasquez has been cheating, right?", addressee: "guard" },
      { role: "assistant", content: "Wouldn't know.", speaker: "guard", addressee: "player", internal: "Of course he has." },
    ];
    const judge = buildInterjectionJudgePrompt({
      lastExchange: thoughtful,
      bystanders: [{ slot: "prisoner_b", displayName: "Vasquez", topics: ["cards"] }],
      displayNameFor,
    });
    expect(judge).not.toContain("You are thinking");
    expect(judge).not.toContain("Of course he has");

    const wheel = buildWheelFillPrompt({
      axes: { x: ["Back off", "Press"] },
      recent: thoughtful,
      multiParty: false,
      hints: [],
      choices: [],
      fillPositions: ["left"],
    });
    expect(wheel).not.toContain("You are thinking");
    expect(wheel).not.toContain("Of course he has");
  });
});

describe("jsonReminder", () => {
  it("the no-goal reminder is JSON_REMINDER and asks for dialogue, internal, expression", () => {
    expect(jsonReminder({ goal: false })).toBe(JSON_REMINDER);
    expect(JSON_REMINDER).toContain('"dialogue"');
    expect(JSON_REMINDER).toContain('"internal"');
    expect(JSON_REMINDER).toContain('"expression"');
    expect(JSON_REMINDER).not.toContain("goal_achieved");
  });

  it("the goal reminder adds goal_achieved SECOND — after dialogue, before the free-text internal", () => {
    const r = jsonReminder({ goal: true });
    expect(r).toContain('"goal_achieved": true/false');
    expect(r.indexOf('"dialogue"')).toBeLessThan(r.indexOf('"goal_achieved"'));
    expect(r.indexOf('"goal_achieved"')).toBeLessThan(r.indexOf('"internal"'));
    expect(r.indexOf('"internal"')).toBeLessThan(r.indexOf('"expression"'));
  });

  it("INTERNAL_CARRY_SYSTEM teaches the 💭 You are thinking line", () => {
    expect(INTERNAL_CARRY_SYSTEM).toContain("💭 You are thinking:");
    expect(INTERNAL_CARRY_SYSTEM).toContain('"internal"');
  });
});

describe("buildActiveSelectionSection", () => {
  it("makes a matching active selection authoritative without leaking the visual prompt", () => {
    const out = buildActiveSelectionSection(
      {
        soldier_outfit: "cover_fire",
        soldier_outfit_label: "soldier crouched behind rubble, rifle raised",
        soldier_request_outcome: "substitute",
        soldier_request_outfit: "cover_fire",
        soldier_request_label: "Suppressing fire",
        soldier_request_reason: "It is the closest available action.",
      },
      "soldier"
    );

    expect(out).toContain("Active Authored Selection — AUTHORITATIVE");
    expect(out).toContain("Selected option: Suppressing fire");
    expect(out).toContain("replaces the earlier request");
    expect(out).not.toContain("soldier crouched");
    expect(out).not.toContain("closest available action");
  });

  it("suppresses a stale request after another outfit becomes active", () => {
    expect(
      buildActiveSelectionSection(
        {
          host_outfit: "casual",
          host_request_outcome: "exact",
          host_request_outfit: "formal",
          host_request_label: "Charcoal dinner suit",
        },
        "host"
      )
    ).toBe("");
  });
});

describe("assembleDialoguePrompt", () => {
  it("concatenates sections in order and reports diagnostics", () => {
    const { prompt, diagnostics } = assembleDialoguePrompt([
      { name: "Priority Framing", text: PRIORITY_FRAMING },
      { name: "Direction & Tone", text: "" },
      { name: "Delivery", text: "🗣 Delivery: x\n\n" },
      { name: "JSON Reminder", text: JSON_REMINDER },
    ]);
    expect(prompt).toBe(PRIORITY_FRAMING + "🗣 Delivery: x\n\n" + JSON_REMINDER);
    expect(diagnostics).toHaveLength(4);
    expect(diagnostics[1]).toEqual({
      name: "Direction & Tone",
      included: false,
      chars: 0,
      approxTokens: 0,
    });
    expect(diagnostics[2].included).toBe(true);
    expect(diagnostics[2].chars).toBe("🗣 Delivery: x\n\n".length);
  });
});

describe("compressForPrompt", () => {
  it("normalizes whitespace and truncates", () => {
    expect(compressForPrompt("a   b\n\nc", 100)).toBe("a b c");
    expect(compressForPrompt("abcdef", 3)).toBe("abc...");
  });
});

describe("constants", () => {
  it("history cap is 35", () => {
    expect(MAX_CONVERSATION_HISTORY).toBe(35);
  });
});

describe("buildInterjectionJudgePrompt", () => {
  it("contains slot descriptions and topics — never personality text", () => {
    const prompt = buildInterjectionJudgePrompt({
      lastExchange: [
        { role: "user", content: "Vasquez has been cheating, right?", addressee: "guard" },
        { role: "assistant", content: "Wouldn't know.", speaker: "guard", addressee: "player" },
      ],
      bystanders: [
        {
          slot: "prisoner_b",
          displayName: "Vasquez",
          description: "Fast-talking female card-shark prisoner in cell block B.",
          topics: ["cards", "cigarettes"],
        },
      ],
      displayNameFor,
    });
    expect(prompt).toContain("- prisoner_b (Vasquez): Fast-talking female card-shark prisoner in cell block B. Topics: cards, cigarettes");
    expect(prompt).toContain('👤 Player (to Briggs): "Vasquez has been cheating, right?"');
    expect(prompt).toContain('🗨️ Briggs: "Wouldn\'t know."');
    expect(prompt).toContain("Should anyone interject?");
  });

  it("omits description/topics segments when absent", () => {
    const prompt = buildInterjectionJudgePrompt({
      lastExchange: [{ role: "user", content: "hey" }],
      bystanders: [{ slot: "prisoner_a", displayName: "Cole", topics: [] }],
    });
    expect(prompt).toContain("- prisoner_a (Cole)");
    expect(prompt).not.toContain("Topics:");
  });
});

describe("parseInterjectionVerdict", () => {
  const valid = ["prisoner_b", "prisoner_a"];

  it("accepts a valid yes verdict", () => {
    const v = parseInterjectionVerdict(
      '{"interject": true, "who": "prisoner_b", "reason": "She was accused of cheating."}',
      valid
    );
    expect(v).toEqual({
      interject: true,
      who: "prisoner_b",
      reason: "She was accused of cheating.",
    });
  });

  it("strips code fences", () => {
    const v = parseInterjectionVerdict(
      '```json\n{"interject": true, "who": "prisoner_a", "reason": "x"}\n```',
      valid
    );
    expect(v.interject).toBe(true);
    expect(v.who).toBe("prisoner_a");
  });

  it("rejects hallucinated slots", () => {
    const v = parseInterjectionVerdict(
      '{"interject": true, "who": "warden", "reason": "x"}',
      valid
    );
    expect(v).toEqual({ interject: false });
  });

  it("defaults to silence on malformed JSON", () => {
    expect(parseInterjectionVerdict("not json at all", valid)).toEqual({ interject: false });
  });

  it("treats explicit no as silence", () => {
    expect(
      parseInterjectionVerdict('{"interject": false, "who": null, "reason": ""}', valid)
    ).toEqual({ interject: false });
  });
});

describe("STYLE_MARKUP_SYSTEM", () => {
  it("teaches the three built-in voice delimiters", () => {
    expect(STYLE_MARKUP_SYSTEM).toContain("!!");
    expect(STYLE_MARKUP_SYSTEM).toContain("((");
    expect(STYLE_MARKUP_SYSTEM).toContain("[[");
  });

  it("restricts the markup to spoken dialogue only", () => {
    expect(STYLE_MARKUP_SYSTEM.toLowerCase()).toContain("dialogue");
    expect(STYLE_MARKUP_SYSTEM.toLowerCase()).toContain("never");
  });
});

describe("wheel fill (P5c)", () => {
  it("buildWheelFillPrompt lists axes, hints, choices, and fill positions", () => {
    const prompt = buildWheelFillPrompt({
      axes: { x: ["Back off", "Press"], y: ["Hostile", "Sympathetic"] },
      mood: "tense",
      topics: ["the alibi"],
      beat: "The broker makes an offer.",
      recent: [],
      multiParty: false,
      hints: [{ position: "up", hint: "soften them up" }],
      choices: [{ index: 2, text: "Leave the room" }],
      fillPositions: ["left", "down_left"],
    });
    expect(prompt).toContain("X = Back off (left) ↔ Press (right)");
    expect(prompt).toContain("Mood: tense");
    expect(prompt).toContain("- up (Sympathetic): soften them up");
    expect(prompt).toContain('index 2: "Leave the room"');
    expect(prompt).toContain("- down_left (Back off + Hostile)");
    expect(prompt).toContain("JSON only.");
  });

  it("parseWheelFill filters invalid positions/indexes and strips fences", () => {
    const raw = [
      "```json",
      JSON.stringify({
        fill: [
          { position: "LEFT", text: "No. We're done here." },
          { position: "middle", text: "invalid position" },
          { position: "left", text: "duplicate position" },
          { position: "down_left", text: "", sentiment: "disagree" },
        ],
        choices: [
          { index: 2, position: "right" },
          { index: 9, position: "left" },
          { index: 2, position: "up" },
        ],
      }),
      "```",
    ].join("\n");
    const parsed = parseWheelFill(raw, {
      positions: ["left", "down_left"],
      choiceIndexes: [2],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.fill).toEqual([{ position: "left", text: "No. We're done here.", sentiment: undefined }]);
    expect(parsed!.choices).toEqual([{ index: 2, position: "right" }]);
  });

  it("parseWheelFill returns null on unparseable output (wheel keeps concrete segments)", () => {
    expect(parseWheelFill("total garbage", { positions: [], choiceIndexes: [] })).toBeNull();
  });
});
