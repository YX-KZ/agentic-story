import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("$lib/bridge", () => ({
  simpleCompletion: vi.fn(async () => '{"goal_achieved": false}'),
  streamCompletion: vi.fn(),
  storeDialogue: vi.fn(async () => 0),
}));
vi.mock("$lib/decide", () => ({
  decideCategory: vi.fn(async () => ({ index: -1, label: "", fallback: true, reasoning: "mocked: no verdict" })),
}));

import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { simpleCompletion, storeDialogue, streamCompletion, type Character, type StreamHandle, type StreamDonePayload } from "$lib/bridge";
import { decideCategory } from "$lib/decide";
import { createMonologue, type MonologueCtx, type MonologueState } from "./monologue";
import { createShownLines } from "./shownLines";
import { GOAL_JUDGE_FORMAT, MONOLOGUE_PLAN_FORMAT } from "$lib/llmSchemas";
import { buildMonologuePlan, type BuildPlanInput, type MonologuePlan } from "./monologuePlan";
import { parseMarkTag } from "$lib/monologueTags";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

const CHARACTER = {
  id: "guide",
  definition: { name: "The Guide", temperature: 0.4, pronouns: "they/them" },
} as unknown as Character;

function makePlan(input: BuildPlanInput & { markLines?: string[] } = {}): MonologuePlan {
  const { markLines, ...rest } = input;
  return buildMonologuePlan({ ...rest, marks: markLines?.map(parseMarkTag) });
}

function makeState(overrides: Partial<MonologueState> = {}): MonologueState {
  const plan = overrides.plan ?? makePlan({ maxStatements: 3 });
  return {
    active: true,
    beat: "confess the whole plan",
    speaker: "guide",
    statements: [],
    displayedIndex: -1,
    isGenerating: false,
    awaitingStatement: false,
    maxStatements: plan.statements.length,
    generationSession: 1,
    interruptCount: 0,
    maxInterrupts: 3,
    isAcknowledging: false,
    plan,
    streamDone: false,
    autoAdvanceArmed: false,
    ...overrides,
  };
}

/**
 * A hand-driven stream: the test pushes tokens / completion explicitly.
 * Callbacks registered after a push still see it (the real bridge buffers).
 */
interface ControlledStream {
  handle: StreamHandle;
  emit(token: string): void;
  finish(overrides?: Partial<StreamDonePayload>): void;
  fail(err: string): void;
  cancel: ReturnType<typeof vi.fn>;
}

function controlledStream(): ControlledStream {
  let onToken: ((t: string) => void) | null = null;
  let onDone: ((r: StreamDonePayload) => void) | null = null;
  let onError: ((e: string) => void) | null = null;
  const pendingTokens: string[] = [];
  let pendingDone: StreamDonePayload | null = null;
  let full = "";
  const cancel = vi.fn(() => {
    pendingDone = { requestId: "ctl", fullText: full, cancelled: true, tokenCount: 0, durationMs: 1 };
    onDone?.(pendingDone);
  });
  const handle = {
    requestId: "ctl",
    onToken: (cb: (t: string) => void) => {
      onToken = cb;
      for (const t of pendingTokens.splice(0)) cb(t);
    },
    onDone: (cb: (r: StreamDonePayload) => void) => {
      onDone = cb;
      if (pendingDone) cb(pendingDone);
    },
    onError: (cb: (e: string) => void) => { onError = cb; },
    onSlow: () => {},
    cancel,
  } as unknown as StreamHandle;
  return {
    handle,
    emit(token) {
      full += token;
      if (onToken) onToken(token);
      else pendingTokens.push(token);
    },
    finish(overrides = {}) {
      const payload: StreamDonePayload = { requestId: "ctl", fullText: full, cancelled: false, tokenCount: 1, durationMs: 5, ...overrides };
      if (onDone) onDone(payload);
      else pendingDone = payload;
    },
    fail(err) { onError?.(err); },
    cancel,
  };
}

