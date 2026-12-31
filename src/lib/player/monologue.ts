// Monologue subsystem (SPLIT-P5c; planned monologues, Agentic Ink 1.8) —
// one-speaker delivery that follows an authored plan (# mark: lines),
// generated in ONE streamed LLM call and played out statement by statement:
// statement 1 types live while the rest are still decoding, later statements
// are released by a gate (the # gap: timer AND readiness) or by a tap, and a
// limited number of player interjections run the # on_interrupt: lane.
//
// The markup-facing monologueState $state deliberately stays in StoryPlayer —
// this module reads the CURRENT object through ctx.getMonologueState() on
// every access (the state() helper), so field writes stay reactive and a
// mid-await replacement (story-end reset, choice breakout, knot change)
// behaves exactly like the old in-component code reading the live variable.
// Full replacements go through ctx.setMonologueState().
//
// Invalidation is monologue's own channel, PARALLEL to pipelineEpoch: the
// component-owned generationSession counter is mirrored into
// monologueState.generationSession and re-checked after every await
// (isMonologueSessionValid). Monologue runs at flowState IDLE —
// supersedeActivePipeline only acts when activeLlmStream is set, so this
// module OWNS its plan stream and cancels it itself on every reset.

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  claimGenerationStatus,
  clearGenerationStatus,
  reportGenerationStatus,
} from "$lib/stores/generationStatusStore";
import { simpleCompletion, streamCompletion, type Character, type StreamHandle } from "$lib/bridge";
import { extractDialogue, parseOptionValue, type ParsedDecideOption } from "$lib/storyPlayerHelpers";
import { decideCategory } from "$lib/decide";
import { createDialogueStreamParser } from "$lib/player/dialogueStreamParser";
import { characterReplyFormat, GOAL_JUDGE_FORMAT, MONOLOGUE_PLAN_FORMAT } from "$lib/llmSchemas";
import { JSON_REMINDER } from "$lib/dialoguePrompt";
import type { CharacterLine, PlayerLine, SceneStamp } from "$lib/player/shownLines";
import type { StoryTags } from "$lib/inkTagRegistry";
import type { InkEngine } from "$lib/inkEngine";
import type { OnInterruptSpec } from "$lib/monologueTags";
import type { TextReveal } from "$lib/player/textReveal";
import { LLM_SLOT_MEMORY_QUERY, type DialogueSlotRegistry } from "$lib/player/slotRegistry";
import {
  buildAckPrompt,
  buildGoalJudgePrompt,
  createNumberedListParser,
  GOAL_JUDGE_SYSTEM_PROMPT,
  parseGoalJudgeReply,
  type MonologuePlan,
  type NumberedListParser,
} from "$lib/player/monologuePlan";

/** A gate wait: milliseconds, or a duration preset name (a fresh draw from
 *  the player's Settings → You → Timers range each time the timer starts). */
export type GapDelay = number | string;

export interface MonologueState {
  active: boolean;                      // Currently in monologue mode
  beat: string;                         // Scene direction (may be "" for a marks-only monologue)
  speaker: string;                      // Speaker slot name
  statements: string[];                 // READY statements (resolved prefix while streaming; final list once done)
  displayedIndex: number;               // How many have been shown (0-indexed, -1 = none yet)
  isGenerating: boolean;                // The plan stream is still decoding
  awaitingStatement: boolean;           // An advance is waiting for the next statement to land
  maxStatements: number;                // Planned count (reconciled downward if the stream came up short)
  generationSession: number;            // To invalidate on story end
  interruptCount: number;               // Interjections used in this monologue
  maxInterrupts: number;                // # max_interrupts: (default 0 = no box)
  isAcknowledging: boolean;             // An interjection reply is in flight
  plan: MonologuePlan | null;           // The authored outline, resolved to statements
  streamDone: boolean;                  // The plan stream finished (or failed) — no more statements will arrive
  autoAdvanceArmed: boolean;            // A gate timer is running (auto-play; no continue prompt; taps ignored)
  holdAtEnd?: boolean;                  // The beat rode a `...`: the last statement waits for a tap, even when timed
  endHeld?: boolean;                    // Holding at the end — the next tap just ends (every shown statement is already recorded)
  goal?: string;                      // # goal: judged on each interjection
  onGoal?: string;                      // # on_goal: bare knot
  onInterrupt?: OnInterruptSpec;        // # on_interrupt: lane
  options?: string[];                   // raw # option: values for the decide lane
  inputVar?: string;                    // # input_var: receiving the interjection text
}

/** What StoryPlayer's assembler hands back for the one plan call. */
export interface AssembledMonologuePrompt {
  system: string;
  user: string;
  maxTokens: number;
  temperature: number;
}

