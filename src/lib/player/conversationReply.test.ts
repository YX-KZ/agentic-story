import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Character, StreamDonePayload } from "$lib/bridge";

// Mock the bridge so no Tauri IPC fires; each test scripts the LLM stream
// (reply) and completion (interjection judge/generation) results.
vi.mock("$lib/bridge", () => ({
  streamCompletion: vi.fn(),
  simpleCompletion: vi.fn(async () => "no"),
  storeDialogue: vi.fn(async () => {}),
}));

import { streamCompletion, simpleCompletion, storeDialogue } from "$lib/bridge";
import { characterReplyFormat } from "$lib/llmSchemas";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import {
  createConversationReply,
  type ConversationReplyCtx,
} from "./conversationReply";
import { createShownLines } from "./shownLines";
import type { AttributedEntry } from "$lib/dialoguePrompt";

function makeCharacter(name: string): Character {
  return {
    id: name.toLowerCase(),
    path: `/characters/${name.toLowerCase()}`,
    images: [],
    definition: { name, temperature: 0.7 },
  } as unknown as Character;
}

function doneResult(fullText: string, cancelled = false): StreamDonePayload {
  return { text: fullText, fullText, durationMs: 10, cancelled } as unknown as StreamDonePayload;
}

/** A stream handle whose onDone fires immediately with the scripted text. */
function scriptStream(fullText: string, cancelled = false) {
  vi.mocked(streamCompletion).mockResolvedValue({
    onToken: () => {},
    onDone: (cb: (r: StreamDonePayload) => void) => cb(doneResult(fullText, cancelled)),
    onError: () => {},
    onSlow: () => {},
  } as never);
}

interface HarnessState {
  pipelineEpoch: number;
  generationSession: number;
  dialogueBeat: {
    beat?: string;
    goal?: string;
    goalChoice?: string;
    exchangesAware?: boolean;
    afterExchanges?: { count: number; knot: string };
  };
  exchangeCount: number;
  maxExchanges: number;
  /** A `...` follows the conversation (1.13). */
  conversationPauseActive: boolean;
  /** settlePausedConversation calls: the goal choice passed ("" = none). */
  settled: string[];
  choices: Array<{ text: string }>;
  engineChoices: Array<{ text: string }>;
  canContinue: boolean;
  isPastMaxExchanges: boolean;
  conversationHistory: AttributedEntry[];
  scoringConversation: AttributedEntry[];
  addressableSlots: string[];
  perSlotBeats: Record<string, string>;
  interjectionLatch: boolean;
  pendingGoalChoiceIndex: number | null;
  /** The scene's write gate (# no_memory: / # memory_store: off = false). */
  memoryWriteEnabled: boolean;
  /** Runs while a line is being revealed — the place to script a supersede. */
  duringReveal: (() => void) | null;
  // written state
  isStreaming: boolean | null;
  conversationReplyInFlight: boolean | null;
  thinkingSpeaker: string | null;
  displaySpeakerOverride: string | null;
  currentText: string;
  waitingForInput: boolean | null;
  waitingForContinue: boolean | null;
  flowState: string | null;
  scoringAppliedForBeat: boolean;
  pendingPlayerAcknowledgment: string | null;
  calls: string[];
}