/** A stream that delivers `text` in one token and completes right away. */
function instantStream(text: string): ControlledStream {
  const s = controlledStream();
  setTimeout(() => { s.emit(text); s.finish(); }, 0);
  return s;
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const listJson = (...lines: string[]) =>
  JSON.stringify({ dialogue: lines.map((l, i) => `${i + 1}. ${l}`).join("\n"), internal: "x", expression: "calm" });

interface Harness {
  /** This harness's memory writes, in call order: `[sessionId, dialogue,
   *  witnesses]`. Scoped by a per-harness session id — the storeDialogue mock
   *  is module-wide, and an earlier test's gate timer can still fire a late
   *  write while the next test runs. */
  stored(): Array<Parameters<typeof storeDialogue>>;
  ctx: MonologueCtx;
  state: {
    monologue: MonologueState;
    generationSession: number;
    isStreaming: boolean;
    interruptText: string;
    currentText: string;
    currentTags: StoryTags;
    waitingForContinue: boolean;
    history: Array<{ role: string; content: string; speaker?: string; addressee?: string }>;
    /** The scene's write gate (# no_memory: / # memory_store: off = false). */
    memoryWriteEnabled: boolean;
    advanceStoryCalls: number;
    qteActive: boolean;
    dictating: boolean;
    stackedUtterances: number;
    playerLines: string[];
    thinkingSpeaker: string | null;
    thinkingRaised: boolean;
    activeStream: StreamHandle | null;
    capturedVars: Array<[string, string]>;
  };
  textReveal: {
    startLiveReveal: ReturnType<typeof vi.fn>;
    finishLiveReveal: ReturnType<typeof vi.fn>;
    flushLiveReveal: ReturnType<typeof vi.fn>;
  };
  engine: { getChoices: ReturnType<typeof vi.fn>; choose: ReturnType<typeof vi.fn> };
  assemble: ReturnType<typeof vi.fn>;
  characterPromptFetches: ReturnType<typeof vi.fn>;
  divertTo: ReturnType<typeof vi.fn>;
  /** Every gap timer the module started: ms, or a preset name. */
  gapTimers: Array<number | string>;
}

let harnessSeq = 0;

function makeHarness(initial: Partial<MonologueState> = {}): Harness {
  const state: Harness["state"] = {
    monologue: makeState(initial),
    generationSession: 1,
    isStreaming: false,
    interruptText: "",
    currentText: "",
    currentTags: {},
    waitingForContinue: false,
    history: [],
    memoryWriteEnabled: true,
    advanceStoryCalls: 0,
    qteActive: false,
    dictating: false,
    stackedUtterances: 0,
    playerLines: [],
    thinkingSpeaker: null,
    thinkingRaised: false,
    activeStream: null,
    capturedVars: [],
  };
  // A successful exit replaces the state the way StoryPlayer's divertTo does.
  const divertTo = vi.fn(async () => {
    state.monologue = { ...state.monologue, active: false, plan: null };
    return true;
  });
  const textReveal = {
    startLiveReveal: vi.fn(),
    finishLiveReveal: vi.fn(async () => {}),
    flushLiveReveal: vi.fn(),
  };
  const characterPromptFetches = vi.fn(async () => "You are the Guide.");
  const gapTimers: Array<number | string> = [];
  const engine = {
    getChoices: vi.fn(() => [] as Array<{ text: string }>),
    choose: vi.fn(),
  };
  const assemble = vi.fn(async (plan: MonologuePlan) => ({
    system: "You are the Guide.",
    user: `RUBRIC for ${plan.statements.length}`,
    maxTokens: 321,
    temperature: 0.4,
  }));
  // The real "a line was shown" helper, wired to the harness: history lands
  // in state.history and memory writes hit the mocked storeDialogue.
  const sessionId = `mem-session-${++harnessSeq}`;
  const stored = () => vi.mocked(storeDialogue).mock.calls.filter((c) => c[0] === sessionId);
  const shown = createShownLines({
    getMemorySessionId: () => sessionId,
    memoryWriteEnabled: () => state.memoryWriteEnabled,
    listWitnesses: (speaker) => ["player", ...(speaker ? [speaker] : [])],
    markParticipants: () => {},
    getAddressableSlots: () => ["guide"],
    resolveToCharacterDisplayName: (s) => (s === "guide" ? "The Guide" : s),
    pushConversationHistory: (entry) => { state.history.push(entry); },
  });
  const ctx: MonologueCtx = {
    getMonologueState: () => state.monologue,
    setMonologueState: (v) => { state.monologue = v; },
    getGenerationSession: () => state.generationSession,
    getIsStreaming: () => state.isStreaming,
    getInterruptText: () => state.interruptText,
    setInterruptText: (v) => { state.interruptText = v; },
    setCurrentText: (v) => { state.currentText = v; },
    getCurrentTags: () => state.currentTags,
    setCurrentTags: (v) => { state.currentTags = v; },
    setWaitingForContinue: (v) => { state.waitingForContinue = v; },
    setIsStreaming: (v) => { state.isStreaming = v; },
    setDisplayedText: () => {},
    setThinkingSpeaker: (v) => {
      state.thinkingSpeaker = v;
      if (v !== null) state.thinkingRaised = true;
    },
    stackCurrentUtterance: () => { state.stackedUtterances += 1; },
    stackPlayerLine: (text: string) => { state.playerLines.push(text); },
    setActiveStreamParser: () => {},
    setActiveLlmStream: (s) => { state.activeStream = s; },
    textReveal: textReveal as unknown as MonologueCtx["textReveal"],
    dialogueSlots: { slotFor: vi.fn(() => 4), noteUse: vi.fn() } as unknown as MonologueCtx["dialogueSlots"],
    getEngine: () => engine as unknown as InkEngine,
    isQteActive: () => state.qteActive,
    isDictationActive: () => state.dictating,
    // Stand-in for the TimerManager-backed timer: a plain clock, recorded.
    startGapTimer: (delay, onDone) => {
      gapTimers.push(delay);
      const id = setTimeout(onDone, typeof delay === "number" ? delay : 2000);
      return { cancel: () => clearTimeout(id) };
    },
    getCharacterForSpeaker: () => CHARACTER,
    getCharacterPromptForSpeaker: characterPromptFetches,
    getStandingDirection: () => "Standing direction: wary.\n\n",
    assembleMonologuePrompt: assemble,
    stampScene: (speaker) => shown.stampScene(speaker),
    commitCharacterLine: (line) => shown.commitCharacterLine(line),
    commitPlayerLine: (line) => shown.commitPlayerLine(line),
    advanceStory: () => { state.advanceStoryCalls += 1; },
    captureInputVar: (variable, text) => { state.capturedVars.push([variable, text]); },
    divertTo,
  };
  return { stored, ctx, state, textReveal, engine, assemble, characterPromptFetches, divertTo, gapTimers };
}

const paneMessages = () => get(transparencyLogs).map((e) => e.message);

beforeEach(() => {
  vi.mocked(streamCompletion).mockReset();
  vi.mocked(simpleCompletion).mockReset();
  vi.mocked(simpleCompletion).mockResolvedValue('{"goal_achieved": false}');
  vi.mocked(storeDialogue).mockReset();
  vi.mocked(storeDialogue).mockResolvedValue(0);
  vi.mocked(decideCategory).mockReset();
  vi.mocked(decideCategory).mockResolvedValue({ index: -1, label: "", fallback: true, reasoning: "mocked: no verdict" });
  transparencyLogs.set([]);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("beginMonologue — one plan stream, statement 1 live", () => {
  it("streams the assembled plan prompt once on the speaker slot and types statement 1 as it decodes", async () => {
    const h = makeHarness();
    const s = controlledStream();
    vi.mocked(streamCompletion).mockResolvedValue(s.handle);
    const m = createMonologue(h.ctx);

    const opening = m.beginMonologue(1);
    await tick();
    expect(h.state.stackedUtterances).toBe(1);
    expect(h.state.thinkingRaised).toBe(true);
    expect(h.state.currentTags.speaker).toBe("guide");
    expect(h.assemble).toHaveBeenCalledWith(h.state.monologue.plan);
    expect(streamCompletion).toHaveBeenCalledTimes(1);
    const [user, system, temperature, maxTokens, opts] = vi.mocked(streamCompletion).mock.calls[0];
    expect(user).toBe("RUBRIC for 3");
    expect(system).toBe("You are the Guide.");
    expect(temperature).toBe(0.4);
    expect(maxTokens).toBe(321);
    // The plan rides the speaker's slot with the reply grammar offered —
    // `dialogue` pinned to one string, declared first for the live reveal.
    expect(opts).toEqual({ idSlot: 4, cachePrompt: true, responseFormat: MONOLOGUE_PLAN_FORMAT });
    expect(Object.keys((MONOLOGUE_PLAN_FORMAT.json_schema.schema as { properties: object }).properties)[0]).toBe("dialogue");
    // Live reveal armed on the LIST parser, stream registered as active.
    expect(h.textReveal.startLiveReveal).toHaveBeenCalledTimes(1);
    expect(h.state.isStreaming).toBe(true);
    expect(h.state.activeStream).toBe(s.handle);

    // Statement 1 completes when marker 2 arrives — the opening resolves
    // BEFORE the stream is done.
    s.emit('{"dialogue": "1. First line.\\n2. Sec');
    await tick();
    expect(h.state.thinkingSpeaker).toBeNull(); // first visible words dropped the row
    const ok = await opening;
    expect(ok).toBe(true);
    expect(h.state.monologue.statements).toEqual(["First line."]);
    expect(h.state.monologue.displayedIndex).toBe(0);
    expect(h.state.monologue.streamDone).toBe(false);
    expect(h.state.monologue.isGenerating).toBe(true);
    expect(h.textReveal.finishLiveReveal).toHaveBeenCalledWith("First line.");
    expect(h.state.isStreaming).toBe(false);
    expect(h.state.waitingForContinue).toBe(true); // no gap → tap mode

    // The rest lands in the background.
    s.emit('ond line.\\n3. Third line.", "internal": "x", "expression": "calm"}');
    s.finish();
    await tick();
    expect(h.state.monologue.statements).toEqual(["First line.", "Second line.", "Third line."]);
    expect(h.state.monologue.streamDone).toBe(true);
    expect(h.state.monologue.maxStatements).toBe(3);
    expect(h.state.activeStream).toBeNull();
  });

  it("overlays verbatim marks and shows a verbatim first mark at once without a live reveal", async () => {
    const plan = makePlan({ markLines: ['"Exact opening."', "Explain", '"Exact close."'] });
    const h = makeHarness({ plan, maxStatements: 3 });
    const s = controlledStream();
    vi.mocked(streamCompletion).mockResolvedValue(s.handle);
    const m = createMonologue(h.ctx);

    const ok = await m.beginMonologue(1);
    expect(ok).toBe(true);
    expect(h.textReveal.startLiveReveal).not.toHaveBeenCalled();
    expect(h.textReveal.finishLiveReveal).toHaveBeenCalledWith("Exact opening.");
    expect(h.state.monologue.displayedIndex).toBe(0);

    s.emit(listJson("model opening", "model explanation", "model close"));
    s.finish();
    await tick();
    expect(h.state.monologue.statements).toEqual(["Exact opening.", "model explanation", "Exact close."]);
  });

  it("reconciles a truncated stream: complete statements kept, stub tail dropped, pane warning", async () => {
    const h = makeHarness();
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": "1. First.\\n2. Second.\\n3. We').handle);
    const ok = await createMonologue(h.ctx).beginMonologue(1);
    expect(ok).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.streamDone).toBe(true));
    expect(h.state.monologue.statements).toEqual(["First.", "Second."]);
    expect(h.state.monologue.maxStatements).toBe(2);
    expect(paneMessages()).toContain("monologue: 3 planned, 2 delivered (truncated)");
  });

  // The 2026-11-03 showcase failure: `dialogue` came back as a JSON ARRAY and
  // only the verbatim mark survived. The grammar now forbids the shape; this
  // is the flag-off fallback — the array streams as lines and every mark plays.
  it("plays every statement of an array-shaped (list) dialogue", async () => {
    const plan = makePlan({ markLines: ["Every clue matters", "Patience pays off", '"The truth always surfaces."'] });
    const h = makeHarness({ plan, maxStatements: 3 });
    vi.mocked(streamCompletion).mockImplementation(async () =>
      instantStream(
        '```json\n{\n  "dialogue": [\n    "1. Every clue matters, even the dust motes.",\n    "2. Patience pays off; rushing misses the pattern.",\n    "3. \\"The truth always surfaces.\\""\n  ],\n  "internal": "x",\n  "expression": "Composed"\n}\n```'
      ).handle
    );
    const ok = await createMonologue(h.ctx).beginMonologue(1);
    expect(ok).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.streamDone).toBe(true));
    expect(h.state.monologue.statements).toEqual([
      "Every clue matters, even the dust motes.",
      "Patience pays off; rushing misses the pattern.",
      "The truth always surfaces.",
    ]);
    expect(h.state.monologue.maxStatements).toBe(3);
    expect(paneMessages().some((m) => m.startsWith("monologue: 3 planned, 1 delivered"))).toBe(false);
  });

  it("accepts a bare (non-JSON) numbered reply through the lenient extractor", async () => {
    const h = makeHarness();
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream("1. Plain one.\n2. Plain two.\n3. Plain three.").handle);
    const ok = await createMonologue(h.ctx).beginMonologue(1);
    expect(ok).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.streamDone).toBe(true));
    expect(h.state.monologue.statements).toEqual(["Plain one.", "Plain two.", "Plain three."]);
  });

  it("returns false when nothing playable comes back — but a verbatim mark still plays", async () => {
    const empty = makeHarness();
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": ""}').handle);
    expect(await createMonologue(empty.ctx).beginMonologue(1)).toBe(false);
    expect(empty.state.thinkingSpeaker).toBeNull();
    expect(empty.state.isStreaming).toBe(false);
    expect(empty.textReveal.flushLiveReveal).toHaveBeenCalled();

    const withVerbatim = makeHarness({ plan: makePlan({ markLines: ["Explain", '"The line that always prints."'] }), maxStatements: 2 });
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": ""}').handle);
    expect(await createMonologue(withVerbatim.ctx).beginMonologue(1)).toBe(true);
    expect(withVerbatim.state.monologue.statements).toEqual(["The line that always prints."]);
    expect(paneMessages()).toContain("monologue: 2 planned, 1 delivered");
  });

  it("returns false and clears the row when the session dies mid-stream, cancelling the decode", async () => {
    const h = makeHarness();
    const s = controlledStream();
    vi.mocked(streamCompletion).mockImplementation(async () => {
      h.state.generationSession = 99; // story ended during prefill
      return s.handle;
    });
    const ok = await createMonologue(h.ctx).beginMonologue(1);
    expect(ok).toBe(false);
    expect(s.cancel).toHaveBeenCalled();
    expect(h.state.thinkingSpeaker).toBeNull();
  });

  it("logs plan warnings to the pane", async () => {
    const plan = makePlan({ maxStatements: 2, markLines: ["A [statements: 2]", "B", "C"] });
    const h = makeHarness({ plan, maxStatements: plan.statements.length });
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream(listJson("a", "a2", "b", "c")).handle);
    await createMonologue(h.ctx).beginMonologue(1);
    expect(paneMessages().some((m) => m.startsWith("monologue plan: max_statements 2 is too small"))).toBe(true);
  });
});