export interface MonologueCtx {
  // Markup-facing reactive state — stays $state in StoryPlayer. The getter
  // returns the live deep proxy (field writes through it stay reactive);
  // the setter replaces the whole object.
  getMonologueState(): MonologueState;
  setMonologueState(v: MonologueState): void;
  getGenerationSession(): number;
  getIsStreaming(): boolean;
  getInterruptText(): string;
  setInterruptText(v: string): void;
  setCurrentText(v: string): void;
  getCurrentTags(): StoryTags;
  setCurrentTags(v: StoryTags): void;
  setWaitingForContinue(v: boolean): void;
  setIsStreaming(v: boolean): void;
  setDisplayedText(v: string): void;
  /** The in-box "[name] is thinking" spinner row — the SAME affordance the
   *  conversation flow shows while a reply generates. */
  setThinkingSpeaker(v: string | null): void;
  /** Push the visible utterance into the scrollable in-scene stack (the
   *  standard knot-clears/stitch-appends presentation) before revealing the
   *  next statement — monologue statements append like any within-knot
   *  dialogue instead of replacing each other. */
  stackCurrentUtterance(): void;
  /** Push the player's own line (an interjection) into the stack under
   *  "You", so the transcript shows what they cut in with. */
  stackPlayerLine(text: string): void;
  /** Live-stream bookkeeping shared with the beat/conversation pipelines:
   *  registering the handle lets story-end shutdown and a breakout supersede
   *  truly abort the backend decode, exactly like a conversation reply. */
  setActiveStreamParser(p: ReturnType<typeof createDialogueStreamParser> | null): void;
  setActiveLlmStream(s: StreamHandle | null): void;
  // Collaborators — ALL monologue text renders through the live paged
  // typewriter (the conversation reveal engine), cached statements included.
  textReveal: Pick<TextReveal, "startLiveReveal" | "finishLiveReveal" | "flushLiveReveal">;
  dialogueSlots: Pick<DialogueSlotRegistry, "slotFor" | "noteUse">;
  getEngine(): InkEngine | null;
  isQteActive(): boolean;
  /** Speaking is not idling: a gate never fires while the player dictates. */
  isDictationActive(): boolean;
  /** Start the # gap: wait as a STANDARD story timer (TimerManager), so it
   *  shows in the usual timer widget and honours # timer_visible: /
   *  # timer_style: / # timer_position: / # timer_urgency: and the player's
   *  timer appearance settings. `onDone` fires when it runs out; the handle
   *  cancels it silently. */
  startGapTimer(delay: GapDelay, onDone: () => void): { cancel(): void };
  getCharacterForSpeaker(speaker?: string): Character | null;
  getCharacterPromptForSpeaker(speaker?: string): Promise<string>;
  getStandingDirection(slotName?: string): string;
  /** The ONE plan prompt — assembled by StoryPlayer's assembleBeatPrompt so
   *  the monologue shares the beat's section gradient (Stats, memories,
   *  recent exchanges) and only the Delivery rubric differs. */
  assembleMonologuePrompt(plan: MonologuePlan): Promise<AssembledMonologuePrompt | null>;
  // "A line was shown" ($lib/player/shownLines): every statement, verbatim
  // mark, acknowledgment, quoted reply and player interjection is recorded —
  // Recent Exchanges and memory together — the moment it has been shown in
  // full. A statement cut off mid-typing is never recorded.
  /** Capture the monologue's scene (write gate + witnesses + present cast). */
  stampScene(speaker?: string): SceneStamp;
  commitCharacterLine(line: CharacterLine): boolean;
  commitPlayerLine(line: PlayerLine): boolean;
  advanceStory(): void | Promise<void>;
  /** # input_var: write for an interjection (Bridge-logged by StoryPlayer). */
  captureInputVar(variable: string, text: string): void;
  /** Leave the monologue for `knot` (an exit lane). Resolves false when the
   *  target is not a knot — the caller then falls back to acknowledging. */
  divertTo(knot: string, reason: string): Promise<boolean>;
}

/** Thinking row delay when a gate elapses before the next statement has landed. */
const SILENT_WAIT_BEFORE_THINKING_MS = 1000;
/** Goal-judge budget: a small JSON verdict on slot 1. */
const GOAL_JUDGE_MAX_TOKENS = 24;
const GOAL_JUDGE_TIMEOUT_MS = 8000;
/** Re-check cadence while an advance waits for the stream. */
const READY_POLL_MS = 75;
/** Gate re-arm step while the player is dictating. */
const DICTATION_DEFER_MS = 250;