function makeHarness(overrides: Partial<HarnessState> = {}) {
  const state: HarnessState = {
    pipelineEpoch: 1,
    generationSession: 1,
    dialogueBeat: { beat: "greet the player" },
    exchangeCount: 1,
    maxExchanges: 3,
    conversationPauseActive: false,
    settled: [],
    choices: [],
    engineChoices: [],
    canContinue: false,
    isPastMaxExchanges: false,
    conversationHistory: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi", speaker: "sarah" },
    ],
    scoringConversation: [],
    addressableSlots: ["sarah"],
    perSlotBeats: {},
    interjectionLatch: false,
    pendingGoalChoiceIndex: null,
    memoryWriteEnabled: true,
    duringReveal: null,
    isStreaming: null,
    conversationReplyInFlight: null,
    thinkingSpeaker: "sarah",
    displaySpeakerOverride: null,
    currentText: "",
    waitingForInput: null,
    waitingForContinue: null,
    flowState: null,
    scoringAppliedForBeat: false,
    pendingPlayerAcknowledgment: null,
    calls: [],
    ...overrides,
  };

  const characters: Record<string, Character> = {
    sarah: makeCharacter("Sarah"),
    viktor: makeCharacter("Viktor"),
  };

  const engine = {
    getStoryVariables: () => ({}),
    getMetadata: () => ({}),
    getChoices: () => state.engineChoices,
    canContinue: () => state.canContinue,
    getCharacterSlots: () => [
      { name: "sarah", description: "a detective" },
      { name: "viktor", description: "a fixer" },
    ],
  } as never;

  // The real "a line was shown" helper, wired to the harness: the reply
  // pipeline records through it, so storeDialogue (mocked) and the history
  // below see exactly what the app would write.
  const shown = createShownLines({
    getMemorySessionId: () => "mem-session",
    memoryWriteEnabled: () => state.memoryWriteEnabled,
    listWitnesses: () => ["player", "sarah"],
    markParticipants: () => {},
    getAddressableSlots: () => state.addressableSlots,
    resolveToCharacterDisplayName: (s) => characters[s]?.definition.name ?? s,
    pushConversationHistory: (entry) => {
      state.conversationHistory = [...state.conversationHistory, entry];
      state.calls.push(`history:${entry.speaker}`);
    },
  });

  const ctx: ConversationReplyCtx = {
    getEngine: () => engine,
    getCurrentTags: () => ({ speaker: "sarah" }),
    getCharacterSlots: () => ({ slots: {} }),
    getPerSlotBeats: () => state.perSlotBeats,
    getGenerationSession: () => state.generationSession,
    getPipelineEpoch: () => state.pipelineEpoch,
    getDialogueBeat: () => state.dialogueBeat,
    getConversationHistory: () => state.conversationHistory,
    getIsMultiPartyScene: () => state.addressableSlots.length >= 2,
    getAddressableSlots: () => state.addressableSlots,
    getChoices: () => state.choices as never,
    getExchangeCount: () => state.exchangeCount,
    getMaxExchanges: () => state.maxExchanges,
    getIsPastMaxExchanges: () => state.isPastMaxExchanges,
    getConversationPauseActive: () => state.conversationPauseActive,
    settlePausedConversation: (goalChoice) => {
      state.calls.push("settlePausedConversation");
      state.settled.push(goalChoice ?? "");
      state.conversationPauseActive = false;
      state.waitingForInput = false;
      state.waitingForContinue = true;
      state.flowState = "IDLE";
    },
    getScoringConfig: () => null,
    getScoringConversation: () => state.scoringConversation,
    setScoringConversation: (v) => {
      state.scoringConversation = v;
    },
    getScoringAppliedForBeat: () => state.scoringAppliedForBeat,
    setScoringAppliedForBeat: (v) => {
      state.scoringAppliedForBeat = v;
    },
    getPendingGoalChoiceIndex: () => state.pendingGoalChoiceIndex,
    setPendingGoalChoiceIndex: (v) => {
      state.pendingGoalChoiceIndex = v;
    },
    getPendingProseLinesCount: () => 0,
    getInputDisabled: () => false,
    getInterjectionFiredThisExchange: () => state.interjectionLatch,
    setInterjectionFiredThisExchange: (v) => {
      state.interjectionLatch = v;
    },
    isMonologueActive: () => false,
    setConversationReplyInFlight: (v) => {
      state.conversationReplyInFlight = v;
    },
    setThinkingSpeaker: (v) => {
      state.thinkingSpeaker = v;
    },
    setDisplaySpeakerOverride: (v) => {
      state.displaySpeakerOverride = v;
    },
    setIsStreaming: (v) => {
      state.isStreaming = v;
    },
    setDisplayedText: () => {},
    setCurrentText: (v) => {
      state.currentText = v;
    },
    setActiveStreamParser: () => {},
    setActiveLlmStream: () => {},
    setPendingPlayerAcknowledgment: (v) => {
      state.pendingPlayerAcknowledgment = v;
    },
    setWaitingForContinue: (v) => {
      state.waitingForContinue = v;
    },
    setWaitingForInput: (v) => {
      state.waitingForInput = v;
    },
    setFlowState: (s) => {
      state.flowState = s;
    },
    textReveal: {
      onSkip: null,
      startLiveReveal: () => {},
      finishLiveReveal: async () => {
        state.duringReveal?.();
      },
      streamText: async () => {
        state.calls.push("streamText");
        state.duringReveal?.();
      },
    },
    dialogueSlots: {
      slotFor: () => 3,
      noteUse: () => {},
      logStreamDiagnostics: () => {},
    },
    memoryRecall: {
      retrievePreviousMemories: async () => "",
      consumeDirectorsRecall: () => "",
    },
    getCharacterForSpeaker: (speaker) => (speaker ? characters[speaker] ?? null : null),
    getDisplayNameForSlot: (slot) => characters[slot]?.definition.name ?? slot,
    getCharacterPromptForSpeaker: async () => "SYSTEM_PROMPT",
    effectiveMemoryScope: () => "none",
    stampScene: (speaker) => shown.stampScene(speaker),
    commitCharacterLine: (line) => shown.commitCharacterLine(line),
    buildStatsSection: () => "",
    resolvePlayerIdentity: async () => ({
      callName: null,
      nameSource: null,
      pronouns: null,
      persona: null,
      beliefName: null,
      truthName: null,
    }),
    getStandingDirection: () => "",
    shouldRevealAfterGeneration: () => true,
    stackCurrentUtterance: () => state.calls.push("stack"),
    showNextPendingProse: async () => {
      state.calls.push("prose");
    },
    advanceStory: async () => {
      state.calls.push("advance");
    },
    focusInput: () => state.calls.push("focus"),
    maybeStartSpeculation: () => state.calls.push("speculate"),
    evaluateAndApplyScoring: async () => {
      state.calls.push("score");
    },
  };

  return { ctx, state, reply: createConversationReply(ctx) };
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.mocked(streamCompletion).mockReset();
  vi.mocked(simpleCompletion).mockReset().mockResolvedValue("no");
  vi.mocked(storeDialogue).mockReset().mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("generateResponseToInput — a `...` after the conversation (1.13)", () => {
  it("out of exchanges: scores, then waits for the `...` tap instead of moving on", async () => {
    scriptStream('{"dialogue": "Hmm..."}');
    const { state, ctx, reply } = makeHarness({
      conversationPauseActive: true,
      isPastMaxExchanges: true,
      canContinue: true,
    });
    ctx.getScoringConfig = () => ({ enabled: true, hints: "x", scoreVar: "s", scoreHidden: false, scoreLabel: "Score" });

    await reply.generateResponseToInput("roses are red");

    expect(state.calls).toContain("score");
    expect(state.calls).toContain("settlePausedConversation");
    expect(state.calls.indexOf("score")).toBeLessThan(state.calls.indexOf("settlePausedConversation"));
    expect(state.calls).not.toContain("advance");
    expect(state.waitingForContinue).toBe(true);
    expect(state.waitingForInput).toBe(false);
  });

  it("exchanges left: the conversation stays open (no settle, input back)", async () => {
    scriptStream('{"dialogue": "Clock is ticking."}');
    const { state, reply } = makeHarness({ conversationPauseActive: true, isPastMaxExchanges: false });

    await reply.generateResponseToInput("right now?");

    expect(state.calls).not.toContain("settlePausedConversation");
    expect(state.waitingForInput).toBe(true);
  });

  it("a goal met before the `...`: its button lies past the pause, so the goal choice rides the settle", async () => {
    scriptStream('{"dialogue": "Fine, I will show you.", "goal_achieved": true}');
    const { state, reply } = makeHarness({
      conversationPauseActive: true,
      dialogueBeat: { beat: "negotiate", goal: "agree to see the vault", goalChoice: "Agree to see the vault" },
      engineChoices: [],
    });

    await reply.generateResponseToInput("ok, show me the vault");

    expect(state.settled).toEqual(["Agree to see the vault"]);
    expect(state.pendingGoalChoiceIndex).toBeNull();
    expect(state.currentText).toBe("Fine, I will show you.");
  });

  it("no `...`: out of exchanges with no choices still moves on by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    scriptStream('{"dialogue": "We are done."}');
    const { state, reply } = makeHarness({ isPastMaxExchanges: true, canContinue: true });

    await reply.generateResponseToInput("bye");

    expect(state.calls).toContain("advance");
    expect(state.calls).not.toContain("settlePausedConversation");
  });
});

