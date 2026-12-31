// Conversation-reply pipeline (SPLIT-P8f) — generateResponseToInput (the
// typed-reply generation incl. turn-to routing, goal evaluation, and the
// goal-achieved pause), maybeRunInterjection (the slot-1 bystander judge),
// and generateInterjection (the bystander's own-slot generation).
//
// Both assemblers here must stay in lockstep with assembleBeatPrompt in
// StoryPlayer: same sections, same STABILITY GRADIENT (most-stable first, so
// the KV-cache prefix survives the turn), same Active-Selection →
// Scene-Direction adjacency. The outfitRequestPromptPattern canary pins that
// gradient; individual strings are not frozen. The single-assembler seam is
// untouched: assembleBeatPrompt / generateDialogue / the speculation cache
// stay in the component; this module only re-arms speculation through the ctx
// callback after a reply changes the transcript.
//
// Reply-UI reactive state (thinkingSpeaker, isStreaming, displayedText,
// waitingFor* latches, …) stays in the component behind ctx accessors; the
// textReveal / dialogueSlots / memoryRecall module instances are passed
// whole as ports.

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  claimGenerationStatus,
  clearGenerationStatus,
  reportGenerationStatus,
} from "$lib/stores/generationStatusStore";
import {
  streamCompletion,
  simpleCompletion,
  type Character,
  type StreamDonePayload,
  type StreamHandle,
} from "$lib/bridge";
import {
  type AttributedEntry,
  type InterjectionVerdict,
  PRIORITY_FRAMING,
  JSON_REMINDER,
  GOAL_EVAL_RULES,
  jsonReminder,
  INTERJECTION_JUDGE_SYSTEM,
  compressForPrompt,
  formatRecentExchanges,
  assembleDialoguePrompt,
  buildActiveSelectionSection,
  buildExchangesLeftSection,
  buildInterjectionJudgePrompt,
  parseInterjectionVerdict,
  stripCodeFence,
} from "$lib/dialoguePrompt";
import { createPipelineTimer } from "$lib/player/pipelineTimer";
import { createDialogueStreamParser } from "$lib/player/dialogueStreamParser";
import { characterReplyFormat, interjectionVerdictFormat } from "$lib/llmSchemas";
import { LLM_SLOT_MEMORY_QUERY } from "$lib/player/slotRegistry";
import { logPromptDiagnostics } from "$lib/player/promptSections";
import { extractDialogue, extractResponseMemoryMetadata } from "$lib/storyPlayerHelpers";
import type { InkEngine, StoryChoice, DialogueBeatInfo } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";
import type { ScoringConfig } from "$lib/player/scoring";
import type { ResolvedPlayerIdentity } from "$lib/player/playerIdentity";
import type { RosterSlotsState } from "$lib/player/characterRoster";
import type { CharacterLine, SceneStamp } from "$lib/player/shownLines";

/** The textReveal module surface the reply pipeline drives. */
export interface ReplyTextRevealPort {
  onSkip: (() => void) | null;
  startLiveReveal(parser: ReturnType<typeof createDialogueStreamParser>): void;
  finishLiveReveal(text: string): Promise<void>;
  streamText(text: string): Promise<void>;
}

/** The dialogue-slot registry surface (slot pinning + diagnostics). */
export interface ReplySlotRegistryPort {
  slotFor(speaker?: string): number;
  noteUse(speaker: string | undefined, slot: number): void;
  logStreamDiagnostics(result: StreamDonePayload): void;
}

/** The memoryRecall module surface (retrieval + the Director's-recall lane). */
export interface ReplyMemoryRecallPort {
  retrievePreviousMemories(beatContext?: string, speakerId?: string, playerQuery?: string): Promise<string>;
  consumeDirectorsRecall(): string;
}