export function createMonologue(ctx: MonologueCtx) {
  /** The CURRENT monologue state object — always re-read so a mid-await
   *  replacement is seen exactly like the old live component variable. */
  const state = () => ctx.getMonologueState();

  // Prevent fast-click re-entry while a monologue advance is already in progress
  let monologueAdvanceInFlight = false;

  // The character prompt is identical for every statement and acknowledgment
  // of one monologue (same speaker, same session) — fetch it once.
  let cachedCharacterPrompt: { session: number; speaker: string; prompt: string } | null = null;

  // Module-owned stream bookkeeping. The plan stream is registered as the
  // component's activeLlmStream too (so a breakout supersede aborts it), but
  // the module cancels it itself on every reset: supersedeActivePipeline is
  // a no-op at IDLE once an acknowledgment has nulled the registration.
  let planStream: StreamHandle | null = null;
  let listParser: NumberedListParser | null = null;
  /** The model's numbered items, by plan index (verbatim marks never come from here). */
  let modelItems: string[] = [];
  /** Final-statement index → plan index (identity until the stream ends; compacted after). */
  let planIndexOf: number[] = [];
  /** The armed gate: a standard story timer while a # gap: / [hold:] runs,
   *  or a short silent re-check while the player dictates. */
  let gateTimer: { cancel(): void } | null = null;
  let thinkingRowTimer: ReturnType<typeof setTimeout> | null = null;
  /** The scene this monologue is spoken in, stamped when it opens. Null
   *  outside a monologue (a commit then stamps the scene current right now). */
  let sceneStamp: SceneStamp | null = null;

  async function characterPromptFor(speaker: string, session: number): Promise<string> {
    if (
      cachedCharacterPrompt &&
      cachedCharacterPrompt.session === session &&
      cachedCharacterPrompt.speaker === speaker
    ) {
      return cachedCharacterPrompt.prompt;
    }
    const prompt = await ctx.getCharacterPromptForSpeaker(speaker);
    cachedCharacterPrompt = { session, speaker, prompt };
    return prompt;
  }

  function cancelGate(): void {
    if (gateTimer !== null) {
      gateTimer.cancel();
      gateTimer = null;
    }
    if (thinkingRowTimer !== null) {
      clearTimeout(thinkingRowTimer);
      thinkingRowTimer = null;
    }
    state().autoAdvanceArmed = false;
  }

  function cancelPlanStream(): void {
    if (planStream) {
      planStream.cancel();
      planStream = null;
    }
    listParser = null;
    modelItems = [];
    planIndexOf = [];
  }

  function resetMonologueState(nextSession = 0): void {
    cachedCharacterPrompt = null;
    sceneStamp = null;
    cancelGate();
    cancelPlanStream();
    ctx.setMonologueState({
      active: false,
      beat: "",
      speaker: "",
      statements: [],
      displayedIndex: -1,
      isGenerating: false,
      awaitingStatement: false,
      maxStatements: 5,
      generationSession: nextSession,
      interruptCount: 0,
      maxInterrupts: 0,
      isAcknowledging: false,
      plan: null,
      streamDone: false,
      autoAdvanceArmed: false,
    });
  }

  function isMonologueSessionValid(expectedSession: number): boolean {
    return (
      state().active &&
      state().generationSession === expectedSession &&
      ctx.getGenerationSession() === expectedSession
    );
  }

  /**
   * The Interject button gates only on the player-facing waits (a reply
   * streaming, an advance waiting on the stream, an ack in flight) and the
   * budget — NOT on the plan stream still decoding: the acknowledgment
   * simply queues behind it on the same slot for a few seconds at most.
   */
  function canSubmitMonologueInterrupt(): boolean {
    if (ctx.isQteActive()) return false;
    return (
      state().active &&
      state().generationSession === ctx.getGenerationSession() &&
      !state().awaitingStatement &&
      !state().isAcknowledging &&
      !ctx.getIsStreaming() &&
      state().interruptCount < state().maxInterrupts
    );
  }

  // ── Statement resolution ───────────────────────────────────────────────

  /** Plan statement k's final text: a verbatim mark, else the model's item k. */
  function resolvedAt(k: number): string | undefined {
    const ps = state().plan?.statements[k];
    if (!ps) return undefined;
    return ps.verbatim ?? modelItems[k];
  }

  /** While streaming: statements = the contiguous resolved prefix (identity mapping). */
  function syncReadyPrefix(): void {
    const plan = state().plan;
    if (!plan) return;
    const out: string[] = [];
    for (let k = 0; k < plan.statements.length; k++) {
      const t = resolvedAt(k);
      if (t === undefined) break;
      out.push(t);
    }
    if (out.length > state().statements.length) {
      state().statements = out;
      planIndexOf = out.map((_, i) => i);
    }
  }

  /**
   * The stream is over: compact what we have. Displayed statements stay
   * exactly as shown; beyond them every verbatim mark prints and every
   * model item that exists is kept, in plan order. Missing items are
   * logged and the planned count reconciled downward.
   */
  function finalizeStream(truncated: boolean): void {
    const plan = state().plan;
    if (!plan) return;
    if (listParser) {
      modelItems = listParser.end({ truncated });
      listParser = null;
    }
    const displayedCount = state().displayedIndex + 1;
    const final: string[] = [];
    const mapping: number[] = [];
    let missing = 0;
    for (let k = 0; k < plan.statements.length; k++) {
      if (k < displayedCount) {
        final.push(state().statements[k]);
        mapping.push(planIndexOf[k] ?? k);
        continue;
      }
      const t = resolvedAt(k);
      if (t !== undefined) {
        final.push(t);
        mapping.push(k);
      } else {
        missing++;
      }
    }
    state().statements = final;
    planIndexOf = mapping;
    state().maxStatements = final.length;
    state().streamDone = true;
    state().isGenerating = false;
    if (missing > 0 || truncated) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "llm",
        severity: "warning",
        source: "monologue",
        message: `monologue: ${plan.statements.length} planned, ${final.length} delivered${truncated ? " (truncated)" : ""}`,
        details: { speaker: state().speaker, missing, truncated },
      });
    }
  }

  // ── The plan stream ────────────────────────────────────────────────────

  /**
   * Fire the ONE generation call for the whole monologue and feed its
   * decoded `dialogue` text through the numbered-list parser. Resolves when
   * the FIRST statement is ready (or the stream ends first) with whether any
   * statement exists; the rest keep landing in the background.
   */
  async function startPlanStream(
    expectedSession: number,
    parser: NumberedListParser,
    onFirstDisplayable: () => void
  ): Promise<boolean> {
    const plan = state().plan;
    if (!plan) return false;
    const speaker = state().speaker;
    const assembled = await ctx.assembleMonologuePrompt(plan);
    if (!assembled || !isMonologueSessionValid(expectedSession)) return false;

    const jsonParser = createDialogueStreamParser();
    const slot = ctx.dialogueSlots.slotFor(speaker);
    ctx.dialogueSlots.noteUse(speaker, slot);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "llm",
      severity: "safe",
      source: "monologue",
      message: `Generating ${plan.statements.length} statements in one stream (${plan.marks.length} marks)`,
      details: {
        speaker,
        maxTokens: assembled.maxTokens,
        timed: plan.timed,
        warnings: plan.warnings,
      },
    });

    const stream = await streamCompletion(assembled.user, assembled.system, assembled.temperature, assembled.maxTokens, {
      idSlot: slot,
      cachePrompt: true,
      // The grammar pins `dialogue` to ONE string (the numbered list) — a
      // list-shaped `dialogue: [...]` is what lost whole monologues before.
      responseFormat: MONOLOGUE_PLAN_FORMAT,
    });
    if (!isMonologueSessionValid(expectedSession)) {
      stream.cancel();
      return false;
    }
    planStream = stream;
    ctx.setActiveLlmStream(stream);
    state().isGenerating = true;
    state().streamDone = false;
    const statusToken = claimGenerationStatus();
    let sawDisplayable = false;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const settle = (v: boolean) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      // A verbatim first mark is ready before a single token lands.
      syncReadyPrefix();
      if (state().statements.length > 0) settle(true);
      const release = () => {
        clearGenerationStatus(statusToken);
        if (planStream === stream) {
          planStream = null;
          ctx.setActiveLlmStream(null);
        }
      };

      stream.onToken((token) => {
        clearGenerationStatus(statusToken);
        if (!isMonologueSessionValid(expectedSession) || planStream !== stream) return;
        const displayable = jsonParser.feed(token);
        if (!displayable) return;
        if (!sawDisplayable) {
          sawDisplayable = true;
          onFirstDisplayable();
        }
        const newly = parser.feed(displayable);
        if (newly.length === 0) return;
        modelItems.push(...newly);
        syncReadyPrefix();
        if (state().statements.length > 0) settle(true);
      });
      stream.onSlow((notice) => {
        if (!isMonologueSessionValid(expectedSession)) return;
        reportGenerationStatus(statusToken, notice);
      });
      stream.onDone((result) => {
        release();
        if (!isMonologueSessionValid(expectedSession) || result.cancelled) {
          settle(false);
          return;
        }
        // Bare-text fallback: the model skipped the JSON envelope entirely,
        // so the dialogue parser never opened. Route the whole reply through
        // the same lenient extractor a conversation reply uses.
        if (jsonParser.getState() === "BUFFERING") {
          const raw = extractDialogue(result.fullText);
          if (raw && !raw.startsWith("[")) parser.feed(raw);
        }
        // Still inside the dialogue value at the end = the closing quote (or
        // bracket) never came: the reply was cut (max_tokens) or malformed.
        const truncated = jsonParser.getState() === "IN_DIALOGUE" || jsonParser.getState() === "IN_ARRAY";
        finalizeStream(truncated);
        settle(state().statements.length > 0);
      });
      stream.onError((err) => {
        release();
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: "llm",
          severity: "warning",
          source: "monologue",
          message: `monologue stream failed: ${err}`,
          details: { speaker },
        });
        if (isMonologueSessionValid(expectedSession)) finalizeStream(true);
        settle(state().statements.length > 0);
      });
    });
  }

  // ── Playout ────────────────────────────────────────────────────────────

  /**
   * Statement `index` has been shown in full — the character said it. Record
   * it NOW (Recent Exchanges + memory), not at the next advance: an
   * interjection, a breakout, an exit lane or a knot change right after it
   * must find the line already on the record, in the order it was spoken.
   */
  function commitStatement(index: number): void {
    const text = state().statements[index];
    if (!text) return;
    ctx.commitCharacterLine({
      speaker: state().speaker,
      text,
      beat: state().beat || undefined,
      stamp: sceneStamp ?? undefined,
    });
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'monologue',
      message: `Statement ${index + 1} shown — recorded`,
      details: { speaker: state().speaker },
    });
  }

  async function displayMonologueStatement(index: number, expectedSession: number): Promise<boolean> {
    if (!isMonologueSessionValid(expectedSession)) {
      return false;
    }

    const statement = state().statements[index];
    if (!statement) {
      return false;
    }

    // Standard within-knot presentation: the previous utterance (earlier
    // statement, or the scene content before the monologue) condenses into
    // the scrollable stack and the new statement appends beneath it. The
    // statement is about to type — drop any thinking row raised by the
    // advance's wait-for-generation path.
    ctx.stackCurrentUtterance();
    ctx.setThinkingSpeaker(null);

    // Update speaker display
    ctx.setCurrentTags({ ...ctx.getCurrentTags(), speaker: state().speaker });

    // Reveal the statement through the SAME live paged typewriter every
    // conversation reply and speculation hit uses (finishLiveReveal with no
    // live stream = reveal-from-scratch). One reveal engine: paging,
    // tap-to-fill/advance, the streaming cursor, and pacing quirks all
    // behave identically to a conversation — never a stall-then-dump.
    ctx.setCurrentText(statement);
    ctx.setDisplayedText("");
    await ctx.textReveal.finishLiveReveal(statement);
    if (!isMonologueSessionValid(expectedSession)) {
      return false;
    }

    // Mark as displayed — and said.
    state().displayedIndex = index;
    commitStatement(index);
    return true;
  }

  /**
   * The wait before final-index `i` plays: its mark's hold, else the gap —
   * milliseconds, or a preset NAME (drawn fresh from the player's range when
   * the timer starts).
   */
  function preDelayFor(i: number): GapDelay {
    const plan = state().plan;
    if (!plan) return 0;
    const pi = planIndexOf[i] ?? i;
    const st = plan.statements[pi];
    if (!st) return endDelay(plan);
    return st.preDelayPreset ?? st.preDelayMs;
  }

  /** The wait after the LAST statement before the speech ends (the gap). */
  function endDelay(plan: MonologuePlan): GapDelay {
    return plan.gapPreset ?? plan.gapMs;
  }

  /**
   * After statement `i` has revealed: either wait for a tap (no gap) or arm
   * the gate for the next statement — or, after the last one, for the end.
   */
  function scheduleNext(i: number, expectedSession: number): void {
    const plan = state().plan;
    if (!plan || !isMonologueSessionValid(expectedSession)) return;
    const nextIndex = i + 1;
    const isLast = state().streamDone ? nextIndex >= state().statements.length : nextIndex >= plan.statements.length;
    const delay = isLast ? endDelay(plan) : preDelayFor(nextIndex);
    // A monologue riding a `...` ends on a tap, timed or not: the `...` is
    // the player's click to move on, so the gap never ends the speech.
    if ((isLast && state().holdAtEnd) || (typeof delay === "number" && delay <= 0)) {
      state().autoAdvanceArmed = false;
      ctx.setWaitingForContinue(true);
      return;
    }
    ctx.setWaitingForContinue(false);
    armGate(delay, expectedSession);
  }

  /**
   * Arm the gate for `delayMs`: the wait runs as a standard story timer
   * (visible in the player's usual timer widget unless the knot says
   * # timer_visible: false). When it runs out the next statement plays —
   * unless the player is dictating, in which case it re-checks silently.
   */
  function armGate(delay: GapDelay, expectedSession: number): void {
    gateTimer?.cancel();
    state().autoAdvanceArmed = true;
    gateTimer = ctx.startGapTimer(delay, () => onGateElapsed(expectedSession));
  }

  function onGateElapsed(expectedSession: number): void {
    gateTimer = null;
    if (!isMonologueSessionValid(expectedSession)) return;
    if (ctx.isDictationActive()) {
      const id = setTimeout(() => onGateElapsed(expectedSession), DICTATION_DEFER_MS);
      gateTimer = { cancel: () => clearTimeout(id) };
      return;
    }
    state().autoAdvanceArmed = false;
    void advanceMonologue({ fromGate: true });
  }

  /**
   * Open the monologue: fire the plan stream, type statement 1 live as it
   * decodes (a verbatim first mark shows at once instead), honour its hold,
   * then arm the gate / continue prompt. Returns false when NO statement
   * could be produced (the caller abandons the beat and moves on).
   */
  async function beginMonologue(expectedSession: number): Promise<boolean> {
    if (!isMonologueSessionValid(expectedSession)) return false;
    const plan = state().plan;
    if (!plan || plan.statements.length === 0) return false;
    const { speaker } = state();
    const speakerChar = ctx.getCharacterForSpeaker(speaker);
    if (!speakerChar) return false;

    for (const warning of plan.warnings) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "warning",
        source: "monologue",
        message: `monologue plan: ${warning}`,
        details: { speaker },
      });
    }

    // Standard presentation: prior scene content condenses into the stack,
    // the speaker's nameplate + thinking row carry the wait.
    ctx.stackCurrentUtterance();
    ctx.setCurrentTags({ ...ctx.getCurrentTags(), speaker });
    ctx.setThinkingSpeaker(speaker);
    // The speech belongs to the scene it opens in: its # no_memory: /
    // # memory_store: and its # room: hold for every line of it.
    sceneStamp = ctx.stampScene(speaker);

    const parser = createNumberedListParser(plan.statements.length, {
      speakerName: speakerChar.definition.name,
      targetWords: plan.statements.map((s) => s.targetWords),
    });
    listParser = parser;
    modelItems = [];
    planIndexOf = [];

    // Statement 1 types live from the stream — unless it is a verbatim mark,
    // which is ready now and reveals from scratch like a cached line.
    const liveReveal = plan.statements[0].verbatim === undefined;
    if (liveReveal) {
      ctx.setIsStreaming(true);
      ctx.setDisplayedText("");
      ctx.textReveal.startLiveReveal(parser);
    }

    let ready = false;
    try {
      ready = await startPlanStream(expectedSession, parser, () => {
        if (liveReveal) ctx.setThinkingSpeaker(null);
      });
    } finally {
      if (!ready || !isMonologueSessionValid(expectedSession) || state().statements.length === 0) {
        if (liveReveal) ctx.textReveal.flushLiveReveal();
        ctx.setIsStreaming(false);
      }
    }
    if (!isMonologueSessionValid(expectedSession)) {
      ctx.setThinkingSpeaker(null);
      return false;
    }
    if (!ready || state().statements.length === 0) {
      ctx.setThinkingSpeaker(null);
      return false;
    }

    // A hold on the first mark is a fixed pre-roll (the statement is parsed,
    // the nameplate is up; the LLM call was never delayed by it).
    const hold = plan.statements[0].preDelayMs;
    if (hold > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, hold));
      if (!isMonologueSessionValid(expectedSession)) {
        if (liveReveal) ctx.textReveal.flushLiveReveal();
        ctx.setIsStreaming(false);
        return false;
      }
    }

    ctx.setThinkingSpeaker(null);
    const first = state().statements[0];
    ctx.setCurrentText(first);
    await ctx.textReveal.finishLiveReveal(first);
    ctx.setIsStreaming(false);
    if (!isMonologueSessionValid(expectedSession)) return false;

    state().displayedIndex = 0;
    commitStatement(0);
    state().awaitingStatement = false;
    scheduleNext(0, expectedSession);
    return true;
  }

  /**
   * The beat produced nothing playable (stream error, empty reply, no
   * character): log it, drop the monologue, take the knot's fallthrough
   * choice if there is one, and let the caller's pipeline carry on to
   * whatever follows — never a stuck box.
   */
  function abandonMonologue(reason: string): void {
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "llm",
      severity: "warning",
      source: "monologue",
      message: `monologue abandoned: ${reason}`,
      details: { speaker: state().speaker, beat: state().beat.substring(0, 80) },
    });
    ctx.setThinkingSpeaker(null);
    resetMonologueState(state().generationSession);
    ctx.setWaitingForContinue(false);
    chooseFallthrough();
  }

  // ── Interjections ──────────────────────────────────────────────────────

  /**
   * Token-stream one LLM call into the STANDARD box — the same mechanics as
   * a conversation reply: parser-driven live paged typewriter, the in-box
   * thinking row clearing on the first displayable words, and the stream
   * handle registered so story-end shutdown / a breakout supersede truly
   * abort the backend decode. Returns the extracted dialogue, or null when
   * the session died mid-call. The plan stream's registration is restored
   * afterwards if it is still decoding.
   */
  async function streamToBox(
    prompt: string,
    characterPrompt: string,
    temperature: number,
    maxTokens: number,
    slot: number,
    expectedSession: number,
  ): Promise<string | null> {
    ctx.setIsStreaming(true);
    ctx.setDisplayedText("");
    const parser = createDialogueStreamParser();
    ctx.setActiveStreamParser(parser);
    ctx.textReveal.startLiveReveal(parser);

    const stream = await streamCompletion(prompt, characterPrompt, temperature, maxTokens, {
      idSlot: slot,
      cachePrompt: true,
      responseFormat: characterReplyFormat(),
    });
    ctx.setActiveLlmStream(stream);
    const statusToken = claimGenerationStatus();

    let fullText = "";
    let cancelled = false;
    try {
      fullText = await new Promise<string>((resolve, reject) => {
        stream.onToken((token) => {
          clearGenerationStatus(statusToken);
          if (!isMonologueSessionValid(expectedSession)) return;
          const displayable = parser.feed(token);
          if (displayable) {
            // First visible words replace the "[name] is thinking" row.
            ctx.setThinkingSpeaker(null);
          }
        });
        stream.onSlow((notice) => {
          if (!isMonologueSessionValid(expectedSession)) return;
          reportGenerationStatus(statusToken, notice);
        });
        stream.onDone((result) => {
          cancelled = result.cancelled === true;
          resolve(result.fullText);
        });
        stream.onError((err) => reject(new Error(err)));
      });
    } finally {
      clearGenerationStatus(statusToken);
      ctx.setActiveStreamParser(null);
      ctx.setActiveLlmStream(planStream);
      ctx.setIsStreaming(false);
    }

    if (cancelled || !isMonologueSessionValid(expectedSession)) return null;

    const dialogue = extractDialogue(fullText);
    // Speculation-hit-style path (no token ever displayed) still clears the row.
    ctx.setThinkingSpeaker(null);
    ctx.setCurrentText(dialogue);
    await ctx.textReveal.finishLiveReveal(dialogue);
    if (!isMonologueSessionValid(expectedSession)) return null;
    return dialogue;
  }

  /** The marks still to come after the displayed statement, for the ack prompt. */
  function remainingMarks(): { text: string; verbatim: boolean }[] {
    const plan = state().plan;
    if (!plan || plan.marks.length === 0) return [];
    const displayedPlanIndex = planIndexOf[state().displayedIndex] ?? state().displayedIndex;
    const seen = new Set<number>();
    const out: { text: string; verbatim: boolean }[] = [];
    for (const s of plan.statements) {
      if (s.index <= displayedPlanIndex || s.markIndex < 0 || seen.has(s.markIndex)) continue;
      seen.add(s.markIndex);
      const mark = plan.marks[s.markIndex];
      out.push({ text: mark.text, verbatim: mark.verbatim });
    }
    return out;
  }

  /**
   * Judge one interjection against the beat's # goal: on the helper slot.
   * Any failure (timeout, error, unparseable) is `false` — never a guessed
   * yes, so a goal exit only ever fires on a clear verdict.
   */
  async function judgeMonologueGoal(goal: string, playerText: string): Promise<boolean> {
    const lastStatement = state().statements[state().displayedIndex] ?? "";
    const prompt = buildGoalJudgePrompt({ goal, lastStatement, playerText });
    try {
      const raw = await new Promise<string>((resolve, reject) => {
        const handle = setTimeout(() => reject(new Error("goal judge timed out")), GOAL_JUDGE_TIMEOUT_MS);
        simpleCompletion(prompt, GOAL_JUDGE_SYSTEM_PROMPT, 0.1, GOAL_JUDGE_MAX_TOKENS, {
          idSlot: LLM_SLOT_MEMORY_QUERY,
          cachePrompt: false,
          responseFormat: GOAL_JUDGE_FORMAT,
        }).then(
          (r) => { clearTimeout(handle); resolve(r); },
          (e) => { clearTimeout(handle); reject(e); }
        );
      });
      const met = parseGoalJudgeReply(raw);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "llm",
        severity: "safe",
        source: "monologue",
        message: `monologue goal ${met ? "MET" : "not met"} by "${playerText}"`,
        details: { goal, reply: raw.substring(0, 120) },
      });
      return met;
    } catch (e) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "llm",
        severity: "warning",
        source: "monologue",
        message: `monologue goal judge failed (treated as not met): ${String(e)}`,
        details: { goal },
      });
      return false;
    }
  }

  /**
   * Submit a free-text interjection during the monologue. The lanes, in
   * order: # goal: judged → # on_goal: exit; `# on_interrupt: decide` →
   * the winning # option:'s exit (no verdict RESUMES — never a soft lock);
   * `-> knot` exit; a quoted reply; else a generated acknowledgment under
   * the authored direction. After any non-exit lane the pre-generated
   * remainder plays on unchanged.
   */
  async function submitMonologueInterrupt(): Promise<void> {
    if (!ctx.getInterruptText().trim() || !canSubmitMonologueInterrupt()) return;

    const userInterrupt = ctx.getInterruptText().trim();
    ctx.setInterruptText("");
    cancelGate();
    const expectedSession = state().generationSession;

    ctx.setMonologueState({
      ...state(),
      interruptCount: state().interruptCount + 1,
      isAcknowledging: true,
    });

    // Conversation-flow presentation for the wait: no continue prompt, the
    // interrupted statement condenses into the stack, and the in-box
    // "[name] is thinking" row carries the pause until tokens arrive.
    ctx.setWaitingForContinue(false);
    ctx.stackCurrentUtterance();
    ctx.stackPlayerLine(userInterrupt);
    ctx.setThinkingSpeaker(state().speaker);

    // The player's line is on screen: record it — Recent Exchanges (marked
    // as an interjection) and memory (their words as they said them).
    ctx.commitPlayerLine({
      text: userInterrupt,
      inputMode: "keyboard",
      addressee: state().speaker,
      historyContent: `[Interjection during monologue]: ${userInterrupt}`,
      stamp: sceneStamp ?? undefined,
    });

    // # input_var: — the interjection is the captured line.
    const inputVar = state().inputVar;
    if (inputVar) ctx.captureInputVar(inputVar, userInterrupt);

    // 1. Goal first: the password beats every other lane.
    const goal = state().goal;
    const onGoal = state().onGoal;
    if (goal && onGoal) {
      const met = await judgeMonologueGoal(goal, userInterrupt);
      if (!isMonologueSessionValid(expectedSession)) return;
      if (met && (await ctx.divertTo(onGoal, "goal met"))) return;
      if (!isMonologueSessionValid(expectedSession)) return;
    }

    const spec = state().onInterrupt;

    // 2. decide: classify against this beat's # option: lines.
    if (spec?.kind === "decide") {
      const options = (state().options ?? [])
        .map(parseOptionValue)
        .filter((o): o is ParsedDecideOption => o !== null);
      if (options.length === 0) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: "ink",
          severity: "warning",
          source: "monologue",
          message: `# on_interrupt: decide has no # option: lines — resuming`,
          details: { interjection: userInterrupt },
        });
      } else {
        const result = await decideCategory(
          userInterrupt,
          options.map((o) => ({ label: o.label, description: o.description, divert: o.divert }))
        );
        if (!isMonologueSessionValid(expectedSession)) return;
        const chosen = result.index >= 0 ? options[result.index] : null;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: "ink",
          severity: "safe",
          source: "monologue",
          message: `monologue: interjection classified ${chosen ? `"${chosen.label}"` : "none"}${chosen?.divert ? ` → ${chosen.divert}` : ", resuming"}`,
          details: { interjection: userInterrupt, options: options.map((o) => o.label), ...result },
        });
        if (chosen?.divert && (await ctx.divertTo(chosen.divert, `interjection classified "${chosen.label}"`))) return;
        if (!isMonologueSessionValid(expectedSession)) return;
      }
    }

    // 3. Unconditional exit.
    if (spec?.kind === "divert") {
      if (await ctx.divertTo(spec.knot, "interjection")) return;
      if (!isMonologueSessionValid(expectedSession)) return;
    }

    // 4. Authored reply, no LLM.
    if (spec?.kind === "quote") {
      await showQuotedReply(spec.text);
      return;
    }

    // 5. Generated acknowledgment (directed or default), then resume.
    await generateMonologueAcknowledgment(userInterrupt, spec?.kind === "direction" ? spec.text : undefined);
  }

  /** `# on_interrupt: "…"` — the authored reply, no LLM call. */
  async function showQuotedReply(text: string): Promise<void> {
    const expectedSession = state().generationSession;
    ctx.setThinkingSpeaker(null);
    ctx.setCurrentText(text);
    ctx.setDisplayedText("");
    await ctx.textReveal.finishLiveReveal(text);
    if (!isMonologueSessionValid(expectedSession)) return;
    ctx.commitCharacterLine({
      speaker: state().speaker,
      text,
      beat: state().beat || undefined,
      stamp: sceneStamp ?? undefined,
    });
    ctx.setMonologueState({ ...state(), isAcknowledging: false });
    scheduleNext(state().displayedIndex, expectedSession);
  }

  /**
   * Generate a brief in-character acknowledgment for a player interjection,
   * then resume the plan (re-arming the gate when the monologue is timed).
   */
  async function generateMonologueAcknowledgment(playerInterrupt: string, direction?: string): Promise<void> {
    const expectedSession = state().generationSession;
    if (!isMonologueSessionValid(expectedSession)) {
      ctx.setThinkingSpeaker(null);
      ctx.setMonologueState({ ...state(), isAcknowledging: false });
      return;
    }

    const speakerChar = ctx.getCharacterForSpeaker(state().speaker);
    if (!speakerChar) {
      ctx.setThinkingSpeaker(null);
      ctx.setMonologueState({ ...state(), isAcknowledging: false });
      return;
    }

    const prompt = buildAckPrompt({
      standingDirection: ctx.getStandingDirection(state().speaker),
      beat: state().beat,
      said: state().statements.slice(0, state().displayedIndex + 1),
      remaining: remainingMarks(),
      playerText: playerInterrupt,
      direction,
      jsonReminder: JSON_REMINDER,
    });

    const characterPrompt = await characterPromptFor(state().speaker, expectedSession);
    if (!isMonologueSessionValid(expectedSession)) {
      ctx.setThinkingSpeaker(null);
      return;
    }

    // Token-stream the acknowledgment into the SAME box, same mechanics as a
    // conversation reply (the caller already stacked the interrupted
    // statement and raised the thinking row).
    const ackSlot = ctx.dialogueSlots.slotFor(state().speaker);
    ctx.dialogueSlots.noteUse(state().speaker, ackSlot);
    const ackText = await streamToBox(
      prompt,
      characterPrompt,
      speakerChar.definition.temperature ?? 0.7,
      100,
      ackSlot,
      expectedSession,
    );
    if (ackText === null) {
      ctx.setThinkingSpeaker(null);
      return;
    }
    ctx.commitCharacterLine({
      speaker: state().speaker,
      text: ackText,
      beat: direction ?? (state().beat || undefined),
      stamp: sceneStamp ?? undefined,
    });

    // Keep the ready statements — the monologue continues unchanged
    ctx.setMonologueState({
      ...state(),
      isAcknowledging: false,
    });

    // Resume after a beat.
    await new Promise(resolve => setTimeout(resolve, 500));
    if (!isMonologueSessionValid(expectedSession)) {
      return;
    }
    scheduleNext(state().displayedIndex, expectedSession);
  }

  // ── Advance / end ──────────────────────────────────────────────────────

  /**
   * Advance to the next statement. Called by a tap/Enter (fromGate false) or
   * by the gate timer (fromGate true). A timed wait is never hurried: a tap
   * during an armed gate is ignored, so the speech keeps its authored pace.
   */
  async function advanceMonologue(opts: { fromGate?: boolean } = {}): Promise<void> {
    if (!state().active || monologueAdvanceInFlight) return;
    const expectedSession = state().generationSession;
    if (!isMonologueSessionValid(expectedSession)) return;

    if (gateTimer !== null && !opts.fromGate) return;

    // The tap a held end was waiting for: just end.
    if (state().endHeld) {
      endMonologue();
      return;
    }

    monologueAdvanceInFlight = true;
    ctx.setWaitingForContinue(false);

    try {
      // (The statement on screen was recorded when its reveal finished — see
      // commitStatement. Nothing is owed here.)
      const nextIndex = state().displayedIndex + 1;

      // Ready — display at once.
      if (nextIndex < state().statements.length) {
        const displayed = await displayMonologueStatement(nextIndex, expectedSession);
        if (!displayed) return;
        scheduleNext(nextIndex, expectedSession);
        return;
      }

      // Nothing more will come — the monologue is complete.
      if (state().streamDone) {
        endOrHold(opts.fromGate);
        return;
      }

      // The gate (or tap) beat the stream: wait silently, then with the
      // standard in-box "[name] is thinking" row if it drags on.
      state().awaitingStatement = true;
      thinkingRowTimer = setTimeout(() => {
        thinkingRowTimer = null;
        if (isMonologueSessionValid(expectedSession) && state().awaitingStatement) {
          ctx.setThinkingSpeaker(state().speaker);
        }
      }, SILENT_WAIT_BEFORE_THINKING_MS);

      while (
        isMonologueSessionValid(expectedSession) &&
        nextIndex >= state().statements.length &&
        !state().streamDone
      ) {
        await new Promise(resolve => setTimeout(resolve, READY_POLL_MS));
      }
      if (thinkingRowTimer !== null) {
        clearTimeout(thinkingRowTimer);
        thinkingRowTimer = null;
      }

      if (!isMonologueSessionValid(expectedSession)) {
        ctx.setThinkingSpeaker(null);
        return;
      }

      state().awaitingStatement = false;

      if (nextIndex < state().statements.length) {
        const displayed = await displayMonologueStatement(nextIndex, expectedSession);
        if (!displayed) return;
        scheduleNext(nextIndex, expectedSession);
      } else {
        // The stream ended without producing it — end the monologue
        ctx.setThinkingSpeaker(null);
        endOrHold(opts.fromGate);
      }
    } finally {
      if (state().generationSession === expectedSession) {
        state().awaitingStatement = false;
      }
      monologueAdvanceInFlight = false;
    }
  }

  /**
   * The speech is over. A gate (timer) reaching the end of a monologue that
   * rode a `...` doesn't end it — that happens when the stream came up short
   * of the plan, so scheduleNext couldn't know the shown statement was the
   * last. Hold for the player's tap instead, same as the planned last one.
   */
  function endOrHold(fromGate: boolean | undefined): void {
    if (fromGate && state().holdAtEnd) {
      state().endHeld = true;
      ctx.setWaitingForContinue(true);
      return;
    }
    endMonologue();
  }

  /** Take the knot's `+ []` fallthrough choice when one is offered. */
  function chooseFallthrough(): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const currentChoices = engine.getChoices();
    if (currentChoices.length === 0) return;
    const fallthroughIndex = currentChoices.findIndex(c => c.text.trim() === '');
    if (fallthroughIndex >= 0) {
      console.log(`[Monologue] Auto-selecting fallthrough choice at index ${fallthroughIndex}`);
      engine.choose(fallthroughIndex);
    }
  }

  /**
   * End the monologue and continue the story
   */
  function endMonologue(): void {
    // The monologue is over — no reply is owed; drop any lingering wait row.
    ctx.setThinkingSpeaker(null);
    cancelGate();

    // Discard any ready-but-unsaid statements (they never happened)
    const unsaidCount = state().statements.length - (state().displayedIndex + 1);
    if (unsaidCount > 0) {
      console.log(`[Monologue] Discarding ${unsaidCount} unsaid statements`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'monologue',
        message: `Monologue ended, discarded ${unsaidCount} cached statements`,
        details: { speaker: state().speaker, totalGenerated: state().statements.length }
      });
    }

    // Condense the final statement into the stack WHILE the monologue is
    // still active — the stack keeps every monologue line (the cap exemption
    // in stackCurrentUtterance), so the whole monologue survives as one
    // large statement. Left to advanceStory's own stacking, this last line
    // would stack AFTER the reset below and re-apply the conversation cap,
    // trimming the head of the transcript.
    ctx.stackCurrentUtterance();

    // Reset state (cancels the plan stream if it is somehow still decoding)
    resetMonologueState();

    ctx.setWaitingForContinue(false);

    // If there are choices, look for a fallthrough choice (empty text) to auto-select
    // This allows Ink patterns like: * [Interrupt] -> elsewhere \n + [] -> continue
    chooseFallthrough();

    // Continue story
    ctx.advanceStory();
  }

  /**
   * The player picked one of the knot's choices mid-speech — a breakout.
   * Breakout buttons stay on screen for the WHOLE monologue, so this can land
   * at any moment: while statement 1 is still decoding, while a line types,
   * during a # gap: wait, while an acknowledgment streams, or on the held
   * last line. Tear the speech down here; the caller then supersedes its own
   * suspended walk and makes the choice.
   *
   * Every statement that was shown in full is already on the record (it was
   * recorded when its reveal finished). Unsaid statements are discarded. A
   * line cut off mid-typing stays in the box exactly as far as it got and is
   * never recorded — it was not shown.
   */
  function breakOut(): void {
    const s = state();
    if (!s.active) return;
    const shown = s.displayedIndex;
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "monologue",
      message: `Monologue interrupted at statement ${shown + 1}`,
      details: {
        totalGenerated: s.statements.length,
        discarded: Math.max(0, s.statements.length - (shown + 1)),
      },
    });
    // Stop the typewriter where it is (unblocks a suspended reveal, which
    // then sees the dead session) and keep the visible text in the stack
    // while the monologue is still active, so the whole speech survives as
    // one block like a natural end does.
    ctx.textReveal.flushLiveReveal();
    ctx.setIsStreaming(false);
    ctx.stackCurrentUtterance();
    ctx.setThinkingSpeaker(null);
    // Cancels the gate timer and the plan stream.
    resetMonologueState(s.generationSession);
    ctx.setWaitingForContinue(false);
  }

  return {
    resetMonologueState,
    isMonologueSessionValid,
    canSubmitMonologueInterrupt,
    beginMonologue,
    abandonMonologue,
    breakOut,
    submitMonologueInterrupt,
    advanceMonologue,
    // Exposed for tests
    displayMonologueStatement,
    generateMonologueAcknowledgment,
    endMonologue,
  };
}