describe("generateResponseToInput — # exchanges_aware: (1.13)", () => {
  it("tells the scripted speaker how many tries are left, late in the prompt", async () => {
    scriptStream('{"dialogue": "One more shot."}');
    const { reply } = makeHarness({
      dialogueBeat: { beat: "poem challenge", exchangesAware: true },
      exchangeCount: 1,
      maxExchanges: 2,
    });

    await reply.generateResponseToInput("right now?");

    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).toContain("⏳ Tries: The player has used 1 of 2 tries; 1 left after this reply.");
    // After Recent Exchanges, before the player's message — the volatile tail.
    expect(prompt.indexOf("⏳ Tries:")).toBeGreaterThan(prompt.indexOf("🗒 Recent Exchanges:"));
    expect(prompt.indexOf("⏳ Tries:")).toBeLessThan(prompt.indexOf("🧑 Player:"));
  });

  it("an # after_exchanges: cut caps the budget; the last try says so", async () => {
    scriptStream('{"dialogue": "Hmm..."}');
    const { reply } = makeHarness({
      dialogueBeat: { beat: "x", exchangesAware: true, afterExchanges: { count: 2, knot: "next" } },
      exchangeCount: 2,
      maxExchanges: 5,
    });

    await reply.generateResponseToInput("done");

    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).toContain("⏳ Tries: That was the player's last try (2 of 2).");
  });

  it("is absent without the tag, and for a turned-to bystander", async () => {
    scriptStream('{"dialogue": "Sure."}');
    const plain = makeHarness({ maxExchanges: 2 });
    await plain.reply.generateResponseToInput("hi");
    expect(vi.mocked(streamCompletion).mock.calls[0][0] as string).not.toContain("⏳ Tries:");

    vi.mocked(streamCompletion).mockReset();
    scriptStream('{"dialogue": "Who, me?"}');
    const turnTo = makeHarness({
      dialogueBeat: { beat: "x", exchangesAware: true },
      addressableSlots: ["sarah", "viktor"],
    });
    await turnTo.reply.generateResponseToInput("viktor, thoughts?", "viktor");
    expect(vi.mocked(streamCompletion).mock.calls[0][0] as string).not.toContain("⏳ Tries:");
  });
});