export interface ConversationReplyCtx {
  getEngine(): InkEngine | null;
  getCurrentTags(): StoryTags;
  /** The component's live characterSlots $state proxy. */
  getCharacterSlots(): RosterSlotsState;
  getPerSlotBeats(): Record<string, string>;
  getGenerationSession(): number;
  getPipelineEpoch(): number;
  getDialogueBeat(): DialogueBeatInfo;
  getConversationHistory(): AttributedEntry[];
  getIsMultiPartyScene(): boolean;
  getAddressableSlots(): string[];
  getChoices(): StoryChoice[];
  getExchangeCount(): number;
  /** Effective # max_exchanges (-1 = infinite) — for # exchanges_aware:. */
  getMaxExchanges(): number;
  getIsPastMaxExchanges(): boolean;
  /** A `...` follows this conversation beat (1.13): when the conversation
   *  ends it waits for a tap instead of moving on by itself. */
  getConversationPauseActive(): boolean;
  /** End the paused conversation: input closes, the `...` tap is armed
   *  (the tap clears the box, as every `...` does). `goalChoice` = a goal
   *  met mid-conversation whose button lies past the `...`. */
  settlePausedConversation(goalChoice?: string): void;
  getScoringConfig(): ScoringConfig | null;
  getScoringConversation(): AttributedEntry[];
  setScoringConversation(v: AttributedEntry[]): void;
  getScoringAppliedForBeat(): boolean;
  setScoringAppliedForBeat(v: boolean): void;
  getPendingGoalChoiceIndex(): number | null;
  setPendingGoalChoiceIndex(v: number | null): void;
  getPendingProseLinesCount(): number;
  getInputDisabled(): boolean;
  getInterjectionFiredThisExchange(): boolean;
  setInterjectionFiredThisExchange(v: boolean): void;
  isMonologueActive(): boolean;
  // Reply-UI reactive state (stays in the component).
  setConversationReplyInFlight(v: boolean): void;
  setThinkingSpeaker(v: string | null): void;
  setDisplaySpeakerOverride(v: string | null): void;
  setIsStreaming(v: boolean): void;
  setDisplayedText(v: string): void;
  setCurrentText(v: string): void;
  setActiveStreamParser(v: ReturnType<typeof createDialogueStreamParser> | null): void;
  setActiveLlmStream(v: StreamHandle | null): void;
  setPendingPlayerAcknowledgment(v: string | null): void;
  setWaitingForContinue(v: boolean): void;
  setWaitingForInput(v: boolean): void;
  setFlowState(state: "IDLE"): void;
  // Module ports (component instances passed whole).
  textReveal: ReplyTextRevealPort;
  dialogueSlots: ReplySlotRegistryPort;
  memoryRecall: ReplyMemoryRecallPort;
  // Component-wired callbacks (roster / promptSections / scoring / flow).
  getCharacterForSpeaker(speaker?: string): Character | null;
  getDisplayNameForSlot(slotName: string): string;
  getCharacterPromptForSpeaker(speaker?: string): Promise<string>;
  effectiveMemoryScope(): string;
  /** Capture the current scene (write gate + witnesses + present cast) for a
   *  line `speaker` is about to say — $lib/player/shownLines. */
  stampScene(speaker?: string): SceneStamp;
  /** A character's line was shown in full: Recent Exchanges + memory,
   *  together. Never call it for a line that was cut off. */
  commitCharacterLine(line: CharacterLine): boolean;
  buildStatsSection(
    speaker: string | undefined,
    speakerChar: Character,
    playerIdentity?: ResolvedPlayerIdentity | null
  ): string;
  /** Who the player is TO THIS CHARACTER (belief > _player_* VARs > granted
   *  sheet > anonymous) — resolved fresh per generation; never throws. */
  resolvePlayerIdentity(speaker: string | undefined): Promise<ResolvedPlayerIdentity>;
  getStandingDirection(slotName?: string): string;
  shouldRevealAfterGeneration(): boolean;
  stackCurrentUtterance(): void;
  showNextPendingProse(): Promise<void>;
  advanceStory(): Promise<void>;
  focusInput(): void;
  maybeStartSpeculation(): void;
  /** Optional: autosave hook — conversation replies settle without running
   *  advanceStory, so the per-turn autosave fires from here instead. */
  maybeAutosave?(reason: string): void;
  /** Optional: `# media_per_line:` (1.16) — a character's line just landed;
   *  re-pick the image from their reaction. Fired BEFORE the reveal so the
   *  swap lands while the text is still typing; `epoch` drops a stale pick. */
  reactToLine?(
    speaker: string | undefined,
    line: string,
    meta: { expression?: string; internal?: string },
    epoch: number
  ): void;
  evaluateAndApplyScoring(config: ScoringConfig, conversation: AttributedEntry[]): Promise<void>;
}