describe("the playout gate (# gap:)", () => {
  async function openTimed(opts: { gap: number; locked?: boolean; stream?: ControlledStream; holdAtEnd?: boolean }) {
    const plan = makePlan({ maxStatements: 3, gap: { seconds: opts.gap, locked: Boolean(opts.locked) } });
    const h = makeHarness({ plan, maxStatements: 3, holdAtEnd: opts.holdAtEnd });
    const s = opts.stream ?? instantStream(listJson("One.", "Two.", "Three."));
    vi.mocked(streamCompletion).mockResolvedValue(s.handle);
    const m = createMonologue(h.ctx);
    expect(await m.beginMonologue(1)).toBe(true);
    return { h, m, s };
  }

  it("auto-advances after the gap with no tap and no continue prompt, and auto-ends after the last", async () => {
    const { h } = await openTimed({ gap: 0.05 });
    expect(h.state.waitingForContinue).toBe(false);
    expect(h.state.monologue.autoAdvanceArmed).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.displayedIndex).toBe(1), { timeout: 1000 });
    expect(h.state.history[0]).toMatchObject({ role: "assistant", content: "One.", speaker: "guide" });
    await vi.waitFor(() => expect(h.state.monologue.displayedIndex).toBe(2), { timeout: 1000 });
    // After the last statement the gap ends the monologue by itself.
    await vi.waitFor(() => expect(h.state.advanceStoryCalls).toBe(1), { timeout: 1000 });
    expect(h.state.monologue.active).toBe(false);
  });

  it("riding a `...`: still auto-plays, but the last statement waits for a tap to end", async () => {
    const { h, m } = await openTimed({ gap: 0.05, holdAtEnd: true });
    expect(h.state.monologue.autoAdvanceArmed).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.displayedIndex).toBe(2), { timeout: 1000 });
    // No end gate: the continue prompt is up and nothing moves on its own.
    expect(h.state.monologue.autoAdvanceArmed).toBe(false);
    expect(h.state.waitingForContinue).toBe(true);
    await tick(150);
    expect(h.state.monologue.active).toBe(true);
    expect(h.state.advanceStoryCalls).toBe(0);
    // The `...` click ends it, with the last line committed.
    await m.advanceMonologue();
    expect(h.state.history.at(-1)).toMatchObject({ content: "Three." });
    expect(h.state.monologue.active).toBe(false);
    expect(h.state.advanceStoryCalls).toBe(1);
  });

  it("riding a `...`: a stream that comes up short of the plan still holds for the tap", async () => {
    const s = controlledStream();
    setTimeout(() => s.emit('{"dialogue": "1. One.\\n2. Two.\\n3. '), 0);
    const { h, m } = await openTimed({ gap: 0.02, stream: s, holdAtEnd: true });
    await vi.waitFor(() => expect(h.state.monologue.displayedIndex).toBe(1), { timeout: 1000 });
    // The gate after "Two." is now waiting on a third statement that never comes.
    await vi.waitFor(() => expect(h.state.monologue.awaitingStatement).toBe(true), { timeout: 1000 });
    s.emit('"}');
    s.finish();
    // The gate after "Two." finds nothing more: hold, don't end.
    await vi.waitFor(() => expect(h.state.waitingForContinue).toBe(true), { timeout: 1000 });
    expect(h.state.monologue.active).toBe(true);
    expect(h.state.advanceStoryCalls).toBe(0);
    const committed = h.state.history.length;
    await m.advanceMonologue();
    expect(h.state.history).toHaveLength(committed); // not committed twice
    expect(h.state.monologue.active).toBe(false);
    expect(h.state.advanceStoryCalls).toBe(1);
  });

  it("a tap never hurries a timed gap (with or without the redundant `locked`)", async () => {
    for (const locked of [false, true]) {
      const t = await openTimed({ gap: 5, locked });
      await tick();
      await t.m.advanceMonologue();
      expect(t.h.state.monologue.displayedIndex).toBe(0);
      expect(t.h.state.monologue.autoAdvanceArmed).toBe(true);
      t.m.resetMonologueState(1); // clear the long timer
    }
  });

  it("runs each gap as a standard story timer (the usual timer widget)", async () => {
    const { h, m } = await openTimed({ gap: 5 });
    expect(h.gapTimers).toEqual([5000]);
    m.resetMonologueState(1);
  });

  it("a preset gap hands the preset NAME to the timer (a fresh draw per wait)", async () => {
    const plan = makePlan({ maxStatements: 3, gap: { preset: "very_short", locked: false } });
    const h = makeHarness({ plan, maxStatements: 3 });
    vi.mocked(streamCompletion).mockResolvedValue(instantStream(listJson("One.", "Two.", "Three.")).handle);
    const m = createMonologue(h.ctx);
    expect(await m.beginMonologue(1)).toBe(true);
    expect(h.state.monologue.autoAdvanceArmed).toBe(true);
    expect(h.gapTimers).toEqual(["very_short"]);
    m.resetMonologueState(1);
  });

  it("waits for readiness when the gap elapses first (thinking row after 1 s), then plays", async () => {
    // Fake timers: showing "Two." arms the next 20 ms gap, which raises the
    // flag again while "Three." is unfinished. A real-time poll (every 50 ms)
    // can look after that; stepping the clock stops inside the gap.
    vi.useFakeTimers();
    try {
      const s = controlledStream();
      setTimeout(() => s.emit('{"dialogue": "1. One.\\n2. Tw'), 0);
      const opening = openTimed({ gap: 0.02, stream: s });
      await vi.advanceTimersByTimeAsync(10);
      const { h } = await opening;
      await vi.advanceTimersByTimeAsync(50);
      expect(h.state.monologue.awaitingStatement).toBe(true);
      expect(h.state.monologue.displayedIndex).toBe(0);
      s.emit('o.\\n3. Three."}');
      // At most 100 ms: one readiness poll is 75 ms.
      for (let step = 0; step < 20 && h.state.monologue.displayedIndex === 0; step++) {
        await vi.advanceTimersByTimeAsync(5);
      }
      expect(h.state.monologue.displayedIndex).toBe(1);
      expect(h.state.monologue.awaitingStatement).toBe(false);
      s.finish();
      await vi.advanceTimersByTimeAsync(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers the gate while the player is dictating", async () => {
    // Fake timers: under full-suite load a real 20 ms gate raced the
    // dictation flag. Drive the clock explicitly instead.
    vi.useFakeTimers();
    try {
      const plan = makePlan({ maxStatements: 3, gap: { seconds: 1, locked: false } });
      const h = makeHarness({ plan, maxStatements: 3 });
      const s = instantStream(listJson("One.", "Two.", "Three."));
      vi.mocked(streamCompletion).mockResolvedValue(s.handle);
      const m = createMonologue(h.ctx);
      const opening = m.beginMonologue(1);
      await vi.advanceTimersByTimeAsync(10);
      expect(await opening).toBe(true);
      expect(h.state.monologue.autoAdvanceArmed).toBe(true);

      h.state.dictating = true;
      await vi.advanceTimersByTimeAsync(1500); // the 1 s gate elapsed; deferral re-arms every 250 ms
      expect(h.state.monologue.displayedIndex).toBe(0);
      expect(h.state.monologue.autoAdvanceArmed).toBe(true);

      h.state.dictating = false;
      await vi.advanceTimersByTimeAsync(300);
      expect(h.state.monologue.displayedIndex).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("advanceMonologue (tap mode)", () => {
  it("displays the next ready statement and records it once shown — history and memory together", async () => {
    const h = makeHarness({ statements: ["First.", "Second.", "Third."], displayedIndex: 0, streamDone: true });
    await createMonologue(h.ctx).advanceMonologue();
    // The advance owes nothing for "First." (it was recorded when IT was
    // shown); "Second." is recorded the moment its reveal finishes.
    expect(h.state.history).toHaveLength(1);
    expect(h.state.history[0]).toEqual({
      role: "assistant", content: "Second.", speaker: "guide", addressee: "player", witnessSlots: ["guide"],
    });
    expect(h.stored()).toHaveLength(1);
    expect(h.stored()[0].slice(1)).toEqual([
      {
        type: "Exact", speaker: "The Guide", text: "Second.", beat: "confess the whole plan",
        internal: undefined, expression: undefined, addressee: "player",
      },
      ["player", "guide"],
    ]);
    expect(h.state.monologue.displayedIndex).toBe(1);
    expect(h.state.waitingForContinue).toBe(true);
    expect(paneMessages().some((m) => m.includes("Statement 2 shown — recorded"))).toBe(true);
  });

  it("never records a statement whose reveal was cut off (breakout mid-typing)", async () => {
    const h = makeHarness({ statements: ["First.", "Second."], displayedIndex: 0, streamDone: true });
    const m = createMonologue(h.ctx);
    // The breakout lands while "Second." is typing: the reveal is flushed and
    // the monologue torn down before the line was read to its end.
    h.textReveal.finishLiveReveal.mockImplementationOnce(async () => { m.breakOut(); });
    await m.advanceMonologue();
    expect(h.state.monologue.active).toBe(false);
    expect(h.state.history).toHaveLength(0);
    expect(h.stored()).toHaveLength(0);
  });

  it("a breakout on a fully shown statement records nothing more (it is already on the record)", async () => {
    const h = makeHarness({ statements: ["First.", "Second."], displayedIndex: 0, streamDone: true });
    const m = createMonologue(h.ctx);
    await m.advanceMonologue();
    expect(h.state.history.map((e) => e.content)).toEqual(["Second."]);
    m.breakOut();
    expect(h.state.history.map((e) => e.content)).toEqual(["Second."]);
    expect(h.stored()).toHaveLength(1);
  });

  it("a # no_memory: scene keeps the line in Recent Exchanges but writes no memory", async () => {
    const h = makeHarness({ statements: ["First.", "Second."], displayedIndex: 0, streamDone: true });
    h.state.memoryWriteEnabled = false;
    await createMonologue(h.ctx).advanceMonologue();
    expect(h.state.history.map((e) => e.content)).toEqual(["Second."]);
    expect(h.stored()).toHaveLength(0);
  });

  it("ends the monologue after the last statement: reset, fallthrough choice, advanceStory", async () => {
    const h = makeHarness({ statements: ["a", "b", "c"], displayedIndex: 2, streamDone: true });
    h.engine.getChoices.mockReturnValue([{ text: "[Interrupt]" }, { text: "  " }]);
    await createMonologue(h.ctx).advanceMonologue();
    expect(h.state.monologue.active).toBe(false);
    expect(h.state.monologue.maxInterrupts).toBe(0); // reset default: no box
    expect(h.state.waitingForContinue).toBe(false);
    expect(h.engine.choose).toHaveBeenCalledWith(1);
    expect(h.state.advanceStoryCalls).toBe(1);
  });

  it("is a no-op when inactive", async () => {
    const h = makeHarness({ active: false });
    await createMonologue(h.ctx).advanceMonologue();
    expect(h.state.history).toHaveLength(0);
    expect(h.state.advanceStoryCalls).toBe(0);
  });
});

describe("interjections (acknowledge and resume)", () => {
  it("canSubmitMonologueInterrupt gates on QTE, streaming, waits, acks and the budget — not on the plan stream", () => {
    const h = makeHarness({ isGenerating: true });
    const m = createMonologue(h.ctx);
    expect(m.canSubmitMonologueInterrupt()).toBe(true);
    h.state.qteActive = true;
    expect(m.canSubmitMonologueInterrupt()).toBe(false);
    h.state.qteActive = false;
    h.state.isStreaming = true;
    expect(m.canSubmitMonologueInterrupt()).toBe(false);
    h.state.isStreaming = false;
    h.state.monologue.awaitingStatement = true;
    expect(m.canSubmitMonologueInterrupt()).toBe(false);
    h.state.monologue.awaitingStatement = false;
    h.state.monologue.interruptCount = 3;
    expect(m.canSubmitMonologueInterrupt()).toBe(false);
    h.state.monologue.interruptCount = 0;
    h.state.monologue.maxInterrupts = 0;
    expect(m.canSubmitMonologueInterrupt()).toBe(false);
  });

  it("streams a directed acknowledgment that sees what was said and what is still to come, then resumes", async () => {
    const plan = makePlan({ markLines: ["Introduce yourself", "Blame them", '"I blame you."'] });
    const h = makeHarness({
      plan,
      maxStatements: 3,
      statements: ["I am the Guide.", "It was you.", "I blame you."],
      displayedIndex: 0,
      streamDone: true,
      onInterrupt: { kind: "direction", text: "Answer in one dry sentence." },
    });
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": "Hold that thought."}').handle);
    h.state.interruptText = "  wait, what about the key?  ";
    h.state.waitingForContinue = true;

    await createMonologue(h.ctx).submitMonologueInterrupt();

    expect(h.state.interruptText).toBe("");
    expect(h.state.monologue.interruptCount).toBe(1);
    expect(h.state.monologue.isAcknowledging).toBe(false);
    expect(h.state.history[0]).toEqual({
      role: "user", content: "[Interjection during monologue]: wait, what about the key?", addressee: "guide", witnessSlots: ["guide"],
    });
    expect(h.state.history[1]).toMatchObject({ role: "assistant", content: "Hold that thought.", speaker: "guide" });
    // Both lines reach memory, in the order they were said: the player's own
    // words (no bracketed marker), then the acknowledgment under its direction.
    expect(h.stored().map((c) => c[1])).toEqual([
      { type: "PlayerInput", text: "wait, what about the key?", inputMode: "keyboard", addressee: "The Guide" },
      {
        type: "Exact", speaker: "The Guide", text: "Hold that thought.", beat: "Answer in one dry sentence.",
        internal: undefined, expression: undefined, addressee: "player",
      },
    ]);
    expect(h.state.stackedUtterances).toBe(1);
    expect(h.state.playerLines).toEqual(["wait, what about the key?"]);
    const [prompt, system, , maxTokens] = vi.mocked(streamCompletion).mock.calls[0];
    expect(system).toBe("You are the Guide.");
    expect(maxTokens).toBe(100);
    expect(prompt).toContain("Standing direction: wary.");
    expect(prompt).toContain("🎬 Scene Direction: confess the whole plan");
    expect(prompt).toContain('🎤 Mid-monologue. Said: 📍1 "I am the Guide."');
    expect(prompt).toContain('Still to say (do not contradict or pre-empt it): 📍2 Blame them 📍3 💬 "I blame you."');
    expect(prompt).toContain('🧑 Player interjected: "wait, what about the key?"');
    expect(prompt).toContain("🗣 Answer in one dry sentence.");
    expect(prompt).toContain('"dialogue"');
    expect(h.textReveal.finishLiveReveal).toHaveBeenCalledWith("Hold that thought.");
    expect(h.state.currentText).toBe("Hold that thought.");
    expect(h.state.waitingForContinue).toBe(true); // tap mode re-armed
  }, 10000);

  it("prints a quoted # on_interrupt: reply without any LLM call", async () => {
    const h = makeHarness({ statements: ["One.", "Two."], displayedIndex: 0, streamDone: true, onInterrupt: { kind: "quote", text: "Not now." } });
    h.state.interruptText = "but";
    await createMonologue(h.ctx).submitMonologueInterrupt();
    expect(streamCompletion).not.toHaveBeenCalled();
    expect(h.textReveal.finishLiveReveal).toHaveBeenCalledWith("Not now.");
    expect(h.state.history[1]).toMatchObject({ role: "assistant", content: "Not now." });
    // The authored reply was said out loud: it is remembered word for word.
    expect(h.stored().map((c) => [c[1].type, c[1].text])).toEqual([
      ["PlayerInput", "but"],
      ["Exact", "Not now."],
    ]);
    expect(h.state.monologue.isAcknowledging).toBe(false);
    expect(h.state.waitingForContinue).toBe(true);
  });

  it("uses the default direction when # on_interrupt: is absent, and re-arms the gate when timed", async () => {
    const plan = makePlan({ maxStatements: 2, gap: { seconds: 0.03, locked: false } });
    const h = makeHarness({ plan, maxStatements: 2, statements: ["One.", "Two."], displayedIndex: 0, streamDone: true });
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": "Let me finish."}').handle);
    h.state.interruptText = "hey";
    await createMonologue(h.ctx).submitMonologueInterrupt();
    expect(vi.mocked(streamCompletion).mock.calls[0][0]).toContain("🗣 Acknowledge in 1–2 sentences");
    expect(h.state.waitingForContinue).toBe(false);
    expect(h.state.monologue.autoAdvanceArmed).toBe(true);
    await vi.waitFor(() => expect(h.state.monologue.displayedIndex).toBe(1), { timeout: 1000 });
  }, 10000);

  it("does nothing on empty input or an exhausted budget", async () => {
    const h = makeHarness({ interruptCount: 3 });
    h.state.interruptText = "hello?";
    await createMonologue(h.ctx).submitMonologueInterrupt();
    expect(streamCompletion).not.toHaveBeenCalled();
    expect(h.state.monologue.interruptCount).toBe(3);
  });
});

describe("interjection exit lanes", () => {
  const ackStream = () => vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": "Let me finish."}').handle);
  const speech = (extra: Partial<MonologueState> = {}) =>
    makeHarness({ statements: ["One.", "Two.", "Three."], displayedIndex: 0, streamDone: true, maxInterrupts: 2, ...extra });

  it("writes # input_var: and judges # goal: on slot 1; a met goal exits through # on_goal:", async () => {
    const h = speech({ goal: "the player says the password nightingale", onGoal: "released", inputVar: "outburst" });
    vi.mocked(simpleCompletion).mockResolvedValue('{"goal_achieved": true}');
    ackStream();
    h.state.interruptText = "nightingale";
    await createMonologue(h.ctx).submitMonologueInterrupt();

    expect(h.state.capturedVars).toEqual([["outburst", "nightingale"]]);
    const [prompt, system, temperature, maxTokens, opts] = vi.mocked(simpleCompletion).mock.calls[0];
    expect(system).toContain("You judge whether a player's line meets a scene goal");
    expect(prompt).toContain('Scene goal: "the player says the password nightingale"');
    expect(prompt).toContain('Speaker\'s last statement: "One."');
    expect(prompt).toContain('Player\'s line: "nightingale"');
    expect(prompt).toContain("CRITICAL: player must EXPRESS intent");
    expect(temperature).toBe(0.1);
    expect(maxTokens).toBe(24);
    expect(opts).toEqual({ idSlot: 1, cachePrompt: false, responseFormat: GOAL_JUDGE_FORMAT });
    expect(h.divertTo).toHaveBeenCalledWith("released", "goal met");
    expect(streamCompletion).not.toHaveBeenCalled(); // no ack after an exit
    expect(paneMessages()).toContain('monologue goal MET by "nightingale"');
  });

  it("a goal that is not met (or an unparseable verdict) falls through to the next lane", async () => {
    const h = speech({ goal: "say the password", onGoal: "released" });
    vi.mocked(simpleCompletion).mockResolvedValue("I think maybe?");
    ackStream();
    h.state.interruptText = "hello";
    await createMonologue(h.ctx).submitMonologueInterrupt();
    expect(h.divertTo).not.toHaveBeenCalled();
    expect(streamCompletion).toHaveBeenCalledTimes(1); // the ack
    expect(h.state.waitingForContinue).toBe(true);
  }, 10000);

  it("decide: a winning # option: with a divert exits; no verdict acknowledges and resumes", async () => {
    const options = ["plea, begs for mercy -> spared", "insult, mocks the speaker -> death"];
    const win = speech({ onInterrupt: { kind: "decide" }, options });
    vi.mocked(decideCategory).mockResolvedValue({ index: 1, label: "insult", fallback: false, reasoning: "mocked" });
    ackStream();
    win.state.interruptText = "you worm";
    await createMonologue(win.ctx).submitMonologueInterrupt();
    expect(decideCategory).toHaveBeenCalledWith("you worm", [
      { label: "plea", description: "begs for mercy", divert: "spared" },
      { label: "insult", description: "mocks the speaker", divert: "death" },
    ]);
    expect(win.divertTo).toHaveBeenCalledWith("death", 'interjection classified "insult"');
    expect(streamCompletion).not.toHaveBeenCalled();

    vi.mocked(streamCompletion).mockReset();
    const none = speech({ onInterrupt: { kind: "decide" }, options });
    vi.mocked(decideCategory).mockResolvedValue({ index: -1, label: "", fallback: true, reasoning: "mocked: timeout" });
    ackStream();
    none.state.interruptText = "what time is it";
    await createMonologue(none.ctx).submitMonologueInterrupt();
    expect(none.divertTo).not.toHaveBeenCalled();
    expect(streamCompletion).toHaveBeenCalledTimes(1); // ack
    expect(none.state.monologue.active).toBe(true);
    expect(none.state.waitingForContinue).toBe(true);
    expect(paneMessages()).toContain("monologue: interjection classified none, resuming");
  }, 10000);

  it("decide: an option without a divert, or no options at all, resumes", async () => {
    const noDivert = speech({ onInterrupt: { kind: "decide" }, options: ["chat, small talk"] });
    vi.mocked(decideCategory).mockResolvedValue({ index: 0, label: "chat", fallback: false, reasoning: "mocked" });
    ackStream();
    noDivert.state.interruptText = "nice weather";
    await createMonologue(noDivert.ctx).submitMonologueInterrupt();
    expect(noDivert.divertTo).not.toHaveBeenCalled();
    expect(noDivert.state.waitingForContinue).toBe(true);

    vi.mocked(streamCompletion).mockReset();
    vi.mocked(decideCategory).mockClear();
    const noOptions = speech({ onInterrupt: { kind: "decide" }, options: [] });
    ackStream();
    noOptions.state.interruptText = "hm";
    await createMonologue(noOptions.ctx).submitMonologueInterrupt();
    expect(decideCategory).not.toHaveBeenCalled();
    expect(noOptions.state.waitingForContinue).toBe(true);
    expect(paneMessages().some((m) => m.includes("has no # option: lines"))).toBe(true);
  }, 10000);

  it("an unconditional # on_interrupt: -> knot exits; a dead target falls back to the ack", async () => {
    const ok = speech({ onInterrupt: { kind: "divert", knot: "judge" } });
    ackStream();
    ok.state.interruptText = "stop";
    await createMonologue(ok.ctx).submitMonologueInterrupt();
    expect(ok.divertTo).toHaveBeenCalledWith("judge", "interjection");
    expect(streamCompletion).not.toHaveBeenCalled();

    const dead = speech({ onInterrupt: { kind: "divert", knot: "nowhere" } });
    dead.divertTo.mockResolvedValue(false);
    ackStream();
    dead.state.interruptText = "stop";
    await createMonologue(dead.ctx).submitMonologueInterrupt();
    expect(streamCompletion).toHaveBeenCalledTimes(1);
    expect(dead.state.monologue.active).toBe(true);
  }, 10000);

  it("the goal is judged before the decide lane", async () => {
    const h = speech({ goal: "password", onGoal: "released", onInterrupt: { kind: "decide" }, options: ["insult, mocks -> death"] });
    vi.mocked(simpleCompletion).mockResolvedValue('{"goal_achieved": true}');
    vi.mocked(decideCategory).mockResolvedValue({ index: 0, label: "insult", fallback: false, reasoning: "mocked" });
    h.state.interruptText = "nightingale, you worm";
    await createMonologue(h.ctx).submitMonologueInterrupt();
    expect(h.divertTo).toHaveBeenCalledTimes(1);
    expect(h.divertTo).toHaveBeenCalledWith("released", "goal met");
    expect(decideCategory).not.toHaveBeenCalled();
  });
});

describe("abandon / reset", () => {
  it("abandonMonologue logs, resets, and takes the fallthrough choice without advancing itself", () => {
    const h = makeHarness();
    h.engine.getChoices.mockReturnValue([{ text: "" }, { text: "[Leave]" }]);
    createMonologue(h.ctx).abandonMonologue("no statement could be produced");
    expect(h.state.monologue.active).toBe(false);
    expect(h.engine.choose).toHaveBeenCalledWith(0);
    expect(h.state.advanceStoryCalls).toBe(0);
    expect(paneMessages()).toContain("monologue abandoned: no statement could be produced");
  });

  it("resetMonologueState cancels a live plan stream and its gate, and defaults the budget to 0", async () => {
    const plan = makePlan({ maxStatements: 3, gap: { seconds: 5, locked: false } });
    const h = makeHarness({ plan, maxStatements: 3 });
    const s = controlledStream();
    setTimeout(() => s.emit('{"dialogue": "1. One.\\n2. Two'), 0);
    vi.mocked(streamCompletion).mockResolvedValue(s.handle);
    const m = createMonologue(h.ctx);
    expect(await m.beginMonologue(1)).toBe(true);
    expect(h.state.monologue.autoAdvanceArmed).toBe(true);

    m.resetMonologueState(7);
    expect(s.cancel).toHaveBeenCalled();
    expect(h.state.monologue).toMatchObject({ active: false, generationSession: 7, maxInterrupts: 0, plan: null, autoAdvanceArmed: false });
    await tick(20);
    expect(h.state.monologue.displayedIndex).toBe(-1); // the gate never fired into the dead state
  });

  it("fetches the character prompt once per session for acknowledgments", async () => {
    const h = makeHarness({ statements: ["One.", "Two."], displayedIndex: 0, streamDone: true });
    vi.mocked(streamCompletion).mockImplementation(async () => instantStream('{"dialogue": "Yes."}').handle);
    const m = createMonologue(h.ctx);
    h.state.interruptText = "a";
    await m.submitMonologueInterrupt();
    h.state.interruptText = "b";
    await m.submitMonologueInterrupt();
    expect(h.characterPromptFetches).toHaveBeenCalledTimes(1);
  }, 10000);
});