describe("generateResponseToInput", () => {
  it("commits a JSON reply: history, memory store, re-enabled input, re-speculation", async () => {
    scriptStream('{"dialogue": "Hello there.", "internal": "Finally, company.", "expression": "warm"}');
    const { state, reply } = makeHarness();

    await reply.generateResponseToInput("hi sarah");

    expect(state.currentText).toBe("Hello there.");
    // The private thought rides on the history entry (for the next prompt) and
    // on the memory frame (for later recall).
    expect(state.conversationHistory.at(-1)).toMatchObject({
      role: "assistant",
      content: "Hello there.",
      speaker: "sarah",
      addressee: "player",
      internal: "Finally, company.",
    });
    expect(storeDialogue).toHaveBeenCalledTimes(1);
    expect(vi.mocked(storeDialogue).mock.calls[0][1]).toMatchObject({
      speaker: "Sarah",
      text: "Hello there.",
      internal: "Finally, company.",
      expression: "warm",
    });
    // No goal on this beat → the reply shape never mentions goal_achieved.
    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).not.toContain("goal_achieved");
    expect(prompt).toContain('"internal"');
    // …and the offered grammar describes that same goal-less shape, dialogue first.
    const opts = vi.mocked(streamCompletion).mock.calls[0][4] as { responseFormat?: unknown };
    expect(opts.responseFormat).toEqual(characterReplyFormat({ goal: false }));
    expect(JSON.stringify(opts.responseFormat)).not.toContain("goal_achieved");
    expect(state.waitingForInput).toBe(true);
    expect(state.conversationReplyInFlight).toBe(false);
    expect(state.flowState).toBe("IDLE");
    expect(state.calls).toContain("focus");
    expect(state.calls).toContain("speculate");
  });

  it("pauses on a goal-achieved reply and defers the matched choice", async () => {
    scriptStream('{"dialogue": "Then it is settled.", "goal_achieved": true, "internal": "At last."}');
    const { state, reply } = makeHarness({
      dialogueBeat: { beat: "negotiate", goal: "agree to proceed", goalChoice: "proceed" },
      engineChoices: [{ text: "Proceed to the gate" }, { text: "Walk away" }],
    });

    await reply.generateResponseToInput("yes, let's proceed");

    // One reply shape per message: the goal-aware reminder asks for
    // goal_achieved exactly once, and the rubric no longer repeats it.
    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).toContain("GoalEval(required):");
    expect(prompt.split('"goal_achieved"')).toHaveLength(2);
    expect(prompt).not.toContain("Respond with JSON (dialogue first)");
    expect(prompt.indexOf('"goal_achieved"')).toBeLessThan(prompt.indexOf('"internal"'));
    // The grammar asks for goal_achieved too, in the same position: dialogue,
    // goal_achieved, then the private fields.
    const opts = vi.mocked(streamCompletion).mock.calls[0][4] as { responseFormat?: unknown };
    expect(opts.responseFormat).toEqual(characterReplyFormat({ goal: true }));
    const schema = characterReplyFormat({ goal: true }).json_schema.schema as { properties: object; required: string[] };
    expect(Object.keys(schema.properties)).toEqual(["dialogue", "goal_achieved", "internal", "expression"]);
    expect(schema.required).toContain("goal_achieved");

    expect(state.conversationHistory.at(-1)).toMatchObject({ internal: "At last." });
    expect(state.pendingGoalChoiceIndex).toBe(0);
    expect(state.waitingForContinue).toBe(true);
    expect(state.waitingForInput).toBe(false);
    expect(state.scoringAppliedForBeat).toBe(true);
    expect(state.pendingPlayerAcknowledgment).toBe("yes, let's proceed");
    expect(state.calls).not.toContain("speculate"); // paused, not resumed
  });

  it("discards a superseded reply: nothing stored, nothing pushed", async () => {
    const { state, reply } = makeHarness();
    const historyBefore = state.conversationHistory.length;
    // The supersede happens while the stream is being awaited.
    vi.mocked(streamCompletion).mockImplementation(async () => {
      state.pipelineEpoch = 2;
      return {
        onToken: () => {},
        onDone: (cb: (r: StreamDonePayload) => void) => cb(doneResult('{"dialogue": "late"}')),
        onError: () => {},
        onSlow: () => {},
      } as never;
    });

    await reply.generateResponseToInput("hello?");

    expect(storeDialogue).not.toHaveBeenCalled();
    expect(state.conversationHistory).toHaveLength(historyBefore);
    expect(state.conversationReplyInFlight).toBe(false);
    expect(state.thinkingSpeaker).toBeNull();
  });

  it("stays streaming from stream end until the reveal finishes (no rail \"Thinking...\" flash)", async () => {
    scriptStream('{"dialogue": "Hello there."}');
    const { state, reply } = makeHarness();
    // The LLM is done but the typewriter is still typing: the reply is in
    // flight, so a dropped isStreaming shows the status rail's "Thinking...".
    let streamingDuringReveal: boolean | null = null;
    state.duringReveal = () => {
      streamingDuringReveal = state.isStreaming;
    };

    await reply.generateResponseToInput("hi sarah");

    expect(streamingDuringReveal).toBe(true);
  });

  it("a reply cut off DURING its reveal is never recorded (choice pick / timer divert mid-typing)", async () => {
    scriptStream('{"dialogue": "I was going to tell you everything.", "internal": "Too late."}');
    const { state, reply } = makeHarness();
    const historyBefore = state.conversationHistory.length;
    // Fully generated — but the story moves on while the line is typing.
    state.duringReveal = () => {
      state.pipelineEpoch = 2;
    };

    await reply.generateResponseToInput("go on");

    expect(state.currentText).toBe("I was going to tell you everything."); // it stays in the box
    expect(storeDialogue).not.toHaveBeenCalled();
    expect(state.conversationHistory).toHaveLength(historyBefore);
    // The superseder owns the scene: no input re-open, no interjection judge.
    expect(state.waitingForInput).toBeNull();
    expect(simpleCompletion).not.toHaveBeenCalled();
    expect(state.calls).not.toContain("speculate");
  });

  it("a goal-completing reply cut off during its reveal is not recorded and fires no choice", async () => {
    scriptStream('{"dialogue": "Then it is settled.", "goal_achieved": true}');
    const { state, reply } = makeHarness({
      dialogueBeat: { beat: "negotiate", goal: "agree to proceed", goalChoice: "proceed" },
      engineChoices: [{ text: "Proceed to the gate" }, { text: "Walk away" }],
    });
    const historyBefore = state.conversationHistory.length;
    state.duringReveal = () => {
      state.pipelineEpoch = 2;
    };

    await reply.generateResponseToInput("yes, let's proceed");

    expect(storeDialogue).not.toHaveBeenCalled();
    expect(state.conversationHistory).toHaveLength(historyBefore);
    expect(state.pendingGoalChoiceIndex).toBeNull();
    expect(state.waitingForContinue).toBeNull();
  });

  it("records a reply under the scene the player spoke in, not the tags live when it finished", async () => {
    scriptStream('{"dialogue": "Noted."}');
    const { state, reply } = makeHarness();
    // The scene opts out of memory when the player sends the line…
    state.memoryWriteEnabled = false;
    // …and something flips the gate back on while the reply is typing.
    state.duringReveal = () => {
      state.memoryWriteEnabled = true;
    };

    await reply.generateResponseToInput("remember this?");

    // Recent Exchanges always gets the line; the .mv2 write follows the stamp.
    expect(state.conversationHistory.at(-1)).toMatchObject({ content: "Noted.", witnessSlots: ["sarah"] });
    expect(storeDialogue).not.toHaveBeenCalled();
  });

  it("hands a turn-to target the turn-to direction, not the scripted beat or goal", async () => {
    scriptStream('{"dialogue": "Why ask me?"}');
    const { state, reply } = makeHarness({
      addressableSlots: ["sarah", "viktor"],
      dialogueBeat: { beat: "the scripted beat", goal: "scripted goal", goalChoice: "go" },
    });

    await reply.generateResponseToInput("what do you think?", "viktor");

    expect(state.displaySpeakerOverride).toBe("viktor");
    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).toContain("The player has turned from Sarah to address you directly");
    expect(prompt).not.toContain("the scripted beat");
    expect(prompt).not.toContain("GoalEval"); // goal stays with the scripted speaker
    expect(prompt).not.toContain("goal_achieved");
  });

  it("carries the speaker's last private thought into their next prompt — and nobody else's", async () => {
    scriptStream('{"dialogue": "Fine."}');
    const { reply } = makeHarness({
      addressableSlots: ["sarah", "viktor"],
      conversationHistory: [
        { role: "user", content: "well?", addressee: "sarah" },
        { role: "assistant", content: "I said no.", speaker: "sarah", addressee: "player", internal: "I don't trust him" },
      ],
    });

    await reply.generateResponseToInput("why not?");
    const sarahPrompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(sarahPrompt).toContain('"I said no."\n  💭 You are thinking: I don\'t trust him');

    // The same history, prompted as the turned-to bystander: Sarah's thought
    // is hers alone.
    vi.mocked(streamCompletion).mockClear();
    scriptStream('{"dialogue": "Why ask me?"}');
    await reply.generateResponseToInput("what do you think?", "viktor");
    const viktorPrompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(viktorPrompt).toContain('"I said no."');
    expect(viktorPrompt).not.toContain("You are thinking");
    expect(viktorPrompt).not.toContain("I don't trust him");
  });

  it("renders the player's current line once: as 🧑 Player, not also in Recent Exchanges", async () => {
    scriptStream('{"dialogue": "Fine."}');
    // StoryPlayer pushes the typed line to history BEFORE calling us.
    const { reply } = makeHarness({
      conversationHistory: [
        { role: "user", content: "hello", addressee: "sarah" },
        { role: "assistant", content: "hi", speaker: "sarah", addressee: "player" },
        { role: "user", content: "I'm Striker, remember the name.", addressee: "sarah", inputMode: "text" },
      ],
    });

    await reply.generateResponseToInput("I'm Striker, remember the name.");
    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt.split("I'm Striker, remember the name.")).toHaveLength(2);
    expect(prompt).toContain('🧑 Player: "I\'m Striker, remember the name."');
    expect(prompt).toContain('🗒 Recent Exchanges:\n  👤 "hello"\n  🗨️ "hi"\n\n');
  });

  it("prefers the author's # beat_<slot>: direction for a turn-to", async () => {
    scriptStream('{"dialogue": "Hmph."}');
    const { reply } = makeHarness({
      addressableSlots: ["sarah", "viktor"],
      perSlotBeats: { viktor: "grumble about the plan" },
    });

    await reply.generateResponseToInput("well?", "viktor");

    const prompt = vi.mocked(streamCompletion).mock.calls[0][0] as string;
    expect(prompt).toContain("🎬 Scene Direction: grumble about the plan");
  });

  it("auto-advances after max exchanges with no choices left", async () => {
    vi.useFakeTimers();
    scriptStream('{"dialogue": "We are done here."}');
    const { state, reply } = makeHarness({
      isPastMaxExchanges: true,
      canContinue: true,
      engineChoices: [],
    });

    const run = reply.generateResponseToInput("bye");
    await vi.advanceTimersByTimeAsync(600);
    await run;

    expect(state.calls).toContain("advance");
    expect(state.waitingForInput).toBe(false);
  });

  it("restores the input state when the stream errors", async () => {
    vi.mocked(streamCompletion).mockRejectedValue(new Error("server gone"));
    const { state, reply } = makeHarness();

    await reply.generateResponseToInput("hello?");

    expect(state.conversationReplyInFlight).toBe(false);
    expect(state.thinkingSpeaker).toBeNull();
    // Neutral placeholder only — the raw error (which used to carry the
    // llama-server stderr tail) must never render as dialogue. The
    // engine-error dialog + Transparency Pane carry the real message.
    expect(state.currentText).toBe("[The AI engine could not generate this reply.]");
    expect(state.currentText).not.toContain("server gone");
    expect(state.flowState).toBe("IDLE");
  });
});