export function createConversationReply(ctx: ConversationReplyCtx) {
  /**
   * Generate character response to player input.
   *
   * @param targetSlot Who the player is addressing. Defaults to the scripted
   *   # speaker:. When it's a different room character (a "turn-to"), the
   *   scripted # beat: is NOT handed to them — they get the author's
   *   # beat_<slot>: direction if present, else an auto turn-to direction —
   *   and goal evaluation stays with the scripted speaker (decision 6).
   */
  async function generateResponseToInput(playerInput: string, targetSlot?: string) {
    const engine = ctx.getEngine();
    // Get character for the addressed speaker (from slots or prop-based).
    // The scripted # speaker: is read once here — all three uses below are
    // synchronous, so this matches the old live-variable reads exactly.
    const scriptedSpeaker = ctx.getCurrentTags().speaker;
    const speaker = targetSlot ?? scriptedSpeaker;
    const speakerChar = ctx.getCharacterForSpeaker(speaker);
    if (!speakerChar || !engine) {
      ctx.setConversationReplyInFlight(false);
      ctx.setThinkingSpeaker(null);
      return;
    }

    const isTurnTo = !!speaker && !!scriptedSpeaker && speaker !== scriptedSpeaker;
    const scriptedSpeakerName = scriptedSpeaker
      ? ctx.getDisplayNameForSlot(scriptedSpeaker)
      : "the scene";
    // The speaker-name label follows whoever is actually replying.
    ctx.setDisplaySpeakerOverride(speaker ?? null);

    // Effective scene direction: the scripted beat for the scripted speaker;
    // for a turn-to, the author's per-slot beat or the auto direction.
    const turnToDirection = isTurnTo
      ? (speaker && ctx.getPerSlotBeats()[speaker]) ??
        `The player has turned from ${scriptedSpeakerName} to address you directly, mid-conversation. ` +
        `React to what was just said, using only what you have personally witnessed in this scene. ` +
        `If asked about something you did not witness, say you don't know. Stay in character; keep it brief.`
      : null;

    // Capture session token to detect if story ends mid-generation, and the
    // pipeline epoch to detect a supersede (timer divert during the reply).
    const sessionToken = ctx.getGenerationSession();
    const epochAtStart = ctx.getPipelineEpoch();
    const timer = createPipelineTimer('generateResponseToInput');
    // The scene this reply belongs to — the one the player spoke in. Taken
    // now, at submit: tags can churn across the awaits below.
    const sceneStamp = ctx.stampScene(speaker);

    try {
      // Parallelize characterPrompt + memoryRetrieval + playerIdentity
      // (independent operations), each timed as its own overlapping span.
      const [characterPrompt, previousMemories, resolvedIdentity] = await Promise.all([
        timer.timeAsync('characterPrompt', ctx.getCharacterPromptForSpeaker(speaker)),
        ctx.effectiveMemoryScope() !== "none"
          ? timer.timeAsync('memoryRetrieval', ctx.memoryRecall.retrievePreviousMemories(turnToDirection ?? ctx.getDialogueBeat().beat, speaker, playerInput))
          : Promise.resolve(null),
        timer.timeAsync('playerIdentity', ctx.resolvePlayerIdentity(speaker)),
      ]);

      // Build conversation context
      timer.startStep('promptAssembly');
      const storyVars = engine.getStoryVariables();
      const storyMetadata = engine.getMetadata();
      // The player's current line is rendered ONCE, as the 🧑 Player Message
      // section (last, where recency puts the most weight, and where the
      // GoalEval rubric points). StoryPlayer already pushed that same line to
      // history before calling us, so drop the trailing copy from the window
      // instead of paying for it twice.
      const fullHistory = ctx.getConversationHistory();
      const trailing = fullHistory.at(-1);
      const windowHistory =
        trailing &&
        trailing.role === "user" &&
        !trailing.navigation &&
        trailing.content.trim() === playerInput.trim()
          ? fullHistory.slice(0, -1)
          : fullHistory;
      const recentHistory = formatRecentExchanges(windowHistory, {
        selfSlot: speaker,
        witnessSlot: speaker,
        multiParty: ctx.getIsMultiPartyScene(),
        displayNameFor: ctx.getDisplayNameForSlot,
      });

      // Sections are assembled via the shared builder (see $lib/dialoguePrompt)
      // in a fixed order — a STABILITY GRADIENT, most-stable first, so the
      // cached prefix survives the turn. Must match assembleBeatPrompt in
      // StoryPlayer exactly; the two share the canary and the speculation key.

      // Delivery (caller-specific: respond-as + progressive steering + GoalEval)
      let deliverySection =
        `🗣 Delivery: respond as ${speakerChar.definition.name}; stay in character; keep under 3 sentences unless required JSON fields need more.`;
      if (speakerChar.definition.pronouns) {
        deliverySection += ` pronouns=${speakerChar.definition.pronouns}.`;
      }

      // Progressive steering based on exchange count and goal presence.
      // Goal steering belongs to the SCRIPTED speaker only — a turned-to
      // bystander never carries the scene goal (decision 6).
      const hasGoal = Boolean(ctx.getDialogueBeat().goal) && !isTurnTo;
      const choicesVisible = ctx.getChoices().length > 0;

      if (ctx.getIsPastMaxExchanges() && choicesVisible) {
        // STRONG STEERING: Choices are visible, time to wrap up
        const choiceList = ctx.getChoices().map(c => `"${c.text}"`).join(", ");
        deliverySection +=
          `\nGuide: acknowledge in 1 sentence, then steer to decision. Conversation should wrap now.` +
          ` Choices: ${choiceList}. Do not continue small talk or tangents.`;
      } else if (hasGoal && ctx.getExchangeCount() >= 2) {
        // MODERATE STEERING: A few exchanges in, keep goal prominent
        deliverySection +=
          `\nGuide: respond briefly, then redirect to goal="${ctx.getDialogueBeat().goal}".` +
          ` Stay focused; if off-topic, answer quickly and pivot back.`;
      } else if (hasGoal) {
        // LIGHT STEERING: Early in conversation, be responsive but mention goal
        deliverySection +=
          `\nGuide: respond naturally; answer brief questions; gently steer toward goal="${ctx.getDialogueBeat().goal}".` +
          ` If off-topic, engage briefly and bring it back.`;
      } else {
        // NO GOAL: Just be responsive
        deliverySection +=
          `\nGuide: respond naturally. Answer questions using your 🧠 Memories when relevant. If you don't know, ask the player or say you don't remember — don't guess.`;
      }

      // Goal scoring instructions (stable unless goal changes)
      if (hasGoal) {
        deliverySection +=
          `\nGoalEval(required):` +
          `\nScene goal: "${ctx.getDialogueBeat().goal}"` +
          `\nEvaluate goal achievement only against the PLAYER MESSAGE section below.` +
          GOAL_EVAL_RULES;
        // The field itself is requested once, by the goal-aware JSON Reminder
        // at the end of the message — not repeated here.
      }

      deliverySection += "\n\n";

      // Director's-recall lane: normally consumed by the beat generation,
      // but if the recall's beat never generated (e.g. tag on a beatless
      // scene), the first typed reply carries it instead. Consumed once.
      const replyDirectorsRecall = ctx.memoryRecall.consumeDirectorsRecall();

      const globalDirection = storyMetadata.direction?.trim();
      const { prompt, diagnostics: sectionDiagnostics } = assembleDialoguePrompt([
        { name: "Priority Framing", text: PRIORITY_FRAMING },
        { name: "Direction & Tone", text: globalDirection ? `🧭 Direction & Tone: ${globalDirection}\n\n` : "" },
        { name: "Standing Direction", text: ctx.getStandingDirection(speaker) },
        { name: "Delivery", text: deliverySection },
        { name: "Stats", text: ctx.buildStatsSection(speaker, speakerChar, resolvedIdentity) },
        { name: "Previous Memories", text: previousMemories ? `${previousMemories}\n` : "" },
        { name: "Active Selection", text: buildActiveSelectionSection(storyVars, speaker) },
        {
          name: "Scene Direction",
          text: turnToDirection
            ? `🎬 Scene Direction: ${turnToDirection}\n\n`
            : ctx.getDialogueBeat().beat
              ? `🎬 Scene Direction: ${ctx.getDialogueBeat().beat}\n\n`
              : "🎬 Scene Direction: continue naturally from ongoing conversation.\n\n",
        },
        { name: "Director's Recall", text: replyDirectorsRecall },
        { name: "Recent Exchanges", text: recentHistory ? `🗒 Recent Exchanges:\n${recentHistory}\n\n` : "" },
        // # exchanges_aware: (1.13) — the scripted speaker's turn budget; a
        // turned-to bystander isn't running this scene's clock.
        {
          name: "Tries Left",
          text: buildExchangesLeftSection({
            aware: ctx.getDialogueBeat().exchangesAware === true && !isTurnTo,
            maxExchanges: ctx.getMaxExchanges(),
            afterExchangesCount: ctx.getDialogueBeat().afterExchanges?.count,
            exchangeCount: ctx.getExchangeCount(),
          }),
        },
        { name: "Player Message", text: `🧑 Player: "${compressForPrompt(playerInput, 220)}"` },
        // goal_achieved is asked for only when this beat has a goal (one shape
        // per message; the rubric above explains how to judge it).
        { name: "JSON Reminder", text: jsonReminder({ goal: hasGoal }) },
      ]);
      timer.endStep();

      // Log LLM request to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_player',
        message: `Request: "Player says: ${playerInput.slice(0, 30)}${playerInput.length > 30 ? '...' : ''}" (${prompt.length} chars)`,
        details: {
          speaker,
          scriptedSpeaker: ctx.getCurrentTags().speaker,
          isTurnTo,
          playerInput: playerInput,
          goal: ctx.getDialogueBeat().goal,
          exchangeCount: ctx.getExchangeCount(),
          isPastMaxExchanges: ctx.getIsPastMaxExchanges(),
          systemPromptLength: characterPrompt.length,
          userMessageLength: prompt.length,
        }
      });
      logPromptDiagnostics("generateResponseToInput", characterPrompt, prompt, sectionDiagnostics);

      // Stream LLM response with real-time token display
      timer.startStep('llmPrefill');
      ctx.setIsStreaming(true);
      ctx.setDisplayedText("");
      const parser = createDialogueStreamParser();
      const revealAfterGeneration = ctx.shouldRevealAfterGeneration();
      ctx.setActiveStreamParser(parser);
      // Paged typewriter reveals the parser buffer as it streams in.
      if (!revealAfterGeneration) ctx.textReveal.startLiveReveal(parser);
      let firstDisplayableTime: number | null = null;
      let streamDoneResult: StreamDonePayload | null = null;

      const responseSlot = ctx.dialogueSlots.slotFor(speaker);
      ctx.dialogueSlots.noteUse(speaker, responseSlot);
      const stream = await streamCompletion(
        prompt,
        characterPrompt,
        speakerChar.definition.temperature ?? 0.7,
        800,
        {
          idSlot: responseSlot,
          cachePrompt: true,
          // Same shape the JSON Reminder above describes; goal_achieved is in
          // the schema exactly when the reminder asked for it.
          responseFormat: characterReplyFormat({ goal: hasGoal }),
        }
      );
      ctx.setActiveLlmStream(stream);
      const statusToken = claimGenerationStatus();

      const fullResponse = await new Promise<string>((resolve, reject) => {
        ctx.textReveal.onSkip = () => {
          // skipStreaming called — display accumulated dialogue instantly
        };

        stream.onToken((token) => {
          clearGenerationStatus(statusToken);
          if (sessionToken !== ctx.getGenerationSession()) return;
          const displayable = parser.feed(token);
          if (displayable) {
            if (!firstDisplayableTime) {
              firstDisplayableTime = performance.now();
              timer.endStep(); // end llmPrefill
              timer.startStep('llmGenerate');
            }
            if (!revealAfterGeneration) {
              // First visible words replace the "[name] is thinking" row;
              // display is driven by the paged typewriter (liveRevealTick).
              ctx.setThinkingSpeaker(null);
            }
          }
        });

        // A long prefill is not a failure — say so under the thinking row
        // rather than leaving the player looking at a frozen screen.
        stream.onSlow((notice) => {
          if (sessionToken !== ctx.getGenerationSession()) return;
          reportGenerationStatus(statusToken, notice);
        });

        stream.onDone((result) => {
          clearGenerationStatus(statusToken);
          streamDoneResult = result;
          resolve(result.fullText);
        });

        stream.onError((err) => {
          clearGenerationStatus(statusToken);
          reject(new Error(err));
        });
      });

      // If no displayable text came through (edge case), close the prefill step
      if (!firstDisplayableTime) {
        timer.endStep();
        timer.startStep('llmGenerate');
      }
      timer.endStep({ ttftMs: (streamDoneResult as StreamDonePayload | null)?.timeToFirstTokenMs });

      // Clean up only if this reply still owns the streaming state (a timer
      // divert may have superseded it and reset these already).
      // isStreaming stays TRUE: the paged typewriter is still typing the
      // buffer and lowers the flag itself when it finishes. Dropping it here
      // (reply still in flight) flashed the status rail's "Thinking..." for a
      // tick mid-reveal.
      if (epochAtStart === ctx.getPipelineEpoch()) {
        ctx.setActiveStreamParser(null);
        ctx.textReveal.onSkip = null;
        ctx.setActiveLlmStream(null);
        if ((streamDoneResult as StreamDonePayload | null)?.cancelled) ctx.setIsStreaming(false);
      }

      // If story ended during LLM call, abort silently
      if (sessionToken !== ctx.getGenerationSession()) {
        console.log('[StoryPlayer] Response aborted - story ended');
        return;
      }

      // Cancelled mid-stream or superseded (timer divert took the scene).
      // Partial text stays on screen; nothing is stored or scored.
      if ((streamDoneResult as StreamDonePayload | null)?.cancelled || epochAtStart !== ctx.getPipelineEpoch()) {
        console.log('[StoryPlayer] Response superseded - discarding output');
        ctx.setConversationReplyInFlight(false);
        ctx.setThinkingSpeaker(null);
        return;
      }

      // Log TTFT and KV cache stats for visibility
      if (streamDoneResult) {
        ctx.dialogueSlots.logStreamDiagnostics(streamDoneResult);
      }

      // Debug: log raw LLM response
      console.log("Raw LLM response (input):", fullResponse);

      // Parse full response for goal_achieved + dialogue
      timer.startStep('goalEvaluation');
      let dialogue = "";
      let goalAchieved = false;
      let responseMeta: { internal?: string; expression?: string } = {};

      try {
        const parsed = JSON.parse(stripCodeFence(fullResponse));
        if (parsed && typeof parsed.dialogue === "string") {
          dialogue = parsed.dialogue;
          goalAchieved = parsed.goal_achieved === true;
          if (typeof parsed.internal === "string") {
            responseMeta.internal = parsed.internal;
          }
          if (typeof parsed.expression === "string") {
            responseMeta.expression = parsed.expression;
          }
        } else {
          dialogue = extractDialogue(fullResponse);
          responseMeta = extractResponseMemoryMetadata(fullResponse);
        }
      } catch {
        dialogue = extractDialogue(fullResponse);
        responseMeta = extractResponseMemoryMetadata(fullResponse);
      }
      timer.endStep({ goalAchieved });

      // Log LLM response to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_player',
        message: `Response: "${dialogue.slice(0, 40)}${dialogue.length > 40 ? '...' : ''}" (${dialogue.length} chars)`,
        details: {
          speaker,
          responseLength: dialogue.length,
          goalAchieved,
        }
      });

      // Goal achieved: show the character's goal-completing reply as a real,
      // readable line and PAUSE. The auto-selected choice is deferred until the
      // player taps to continue (see resumeFromContinue). Previously this fired
      // selectChoice() immediately, generating the choice's beat over the
      // still-on-screen reply with no pause — the reply got "stepped over."
      // A turned-to bystander can never complete the scripted speaker's goal.
      if (!isTurnTo && goalAchieved && ctx.getDialogueBeat().goalChoice) {
        console.log('[StoryPlayer] Goal achieved! Looking for choice:', ctx.getDialogueBeat().goalChoice);
        ctx.setScoringAppliedForBeat(true);
        ctx.setPendingPlayerAcknowledgment(playerInput);
        const currentChoices = engine.getChoices();
        const goalChoiceIndex = currentChoices.findIndex(c =>
          c.text.toLowerCase().includes(ctx.getDialogueBeat().goalChoice!.toLowerCase()) ||
          ctx.getDialogueBeat().goalChoice!.toLowerCase().includes(c.text.toLowerCase())
        );
        // A `...` after this beat (1.13): Ink only builds the buttons one step
        // PAST the pause, so the goal's button isn't on screen yet. The goal
        // still ends the conversation — the tap moves past the `...` and the
        // button is matched and fired there.
        const goalPastPause = goalChoiceIndex < 0 && ctx.getConversationPauseActive();
        if (goalChoiceIndex >= 0 || goalPastPause) {
          console.log('[StoryPlayer] Goal met — pausing on reply, deferring choice index:', goalChoiceIndex);

          // Commit the reply: it actually happened in the conversation, so show
          // it in full (page-bound) and record it like a normal turn. Any pages
          // tap through first; the final continue then fires the goal choice.
          ctx.setThinkingSpeaker(null);
          ctx.setCurrentText(dialogue);
          ctx.reactToLine?.(speaker, dialogue, responseMeta, epochAtStart);
          await ctx.textReveal.finishLiveReveal(dialogue);
          // Superseded DURING the reveal (a choice pick, a timer divert): the
          // line was cut off, so it is neither history nor memory — and the
          // goal's choice is not fired. The superseder owns the scene now.
          if (epochAtStart !== ctx.getPipelineEpoch()) {
            console.log('[StoryPlayer] Goal reply superseded during reveal - discarding output');
            return;
          }
          ctx.setIsStreaming(false);
          ctx.commitCharacterLine({
            speaker,
            text: dialogue,
            beat: ctx.getDialogueBeat().beat,
            internal: responseMeta.internal,
            expression: responseMeta.expression,
            stamp: sceneStamp,
          });

          ctx.setConversationReplyInFlight(false);
          if (goalPastPause) {
            ctx.settlePausedConversation(ctx.getDialogueBeat().goalChoice);
            timer.finish();
            return;
          }
          // Pause; the next continue fires this choice via resumeFromContinue().
          ctx.setPendingGoalChoiceIndex(goalChoiceIndex);
          ctx.setWaitingForContinue(true);
          ctx.setWaitingForInput(false);
          ctx.setFlowState('IDLE');
          timer.finish();
          return;
        }
      }

      // Reveal the authoritative text through the paged typewriter and wait
      // until the player has read every page (never overflows the box).
      ctx.setThinkingSpeaker(null);
      ctx.setCurrentText(dialogue);
      ctx.reactToLine?.(speaker, dialogue, responseMeta, epochAtStart);
      await ctx.textReveal.finishLiveReveal(dialogue);

      // Superseded DURING the reveal (a choice pick, a timer divert): what
      // was revealed stays on screen, but a reply that was cut off never
      // becomes history or memory — the same contract as a beat, and as the
      // mid-stream cancel above. The superseder owns the scene now.
      if (epochAtStart !== ctx.getPipelineEpoch()) {
        console.log('[StoryPlayer] Response superseded during reveal - discarding output');
        return;
      }

      // The reply was shown in full: record it — Recent Exchanges and memory
      // together (the private thought rides along so the speaker's next
      // prompt sees the mood behind this line; the memory half is skipped by
      // # no_memory: true / # memory_store: off in the scene it was said in).
      ctx.commitCharacterLine({
        speaker,
        text: dialogue,
        beat: turnToDirection ?? ctx.getDialogueBeat().beat,
        internal: responseMeta.internal,
        expression: responseMeta.expression,
        stamp: sceneStamp,
      });

      // Track for scoring (beat-scoped history)
      if (ctx.getScoringConfig()) {
        ctx.setScoringConversation([...ctx.getScoringConversation(), { role: "assistant", content: dialogue, speaker }]);
      }

      timer.finish();

      // Check again after streaming (story could have ended during stream)
      if (sessionToken !== ctx.getGenerationSession()) {
        console.log('[StoryPlayer] Post-stream aborted - story ended');
        return;
      }

      // Bystander interjection: a room character who isn't the addressee may
      // jump in (slot-1 judge gates; generation runs on their own warm slot).
      // Never fires post-hard-cut (submitInput returns before generation).
      await maybeRunInterjection(speaker, sessionToken);
      if (sessionToken !== ctx.getGenerationSession()) return;
      if (epochAtStart !== ctx.getPipelineEpoch()) return;

      // Check if we should advance the story instead of re-enabling input
      // This handles cases like bargaining -> credit_decision where there are no choices,
      // just a divert to continue the story after max exchanges
      const currentChoices = engine.getChoices();
      // A `...` after this beat (1.13): out of exchanges, the pause is owed —
      // score, close the input, and wait for the tap (the player reads the
      // last reply; the tap clears the box like every `...`).
      if (ctx.getConversationPauseActive() && ctx.getIsPastMaxExchanges() && currentChoices.length === 0) {
        console.log('[StoryPlayer] Max exchanges reached before a "..." — waiting for the tap');
        const scoringConfig = ctx.getScoringConfig();
        if (scoringConfig && !ctx.getScoringAppliedForBeat()) {
          await ctx.evaluateAndApplyScoring(scoringConfig, ctx.getScoringConversation());
        }
        ctx.setConversationReplyInFlight(false);
        ctx.settlePausedConversation();
        return;
      }
      if (ctx.getIsPastMaxExchanges() && currentChoices.length === 0 && engine.canContinue()) {
        console.log('[StoryPlayer] Max exchanges reached, no choices, advancing story');
        // Small delay so player sees the final response
        await new Promise(resolve => setTimeout(resolve, 500));

        // Score before advancing if scoring is active
        const scoringConfig = ctx.getScoringConfig();
        if (scoringConfig && !ctx.getScoringAppliedForBeat()) {
          await ctx.evaluateAndApplyScoring(scoringConfig, ctx.getScoringConversation());
        }

        ctx.setConversationReplyInFlight(false);
        ctx.setWaitingForInput(false);

        // Post-beat prose queued behind this conversation plays before the
        // story moves on (document order: it was written after the beat).
        if (ctx.getPendingProseLinesCount() > 0) {
          await ctx.showNextPendingProse();
          return;
        }

        ctx.setFlowState('IDLE');
        await ctx.advanceStory();
        return;
      }

      // Re-enable input after response (unless input disabled)
      ctx.setConversationReplyInFlight(false);
      if (!ctx.getInputDisabled()) {
        ctx.setWaitingForInput(true);
        ctx.focusInput();
      }
      ctx.setFlowState('IDLE');
      // The reply changed conversation history — re-speculate the still-armed
      // timer destination (if any) with the fresh transcript.
      ctx.maybeStartSpeculation();
      // Autosave the settled turn (quiescence-gated + deduped internally):
      // conversation turns never pass through advanceStory's autosave site.
      ctx.maybeAutosave?.('conversation reply settled');
    } catch (e) {
      if (epochAtStart === ctx.getPipelineEpoch()) {
        ctx.setActiveStreamParser(null);
        ctx.textReveal.onSkip = null;
        ctx.setActiveLlmStream(null);
      }
      // Only show error if session is still valid and not superseded.
      // Never render the error itself as dialogue — it used to carry the
      // raw llama-server stderr tail. The engine-error dialog and the
      // Transparency Pane carry the real message (classified in Rust);
      // the text box gets a neutral placeholder.
      if (sessionToken === ctx.getGenerationSession() && epochAtStart === ctx.getPipelineEpoch()) {
        console.warn('[ConversationReply] Generation failed:', e);
        ctx.setConversationReplyInFlight(false);
        ctx.setThinkingSpeaker(null);
        ctx.setCurrentText('[The AI engine could not generate this reply.]');
        ctx.setDisplayedText('[The AI engine could not generate this reply.]');
        ctx.setIsStreaming(false);
        ctx.setFlowState('IDLE');
      }
    }
  }

  /**
   * After the addressed character replies, ask a tiny slot-1 judge whether a
   * bystander interjects. Rules are mention + topics only; silence is the
   * default. Max one interjection per player exchange; interjections never
   * consume an exchange. The judge sees ONLY public info (CHARACTERS-block
   * descriptions + the just-witnessed exchange) — knowledge isolation holds.
   */
  async function maybeRunInterjection(
    repliedSlot: string | undefined,
    sessionToken: number
  ): Promise<void> {
    const engine = ctx.getEngine();
    if (!engine) return;
    if (ctx.getCurrentTags().interjections === "off") return;
    if (ctx.getInterjectionFiredThisExchange()) return;
    if (ctx.isMonologueActive()) return;
    if (ctx.getPendingGoalChoiceIndex() !== null) return;
    if (sessionToken !== ctx.getGenerationSession()) return;
    // A supersede while the judge runs (a choice pick, a timer divert) means
    // the scene the bystander overheard is gone — nobody interjects into the
    // next one.
    const epochAtStart = ctx.getPipelineEpoch();

    const bystanders = ctx.getAddressableSlots().filter((s) => s !== repliedSlot);
    if (bystanders.length === 0) return;

    // The exchange the bystanders just witnessed: player line + reply.
    const lastExchange = ctx.getConversationHistory().slice(-2);
    if (lastExchange.length === 0) return;

    // PUBLIC bystander info only: block descriptions + effective topics
    // (scene tag # interjection_topics_<slot>: overrides the character file).
    const slotDefs = engine.getCharacterSlots();
    const bystanderInfos = bystanders.map((slot) => {
      const def = slotDefs.find((d) => d.name === slot);
      const tagTopics = ctx.getCurrentTags()[`interjection_topics_${slot}`];
      const topics =
        typeof tagTopics === "string"
          ? tagTopics.split(",").map((t) => t.trim()).filter(Boolean)
          : ctx.getCharacterSlots().slots[slot]?.definition?.definition?.interjection_topics ?? [];
      return {
        slot,
        displayName: ctx.getDisplayNameForSlot(slot),
        description: def?.description,
        topics,
      };
    });

    const judgePrompt = buildInterjectionJudgePrompt({
      lastExchange,
      bystanders: bystanderInfos,
      displayNameFor: ctx.getDisplayNameForSlot,
    });

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'interjection_judge',
      message: `Judging interjection: ${bystanders.map(ctx.getDisplayNameForSlot).join(", ")} overheard the exchange`,
      details: {
        bystanders: bystanderInfos.map((b) => ({ slot: b.slot, topics: b.topics })),
        promptLength: judgePrompt.length,
      },
    });

    let verdict: InterjectionVerdict = { interject: false };
    let rawVerdict = "";
    try {
      rawVerdict = await simpleCompletion(judgePrompt, INTERJECTION_JUDGE_SYSTEM, 0.2, 60, {
        idSlot: LLM_SLOT_MEMORY_QUERY,
        cachePrompt: false,
        // `who` can only be a listed bystander (or null): an invented name
        // is impossible rather than merely rejected.
        responseFormat: interjectionVerdictFormat(bystanders),
      });
      verdict = parseInterjectionVerdict(rawVerdict, bystanders);
    } catch (e) {
      console.warn("[Interjection] Judge call failed:", e);
      return;
    }

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'interjection_judge',
      message: verdict.interject
        ? `Verdict: ${ctx.getDisplayNameForSlot(verdict.who!)} interjects — ${verdict.reason ?? "(no reason)"}`
        : "Verdict: no interjection",
      details: { verdict: { ...verdict }, raw: rawVerdict.slice(0, 200) },
    });

    if (!verdict.interject || !verdict.who) return;
    if (sessionToken !== ctx.getGenerationSession()) return;
    if (epochAtStart !== ctx.getPipelineEpoch()) return;

    await generateInterjection(verdict.who, verdict.reason ?? "", repliedSlot, sessionToken);
  }

  /**
   * Generate the bystander's interjection on their own dedicated dialogue
   * slot (warm cache — no prefill penalty). Their own memories ARE used here:
   * unlike the judge, the character is entitled to their own knowledge.
   */
  async function generateInterjection(
    who: string,
    reason: string,
    repliedSlot: string | undefined,
    sessionToken: number
  ): Promise<void> {
    const engine = ctx.getEngine();
    const bystanderChar = ctx.getCharacterForSpeaker(who);
    if (!bystanderChar || !engine) return;
    ctx.setInterjectionFiredThisExchange(true);

    const repliedName = repliedSlot ? ctx.getDisplayNameForSlot(repliedSlot) : "the player";
    const timer = createPipelineTimer('generateInterjection');
    // Pipeline epoch at start: if the scene moves on while the bystander is
    // generating or their line is typing, the interjection is dropped — no
    // image pick, no history, no memory.
    const epochAtStart = ctx.getPipelineEpoch();
    // The scene the bystander overheard, while it is still current.
    const sceneStamp = ctx.stampScene(who);

    try {
      const direction =
        `You just overheard the exchange below between the player and ${repliedName}. ` +
        `You feel compelled to interject${reason ? `: ${reason}` : ""}. ` +
        `Use your own memories if they are relevant — not just what was said in the scene. ` +
        `One or two sentences, in character, reacting only to what you have witnessed.`;

      // Memory query = the player's line + the addressed character's reply.
      const lastTwoText = ctx.getConversationHistory().slice(-2).map((h) => h.content).join(" ");

      const [characterPrompt, previousMemories, resolvedIdentity] = await Promise.all([
        timer.timeAsync('characterPrompt', ctx.getCharacterPromptForSpeaker(who)),
        ctx.effectiveMemoryScope() !== "none"
          ? timer.timeAsync('memoryRetrieval', ctx.memoryRecall.retrievePreviousMemories(direction, who, lastTwoText))
          : Promise.resolve(null),
        timer.timeAsync('playerIdentity', ctx.resolvePlayerIdentity(who)),
      ]);
      if (sessionToken !== ctx.getGenerationSession()) return;

      timer.startStep('promptAssembly');
      const storyVars = engine.getStoryVariables();
      const storyMetadata = engine.getMetadata();
      const recentText = formatRecentExchanges(ctx.getConversationHistory(), {
        selfSlot: who,
        witnessSlot: who,
        multiParty: true,
        displayNameFor: ctx.getDisplayNameForSlot,
      });

      let deliverySection =
        `🗣 Delivery: respond as ${bystanderChar.definition.name}; stay in character; one or two sentences only.`;
      if (bystanderChar.definition.pronouns) {
        deliverySection += ` pronouns=${bystanderChar.definition.pronouns}.`;
      }
      deliverySection += "\n\n";

      const globalDirection = storyMetadata.direction?.trim();
      const { prompt, diagnostics: sectionDiagnostics } = assembleDialoguePrompt([
        { name: "Priority Framing", text: PRIORITY_FRAMING },
        { name: "Direction & Tone", text: globalDirection ? `🧭 Direction & Tone: ${globalDirection}\n\n` : "" },
        { name: "Standing Direction", text: ctx.getStandingDirection(who) },
        { name: "Delivery", text: deliverySection },
        { name: "Stats", text: ctx.buildStatsSection(who, bystanderChar, resolvedIdentity) },
        { name: "Previous Memories", text: previousMemories ? `${previousMemories}\n` : "" },
        { name: "Active Selection", text: buildActiveSelectionSection(storyVars, who) },
        { name: "Scene Direction", text: `🎬 Scene Direction: ${direction}\n\n` },
        { name: "Recent Exchanges", text: recentText ? `🗒 Recent Exchanges:\n${recentText}\n\n` : "" },
        { name: "JSON Reminder", text: JSON_REMINDER },
      ]);
      timer.endStep();

      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'interjection',
        message: `${ctx.getDisplayNameForSlot(who)} interjecting (${prompt.length} chars)`,
        details: {
          speaker: who,
          repliedSlot,
          reason,
          systemPromptLength: characterPrompt.length,
          userMessageLength: prompt.length,
        },
      });
      logPromptDiagnostics("generateInterjection", characterPrompt, prompt, sectionDiagnostics);

      // "[Name] is thinking" under the reply the player is still reading.
      ctx.setThinkingSpeaker(who);

      // Their own dedicated slot — warm cache, no prefill penalty.
      timer.startStep('llmCall');
      const interjectionSlot = ctx.dialogueSlots.slotFor(who);
      ctx.dialogueSlots.noteUse(who, interjectionSlot);
      const response = await simpleCompletion(
        prompt,
        characterPrompt,
        bystanderChar.definition.temperature ?? 0.7,
        250,
        { idSlot: interjectionSlot, cachePrompt: true, responseFormat: characterReplyFormat() }
      );
      timer.endStep();
      if (sessionToken !== ctx.getGenerationSession()) {
        ctx.setThinkingSpeaker(null);
        return;
      }
      // Superseded while generating: the superseder owns the box (and its
      // thinking row) — leave without touching either.
      if (epochAtStart !== ctx.getPipelineEpoch()) return;

      const line = extractDialogue(response);
      if (!line.trim()) {
        ctx.setThinkingSpeaker(null);
        return;
      }
      // Same metadata the beat and reply paths keep: the interjector's private
      // thought carries into their own next prompt and onto the memory frame.
      const meta = extractResponseMemoryMetadata(response);

      // Keep the reply on screen (stacked); the interjection streams in
      // beneath it, attributed to the interjector.
      ctx.stackCurrentUtterance();
      ctx.setDisplaySpeakerOverride(who);
      ctx.setThinkingSpeaker(null);
      ctx.reactToLine?.(who, line, meta, epochAtStart);
      await ctx.textReveal.streamText(line);
      // Cut off while typing (a supersede, or the story ended): never
      // recorded, like any line that was not shown in full.
      if (epochAtStart !== ctx.getPipelineEpoch() || sessionToken !== ctx.getGenerationSession()) {
        return;
      }

      // Bookkeeping: attributed history + memory (together), then scoring.
      // The whole room witnesses the line; it does NOT consume a player
      // exchange.
      ctx.commitCharacterLine({
        speaker: who,
        text: line,
        beat: direction,
        internal: meta.internal,
        expression: meta.expression,
        addressee: repliedSlot,
        stamp: sceneStamp,
      });
      // Scoring entries stay thought-free: the slot-1 judge sees spoken lines only.
      if (ctx.getScoringConfig()) {
        ctx.setScoringConversation([
          ...ctx.getScoringConversation(),
          { role: "assistant", content: line, speaker: who, addressee: repliedSlot ?? "player" },
        ]);
      }
      timer.finish();
    } catch (e) {
      // Interjections are garnish — never break the conversation flow.
      ctx.setThinkingSpeaker(null);
      console.warn("[Interjection] Generation failed:", e);
    }
  }

  return { generateResponseToInput, maybeRunInterjection, generateInterjection };
}