describe("interjections", () => {
  it("defaults to silence and never generates when the judge declines", async () => {
    const { state, reply } = makeHarness({ addressableSlots: ["sarah", "viktor"] });
    vi.mocked(simpleCompletion).mockResolvedValue("nah"); // unparseable → silence

    await reply.maybeRunInterjection("sarah", 1);

    expect(simpleCompletion).toHaveBeenCalledTimes(1); // judge only
    expect(state.interjectionLatch).toBe(false);
    expect(state.calls).not.toContain("streamText");
    // The judge's grammar names only the bystander(s) as possible `who`.
    const judgeOpts = vi.mocked(simpleCompletion).mock.calls[0][4] as { responseFormat?: unknown };
    expect(judgeOpts.responseFormat).toEqual(expect.objectContaining({ type: "json_schema" }));
    const offered = JSON.stringify(judgeOpts.responseFormat);
    expect(offered).toContain('"viktor"');
    expect(offered).not.toContain('"sarah"');
  });

  it("generates at most one interjection per exchange, attributed and witnessed", async () => {
    const { state, reply } = makeHarness({ addressableSlots: ["sarah", "viktor"] });
    vi.mocked(simpleCompletion)
      .mockResolvedValueOnce('{"interject": true, "who": "viktor", "reason": "he was named"}')
      .mockResolvedValueOnce(
        '{"dialogue": "Leave me out of this.", "internal": "Why drag me in", "expression": "irritated"}'
      );

    await reply.maybeRunInterjection("sarah", 1);

    expect(state.interjectionLatch).toBe(true);
    expect(state.calls).toContain("stack");
    expect(state.calls).toContain("streamText");
    // Same metadata discipline as the beat and reply paths.
    expect(state.conversationHistory.at(-1)).toMatchObject({
      speaker: "viktor",
      addressee: "sarah",
      internal: "Why drag me in",
    });
    expect(vi.mocked(storeDialogue).mock.calls[0][1]).toMatchObject({
      speaker: "Viktor",
      addressee: "Sarah",
      internal: "Why drag me in",
      expression: "irritated",
    });

    // Latch: a second run this exchange never reaches the judge.
    vi.mocked(simpleCompletion).mockClear();
    await reply.maybeRunInterjection("sarah", 1);
    expect(simpleCompletion).not.toHaveBeenCalled();
  });

  it("an interjection cut off while typing is never recorded", async () => {
    const { state, reply } = makeHarness({ addressableSlots: ["sarah", "viktor"] });
    const historyBefore = state.conversationHistory.length;
    vi.mocked(simpleCompletion)
      .mockResolvedValueOnce('{"interject": true, "who": "viktor", "reason": "he was named"}')
      .mockResolvedValueOnce('{"dialogue": "Leave me out of this."}');
    state.duringReveal = () => {
      state.pipelineEpoch = 2;
    };

    await reply.maybeRunInterjection("sarah", 1);

    expect(state.calls).toContain("streamText"); // it started typing…
    expect(storeDialogue).not.toHaveBeenCalled(); // …and never became a record
    expect(state.conversationHistory).toHaveLength(historyBefore);
  });

  it("no bystander interjects once the scene moved on while the judge ran", async () => {
    const { state, reply } = makeHarness({ addressableSlots: ["sarah", "viktor"] });
    vi.mocked(simpleCompletion).mockImplementationOnce(async () => {
      state.pipelineEpoch = 2;
      return '{"interject": true, "who": "viktor", "reason": "he was named"}';
    });

    await reply.maybeRunInterjection("sarah", 1);

    expect(simpleCompletion).toHaveBeenCalledTimes(1); // the judge only
    expect(state.calls).not.toContain("streamText");
    expect(storeDialogue).not.toHaveBeenCalled();
  });

  it("keeps the judge blind to memories (public info only)", async () => {
    const { reply } = makeHarness({ addressableSlots: ["sarah", "viktor"] });
    vi.mocked(simpleCompletion).mockResolvedValue("no");

    await reply.maybeRunInterjection("sarah", 1);

    const judgePrompt = vi.mocked(simpleCompletion).mock.calls[0][0] as string;
    expect(judgePrompt).not.toContain("Memories");
    expect(judgePrompt).toContain("a fixer"); // public CHARACTERS-block description
  });
});

describe("# media_per_line: — the reactToLine hook (1.16)", () => {
  function hooked(overrides: Parameters<typeof makeHarness>[0] = {}) {
    const h = makeHarness(overrides);
    h.ctx.reactToLine = vi.fn(() => {
      h.state.calls.push("react");
    });
    h.ctx.textReveal = {
      ...h.ctx.textReveal,
      finishLiveReveal: async () => {
        h.state.calls.push("reveal");
      },
    };
    return h;
  }

  it("fires with the reply's expression + private thought BEFORE the reveal", async () => {
    scriptStream('{"dialogue": "Hmph.", "internal": "not this again", "expression": "annoyed"}');
    const { state, ctx, reply } = hooked();

    await reply.generateResponseToInput("so?");

    expect(ctx.reactToLine).toHaveBeenCalledWith(
      "sarah",
      "Hmph.",
      expect.objectContaining({ internal: "not this again", expression: "annoyed" }),
      1
    );
    expect(state.calls.indexOf("react")).toBeGreaterThanOrEqual(0);
    expect(state.calls.indexOf("react")).toBeLessThan(state.calls.indexOf("reveal"));
  });

  it("fires on the goal-met reply too", async () => {
    scriptStream('{"dialogue": "Fine, follow me.", "goal_achieved": true, "expression": "resigned"}');
    const { state, ctx, reply } = hooked({
      dialogueBeat: { beat: "negotiate", goal: "agree to see the vault", goalChoice: "Agree to see the vault" },
      engineChoices: [{ text: "Agree to see the vault" }],
    });

    await reply.generateResponseToInput("show me the vault");

    expect(ctx.reactToLine).toHaveBeenCalledWith(
      "sarah",
      "Fine, follow me.",
      expect.objectContaining({ expression: "resigned" }),
      1
    );
    expect(state.calls.indexOf("react")).toBeLessThan(state.calls.indexOf("reveal"));
  });

  it("fires for an interjection with the bystander as the speaker, before the line streams", async () => {
    vi.mocked(simpleCompletion).mockResolvedValue('{"dialogue": "Ha!", "expression": "amused"}');
    const { state, ctx, reply } = hooked();

    await reply.generateInterjection("viktor", "he finds it funny", "sarah", 1);

    expect(ctx.reactToLine).toHaveBeenCalledWith("viktor", "Ha!", expect.objectContaining({ expression: "amused" }), 1);
    expect(state.calls.indexOf("react")).toBeLessThan(state.calls.indexOf("streamText"));
  });

  it("is optional — a ctx without the hook replies exactly as before", async () => {
    scriptStream('{"dialogue": "Sure."}');
    const { state, reply } = makeHarness();
    await reply.generateResponseToInput("ok?");
    expect(state.currentText).toBe("Sure.");
  });
});
