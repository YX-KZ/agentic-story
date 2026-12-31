<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import {
    InkEngine,
    type StoryContent,
    type StoryChoice,
    type StoryTags,
    type LLMGenerationInfo,
    type DialogueSettings,
    type DialogueBeatInfo,
    type CharacterSlotDefinition,
    parseDialogueSettings,
    parseDialogueBeat,
    extractGenerationInfo,
    DEFAULT_DIALOGUE_SETTINGS,
  } from "$lib/inkEngine";
  import { speculationKey, type SpeculationEntry } from "$lib/speculation";
  import { trackMemoryFinalize, awaitMemoryFinalize } from "$lib/stores/memoryFinalize";
  import {
    parseMediaOptions,
    paginateText,
    resolveTextBoxCapacity,
    formatTimeAgo,
    extractDialogue,
    extractJsonStringField,
    extractResponseMemoryMetadata,
    slotsToMaterialize,
    resolveProseBeatOrder,
    spokenProseText,
    type TextPlacement,
  } from "$lib/storyPlayerHelpers";
  import {
    getStory,
    getCharacter,
    getCharacterState,
    ensureStoryCast,
    getSettings,
    streamCompletion,
    recordCharacterInteraction,
    recordStoryCompletion,
    openMemorySession,
    closeMemorySession,
    flushMemorySession,
    indexMemoryBacklog,
    cancelMediaIndex,
    finalizeMemorySession,
    setMemoryHorizon,
    clearStoryMemory,
    storeMemoryEvent,
    getSalientFrames,
    getMemoryFact,
    warmCompactionSlot,
    ensureDialogueSlots,
    isModelLoadCancelled,
    warmDialogueSlot,
    type Story,
    type Character,
    type StoryMedia,
    type FormattedRecall,
    type StreamDonePayload,
    type StreamHandle,
  } from "$lib/bridge";
  import {
    type AttributedEntry,
    type PromptSection,
    PRIORITY_FRAMING,
    JSON_REMINDER,
    MAX_CONVERSATION_HISTORY,
    compressForPrompt,
    formatRecentExchanges,
    assembleDialoguePrompt,
    buildActiveSelectionSection,
    buildExchangesLeftSection,
    playerTurnLimit,
    getDialogueTypeConfig,
  } from "$lib/dialoguePrompt";
  import { createPipelineTimer } from "$lib/player/pipelineTimer";
  import { createStallWatchdog } from "$lib/player/stallWatchdog";
  import { trackInFlight } from "$lib/inFlight";
  import { createDialogueStreamParser } from "$lib/player/dialogueStreamParser";
  import { characterReplyFormat } from "$lib/llmSchemas";
  import { getMediaService, resetMediaService } from "$lib/mediaService";
  import { findOutfitItem, resolveOutfitBeatHint } from "$lib/outfitSelector";
  import { registerInkExternals } from "$lib/player/inkExternals";
  import { DialogueSlotRegistry, DIALOGUE_SLOT_BASE } from "$lib/player/slotRegistry";
  import { createMemoryRecall } from "$lib/player/memoryRecall";
  import {
    parseScoringConfig,
    createScoringShell,
    type ScoringConfig,
  } from "$lib/player/scoring";
  import { createTextReveal, TEXT_BOX_MIN_HEIGHT } from "$lib/player/textReveal";
  import { createStickyVisuals } from "$lib/player/stickyVisuals";
  import { createWheelFill } from "$lib/player/wheelFill";
  import { createMonologue, type MonologueState } from "$lib/player/monologue";
  import {
    buildMonologuePlan,
    buildMonologueRubric,
    estimatePlanMaxTokens,
    type MonologuePlan,
  } from "$lib/player/monologuePlan";
  import { createMediaController } from "$lib/player/mediaController";
  import type { MediaFailure } from "$lib/player/mediaFailure";
  import { createOutfitController } from "$lib/player/outfitController";
  import { createStatTags } from "$lib/player/statTags";
  import { createDecideTag } from "$lib/player/decideTag";
  import {
    judgeReplyGoal,
    isParkedConversationBack,
    type ParkedConversation,
  } from "$lib/player/replyGoals";
  import { createHudRegistry, restoreHudActions, snapshotHudActions, type HudAction } from "$lib/player/hudRegistry";
  import { createScreenEffects } from "$lib/player/screenEffects";
  import { createInkTimerTag, startInkGapTimer } from "$lib/player/inkTimerTag";
  import { createSaveSession } from "$lib/player/saveSession";
  import { deleteSave, loadSnapshot, getLlmStatus, listSaves, recoverEngineWithModel, crashBreadcrumbBegin, crashBreadcrumbEnd } from "$lib/bridge";
  import { AUTOSAVE_SLOT, isCheckpointSlot, type SaveSnapshot } from "$lib/save/saveTypes";
  import {
    assessSaveCompatibility,
    buildSaveVersions,
    currentVersionsFor,
    readAppVersion,
    storyUpdatedLoadError,
    type SaveCompatibility,
  } from "$lib/save/saveVersions";
  import {
    registerEngineRecoveryHandler,
    unregisterEngineRecoveryHandler,
  } from "$lib/stores/engineErrorStore";
  import { createCharacterRoster } from "$lib/player/characterRoster";
  import { createShownLines, type SceneStamp } from "$lib/player/shownLines";
  import { createConversationReply } from "$lib/player/conversationReply";
  import { createPlayerIdentity } from "$lib/player/playerIdentity";
  import { createSlotWordSource } from "$lib/player/slotWordSource";
  import { createPromptSections, logPromptDiagnostics } from "$lib/player/promptSections";
  import { initStoryStats, recordDeathStat, recordCompletionStat, resyncStoryStatMirrors } from "$lib/player/storyStatsSync";
  import { initClipSearch } from "$lib/player/frameworkBootstrap";
  import { createStoryLoadTracker, initialLoadSteps, type LoadSteps } from "$lib/player/storyLoad";
  import {
    startSession,
    endSession,
    updateInkVariable,
    updateCharacterState,
    updateCharacterSlots,
    updateSlotStats,
    resetStatActivity,
    type CharacterSlotsState as StoreSlotsState,
  } from "$lib/stores/gameStateStore";
  import { addLogEntry, transparencyPaneVisible } from "$lib/stores/transparencyStore";
  import {
    generationStatus,
    claimGenerationStatus,
    clearGenerationStatus,
    reportGenerationStatus,
  } from "$lib/stores/generationStatusStore";
  import { gestures } from "$lib/gestures";
  import { activeStoryMemory } from "$lib/stores/storyMemoryStore";
  import {
    isWaitingForInput,
    resetDialogueStore,
  } from "$lib/stores/dialogueStore";
  import {
    pendingSelectionMenu,
    resolveSelectionMenu,
    resetSelectionMenuStore,
  } from "$lib/stores/selectionMenuStore";
  import SelectionList from "./SelectionList.svelte";
  import DeathScreen from "./DeathScreen.svelte";
  import TimerOverlay from "./TimerOverlay.svelte";
  import MediaLayer from "./MediaLayer.svelte";
  import LoadingScreen from "./LoadingScreen.svelte";
  import ErrorScreen from "./ErrorScreen.svelte";
  import TextLayer from "./TextLayer.svelte";
  import MetronomeOverlay from "./MetronomeOverlay.svelte";
  import QteOverlay from "./QteOverlay.svelte";
  import HamburgerMenu from "./HamburgerMenu.svelte";
  import SaveLoadDialog from "./SaveLoadDialog.svelte";
  import HudActionBar from "./HudActionBar.svelte";
  import HudToast from "./HudToast.svelte";
  import {
    HUD_COMPACT_QUERY,
    resolveHudPlacement,
    type HudPlacement,
    type HudRect,
  } from "$lib/player/hudPlacement";
  import {
    resolveStyleMap,
    balanceStyledSlice,
    type StyleMap,
  } from "$lib/textMarkup";
  import {
    resolveThemeMap,
    type ThemeMap,
    type SpeakerLabelStyle,
  } from "$lib/theme";
  import {
    DEFAULT_WHEEL,
    applyWheelFill,
    assembleWheelSegments,
    beginWheelDrag,
    choiceSegmentsPermitted,
    mergeWheelOverrides,
    resolveWheelMap,
    segmentGeometry,
    wheelDragHighlight,
    wheelTagToProperty,
    withFillPlaceholders,
    type WheelDrag,
    type WheelFillResult,
    type WheelMap,
    type WheelPosition,
    type WheelSegment,
    type WheelSpec,
  } from "$lib/wheel";
  import WordWheel from "$lib/components/WordWheel.svelte";
  import { userInputMethod, voiceInputEnabled } from "$lib/uiSettings";
  import {
    attachDictationSurfaces,
    clearPendingDictation,
    dictationActive,
    dictationPartial,
    disposeDictation,
    flushPendingDictation,
    initDictation,
    pushDictationSink,
  } from "$lib/dictation";
  import { hapticTick } from "$lib/haptics";
  import type { GesturePoint } from "$lib/gestures";
  import { initAgenticStoryAPI, destroyAgenticStoryAPI, type FrameworkManagers } from "$lib/agenticStoryAPI";
  import { startTimerDisplayPolling, stopTimerDisplayPolling, pushMetronomeBeat, timerDisplay } from "$lib/stores/timerDisplayStore";
  import { resolveTimerPosition } from "$lib/timerFormat";
  import { setQteManager, clearQteManager, qteDisplay } from "$lib/stores/qteDisplayStore";
  import { uiHidden, toggleUiHidden, restoreUi, resetUiVisibility } from "$lib/stores/uiVisibilityStore";
  import { activeOverlay } from "$lib/stores/overlayStore";
  import { registerPadRoot, padLit } from "$lib/input/padNavigator";
  import { bindGlobal, claimController, topmostModal, type PadFrame, type VirtualButton } from "$lib/input/controllerInput";
  import type { TimerManager } from "$lib/timer";
  import type { MetronomeManager } from "$lib/metronome";
  import type { PacingController } from "$lib/pacing";
  import type { QteManager, QteAction } from "$lib/qte";
  import type { SoundPlayer } from "$lib/sound";

  // Props
  interface Props {
    storyId: string;
    characterId?: string;
    characterIds?: string[];
    /** Save slot to restore on mount. Restore happens
     *  ONLY through the mount path — in-place restore of component state is
     *  deliberately unsupported (remount to load). */
    resumeSlot?: string;
    /** In-story Load / engine recovery: ask the parent to remount this
     *  player restoring from the slot (null = fresh start). */
    onRequestResume?: (slot: string | null) => void;
    onExit?: () => void;
    /** Cancelling startup already expresses intent to leave; skip exit confirmation. */
    onLoadCancelled?: () => void;
    /** Leaving from the End / death screen: the player already knows the story
     *  is over, so skip the "Leave Story?" confirmation. */
    onEndExit?: () => void;
    /** The engine launch this story is waiting on, when the launcher mounted
     *  the player before it finished: the story is read, compiled and cast
     *  while it runs. Resolves false when the load failed or was cancelled
     *  (the launcher already shows why); the player then leaves through
     *  onLoadCancelled. Omitted = the engine is ready. */
    engineReady?: Promise<boolean>;
    /** `performance.now()` at the Play press, so the load-time row covers
     *  what the player waited through, not just this component's part. */
    launchStartedAt?: number;
  }
  let { storyId, characterId, characterIds, resumeSlot, onRequestResume, onExit, onLoadCancelled, onEndExit, engineReady, launchStartedAt }: Props = $props();

  /** The selected character for a story with no CHARACTERS block. Recorded
   *  IN the snapshot (never in the save path — a save belongs to the story)
   *  so a load re-binds the cast it was played with. */
  function primaryCharacterId(): string | null {
    return characterId ?? selectedCharacterIds[0] ?? null;
  }
  let selectedCharacterIds = $derived(characterIds ?? (characterId ? [characterId] : []));

  // Character slot types
  interface CharacterSlot {
    slotName: string;           // "vendor", "sidekick"
    characterId: string;        // "sarah", "my_buddy"
    definition: Character | null;  // Loaded character definition
    stats: Record<string, number>;    // Current stat values
    displayName?: string;       // Custom display name override (e.g., "Detective Noir")
  }

  interface CharacterSlotsState {
    slots: Record<string, CharacterSlot>;
  }

  // Default stats for new slots
  const DEFAULT_SLOT_STATS: Record<string, number> = {
    standing: 0,
    willing: 0,
    familiar: 0,
  };

  // State
  let engine = $state<InkEngine | null>(null);
  let story = $state<Story | null>(null);
  let character = $state<Character | null>(null);
  let characterSlots = $state<CharacterSlotsState>({ slots: {} });
  // Resolved text-style map (built-in voices + declared customs) for inline
  // markup rendering — see textMarkup.ts / StyledText.svelte. Always carries the
  // built-ins, even when the story declares no STYLES block.
  let textStyles = $state<StyleMap>(resolveStyleMap(null));
  // Story theme system (Agentic Ink 1.1). Themes are
  // declared in the /* THEMES: */ block and applied by the # theme: tag —
  // sticky GLOBAL: the applied theme survives knot changes until the next
  // # theme:. The name is mirrored to the injected _agentic_theme Ink VAR so
  // it rides every engine-state snapshot (save/restore reapplies it instead
  // of replaying the tag).
  let storyThemes: ThemeMap = {};
  let activeThemeName = $state<string | null>(null);
  let themeCssVars = $state<Record<string, string | null>>({});
  let themeSpeakerLabelStyle = $state<SpeakerLabelStyle>("inline");
  // Dialogue wheel (Agentic Ink 1.2, UI buildout P5b). Presets are declared
  // in the /* WHEELS: */ block and applied by the # wheel: tag — sticky
  // GLOBAL like themes, mirrored to the injected _agentic_wheel VAR; an
  // EMPTY # wheel: resets to the zero-effort auto default. Inline wheel_*
  // tags accumulate per knot as overrides on top of the active preset.
  let storyWheels: WheelMap = {};
  let activeWheelName = $state<string | null>(null);
  let activeWheelSpec = $state<WheelSpec>(DEFAULT_WHEEL);
  let currentWheelOverrides = $state<Record<string, string | string[]>>({});
  // Scene-scoped switches (reset on knot change, like inputDisabled).
  let wheelEnabledForScene = $state(true);
  let inputWheelOnly = $state(false);
  // Touch long-press-drag (P4 gesture layer callbacks): wheel appears under
  // the finger; drag aims; release confirms (dispatched here, not in the
  // component).
  let wheelTouchAnchor = $state<{ x: number; y: number } | null>(null);
  let wheelTouchHighlight = $state<WheelPosition | null>(null);
  /** Live touch-drag session (raw start + clamped anchor + dead zone). */
  let wheelDrag = $state<WheelDrag | null>(null);
  /** Mirrors WordWheel's open state so `.wheel-open` can fade the HUD tier out
   *  of the wheel's way (overlay-system.css). */
  let wheelOpen = $state(false);
  /** Rendered wheel edge in px — scales the touch dead zone + anchor clamp. */
  let wheelSizePx = $state(0);
  let loading = $state(true);
  // One state per loading-screen line; steps overlap (see player/storyLoad).
  let loadSteps = $state<LoadSteps>(initialLoadSteps());
  // True while the mount waits on the launcher's engine launch: the loading
  // screen offers Cancel for that launch (the blocking dialog is not shown).
  let waitingForEngine = $state(false);
  let storyCompiled = $state(false);  // True when Ink compilation is complete
  let playbackStarted = $state(false);  // True when story playback has begun
  let error = $state<string | null>(null);

  // Memory system
  let memorySessionId = $state<string | null>(null);
  let memorySessionStartTime = $state<number>(0);

  // Save system (Phase D): playtime = restored base + this session's elapsed.
  let playtimeBaseSeconds = 0;
  let sessionStartMs = Date.now();
  // Restore landed on an armed conversation turn: startPlayback re-arms the
  // input instead of advancing (advancing would present the choices the
  // # max_exchanges gate is holding back).
  let resumeArmedConversation = false;
  // The snapshot carried a presentation block, so the settled screen is
  // already back: startPlayback presents it as-is instead of advancing. The
  // save was TAKEN at a stable point, so advancing from here would move the
  // story a step the player never took (and stack the restored line).
  let resumeSettledPoint = false;
  // The snapshot being restored (fetched early in onMount so character
  // binding can read it; state application happens late, after every
  // system is initialized).
  let resumeSnapshot: SaveSnapshot | null = null;
  /** Save-provenance verdict for `resumeSnapshot` (saveVersions.ts). */
  let resumeCompatibility: SaveCompatibility | null = null;
  // Set when # memory_horizon: true is seen; flushed at advanceAndCollect exit
  // so the signpost lands AFTER the final beat's frames (see flush helper).
  let pendingMemoryHorizon = false;
  // The authored # memory_recall: queue, Director's-recall lane, first-seen
  // tracking, and compaction cache live in $lib/player/memoryRecall
  // (SPLIT-P4) — see the memoryRecall instance below.
  // Session outcome + END-summary routing, latched ONCE from the story's
  // `VAR _memory_outcome` at session open ("both" | "story_only" |
  // "character_only" | "off"). Mid-game writes are deliberately ignored.
  let memoryOutcomeTarget = "both";
  // Characters who witnessed anything stored this session — they get the
  // outcome/summary frames at finalize (absent characters never learn how
  // it ended). Populated when a frame is written (shownLines for spoken
  // lines, computeWitnesses for # memory_event:).
  let participatingCharacters = new Set<string>();
  let warningMessage = $state<string | null>(null);
  let sessionExchangeTimestamps: number[] = $state([]);
  // HOT_CONTEXT_SIZE lives in $lib/player/characterRoster (SPLIT-P8e).
  // Llama dialogue-slot bookkeeping lives in $lib/player/slotRegistry
  // (SPLIT-P4). setupDialogueSlots below still owns the story-load-only
  // pool sizing (LLM slot contract) and records the result here.
  const dialogueSlots = new DialogueSlotRegistry();

  // Story state
  let currentText = $state("");
  let displayedText = $state("");
  let isStreaming = $state(false);
  // The skip hook + typewriter internals live on textReveal (SPLIT-P5).
  let choices = $state<StoryChoice[]>([]);
  let currentTags = $state<StoryTags>({});
  let isEnd = $state(false);

  // === DEATH & CHECKPOINTS (Agentic Ink 1.7) ===
  // `# death:` latches here when its tag is processed; the knot's prose still
  // plays normally, and the death screen shows at the END settle (replacing
  // "The End"). All three exits (continue/restart/quit) leave the session.
  let pendingDeath = $state<{ message: string; hint: string | null } | null>(null);
  // Most recently written checkpoint_* slot, fetched when death latches so
  // the Continue button renders with its label ready. Null = no checkpoints.
  let deathCheckpoint = $state<{ slot: string; label: string } | null>(null);
  // Visible only once the walk has settled (END, or the non-END fallback for
  // a death knot that broke the `-> END` contract).
  let deathScreenVisible = $state(false);
  // `# checkpoint:` latches its label here; the first quiescent settle at/
  // after the tag writes the slot silently (Transparency Pane only).
  let pendingCheckpointLabel = $state<string | null>(null);
  // True when a resumed snapshot lands already at END (legacy finished-game
  // autosave). The END shutdown then self-heals (deletes the autosave) but
  // must NOT re-credit completion or re-finalize memory as completed.
  let resumedAtEnd = false;

  // Characters the player could address in the current scene: everyone in
  // # room: plus the scripted # speaker:, filtered to real character slots.
  const addressableSlots = $derived.by(() => {
    const set = new Set<string>(currentTags.room ?? []);
    if (currentTags.speaker) set.add(currentTags.speaker);
    return [...set].filter((s) => s in characterSlots.slots);
  });
  // ≥2 addressable characters → attributed history rendering, recipient
  // selector (Phase 4), and bystander interjections (Phase 5).
  const isMultiPartyScene = $derived(addressableSlots.length >= 2);

  // === MULTI-CHARACTER ADDRESSING ===
  // Who the player is talking to. null = follow the script (# speaker:).
  // A player switch is sticky until the script's next # speaker: line tag or a
  // knot change re-asserts the author's choice (see advanceAndCollect).
  let activeAddressee = $state<string | null>(null);
  // Author-prewritten turn-to directions from # beat_<slot>: tags (per-beat).
  let perSlotBeats = $state<Record<string, string>>({});
  // Speaker-name label override while a non-scripted character is replying.
  let displaySpeakerOverride = $state<string | null>(null);
  // Max one bystander interjection per player exchange (Phase 5).
  let interjectionFiredThisExchange = false;
  // Utterances kept visible in the text box while the next line (a reply or
  // a bystander interjection) generates and streams in BENEATH them — the
  // box grows like a mini transcript instead of wiping what the player is
  // reading. Cleared when the story advances; capped so scroll-back stays
  // bounded (the box itself scrolls — the cap protects memory/DOM, not the
  // viewport; raised 3 → 10 on 2026-08-20 feedback so a long conversation's
  // context survives, including across save/load restores; 10 → 20 on
  // 2026-10-11 when the player's own lines joined the stack, so the same
  // amount of character context survives alongside them).
  // `player: true` marks the player's own line (typed, wheel, dictated, or a
  // monologue interjection) — shown under "You" so they can scroll back and
  // see what they said, and what the speech engine heard.
  let priorUtterances = $state<Array<{ speaker?: string; text: string; player?: true }>>([]);
  const MAX_PRIOR_UTTERANCES = 20;
  // Kept lines, grouped into consecutive same-speaker runs: the name renders
  // ONCE per run and the lines beneath it read as tight paragraphs (no repeated
  // nameplate, no full divider). Narration (no speaker) groups together under
  // no header; the player's lines group under "You". Purely presentational —
  // storage stays a flat list.
  const priorUtteranceGroups = $derived.by(() => {
    const groups: Array<{ speaker: string; player: boolean; texts: string[] }> = [];
    for (const u of priorUtterances) {
      const player = u.player === true;
      const speaker = player ? "" : (u.speaker ?? "");
      const last = groups[groups.length - 1];
      if (last && last.player === player && last.speaker === speaker) last.texts.push(u.text);
      else groups.push({ speaker, player, texts: [u.text] });
    }
    return groups;
  });
  // The live (streaming) line shows its nameplate only when it STARTS a new
  // speaker run — i.e. the kept stack is empty or its last group is a different
  // speaker (the player's own lines always count as different).
  const liveSpeaker = $derived(displaySpeakerOverride ?? currentTags.speaker);
  const showLiveSpeakerName = $derived.by(() => {
    if (!liveSpeaker) return false;
    const last = priorUtteranceGroups[priorUtteranceGroups.length - 1];
    return !last || last.player || last.speaker !== liveSpeaker;
  });
  // True for the whole player-send window (reply generation + interjection
  // judge + interjection generation). Presentation must NOT swap to the
  // blocking "Thinking..." box during it, and the conversation input stays
  // mounted so the player can keep typing (Send re-enables when ready).
  let conversationReplyInFlight = $state(false);
  // Once a conversation beat's real LLM stream has started, its next input
  // window is no longer speculative: reserve the input surface through token
  // generation, parsing, reveal, and wrap-up. The field accepts a draft, but
  // `waitingForInput` remains the sole submit gate. Clear atomically when that
  // gate opens (or a new flow takes over) so the DOM node survives the handoff.
  let conversationInputReserved = $state(false);
  // Who is currently "thinking" — renders a spinner row inside the text box
  // beneath the kept text. null = no pending generation to indicate.
  let thinkingSpeaker = $state<string | null>(null);
  // An image pick (# media: / # shot: / ~ media()) is in flight. The pick
  // runs before the beat's generation, so without this the wait is blank —
  // see withMediaPick. Token = single writer: only the latest pick clears it.
  let pickingMedia = $state(false);
  let mediaPickToken = 0;

  // === TEXT BOX SIZING & SCROLL ===
  // The box is capped (default 20vh via CSS) and scrolls inside; the player
  // can drag the handle on its top edge to resize the cap (kept for the
  // session). New text auto-follows at the bottom unless the player has
  // scrolled up to read something.
  // Keep the user's requested cap separate from the layout's effective cap.
  // A temporary short window may clamp the latter, but must not erase the
  // preference that should return when the window grows again.
  let textBoxPreferredHeightPx = $state<number | null>(null);
  let textBoxEffectiveHeightPx = $state<number | null>(null);
  let textLayerEl: HTMLDivElement | null = $state(null);
  let textBoxMainEl: HTMLDivElement | null = $state(null);
  let textBoxScrollEl: HTMLDivElement | null = $state(null);
  let textBoxStickToBottom = true;
  // True once the kept transcript has scrolled above the top edge — drives the
  // top fade mask on .text-box-scroll.
  let textBoxHasHiddenTop = $state(false);
  // Pagination + live-stream reveal: the full streaming/paging/live-typewriter
  // engine (and every private cursor it needs) lives in $lib/player/textReveal
  // (SPLIT-P5). The markup-facing $state stays HERE — the engine reads/writes
  // it through the ctx accessors below, so markup and the DOM test contract
  // are untouched. `pageWaiting` drives the "▼ more" affordance; `measureEl`
  // is the hidden probe that measures candidate page heights.
  let pageWaiting = $state(false);
  let measureEl: HTMLDivElement | null = $state(null);
  const textReveal = createTextReveal({
    getCurrentText: () => currentText,
    setCurrentText: (v) => { currentText = v; },
    getDisplayedText: () => displayedText,
    setDisplayedText: (v) => { displayedText = v; },
    getIsStreaming: () => isStreaming,
    setIsStreaming: (v) => { isStreaming = v; },
    setPageWaiting: (v) => { pageWaiting = v; },
    setWaitingForContinue: (v) => { waitingForContinue = v; },
    clearThinkingSpeaker: () => { thinkingSpeaker = null; },
    setTextBoxStickToBottom: (v) => { textBoxStickToBottom = v; },
    getTextBoxEffectiveHeightPx: () => textBoxEffectiveHeightPx ?? 0,
    setTextBoxEffectiveHeightPx: (v) => { textBoxEffectiveHeightPx = v; },
    getPlayerEl: () => playerEl,
    getTextLayerEl: () => textLayerEl,
    getTextBoxMainEl: () => textBoxMainEl,
    getTextBoxScrollEl: () => textBoxScrollEl,
    getMeasureEl: () => measureEl,
    getTextPlacement: () => textPlacement,
    getLetterboxBandPx: () => letterboxBandPx,
    getTextBoxPreferredHeightPx: () => textBoxPreferredHeightPx,
    getShowLiveSpeakerName: () => showLiveSpeakerName,
    getTextStyles: () => textStyles,
    getPacingController: () => pacingController,
    getActiveStreamParser: () => activeStreamParser,
  });

  // User text-box background alpha + backdrop blur (Settings > Display).
  // null = story/theme default. User values override (not multiply) the
  // theme tier: user > theme > app default (0.85 / 10px). Alpha affects
  // backgrounds only — text stays opaque. Blur is
  // its own control because it fogs the media even at low alpha.
  let userTextBoxAlpha = $state<number | null>(null);
  let userTextBoxBlurPx = $state<number | null>(null);

  function clampOrNull(v: unknown, min: number, max: number): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;
  }

  function applyUserTextBoxSettings(ui: import("$lib/bridge").UiSettings | undefined): void {
    userTextBoxAlpha = clampOrNull(ui?.text_box_opacity, 0, 1);
    userTextBoxBlurPx = clampOrNull(ui?.text_box_blur, 0, 30);
  }

  function handleTextBoxScroll(): void {
    if (!textBoxScrollEl) return;
    const { scrollTop, scrollHeight, clientHeight } = textBoxScrollEl;
    textBoxStickToBottom = scrollHeight - scrollTop - clientHeight < 24;
    // Fade the top edge only when kept content is scrolled above the fold, so
    // the player sees text receding into the box (context for where they came
    // from) without fading the first line when nothing is hidden.
    textBoxHasHiddenTop = scrollTop > 2;
  }

  function clampTextBoxHeight(px: number): number {
    const availableHeight = playerEl?.clientHeight || window.innerHeight;
    return Math.round(Math.min(Math.max(px, TEXT_BOX_MIN_HEIGHT), availableHeight * 0.8));
  }

  function startTextBoxResize(e: PointerEvent): void {
    const handle = e.currentTarget as HTMLElement;
    const box = handle.parentElement;
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    // Capture the pointer so the click synthesized at drag end targets the
    // handle (whose onclick stops propagation) — without this, releasing over
    // another element retargets the click to a common ancestor and it bubbles
    // to handleClick, advancing the story after every resize drag.
    handle.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startHeight = box.getBoundingClientRect().height;
    const onMove = (ev: PointerEvent) => {
      // Box is bottom-anchored: dragging up grows it
      textBoxPreferredHeightPx = clampTextBoxHeight(startHeight + (startY - ev.clientY));
      schedulePlacementUpdate();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function handleTextBoxResizeKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    const box = (e.currentTarget as HTMLElement).parentElement;
    const current =
      textBoxPreferredHeightPx ?? box?.getBoundingClientRect().height ?? window.innerHeight * 0.2;
    textBoxPreferredHeightPx = clampTextBoxHeight(current + (e.key === 'ArrowUp' ? 24 : -24));
    schedulePlacementUpdate();
  }

  // Hide-UI: a visibility-hidden input still receives keys, so
  // drop focus when the UI hides (reachable via the hamburger's Hide UI entry
  // while the conversation input is focused — Space itself is guarded).
  $effect(() => {
    if ($uiHidden) {
      const el = document.activeElement;
      if (el instanceof HTMLElement) el.blur();
    }
  });

  // Keep the newest line (and the thinking row) in view while content grows.
  $effect(() => {
    void displayedText;
    void priorUtterances.length;
    void thinkingSpeaker;
    void isStreaming;
    if (textBoxScrollEl && textBoxStickToBottom) {
      textBoxScrollEl.scrollTop = textBoxScrollEl.scrollHeight;
    }
    // Recompute the top-fade here too: the onscroll handler only fires on an
    // actual scroll, so content that now fits (scrollTop back to 0 without a
    // scroll event) must clear the fade — otherwise the nameplate stays dimmed.
    if (textBoxScrollEl) textBoxHasHiddenTop = textBoxScrollEl.scrollTop > 2;
  });

  /**
   * Authored-prose attribution convention: text in "quotes" is spoken by the
   * current speaker (nameplate stays); unquoted text is narration and shows
   * no name. Empty-string override hides the nameplate (both render sites
   * treat a falsy speaker as "no nameplate"); generateDialogue clears it
   * before generated dialogue streams.
   *
   * Returns the DISPLAY text: the quotes are the authoring signal ("the
   * speaker says this"), not content — a line that is one whole quoted
   * utterance sheds its outer marks (straight or curly), matching how
   * generated dialogue renders unquoted under the nameplate. Lines with
   * additional quote marks inside (multi-utterance / quote+narration mixes)
   * keep their punctuation untouched.
   */
  function applyProseAttribution(text: string): string {
    const trimmed = text.trim();
    const spoken = /^["“]/.test(trimmed);
    displaySpeakerOverride = spoken ? null : "";
    if (!spoken) return text;
    const inner =
      trimmed.match(/^"([^"]*)"$/) ?? trimmed.match(/^“([^“”]*)”$/);
    return inner ? inner[1] : text;
  }

  /** Move the currently displayed utterance into the kept stack. */
  function stackCurrentUtterance(): void {
    const visible = displayedText || currentText;
    if (!visible.trim()) return;
    const next = [
      ...priorUtterances,
      { speaker: displaySpeakerOverride ?? currentTags.speaker, text: visible },
    ];
    // A monologue reads as ONE large statement: keep every line (statements
    // AND interjection acknowledgments) while it plays — the speaker-grouped
    // transcript renders them as one block, and the knot change after the
    // monologue clears the stack as usual. Conversations keep the
    // three-completed-utterance allowance.
    priorUtterances = monologueState.active ? next : next.slice(-MAX_PRIOR_UTTERANCES);
    displayedText = "";
    currentText = "";
  }

  /**
   * Add the player's own line to the kept stack, beneath what they replied
   * to. Same cap rule as stackCurrentUtterance. Saved with the stack
   * (`presentation.scene_stack`), so it survives save/load like every other
   * line in the box.
   */
  function stackPlayerLine(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const next = [...priorUtterances, { player: true as const, text: trimmed }];
    priorUtterances = monologueState.active ? next : next.slice(-MAX_PRIOR_UTTERANCES);
  }

  const addressingLocked = $derived(currentTags.addressing === "locked");
  // Who actually receives the next player message.
  const effectiveSpeaker = $derived(activeAddressee ?? currentTags.speaker);
  // Selector renders only for open multi-party conversations. (The input
  // area itself is already gated on conversation type, so this only adds
  // the multi-party and lock checks.)
  const showAddresseeSelector = $derived(isMultiPartyScene && !addressingLocked);

  function setActiveAddressee(slotName: string): void {
    if (slotName === effectiveSpeaker) return;
    const previous = effectiveSpeaker;
    activeAddressee = slotName === currentTags.speaker ? null : slotName;
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'addressing',
      message: `Player now addressing ${getDisplayNameForSlot(slotName)}`,
      details: {
        previous,
        current: slotName,
        scriptedSpeaker: currentTags.speaker,
        exchangeCount,
      },
    });
  }

  // getStandingDirection lives in $lib/player/promptSections (SPLIT-P8e) —
  // see the createPromptSections wiring below.
  let waitingForInput = $state(false);
  let waitingForContinue = $state(false);  // For monologue mode - wait for click to proceed

  // === FLOW STATE MACHINE ===
  // Single source of truth for story flow (Option B: StoryPlayer authoritative)
  type FlowState = 'IDLE' | 'ADVANCING' | 'GENERATING' | 'EVALUATING';
  let flowState = $state<FlowState>('IDLE');

  // === HUD ACTION SYSTEM ===
  // The HudAction shape lives in $lib/player/hudRegistry (SPLIT-P8c).

  interface HudToastMessage {
    id: number;
    text: string;
    actionId: string;
  }

  let hudActions = $state<HudAction[]>([]);
  let hudActionInFlight = $state(false);
  /** The last press the HUD gate refused (the bar shows `message` in the button). */
  let hudRejection = $state<{ id: string; message: string; n: number } | null>(null);
  let hudRejectionCounter = 0;
  let hudToasts = $state<HudToastMessage[]>([]);
  let hudToastCounter = 0;
  let pendingHudRoute: string | null = null;
  /**
   * Set while a HUD action knot is parked on the live engine (from the jump
   * into it until the story's own state is restored). Until it settles, the
   * engine's position is the action knot's and not the story's: its `-> DONE`
   * reads as the end of the story. Story taps are ignored meanwhile, and a
   * suspended walk awaits `hudSandboxSettled()` before it reads the engine.
   */
  let hudSandbox: { settled: Promise<void>; settle: () => void } | null = null;

  function openHudSandbox(): void {
    let settle = () => {};
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    hudSandbox = { settled, settle };
  }

  function closeHudSandbox(): void {
    hudSandbox?.settle();
    hudSandbox = null;
  }

  /**
   * Waits out a running HUD action knot, and any that starts meanwhile. A walk
   * calls it after EVERY await that an engine read or jump follows, as
   * `if (hudSandbox) await hudSandboxSettled()` with nothing awaited between:
   * - not inside the awaited helper: a press can land while the helper returns;
   * - not unconditionally: an await with nothing to wait for still lets Svelte
   *   render the half-updated state between a reply and the stable point after
   *   it, and the choice buttons unmount for a frame.
   */
  async function hudSandboxSettled(): Promise<void> {
    while (hudSandbox) await hudSandbox.settled;
  }

  // === HUD RAIL PLACEMENT ===
  // The bar never overlaps the text layer: resolveHudPlacement ratchets the
  // column UP when the text layer reaches it (never back down by itself),
  // flips to one top row when no column fits, and uses a bottom row on
  // phones. Only a container resize resolves fresh (and can move it down).
  let hudPlacement = $state<HudPlacement | null>(null);
  let hudBarEl = $state<HTMLDivElement | null>(null);
  let hudInteracting = $state(false);
  let hudBottomRowPx = $state<number | null>(null);
  /** Last measured column footprint, for re-checking from a row mode. */
  let hudColumnCache: { count: number; x: number; w: number; h: number } | null = null;
  let hudRaf = 0;
  let hudFreshPending = false;
  const HUD_GAP_PX = 12;
  const HUD_TOP_INSET_PX = 16;
  const HUD_BUTTON_H_PX = 34;
  const HUD_BUTTON_GAP_PX = 8;

  // === SCORING SYSTEM TYPES ===
  // ScoringConfig/ScoringResult + the parse/prompt/evaluate trio live in
  // $lib/player/scoring (SPLIT-P4); the engine-VAR-writing shell stays below.

  // Dialogue system state - ALL owned by StoryPlayer now
  let dialogueSettings = $state<DialogueSettings>({ ...DEFAULT_DIALOGUE_SETTINGS });
  let dialogueBeat = $state<DialogueBeatInfo>({});
  let exchangeCount = $state(0);
  let currentKnot = $state<string | null>(null);
  let lastProcessedBeat = $state<string | null>(null);  // Track beat to detect scene changes
  let isPastMaxExchanges = $state(false);  // True when nudging should start
  let inputDisabled = $state(false);  // True after hard cut (after_exchanges)
  // Document-order playout for # beat: + authored prose in one segment.
  // Prose written BEFORE the beat streams first; the beat is parked here and
  // generates when the player taps. Prose written AFTER the beat tags (the
  // text of the line the tags attach to) queues in pendingProseLines and
  // plays one line per tap once the beat's dialogue has been shown (for
  // conversations: once the conversation wraps). Without this, prose and
  // generated dialogue stream into the same box and one clobbers the other.
  let deferredBeatGenerations: LLMGenerationInfo[] | null = null;
  let pendingProseLines: string[] = [];

  // Scoring system state
  let scoringConfig = $state<ScoringConfig | null>(null);
  let scoringConversation = $state<AttributedEntry[]>([]);
  let scoringAppliedForBeat = $state(false);

  // Scene analysis (computed from content, not from engine)
  let isPureChoiceScene = $state(false);  // Scene has choices but no speaker/beat

  // Input state
  let inputText = $state("");
  let interruptText = $state("");  // For monologue interrupt input
  let inputElement = $state<HTMLInputElement | null>(null);

  // Media state
  let currentImage = $state<string | null>(null);
  let currentVideo = $state<string | null>(null);
  let mediaFailure = $state<MediaFailure | null>(null);
  let mediaService = getMediaService();

  // The `# media:` tag is sticky within a knot, so its value reappears on every
  // beat. Track the value we last loaded so we only run a media search when it
  // actually changes — otherwise the re-fire clobbers explicit ~ media() results
  // (and wastes a search every beat). Reset on knot/scene change.
  let lastLoadedStickyMedia: string | null = null;

  // Transition state
  let previousImage = $state<string | null>(null);
  let currentTransition = $state<string | null>(null);

  // Video control state
  let videoStartTime = $state<number | null>(null);
  let videoEndTime = $state<number | null>(null);
  let videoLoopMode = $state<boolean | number>(false); // true = infinite, N = count
  let videoLoopCount = $state(0);
  let videoElement = $state<HTMLVideoElement | null>(null);

  // Effect state
  let currentEffect = $state<string | null>(null);
  let currentFit = $state<string>('contain');

  // Media-aware text-box placement (P3). Natural size of
  // the CURRENT (incoming) media feeds the pure placement machine; the result
  // lands on .text-layer as placement-* classes + geometry vars so the box,
  // choices, input, and status rail all move together. `placementPin` is the
  // future user-pinning / author-override seam (no UI yet): when set it
  // bypasses the auto machine entirely.
  let mediaNaturalW = $state<number | null>(null);
  let mediaNaturalH = $state<number | null>(null);
  let textPlacement = $state<TextPlacement>('overlay');
  let sideColumnPx = $state<number | null>(null);
  let letterboxBandPx = $state<number | null>(null);
  let placementPin = $state<TextPlacement | null>(null);
  let playerEl = $state<HTMLDivElement | null>(null);
  // The placement rAF handle lives in $lib/player/mediaController (SPLIT-P6a)
  // — the ResizeObserver effect cleanup calls media.cancelPlacementRaf().

  // Persistent media state
  let persistentMedia = $state(false);

  // Media playlist + cursor. A semantic search fills this with its valid
  // (non-blocked) hits; an explicit file makes a 1-item list; with no active
  // list, cycling falls back to the speaker's outfit-folder files. media_next /
  // media_prev advance the cursor (wrapping). A new search replaces the list.
  let mediaPlaylist = $state<StoryMedia[]>([]);
  let mediaPlaylistIndex = $state(0);
  // The folder-default playlist key + persistent cursor live in
  // $lib/player/mediaController (SPLIT-P6a).

  // In-flight CLIP load+index promise (set at story start, fired non-blocking).
  // A semantic # media: search on the FIRST beat can otherwise race ahead of
  // CLIP being loaded — planMedia returns "CLIP not loaded" and the image is
  // cleared. resolveAndApplyMedia awaits this before a semantic search so the
  // first image waits for CLIP instead of coming up blank. Resolves (not hangs)
  // when CLIP is unavailable/uninstalled, so non-CLIP setups aren't blocked.
  let clipInitPromise: Promise<void> | null = null;

  // Framework managers (timer, metronome, pacing, QTE)
  let frameworkManagers = $state<FrameworkManagers | null>(null);
  let timerManager = $state<TimerManager | null>(null);
  let metronomeManager = $state<MetronomeManager | null>(null);
  let pacingController = $state<PacingController | null>(null);
  let qteManager = $state<QteManager | null>(null);
  let soundPlayer = $state<SoundPlayer | null>(null);

  // When the resolved timer placement is 'bottom', the countdown is rendered
  // DOCKED into the dialogue box (a bar across its bottom edge + a number in the
  // corner) instead of floating — so it never collides with the exit button or
  // the on-screen controls. null when placement isn't 'bottom'. The floating
  // TimerOverlay skips 'bottom' so there's no double render.
  const dockedBottomTimer = $derived(
    resolveTimerPosition($timerDisplay.timers, $timerDisplay.appearance) === 'bottom'
      ? ($timerDisplay.timers.find((t) => t.visible) ?? null)
      : null
  );

  // Pending input-capture variable name (# input_var: tag): the player's
  // next typed input this scene is ALSO written into this Ink VAR (raw text)
  // before the normal dialogue flow uses it. One capture per tag.
  let pendingInputVar = $state<string | null>(null);

  // Deferred bare-# shot: on a speaking beat (mode C): resolved against the
  // character's just-generated line when generation finishes, so the image
  // tracks the tone/intensity of what was actually said. One shot per tag.
  let pendingDialogueShot = $state<{ speaker: string | undefined } | null>(null);

  // # after_exchanges: seen on a beatLESS content step earlier in THIS knot
  // (a conditional # beat: block emits the beat on a different step than the
  // knot-head tags, so after_exchanges would otherwise never reach dialogueBeat
  // and the hard cut would silently never fire). Carried onto the next beat in
  // the same knot; cleared on knot change.
  let pendingAfterExchanges = $state<{ count: number; knot: string } | null>(null);

  // Conversation history for LLM context. Entries carry speaker/addressee
  // attribution so multi-party scenes can render who said what to whom
  // (see formatRecentExchanges). Capped to MAX_CONVERSATION_HISTORY entries.
  let conversationHistory = $state<AttributedEntry[]>([]);

  /** Push to conversation history, trimming the oldest entries past the cap. */
  function pushConversationHistory(entry: AttributedEntry): void {
    // Stamp the present cast (slot names) so Recent Exchanges can be scoped per
    // character — a character only ever sees lines they witnessed. Relies on
    // currentTags already reflecting this entry's scene (true for every caller,
    // incl. the scene-transition marker, which is pushed after currentTags is
    // assigned to the new scene). `[]` = cast-less scene → hidden from all
    // character prompts (only markers/narration land there). These are slot
    // names, NOT the character IDs that computeWitnesses() uses for memory.
    if (entry.witnessSlots === undefined) {
      entry.witnessSlots = [...addressableSlots];
    }
    conversationHistory.push(entry);
    if (conversationHistory.length > MAX_CONVERSATION_HISTORY) {
      conversationHistory.splice(0, conversationHistory.length - MAX_CONVERSATION_HISTORY);
    }
  }

  // Pending player statement to acknowledge in next beat (when goal was achieved)
  let pendingPlayerAcknowledgment = $state<string | null>(null);

  // When goal detection fires, we show the character's goal-completing reply and
  // PAUSE, deferring the auto-selected choice until the player taps to continue.
  // Holds that choice index while we wait; null when nothing is deferred.
  let pendingGoalChoiceIndex = $state<number | null>(null);

  // A `...` right after a conversation beat (Agentic Ink 1.13): the pause no
  // longer cancels the conversation. The player talks (up to
  // # max_exchanges:); Continue ends it any time (endPausedConversation);
  // running out of exchanges closes the input and the `...` waits for the
  // tap (settlePausedConversation). Set at the pause step, cleared when the
  // conversation ends or the story moves on (advanceStory).
  let conversationPauseActive = $state(false);
  // A goal met during a paused conversation whose # goal_choice: button lies
  // PAST the `...` (Ink builds those buttons one step later): matched and
  // fired after the tap walks past the pause.
  let pendingPauseGoalChoice: string | null = null;

  // === MEMORY RECALL: Blocking LLM-Driven Search ===
  // The full retrieval pipeline + its per-session state live in
  // $lib/player/memoryRecall (SPLIT-P4). The ctx closures hand it the
  // component-owned session identity and character lookups.
  const memoryRecall = createMemoryRecall({
    getSessionId: () => memorySessionId,
    getSearchCutoff: () => getMemorySearchCutoff(),
    effectiveScope: () => effectiveMemoryScope(),
    getConversationHistory: () => conversationHistory,
    getStoreId: (speakerId) => getCharacterStoreId(speakerId),
    getCharacterForSpeaker: (speaker) => getCharacterForSpeaker(speaker),
    resolveSpeakerName: (slotName, targetCharName) => resolveSlotSpeakerName(slotName, targetCharName),
    // Compaction labels moments from other stories "another adventure".
    getStoryId: () => storyId,
    // Belief-loop context: what the speaker currently calls the player
    // (rides the compaction prompt; player_known_as writes back as a fact).
    resolvePlayerCallName: async (speakerId) =>
      (await playerIdentity.resolveForSpeaker(speakerId)).callName,
    // Same gate as the wheel fill: the character's voice comes first.
    isGenerationIdle: () => !llmGenerationInFlight && !isStreaming,
  });

  // === PLAYER IDENTITY (I3) ===============================================
  // The settings sheet, loaded at init and refreshed by settings://updated.
  let playerSheet = $state<import("$lib/bridge").PlayerSettings | null>(null);
  // Who the player is to the speaking character (belief > _player_* VARs >
  // granted sheet > anonymous), resolved fresh per generation inside the
  // prompt-assembly parallel blocks. The belief read is a microsecond fact
  // scan riding beside a memory retrieval that can hide whole compactions.
  const playerIdentity = createPlayerIdentity({
    getSheet: () => playerSheet,
    getVar: (name) => engine?.getVariable(name),
    fetchBelief: async (speaker) => {
      if (!memorySessionId) return null;
      const storeId = getCharacterStoreId(speaker);
      if (!storeId) return null; // inline characters have no persistent store
      try {
        const value = await getMemoryFact(memorySessionId, storeId, "player", "known_as");
        return value && value.trim() ? value.trim() : null;
      } catch {
        return null; // no fact yet — nameless is the correct default
      }
    },
  });

  // The queue gates what background memory work STARTS; this stops what is
  // already RUNNING. The moment a reply begins generating, an in-flight
  // slot-2 compaction is cancelled (it re-queues itself) so the reply gets
  // the whole flat decode budget instead of half of it.
  $effect(() => {
    if (llmGenerationInFlight || isStreaming) {
      memoryRecall.interruptBackgroundWork();
    }
  });

  // === MONOLOGUE STATE ===
  // For multi-statement monologues with speculative caching
  // The MonologueState interface and the whole monologue subsystem live in
  // $lib/player/monologue (SPLIT-P5c). The markup-facing monologueState
  // $state stays HERE (8 of its 12 fields render in the interrupt/continue
  // UI) — the module reads/writes it through ctx accessors, and the API
  // destructure below keeps every call site and the markup byte-identical.
  let monologueState = $state<MonologueState>({
    active: false,
    beat: "",
    speaker: "",
    statements: [],
    displayedIndex: -1,
    isGenerating: false,
    awaitingStatement: false,
    maxStatements: 5,
    generationSession: 0,
    interruptCount: 0,
    maxInterrupts: 0,
    isAcknowledging: false,
    plan: null,
    streamDone: false,
    autoAdvanceArmed: false,
  });

  // Last knot(.stitch) location logged to the Transparency Pane's Flow view.
  // Stitch-level so `= stitch` entry is named (not just the knot) and never "null".
  let previousFlowLabel: string | null = null;

  // # on_reply: decide (conversation goals, 1.15 — $lib/player/replyGoals).
  // Flow label of the step that declared the current dialogueBeat: where a
  // goal's detour stitch has to come back to for the conversation to resume.
  let dialogueBeatLocation: string | null = null;
  // The conversation set aside while a goal's stitch plays. Dropped when the
  // story leaves the knot (logFlowTransition) or the conversation resumes.
  let parkedConversation: ParkedConversation | null = null;
  // Beats generated this session — a detour that comes back without raising
  // this spoke no line, so the routed player line still gets its reply.
  let beatGenerationsRun = 0;
  // Set by the pipeline when a detour came back silent: submitInput (which
  // routed the line and awaits the walk) answers it the ordinary way.
  let parkedReplyOwed = false;

  // True while an advance continues WITHIN the current knot with kept lines on
  // screen (stitch moves, idle-loop rotations, tap-through). Keeps the main
  // text box and choices mounted (no "Thinking..." box swap) so new dialogue
  // appends beneath the kept stack. Cleared when the named knot changes and
  // on story reset. Knot vs stitch IS the signal — no tag needed.
  let sameKnotContinuation = $state(false);
  // Armed by a "..." pause whose resume will re-enter advanceStory (no queued
  // prose / deferred beat / goal choice). Forces that resume to CLEAR the kept
  // stack so each "..." segment shows alone, instead of appending like a normal
  // within-knot advance. Self-resets on consume; also cleared on knot change/reset.
  let clearStackOnPauseResume = false;
  // The armed clear, deferred into the resumed walk: it fires on the first
  // step that brings something new to show (prose, a beat, a monologue). A
  // walk that only surfaces the choices following the "..." never fires it, so
  // the paused segment stays on screen with the buttons beneath. Walk-scoped:
  // set by advanceStory, reset when that walk settles.
  let clearStackOnNextContent = false;
  // Snapshot of the choices ON SCREEN when an advance began. While the
  // pipeline walks (flowState ADVANCING) within a knot, buttons render from
  // this snapshot so an idle-loop rotation never unmounts them — but choices
  // that first ARRIVE mid-walk stay hidden until the flow is stable and they
  // are actually clickable. Cleared on knot change / story end.
  let heldChoices = $state<StoryChoice[]>([]);
  const displayChoices = $derived(
    sameKnotContinuation && flowState === 'ADVANCING' ? heldChoices : choices
  );

  // Generation session token - incremented when story ends to invalidate in-flight operations
  let generationSession = 0;

  const monologue = createMonologue({
    getMonologueState: () => monologueState,
    setMonologueState: (v) => { monologueState = v; },
    getGenerationSession: () => generationSession,
    getIsStreaming: () => isStreaming,
    getInterruptText: () => interruptText,
    setInterruptText: (v) => { interruptText = v; },
    setCurrentText: (v) => { currentText = v; },
    getCurrentTags: () => currentTags,
    setCurrentTags: (v) => { currentTags = v; },
    setWaitingForContinue: (v) => { waitingForContinue = v; },
    setIsStreaming: (v) => { isStreaming = v; },
    setDisplayedText: (v) => { displayedText = v; },
    setThinkingSpeaker: (v) => { thinkingSpeaker = v; },
    stackCurrentUtterance: () => stackCurrentUtterance(),
    stackPlayerLine: (text) => stackPlayerLine(text),
    setActiveStreamParser: (p) => { activeStreamParser = p; },
    setActiveLlmStream: (s) => { activeLlmStream = s; },
    textReveal,
    dialogueSlots,
    getEngine: () => engine,
    isQteActive: () => qteManager?.isActive() ?? false,
    isDictationActive: () => $dictationActive,
    // A # gap: wait is a STANDARD story timer: same widget, same sticky
    // appearance tags (# timer_visible: false hides it), same user display
    // settings as a # timer:. Knot-scoped — leaving the scene retires it.
    startGapTimer: (delay, onDone) =>
      startInkGapTimer({
        timerManager,
        tags: engine?.getCurrentTags() ?? {},
        delay,
        ownerKnot: currentKnot ?? null,
        onDone,
      }),
    getCharacterForSpeaker: (speaker) => getCharacterForSpeaker(speaker),
    getCharacterPromptForSpeaker: (speaker) => getCharacterPromptForSpeaker(speaker),
    getStandingDirection: (slotName) => getStandingDirection(slotName),
    // The one plan prompt rides the SAME section gradient as a beat
    // (assembleBeatPrompt with a monologuePlan): Stats, memories, recent
    // exchanges all reach the monologue; only Delivery differs.
    assembleMonologuePrompt: async (plan: MonologuePlan) => {
      const info: LLMGenerationInfo = {
        speaker: monologueState.speaker,
        beat: monologueState.beat,
        type: "monologue",
        marks: plan.marks.map((m) => m.text),
      };
      const assembled = await assembleBeatPrompt(info, {
        expand: (s) => engine?.expandVariables(s) ?? s,
        storyVars: engine?.getStoryVariables() ?? {},
        consumeAcknowledgment: false,
        monologuePlan: plan,
      });
      if (!assembled) return null;
      logPromptDiagnostics("monologue", assembled.system, assembled.user, assembled.diagnostics);
      return {
        system: assembled.system,
        user: assembled.user,
        maxTokens: assembled.maxTokens,
        temperature: assembled.temperature,
      };
    },
    stampScene: (speaker) => shownLines.stampScene(speaker),
    commitCharacterLine: (line) => shownLines.commitCharacterLine(line),
    commitPlayerLine: (line) => shownLines.commitPlayerLine(line),
    advanceStory: () => advanceStory(),
    captureInputVar: (variable, text) => writeInputVar(variable, text),
    // An interjection exit (# on_goal: / # on_interrupt: -> knot / a winning
    // # option:) — the same route a timer gate or HUD direct button takes:
    // supersede, stack the speech while it is still active (cap exemption),
    // drop the monologue (its stream + gate), jump, run the pipeline.
    divertTo: async (knot, reason) => {
      if (!engine) return false;
      try {
        engine.jumpToKnot(knot);
      } catch (routeError) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'monologue',
          message: `Monologue exit failed: -> ${knot} is not a knot (${reason})`,
          details: { knot, reason, error: String(routeError) },
        });
        return false;
      }
      supersedeActivePipeline(`monologue exit: ${reason}`);
      stackCurrentUtterance();
      resetMonologueState(generationSession);
      waitingForContinue = false;
      inputDisabled = false;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'monologue',
        message: `Monologue exit → ${knot} (${reason})`,
        details: { knot, reason },
      });
      flowState = 'ADVANCING';
      await advanceAndCollect();
      return true;
    },
  });
  const {
    resetMonologueState,
    isMonologueSessionValid,
    canSubmitMonologueInterrupt,
    beginMonologue,
    abandonMonologue,
    breakOut: breakOutOfMonologue,
    submitMonologueInterrupt,
    advanceMonologue,
  } = monologue;

  // Track dialogue input state from store
  let waitingForDialogueInput = $state(false);
  const unsubscribeDialogue = isWaitingForInput.subscribe((value) => {
    waitingForDialogueInput = value;
  });

  // === STORY END SHUTDOWN ===
  // Centralized shutdown when story ends. All end-of-story cleanup goes here.
  // This effect is the ONLY place that triggers cancellation (via generationSession).
  // Async functions capture the session token and check if it's still valid after awaits.
  $effect(() => {
    if (isEnd) {
      // Defensive: re-verify against the engine before tearing the session
      // down. `isEnd` is only assigned from engine.isAtEnd() at stable exits,
      // but if a stale assignment ever slips through (e.g. a scene hold
      // acquired between the read and this flush), shutting down would kill
      // live timers and end a scene a pending exit was about to resume.
      if (engine && !engine.isAtEnd()) {
        console.warn('[StoryPlayer] Story-end shutdown skipped: engine no longer at end (pending scene hold)');
        isEnd = false;
        return;
      }

      // INCREMENT SESSION TOKEN FIRST - invalidates all in-flight operations
      generationSession++;

      // Truly abort any in-flight LLM generation (llama-server stops decoding;
      // its done event arrives with cancelled: true and is discarded by the
      // session guard). Speculative generations die with the session too.
      if (activeLlmStream) {
        activeLlmStream.cancel();
        activeLlmStream = null;
      }
      llmGenerationInFlight = false;
      choicesShownDuringGeneration = false;
      conversationInputReserved = false;
      sameKnotContinuation = false;
      heldChoices = [];
      invalidateSpeculation('story ended');
      disarmTimerDestination('story ended');

      // Stop active streaming immediately
      textReveal.cancelActive();
      pacingController?.revealAll();
      isStreaming = false;
      textReveal.flushPageTap();
      textReveal.flushLiveReveal();

      // Invalidate any in-flight monologue generation
      if (monologueState.active) {
        resetMonologueState(generationSession);
      }

      // Kill anything that could auto-divert the story off the end screen.
      // A running timer/metronome keeps ticking in its RAF registry even after
      // END, and its onComplete fires jumpToKnot() + advanceAndCollect(), yanking
      // the user out of a half-torn-down session. stopAll() on both is SILENT
      // (clears intervals, fires no onComplete) so it cannot itself trigger a
      // divert. clearSceneHolds() drops every timer's scene hold defensively.
      // (QTEs block flow via await and so cannot coexist with end; cancelling one
      // would resolve it as failed and trigger its fail-knot divert — so we leave
      // QTEs alone here.)
      timerManager?.stopAll();
      metronomeManager?.stopAll();
      engine?.clearSceneHolds();

      // Drop author-defined HUD buttons so none are visible or actionable on the
      // end screen (the markup already gates on !isEnd; this also neutralizes any
      // in-flight HUD action and pending route so it can't divert post-end).
      hudActions = [];
      hudToasts = [];
      pendingHudRoute = null;
      hudActionInFlight = false;

      // DX: if the story ended because a knot ran DRY (no text, no choices,
      // no divert left), tell the author instead of ending silently. Classic
      // cause: a revisited knot whose once-only `*` choices were all consumed.
      const runDry = engine?.consumeRunDryEvent();
      if (runDry) {
        const knotLabel = runDry.knot ?? "(unknown)";
        console.warn(`[StoryPlayer] Story ended: knot "${knotLabel}" ran out of content — no text, choices, or divert left`);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'ink_engine',
          message: `Story ended unexpectedly: knot "${knotLabel}" ran out of content (no text, no choices, no divert). If this knot can be revisited, its choices may be once-only "*" that were already consumed — use "+" for choices that should reappear.`,
          details: { knot: runDry.knot }
        });
      }

      // Reset all UI state
      waitingForInput = false;
      waitingForContinue = false;
      clearStackOnPauseResume = false;
      clearStackOnNextContent = false;
      inputDisabled = true;
      choices = [];
      resetDialogueStore();
      flowState = 'IDLE';

      // Never write a checkpoint at/past END — a finished (or fatal) knot is
      // not a resumable chapter entry.
      pendingCheckpointLabel = null;

      // A save captured at the last pre-END settle may still be writing; the
      // END bookkeeping below runs after it lands, so a finished story can't
      // be left with an autosave written after its deletion.
      const afterSaves = saveSession.whenWritesSettle();
      const endStoryId = storyId;
      const endEngine = engine;
      const endCharacterId = characterId ?? null;

      if (pendingDeath) {
        // # death: reached its END — show the death screen in place of
        // "The End". The autosave is deliberately KEPT: it holds the last
        // pre-fatal settle, so bailing at this screen resumes there.
        deathScreenVisible = true;
      } else {
        // A finished story must not offer "Continue?" on the next launch —
        // remove the autosave (fire-and-forget; a missing file is fine).
        // This also self-heals legacy END-state autosaves on their one
        // resumed mount (resumedAtEnd).
        void afterSaves.then(() => deleteSave(endStoryId, AUTOSAVE_SLOT)).catch(() => {});
      }

      // A story reached its END on this model: the strongest endorsement the
      // run history can record. Fire-and-forget — a credit that fails to
      // write costs a badge, not a story. NOT on death (a game over is no
      // endorsement) and NOT on a resumed-at-END legacy autosave (this run
      // never played anything; crediting again double-counts).
      if (!pendingDeath && !resumedAtEnd) {
        void afterSaves
          .then(() => recordStoryCompletion())
          .catch((e) => {
            console.warn("[run-history] story-completion credit failed:", e);
          });
        // Lifetime bookkeeping twin of the model credit: bump stats.yaml
        // times_completed (story + bound character's run, one atomic write —
        // the recordDeathStat mirror). Drives the launcher's "completed"
        // badge. Fire-and-forget; logs to the pane on failure.
        void afterSaves.then(() => recordCompletionStat(endEngine, endStoryId, endCharacterId));
      }

      // Finalize the memory session: automatic outcome + the END-of-story
      // performance summary (Slot 2, in Rust — survives a fast Exit).
      // Fire-and-forget, but tracked so the NEXT story load blocks until it
      // lands (30s cap; see $lib/stores/memoryFinalize). Death finalizes as
      // NOT completed (the run really happened — keep the summary — but it
      // ended in failure). A resumed-at-END mount skips entirely: its fresh
      // session witnessed nothing; onDestroy closes it as a walkout.
      if (memorySessionId && !resumedAtEnd) {
        const lastKnot = engine?.getCurrentPath() ?? currentKnot ?? null;
        trackMemoryFinalize(
          finalizeMemorySession(
            memorySessionId,
            !pendingDeath,
            lastKnot,
            memoryOutcomeTarget,
            story?.metadata?.title ?? null,
            [...participatingCharacters],
            true
          ).catch(e => {
            console.warn("[Memory] Error finalizing session on story end:", e);
          })
        );
        memorySessionId = null;
      }
      if (!resumedAtEnd) {
        activeStoryMemory.set(null);
      }
    }
  });

  // extractDialogue / extractJsonStringField / extractResponseMemoryMetadata
  // live in $lib/storyPlayerHelpers (SPLIT-P1 extraction).

  // Tauri event listener cleanup
  let unlistenStatChange: UnlistenFn | null = null;
  let unlistenSettingsUpdate: UnlistenFn | null = null;
  let detachPadRoot: (() => void) | null = null;
  let detachViewToggle: (() => void) | null = null;

  // --- QTE keyboard input handler ---
  const QTE_KEY_MAP: Record<string, QteAction> = {
    'ArrowUp': 'U', 'w': 'U', 'W': 'U',
    'ArrowDown': 'D', 's': 'D', 'S': 'D',
    'ArrowLeft': 'L', 'a': 'L', 'A': 'L',
    'ArrowRight': 'R', 'd': 'R', 'D': 'R',
    ' ': 'confirm', 'Enter': 'confirm',
  };

  // --- QTE controller input: a raw claim on the virtual controller while a
  // QTE runs (it sits above the play root, so the D-pad never lights a HUD
  // button mid-QTE). D-pad or a left-stick flick → U/D/L/R, A → confirm; one
  // action per press edge (mash QTEs count presses).
  const QTE_PAD_MAP: Partial<Record<VirtualButton, QteAction>> = {
    UP: 'U', DOWN: 'D', LEFT: 'L', RIGHT: 'R', ACTION: 'confirm',
  };
  const QTE_FLICK = 0.5;
  let qteStickDir: QteAction | null = null;

  function onQtePadFrame(frame: PadFrame): void {
    if (!qteManager?.isActive()) return;
    for (const [button, action] of Object.entries(QTE_PAD_MAP)) {
      if (frame.pressed.has(button as VirtualButton)) qteManager.handleInput(action!);
    }
    const { lx, ly } = frame.axes;
    const dir: QteAction | null =
      Math.max(Math.abs(lx), Math.abs(ly)) < QTE_FLICK ? null
      : Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 'R' : 'L')
      : (ly > 0 ? 'D' : 'U');
    if (dir && dir !== qteStickDir) qteManager.handleInput(dir);
    qteStickDir = dir;
  }

  // A boolean, not the snapshot: qteDisplay publishes a fresh object every
  // frame, and re-claiming each frame would re-arm (and drop) every press.
  const qteRunning = $derived($qteDisplay.active !== null);
  $effect(() => {
    if (!qteRunning) return;
    qteStickDir = null;
    return claimController({ raw: true, onFrame: onQtePadFrame, scope: () => playerEl });
  });

  function handleQteKeydown(e: KeyboardEvent): void {
    if (!qteManager?.isActive()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const action = QTE_KEY_MAP[e.key];
    if (action) {
      e.preventDefault();
      e.stopPropagation();
      qteManager.handleInput(action);
    }
  }

  // === CHARACTER SLOT MANAGEMENT ===

  // Slot resolution, # stat: tag processing, and the standing/willing/
  // familiar/stat Ink external bindings live in $lib/player/statTags
  // (SPLIT-P8a). The characterSlots $state stays here; the module re-reads
  // the live proxy through ctx so its stat writes remain reactive.
  const statTags = createStatTags({
    getCharacterSlots: () => characterSlots,
    getStoryId: () => storyId,
  });
  const { getCharacterStat, processStatTag, bindSlotFunctions } = statTags;

  // === OUTFIT SYSTEM ===
  // Outfit state lives entirely in Ink VARs (per-story, no _state.yml writes).
  // These helpers read/write the auto-injected <slot>_outfit* VARs that
  // inkPreprocessor.ts declares for every character slot.

  // # outfit_transition per-knot-entry state. handledKnot guards the sticky
  // tag from re-firing on every step/stitch inside the knot; the hint redirects
  // the target slot's beat delivery while the transition plays. Both cleared
  // when the flow enters a different (non-null) knot. Stays HERE:
  // applyTagEffects + resetOnKnotChange + getActiveOutfitBeatHint touch them;
  // the outfit controller only writes the hint through its ctx setter.
  let transitionHandledKnot: string | null = null;
  let activeTransitionHint: { slot: string; hint: string } | null = null;

  // The outfit tag handlers and VAR plumbing (hasIndexedImagesUnder,
  // resolveOutfitSlot, warnUnresolvedOutfitTarget, writeOutfitVars,
  // clearOutfitVars, initializeOutfitForSlot, processOutfitTag,
  // setOutfitRequestVars, processOutfitRequestTag, processOutfitSeriesTag,
  // processOutfitTransitionTag, getActiveOutfitFolderForSlot) live in
  // $lib/player/outfitController (SPLIT-P6b). The media-port arrows below
  // defer to the media controller's destructured API (declared later in
  // this file — resolved at call time).
  const outfit = createOutfitController({
    getEngine: () => engine,
    getMediaServiceInstance: () => mediaService,
    getCharacterSlots: () => characterSlots,
    setActiveTransitionHint: (v) => { activeTransitionHint = v; },
    setMediaPlaylist: (items) => setMediaPlaylist(items),
    displayMediaItem: (item) => displayMediaItem(item),
    setLastLoadedStickyMedia: (v) => { lastLoadedStickyMedia = v; },
  });
  const {
    resolveOutfitSlot,
    initializeOutfitForSlot,
    processOutfitTag,
    processOutfitRequestTag,
    processOutfitMenuTag,
    processOutfitSeriesTag,
    processOutfitTransitionTag,
    getActiveOutfitFolderForSlot,
  } = outfit;

  // processDecideTag lives in $lib/player/decideTag (SPLIT-P8c) — its only
  // state touch is the engine; the advanceAndCollectInner call site is
  // unchanged.
  const { processDecideTag } = createDecideTag({
    getEngine: () => engine,
  });

  // setOutfitRequestVars + processOutfitRequestTag live in
  // $lib/player/outfitController (SPLIT-P6b).

  // resolveShot (# shot: selector) lives in $lib/player/mediaController
  // (SPLIT-P6a) — see the createMediaController wiring below.

  // processOutfitSeriesTag lives in $lib/player/outfitController (SPLIT-P6b).

  // processOutfitTransitionTag + getActiveOutfitFolderForSlot live in
  // $lib/player/outfitController (SPLIT-P6b).

  // === HUD ACTION SYSTEM ===

  // HUD action registration (# hud_action: / # hud_enable: / # hud_disable: /
  // # hud_uses:) and the single # sfx: door live in $lib/player/hudRegistry
  // (SPLIT-P8c). The hudActions $state stays here (markup + executeHudAction
  // read it); the module mutates it through the live proxy.
  const hudRegistry = createHudRegistry({
    getHudActions: () => hudActions,
    getSoundPlayer: () => soundPlayer,
    getStoryPath: () => story?.path,
    isInFlight: () => hudActionInFlight,
    execute: executeHudAction,
    onRejected: (id, message, _reason, source) => {
      // The bar shows it inside the pressed button (any source); the word
      // wheel has no such spot, so a refused wheel press gets a toast.
      hudRejection = { id, message, n: ++hudRejectionCounter };
      if (source === "wheel") pushHudToast(message, id);
    },
  });
  const {
    processHudActionTag,
    setHudActionsEnabled,
    processHudUsesTag,
    processHudCooldownTag,
    setHudCooldownsPaused,
    tickHudCooldowns,
    activateHud,
    processSfxTag,
  } = hudRegistry;

  // HUD cooldown clock. One 100 ms tick (also the display's "X.X" resolution)
  // drives every button; the registry owns the maths. It FREEZES whenever the
  // game is effectively paused — hidden UI, Settings / Model Manager, the
  // Save/Load dialog, or (when the player enabled Settings → You → Timers → pause
  // on blur) a backgrounded window — and time spent frozen is never replayed.
  // (The pause derivation itself sits below `showSaveLoad`, which it reads.)
  let hudPauseOnBlur = $state(false);
  let windowBlurred = $state(false);
  /** `|id|id|` of the buttons cooling right now — a string, so readers only
   *  re-run when a button starts or stops cooling, not on every tick. */
  const hudCoolingIds = $derived(
    hudActions.some((a) => a.cooldownRemainingMs > 0)
      ? `|${hudActions.filter((a) => a.cooldownRemainingMs > 0).map((a) => a.id).join("|")}|`
      : ""
  );
  $effect(() => {
    const onBlur = () => { windowBlurred = true; };
    const onFocus = () => { windowBlurred = false; };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    tickHudCooldowns(performance.now());
    const clock = setInterval(() => tickHudCooldowns(performance.now()), 100);
    return () => {
      clearInterval(clock);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  });

  // Theme + wheel application (resolveThemeAsset, applyThemeByName,
  // reapplyPersistedTheme, applyWheelByName, reapplyPersistedWheel) lives in
  // $lib/player/stickyVisuals (SPLIT-P5b). The markup-facing $state
  // (themeCssVars, themeSpeakerLabelStyle, activeWheelSpec, ...) stays HERE —
  // the module reads/writes it through the ctx accessors below, and the
  // destructure keeps every call site (tag handlers, HUD sandbox rollback,
  // session restore) byte-identical.
  const stickyVisuals = createStickyVisuals({
    getEngine: () => engine,
    getStoryPath: () => story?.path ?? null,
    getMediaServiceInstance: () => mediaService,
    getStoryThemes: () => storyThemes,
    getStoryWheels: () => storyWheels,
    getActiveThemeName: () => activeThemeName,
    setActiveThemeName: (v) => { activeThemeName = v; },
    setThemeCssVars: (v) => { themeCssVars = v; },
    setThemeSpeakerLabelStyle: (v) => { themeSpeakerLabelStyle = v; },
    getActiveWheelName: () => activeWheelName,
    setActiveWheelName: (v) => { activeWheelName = v; },
    setActiveWheelSpec: (v) => { activeWheelSpec = v; },
  });
  const { applyThemeByName, reapplyPersistedTheme, applyWheelByName, reapplyPersistedWheel } =
    stickyVisuals;

  // === Dialogue wheel assembly + dispatch (P5b) ===

  /**
   * The wheel mounts when the user chose wheel input (or the author forced
   * # input: wheel_only), the scene allows it, and the turn is the player's.
   * Presentation blocking (streaming, hide-UI) is checked in the template,
   * exactly like the free-text input area.
   */
  const wheelVisible = $derived(
    ($userInputMethod === 'wheel' || inputWheelOnly) &&
      wheelEnabledForScene &&
      waitingForInput &&
      !inputDisabled &&
      dialogueSettings.type === 'conversation' &&
      !waitingForDialogueInput
  );

  /**
   * Dictation lifecycle, driven by the Settings toggle.
   * Enabling spawns the sidecar and warms the model so the first hold
   * is instant; disabling kills it, which is also what closes the microphone-
   * owning process. Re-runs whenever the user flips the setting mid-session.
   */
  $effect(() => {
    if (!$voiceInputEnabled) {
      void disposeDictation();
      return;
    }
    void initDictation();
    const detachSurfaces = attachDictationSurfaces();
    return () => {
      detachSurfaces();
      void disposeDictation();
    };
  });

  /**
   * Where a finished transcript goes.
   *
   * `canSubmit` mirrors submitInput()'s own precondition exactly — it early-
   * returns when `waitingForInput` is false, so a transcript spoken a beat too
   * early would vanish. The sink fills the box regardless and only sends when
   * the turn is genuinely open.
   */
  $effect(() =>
    pushDictationSink({
      getText: () => inputText,
      setText: (text) => {
        inputText = text;
      },
      canSubmit: () => waitingForInput && !inputDisabled,
      submit: (text) => {
        void submitInput(text, 'voice');
      },
    })
  );

  /**
   * Send a transcript that finished while the story had the turn.
   *
   * Finalizing takes a beat, and the story frequently takes its turn back
   * while the player is still speaking — so "the turn was closed when the
   * words arrived" is the normal case, not a rare one. Without this the line
   * just sat in the box looking sent.
   */
  $effect(() => {
    if (waitingForInput && !inputDisabled) flushPendingDictation();
  });

  /**
   * Holding the microphone counts as activity.
   *
   * The idle timers watch for typing; a player who is speaking touches no
   * keys, so without this a long sentence reads as "gone quiet" and can fire
   * an idle nudge that takes the turn away mid-dictation.
   */
  $effect(() => {
    // Reads $dictationPartial so this re-runs on every recognised word, not
    // just once when the hold starts — a long sentence must keep the timers
    // alive all the way through.
    void $dictationPartial;
    if ($dictationActive) timerManager?.resetIdleTimers();
  });

  /** Per-beat overrides merged over the sticky preset, then assembled with
   *  live Ink choices (pinned via # wheel_slot:) and usable HUD actions.
   *  Choices obey the same # show_choices: permission gate as the buttons —
   *  under `after_max` the wheel carries dialogue fills only until the
   *  exchange count unlocks the decision slices. */
  const wheelAssembly = $derived.by(() => {
    if (!wheelVisible) return null;
    const permitChoices = choiceSegmentsPermitted(
      dialogueSettings.showChoices,
      isPastMaxExchanges,
      isPureChoiceScene
    );
    const { spec } = mergeWheelOverrides(activeWheelSpec, currentWheelOverrides);
    const assembled = assembleWheelSegments(
      spec,
      (permitChoices ? choices : [])
        .filter((c) => c.text.trim())
        .map((c) => ({ index: c.index, text: c.text, tags: c.tags })),
      // Off / out-of-uses buttons stay out of the wheel (as before); a
      // COOLING one stays, dimmed — `hudCoolingIds` is a string, so the
      // assembly only recomputes when a button starts or stops cooling, not
      // on every cooldown tick.
      hudActions
        .filter((a) => a.enabled && (a.usesRemaining === null || a.usesRemaining > 0))
        .map((a) => ({ id: a.id, label: a.label, unavailable: hudCoolingIds.includes(`|${a.id}|`) }))
    );
    return { spec, assembled };
  });

  // === LLM fill (P5c): realize hints, invent say-lines, place choices ===
  // Slot 1, cachePrompt: false (slot contract). Fired when the wheel needs
  // fill and keyed on the exact assembly it was computed for — a stale
  // result simply never applies (the key no longer matches). One attempt per
  // key: failures fall back to concrete-segments-only, never retry-loop.
  let wheelFill = $state<{ key: string; result: WheelFillResult } | null>(null);
  let wheelFillInFlight = $state(false);

  const wheelFillKey = $derived.by(() => {
    if (!wheelAssembly || wheelAssembly.spec.static) return null;
    const a = wheelAssembly.assembled;
    const needsFill =
      a.fillPositions.length > 0 || a.segments.some((s) => s.pendingFill || s.autoPlaced);
    if (!needsFill) return null;
    return JSON.stringify({
      knot: currentKnot,
      exchange: exchangeCount,
      wheel: activeWheelName,
      segments: a.segments.map((s) => [s.position, s.kind, s.source, s.text, s.choiceIndex ?? -1]),
      fill: a.fillPositions,
    });
  });

  // runWheelFill lives in $lib/player/wheelFill (SPLIT-P5b). The reactive
  // pieces stay HERE: wheelFillKey computes above, the trigger $effect below
  // is unchanged, and wheelFill/wheelFillInFlight (feeding wheelDisplay)
  // are written back through the ctx setters.
  const { runWheelFill, cancelWheelFill } = createWheelFill({
    getWheelAssembly: () => wheelAssembly,
    getDialogueBeat: () => dialogueBeat,
    getCurrentTags: () => currentTags,
    getScoringConfig: () => scoringConfig,
    getConversationHistory: () => conversationHistory,
    getIsMultiPartyScene: () => isMultiPartyScene,
    getDisplayNameForSlot: (slotName) => getDisplayNameForSlot(slotName),
    // The wheel writes the PLAYER's lines — speak in the active identity
    // (story _player_* VARs > settings sheet; grants don't apply to self).
    getPlayerVoiceIdentity: () => playerIdentity.voiceIdentity(),
    setWheelFill: (v) => { wheelFill = v; },
    setWheelFillInFlight: (v) => { wheelFillInFlight = v; },
  });

  $effect(() => {
    const key = wheelFillKey;
    if (!key || wheelFillInFlight || wheelFill?.key === key) return;
    // The character's voice comes first. A fill launched while the reply is
    // still generating shares the GPU with the line the player is actually
    // waiting to hear — and the wheel is not usable until that line lands
    // anyway. Both flags are reactive, so the fill starts the moment the
    // dialogue stream finishes, while the typewriter is still revealing it.
    if (llmGenerationInFlight || isStreaming) return;
    void runWheelFill(key);
  });

  /** What actually renders: the assembly, with the LLM fill overlaid once
   *  its key matches the CURRENT assembly (stale fills never apply). While
   *  the fill is pending, every declared fill slot renders as an
   *  unselectable "generating…" placeholder so the pie geometry never jumps
   *  when the lines land (they populate in place; unused slots drop in one
   *  settle). */
  const wheelDisplay = $derived.by(() => {
    if (!wheelAssembly) return null;
    if (wheelFillKey && wheelFill?.key === wheelFillKey) {
      return applyWheelFill(wheelAssembly.assembled, wheelFill.result);
    }
    if (wheelFillKey) {
      return withFillPlaceholders(wheelAssembly.assembled);
    }
    return wheelAssembly.assembled;
  });

  const wheelArcs = $derived(
    wheelDisplay ? segmentGeometry(wheelDisplay.segments.map((s) => s.position)) : []
  );

  // Surface assembly warnings (position conflicts, dropped content) to the
  // Transparency Pane once per distinct warning set — assembly itself is a
  // pure $derived and must stay side-effect free.
  let lastWheelWarningsKey = '';
  $effect(() => {
    const warnings = wheelAssembly?.assembled.warnings ?? [];
    const key = warnings.join(' — ');
    if (warnings.length > 0 && key !== lastWheelWarningsKey) {
      lastWheelWarningsKey = key;
      for (const warning of warnings) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'wheel',
          message: `Wheel assembly: ${warning}`,
          details: { wheel: activeWheelName },
        });
      }
    }
  });

  /**
   * ONE dispatch for every wheel input source (mouse/keys/gamepad/touch):
   * say lines ride the free-text submit pipeline, choice segments fire the
   * Ink choice, HUD segments reuse the HudActionBar activation path.
   */
  function onWheelSelect(segment: WheelSegment): void {
    if (segment.pendingFill) return;
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'wheel',
      message: `Wheel selection (${segment.kind}, ${segment.position}): ${segment.text}`,
      details: { kind: segment.kind, position: segment.position, source: segment.source },
    });
    if (segment.kind === 'choice' && segment.choiceIndex !== undefined) {
      if (choices.length === 0 || flowState === 'ADVANCING') return;
      selectChoice(segment.choiceIndex);
    } else if (segment.kind === 'hud' && segment.hudActionId) {
      void activateHud(segment.hudActionId, 'wheel');
    } else {
      void submitInput(segment.text, 'wheel');
    }
  }

  // Touch long-press-drag: the P4 gesture layer supplies the
  // callbacks below; the wheel appears under the finger, dragging past the
  // dead zone aims, release confirms. The long-press candidate only ARMS
  // while onLongPressDragStart is supplied (wheelVisible), so native
  // long-press behavior returns whenever the wheel is ineligible.
  // Clamp, dead zone and the two aim gates all live in wheel.ts
  // (beginWheelDrag / wheelDragHighlight) so this flow has ONE implementation —
  // /wheel-tester drives the same helpers, which is what makes it a faithful
  // harness rather than a lookalike.
  function handleWheelDragStart(p: GesturePoint): void {
    // Long-presses that begin on the text box keep native text selection.
    if (playerEl) {
      const el = (() => {
        const rect = playerEl.getBoundingClientRect();
        return document.elementFromPoint(rect.left + p.x, rect.top + p.y);
      })();
      if (el && el.closest('.text-box')) return;
    }
    const rect = playerEl?.getBoundingClientRect();
    wheelDrag = beginWheelDrag(p, wheelSizePx, {
      width: rect?.width ?? 0,
      height: rect?.height ?? 0,
    });
    wheelTouchAnchor = wheelDrag.anchor;
    wheelTouchHighlight = null;
  }

  function handleWheelDragMove(p: GesturePoint): void {
    if (!wheelDrag) return;
    const next = wheelDragHighlight(wheelDrag, p, wheelArcs);
    // Detent tick on every change, same as the wheel's own press-drag.
    if (next !== wheelTouchHighlight) hapticTick();
    wheelTouchHighlight = next;
  }

  function handleWheelDragEnd(p: GesturePoint | null): void {
    const highlight = wheelTouchHighlight;
    const hadAnchor = wheelTouchAnchor !== null;
    wheelTouchAnchor = null;
    wheelDrag = null;
    wheelTouchHighlight = null;
    // Release inside the dead zone (or a cancel) dismisses without selecting.
    if (!hadAnchor || p === null || !highlight) return;
    const segment = wheelDisplay?.segments.find((s) => s.position === highlight);
    if (segment) onWheelSelect(segment);
  }

  // === Screen effects (Agentic Ink 1.1: ~ screen_shake / ~ screen_flash) ===
  // triggerScreenShake / triggerScreenFlash live in $lib/player/screenEffects
  // (SPLIT-P8c). The markup-facing screenFlash $state stays here; the module
  // owns the effect timeouts (cleared via screenEffects.destroy() below).
  let screenFlash = $state<{ color: string; durationMs: number; key: number } | null>(null);

  const screenEffects = createScreenEffects({
    getScreenFlash: () => screenFlash,
    setScreenFlash: (v) => { screenFlash = v; },
  });
  const { triggerScreenShake, triggerScreenFlash } = screenEffects;

  /** Floating HUD toast (action result, or a refused wheel press); gone after 3 s. */
  function pushHudToast(text: string, actionId: string): void {
    const toastId = ++hudToastCounter;
    hudToasts.push({ id: toastId, text, actionId });
    setTimeout(() => {
      hudToasts = hudToasts.filter(t => t.id !== toastId);
    }, 3000);
  }

  /**
   * Execute a HUD action: save state → jump to action knot → collect output →
   * restore state → apply variable changes → show result
   */
  async function executeHudAction(actionId: string): Promise<void> {
    // The RUNNER only. Whether a press is allowed (enabled / uses left /
    // cooldown / busy) is decided once, in `activateHud` — every input path
    // goes through it, so nothing else may call this directly.
    if (hudActionInFlight || !engine) return;

    const action = hudActions.find(a => a.id === actionId);
    if (!action) return;

    hudActionInFlight = true;
    pendingHudRoute = null;

    // HUD buttons can fire any time — they are never predicted, and firing
    // one invalidates whatever the framework was speculating.
    invalidateSpeculation(`HUD action "${actionId}"`);

    // DIRECT form (`id, Label, -> knot`): no sandbox, no action knot — the
    // button just jumps the real story to the target, which then runs through
    // the normal pipeline (same as the post-hud_route path below).
    if (action.direct) {
      try {
        if (action.usesRemaining !== null) {
          action.usesRemaining--;
        }
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'hud',
          severity: 'safe',
          source: 'story_player',
          message: `HUD action fired: ${action.label} (${actionId}) → ${action.targetKnot} (direct route)`,
          details: { targetKnot: action.targetKnot, direct: true, usesRemaining: action.usesRemaining },
        });
        engine.jumpToKnot(action.targetKnot);
        flowState = 'ADVANCING';
        hudActionInFlight = false; // release before the pipeline runs
        await advanceAndCollect();
      } catch (routeError) {
        flowState = 'IDLE';
        console.warn(`[HUD] Invalid direct route target for action ${actionId}: ${action.targetKnot}`, routeError);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'hud',
          severity: 'warning',
          source: 'story_player',
          message: `HUD direct route failed: ${action.label} (${actionId}) → ${action.targetKnot}`,
          details: { route: action.targetKnot, error: String(routeError) },
        });
      } finally {
        hudActionInFlight = false;
        pendingHudRoute = null;
      }
      return;
    }

    try {
      const outputMode = currentTags.hud_output as string | undefined;

      // 1. Save current state
      const savedState = engine.getState()!;
      const varsBefore = engine.getStoryVariables();

      // 2. Jump to action knot
      openHudSandbox();
      engine.jumpToKnot(action.targetKnot);

      // 3. Collect action output (mini advance loop)
      const actionTexts: string[] = [];
      while (engine.canContinue() || engine.isPausedOnAsync()) {
        const content = await engine.continueAsync();
        const trimmed = content.text.trim();
        if (trimmed && trimmed !== '...') {
          actionTexts.push(trimmed);
        }
        // Process sfx tags from action knot
        processSfxTag(content.tags.sfx);
      }

      // 4. Capture variable changes
      const varsAfter = engine.getStoryVariables();
      const routeRequest = pendingHudRoute;
      const changedVars: Record<string, string | number | boolean> = {};
      for (const [key, val] of Object.entries(varsAfter)) {
        if (varsBefore[key] !== val) {
          changedVars[key] = val;
        }
      }

      // 5. Restore original state
      engine.loadState(savedState);
      // Theme + wheel are engine-state-backed (_agentic_theme/_agentic_wheel)
      // — realign the visual state with the restored snapshot (no-op unless
      // the sandbox drifted).
      reapplyPersistedTheme();
      reapplyPersistedWheel();

      // 6. Apply variable changes back
      for (const [key, val] of Object.entries(changedVars)) {
        engine.setVariable(key, val);
      }
      // A walk waiting on this resumes in a microtask: after the route below
      // has moved the engine, never between the restore and the jump.
      closeHudSandbox();

      // 7. Display action output
      const outputText = actionTexts.join(' ');
      if (outputText) {
        console.log(`[HUD] Output mode: "${outputMode}", currentTags keys:`, Object.keys(currentTags));
        if (outputMode === 'inline') {
          // Inline mode: append to displayed text
          currentText = currentText ? `${currentText}\n${outputText}` : outputText;
          displayedText = currentText;
        } else {
          // Toast mode (default): show floating toast
          pushHudToast(outputText, actionId);
        }
      }

      // 8. Decrement uses
      if (action.usesRemaining !== null) {
        action.usesRemaining--;
      }

      // 9. Route the real story after applying state changes and presenting feedback.
      if (routeRequest) {
        try {
          engine.jumpToKnot(routeRequest);
          flowState = 'ADVANCING';
          await advanceAndCollect();
        } catch (routeError) {
          flowState = 'IDLE';
          console.warn(`[HUD] Invalid route target from action ${actionId}: ${routeRequest}`, routeError);
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'hud',
            severity: 'safe',
            source: 'story_player',
            message: `HUD route failed: ${action.label} (${actionId}) → ${routeRequest}`,
            details: { route: routeRequest, error: String(routeError) },
          });
        }
      }

      // 10. Log to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `HUD action fired: ${action.label} (${actionId})`,
        details: {
          targetKnot: action.targetKnot,
          output: outputText,
          changedVars,
          route: routeRequest,
          usesRemaining: action.usesRemaining,
        },
      });
    } catch (e) {
      console.error(`[HUD] Error executing action ${actionId}:`, e);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `HUD action error: ${action.label} (${actionId}): ${e}`,
        details: { error: String(e) },
      });
    } finally {
      closeHudSandbox();
      hudActionInFlight = false;
      pendingHudRoute = null;
    }
  }

  // === SCORING SYSTEM ===
  // parseScoringConfig / buildScoringPrompt / evaluateScore live in
  // $lib/player/scoring (SPLIT-P4); the applying shell (applyScoringResult /
  // evaluateAndApplyScoring) lives there too as createScoringShell
  // (SPLIT-P8b).
  const scoringShell = createScoringShell({
    getEngine: () => engine,
    processStatTag: (tagValue) => processStatTag(tagValue),
    getScoringAppliedForBeat: () => scoringAppliedForBeat,
    setScoringAppliedForBeat: (v) => { scoringAppliedForBeat = v; },
    getDialogueBeat: () => dialogueBeat,
    getCurrentTags: () => currentTags,
    setFlowState: (s) => { flowState = s; },
    getIsMultiPartyScene: () => isMultiPartyScene,
    getDisplayNameForSlot: (slot) => getDisplayNameForSlot(slot),
  });
  const { evaluateAndApplyScoring } = scoringShell;

  // bindSlotFunctions lives in $lib/player/statTags (SPLIT-P8a).

  // The character roster (getCharacterForSpeaker, getDisplayNameForSlot,
  // getCharacterPromptForSpeaker, getCharacterStoreId, resolveSlotSpeakerName,
  // memory scope/cutoff/witness helpers) lives in $lib/player/characterRoster
  // (SPLIT-P8e). The characterSlots $state stays here as the live proxy.
  const roster = createCharacterRoster({
    getCharacterSlots: () => characterSlots,
    getCharacter: () => character,
    getEngine: () => engine,
    getCurrentTags: () => currentTags,
    getStoryId: () => storyId,
    getSessionExchangeTimestamps: () => sessionExchangeTimestamps,
    getMemorySessionStartTime: () => memorySessionStartTime,
    getParticipatingCharacters: () => participatingCharacters,
  });
  const {
    getCharacterForSpeaker,
    getDisplayNameForSlot,
    getCharacterPromptForSpeaker,
    getCharacterStoreId,
    resolveSlotSpeakerName,
    getMemorySearchCutoff,
    effectiveMemoryScope,
    memoryWriteEnabled,
    resolveToCharacterDisplayName,
    computeWitnesses,
  } = roster;

  // "A line was shown" — the one place a spoken line becomes a record: the
  // Recent Exchanges entry and the .mv2 frame are made together
  // ($lib/player/shownLines, the only importer of storeDialogue). Callers
  // decide WHEN a line counts as shown; a scene stamp taken while the line's
  // own tags are live decides the write gate and the witnesses.
  const shownLines = createShownLines({
    getMemorySessionId: () => memorySessionId,
    memoryWriteEnabled: () => memoryWriteEnabled(),
    listWitnesses: (speaker) => roster.listWitnesses(speaker),
    markParticipants: (witnesses) => roster.markParticipants(witnesses),
    getAddressableSlots: () => addressableSlots,
    resolveToCharacterDisplayName: (slotOrId) => resolveToCharacterDisplayName(slotOrId),
    pushConversationHistory: (entry) => pushConversationHistory(entry),
  });
  // The scene each collected beat belongs to, stamped when the walk reads its
  // tags. Generation happens later — after the walk has moved on, sometimes
  // into another knot — so the live tags at write time are the wrong scene's.
  // Keyed by the info object: a beat restored from a save has no stamp and
  // falls back to the scene current when it plays (it resumes in its own knot).
  const beatSceneStamps = new WeakMap<LLMGenerationInfo, SceneStamp>();
  // Authored prose lines waiting to be shown, with the scene each was read
  // in (speaker + stamp) — a quoted line is committed as that speaker's line
  // once it has been shown. Parallel to pendingProseLines.
  //   ProseLineScene  the walk read a quoted line with a speaker
  //   null            the walk read it and nobody said it (narration, or a
  //                   quoted line in a scene without a speaker) — never recorded
  //   undefined       no scene on record (the line was restored from a save)
  interface ProseLineScene { speaker: string; stamp: SceneStamp }
  type ProseScene = ProseLineScene | null | undefined;
  let pendingProseScenes: ProseScene[] = [];

  /** Who would be saying an authored line read right now: the scene's
   *  `# speaker:`, unless that is the narrator. */
  function proseSpeakerNow(): string | undefined {
    const speaker = currentTags.speaker;
    return speaker && speaker.trim().toLowerCase() !== "narrator" ? speaker : undefined;
  }

  /**
   * The scene of an authored prose line, captured as the walk reads it —
   * only for a QUOTED line with a speaker (text in "quotes" is said by the
   * scene's speaker). Narration, and a quoted line nobody is speaking, are
   * never recorded: null — decided HERE, in the line's own scene, so a block
   * shown after the walk reached a knot with a speaker is not handed to them.
   */
  function proseSceneNow(line: string): ProseLineScene | null {
    if (spokenProseText(line) === null) return null;
    const speaker = proseSpeakerNow();
    if (!speaker) return null;
    return { speaker, stamp: shownLines.stampScene(speaker) };
  }

  /**
   * An authored line has been shown in full. If it is quoted, the speaker
   * said it: record it exactly like a generated line (Recent Exchanges +
   * memory), word for word, without the quote marks. `scene` is where the
   * line was read (null = nobody said it). A line restored from a save has
   * no scene on record (undefined) and takes the one current now — queued
   * prose never outlives its knot.
   */
  function commitQuotedProse(line: string, scene: ProseScene): void {
    if (scene === null) return;
    const spoken = spokenProseText(line);
    if (spoken === null) return;
    const speaker = scene ? scene.speaker : proseSpeakerNow();
    if (!speaker) return;
    shownLines.commitCharacterLine({ speaker, text: spoken, stamp: scene?.stamp });
  }

  // resolveAllowedFolders (# media_from scope classification) and
  // rebuildMediaLibrary (SPLIT-P8e — mediaService initialization) live in
  // $lib/player/mediaController (SPLIT-P6a), wired below.

  // The prompt-section builders (getStandingDirection, buildStatLadderLines,
  // buildStatsSection) + logPromptDiagnostics live in
  // $lib/player/promptSections (SPLIT-P8e). The section stability gradient is
  // pinned by the promptCachePrefixPattern canary.
  const promptSections = createPromptSections({
    getCharacterSlots: () => characterSlots,
    getEngine: () => engine,
    getCurrentTags: () => currentTags,
  });
  const { getStandingDirection, buildStatsSection } = promptSections;

  /**
   * Resolve the active outfit's beat_hint for a speaker, if any.
   * Per-index hint overrides the outfit-level default.
   */
  function getActiveOutfitBeatHint(speaker: string | undefined): string | null {
    if (!speaker || !engine) return null;

    // While a # outfit_transition knot PLAYS, the transition's beat_hint
    // redirects the transitioning slot's delivery ("you are being struck by a
    // mace — react") — the index has already auto-advanced, so the destination
    // state's hint would otherwise apply too early. Slot-keyed: other
    // characters in the scene keep their own hints. Cleared on knot change.
    if (activeTransitionHint && activeTransitionHint.slot === speaker) {
      return activeTransitionHint.hint;
    }

    const slot = characterSlots.slots[speaker];
    if (!slot?.definition) return null;

    const outfitId = engine.getVariable(`${speaker}_outfit`);
    if (typeof outfitId !== "string" || outfitId.length === 0) return null;

    const item = findOutfitItem(slot.definition.definition.outfit, outfitId);
    if (!item) return null;

    const index = Number(engine.getVariable(`${speaker}_outfit_index`) ?? 1);
    return resolveOutfitBeatHint(item, index) ?? null;
  }

  // logPromptDiagnostics lives in $lib/player/promptSections (SPLIT-P8e).

  // formatCompactedMemories / formatRawMomentsForGreeting live in
  // $lib/storyPlayerHelpers (SPLIT-P1 extraction).

  // compactAndFormat + the full retrieval pipeline live in
  // $lib/player/memoryRecall (SPLIT-P4).

  // The Memory Recall v3 pipeline — retrieveFirstSeenMemories,
  // performMemorySearch, fetchAuthoredRecall, retrievePreviousMemories
  // (+Inner/Chronological), compaction + its cache — lives in
  // $lib/player/memoryRecall (SPLIT-P4). applyTagEffects queues authored
  // recalls via memoryRecall.queueAuthoredRecall; prompt assembly consumes
  // the Director's-recall lane via memoryRecall.consumeDirectorsRecall.
  // The memory scope/cutoff/witness helpers (getMemorySearchCutoff,
  // effectiveMemoryScope, memoryWriteEnabled, resolveToCharacterDisplayName,
  // resolveKnownCharacterId, computeWitnesses) live in
  // $lib/player/characterRoster (SPLIT-P8e — wired above).

  // initClipSearch lives in $lib/player/frameworkBootstrap (SPLIT-P3).

  /**
   * Initialize character slots from story definition
   */
  async function initializeCharacterSlots(
    slotDefs: CharacterSlotDefinition[],
    storyPath: string,
    /** Resume: the snapshot's slot→character map. When present it REPLACES
     *  the launcher mapping entirely — a save binds its characters. */
    overrideBySlot?: Record<string, string>
  ): Promise<void> {
    const slots: Record<string, CharacterSlot> = {};
    const selectedBySlot = new Map<string, string>();

    if (overrideBySlot && Object.keys(overrideBySlot).length > 0) {
      for (const [slotName, charId] of Object.entries(overrideBySlot)) {
        if (charId) selectedBySlot.set(slotName, charId);
      }
    } else {
      selectedCharacterIds.forEach((selectedId, index) => {
        // Empty entry = no override for this slot (use story default/inline)
        if (!selectedId) return;
        const slotDef = slotDefs[index];
        if (slotDef) {
          selectedBySlot.set(slotDef.name, selectedId);
        }
      });
    }

    // Make the CHARACTERS-block cast real on disk BEFORE resolving: a slot
    // with no default: and its own personality/description becomes a
    // story-owned folder (stories/{story}/characters/{slot}/), so ONE path —
    // resolver, memory store, state file, prompt builder, media — serves
    // every character. Failure is
    // logged, not fatal: the story still loads with whatever resolves.
    const materialize = async (defs: CharacterSlotDefinition[]) => {
      const inline = slotsToMaterialize(defs);
      if (inline.length === 0) return;
      try {
        await ensureStoryCast(storyId, inline);
      } catch (e) {
        console.warn("[CharacterSlots] ensureStoryCast failed:", e);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'system',
          severity: 'warning',
          source: 'character_slots',
          message: `Could not generate the story cast from the CHARACTERS block: ${e}`,
          details: { slots: inline.map((s) => s.slot) },
        });
      }
    };
    await materialize(slotDefs);

    for (const def of slotDefs) {
      // Launcher assignment wins, then the story default, then the slot's
      // own generated story-cast character.
      const selectedOverride = selectedBySlot.get(def.name);
      const hasOwnCharacter = Boolean(def.personality || def.description);
      const charId = selectedOverride ?? def.default ?? (hasOwnCharacter ? def.name : undefined);
      if (!charId) {
        console.warn(`[CharacterSlots] Slot "${def.name}" has no default character and no inline personality`);
        continue;
      }

      // Load from disk — library copy wins, then this story's own
      // characters/ cast (which now includes the generated slot folders).
      let charDef: Character | null = null;
      let loadedId = charId;
      try {
        charDef = await getCharacter(charId, storyId);
        console.log(
          selectedOverride
            ? `[CharacterSlots] Assigned selected character for slot "${def.name}": ${charId}`
            : `[CharacterSlots] Loaded character for slot "${def.name}": ${charId}`
        );
      } catch {
        // A default:/override that is missing on this machine falls back to
        // the slot's own story-cast character when the block defines one
        // (before: a dead slot with no definition).
        if (hasOwnCharacter && charId !== def.name) {
          await materialize([{ ...def, default: undefined }]);
          try {
            charDef = await getCharacter(def.name, storyId);
            loadedId = def.name;
            console.log(`[CharacterSlots] No character "${charId}" for slot "${def.name}" — using the slot's own story-cast character`);
          } catch {
            /* reported below */
          }
        }
        if (!charDef) {
          console.warn(`[CharacterSlots] No character "${charId}" for slot "${def.name}" — slot has no definition`);
        }
      }

      // Initialize slot
      slots[def.name] = {
        slotName: def.name,
        characterId: loadedId,
        definition: charDef,
        stats: { ...DEFAULT_SLOT_STATS },
      };

      // Loaded from a folder: hydrate its persisted stats.
      if (charDef) {
        const charId = loadedId;
        try {
          const charState = await getCharacterState(charId, storyId);
          if (charState.relationship) {
            slots[def.name].stats.standing = charState.relationship.standing ?? 0;
            slots[def.name].stats.willing = charState.relationship.willing ?? 0;
            slots[def.name].stats.familiar = charState.interaction_count ?? 0;
          }
          // Hydrate custom stats (drunkenness, suspicion, ...) persisted as
          // integer strings in facts by update_character_stat. String facts
          // (e.g. knows_name=Sam) don't match the integer filter and are
          // left to the memory system.
          const RESERVED_STATS = new Set(["standing", "willing", "familiar"]);
          for (const [factKey, factValue] of Object.entries(charState.facts ?? {})) {
            if (RESERVED_STATS.has(factKey)) continue;
            if (/^-?\d+$/.test(String(factValue).trim())) {
              slots[def.name].stats[factKey] = parseInt(String(factValue), 10);
            }
          }
          console.log(`[CharacterSlots] Loaded persisted stats for ${charId}:`, slots[def.name].stats);
        } catch {
          console.log(`[CharacterSlots] No persisted state for ${charId}, using defaults`);
        }
      }
    }

    characterSlots = { slots };
    console.log(`[CharacterSlots] Initialized ${Object.keys(slots).length} slots:`, Object.keys(slots));

    // Fresh story load — clear the previous session's stat read/write activity.
    resetStatActivity();

    // Update game state store for UI display
    const storeSlots: StoreSlotsState = {
      slots: Object.fromEntries(
        Object.entries(slots).map(([name, slot]) => [
          name,
          {
            slotName: slot.slotName,
            characterId: slot.characterId,
            stats: slot.stats,
          },
        ])
      ),
    };
    updateCharacterSlots(storeSlots);
  }

  /**
   * Size the dialogue slot pool and give each character a dedicated
   * llama-server slot, then prefill every slot with its character's system
   * prompt. Story-load only — ensureDialogueSlots may relaunch llama-server
   * (a full model reload), which is never acceptable mid-game.
   *
   * Characters beyond the pool share the LAST slot; dialogueSlots.noteUse()
   * logs the resulting cache swaps so the cost is visible.
   */
  async function setupDialogueSlots(): Promise<void> {
    const slotNames = Object.keys(characterSlots.slots);
    if (slotNames.length === 0) return;

    // ensureDialogueSlots may stop the engine to relaunch it with more slots.
    // The previous story's memory finalize (outcome + END summary) is still
    // generating on that engine if the player came straight from it, so let
    // it land first: a relaunch would cut the summary off.
    const finalizeWaitMs = await awaitMemoryFinalize();
    if (finalizeWaitMs > 250) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'memory',
        severity: 'safe',
        source: 'memory_finalize',
        message: `Waited ${Math.round(finalizeWaitMs)}ms for the previous session's memories to finish saving`,
        details: { waitedMs: Math.round(finalizeWaitMs), before: 'dialogue_slots' },
      });
    }

    try {
      dialogueSlots.plan = await ensureDialogueSlots(slotNames.length);
    } catch (e) {
      // No model loaded / no text model configured — fall back to everyone
      // sharing the base dialogue slot (pre-feature behavior).
      if (isModelLoadCancelled(e)) throw e;
      console.warn("[DialogueSlots] ensureDialogueSlots failed:", e);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'warning',
        source: 'dialogue_slots',
        message: `Slot plan unavailable, all characters share slot ${DIALOGUE_SLOT_BASE}: ${e}`,
        details: { error: String(e) },
      });
      return;
    }

    const { dedicated, overflow, lastSlot, map } = dialogueSlots.assignFromPlan(slotNames);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: overflow.length > 0 ? 'info' : 'safe',
      source: 'dialogue_slots',
      message:
        `Slot plan: ${dedicated.length} dedicated slot(s)` +
        (overflow.length > 0
          ? `; ${overflow.join(", ")} share slot ${lastSlot} (cache may thrash — raise Characters Ready at Once in Settings → Data → AI Models → Advanced)`
          : "") +
        (dialogueSlots.plan.relaunched ? " (server relaunched)" : ""),
      details: { map, plan: { ...dialogueSlots.plan } },
    });

    // Prefill each dedicated slot with its character's system prompt so the
    // first real generation skips the system-prompt prefill. Distinct slots
    // run concurrently under continuous batching. Shared-slot overflow
    // characters are skipped — warming them would just thrash the last slot.
    //
    // NOT awaited: the story starts while the slots warm. A character's first
    // line then waits behind that character's own warm inside llama-server (a
    // request pinned to a busy slot is queued, and reuses the prefix the warm
    // cached: measured 2026-12-01, 6,832 of 6,842 prompt tokens came from
    // cache for a reply sent 150 ms into a 9.5 s warm). The total wait for
    // that first line is what it was; the title card, opening prose and
    // first choices no longer wait for it.
    const warmStartedMs = performance.now();
    slotWarm = Promise.all(
      dedicated.map(async (slotName) => {
        try {
          const characterPrompt = await getCharacterPromptForSpeaker(slotName);
          if (!characterPrompt) return;
          await warmDialogueSlot(dialogueSlots.slotFor(slotName), characterPrompt);
          dialogueSlots.markOccupant(dialogueSlots.slotFor(slotName), slotName);
        } catch (e) {
          console.warn(`[DialogueSlots] Warm-up failed for ${slotName}:`, e);
        }
      })
    ).then(() => {
      const warmMs = performance.now() - warmStartedMs;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'dialogue_slots',
        message: `Characters ready: ${dedicated.length} slot(s) warmed in ${(warmMs / 1000).toFixed(1)} s`,
        details: { slots: dedicated, warmMs: Math.round(warmMs) },
      });
    });
  }

  /** Settles when every character slot's system-prompt prefill has finished
   *  (it never rejects). Resolved from the start for a story with no cast. */
  let slotWarm: Promise<void> = Promise.resolve();

  onMount(async () => {
    // Register QTE keyboard listener (document level, gated on isActive)
    document.addEventListener('keydown', handleQteKeydown, { capture: true });

    // The story player is a root of the app's ONE controller navigator:
    // every focusable in
    // the player — choices, HUD buttons, Send / Continue ▸, the end screen —
    // is reachable by geometry with no per-surface wiring. Play behavior:
    // nothing is lit until a D-pad press (the first choice is the default
    // landing), A with nothing lit is tap-to-advance (the same filtered
    // handleClick path as a click), B clears the light, and a highlight
    // that vanishes (new choices) clears. Any open modal (selection list,
    // death screen, ≡ menu, save/load) takes the pad by the claim rules.
    detachPadRoot = registerPadRoot({
      el: () => playerEl,
      behavior: () => ({
        landOnLoss: false,
        onAcceptUnlit: () => handleClick(),
        backClears: true,
        // The stick is the word wheel's aim whenever the wheel can open.
        stick: !($userInputMethod === 'wheel' || inputWheelOnly),
        inert: $uiHidden || (qteManager?.isActive() ?? false),
      }),
      // While mounted the word wheel is a raw claim above this root and owns
      // the pad; the Settings / Model Manager panels are aria-modal dialogs,
      // so the navigator traps to them like any other popup.
    });
    // View / Share (the virtual VIEW button) toggles hide-UI — the pad's
    // Space. A host button: no surface or game receives it.
    // Like Space, it stands down while a popup is open or a QTE runs.
    detachViewToggle = bindGlobal({
      button: 'VIEW',
      onPress: toggleUiHidden,
      isEnabled: () => topmostModal() === null && !(qteManager?.isActive() ?? false),
    });

    // Load progress: the loading screen's lines, and one Transparency row
    // per load with where the time went. Measured from the Play press when
    // the launcher passed it.
    const load = createStoryLoadTracker({
      originMs: launchStartedAt,
      onChange: (steps) => { loadSteps = steps; },
    });
    load.begin('story');
    // The engine may still be launching (the launcher mounts the player
    // without waiting for it); everything down to the cast runs meanwhile.
    load.begin('engine');

    try {
      // Never inherit a hide from a previous session
      resetUiVisibility();

      // In-story engine recovery: the global EngineErrorDialog routes its
      // "Switch to selected model" through this while a story is mounted.
      registerEngineRecoveryHandler(engineRecoveryHandler);

      // Initialize game state store
      startSession(storyId, characterId ?? null);

      // Listen for character stat changes from backend
      unlistenStatChange = await listen<{
        character_id: string;
        stat_name: string;
        old_value: number;
        new_value: number;
        is_absolute: boolean;
      }>("character_stat_changed", (event) => {
        // Find the slot that matches this character and update its stats
        for (const [slotName, slot] of Object.entries(characterSlots.slots)) {
          if (slot.characterId === event.payload.character_id) {
            slot.stats[event.payload.stat_name] = event.payload.new_value;
            updateSlotStats(slotName, { ...slot.stats });
            console.log(`[CharacterSlots] Event received: ${slotName}.${event.payload.stat_name} = ${event.payload.new_value}`);
            break;
          }
        }
      });

      // Re-apply user timer settings when the settings dialog saves mid-story
      // (preset durations, appearance overrides, pause-on-blur). Without this
      // the managers keep the snapshot taken at story load.
      unlistenSettingsUpdate = await listen<import("$lib/bridge").Settings>(
        "settings://updated",
        (event) => {
          timerManager?.applySettings(event.payload.timer);
          hudPauseOnBlur = event.payload.timer?.pause_on_blur ?? false;
          applyUserTextBoxSettings(event.payload.ui);
          // Sheet edits apply on the next generation (identity lives in the
          // uncached user-message zone — no restart, no cache cost).
          playerSheet = event.payload.player ?? null;
          const wasEnabled = predictiveGenerationEnabled;
          predictiveGenerationEnabled = event.payload.llm?.predictive_generation ?? true;
          if (wasEnabled && !predictiveGenerationEnabled) {
            invalidateSpeculation('predictive generation disabled in settings');
          }
        }
      );

      // Load story
      story = await load.span('read_story', getStory(storyId));

      // Resume: fetch the snapshot EARLY — its character_selections drive
      // the slot binding below. A save BINDS its characters; the launcher
      // selection only applies to new games (state application happens
      // later, after every system is initialized).
      if (resumeSlot) {
        const snapshotJson = await loadSnapshot(storyId, resumeSlot);
        resumeSnapshot = JSON.parse(snapshotJson) as SaveSnapshot;

        // Save provenance: a save from a newer engine
        // (ink save format / Agentic Ink schema this build can't read) is
        // refused HERE, before any load attempt — nothing is bound, counted
        // or written, and the save file stays untouched. A save whose story
        // content changed still loads, with a yellow pane row naming both
        // versions. Saves without a `versions` block load as they always did.
        resumeCompatibility = assessSaveCompatibility(
          resumeSnapshot,
          currentVersionsFor(story, await readAppVersion()),
        );
        if (resumeCompatibility.kind === 'refuse') {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'system',
            severity: 'warning',
            source: 'save_system',
            message: `Refused to load ${resumeSlot}: ${resumeCompatibility.message}`,
            details: { slot: resumeSlot, versions: resumeSnapshot.versions ?? null },
          });
          throw new Error(resumeCompatibility.message);
        }
        if (resumeCompatibility.kind === 'story_changed') {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'system',
            severity: 'warning',
            source: 'save_system',
            message: `${resumeSlot}: ${resumeCompatibility.message}`,
            details: { slot: resumeSlot, ...resumeCompatibility.change },
          });
        }
      }

      // Load character if specified. On resume the SNAPSHOT's cast wins over
      // the launcher selection (a save binds its characters; slot stories
      // override per-slot below). Null when the save's story ran without a
      // character — the launcher's current pick must not leak in.
      const activeCharacterId = resumeSnapshot
        ? resumeSnapshot.primary_character_id
        : characterId;
      if (activeCharacterId) {
        load.begin('characters');
        character = await getCharacter(activeCharacterId, storyId);

        // Load and sync character state to store
        try {
          const charState = await getCharacterState(activeCharacterId, storyId);
          updateCharacterState(charState);
        } catch (e) {
          console.warn("Could not load character state:", e);
        }
      }

      // Media library init and CLIP search init are deferred until character
      // slots are ready (see below), so speaker-aware searches can include
      // character folders.

      // Initialize Ink engine
      engine = new InkEngine();
      // Crash breadcrumb: the compiler runs in this webview, synchronously.
      // If it takes the app down, the next launch names this story
      // (src-tauri/src/fs/breadcrumb.rs).
      const compileCrumb = await crashBreadcrumbBegin("story_compile", story.path).catch(() => 0);
      let success: boolean;
      try {
        // A multi-file story: Rust resolved and read the INCLUDEd files in
        // get_story (and logged each read); the engine merges them.
        const compiling = engine;
        const source = story;
        success = await load.span('compile', () =>
          compiling.loadFromSource(source.ink_content, undefined, {
            files: source.includes ?? [],
            problems: source.include_problems ?? [],
          })
        );
      } finally {
        if (compileCrumb) void crashBreadcrumbEnd(compileCrumb).catch(() => {});
      }

      if (!success) {
        const errors = engine.getCompileErrors();
        throw new Error(`Failed to compile story: ${errors.join(", ")}`);
      }

      // Surface preprocessor/compile warnings (e.g. a redundant manual
      // framework EXTERNAL that was dedup-accepted) — same warn-and-play
      // channel as lint findings.
      for (const warning of engine.getCompileWarnings()) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'ink-preprocessor',
          message: warning,
          details: null,
        });
      }

      // Surface lint findings (warn-and-play: never blocks). Each finding goes
      // to the Transparency Pane; one aggregate toast points there.
      const lintFindings = engine.getLintFindings();
      for (const finding of lintFindings) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'ink-lint',
          message: `${finding.file ? `'${finding.file}' ` : ''}line ${finding.line}: ${finding.message}`,
          details: { rule: finding.rule, tag: finding.tag ?? null, file: finding.file ?? null, lint_severity: finding.severity }
        });
      }
      if (lintFindings.length > 0) {
        const toastId = ++hudToastCounter;
        hudToasts.push({
          id: toastId,
          text: `Story has ${lintFindings.length} authoring warning${lintFindings.length === 1 ? '' : 's'} — details in the Transparency Pane (Ctrl+D)`,
          actionId: 'ink-lint',
        });
        setTimeout(() => {
          hudToasts = hudToasts.filter(t => t.id !== toastId);
        }, 6000);
      }

      // Resolve declared text styles (STYLES block) + built-in voices, for
      // inline markup rendering (StyledText). Same channel as character slots.
      textStyles = resolveStyleMap(engine.getTextStyles());

      // Resolve declared themes (THEMES block, Agentic Ink 1.1). Invalid
      // properties drop with a Transparency warning; the theme still applies
      // (warn-and-play). Themes activate via the # theme: tag, never here.
      const themeResolution = resolveThemeMap(engine.getThemes());
      storyThemes = themeResolution.themes;
      for (const issue of themeResolution.issues) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'theme',
          message: `THEMES block: theme "${issue.theme}" property ${issue.property}: ${issue.value} — ${issue.message} (property ignored)`,
          details: { ...issue },
        });
      }

      // Resolve declared wheel presets (WHEELS block, Agentic Ink 1.2) —
      // same warn-and-play contract as themes. Presets activate via the
      // # wheel: tag, never here.
      const wheelResolution = resolveWheelMap(engine.getWheels());
      storyWheels = wheelResolution.wheels;
      for (const issue of wheelResolution.issues) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'wheel',
          message: `WHEELS block: wheel "${issue.wheel}" property ${issue.property}: ${issue.value} — ${issue.message} (property ignored)`,
          details: { ...issue },
        });
      }
      load.done('story');

      // Initialize character slots from CHARACTERS block. On resume the
      // snapshot's slot map is authoritative — the save binds its
      // characters, whatever the launcher currently has selected.
      const slotDefs = engine.getCharacterSlots();

      // Names and pronouns in story text ({vendor.she}, {player.them} — 1.14):
      // the engine asks this source who fills each slot. Lazy reads, so the
      // slots initialized below and later _player_pronouns writes both apply.
      engine.setSlotWordSource(createSlotWordSource({
        getSlot: (owner) => {
          const slot = characterSlots.slots[owner];
          if (!slot) return null;
          return {
            displayName: getDisplayNameForSlot(owner),
            override: slot.displayName ?? null,
            definition: slot.definition?.definition ?? null,
          };
        },
        getVar: (name) => engine?.getVariable(name),
        getSheet: () => playerSheet,
        warn: (message, details) => addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'warning',
          source: 'names_pronouns',
          message,
          details,
        }),
      }));

      if (slotDefs.length > 0) {
        load.begin('characters');
        await load.span(
          'cast',
          initializeCharacterSlots(slotDefs, story.path, resumeSnapshot?.character_selections)
        );
        bindSlotFunctions(engine);

        // Set Ink variables for display names so {slotName} renders correctly
        for (const slotName of Object.keys(characterSlots.slots)) {
          const displayName = getDisplayNameForSlot(slotName);
          if (engine.getVariable(slotName) !== null) {
            engine.setVariable(slotName, displayName);
            console.log(`[CharacterSlots] Set ${slotName} = "${displayName}"`);
          }
        }

        // Initialize <slot>_name and <slot>_outfit* VARs from each character's
        // outfit.default (auto-injected by inkPreprocessor with empty defaults).
        for (const [slotName, slot] of Object.entries(characterSlots.slots)) {
          if (slot.definition) {
            initializeOutfitForSlot(slotName, slot.definition);
          }
        }

        console.log("[StoryPlayer] Character slot system initialized");
      }

      // Initialize CLIP search — now that character slots are loaded, collect
      // all character folder paths. It needs nothing from the engine, so it
      // starts here and overlaps the engine launch.
      const clipCharPaths: string[] = [];
      for (const slot of Object.values(characterSlots.slots)) {
        if (slot.definition) {
          clipCharPaths.push(slot.definition.path);
        }
      }
      // Also include the prop-based character if not already covered by a slot
      if (character && !clipCharPaths.includes(character.path)) {
        clipCharPaths.push(character.path);
      }
      // Fire non-blocking so story start isn't gated on CLIP load/index, but
      // KEEP the promise: the first semantic # media: search awaits it (see
      // resolveAndApplyMedia) so the opening image doesn't race a not-yet-loaded
      // CLIP and come up blank.
      load.begin('image_search');
      clipInitPromise = initClipSearch(story.path, clipCharPaths.length > 0 ? clipCharPaths : undefined)
        .catch(err => {
          console.log('[CLIP] Not available:', err);
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'media',
            severity: 'safe',
            source: 'clip_init',
            message: `CLIP search not available: ${err}`,
          });
        })
        .then(() => load.done('image_search'));

      // --- Everything below needs the engine. ---
      // The launcher mounts the player while the engine is still launching;
      // the story was read, compiled and cast in the meantime. Nothing that
      // writes player data (interaction counts, the memory session) happens
      // before this point, so a cancelled or failed launch leaves no trace.
      if (engineReady) {
        waitingForEngine = true;
        let ready: boolean;
        try {
          ready = await load.span('engine_wait', engineReady);
        } finally {
          waitingForEngine = false;
        }
        if (!ready) {
          // Failed or cancelled; the launcher already shows why.
          const leave = onLoadCancelled ?? onExit;
          if (leave) {
            leave();
          } else {
            error = "The model did not load.";
            loading = false;
          }
          return;
        }
      }

      if (slotDefs.length > 0) {
        // Bump interaction_count BEFORE the warm below, and await it. The
        // count is baked into the system prompt as "You have met this person
        // N times before", so recording it afterwards warmed the slot with a
        // prompt the first real generation would immediately contradict —
        // re-prefilling everything from ## YOUR HISTORY WITH THIS PLAYER
        // onward. Every loaded slot has a folder (and so a sidecar) to bump.
        await Promise.all(
          Object.values(characterSlots.slots)
            .filter((slot) => slot.definition && slot.characterId)
            .map((slot) => recordCharacterInteraction(slot.characterId!, storyId).catch(console.error))
        );

        // Per-character dialogue slots: size the pool (may relaunch
        // llama-server — only allowed here, behind the loading screen),
        // then start warming each character's slot with their system
        // prompt. The warm-up is not waited for (see setupDialogueSlots).
        await load.span('dialogue_slots', setupDialogueSlots());
      }
      load.done('engine');

      // Sync character state TO Ink variables (load persisted values) for all slots
      for (const [slotName, slot] of Object.entries(characterSlots.slots)) {
        if (slot.characterId) {
          try {
            const charState = await getCharacterState(slot.characterId, storyId);

            // Sync familiar/interaction count (variable name: {slotName}_familiar)
            const familiarVar = `${slotName}_familiar`;
            if (engine.getVariable(familiarVar) !== null) {
              engine.setVariable(familiarVar, charState.interaction_count ?? 0);
              console.log(`[Init] Synced ${familiarVar} = ${charState.interaction_count}`);
            }

            // Sync standing (variable name: {slotName}_standing)
            const standingVar = `${slotName}_standing`;
            if (engine.getVariable(standingVar) !== null) {
              engine.setVariable(standingVar, charState.relationship.standing ?? 0);
              console.log(`[Init] Synced ${standingVar} = ${charState.relationship.standing}`);
            }

            // Sync willing (variable name: {slotName}_willing)
            const willingVar = `${slotName}_willing`;
            if (engine.getVariable(willingVar) !== null) {
              engine.setVariable(willingVar, charState.relationship.willing ?? 0);
              console.log(`[Init] Synced ${willingVar} = ${charState.relationship.willing}`);
            }
          } catch (e) {
            console.warn(`Could not sync character state for slot "${slotName}":`, e);
          }
        }
      }

      // NOTE: Legacy observeVariable code for trust_level, detective_familiar, etc.
      // has been removed. Use # stat: tags in Ink scripts instead.
      // Stats now route through the unified Bridge API for observability.
      load.done('characters');

      rebuildMediaLibrary();

      // --- Initialize framework systems (timer, metronome, pacing, QTE) ---
      try {
        const appSettings = await getSettings();
        predictiveGenerationEnabled = appSettings.llm?.predictive_generation ?? true;
        playerSheet = appSettings.player ?? null;
        hudPauseOnBlur = appSettings.timer?.pause_on_blur ?? false;
        applyUserTextBoxSettings(appSettings.ui);
        frameworkManagers = initAgenticStoryAPI(appSettings);
        timerManager = frameworkManagers.timerManager;
        // Scene-hold release lives HERE, on retirement, not scattered across
        // the stop/cancel/complete/scope paths: however a timer dies, its
        // "pending autonomous exit" hold dies with it. (Acquired in the
        // # timer: tag handler for any timer with a divert destination.)
        if (timerManager) {
          timerManager.onRetire = (t) => engine?.releaseSceneHold(`timer:${t.id}`);
          // Idle timers (# timer_idle:) count down only in true silence.
          // Reset probe (pin at full): the character is generating a reply or
          // its output is revealing / awaiting reading — silence counts from
          // zero once it finishes. Deliberately NOT flowState: a no-op click's
          // brief ADVANCING blip must not reset the clock.
          timerManager.idleResetProbe = () =>
            llmGenerationInFlight || conversationReplyInFlight || isStreaming ||
            textReveal.isBusy() ||
            monologueState.active || thinkingSpeaker !== null ||
            conversationInputReserved;
          // Freeze probe (hold value): hidden-UI / full-picture mode. Coming
          // back continues the countdown where it was — no reset.
          timerManager.idleFreezeProbe = () => $uiHidden;
        }
        metronomeManager = frameworkManagers.metronomeManager;
        pacingController = frameworkManagers.pacingController;
        qteManager = frameworkManagers.qteManager;
        soundPlayer = frameworkManagers.soundPlayer;
        if (qteManager) setQteManager(qteManager);
        console.log('[StoryPlayer] Framework systems initialized (timer, metronome, pacing, QTE, sound)');
        // Start UI polling for timer/metronome visual overlays
        if (timerManager && metronomeManager) {
          startTimerDisplayPolling(timerManager, metronomeManager);
        }
      } catch (e) {
        console.warn('[StoryPlayer] Could not initialize framework systems:', e);
        // Non-fatal — timer/metronome features will be unavailable
      }

      // --- Open memory session for cross-playthrough persistence ---
      // Deliberately after the engine is confirmed: opening a session writes
      // its start marker into the story's memory file, which a cancelled
      // launch must not do.
      load.begin('memories');
      try {
        // Block until the PREVIOUS story's finalize (outcome + END summary)
        // lands — 30s cap in case the llama instance crashed or rambles.
        // Behind the loading screen, so this reads as "saving memories".
        const finalizeWaitMs = await awaitMemoryFinalize();
        if (finalizeWaitMs > 250) {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'memory',
            severity: 'safe',
            source: 'memory_finalize',
            message: `Waited ${Math.round(finalizeWaitMs)}ms for the previous session's memories to finish saving`,
            details: { waitedMs: Math.round(finalizeWaitMs) },
          });
        }

        // Dedupe by character id: the SAME character can fill multiple slots
        // (e.g. the player swaps guide → sarah while vendor already defaults
        // to sarah). Each id maps to one .mv2 file, and opening it twice in
        // one session deadlocks against our own exclusive lock (10s retry,
        // then "file is in use by another process").
        const charDirMap = new Map<string, string>();
        for (const s of Object.values(characterSlots.slots)) {
          if (s.definition && !charDirMap.has(s.characterId)) {
            charDirMap.set(s.characterId, s.definition.path);
          }
        }
        const charDirs: [string, string][] = [...charDirMap.entries()];

        const sid = await openMemorySession(story.path, storyId, charDirs);
        memorySessionId = sid;
        memorySessionStartTime = Date.now();
        sessionExchangeTimestamps = [];
        memoryRecall.resetSession();
        participatingCharacters = new Set();
        console.log(`[Memory] Session opened: ${sid}`);
        // Index what has no vector yet (memories written without the memory
        // model, or an index made by another model) in the background, so
        // the first recall doesn't do it inside a reply. Never awaited: with
        // no model it rejects and the launcher already says search is off.
        try {
          void indexMemoryBacklog(sid)
            .then(r => {
              if (r.indexed > 0 || r.rebuilt.length > 0) {
                console.log(`[Memory] Background indexing: ${r.indexed} memories, ${r.rebuilt.length} rebuilt`);
              }
            })
            .catch(e => {
              console.warn("[Memory] Background indexing skipped:", e);
              // Said once per story start, in the pane: recall quietly falls
              // back to the newest lines, and the player should know why.
              if (String(e).startsWith("MODEL_MISSING:text_embedding")) {
                addLogEntry({
                  timestamp: new Date().toISOString(),
                  category: 'memory',
                  severity: 'warning',
                  source: 'memory_model',
                  message: "Memory search is off: the memory model is not downloaded. Characters only see the most recent lines. Download it from the launcher or the Model Manager.",
                  details: { story_id: storyId },
                });
              }
            });
        } catch (e) {
          console.warn("[Memory] Background indexing unavailable:", e);
        }

        // Latch outcome/summary routing ONCE from the story's declaration
        // (`VAR _memory_outcome = "..."`). Mid-game writes are ignored by
        // design — this is a story-level statement, not a runtime knob.
        const outcomeVar = engine?.getVariable("_memory_outcome");
        const outcomeValue = outcomeVar == null ? "both" : String(outcomeVar);
        if (["both", "story_only", "character_only", "off"].includes(outcomeValue)) {
          memoryOutcomeTarget = outcomeValue;
        } else {
          memoryOutcomeTarget = "both";
          console.warn(`[Memory] Unknown _memory_outcome value "${outcomeValue}" — defaulting to "both"`);
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'memory',
            severity: 'warning',
            source: 'memory_finalize',
            message: `Unknown _memory_outcome value "${outcomeValue}" — defaulting to "both" (valid: both, story_only, character_only, off)`,
            details: { value: outcomeValue },
          });
        }

        // Opt-in {slot}_memory_count VARs (the outfit-VAR pattern: author
        // declares it, StoryPlayer fills it at load): the character's salient
        // frame count across all stories, for deterministic fresh-vs-reunion
        // branching. Counts cap at 50.
        for (const [slotName, slot] of Object.entries(characterSlots.slots)) {
          if (!slot.characterId) continue;

          // Start this character's reunion recall now. It is the most
          // expensive thing on a first reply (~19s measured: four memory
          // searches, then a compaction call), and it needs nothing from the
          // player — so it runs here, in the dead GPU time behind the loading
          // screen, and the first line just awaits a finished promise.
          // After resetSession() above, which clears the prefetch map.
          memoryRecall.prefetchFirstSeen(slotName);

          const countVar = `${slotName}_memory_count`;
          if (engine?.getVariable(countVar) == null) continue;
          try {
            const salient = await getSalientFrames(sid, slot.characterId, 50, undefined, effectiveMemoryScope());
            engine.setVariable(countVar, salient.length);
            console.log(`[Memory] Set ${countVar} = ${salient.length}`);
          } catch (e) {
            console.warn(`[Memory] Could not populate ${countVar}:`, e);
          }
        }

        // Publish a clear handle so Settings → Clear Story Memory can reset this
        // story's conversation memory. StoryPlayer owns the close/delete/reopen
        // sequence so player state stays in sync.
        const storyPath = story.path;
        activeStoryMemory.set({
          storyId: story.id,
          clear: async () => {
            if (memorySessionId) {
              await closeMemorySession(memorySessionId).catch(e =>
                console.warn("[Memory] Error closing session before clear:", e));
              memorySessionId = null;
            }
            // Story session log only — the cast's own .mv2 files are kept.
            const removed = await clearStoryMemory(storyPath);
            // Reopen a fresh session; characters still recall their own stores.
            const newSid = await openMemorySession(storyPath, storyId, charDirs);
            memorySessionId = newSid;
            memorySessionStartTime = Date.now();
            sessionExchangeTimestamps = [];
            memoryRecall.resetSession();
            participatingCharacters = new Set();
            console.log(`[Memory] Cleared story memory (${removed} files); reopened session ${newSid}`);
            return removed;
          },
        });

        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'system',
          severity: 'safe',
          source: 'memory',
          message: `Memory session opened: ${sid}`,
          details: { storyPath: story.path, characters: charDirs.map(c => c[0]) }
        });
      } catch (e) {
        console.warn("[Memory] Could not open memory session:", e);
        const errStr = typeof e === "string" ? e : String(e);
        // A store this build refuses (session.rs `UnreadableStore`): the
        // message leads with the kind and is short enough to show whole.
        const unreadable = /^(Wrong version|Checksum failed|Memory file corrupt): /.test(errStr);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'system',
          severity: 'warning',
          source: 'memory',
          message: unreadable ? `Memory file not loaded — ${errStr}` : `Memory session could not open: ${errStr}`,
          details: { storyPath: story.path, error: errStr }
        });
        if (unreadable) {
          warningMessage = `Memory is off this session. ${errStr}`;
        } else if (errStr.includes("Lock") || errStr.includes("lock") || errStr.includes("in use")) {
          warningMessage = "Another program is using the memory file, so characters won't remember this session. Close all copies of Agentic Story and restart.";
        } else {
          warningMessage = `Memory system unavailable: ${errStr.slice(0, 100)}`;
        }
      }
      load.done('memories');

      // (Interaction counts are recorded above, before the slot warm — the
      // count is part of the system prompt, so bumping it after warming would
      // invalidate the cache on the first line.)

      // Register every framework EXTERNAL handler (SPLIT-P3 — see
      // player/inkExternals.ts): dialogue input, media, hud_route,
      // timer/metronome/pacing, screen effects, QTE. Component state
      // arrives through the ctx closures; bridge + transparency logging
      // are imported by the module directly.
      registerInkExternals(engine, {
        // clearNow deliberately diverges from clearMediaState — see the
        // mediaController doc comment (SPLIT-P6a preserved it bit-for-bit).
        media: {
          resolveAndApply: (query, opts) => withMediaPick(null, () => resolveAndApplyMedia(query, opts)),
          clearNow: media.clearNow,
          cycle: cycleMedia,
          random: randomMedia,
        },
        hud: {
          isActionInFlight: () => hudActionInFlight,
          getPendingRoute: () => pendingHudRoute,
          setPendingRoute: (route) => { pendingHudRoute = route; },
        },
        fw: {
          getTimer: () => timerManager,
          getMetronome: () => metronomeManager,
          getPacing: () => pacingController,
          getQte: () => qteManager,
          getSound: () => soundPlayer,
        },
        fx: {
          shake: triggerScreenShake,
          flash: triggerScreenFlash,
        },
        pipeline: {
          disarmTimerDestination,
          invalidateSpeculation,
        },
      });

      // Story Stats Phase A persistence: session start + mirror sync +
      // story_stat_* EXTERNAL handlers (SPLIT-P3 — see player/storyStatsSync.ts).
      await initStoryStats(engine, storyId, characterId ?? null);

      // Bind async handlers to the story
      engine.bindAsyncHandlers();

      // --- Restore from a save slot ---
      // Runs with every system initialized (engine compiled, characters
      // slotted, timers/externals/stats bound) and BEFORE playback starts,
      // so startPlayback's normal path — persisted-theme/wheel reapply, then
      // advanceStory — continues from the restored position exactly as it
      // would from a fresh one. Restore is exact-position (never knot
      // re-entry: replaying knot logic would double-fire # stat: tags,
      // STORY_STAT calls, and memory writes). Presentation renders fresh;
      // knot/stitch timers restart from full; story timers keep remaining.
      if (resumeSlot && resumeSnapshot) {
        load.begin('save');
        const snapshot: SaveSnapshot = resumeSnapshot;
        // Throws if the state JSON is rejected — caught by the mount's error
        // path, which shows the ErrorScreen instead of a half-restored story.
        // When the story changed since the save, that screen says so (with
        // both versions) instead of a bare engine error. The save is never
        // modified or deleted on this path.
        try {
          engine.loadState(snapshot.ink_state);
        } catch (e) {
          if (resumeCompatibility?.kind === 'story_changed') {
            throw new Error(storyUpdatedLoadError(resumeCompatibility.change, e));
          }
          throw e;
        }
        // A legacy finished-game autosave restores straight ONTO the end
        // (files written before END stopped being a save point). The END
        // shutdown must then self-heal (delete the autosave) WITHOUT
        // re-crediting completion or re-finalizing memory — this run never
        // played anything. Latched here, off the restored state itself, so
        // both presentation paths (settled-point and legacy fallback) see it.
        resumedAtEnd = engine.isAtEnd();
        // loadState just overwrote the STORY_STAT mirror VARs with their
        // snapshot-time values — but STORY_STATs are permanent and
        // rollback-immune, so disk wins (matching how .has()/.unlock()
        // already read live). Re-sync from stats.yaml.
        await resyncStoryStatMirrors(engine, storyId);
        conversationHistory = snapshot.conversation_history ?? [];
        playtimeBaseSeconds = snapshot.playtime_seconds ?? 0;
        sessionStartMs = Date.now();
        currentKnot = snapshot.current_knot ?? null;
        // Scene bookkeeping (knot clears the stack, stitch appends) keys on
        // the LAST flow label, which a fresh mount doesn't have — so the
        // first knot change after a restore skipped its stack clear and the
        // restored scene's lines bled into the next scene's box. Seed it from
        // where the engine actually resumes.
        previousFlowLabel = engine.getCurrentStitchPath() ?? currentKnot;

        // Put the settled SCREEN back exactly as it was — kept stack, the
        // line beneath it, the scene's affordance state, and anything the
        // player was still owed. Restore is verbatim, never re-derived: the
        // engine resumes at a stable point, so the walk that parsed this
        // scene's tags never re-runs, and authored prose was never in the
        // transcript to begin with.
        // The HUD buttons come back as they were — declared, enabled, uses
        // left, and any cooldown still running (its remaining time resumes).
        // Saves from before 1.17 carry none: no buttons, as before.
        hudActions = restoreHudActions(snapshot.hud);

        const presentation = snapshot.presentation;
        if (presentation) {
          priorUtterances = (presentation.scene_stack ?? [])
            .map((u) => ({ ...u }))
            .slice(-MAX_PRIOR_UTTERANCES);
          if (presentation.current_line) {
            currentText = presentation.current_line.text;
            displayedText = presentation.current_line.text;
            displaySpeakerOverride = presentation.current_line.speaker_override;
          }
          sameKnotContinuation = presentation.same_knot_continuation;
          currentTags = (presentation.current_tags ?? {}) as StoryTags;
          dialogueSettings = { ...dialogueSettings, ...presentation.dialogue_settings };
          dialogueBeat = presentation.dialogue_beat ?? {};
          lastProcessedBeat = presentation.last_processed_beat ?? null;
          exchangeCount = presentation.exchange_count ?? 0;
          isPastMaxExchanges = presentation.is_past_max_exchanges ?? false;
          isPureChoiceScene = presentation.is_pure_choice_scene ?? false;
          inputDisabled = presentation.input_disabled ?? false;
          inputWheelOnly = presentation.input_wheel_only ?? false;
          pendingInputVar = presentation.pending_input_var ?? null;
          pendingProseLines = [...(presentation.pending_prose ?? [])];
          // Scenes are not saved: a restored quoted line takes the scene
          // current when it is shown (see commitQuotedProse).
          pendingProseScenes = pendingProseLines.map(() => undefined);
          deferredBeatGenerations = presentation.deferred_beats
            ? [...presentation.deferred_beats]
            : null;
          waitingForContinue = presentation.awaiting_continue ?? false;
          clearStackOnPauseResume = presentation.clear_stack_on_pause_resume ?? false;
          conversationPauseActive = presentation.conversation_pause ?? false;
          resumeSettledPoint = true;
        } else {
          // Snapshot written before the presentation block existed: rebuild
          // what the transcript can carry (the character lines since the last
          // scene-changing entry). Authored prose and the affordance state
          // are not in there — this is best-effort, for old saves only.
          let sceneStart = 0;
          for (let i = conversationHistory.length - 1; i >= 0; i--) {
            if (conversationHistory[i].navigation === true) {
              sceneStart = i + 1;
              break;
            }
          }
          // The player's own lines come back too (under "You"); choice picks
          // are actions, not speech, and never sat in the box.
          priorUtterances = conversationHistory
            .slice(sceneStart)
            .filter((e) =>
              e.content &&
              (e.role === "assistant" || (e.role === "user" && e.inputMode !== "choice"))
            )
            .map((e) =>
              e.role === "user"
                ? {
                    player: true as const,
                    text: e.content.replace(/^\[Interjection during monologue\]: /, ""),
                  }
                : { speaker: e.speaker, text: e.content }
            )
            .slice(-MAX_PRIOR_UTTERANCES);
          sameKnotContinuation = priorUtterances.length > 0;
        }

        // A save made on an armed input turn re-arms the SAME turn: the
        // conversation gate (# max_exchanges), beat tags, and scoring
        // state come back, and startPlayback re-arms the input instead of
        // advancing (which would present the choices the gate holds back).
        // The gate fields duplicate the presentation block's (same instant,
        // same values); this block owns scoring and the re-arm signal.
        if (snapshot.conversation) {
          const conv = snapshot.conversation;
          currentTags = (conv.current_tags ?? {}) as StoryTags;
          dialogueSettings = { ...dialogueSettings, ...conv.dialogue_settings };
          exchangeCount = conv.exchange_count ?? 0;
          isPastMaxExchanges = conv.is_past_max_exchanges ?? false;
          scoringConfig = (conv.scoring_config as ScoringConfig | null) ?? null;
          scoringConversation = conv.scoring_conversation ?? [];
          scoringAppliedForBeat = conv.scoring_applied_for_beat ?? false;
          resumeArmedConversation = true;
        }
        // The Rust load resolves the saved picture against THIS user folder
        // (it may have moved since the save); the stored asset URL is only
        // used when the snapshot didn't come through that load.
        const savedMedia = snapshot.media;
        if (savedMedia && 'current_resolved' in savedMedia) {
          if (savedMedia.current_resolved) {
            currentImage = mediaService.getDisplayUrl(savedMedia.current_resolved);
          }
        } else if (savedMedia?.current_path) {
          currentImage = savedMedia.current_path;
        }
        // The # media_persistent: mode, back on before the story can advance:
        // the tag that set it is behind the save point and won't run again.
        // Saves written before the mode was recorded say false (mode off).
        persistentMedia = savedMedia?.persistent === true;
        inkTimerTag.restoreInkTimers(snapshot.timers ?? []);
        // The restored state IS the autosave state — don't rewrite it on the
        // first settle.
        saveSession.primeAutosaveDedupe(snapshot);

        // Model mismatch is informational only (saves are engine-config-
        // agnostic): note it, never block.
        const savedModel = snapshot.engine_info?.model_name;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'system',
          severity: 'safe',
          source: 'save_system',
          message: `Resumed from ${resumeSlot}${snapshot.current_knot ? ` at ${snapshot.current_knot}` : ''}${savedModel ? ` (saved on ${savedModel})` : ''}`,
          details: {
            slot: resumeSlot,
            current_knot: snapshot.current_knot,
            saved_model: savedModel,
            timers_restored: (snapshot.timers ?? []).length,
            history_entries: conversationHistory.length,
          },
        });
        const llmStatus = await getLlmStatus().catch(() => null);
        if (savedModel && llmStatus?.model_name && llmStatus.model_name !== savedModel) {
          const toastId = ++hudToastCounter;
          hudToasts.push({
            id: toastId,
            text: `This save was played with ${savedModel} — characters may respond differently on ${llmStatus.model_name}.`,
            actionId: 'save-model-mismatch',
          });
          setTimeout(() => {
            hudToasts = hudToasts.filter(t => t.id !== toastId);
          }, 8000);
        }
        load.done('save');
      }

      // Story compilation is complete. Before showing the first beat, wait for
      // image search (CLIP) to finish loading + indexing — fired non-blocking
      // once the cast was known, so it overlaps the engine launch. Without
      // this, a semantic # media: on the opening beat races a not-yet-loaded
      // CLIP, planMedia returns "not loaded", and the first image comes up
      // blank. The promise is .catch()-wrapped and initClipSearch returns
      // early when CLIP is unavailable, so this resolves (never hangs) on
      // setups without an image-search model.
      storyCompiled = true;
      if (clipInitPromise) {
        await load.span('image_search_wait', clipInitPromise);
      }
      loading = false;  // Dismiss loading spinner BEFORE processing first beat
      console.log('[StoryPlayer] Story compiled and ready');

      // One row per load: how long the player waited, and where it went.
      const loadSummary = load.summary();
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'system',
        severity: 'safe',
        source: 'story_load',
        message: loadSummary.message,
        details: {
          ...loadSummary.details,
          story_id: storyId,
          resumed: !!resumeSlot,
          measured_from: launchStartedAt === undefined ? 'player_mount' : 'play_press',
        },
      });

      // Warm up compaction Slot 2 KV cache so the first memory compaction
      // call doesn't pay the full system prompt prefill. Fire-and-forget,
      // after the character slots have warmed: the GPU's combined throughput
      // is flat, so starting it earlier would only slow the characters down.
      void slotWarm.then(() => warmCompactionSlot(7));

      // Start playback (includes pre-play hook for title cards, etc.)
      await startPlayback();
    } catch (e) {
      if (isModelLoadCancelled(e)) {
        (onLoadCancelled ?? onExit)?.();
        return;
      }
      error = String(e);
      loading = false;
    }
  });

  onDestroy(() => {
    unregisterEngineRecoveryHandler(engineRecoveryHandler);
    document.removeEventListener('keydown', handleQteKeydown, { capture: true });
    detachPadRoot?.();
    detachPadRoot = null;
    detachViewToggle?.();
    detachViewToggle = null;

    textReveal.destroy();
    screenEffects.destroy();
    if (unlistenStatChange) {
      unlistenStatChange();
    }
    if (unlistenSettingsUpdate) {
      unlistenSettingsUpdate();
    }
    unsubscribeDialogue();
    resetDialogueStore();
    // Resolves (with null) any # outfit_menu: promise still parked in
    // advanceAndCollect so the loop unwinds instead of leaking.
    resetSelectionMenuStore();
    resetMediaService();
    // A background CLIP build belongs to this story; finished batches stay
    // on disk and the next open resumes from them.
    cancelMediaIndex().catch(() => {});

    // Stop timer/metronome UI polling
    stopTimerDisplayPolling();

    // Destroy framework systems (timer, metronome, pacing, QTE)
    if (frameworkManagers) {
      destroyAgenticStoryAPI(frameworkManagers);
      frameworkManagers = null;
      timerManager = null;
      metronomeManager = null;
      pacingController = null;
      qteManager = null;
      soundPlayer = null;
    }
    clearQteManager();

    // Note: character stats are NOT re-persisted here. Every # stat: change
    // already saves immediately via updateCharacterStat; re-sending slot
    // totals as deltas at session end double-counts them.

    // Finalize memory session if still open (user navigated away without
    // -> END): records the "left partway" outcome + last knot location so a
    // returning character can tease the walkout. No summary on quit.
    if (memorySessionId) {
      const lastKnot = engine?.getCurrentPath() ?? currentKnot ?? null;
      trackMemoryFinalize(
        finalizeMemorySession(
          memorySessionId,
          false,
          lastKnot,
          memoryOutcomeTarget,
          story?.metadata?.title ?? null,
          [...participatingCharacters],
          false
        ).catch(e => {
          console.warn("[Memory] Error finalizing session on destroy:", e);
        })
      );
      memorySessionId = null;
    }
    activeStoryMemory.set(null);

    endSession();
  });

  /**
   * Start story playback once Ink compilation is complete, so the first beat
   * is never processed while the story is still loading.
   */
  async function startPlayback(): Promise<void> {
    if (!engine || !storyCompiled) {
      console.warn('[StoryPlayer] Cannot start playback - engine not ready');
      return;
    }

    if (playbackStarted) {
      console.warn('[StoryPlayer] Playback already started');
      return;
    }

    console.log('[StoryPlayer] Starting playback...');

    // A restored engine state carries the active theme in _agentic_theme but
    // will not replay the # theme: tag that set it — reapply before anything
    // renders. No-op on a fresh start (the VAR is ""). Same for the wheel
    // preset (_agentic_wheel).
    reapplyPersistedTheme();
    reapplyPersistedWheel();

    // Resumed onto a settled point: present it, don't advance. The snapshot
    // was captured AT a stable point, so the screen is already restored and
    // the engine is already there — advancing would move the story a step
    // the player never took (and sweep the restored line into the stack).
    if (resumeSettledPoint) {
      resumeSettledPoint = false;
      playbackStarted = true;
      flowState = 'IDLE';
      // Mirror the live stable point exactly: the scene's choice buttons are
      // whatever the restored Ink state still holds un-chosen (once-only
      // choices round-trip as spent inside that state). waitingForContinue
      // and the owed-content queues came back with the presentation block,
      // so a tap plays the parked beat / queued prose before advancing.
      choices = engine!.getChoices();
      // resumedAtEnd was latched at restore time (loadState), so an END here
      // routes the shutdown $effect into its self-heal path.
      isEnd = engine!.isAtEnd();
      // These buttons belong to THIS stable point, so they may stay up while
      // the next reply generates (cancel-and-select) — same assignment the
      // live conversation stable point makes before it generates.
      choicesShownDuringGeneration = choices.some((c) => c.text.trim().length > 0);
      if (resumeArmedConversation) {
        // ...and on an armed turn the input rides alongside those buttons
        // (cancel-and-select contract). Without this, a save on a turn that
        // had buttons on screen came back input-only (field report).
        resumeArmedConversation = false;
        waitingForInput = true;
        focusInput();
      }
      console.log('[StoryPlayer] Playback resumed at a settled point', {
        choices: choices.map((c) => c.text),
        waitingForInput,
        waitingForContinue,
        owedProse: pendingProseLines.length,
        parkedBeat: !!deferredBeatGenerations,
      });
      void maybeStartSpeculation();
      return;
    }

    // Legacy snapshot (no presentation block): re-arm the input turn and let
    // the walk re-derive the rest.
    if (resumeArmedConversation) {
      resumeArmedConversation = false;
      playbackStarted = true;
      flowState = 'IDLE';
      choices = engine!.getChoices();
      waitingForInput = true;
      focusInput();
      console.log('[StoryPlayer] Playback resumed on an armed conversation turn', {
        choices: choices.map((c) => c.text),
      });
      return;
    }

    // Mark playback as started
    playbackStarted = true;

    // Now advance the story to show initial content
    await advanceStory();

    console.log('[StoryPlayer] Playback started successfully');
  }

  /**
   * Advance the story and process content
   *
   * NEW ARCHITECTURE (Option B): StoryPlayer is the single authority for flow control.
   * inkjs is passive - it just executes Ink and returns content.
   * This function implements the state machine: IDLE -> ADVANCING -> GENERATING -> IDLE
   */
  async function advanceStory() {
    if (!engine) return;

    // Don't advance if we're waiting for dialogue input (async external function)
    if (waitingForDialogueInput) return;

    // Prevent re-entry - if already advancing, ignore this call
    if (flowState === 'ADVANCING') {
      console.log('[StoryPlayer] advanceStory called while already advancing - ignoring');
      return;
    }

    // The story is moving on — keep the visible line in the in-scene stack.
    // Same-knot advances append beneath it; a knot change clears the stack
    // (named-knot check in advanceAndCollectInner) before anything renders.
    // Exception: resuming from a "..." pause clears the whole screen so each
    // segment shows alone (armed in the "..." handler) — but only once the
    // walk reaches the next segment's content. Until then the paused line is
    // kept like any within-knot advance, so a "..." followed by choices leaves
    // it on screen with the buttons beneath.
    clearStackOnNextContent = clearStackOnPauseResume;
    clearStackOnPauseResume = false;
    // Moving on ends any conversation a `...` was owed to (Continue, the
    // after-exchanges tap, a hard cut, a timer divert). The walk below sets
    // it again if it lands on another conversation pause.
    conversationPauseActive = false;
    stackCurrentUtterance();
    sameKnotContinuation = priorUtterances.length > 0;
    heldChoices = choices;  // buttons already on screen ride through the walk
    thinkingSpeaker = null;
    conversationReplyInFlight = false;
    conversationInputReserved = false;

    flowState = 'ADVANCING';

    // Collect content until we reach a stable point
    await advanceAndCollect();
    clearStackOnNextContent = false;

    // Settled at a stable point: if the next destination is deterministic
    // (armed timer / single button), pre-generate its beat while the player
    // idles. Internally guarded on flowState === 'IDLE'.
    void maybeStartSpeculation();

    // Save flush at the quiescent point (fire-and-forget, off the advance
    // path): pending # checkpoint: slot first, then the gated + deduped
    // autosave — a no-op tap writes nothing.
    void settleSaves('advance settled');
  }

  // createInkTimerFromTag lives in $lib/player/inkTimerTag (SPLIT-P8d).
  // The onComplete supersede/jump/advance seams stay component-wired; the
  // armed-timer speculation pair is written only through setArmedTimer.
  const inkTimerTag = createInkTimerTag({
    getTimerManager: () => timerManager,
    getEngine: () => engine,
    getSoundPlayer: () => soundPlayer,
    getCurrentKnot: () => currentKnot,
    supersedeActivePipeline: (reason) => supersedeActivePipeline(reason),
    disarmTimerDestination: (reason) => disarmTimerDestination(reason),
    stackCurrentUtterance: () => stackCurrentUtterance(),
    setSameKnotContinuation: (v) => { sameKnotContinuation = v; },
    getPriorUtterancesCount: () => priorUtterances.length,
    getChoices: () => choices,
    setHeldChoices: (v) => { heldChoices = v; },
    advanceAndCollect: () => advanceAndCollect(),
    maybeStartSpeculation: () => { void maybeStartSpeculation(); },
    setArmedTimer: (destination, name) => {
      armedTimerDestination = destination;
      armedTimerName = name;
    },
  });
  const { createInkTimerFromTag } = inkTimerTag;

  // Save capture + slot writing (SPLIT, saveSession.ts).
  // Quiescence gate: flow IDLE, nothing generating/streaming, and NOT inside
  // an async-external input (`waitingForDialogueInput` suspends Ink
  // mid-evaluation — serializing there would capture a half-evaluated
  // stack). Choice points and settled conversation turns are the capture
  // moments; the autosave fires from the ONE advance-settle site.
  const saveSession = createSaveSession({
    getStoryId: () => storyId,
    getCharacterSelections: () => {
      const selections: Record<string, string> = {};
      for (const [slotName, slot] of Object.entries(characterSlots.slots)) {
        selections[slotName] = slot.characterId;
      }
      return selections;
    },
    getPrimaryCharacterId: () => primaryCharacterId(),
    saveEngineState: () => (engine && playbackStarted ? engine.getState() : null),
    getCurrentKnot: () => currentKnot,
    getConversationHistory: () => conversationHistory,
    snapshotInkTimers: () => inkTimerTag.snapshotInkTimers(),
    getCurrentImage: () => currentImage,
    getPersistentMedia: () => persistentMedia,
    getMemorySessionId: () => memorySessionId,
    getPlaytimeSeconds: () =>
      playtimeBaseSeconds + (Date.now() - sessionStartMs) / 1000,
    getNParallel: () => dialogueSlots.plan?.n_parallel ?? null,
    getSaveVersions: () => (story ? buildSaveVersions(story, null) : null),
    getConversationState: () => {
      // An armed input turn saves its component-level conversation state —
      // exchange gate (# max_exchanges), current beat tags, scoring
      // accumulation — so a restore re-arms the turn instead of letting
      // the pending Ink choices fall through the gate (field-reported
      // bug). Only meaningful while the player's input is live; Ink itself
      // is settled at the post-beat position (never suspended — that's the
      // separate waitingForDialogueInput exclusion).
      if (!waitingForInput) return null;
      return {
        current_tags: { ...currentTags },
        dialogue_settings: { ...dialogueSettings },
        exchange_count: exchangeCount,
        is_past_max_exchanges: isPastMaxExchanges,
        scoring_config: scoringConfig ? { ...scoringConfig } : null,
        scoring_conversation: [...scoringConversation],
        scoring_applied_for_beat: scoringAppliedForBeat,
      };
    },
    getHudState: () => snapshotHudActions(hudActions),
    getPresentationState: () => {
      // The settled SCREEN, captured verbatim — plus the state that decides
      // which affordances it offers. Restoring this is what keeps a load from
      // showing a blank box, an input the scene never opened, or buttons the
      // exchange gate is holding back: none of it is re-derivable, because
      // the restored engine sits at a stable point and never re-runs the walk
      // that parsed the scene's tags. Queued prose and a parked beat ride
      // along because Ink has already advanced past them.
      const visible = displayedText || currentText;
      return {
        scene_stack: priorUtterances.map((u) => ({ ...u })),
        current_line: visible.trim()
          ? { text: visible, speaker_override: displaySpeakerOverride }
          : null,
        same_knot_continuation: sameKnotContinuation,
        current_tags: { ...currentTags },
        dialogue_settings: { ...dialogueSettings },
        dialogue_beat: { ...dialogueBeat },
        last_processed_beat: lastProcessedBeat,
        exchange_count: exchangeCount,
        is_past_max_exchanges: isPastMaxExchanges,
        is_pure_choice_scene: isPureChoiceScene,
        input_disabled: inputDisabled,
        input_wheel_only: inputWheelOnly,
        pending_input_var: pendingInputVar,
        pending_prose: [...pendingProseLines],
        deferred_beats: deferredBeatGenerations ? [...deferredBeatGenerations] : null,
        awaiting_continue: waitingForContinue,
        clear_stack_on_pause_resume: clearStackOnPauseResume,
        conversation_pause: conversationPauseActive,
      };
    },
    isQuiescent: () => isSaveQuiescent(),
  });

  /** ONE quiescence probe for capture gating AND the Save buttons.
   *  Player-input turns (waitingForInput) ARE save points — the natural
   *  "save and quit" moment; their conversation gate travels in the
   *  snapshot's `conversation` block. Only in-flight generation and a
   *  suspended async external block saving. */
  function isSaveQuiescent(): boolean {
    return (
      flowState === 'IDLE' &&
      !loading &&
      playbackStarted &&
      !llmGenerationInFlight &&
      !conversationReplyInFlight &&
      !isStreaming &&
      !waitingForDialogueInput &&
      !monologueState.active &&
      !hudActionInFlight &&
      // END is not a resumable point — a finished story must never leave an
      // autosave behind (the shutdown $effect deletes it instead). A latched
      // # death: blocks too: the pre-death autosave must stay the pre-fatal
      // settle, so bailing at the death screen resumes there next launch.
      !isEnd &&
      pendingDeath === null
    );
  }

  /**
   * The ONE settle-time save flush: pending `# checkpoint:` first (silent
   * slot write; the latch survives a non-quiescent settle and retries at the
   * next one), then the deduped autosave. A latched death skips the
   * checkpoint flush outright — a death knot is not a checkpoint.
   */
  async function settleSaves(reason: string): Promise<void> {
    if (pendingCheckpointLabel !== null && pendingDeath === null) {
      const label = pendingCheckpointLabel;
      if (await saveSession.writeCheckpoint(label)) {
        if (pendingCheckpointLabel === label) pendingCheckpointLabel = null;
      }
    }
    await saveSession.maybeAutosave(reason);
  }

  // Save/Load dialog (hamburger menu entry). Loading remounts StoryPlayer
  // through the parent (onRequestResume) — never an in-place restore.
  let showSaveLoad = $state(false);
  let canSaveNow = $derived(isSaveQuiescent());

  // HUD cooldowns freeze while the game is effectively paused (see the clock
  // above): hidden UI, Settings / Model Manager, this Save/Load dialog, or a
  // blurred window when the player enabled pause-on-blur.
  const hudCooldownsPaused = $derived(
    $uiHidden || $activeOverlay !== null || showSaveLoad || (hudPauseOnBlur && windowBlurred)
  );
  $effect(() => {
    setHudCooldownsPaused(hudCooldownsPaused);
  });

  async function handleSaveToSlot(slot: string): Promise<void> {
    await saveSession.saveToSlot(slot);
  }

  function handleLoadFromSlot(slot: string): void {
    showSaveLoad = false;
    onRequestResume?.(slot);
  }

  /**
   * In-story engine recovery (the EngineErrorDialog's "Switch to selected
   * model"): relaunch llama-server with the smaller model — unchanged slot
   * topology, the ONE sanctioned mid-story relaunch — then remount from the
   * autosave so the failed beat regenerates on the new model through the
   * normal restore path. Ink state, transcript, stats, and .mv2 all
   * survive; the speculative beat cache dies with the remount (it must:
   * it's keyed on prompt hash only, not the model).
   */
  const engineRecoveryHandler = async (modelPath: string): Promise<void> => {
    supersedeActivePipeline("engine recovery — model swap");
    invalidateSpeculation("engine recovery — model swap");
    const result = await recoverEngineWithModel(modelPath).catch((error) => {
      if (isModelLoadCancelled(error)) (onLoadCancelled ?? onExit)?.();
      throw error;
    });
    if (!result.success) {
      throw new Error(result.error ?? "Model load failed");
    }
    // Resume from the last quiescent point; a failure before the first
    // settle (opening beat) has no autosave yet — fresh start then.
    const saves = await listSaves(storyId).catch(() => []);
    const hasAutosave = saves.some((s) => s.slot === AUTOSAVE_SLOT);
    onRequestResume?.(hasAutosave ? AUTOSAVE_SLOT : null);
  };

  /**
   * Advance Ink and collect content until we reach a stable stopping point:
   * - Choices available (user can select)
   * - Async function pending (dialogue_text() waiting for input)
   * - Story end
   * - A beat that expects player input (conversation mode with exchanges remaining)
   *
   * Wraps the pipeline so deferred one-shot actions (the memory-horizon
   * signpost) flush on EVERY exit path, after this turn's storeDialogue
   * invokes are already queued.
   */
  async function advanceAndCollect() {
    try {
      await advanceAndCollectInner();
    } finally {
      await flushPendingMemoryHorizon();
    }
  }

  /**
   * Write the deferred memory-horizon signpost, if `# memory_horizon: true`
   * was seen during this advance. Deferred to function exit because tag
   * actions run BEFORE the step's dialogue is stored — writing the marker
   * inline would put it ahead of the final beat's frames, leaving them
   * visible past the horizon. Invoke dispatch and the sessions mutex are
   * FIFO, so flushing after the storeDialogue calls are issued is enough.
   */
  async function flushPendingMemoryHorizon() {
    if (!pendingMemoryHorizon) return;
    pendingMemoryHorizon = false;
    if (!memorySessionId) return;
    try {
      const storeCount = await setMemoryHorizon(memorySessionId);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'memory',
        severity: 'info',
        source: 'memory_horizon',
        message: `Memory horizon signpost written (${storeCount} stores)`,
        details: { sessionId: memorySessionId, storeCount },
      });
    } catch (e) {
      console.warn('[Memory] Failed to set memory horizon:', e);
    }
  }

  // ── advanceAndCollectInner private helpers (SPLIT-P2) ─────────────────────
  // These three are IN-FILE decompositions of the pipeline loop body — they
  // close over component state directly and exist only to make the loop
  // readable. The pipeline itself remains the ONE place all Ink content and
  // tags are processed (AGENTS.md §5); new # tag: handlers go
  // in applyTagEffects below.

  /**
   * Knot-change bookkeeping: reset ALL per-knot dialogue/scoring/HUD/wheel/
   * addressing/media state. newKnot can be null when the engine stops at a
   * choice point (currentPathString is null). We still treat null !==
   * previousKnot as a knot change, because the engine has moved past the
   * previous knot. This ensures inputDisabled and other per-knot state resets
   * even when the engine can't report the exact knot name (e.g., tags-only
   * knots that end with choices and no text output).
   */
  function resetOnKnotChange(newKnot: string | null, pendingAsyncFunction: string | null): void {
    if (!engine) return;
    console.log(`[StoryPlayer] Knot changed: ${currentKnot} -> ${newKnot}`);
    // Navigating to a new scene: a fill for the OLD scene's wheel is moot
    // (its key can never match again), and the new scene's opening beat
    // wants the whole GPU. Covers arrivals that don't pass through
    // selectChoice/submitInput — timer diverts, HUD routes, auto-advances.
    cancelWheelFill();
    // Memory flush point: every stored line is already
    // fsynced, so this is the no-op safety net that would catch up a relaxed
    // cadence. Fire-and-forget — it never rewrites anything O(frames).
    if (memorySessionId) {
      flushMemorySession(memorySessionId).catch(e =>
        console.warn('[Memory] Knot-change flush failed:', e)
      );
    }
    currentKnot = newKnot;
    exchangeCount = 0;
    isPastMaxExchanges = false;  // CRITICAL: Reset this too!
    inputDisabled = false;
    // An open input turn belongs to the scene that opened it. Speak-once
    // stable points (# max_exchanges: 0 with choices) never touch this flag,
    // so without the reset a conversation room's turn leaked into the next
    // knot and the field reappeared on every same-knot rotation there.
    waitingForInput = false;
    // Wheel per-scene state: the sticky preset survives (GLOBAL), but
    // scene switches and per-knot overrides reset with the knot.
    inputWheelOnly = false;
    wheelEnabledForScene = true;
    currentWheelOverrides = {};
    // A held transcript belongs to the scene it was spoken in. Surviving a
    // turn change is the point; surviving a whole scene change is not.
    clearPendingDictation();
    // Reset dialogue settings to defaults so new knot's tags take effect cleanly
    dialogueSettings = { ...DEFAULT_DIALOGUE_SETTINGS };

    // A monologue belongs to the knot it was declared in. A timer divert, an
    // after_exchanges cut or a HUD route that lands elsewhere must not leave
    // the box in monologue mode with a stale plan (and its stream decoding).
    if (monologueState.active) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'monologue',
        message: `Monologue ended by knot change → ${newKnot ?? '(unnamed)'}`,
        details: { displayed: monologueState.displayedIndex + 1, planned: monologueState.maxStatements },
      });
      resetMonologueState(generationSession);
      waitingForContinue = false;
    }

    // Reset scoring state for new knot
    scoringConfig = null;
    scoringConversation = [];
    scoringAppliedForBeat = false;

    // Reset HUD per-scene use counts on knot change
    for (const action of hudActions) {
      if (action.usesMax !== null) {
        action.usesRemaining = action.usesMax;
      }
    }

    // Reset pacing speed to instant on knot change (per-knot setting)
    pacingController?.reset();

    // Auto-cancel knot/stitch-scoped timers owned by the knot we just
    // left (silent — no fail divert, no onCancel). Story-scoped timers
    // keep ticking. Each retired timer must also release its scene hold
    // or the abandoned scene's "not ended" pin leaks forward.
    if (timerManager) {
      const retired = timerManager.stopOutOfScope(newKnot, engine.getCurrentStitchPath());
      if (armedTimerName && retired.some(t => t.name === armedTimerName)) {
        disarmTimerDestination('armed timer retired on knot change');
      }
    }

    // A speculation for a DIFFERENT destination than where we arrived is
    // dead — cancel its decode. Arriving AT the speculated destination is
    // the hit path: generateDialogue consumes it via key match.
    if (speculation && newKnot && speculation.destPath.split('.')[0] !== newKnot) {
      invalidateSpeculation(`story moved to ${newKnot}, speculated ${speculation.destPath}`);
    }
    pendingInputVar = null;
    pendingAfterExchanges = null;  // Head-step after_exchanges belongs to its own knot
    pendingDialogueShot = null;  // Defensive: a deferred shot belongs to its own knot's beat
    memoryRecall.clearDirectorsRecall();  // Defensive: a pinned recall belongs to its own knot's beat
    pendingGoalChoiceIndex = null;  // Defensive: never carry a deferred goal choice across knots
    conversationPauseActive = false;  // A pause-owed conversation belongs to its own knot
    // Defensive: parked beats / queued prose belong to the previous knot
    // (e.g., an after_exchanges hard cut yanked the flow elsewhere)
    deferredBeatGenerations = null;
    pendingProseLines = [];
    pendingProseScenes = [];

    // Reset addressing state: the new knot's script owns the conversation
    activeAddressee = null;
    perSlotBeats = {};
    displaySpeakerOverride = null;
    interjectionFiredThisExchange = false;
    // NOTE: priorUtterances/thinkingSpeaker are NOT cleared here — newKnot
    // nulls at every choice stable point, which would wipe the kept stack
    // mid-scene. The named-knot check in logFlowTransition clears them
    // only when the story actually moves to a different knot.

    // Outfit-transition per-knot state. Only a REAL different knot clears
    // it: newKnot is null at choice stable points, and clearing there
    // would let the sticky # outfit_transition tag re-fire (double
    // advance) when the flow lands back inside the same knot.
    if (newKnot && newKnot !== transitionHandledKnot) {
      transitionHandledKnot = null;
      activeTransitionHint = null;
    }

    // Clear non-persistent media on scene change.
    // If we're in the middle of a media() async step, defer clear so
    // transitions can animate from the previous image into the new knot.
    const waitingForMediaAsync = engine.isPausedOnAsync() && engine.getPendingAsyncFunction() === "media";
    const resolvingMediaAsync = pendingAsyncFunction === "media";
    if (!waitingForMediaAsync && !resolvingMediaAsync) {
      clearMediaState();
    } else {
      console.log('[StoryPlayer] Deferring media clear on knot change (media() in flight)');
    }
  }

  /**
   * Flow log: name the current knot(.stitch) location whenever it changes.
   * Stitch-level (not just the knot) so `= stitch` entry shows up, and
   * never "null": getCurrentStitchPath falls back to the last named
   * location the engine saw, since ink nulls currentPathString at choice
   * points. Runs every step (outside the knot-change guard) so within-knot
   * stitch moves are logged too — the named prefix only changes on an
   * actual knot/stitch boundary, so this stays Flow-granular, not spammy.
   * Also owns the presentation reset keyed on the NAMED knot and the
   * stitch-scoped timer retirement. Returns the flow label for the loop.
   */
  function logFlowTransition(content: StoryContent): string | null {
    if (!engine) return null;
    const flowLabel = engine.getCurrentStitchPath();
    // Pass-through hops first: a logic-only routing stitch (tags + divert)
    // is entered and left inside one Continue, so it never becomes
    // flowLabel — content.namedPathsTraversed is the only record the flow
    // moved through it. Log-only: scene bookkeeping below (stack clears,
    // timer scoping) stays keyed to where the flow actually RESTS. A hop
    // that is just the enclosing knot on the way into its own stitch (or
    // out of the one we came from) is the same move, not a separate place.
    const traversedHops = content.namedPathsTraversed;
    for (let i = 0; i < traversedHops.length; i++) {
      const hop = traversedHops[i];
      if (hop === previousFlowLabel || hop === flowLabel) continue;
      const next = i + 1 < traversedHops.length ? traversedHops[i + 1] : flowLabel;
      if (next?.startsWith(hop + '.')) continue;
      if (previousFlowLabel?.startsWith(hop + '.')) continue;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'ink_engine',
        message: `Story moved to ${hop} (pass-through)`,
        details: { passThrough: true },
      });
    }
    if (flowLabel && flowLabel !== previousFlowLabel) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'ink_engine',
        message: `Story moved to ${flowLabel}`,
        details: { fullPath: engine.getCurrentPath() ?? flowLabel },
      });
      // Presentation reset keys on the NAMED knot (never null, unlike
      // content.currentKnot): leaving the knot clears the kept dialogue
      // stack; within-knot stitch moves append instead (scrollable scene).
      const previousNamedKnot = previousFlowLabel?.split('.')[0] ?? null;
      if (previousNamedKnot && flowLabel.split('.')[0] !== previousNamedKnot) {
        // A goal detour that left the knot is not coming back to resume.
        parkedConversation = null;
        priorUtterances = [];
        thinkingSpeaker = null;
        sameKnotContinuation = false;
        clearStackOnPauseResume = false;
        clearStackOnNextContent = false;
        heldChoices = [];
      }
      previousFlowLabel = flowLabel;
      // Stitch-scoped timers retire on within-knot stitch moves too (the
      // knot-change call above only sees knot boundaries). Idempotent.
      timerManager?.stopOutOfScope(content.currentKnot ?? currentKnot, flowLabel);
    }
    return flowLabel;
  }

  /**
   * THE tag-effect dispatch for one pipeline step — every # tag: side effect
   * fires here, in authored order (decide → outfits → media/shot → sfx/theme/
   * wheel → stats → memory → HUD → timers → metronome → input_var). New tag
   * handlers go HERE and nowhere else. Returns 'skip' when a handler jumped
   * the story (decide/outfit_request divert, outfit_transition skip) and the
   * loop must continue from the new location without accumulating this step's
   * text; 'proceed' otherwise.
   */
  async function withMediaPick<T>(
    genInfo: LLMGenerationInfo | null,
    pick: () => Promise<T>,
  ): Promise<T> {
    // The image pick runs BEFORE the beat's generation (tag effects fire
    // first), but the segment's speaker is already known from its tags — so
    // name them now: "[name] is thinking" covers the pick and carries on into
    // generation. A narration-only segment has nobody thinking; pickingMedia
    // alone renders "Setting the scene" instead.
    const speaker = genInfo && (genInfo.beat || genInfo.marks) ? genInfo.speaker || null : null;
    const epochAtStart = pipelineEpoch;
    const priorSpeaker = thinkingSpeaker;
    const token = ++mediaPickToken;
    if (speaker) thinkingSpeaker = speaker;
    pickingMedia = true;
    try {
      return await trackInFlight('player', 'image pick', pick());
    } finally {
      if (token === mediaPickToken) pickingMedia = false;
      // Hand the name back: generateDialogue sets it again when the beat
      // actually generates — a beat queued behind prose taps must not show
      // "[name] is thinking" while the player reads.
      if (speaker && epochAtStart === pipelineEpoch && thinkingSpeaker === speaker) {
        thinkingSpeaker = priorSpeaker;
      }
    }
  }

  async function applyTagEffects(
    content: StoryContent,
    genInfo: LLMGenerationInfo | null
  ): Promise<'skip' | 'proceed'> {
    if (!engine) return 'proceed';

    // Handle # decide: — the general LLM classifier. On a matched option
    // with a `-> knot` divert the handler jumps the story there, so we skip
    // the rest of this (contentless logic) step and continue from the target.
    if (content.tags.decide !== undefined) {
      const jumped = await processDecideTag(content.tags);
      if (jumped) return 'skip';
    }

    // Handle # checkpoint: — latch the label; the first quiescent settle at/
    // after this segment writes/overwrites the checkpoint_<slug> slot
    // silently (settleSaves). The label is NOT $var$-expanded: its slug is
    // the slot identity, and expansion would fork one authored checkpoint
    // into per-cast slots.
    if (content.tags.checkpoint !== undefined) {
      pendingCheckpointLabel = (content.tags.checkpoint as string) ?? "";
    }

    // Handle # death: — latch the death (the knot's prose still plays; the
    // screen shows at the END settle), record times_died immediately and
    // permanently, and prefetch the latest checkpoint
    // so the Continue button renders with its label ready. Latch-once: a
    // second # death: in the same session is ignored.
    if (content.tags.death !== undefined && pendingDeath === null) {
      const message = ((content.tags.death as string) ?? "").trim() || "You died.";
      const hint = ((content.tags.death_hint as string) ?? "").trim() || null;
      pendingDeath = { message, hint };
      // After any in-flight save lands: the pre-death autosave must be on
      // disk before the death is recorded, never after it.
      const deathEngine = engine;
      const deathStoryId = storyId;
      const deathCharacterId = characterId ?? null;
      void saveSession
        .whenWritesSettle()
        .then(() => recordDeathStat(deathEngine, deathStoryId, deathCharacterId));
      void listSaves(storyId)
        .then((saves) => {
          const checkpoints = saves.filter((s) => isCheckpointSlot(s.slot));
          // list_saves sorts by created_at desc — first row is the most
          // recently reached checkpoint, whichever run wrote it.
          const latest = checkpoints[0];
          deathCheckpoint = latest
            ? { slot: latest.slot, label: latest.checkpoint_label ?? latest.slot }
            : null;
        })
        .catch(() => { deathCheckpoint = null; });
    }

    // Handle # outfit: / # outfit_for: / # outfit_not: tags (must run BEFORE
    // # media: so the outfit folder is in place when the media search fires).
    // outfit_for and outfit_not are scoped to the same beat as outfit, so they
    // are read here only — they have no standalone effect.
    if (content.tags.outfit !== undefined) {
      await processOutfitTag(
        content.tags.outfit as string,
        content.tags.speaker as string | undefined,
        content.tags.outfit_for as string | undefined,
        content.tags.outfit_not as string | undefined,
      );
    }

    // Handle # outfit_request: — match free text to the character's outfits
    // and auto-apply (also BEFORE # media:, so the applied outfit scopes this
    // beat's media). On `unresolved`, # on_unresolved: asks for clarification.
    if (content.tags.outfit_request !== undefined) {
      const jumped = await processOutfitRequestTag(content.tags);
      if (jumped) return 'skip';
    }

    // Handle # outfit_menu: — open the selection-list overlay over the
    // character's outfit roster and park until the player picks. Writes only
    // the <slot>_request_* VARs (no auto-apply); the authored confirmation
    // knot commits with `# outfit: $<slot>_request_outfit$`.
    if (content.tags.outfit_menu !== undefined) {
      await processOutfitMenuTag(content.tags);
    }

    // Handle # outfit_series: tag (advance the active outfit's index).
    if (content.tags.outfit_series !== undefined) {
      processOutfitSeriesTag(
        content.tags.outfit_series as string,
        content.tags.speaker as string | undefined,
        content.tags.outfit_for as string | undefined,
      );
    }

    // Handle # outfit_transition (knot-level, once per knot entry — the tag
    // is sticky, so the handledKnot guard stops re-fires on later steps and
    // stitches; currentKnot can be null at choice points, which never counts
    // as a fresh entry). On "skipped" the engine has already jumped to the
    // knot's canonical exit: continue the loop WITHOUT accumulating this
    // step's text or running the display tag handlers below — nothing inside
    // a skipped knot plays.
    if (
      content.tags.outfit_transition !== undefined &&
      content.currentKnot &&
      content.currentKnot !== transitionHandledKnot
    ) {
      transitionHandledKnot = content.currentKnot;
      const outcome = processOutfitTransitionTag(content.tags, content.currentKnot);
      if (outcome === "skipped") return 'skip';
    }

    // Handle # media_persistent: — the media persistence MODE toggle:
    // true = media survives knot changes, false = restore the default
    // clear-on-knot-change. Works standalone (no media fire needed in the
    // same segment); when it rides a # media:/~ media() fire, parseMediaOptions
    // sets the same flag, so applying it here too is idempotent. To keep a
    // knot's image alive, the tag must appear in (or before) that knot — the
    // knot-change clear runs before the NEXT knot's tags are processed.
    if (content.tags.media_persistent !== undefined) {
      persistentMedia = content.tags.media_persistent === "true";
    }

    // Handle media tag — the WRITER front door. Sticky within a knot, so only
    // (re)load when the value changes (re-firing every beat would overwrite
    // explicit ~ media() calls). Shares the SAME resolver + option tags as the
    // function: # media_transition:, # media_from:, etc. all apply here too.
    if (content.tags.media) {
      const stickyMediaTag = content.tags.media as string;
      if (stickyMediaTag !== lastLoadedStickyMedia) {
        lastLoadedStickyMedia = stickyMediaTag;
        const opts = parseMediaOptions(content.tags);
        await withMediaPick(genInfo, () => resolveAndApplyMedia(stickyMediaTag, opts));
        engine.clearTagsByPrefix('media_');
      }
    }

    // Handle # shot: — caption-matched pick from the speaker's active outfit
    // layer. Runs AFTER # media:, so on a step with both, the shot's image
    // replaces the search's (one-shot swap, sticky media state untouched).
    // With a value: match that hint now. Bare/auto: match the moment — a
    // speaking beat defers to the generated line (resolved after generation),
    // a non-speaking beat matches the beat/step text immediately.
    if (content.tags.shot !== undefined) {
      const rawShot = (content.tags.shot as string) ?? "";
      const shotHint = rawShot === "true" || rawShot.trim().toLowerCase() === "auto" ? "" : rawShot.trim();
      const shotSpeaker = content.tags.speaker as string | undefined;
      if (shotHint) {
        await withMediaPick(genInfo, () => resolveShot(shotHint, shotSpeaker));
      } else if (genInfo) {
        // Speaking beat: defer — mode C matches the just-generated line.
        pendingDialogueShot = { speaker: shotSpeaker };
      } else {
        const momentQuery = ((content.tags.beat as string) ?? content.text ?? "").trim();
        if (momentQuery) await withMediaPick(null, () => resolveShot(momentQuery, shotSpeaker));
      }
    }

    // Handle # media_next / # media_prev — the WRITER door for cycling the
    // media playlist (valid search hits, or the speaker's outfit-folder files).
    // The ~ media_next() / ~ media_prev() functions are the programmer door.
    // A # media_type: riding the directive restricts the pool to that kind.
    if (content.tags.media_next !== undefined) {
      cycleMedia(1, content.tags.media_type);
    }
    if (content.tags.media_prev !== undefined) {
      cycleMedia(-1, content.tags.media_type);
    }
    // # media_random — the WRITER door for a RANDOM pick from that same pool
    // (search hits, or the speaker's outfit-folder files). ~ media_random() is
    // the programmer door.
    if (content.tags.media_random !== undefined) {
      randomMedia(content.tags.media_type);
    }

    // Handle # sfx: tag (play a sound effect)
    processSfxTag(content.tags.sfx);

    // Handle # theme: (Agentic Ink 1.1) — per-beat tag, sticky-global
    // effect: applies a THEMES-block theme that survives knot changes until
    // the next # theme:. Unknown names warn and play (current theme keeps).
    if (content.tags.theme !== undefined) {
      applyThemeByName((content.tags.theme as string).trim(), 'tag');
    }

    // Handle # wheel: (Agentic Ink 1.2) — same per-beat/sticky-global
    // model; an EMPTY value resets to the auto default.
    if (content.tags.wheel !== undefined) {
      applyWheelByName((content.tags.wheel as string).trim(), 'tag');
    }

    // Inline wheel_* overrides (wheel_x/y, position tags, mood/mode/…)
    // accumulate for this knot's input windows; validated + merged over the
    // active preset at assembly time. Reset on knot change.
    for (const [tagKey, tagValue] of Object.entries(content.tags)) {
      if (tagValue !== undefined && wheelTagToProperty(tagKey)) {
        currentWheelOverrides = { ...currentWheelOverrides, [tagKey]: tagValue };
      }
    }

    // # wheel_enabled: — scene-scoped off-switch (sticky per knot; state
    // resets on knot change alongside inputDisabled).
    if (content.tags.wheel_enabled !== undefined) {
      wheelEnabledForScene = String(content.tags.wheel_enabled).toLowerCase() !== 'false';
    }

    // Handle # stat: tags (multiple accumulate into _stats array)
    if (content.tags._stats) {
      for (const statTag of content.tags._stats as unknown as string[]) {
        processStatTag(statTag);
      }
    } else if (content.tags.stat) {
      // Single stat (fallback for direct tag)
      processStatTag(content.tags.stat as string);
    }

    // Handle # memory_horizon: true (per-beat, fires once) — defer the
    // actual write to advanceAndCollect's exit so the signpost lands after
    // this turn's dialogue frames (see flushPendingMemoryHorizon).
    if (content.tags.memory_horizon === "true") {
      pendingMemoryHorizon = true;
    }

    // Handle # memory_event: (per-beat) — authored salient memory,
    // written in document order ("this just happened"), dual-written to
    // everyone in the room. Suppressed by # no_memory: / # memory_store: off.
    if (content.tags.memory_event && memorySessionId && memoryWriteEnabled()) {
      const eventText = (content.tags.memory_event as string).trim();
      if (eventText) {
        const eventWitnesses = computeWitnesses(
          (content.tags.speaker ?? currentTags.speaker) as string | undefined
        );
        storeMemoryEvent(memorySessionId, eventText, eventWitnesses).catch((e) => {
          console.warn("[Memory] # memory_event: store failed:", e);
        });
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'memory',
          severity: 'safe',
          source: 'memory_event',
          message: `Salient memory declared: "${eventText.length > 80 ? eventText.slice(0, 77) + "..." : eventText}"`,
          details: { text: eventText, witnesses: eventWitnesses },
        });
      }
    }

    // Handle # memory_recall: (per-beat) — start the authored-recall fetch
    // immediately; retrievePreviousMemories consumes it for this beat's
    // generation (merged + deduped with the automatic search).
    if (content.tags.memory_recall && memorySessionId) {
      const recallValue = (content.tags.memory_recall as string).trim();
      if (recallValue) {
        memoryRecall.queueAuthoredRecall(
          recallValue,
          (content.tags.speaker ?? currentTags.speaker) as string | undefined
        );
      }
    }

    // Handle # hud_action: tags (multiple accumulate into _hud_actions array)
    if (content.tags._hud_actions) {
      for (const actionTag of content.tags._hud_actions as unknown as string[]) {
        processHudActionTag(actionTag);
      }
    } else if (content.tags.hud_action) {
      // Single hud_action (fallback for direct tag)
      processHudActionTag(content.tags.hud_action as string);
    }

    // Handle # hud_disable: / # hud_enable: tags — each value is one id or a
    // comma list, and several tags in a beat accumulate (1.17). The
    // accumulator wins; the plain key is the 1.0 single-tag fallback.
    if (content.tags.hud_disable) {
      const values = (content.tags._hud_disables as unknown as string[] | undefined) ?? [content.tags.hud_disable as string];
      for (const v of values) setHudActionsEnabled(v, false);
    }
    if (content.tags.hud_enable) {
      const values = (content.tags._hud_enables as unknown as string[] | undefined) ?? [content.tags.hud_enable as string];
      for (const v of values) setHudActionsEnabled(v, true);
    }

    // Handle # hud_clear: tag (remove all HUD actions)
    if (content.tags.hud_clear !== undefined) {
      hudActions = [];
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: 'HUD cleared: all actions removed',
        details: {},
      });
    }

    // Handle # hud_uses: tag (set per-scene use limit)
    if (content.tags.hud_uses) {
      processHudUsesTag(content.tags.hud_uses as string);
    }

    // Handle # hud_cooldown: tag (after hud_action, so a button declared in
    // the same beat exists by now)
    if (content.tags.hud_cooldown) {
      const values = (content.tags._hud_cooldowns as unknown as string[] | undefined) ?? [content.tags.hud_cooldown as string];
      for (const v of values) processHudCooldownTag(v);
    }

    // Handle # timer_stop tag (consumed immediately)
    if (content.tags.timer_stop !== undefined && timerManager) {
      engine?.clearSceneHolds();
      timerManager.stopAll();
      disarmTimerDestination('# timer_stop tag');
      invalidateSpeculation('timers stopped by tag');
    }

    // Handle # timer: tag (create a new timer — named or passive gate)
    if (content.tags.timer && timerManager && engine) {
      createInkTimerFromTag(content.tags.timer as string, {
        idle: false,
        timerDuration: content.tags.timer_duration as string | undefined,
        timerFail: content.tags.timer_fail as string | undefined,
        segmentKnot: content.currentKnot,
      });
    }

    // Handle # timer_idle: tag — the silence clock (`# timer_idle: N -> stitch`).
    // Counts down only in true quiet: pinned at full while the character
    // generates/reveals, reset by typing in the input, held in hidden-UI.
    if (content.tags.timer_idle && timerManager && engine) {
      createInkTimerFromTag(content.tags.timer_idle as string, {
        idle: true,
        timerDuration: content.tags.timer_duration as string | undefined,
        segmentKnot: content.currentKnot,
      });
    }

    // Handle # metronome_stop tag only when explicitly present on this line.
    // metronome_bpm is sticky within a knot, so accumulated tags would
    // otherwise stop and immediately recreate the metronome on the same beat.
    if (content.lineTags.metronome_stop !== undefined && metronomeManager) {
      metronomeManager.stopAll();
    }

    // Handle explicit # metronome_bpm: tag.
    // Sticky metronome settings persist as configuration, but should not
    // recreate a fresh metronome on every subsequent line in the knot.
    if (content.lineTags.metronome_bpm && metronomeManager) {
      // The value may come from a $var$ (1.11), so a bad one is a story bug
      // worth showing, not a silent no-op.
      const bpm = parseInt(content.lineTags.metronome_bpm as string, 10);
      if (isNaN(bpm) || bpm <= 0) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'metronome',
          severity: 'warning',
          source: 'story_player',
          message: `# metronome_bpm: "${content.lineTags.metronome_bpm}" is not a positive number — no metronome started.`,
          details: { value: content.lineTags.metronome_bpm },
        });
      } else {
        const engineTags = engine?.getCurrentTags() ?? {};
        const sound = (engineTags.metronome_sound as string) || 'click';
        const beats = content.lineTags.metronome_beats ? parseInt(content.lineTags.metronome_beats as string, 10) : undefined;
        const metronomeDuration = content.lineTags.metronome_duration ? parseFloat(content.lineTags.metronome_duration as string) * 1000 : undefined;
        const activeMetronomes = metronomeManager.getActiveMetronomes();

        if (activeMetronomes.length > 0 && beats === undefined && metronomeDuration === undefined) {
          for (const metro of activeMetronomes) {
            metronomeManager.setBpm(metro.id, bpm);
          }

          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'metronome',
            severity: 'safe',
            source: 'story_player',
            message: `Metronome updated from Ink: ${bpm} BPM`,
            details: { bpm, sound, activeCount: activeMetronomes.length },
          });
        } else {
          const handle = metronomeManager.create({
            bpm,
            sound,
            maxBeats: beats,
            maxDuration: metronomeDuration,
            onBeat: (beat, accent) => pushMetronomeBeat(beat, accent),
          });
          handle.start();

          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'metronome',
            severity: 'safe',
            source: 'story_player',
            message: `Metronome started from Ink: ${bpm} BPM`,
            details: { bpm, sound, maxBeats: beats, maxDuration: metronomeDuration },
          });
        }
      }
    }

    // Handle # input_var: — capture the player's next typed input into the
    // named Ink VAR (raw text). Works with any input mode that accepts
    // typing; consumed once in submitInput.
    if (content.tags.input_var) {
      pendingInputVar = (content.tags.input_var as string).trim();
    }

    return 'proceed';
  }

  async function advanceAndCollectInner() {
    if (!engine) return;
    // A fresh walk supersedes any prior one parked mid-pagination: unblock it so
    // it can see its own supersede and bail (never leaves a hung promise).
    textReveal.flushPageTap();
    textReveal.flushLiveReveal();

    const MAX_CONSECUTIVE_BEATS = 20; // Safety limit
    let beatCount = 0;
    let pendingGenerations: LLMGenerationInfo[] = [];
    let accumulatedText: string[] = []; // Accumulate plain text lines before streaming
    // Parallel to accumulatedText: the scene each QUOTED line was read in
    // (null for narration and for a line nobody said — never recorded).
    let accumulatedScenes: ProseScene[] = [];
    // The stitch path where the current accumulatedText block STARTED. A beat
    // reached later by a divert into a sibling stitch is a jump INTO a beat,
    // not a same-segment prose-before-beat pair — the collision
    // handler at the generation point keys on this to append instead of tap.
    let accumulatedTextStitch: string | null = null;

    // Supersede guard: a choice pick or timer divert mid-generation bumps the
    // epoch and starts its own advanceAndCollect. When this (suspended) run
    // resumes, it must exit without touching shared state the new run owns.
    const epochAtStart = pipelineEpoch;
    const superseded = () => pipelineEpoch !== epochAtStart;
    choicesShownDuringGeneration = false;

    // Helper to stream accumulated text as one block. Keeps any line already
    // on screen (earlier block or beat from this same scene) in the stack so
    // within-knot content appends instead of replacing.
    const streamAccumulatedText = async () => {
      if (accumulatedText.length > 0) {
        const combined = accumulatedText.join('\n');
        // The walk assigns currentText = content.text for the INCOMING prose
        // before it is shown. With nothing on screen (a timer divert or choice
        // already stacked the prior line), stackCurrentUtterance()'s
        // `displayedText || currentText` fallback would stack that unshown
        // line and then stream it again — the same line twice.
        const incomingUnshown = !displayedText && accumulatedText.includes(currentText);
        const shownLinesOfBlock = accumulatedText;
        const scenesOfBlock = accumulatedScenes;
        accumulatedText = [];
        accumulatedScenes = [];
        accumulatedTextStitch = null;
        if (sameKnotContinuation && !incomingUnshown) stackCurrentUtterance();
        await textReveal.streamPaged(applyProseAttribution(combined), superseded);
        // The block was read to its end: its quoted lines were said by the
        // speaker. A block cut off by a supersede was not shown in full.
        if (!superseded()) {
          shownLinesOfBlock.forEach((line, i) => commitQuotedProse(line, scenesOfBlock[i]));
        }
      }
    };

    while (beatCount < MAX_CONSECUTIVE_BEATS) {
      if (hudSandbox) await hudSandboxSettled();
      // Check current engine state
      const canContinueNow = engine.canContinue();
      const pausedOnAsync = engine.isPausedOnAsync();
      const pendingAsyncFunction = pausedOnAsync ? engine.getPendingAsyncFunction() : null;
      const atEnd = engine.isAtEnd();

      console.log('[StoryPlayer] advanceAndCollect loop:', {
        beatCount,
        canContinue: canContinueNow,
        pausedOnAsync,
        atEnd,
        pendingGenerations: pendingGenerations.length,
      });

      // Stable point: story has ended
      // NOTE: Do NOT set isEnd here. The shutdown $effect kills active streaming
      // and increments generationSession, which would abort accumulated text and
      // pending beats that still need to display. Let the post-loop code at
      // line ~1799 (isEnd = engine.isAtEnd()) set it AFTER streaming completes.
      if (atEnd) {
        console.log('[StoryPlayer] Stable point: story end');
        break;
      }

      // Can't continue and not paused on async - check if we have choices
      if (!canContinueNow && !pausedOnAsync) {
        choices = engine.getChoices();
        isEnd = engine.isAtEnd();
        console.log('[StoryPlayer] Stable point: choices or done', { choices: choices.length, isEnd });
        break;
      }

      // Pre-step: flush pending content before async resolution
      if (pausedOnAsync) {
        if (pendingGenerations.length > 0) {
          await streamAccumulatedText();
          await generateBatch(pendingGenerations);
          pendingGenerations = [];
          if (hudSandbox) await hudSandboxSettled();
          if (superseded()) return;
        } else if (pendingAsyncFunction === "pacing_pause" && accumulatedText.length > 0) {
          // A timed pause is a wait BETWEEN lines: the prose before it must be
          // on screen when the clock starts. Held in accumulatedText it would
          // only render at the next stable point — the player sat through the
          // pause on the previous screen and then got both lines at once.
          await streamAccumulatedText();
          if (hudSandbox) await hudSandboxSettled();
          if (superseded()) return;
          // That line is shown now; what follows in this walk stacks beneath it.
          sameKnotContinuation = true;
        }
        console.log('[StoryPlayer] Paused on async function, calling handler...');
      }

      // Continue for one step (handles both sync advance and async resolution).
      // An async external's handler can wait on anything (player input, a
      // media pick, a timer): registered so a stall report can name it.
      const content = await (pausedOnAsync
        ? trackInFlight('player', `Ink ${pendingAsyncFunction}() at ${engine.getCurrentStitchPath() ?? '?'}`, engine.continueAsync())
        : engine.continueAsync());
      if (hudSandbox) await hudSandboxSettled();
      if (superseded()) return;
      // The "..." pause marker is a control token, never display content —
      // keep it out of currentText or a later stackCurrentUtterance()'s
      // `displayedText || currentText` fallback stacks a literal "..." line
      // (seen live: timer-divert into a beat+"..." stitch stacked "..."
      // between the kept scene and the generating reply).
      currentText = content.text === "..." ? "" : content.text;
      currentTags = content.tags;
      choices = content.choices;
      // Do NOT latch isEnd from content here: content.isEnd was computed at
      // Continue() time, BEFORE this segment's tags are processed below. A
      // segment whose # timer: tag is its exit reads as "ended" at that
      // point, and the first await after this line would flush the story-end
      // shutdown $effect mid-scene (killing the very timer the tag creates).
      // The end state is assigned only at stable exits, after tag processing.

      // Detect knot change - reset ALL dialogue state
      // newKnot can be null when the engine stops at a choice point (currentPathString is null).
      // We still treat null !== previousKnot as a knot change, because the engine has moved
      // past the previous knot. This ensures inputDisabled and other per-knot state resets
      // even when the engine can't report the exact knot name (e.g., tags-only knots that
      // end with choices and no text output).
      const newKnot = content.currentKnot;
      if (newKnot !== currentKnot) {
        resetOnKnotChange(newKnot, pendingAsyncFunction);
      }

      // Flow log + named-knot presentation reset + stitch-scoped timer
      // retirement (see logFlowTransition above).
      const flowLabel = logFlowTransition(content);

      // === MULTI-CHARACTER ADDRESSING (one place — the unified pipeline) ===
      // An authored # speaker: line tag re-asserts the script's choice of
      // conversation partner; the player can switch again afterwards.
      if (content.lineTags.speaker) {
        if (activeAddressee !== null) {
          console.log('[Addressing] Script re-asserted speaker:', content.lineTags.speaker);
        }
        activeAddressee = null;
        displaySpeakerOverride = null;
      }

      // If a stitch changed # room: and the player's addressee left the
      // scene, fall back to the script's speaker.
      if (activeAddressee && !addressableSlots.includes(activeAddressee)) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'safe',
          source: 'addressing',
          message: `Addressee ${getDisplayNameForSlot(activeAddressee)} left the scene — back to script speaker`,
          details: { addressee: activeAddressee, addressable: [...addressableSlots] },
        });
        activeAddressee = null;
        displaySpeakerOverride = null;
      }

      // Parse dialogue tags (StoryPlayer owns this state now)
      console.log('[StoryPlayer] Raw tags from Ink:', content.tags);
      console.log('[StoryPlayer] show_choices tag value:', content.tags.show_choices);
      const oldMaxExchanges = dialogueSettings.maxExchanges;
      dialogueSettings = parseDialogueSettings(content.tags, dialogueSettings);
      console.log('[StoryPlayer] After parseDialogueSettings:', $state.snapshot(dialogueSettings));

      // Parse scoring config from tags (same parse site as dialogue settings)
      const newScoringConfig = parseScoringConfig(content.tags);
      if (newScoringConfig) {
        if (dialogueSettings.type === 'monologue') {
          // Monologues have no scoreable player input - warn and skip
          console.warn('[Scoring] # llm_scoring on monologue beat - scoring disabled');
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'scoring',
            severity: 'safe',
            source: 'story_player',
            message: 'Scoring disabled: monologue beats cannot be scored',
            details: {}
          });
        } else {
          scoringConfig = newScoringConfig;
          scoringConversation = [];
          scoringAppliedForBeat = false;
          console.log('[Scoring] Config parsed:', { scoreVar: newScoringConfig.scoreVar, standingTarget: newScoringConfig.standingTarget });
        }
      }

      // Handle # input: tag (per-beat, but sticky within knot - resets on knot change)
      // Use for cutscenes/pure-choice scenes where free text input shouldn't appear
      if (content.tags.input) {
        const inputMode = content.tags.input.toLowerCase();
        if (inputMode === 'blocked') {
          inputDisabled = true;
          inputWheelOnly = false;
          console.log('[StoryPlayer] Input blocked by # input: blocked tag');
        } else if (inputMode === 'open') {
          inputDisabled = false;
          inputWheelOnly = false;
          console.log('[StoryPlayer] Input re-enabled by # input: open tag');
        } else if (inputMode === 'wheel_only') {
          // Wheel selection only: free text hides and the wheel is FORCED on
          // regardless of ui.input_method — a text-mode user with neither
          // surface would soft-lock.
          inputDisabled = false;
          inputWheelOnly = true;
          console.log('[StoryPlayer] Free text hidden by # input: wheel_only tag');
        }
      }

      // SCENE CHANGE DETECTION (two complementary signals):
      // 1. maxExchanges changed → new scene (e.g., 3→5)
      // 2. Beat text changed → new scene (handles same maxExchanges, different scene)
      // Both checks needed because: scene A (max:3) → scene B (max:3) wouldn't trigger #1

      // Check 1: maxExchanges changed
      if (dialogueSettings.maxExchanges !== oldMaxExchanges) {
        console.log('[StoryPlayer] maxExchanges changed - resetting exchangeCount', {
          old: oldMaxExchanges,
          new: dialogueSettings.maxExchanges
        });
        exchangeCount = 0;
      }

      // Recompute isPastMaxExchanges after parsing new settings (and potential reset)
      isPastMaxExchanges = dialogueSettings.maxExchanges !== -1 &&
                           exchangeCount >= dialogueSettings.maxExchanges;
      console.log('[StoryPlayer] isPastMaxExchanges recomputed:', {
        maxExchanges: dialogueSettings.maxExchanges,
        exchangeCount,
        isPastMaxExchanges
      });

      const beatInfo = parseDialogueBeat(content.tags);
      // Set below when this step is a parked conversation coming back from a
      // goal detour (# on_reply: decide).
      let resumedConversation: ParkedConversation | null = null;
      // A conditional # beat: block emits the beat on a LATER content step than
      // the knot-head tags, and # after_exchanges: is only captured with the
      // beat (dialogueBeat is set only when beatInfo.beat exists). Stash a
      // head-step after_exchanges so the conditional beat that follows in the
      // same knot still gets it; a beat that carries its own wins.
      if (beatInfo.afterExchanges && !beatInfo.beat) {
        pendingAfterExchanges = beatInfo.afterExchanges;
      }
      if (beatInfo.beat) {
        if (!beatInfo.afterExchanges && pendingAfterExchanges) {
          beatInfo.afterExchanges = pendingAfterExchanges;
        }
        pendingAfterExchanges = null;
        // Check 2: Beat text changed (backup for when maxExchanges is same)
        if (beatInfo.beat !== lastProcessedBeat) {
          console.log('[StoryPlayer] New beat detected - resetting exchangeCount', {
            old: lastProcessedBeat?.substring(0, 30),
            new: beatInfo.beat.substring(0, 30)
          });
          exchangeCount = 0;
          // Recompute, never force false: a speak-once beat (# max_exchanges: 0)
          // is past max at zero exchanges. Forcing false made the beat's
          // generation reserve the conversation input, which flashed the text
          // box under the line until it finished (Small Talk Room report).
          isPastMaxExchanges = dialogueSettings.maxExchanges !== -1 &&
                               exchangeCount >= dialogueSettings.maxExchanges;
          lastProcessedBeat = beatInfo.beat;
          // Per-slot turn-to directions are scoped to their beat
          perSlotBeats = {};

          // The knot changed → the scene changed. We no longer inject a
          // [Scene transition:] marker: witness-scoping already isolates each
          // character's own thread, and the marker only added noise plus a
          // leaked internal knot name. Instead, if the player's last action was
          // a menu choice, that choice is what moved us here — mark it as
          // navigation so Recent Exchanges renders it as an action rather than
          // quoted speech (a soft transition that spoke first leaves the choice
          // unmarked, which renders as speech — harmless).
          const lastEntry = conversationHistory[conversationHistory.length - 1];
          if (lastEntry && lastEntry.role === "user" && lastEntry.inputMode === "choice") {
            lastEntry.navigation = true;
          }
        }
        // # on_reply: decide — a goal's detour stitch diverted back to the
        // conversation it was routed from: RESUME it. The resets above (and
        // the knot-change reset a choice point triggers) treated this as a
        // new beat; put the conversation's own counters back.
        if (isParkedConversationBack(parkedConversation, beatInfo, flowLabel)) {
          resumedConversation = parkedConversation;
          parkedConversation = null;
          exchangeCount = resumedConversation.exchangeCount;
          isPastMaxExchanges = dialogueSettings.maxExchanges !== -1 &&
                               exchangeCount >= dialogueSettings.maxExchanges;
          lastProcessedBeat = beatInfo.beat;
          if (resumedConversation.scoringConversation && scoringConfig) {
            scoringConversation = resumedConversation.scoringConversation;
            scoringAppliedForBeat = false;
          }
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'ink',
            severity: 'safe',
            source: 'on_reply',
            message: `Conversation resumed after a goal detour (${exchangeCount} of ${dialogueSettings.maxExchanges === -1 ? '∞' : dialogueSettings.maxExchanges} replies used)`,
            details: { location: flowLabel, exchangeCount },
          });
        }
        dialogueBeat = beatInfo;
        dialogueBeatLocation = flowLabel;
      }

      // Collect # beat_<slot>: per-slot turn-to directions. They ride the
      // same continue as their # beat: (per-beat tags), so collection runs
      // after the beat-change reset above and persists through the open
      // conversation that follows.
      for (const [key, value] of Object.entries(content.tags)) {
        if (!key.startsWith('beat_') || typeof value !== 'string') continue;
        const slotName = key.slice('beat_'.length);
        if (slotName in characterSlots.slots) {
          perSlotBeats[slotName] = value;
        } else {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'ink',
            severity: 'warning',
            source: 'addressing',
            message: `# ${key}: ignored — "${slotName}" is not a character slot`,
            details: { tag: key, knownSlots: Object.keys(characterSlots.slots) },
          });
        }
      }

      // Check for pending LLM generation
      const genInfo = extractGenerationInfo(content.tags);
      // Stamp the beat's scene NOW, while its own tags are the live ones: it
      // generates later, possibly after the walk has crossed into another
      // knot. (A monologue stamps itself when it opens.)
      if (genInfo && dialogueSettings.type !== "monologue") {
        beatSceneStamps.set(genInfo, shownLines.stampScene(genInfo.speaker || undefined));
      }

      // Deferred "..." resume clear (see clearStackOnNextContent): the next
      // segment shows alone once it has something to show. The empty step that
      // surfaces the choices after a "..." (Ink only builds them one Continue
      // past the pause line) carries neither, so the paused line stays.
      if (
        clearStackOnNextContent &&
        ((content.text && content.text !== "...") || (genInfo && (genInfo.beat || genInfo.marks)))
      ) {
        clearStackOnNextContent = false;
        priorUtterances = [];
        sameKnotContinuation = false;
      }

      // Analyze scene
      const hasChoices = content.choices.length > 0;
      const hasSpeaker = !!content.tags.speaker;
      const hasBeat = !!content.tags.beat;
      isPureChoiceScene = hasChoices && !hasSpeaker && !hasBeat;

      console.log('[StoryPlayer] Content:', {
        text: content.text?.substring(0, 50),
        currentKnot: content.currentKnot,
        storedKnot: currentKnot,
        hasChoices,
        hasSpeaker,
        hasBeat,
        genInfo: genInfo ? { speaker: genInfo.speaker, beat: genInfo.beat?.substring(0, 30) } : null,
        dialogueSettings: $state.snapshot(dialogueSettings),
      });

      // THE tag-effect dispatch — every # tag: side effect for this step
      // fires inside applyTagEffects (above), in one place, in authored
      // order. 'skip' = a handler jumped the story (decide/outfit_request
      // divert, outfit_transition skip); continue from the new location
      // without accumulating this step's text.
      const tagOutcome = await applyTagEffects(content, genInfo);
      if (hudSandbox) await hudSandboxSettled();
      if (tagOutcome === 'skip') {
        beatCount++;
        continue;
      }

      // Accumulate plain text content (will be streamed at stopping points).
      // Tag the block with the stitch it STARTS in so a beat reached later by
      // a divert can tell "prose written before me here" from "prose that
      // diverted into me" (see the generation-point collision handler).
      if (content.text && content.text !== "...") {
        if (accumulatedText.length === 0) accumulatedTextStitch = flowLabel;
        accumulatedText.push(content.text);
        accumulatedScenes.push(proseSceneNow(content.text));
      }

      // Handle "..." pause marker - generate this beat (if any), wait for click to continue.
      // EXCEPTION: a monologue-typed beat riding the "..." line (a tags-only
      // stitch attaches its tags to the pause marker) must fall through to the
      // multi-statement monologue init below — the batch path here would play
      // it as ONE long conversation-style reply with no tap-through, no
      // statement counter, and no interrupt affordances. The pause's
      // stop-and-wait moves into the monologue instead (holdAtEnd): its last
      // statement waits for the tap even when # gap: auto-plays the rest.
      //
      // 1.13: a `...` riding a CONVERSATION beat (exchanges left — the same
      // test as shouldWaitForInput below) never cancels the conversation. It
      // falls through to the generation point like the beat would without the
      // pause, and conversationPauseActive owes the pause to the conversation's
      // end: Continue any time, or the tap once the exchanges run out.
      const isConversationPause =
        content.text === "..." && !!genInfo?.beat && dialogueSettings.type !== "monologue" &&
        (dialogueSettings.maxExchanges === -1 ||
          (dialogueSettings.maxExchanges > 0 && exchangeCount < dialogueSettings.maxExchanges));
      if (isConversationPause) {
        console.log('[StoryPlayer] "..." after a conversation beat — conversation first, pause owed at its end');
        conversationPauseActive = true;
      }
      if (content.text === "..." && !isConversationPause && !(dialogueSettings.type === "monologue" && genInfo)) {
        console.log('[StoryPlayer] Pause marker (...) - generate and wait for click');
        // If this content has a beat, add it to pending before generating
        if (genInfo && genInfo.beat) {
          pendingGenerations.push(genInfo);
        }
        if (pendingGenerations.length > 0) {
          // Refresh choices from the CURRENT stable point before generating so
          // any buttons rendered during generation (cancel-and-select) belong
          // to this scene, never a previous one. getChoices() is side-effect-free.
          choices = engine.getChoices();
          choicesShownDuringGeneration = choices.some(c => c.text.trim().length > 0);
          await generateBatch(pendingGenerations);
          pendingGenerations = [];
          if (superseded()) return;
        }
        await streamAccumulatedText();
        if (hudSandbox) await hudSandboxSettled();
        if (superseded()) return;
        choices = engine.getChoices();
        isEnd = engine.isAtEnd();
        // If real choices already follow this "..." pause, they ARE the next
        // stopping point — show them directly once the beat finishes rather than
        // also surfacing a "click to continue" prompt. Otherwise both the
        // continue prompt and the menu buttons render and the player can advance
        // dialogue AND click a button. With no choices, keep the tap-to-continue.
        const choicesFollowPause = choices.some(c => c.text.trim().length > 0);
        // Queued post-beat prose still has to play — keep the tap-to-continue
        // even if choices follow (they show once the queue drains).
        waitingForContinue = pendingProseLines.length > 0 || !choicesFollowPause;
        // Each "..." segment shows alone: if this pause's tap will re-enter
        // advanceStory (no queued prose / deferred beat / goal choice — the
        // exact fall-through conditions in resumeFromContinue), arm the stack
        // clear so the next line replaces rather than appends.
        clearStackOnPauseResume =
          waitingForContinue && !deferredBeatGenerations &&
          pendingProseLines.length === 0 && pendingGoalChoiceIndex === null;
        waitingForInput = false;
        flowState = 'IDLE';
        return;
      }

      // # on_reply: decide — the conversation a goal detour came back to
      // never speaks a new opening line. What happens instead depends on
      // whether the detour answered the player and how many replies are left.
      let resumedBeatSettled = false;
      if (resumedConversation && genInfo?.beat) {
        const detourSpoke =
          pendingGenerations.length > 0 ||
          beatGenerationsRun !== resumedConversation.generationsAtRoute;
        if (!detourSpoke) {
          // Nobody answered the routed line (the stitch guarded itself out,
          // or only narrated): the character replies the ordinary way.
          // submitInput routed the line and is awaiting this walk — hand it
          // back there; flowState stays busy so nothing treats this as idle.
          await streamAccumulatedText();
          if (hudSandbox) await hudSandboxSettled();
          if (superseded()) return;
          choices = engine.getChoices();
          isEnd = engine.isAtEnd();
          parkedReplyOwed = true;
          flowState = 'EVALUATING';
          return;
        }
        const cut = dialogueBeat.afterExchanges;
        if (cut && exchangeCount >= cut.count) {
          // The routed line was the last one allowed: the detour answered
          // it, now the hard cut closes the conversation as it always does.
          console.log(`[StoryPlayer] Hard cut after goal detour (${exchangeCount} exchanges) -> ${cut.knot}`);
          if (scoringConfig && !scoringAppliedForBeat) {
            await evaluateAndApplyScoring(scoringConfig, scoringConversation);
            if (hudSandbox) await hudSandboxSettled();
            if (superseded()) return;
          }
          inputDisabled = true;
          engine.jumpToKnot(cut.knot);
          beatCount++;
          continue;
        }
        const maxExchanges = dialogueSettings.maxExchanges;
        if (maxExchanges === -1 || (maxExchanges > 0 && exchangeCount < maxExchanges)) {
          // Replies left: the detour's line (if still queued) generates after
          // the loop and the player's turn reopens beneath it.
          await streamAccumulatedText();
          break;
        }
        // Out of replies, no hard cut: whatever follows the conversation
        // (its choices, or the divert after it) takes over.
        resumedBeatSettled = true;
      }

      // Check if this is a generation point (a # beat:, or a monologue's
      // # mark: outline without one)
      if (!resumedBeatSettled && genInfo && (genInfo.beat || genInfo.marks)) {
        // Check if this beat expects player input or should just generate once
        const maxExchanges = dialogueSettings.maxExchanges;
        const shouldWaitForInput = maxExchanges === -1 || (maxExchanges > 0 && exchangeCount < maxExchanges);
        const isMonologue = dialogueSettings.type === "monologue";

        // # mark: lines on a conversation beat are an authoring mistake (the
        // linter warns) — without a # beat: there is nothing to generate.
        if (!genInfo.beat && !isMonologue) {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'ink',
            severity: 'warning',
            source: 'monologue',
            message: `# mark: lines ignored — this knot has no # type: monologue (and no # beat:)`,
            details: { marks: genInfo.marks, knot: content.currentKnot },
          });
          beatCount++;
          continue;
        }

        // If we already have pending generations and this beat expects input,
        // this is a "response" beat - don't generate it yet
        if (pendingGenerations.length > 0 && shouldWaitForInput && !isMonologue) {
          console.log('[StoryPlayer] Response beat detected - saving for after player input');
          // Keep every per-beat field (# after_exchanges:, # exchanges_aware:,
          // # input_var: …) — rebuilding from three fields dropped the hard cut.
          dialogueBeat = { ...beatInfo, beat: genInfo.beat, goal: genInfo.goal, goalChoice: beatInfo.goalChoice };
          await streamAccumulatedText();
          break; // Exit to wait for input, will use this beat for response
        }

        // Document-order playout: authored prose and
        // a beat share this segment. The decision core (hold back the beat's
        // own tag-line prose; append vs tap-to-generate for earlier prose)
        // lives in resolveProseBeatOrder ($lib/storyPlayerHelpers) — full
        // rationale documented there. (Monologues keep their own pipeline —
        // don't mix prose into them.)
        if (!isMonologue) {
          const proseBeat = resolveProseBeatOrder({
            contentText: content.text,
            accumulatedText,
            accumulatedTextStitch,
            beatStitch: flowLabel,
          });
          if (proseBeat.holdBackLastLine) {
            pendingProseLines.push(accumulatedText.pop()!);
            pendingProseScenes.push(accumulatedScenes.pop());
          }
          if (proseBeat.order === 'append') {
            console.log('[StoryPlayer] Prose diverted into a same-knot beat - append, no tap', {
              proseStitch: accumulatedTextStitch, beatStitch: flowLabel,
            });
            await streamAccumulatedText();
            if (superseded()) return;
            stackCurrentUtterance();
            sameKnotContinuation = priorUtterances.length > 0;
            // fall through to generate the beat (appends beneath the prose)
          } else if (proseBeat.order === 'defer') {
            console.log('[StoryPlayer] Prose precedes beat - showing prose, beat generates on tap');
            deferredBeatGenerations = [...pendingGenerations, genInfo];
            pendingGenerations = [];
            await streamAccumulatedText();
            if (hudSandbox) await hudSandboxSettled();
            choices = engine.getChoices();
            isEnd = engine.isAtEnd();
            waitingForContinue = true;
            waitingForInput = false;
            flowState = 'IDLE';
            return;
          }
        }

        // Generate this beat
        pendingGenerations.push(genInfo);

        // For monologue: initialize planned-monologue mode (Agentic Ink 1.8)
        if (isMonologue) {
          console.log('[StoryPlayer] Initializing planned monologue');
          await streamAccumulatedText();
          if (hudSandbox) await hudSandboxSettled();
          pendingGenerations = [];  // Don't use generateBatch for monologues
          // Choices that share the monologue's segment (its tags ride them,
          // no `...`) are breakout buttons: on screen from the first moment,
          // even while statement 1 is still generating. Read from THIS stable
          // point, so they are never a previous scene's. (Choices after a
          // `...` aren't reachable yet — those appear once the speech ends.)
          choices = engine.getChoices();
          waitingForContinue = false;
          waitingForInput = false;

          // Resolve the authored outline into a statement plan. The count is
          // only "explicit" when # max_statements: was authored in this knot
          // (with marks and no count: one statement per mark).
          const plan = buildMonologuePlan({
            marks: beatInfo.marks,
            maxStatements: dialogueSettings.maxStatementsExplicit ? dialogueSettings.maxStatements : undefined,
            defaultWords: dialogueSettings.words,
            gap: dialogueSettings.gap,
          });

          // Initialize monologue state
          monologueState = {
            active: true,
            beat: genInfo.beat,
            speaker: genInfo.speaker || (currentTags.speaker as string) || "",
            statements: [],
            displayedIndex: -1,
            isGenerating: true,
            awaitingStatement: true,
            maxStatements: plan.statements.length,
            generationSession: generationSession,
            interruptCount: 0,
            maxInterrupts: dialogueSettings.maxInterrupts ?? 0,
            isAcknowledging: false,
            plan,
            streamDone: false,
            autoAdvanceArmed: false,
            // Tags riding a `...` (the usual tags-only shape): the speech
            // ends on the player's tap, even when # gap: auto-plays it.
            holdAtEnd: content.text === "...",
            goal: beatInfo.goal,
            onGoal: beatInfo.onGoal,
            onInterrupt: beatInfo.onInterrupt,
            options: beatInfo.options,
            inputVar: pendingInputVar ?? undefined,
          };
          pendingInputVar = null;

          const expectedSession = monologueState.generationSession;

          // Open the monologue: ONE streamed call for the whole plan; the
          // module types statement 1 live as it decodes and releases the
          // rest through the gap gate / tap.
          let opened = false;
          try {
            opened = await beginMonologue(expectedSession);
          } catch (e) {
            console.error('[Monologue] Failed to open the monologue:', e);
            opened = false;
          }
          if (hudSandbox) await hudSandboxSettled();
          // A breakout pick while the speech was opening superseded this walk.
          if (superseded()) return;
          if (!opened) {
            // Nothing playable came back. Drop the beat and let the pipeline
            // carry on to whatever follows (choices / divert) — never a
            // stuck box. A dead session just stops here.
            if (isMonologueSessionValid(expectedSession)) {
              abandonMonologue('no statement could be produced');
            }
            if (superseded()) return;
            if (!monologueState.active && generationSession === expectedSession) {
              beatCount++;
              continue;
            }
            flowState = 'IDLE';
            return;
          }

          // Set UI state. The module owns waitingForContinue from here on
          // (tap mode) or runs the gate (timed mode).
          choices = engine.getChoices();
          isEnd = engine.isAtEnd();
          waitingForInput = false;
          flowState = 'IDLE';
          return;
        }

        // For max_exchanges: 0, generate once and continue to choices
        if (maxExchanges === 0) {
          console.log('[StoryPlayer] max_exchanges: 0 - generate once, then show choices');
          // Continue collecting - there might be choices after
          beatCount++;
          continue;
        }

        // For conversation with exchanges remaining, generate and wait for input
        if (shouldWaitForInput) {
          console.log('[StoryPlayer] Conversation beat - generate and wait for input');
          await streamAccumulatedText();
          if (hudSandbox) await hudSandboxSettled();
          if (superseded()) return;
          // This branch guarantees a fresh conversation turn. Clear a stale
          // hard-cut lock before streaming so the reserved field can appear
          // with the choices; submission is still gated by waitingForInput.
          inputDisabled = false;
          // Fresh choices before generating: buttons rendered mid-generation
          // (cancel-and-select) must belong to this stable point.
          choices = engine.getChoices();
          choicesShownDuringGeneration = choices.some(c => c.text.trim().length > 0);
          await generateBatch(pendingGenerations, true);
          pendingGenerations = [];
          if (hudSandbox) await hudSandboxSettled();
          if (superseded()) return;
          choices = engine.getChoices();
          isEnd = engine.isAtEnd();
          waitingForInput = true;
          conversationInputReserved = false;
          focusInput();
          console.log('[StoryPlayer] FINAL STATE before render:', {
            choices: choices.map(c => c.text),
            showChoices: dialogueSettings.showChoices,
            isPastMaxExchanges,
            isPureChoiceScene,
            exchangeCount,
            maxExchanges: dialogueSettings.maxExchanges,
            shouldShowChoices: dialogueSettings.showChoices === "always" ||
              (dialogueSettings.showChoices === "after_max" && isPastMaxExchanges) ||
              isPureChoiceScene
          });
          flowState = 'IDLE';
          return;
        }
      }

      // Check for choices (stable point)
      if (content.choices.length > 0) {
        console.log('[StoryPlayer] Stable point: found choices');
        await streamAccumulatedText();
        break;
      }

      beatCount++;
    }

    if (beatCount >= MAX_CONSECUTIVE_BEATS) {
      console.error('[StoryPlayer] Safety limit reached - possible infinite loop in story');
    }

    // Stream any remaining accumulated text
    await streamAccumulatedText();
    if (hudSandbox) await hudSandboxSettled();
    if (superseded()) return;

    // Generate any pending beats
    if (pendingGenerations.length > 0) {
      // Fresh choices before generating (cancel-and-select mid-generation).
      choices = engine.getChoices();
      choicesShownDuringGeneration = choices.some(c => c.text.trim().length > 0);
      // No input may jump ahead of queued authored prose: document-order
      // playout owns the next tap until that queue drains.
      // Same pure-choice guard as the stable point below: a speak-once
      // greeting that diverts into a choices-only knot generates AFTER the
      // walk crossed into that knot (default settings), and must not reserve
      // an input the menu will never open.
      const reserveConversationInput =
        pendingProseLines.length === 0 &&
        dialogueSettings.type === "conversation" &&
        !isPastMaxExchanges &&
        !inputDisabled &&
        !isPureChoiceScene;
      await generateBatch(pendingGenerations, reserveConversationInput);
      if (hudSandbox) await hudSandboxSettled();
      if (superseded()) return;
    }

    // Update final state
    choices = engine.getChoices();

    // Update isPastMaxExchanges
    isPastMaxExchanges = dialogueSettings.maxExchanges !== -1 &&
                         exchangeCount >= dialogueSettings.maxExchanges;

    // Queued post-beat prose plays before anything else surfaces — INCLUDING
    // the end decision: assigning isEnd first would fire the shutdown $effect
    // (which resets waitingForContinue) while lines are still owed to the
    // player. showNextPendingProse re-reads engine.isAtEnd() per line, so a
    // real end still lands once the queue drains.
    if (pendingProseLines.length > 0) {
      console.log('[StoryPlayer] After advanceAndCollect: queued prose first', {
        queued: pendingProseLines.length,
        choices: choices.map(c => c.text),
      });
      waitingForContinue = true;
      waitingForInput = false;
      flowState = 'IDLE';
      return;
    }

    isEnd = engine.isAtEnd();
    // Any early reservation now hands off atomically to the stable state
    // selected below. No await occurs between this clear and waitingForInput,
    // so the field's keyed DOM branch remains mounted when input is next.
    conversationInputReserved = false;

    console.log('[StoryPlayer] After advanceAndCollect:', {
      choices: choices.map(c => c.text),
      isEnd,
      isPastMaxExchanges,
      dialogueSettings: $state.snapshot(dialogueSettings),
    });

    // Determine what to show
    if (isEnd) {
      flowState = 'IDLE';
      return;
    }

    // A latched # death: that settled WITHOUT reaching END broke the
    // authoring contract (the death knot must divert to END — linted as
    // death-missing-end). Warn-and-play: defensive mini-teardown, then show
    // the death screen anyway — all its exits leave the session, so the
    // still-live engine is harmless.
    if (pendingDeath && !deathScreenVisible) {
      console.warn('[StoryPlayer] # death: settled without reaching END — showing the death screen anyway (the death knot should divert to END)');
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'ink_engine',
        message: '# death: knot did not divert to END — the death screen was shown at the settle instead. End the death knot with -> END.',
        details: { knot: currentKnot },
      });
      if (activeLlmStream) {
        activeLlmStream.cancel();
        activeLlmStream = null;
      }
      timerManager?.stopAll();
      metronomeManager?.stopAll();
      pendingCheckpointLabel = null;
      waitingForInput = false;
      waitingForContinue = false;
      deathScreenVisible = true;
      flowState = 'IDLE';
      return;
    }

    if (choices.length > 0) {
      // Have choices - determine if we should also show input.
      // A pure-choice scene (choices, no # speaker:, no # beat:) has nobody
      // to talk to: the knot-change reset put the DEFAULT settings back
      // (conversation, 3 exchanges), and without this guard a menu knot
      // reached after a speak-once greeting opened a free-text turn the
      // story never asked for (sample Sarah's Corner small_talk field report).
      if (dialogueSettings.type === "conversation" && !isPastMaxExchanges && !inputDisabled && !isPureChoiceScene) {
        // Conversation mode with exchanges remaining - show both
        waitingForInput = true;
        focusInput();
      }
      flowState = 'IDLE';
      return;
    }

    // No choices - check if we should wait for input
    if (currentTags.speaker && dialogueSettings.type !== "monologue" && !inputDisabled) {
      waitingForInput = true;
      focusInput();
    }

    flowState = 'IDLE';

    // Safety net: detect stuck state
    detectAndRecoverFromStuckState();
  }

  /**
   * Generate dialogue for all pending beats as one batch
   */
  async function generateBatch(
    generations: LLMGenerationInfo[],
    reserveConversationInput = false,
  ) {
    flowState = 'GENERATING';

    // Capture session token - only abort if the story ACTUALLY shuts down
    // (via generationSession increment in shutdown effect).
    // Do NOT check isEnd here: isEnd is set during advanceAndCollect's
    // collection phase when the Ink story reaches END, but beats collected
    // before END still need to generate (e.g., credit_approved → good_exit → END).
    const sessionAtStart = generationSession;
    const epochAtStart = pipelineEpoch;

    for (const genInfo of generations) {
      if (generationSession !== sessionAtStart) {
        console.log('[StoryPlayer] generateBatch aborted - session invalidated');
        break;
      }
      if (pipelineEpoch !== epochAtStart) {
        console.log('[StoryPlayer] generateBatch aborted - pipeline superseded');
        break;
      }
      beatGenerationsRun++;
      await generateDialogue(genInfo, reserveConversationInput);
    }
  }

  /**
   * Detect if player is stuck (choices exist but hidden, no way to advance)
   * This is a safety net for edge cases
   */
  function detectAndRecoverFromStuckState(): void {
    // Not stuck if at end, waiting for input, or can continue
    if (isEnd) return;
    if (waitingForInput) return;
    if (waitingForContinue) return;
    if (waitingForDialogueInput) return;
    if (engine?.canContinue()) return;
    if (engine?.isPausedOnAsync()) return;

    // Check if choices exist but are hidden
    const choicesVisible =
      dialogueSettings.showChoices === "always" ||
      (dialogueSettings.showChoices === "after_max" && isPastMaxExchanges) ||
      isPureChoiceScene;  // Pure choice scenes always show choices

    if (choices.length > 0 && !choicesVisible) {
      // Stuck state detected! Auto-show choices as recovery
      console.warn(
        `[StoryPlayer] Stuck state detected! Choices hidden with no way to proceed. ` +
        `Knot: ${engine?.getCurrentPath()}. Auto-showing choices as recovery.`
      );

      // Force show choices by overriding showChoices
      dialogueSettings = { ...dialogueSettings, showChoices: "always" };

      // Log to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'story_player',
        message: 'Recovered from stuck state - auto-showing choices',
        details: {
          knot: engine?.getCurrentPath(),
          originalShowChoices: dialogueSettings.showChoices,
        }
      });
    }
  }

  // The streaming/pagination/live-reveal engine (streamText, streamPaged,
  // pageBudget/measure geometry, the paged typewriter, skip handling) lives
  // in $lib/player/textReveal (SPLIT-P5) as the textReveal instance above.

  // splitParas lives in TextLayer.svelte (SPLIT-P9c) — it only feeds the
  // dialogueBody snippet; the reveal engine keeps its own copy.

  // getDialogueTypeConfig lives in $lib/dialoguePrompt; createPipelineTimer
  // lives in $lib/player/pipelineTimer; createDialogueStreamParser lives in
  // $lib/player/dialogueStreamParser (SPLIT-P1 extractions).

  // Reference to active stream handle for skipStreaming support
  let activeStreamParser: ReturnType<typeof createDialogueStreamParser> | null = null;

  // Active backend LLM stream (real generation, not the typewriter reveal).
  // Tracked so a superseding player action / timer divert / story end can
  // truly abort the llama-server decode instead of letting it run dry.
  let activeLlmStream: StreamHandle | null = null;

  // True while a beat generation OWNS the presentation: from the stream
  // starting until the pipeline hands back control (reveal drained + reply
  // committed), set/cleared exclusively by generateDialogue (its finally) and
  // the supersede/story-end resets. Gates the render-choices-during-
  // generation relaxation so a player can cancel-and-select mid-beat —
  // covering the post-stream typewriter drain too, or the buttons flicker
  // off between stream-done and flowState returning to IDLE.
  let llmGenerationInFlight = $state(false);

  // True when `choices` was refreshed at the current stable point BEFORE the
  // generation began — i.e. the buttons on screen belong to the scene that is
  // generating, not a previous one. Never relax the choices gate without it.
  let choicesShownDuringGeneration = $state(false);

  // The status rail is real layout only when it carries a real message.
  // Invisible placeholders used to consume 2.5rem plus TWO flex gaps; at a
  // large UI scale that became the empty band between dialogue and choices.
  const showContinueStatus = $derived(
    waitingForContinue && !isStreaming && !isEnd
  );
  const showThinkingStatus = $derived(
    !showContinueStatus &&
    !isPresentationBlocked() &&
    !isStreaming &&
    !thinkingSpeaker &&
    (
      conversationReplyInFlight ||
      llmGenerationInFlight ||
      flowState === 'GENERATING' ||
      flowState === 'EVALUATING'
    )
  );
  // A monologue keeps the rail (its counter) up for the whole speech, so the
  // text box doesn't drop and rise every time a statement starts typing.
  const statusRailVisible = $derived(
    showContinueStatus || showThinkingStatus || monologueState.active
  );

  // Bumped when a player action or timer divert supersedes the in-flight
  // advance/generate pipeline. Distinct from generationSession (story-end
  // shutdown): a supersede moves the story on, it doesn't tear it down.
  // Pipeline code captures the epoch at entry and exits silently after any
  // await if it changed — the superseder owns all shared UI state from then on.
  let pipelineEpoch = 0;

  /**
   * Cancel the in-flight beat pipeline so a new flow (choice pick, timer
   * divert) can take over: aborts the backend stream, bumps the epoch, and
   * resets the streaming artifacts the old pipeline would otherwise clean up
   * itself. Partial text already on screen is intentionally kept — it was
   * spoken; it just never becomes memory or history (see generateDialogue's
   * cancelled guard). No-op when nothing is in flight.
   */
  function supersedeActivePipeline(reason: string): void {
    if (!llmGenerationInFlight && flowState === 'IDLE' && !activeLlmStream) return;
    pipelineEpoch++;
    if (activeLlmStream) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_player',
        message: `Generation cancelled: ${reason}`,
        details: { requestId: activeLlmStream.requestId },
      });
      activeLlmStream.cancel();
      activeLlmStream = null;
    }
    activeStreamParser = null;
    textReveal.cancelActive();
    isStreaming = false;
    llmGenerationInFlight = false;
    choicesShownDuringGeneration = false;
    conversationInputReserved = false;
    thinkingSpeaker = null;
    mediaPickToken++;
    pickingMedia = false;
  }

  // === DETERMINISTIC SPECULATIVE PRE-GENERATION (beat cache) ===
  // While the player idles at a stable point whose next destination is
  // deterministic (armed timer divert, or a single choice button), the next
  // beat pre-generates on the speaking character's own slot. Correctness
  // lives in the cache key (a hash of the assembled prompts) — see
  // $lib/speculation. HUD buttons and multi-choice scenes are never predicted.

  let speculation: SpeculationEntry | null = null;
  let speculativeStreamHandle: StreamHandle | null = null;
  // Deterministic timer destination currently armed (passive gate target or
  // # timer_fail:), with the owning timer's name so scope-retirement can
  // disarm it. Cleared on fire/cancel/stop/retire.
  let armedTimerDestination: string | null = null;
  let armedTimerName: string | null = null;
  // From settings.llm.predictive_generation (default on); refreshed on save.
  let predictiveGenerationEnabled = true;

  // === STALL WATCHDOG ===
  // A "thinking" indicator with no reply streaming for 20 s+ is reported to
  // the Transparency Pane with what is still pending and this snapshot —
  // the only trace a release-build hang leaves (see $lib/player/stallWatchdog).
  const stallWatchdog = createStallWatchdog({
    waitingLabel: () => {
      if (loading || error || isEnd) return null;
      const named = thinkingSpeaker ? `${getDisplayNameForSlot(thinkingSpeaker)} is thinking` : null;
      if (named) return named;
      if (pickingMedia) return 'Setting the scene';
      if (isPresentationBlocked() || showThinkingStatus) return 'Thinking...';
      return null;
    },
    snapshot: () => {
      let location: Record<string, unknown> = {};
      try {
        location = engine
          ? {
              at: engine.getCurrentStitchPath(),
              path: engine.getCurrentPath(),
              canContinue: engine.canContinue(),
              pausedOnAsync: engine.isPausedOnAsync(),
              pendingAsyncFunction: engine.isPausedOnAsync() ? engine.getPendingAsyncFunction() : null,
            }
          : { engine: null };
      } catch (e) {
        location = { engineError: String(e) };
      }
      return {
        ...location,
        currentKnot,
        beatLocation: dialogueBeatLocation,
        flowState,
        thinkingSpeaker,
        pickingMedia,
        isStreaming,
        llmGenerationInFlight,
        activeLlmStream: !!activeLlmStream,
        conversationReplyInFlight,
        conversationInputReserved,
        waitingForInput,
        waitingForContinue,
        waitingForDialogueInput,
        pageWaiting,
        sameKnotContinuation,
        hudActionInFlight,
        monologueActive: monologueState.active,
        conversationPauseActive,
        deferredBeats: deferredBeatGenerations?.length ?? 0,
        queuedProseLines: pendingProseLines.length,
        choices: choices.length,
        exchangeCount,
        maxExchanges: dialogueSettings.maxExchanges,
        pipelineEpoch,
        generationSession,
        speculation: speculation ? { status: speculation.status, dest: speculation.destPath } : null,
      };
    },
  });
  $effect(() => {
    const id = setInterval(() => stallWatchdog.tick(), 1000);
    return () => clearInterval(id);
  });

  function disarmTimerDestination(reason: string): void {
    if (armedTimerDestination === null) return;
    armedTimerDestination = null;
    armedTimerName = null;
    // A speculation for a disarmed destination can still be consumed if the
    // story arrives some other way (key match) — keep it unless told otherwise.
    void reason;
  }

  /** Cancel and drop the speculative generation (resource cleanup only —
   *  correctness never depends on this; a stale entry just key-misses). */
  function invalidateSpeculation(reason: string): void {
    if (!speculation && !speculativeStreamHandle) return;
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'speculation',
      message: `Speculation discarded: ${reason}`,
      details: { dest: speculation?.destPath, speaker: speculation?.speaker, requestId: speculation?.requestId },
    });
    speculativeStreamHandle?.cancel();
    speculativeStreamHandle = null;
    speculation = null;
  }

  /**
   * Fire-and-forget: if the player is idling at a stable point with a
   * deterministic next destination, pre-generate its beat. Called at the
   * tails of the flows that settle back to IDLE. All conditions re-checked
   * after every await — a supersede/advance mid-assembly aborts silently.
   */
  async function maybeStartSpeculation(): Promise<void> {
    if (!predictiveGenerationEnabled || !engine || isEnd) return;
    if (flowState !== 'IDLE' || isStreaming || monologueState.active) return;
    if (waitingForDialogueInput) return;

    // Deterministic destination. An armed timer wins: it fires autonomously
    // if the player keeps idling (the exact use case). With no timer, a
    // single choice button is the only way forward.
    let target: import("$lib/inkEngine").PeekTarget;
    let source: 'timer' | 'choice';
    let choiceIndex: number | null = null;
    let trigger: string;
    const visibleChoices = choices.filter(c => c.text.trim().length > 0);
    if (armedTimerDestination) {
      target = { dest: armedTimerDestination };
      source = 'timer';
      trigger = `timer -> ${armedTimerDestination}`;
    } else if (visibleChoices.length === 1) {
      choiceIndex = visibleChoices[0].index;
      target = { choiceIndex };
      source = 'choice';
      trigger = `single choice "${visibleChoices[0].text.slice(0, 30)}"`;
    } else {
      return;
    }

    // Peek the destination on a shadow story (side-effect-free).
    const peeked = engine.peekDestinationSegment(target, {
      standing: (slot: unknown) => getCharacterStat(String(slot), 'standing'),
      willing: (slot: unknown) => getCharacterStat(String(slot), 'willing'),
      familiar: (slot: unknown) => getCharacterStat(String(slot), 'familiar'),
      stat: (slot: unknown, name: unknown) => getCharacterStat(String(slot), String(name)),
    });
    if (!peeked || (peeked.stoppedOn !== 'beat' && peeked.stoppedOn !== 'pause')) return;
    const genInfo = extractGenerationInfo(peeked.tags);
    if (!genInfo?.beat || !genInfo.speaker) return;
    if (genInfo.type === 'monologue') return;
    const speakerChar = getCharacterForSpeaker(genInfo.speaker);
    if (!speakerChar) return;
    const slot = dialogueSlots.slotFor(genInfo.speaker);
    // HARD slot discipline: speculative calls ride the character's own
    // dialogue slot (3+) or don't happen. Slots 0-2 are infrastructure.
    if (slot === undefined || slot < 3) return;

    // Peeked tag values are already expanded against the shadow's variables,
    // and peeked.vars is what the live vars become on arrival.
    // The destination's turn budget as it will be on arrival: a new beat
    // starts at 0 exchanges with the peeked # max_exchanges / # after_exchanges.
    const peekedSettings = parseDialogueSettings(peeked.tags, dialogueSettings);
    const assembled = await assembleBeatPrompt(genInfo, {
      expand: (s) => s,
      storyVars: peeked.vars,
      consumeAcknowledgment: false,
      speculative: true,
      turns: {
        maxExchanges: peekedSettings.maxExchanges,
        afterExchangesCount: parseDialogueBeat(peeked.tags).afterExchanges?.count,
        exchangeCount: 0,
      },
    });
    if (!assembled) return;
    // Conditions may have shifted during the assembly awaits (memory recall).
    if (flowState !== 'IDLE' || isStreaming || isEnd || monologueState.active) return;

    const key = speculationKey(assembled.system, assembled.user, slot, assembled.temperature, assembled.maxTokens);
    if (speculation?.key === key) return; // already speculating exactly this
    invalidateSpeculation('superseded by a new speculation target');

    const stream = await streamCompletion(
      assembled.user,
      assembled.system,
      assembled.temperature,
      assembled.maxTokens,
      { idSlot: slot, cachePrompt: true, responseFormat: characterReplyFormat(), speculative: true },
    );
    speculativeStreamHandle = stream;
    let resolveDone!: () => void;
    const promise = new Promise<void>((res) => { resolveDone = res; });
    const dest = peeked.arrivedPath ?? (source === 'timer' && armedTimerDestination ? armedTimerDestination : trigger);
    const entry: SpeculationEntry = {
      key,
      source,
      choiceIndex,
      destPath: dest,
      speaker: genInfo.speaker,
      status: 'streaming',
      requestId: stream.requestId,
      fullText: '',
      doneResult: null,
      promise,
    };
    speculation = entry;

    stream.onToken(() => { /* no UI — keep the bridge buffer drained */ });
    stream.onDone((result) => {
      if (speculation === entry) {
        entry.fullText = result.fullText;
        entry.doneResult = result;
        entry.status = 'done';
        if (!result.cancelled) {
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'llm',
            severity: 'safe',
            source: 'speculation',
            message: `Speculation ready: ${dest} (${entry.speaker}, ${result.tokenCount} tokens)`,
            details: { key, requestId: entry.requestId },
          });
        }
      }
      if (speculativeStreamHandle === stream) speculativeStreamHandle = null;
      resolveDone();
    });
    stream.onError((err) => {
      if (speculation === entry) {
        speculation = null;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'warning',
          source: 'speculation',
          message: `Speculation errored (falling back to normal generation): ${err}`,
          details: { dest, requestId: entry.requestId },
        });
      }
      if (speculativeStreamHandle === stream) speculativeStreamHandle = null;
      resolveDone();
    });

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'llm',
      severity: 'safe',
      source: 'speculation',
      message: `Speculation started: ${trigger} (${entry.speaker}, slot ${slot})`,
      details: { key, dest, requestId: stream.requestId },
    });
  }

  function shouldRevealAfterGeneration(): boolean {
    return pacingController !== null && pacingController.getSpeed() !== 'instant';
  }

  /**
   * Generate dialogue using LLM
   *
   * @param info Generation info from the engine (speaker, beat, goal, maxStatements, type)
   */
  /** Everything a beat generation call needs, fully assembled. */
  interface AssembledBeatPrompt {
    system: string;
    user: string;
    maxTokens: number;
    temperature: number;
    expandedBeat: string;
    dialogueType: string | undefined;
    diagnostics: ReturnType<typeof assembleDialoguePrompt>['diagnostics'];
  }

  /**
   * SINGLE-ASSEMBLER INVARIANT (mirrors the advanceAndCollect single-pipeline
   * rule): every prompt section for a beat generation is built HERE and only
   * here. The speculative pre-generation path (maybeStartSpeculation) reuses
   * this function so its cache key — a hash of the assembled prompts — stays
   * coherent with the real call. Add or change sections here, never inline in
   * a caller, or speculation silently degrades to permanent cache misses.
   *
   * `expand` and `storyVars` parameterize the Ink-state view: the live caller
   * passes engine.expandVariables + engine.getStoryVariables(); the speculator
   * passes identity + the shadow's post-destination-logic variables (its tag
   * values arrive pre-expanded). Everything else (history, stats, memories,
   * outfit hints) reads live StoryPlayer state in both cases — deliberately,
   * because that is what consumption will use; any divergence between
   * speculation and consumption time changes the prompt and misses the key.
   *
   * The speculator READS once-only state and never takes it: the player
   * acknowledgment (`consumeAcknowledgment: false`) and the memory recall
   * (`speculative: true`). Anything it took would be missing from the real
   * line, whose prompt would then differ and miss the key.
   */
  async function assembleBeatPrompt(
    info: LLMGenerationInfo,
    opts: {
      expand: (s: string) => string;
      storyVars: Record<string, string | number | boolean>;
      /** True only for the real call: consuming clears pendingPlayerAcknowledgment. */
      consumeAcknowledgment: boolean;
      /** True only for the speculator: memory recall is previewed, so the
       *  queued `# memory_recall:`, the Director's-recall block and the
       *  first-seen recall stay for the real line. */
      speculative?: boolean;
      /** Diagnostics only — never changes the assembled prompt (the
       *  speculative caller passes none and the cache key stays coherent). */
      timer?: Pick<ReturnType<typeof createPipelineTimer>, "timeAsync">;
      /** Planned monologue (Agentic Ink 1.8): the Delivery section becomes
       *  the plan rubric, there is no Player Message, and the token budget
       *  comes from the plan. Every other section is the beat's. */
      monologuePlan?: MonologuePlan;
      /** The player's turn budget for `# exchanges_aware:` (1.13). Passed in
       *  (never read from live state) so the speculator can supply the
       *  destination's values — count 0, its own max — and keep its key. */
      turns?: { maxExchanges: number; afterExchangesCount?: number; exchangeCount: number };
    },
  ): Promise<AssembledBeatPrompt | null> {
    const speakerChar = getCharacterForSpeaker(info.speaker);
    if (!speakerChar) return null;
    // A conversation beat needs # beat:; a monologue may be marks-only.
    if (!info.beat && !opts.monologuePlan) return null;

    const expandedBeat = info.beat ? opts.expand(info.beat) : "";

    // Parallelize characterPrompt + memoryRetrieval + playerIdentity
    // (independent operations); each is timed as its own overlapping span so
    // the summary line shows which one the wall-clock went to (memory
    // retrieval can hide a slot-2 compaction LLM call; the identity's belief
    // read is a microsecond fact scan riding beside it).
    const time = <T,>(name: string, p: Promise<T>): Promise<T> => {
      // Registered for the stall watchdog: a member that never settles is
      // named in its report ("prompt memoryRetrieval (host)").
      const tracked = trackInFlight('player', `prompt ${name} (${info.speaker ?? 'narrator'})`, p);
      return opts.timer ? opts.timer.timeAsync(name, tracked) : tracked;
    };
    // The speculator previews the recall (nothing is taken); a real line
    // retrieves it and then consumes the Director's-recall block below.
    const recallForPrompt = (): Promise<{ memories: string; directorsRecall: string | null }> =>
      opts.speculative
        ? memoryRecall.previewPreviousMemories(expandedBeat, info.speaker)
        : memoryRecall.retrievePreviousMemories(expandedBeat, info.speaker)
            .then((memories) => ({ memories, directorsRecall: null }));
    const [characterPrompt, recall, resolvedIdentity] = await Promise.all([
      time('characterPrompt', getCharacterPromptForSpeaker(info.speaker)),
      effectiveMemoryScope() !== "none"
        ? time('memoryRetrieval', recallForPrompt())
        : Promise.resolve(null),
      time('playerIdentity', playerIdentity.resolveForSpeaker(info.speaker)),
    ]);
    const previousMemories = recall?.memories ?? null;

    // Get type-specific instructions
    const dialogueType = info.type;
    const typeConfig = getDialogueTypeConfig(
      dialogueType,
      speakerChar.definition.name
    );
    const { instruction } = typeConfig;
    const maxTokens = opts.monologuePlan ? estimatePlanMaxTokens(opts.monologuePlan) : typeConfig.maxTokens;

    // Build the user message via the shared section assembler (see
    // $lib/dialoguePrompt). Section order is a STABILITY GRADIENT: no section
    // may precede one that changes more often. llama.cpp reuses the longest
    // common prefix, so every stable token sitting behind a volatile one is
    // re-prefilled on every single turn — measured at 2,882 wasted tokens
    // (~20s) per turn before this ordering. Recency still owns the tail: the
    // last five sections are the ones that must dominate the reply.

    // Delivery (caller-specific: type instruction, goal, statements, outfit)
    let deliverySection: string;
    if (opts.monologuePlan) {
      // Planned monologue: the emoji rubric IS the delivery (one token per
      // fact, one line per mark) — see $lib/player/monologuePlan.
      deliverySection = buildMonologueRubric(opts.monologuePlan, {
        pronouns: speakerChar.definition.pronouns,
        hasBeat: expandedBeat.length > 0,
      });
      const outfitBeatHint = getActiveOutfitBeatHint(info.speaker);
      if (outfitBeatHint) {
        deliverySection = deliverySection.trimEnd() + `\n${outfitBeatHint}.\n\n`;
      }
    } else {
      deliverySection = `🗣 Delivery: ${instruction}`;
      if (speakerChar.definition.pronouns) {
        deliverySection += ` pronouns=${speakerChar.definition.pronouns}.`;
      }

      if (info.goal) {
        const expandedGoal = opts.expand(info.goal);
        deliverySection += ` goal=${expandedGoal}; exit early if achieved.`;
      }

      if (info.maxStatements && info.maxStatements > 1) {
        deliverySection += ` max_statements=${info.maxStatements}.`;
      }

      // Layer 2: outfit-driven performance direction. Per-index hint (e.g.
      // "move stiffly" for damaged armor) overrides the outfit-level default.
      const outfitBeatHint = getActiveOutfitBeatHint(info.speaker);
      if (outfitBeatHint) {
        deliverySection += ` ${outfitBeatHint}.`;
      }

      deliverySection += "\n\n";
    }

    // Recent Exchanges (attributed when 2+ characters are addressable)
    const recentText = formatRecentExchanges(conversationHistory, {
      selfSlot: info.speaker,
      witnessSlot: info.speaker,
      multiParty: isMultiPartyScene,
      displayNameFor: getDisplayNameForSlot,
    });

    // Player Message (optional for opening turns; never for a monologue plan —
    // interjections are their own call)
    let playerMessageSection = "";
    if (pendingPlayerAcknowledgment && !opts.monologuePlan) {
      playerMessageSection =
        `🧑 Player: "${compressForPrompt(pendingPlayerAcknowledgment, 220)}"\n` +
        `Acknowledge briefly, then continue.`;
      if (opts.consumeAcknowledgment) {
        pendingPlayerAcknowledgment = null;
      }
    }

    // Director's-recall lane (authored # memory_recall: memory events):
    // consumed ONCE, rendered immediately after the Scene Direction so it
    // reads as part of the direction — not as ignorable background. The
    // speculator uses its preview and leaves the lane alone.
    const directorsRecall = opts.speculative
      ? (recall?.directorsRecall ?? "")
      : memoryRecall.consumeDirectorsRecall();

    const globalDirection = engine?.getMetadata().direction?.trim();
    // Ordered most-stable → most-volatile. The Standing Direction resolves
    // the knot tag first, then the story-scoped _direction_<slot> VAR
    // (promptSections). The VAR fallback keeps the section PRESENT across
    // knot changes — before it existed, a parting beat without the sticky
    // tag dropped the cache 87% → 38% and re-read the whole context block.
    // Active Selection must stay immediately before Scene Direction (pinned
    // by the outfit-request canary).
    const { prompt: beatMessage, diagnostics } = assembleDialoguePrompt([
      { name: "Priority Framing", text: PRIORITY_FRAMING },
      { name: "Direction & Tone", text: globalDirection ? `🧭 Direction & Tone: ${globalDirection}\n\n` : "" },
      { name: "Standing Direction", text: getStandingDirection(info.speaker) },
      { name: "Delivery", text: deliverySection },
      { name: "Stats", text: buildStatsSection(info.speaker, speakerChar, resolvedIdentity) },
      { name: "Previous Memories", text: previousMemories ? `\n${previousMemories}` : "" },
      { name: "Active Selection", text: buildActiveSelectionSection(opts.storyVars, info.speaker) },
      { name: "Scene Direction", text: expandedBeat ? `🎬 Scene Direction: ${expandedBeat}\n\n` : "" },
      { name: "Director's Recall", text: directorsRecall },
      { name: "Recent Exchanges", text: recentText ? `🗒 Recent Exchanges:\n${recentText}\n\n` : "" },
      {
        name: "Tries Left",
        text: opts.turns && !opts.monologuePlan
          ? buildExchangesLeftSection({ aware: info.exchangesAware === true, ...opts.turns })
          : "",
      },
      { name: "Player Message", text: playerMessageSection },
      { name: "JSON Reminder", text: JSON_REMINDER },
    ]);

    return {
      system: characterPrompt,
      user: beatMessage,
      maxTokens,
      temperature: speakerChar.definition.temperature ?? 0.7,
      expandedBeat,
      dialogueType,
      diagnostics,
    };
  }

  async function generateDialogue(
    info: LLMGenerationInfo,
    reserveConversationInput = false,
  ) {
    // Get character for this speaker (from slots or prop-based)
    const speakerChar = getCharacterForSpeaker(info.speaker);
    if (!speakerChar || !info.beat || !engine) {
      // A beat that can't generate must not vanish silently — the author sees
      // "the stitch played nothing" and misdiagnoses the divert as broken.
      if (info.beat && !speakerChar) {
        console.warn(`[StoryPlayer] Beat skipped: no character loaded for speaker "${info.speaker || '(none)'}"`);
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'llm',
          severity: 'warning',
          source: 'story_player',
          message: `Beat skipped: no character loaded for speaker "${info.speaker || '(none)'}" — check the /* CHARACTERS: */ block and # speaker: tag`,
          details: { speaker: info.speaker ?? null, beat: info.beat },
        });
      }
      return;
    }

    // Generated dialogue owns the box: clear a narration (no-name) override
    // left by authored prose. Interjection overrides (slot names) are kept.
    if (displaySpeakerOverride === "") displaySpeakerOverride = null;

    // Name the pending speaker immediately: the blocking "Thinking..." box
    // renders "[name] is thinking..." while the prompt assembles and the LLM
    // prefills; within-knot continuations reuse it for the in-box row.
    thinkingSpeaker = info.speaker ?? null;

    // Capture session token to detect if story ends mid-generation, and the
    // pipeline epoch to detect a supersede (choice pick / timer divert).
    const sessionToken = generationSession;
    const epochAtStart = pipelineEpoch;
    const timer = createPipelineTimer('generateDialogue');

    try {
      timer.startStep('promptAssembly');
      const storyVars = engine.getStoryVariables();
      const assembled = await assembleBeatPrompt(info, {
        expand: (s) => engine!.expandVariables(s),
        storyVars,
        consumeAcknowledgment: true,
        timer,
        turns: {
          maxExchanges: dialogueSettings.maxExchanges,
          afterExchangesCount: dialogueBeat.afterExchanges?.count,
          exchangeCount,
        },
      });
      timer.endStep();
      if (!assembled) {
        if (epochAtStart === pipelineEpoch) thinkingSpeaker = null;
        return;
      }
      const {
        system: characterPrompt,
        user: beatMessage,
        maxTokens,
        expandedBeat,
        dialogueType,
        diagnostics: sectionDiagnostics,
      } = assembled;

      // Debug: log the prompts being sent
      console.log("System prompt:", characterPrompt);
      console.log("User message:", beatMessage);
      console.log("Dialogue type:", dialogueType ?? "conversation (default)");
      console.log("Generation info:", info);
      console.log("Story variables:", storyVars);
      console.log("Expanded beat:", expandedBeat);
      logPromptDiagnostics("generateDialogue", characterPrompt, beatMessage, sectionDiagnostics);

      // Log LLM request to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_player',
        message: `Request: "${beatMessage.slice(0, 40)}${beatMessage.length > 40 ? '...' : ''}" (${beatMessage.length} chars)`,
        details: {
          speaker: info.speaker,
          beat: info.beat,
          type: dialogueType ?? 'conversation',
          systemPromptLength: characterPrompt.length,
          userMessageLength: beatMessage.length,
        }
      });

      const revealAfterGeneration = shouldRevealAfterGeneration();
      const dialogueSlot = dialogueSlots.slotFor(info.speaker);
      let fullResponse = "";
      let streamDoneResult: StreamDonePayload | null = null;

      // Within-knot continuation keeps the main box mounted (no "Thinking..."
      // swap): keep the visible line in the stack (the new dialogue streams
      // beneath it) and let the in-box thinking row carry the feedback. The
      // row is cleared on the first streamed token / cache-hit resolution.
      // (No-op for conversation replies — the submit path already stacked.)
      if (sameKnotContinuation) {
        stackCurrentUtterance();
      }

      // --- Speculation consumption seam ---------------------------------
      // The cache key is a hash of the final assembled prompts, so a hit
      // means the speculative call was byte-identical to the one we'd make
      // now. Consume it: skip the LLM round-trip entirely (no "Thinking…").
      const key = speculationKey(
        characterPrompt, beatMessage, dialogueSlot,
        assembled.temperature, maxTokens,
      );
      let consumedSpeculation = false;
      const spec = speculation;
      if (spec && spec.key === key) {
        if (spec.status === 'streaming') {
          // Near-done: attaching beats regenerating from scratch.
          timer.startStep('speculationAttach');
          await trackInFlight('player', `speculation attach (${spec.destPath})`, spec.promise);
          timer.endStep();
        }
        if (spec.status === 'done' && spec.doneResult && !spec.doneResult.cancelled && spec.fullText) {
          fullResponse = spec.fullText;
          streamDoneResult = spec.doneResult;
          consumedSpeculation = true;
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'llm',
            severity: 'safe',
            source: 'speculation',
            message: `Speculation HIT: ${spec.destPath} (${spec.speaker}) — beat plays instantly`,
            details: { key, requestId: spec.requestId },
          });
        }
        speculation = null;
        speculativeStreamHandle = null;
      } else if (spec) {
        invalidateSpeculation(`key mismatch at consumption (speculated ${spec.destPath})`);
      }

      if (!consumedSpeculation) {
        // Stream LLM response with real-time token display
        timer.startStep('llmPrefill');
        dialogueSlots.noteUse(info.speaker, dialogueSlot);
        isStreaming = true;
        displayedText = "";
        const parser = createDialogueStreamParser();
        activeStreamParser = parser;
        // Paged typewriter reveals the parser buffer as it streams in (unless
        // the reply is meant to appear only after generation).
        if (!revealAfterGeneration) textReveal.startLiveReveal(parser);
        let firstDisplayableTime: number | null = null;

        const stream = await streamCompletion(
          beatMessage,
          characterPrompt,
          assembled.temperature,
          maxTokens,
          {
            idSlot: dialogueSlot,
            cachePrompt: true,
            // The reply grammar: dialogue first (streams live), then the
            // private fields — offered; the Rust gate may drop it.
            responseFormat: characterReplyFormat(),
          }
        );
        activeLlmStream = stream;
        llmGenerationInFlight = true;
        const statusToken = claimGenerationStatus();
        // Align the field's first frame with the live-generation frame used
        // for trustworthy current-scene choices. Before this point the app may
        // still be selecting media or assembling the prompt, so showing an
        // input would promise a turn that has not actually begun.
        if (reserveConversationInput) conversationInputReserved = true;

        fullResponse = await new Promise<string>((resolve, reject) => {
          textReveal.onSkip = () => {
            // skipStreaming was called — resolve with what we have so far
            // Stream continues in background, but we don't update display
            // The onDone handler below will still fire for cleanup
          };

          stream.onToken((token) => {
            clearGenerationStatus(statusToken);
            if (sessionToken !== generationSession) return;
            const displayable = parser.feed(token);
            if (displayable) {
              if (!firstDisplayableTime) {
                firstDisplayableTime = performance.now();
                timer.endStep(); // end llmPrefill
                timer.startStep('llmGenerate');
              }
              if (!revealAfterGeneration) {
                // First visible words replace the "[name] is thinking" row.
                // Display is driven by the paged typewriter (liveRevealTick),
                // which reads the parser buffer this feed() just grew.
                thinkingSpeaker = null;
              }
            }
          });

          // A long prefill is not a failure. Report it under the thinking row
          // so the wait is legible instead of looking like a hang.
          stream.onSlow((notice) => {
            if (sessionToken !== generationSession) return;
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

        // Clean up streaming artifacts — but only if this generation still owns
        // them. On a supersede the new pipeline may already have installed its
        // own parser/stream; the superseder reset the shared state itself.
        // llmGenerationInFlight deliberately stays TRUE here: the reveal drain
        // and reply commit below still belong to this generation (the finally
        // clears it), so the choices stay up instead of flickering off.
        // isStreaming stays TRUE for the same reason: the paged typewriter is
        // still typing the buffer (or is about to, via finishLiveReveal), and
        // it lowers the flag when the last character lands. Dropping it here
        // flashed the status rail's "Thinking..." for a tick mid-reveal.
        if (epochAtStart === pipelineEpoch) {
          activeStreamParser = null;
          textReveal.onSkip = null;
          activeLlmStream = null;
          if ((streamDoneResult as StreamDonePayload | null)?.cancelled) isStreaming = false;
        }
      }

      // If story ended during LLM call, abort silently
      if (sessionToken !== generationSession) {
        console.log('[StoryPlayer] Generation aborted - story ended');
        return;
      }

      // Cancelled mid-stream, or superseded in the window between completion
      // and resume (choice pick / timer divert took over this scene). Whatever
      // partial text was displayed stays on screen, but the output is never
      // extracted, pushed to history, stored to memory, or scored.
      if ((streamDoneResult as StreamDonePayload | null)?.cancelled || epochAtStart !== pipelineEpoch) {
        console.log('[StoryPlayer] Generation superseded - discarding output');
        return;
      }

      // Log TTFT and KV cache stats for visibility
      if (streamDoneResult) {
        dialogueSlots.logStreamDiagnostics(streamDoneResult);
      }

      // Debug: log raw LLM response
      console.log("Raw LLM response:", fullResponse);

      // Extract dialogue from full JSON response (for metadata + canonical text)
      timer.startStep('extractDialogue');
      const dialogue = extractDialogue(fullResponse);
      const responseMeta = extractResponseMemoryMetadata(fullResponse);
      timer.endStep();

      // Ensure displayed text matches extracted dialogue (handles edge cases).
      // Clear the thinking row here too: on a speculation hit no token
      // callback ever ran, so it was never cleared mid-stream.
      thinkingSpeaker = null;
      currentText = dialogue;

      // Deferred bare-# shot: (mode C) — now that the line exists, pick the
      // image that matches its tone/intensity. Fired concurrently (not
      // awaited) so the reveal never waits on the selector; the epoch guard
      // drops the pick if the pipeline moves on first.
      if (pendingDialogueShot) {
        const shot = pendingDialogueShot;
        pendingDialogueShot = null;
        void resolveShot(dialogue, shot.speaker ?? info.speaker, epochAtStart);
      } else {
        // # media_per_line: (1.16) — the beat's opening line re-picks from the
        // speaker's reaction like every reply will. A bare # shot: on the beat
        // owns this one line (one swap per line); per_line owns the replies.
        reactToLine(info.speaker, dialogue, responseMeta, epochAtStart);
      }
      // Hand the authoritative text to the paged typewriter and wait until the
      // player has read (tapped through) every page. A speculation hit or a
      // reveal-after-generation reply had no live streaming, so this starts the
      // reveal from scratch; a normal live reply just finishes its buffer.
      await textReveal.finishLiveReveal(dialogue);

      // Superseded DURING the reveal (cancel-and-select click, timer divert):
      // whatever was revealed stays on screen, but an interrupted reply never
      // becomes history/memory — same contract as the mid-stream cancel above.
      if (epochAtStart !== pipelineEpoch) {
        console.log('[StoryPlayer] Generation superseded during reveal - discarding output');
        return;
      }

      // Log LLM response to transparency pane
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'llm',
        severity: 'safe',
        source: 'story_player',
        message: `Response: "${dialogue.slice(0, 40)}${dialogue.length > 40 ? '...' : ''}" (${dialogue.length} chars)`,
        details: {
          speaker: info.speaker,
          responseLength: dialogue.length,
        }
      });

      // The line was shown in full: record it (Recent Exchanges + memory,
      // together). The private thought rides along: the speaker's next prompt
      // shows it under this line as "💭 You are thinking: …", so the mood
      // behind the line carries forward instead of resetting each beat. The
      // scene is the one the beat was COLLECTED in — its # no_memory: /
      // # memory_store: and its # room:, not whatever knot the walk reached
      // before this generated.
      shownLines.commitCharacterLine({
        speaker: info.speaker || undefined,
        text: dialogue,
        beat: expandedBeat,
        internal: responseMeta.internal,
        expression: responseMeta.expression,
        stamp: beatSceneStamps.get(info),
      });

      timer.finish();
    } catch (e) {
      if (epochAtStart === pipelineEpoch) {
        activeStreamParser = null;
        textReveal.onSkip = null;
        activeLlmStream = null;
        thinkingSpeaker = null;
      }
      // Only show error if session is still valid and not superseded.
      // Never render the error itself as dialogue — it used to carry the
      // raw llama-server stderr tail. The engine-error dialog and the
      // Transparency Pane carry the real message (classified in Rust);
      // the text box gets a neutral placeholder.
      if (sessionToken === generationSession && epochAtStart === pipelineEpoch) {
        console.warn('[Dialogue] Generation failed:', e);
        currentText = '[The AI engine could not generate this dialogue.]';
        displayedText = currentText;
        isStreaming = false;
      }
    } finally {
      // This generation no longer owns the presentation — on EVERY exit
      // (normal, superseded return, error). Epoch-guarded so a stale pipeline
      // can never stomp the flag a successor generation has already raised.
      if (epochAtStart === pipelineEpoch) {
        llmGenerationInFlight = false;
      }
    }
  }

  // === MONOLOGUE FUNCTIONS ===
  // The whole subsystem (the one plan stream, the playout gate,
  // displayMonologueStatement, the interjection lanes,
  // generateMonologueAcknowledgment, advanceMonologue, endMonologue, the
  // session guards, and the advance re-entry latch) lives in
  // $lib/player/monologue; the pure plan/rubric/parser in
  // $lib/player/monologuePlan — see the createMonologue ctx wiring beside the
  // monologueState declaration.

  /**
   * Load media by tag using MediaService
   */
  // ── Unified media resolver ────────────────────────────────────────────────
  // The whole media controller — the resolver behind BOTH front doors
  // (# media: sticky tag and ~ media()), playlist state + cycling, the
  // # shot: selector, resolveAllowedFolders scoping, video/image handlers,
  // clearMediaState/clearNow, and the text-box placement machine's
  // imperative half — lives in $lib/player/mediaController (SPLIT-P6a).
  // The markup-facing media $state stays HERE
  // behind the ctx accessors, and the API destructure keeps every call site
  // (applyTagEffects, resetOnKnotChange, outfit fns, markup handlers)
  // byte-identical. The outfit callbacks re-point at the outfit controller
  // in SPLIT-P6b.
  const media = createMediaController({
    getEngine: () => engine,
    getStory: () => story,
    getMediaServiceInstance: () => mediaService,
    getCharacterSlots: () => characterSlots,
    getCharacter: () => character,
    getCurrentTags: () => currentTags,
    getDialogueBeat: () => dialogueBeat,
    getPipelineEpoch: () => pipelineEpoch,
    getCharacterForSpeaker: (speaker) => getCharacterForSpeaker(speaker),
    getActiveOutfitFolderForSlot: (slotName) => getActiveOutfitFolderForSlot(slotName),
    resolveOutfitSlot: (outfitFor, speaker) => resolveOutfitSlot(outfitFor, speaker),
    getCurrentImage: () => currentImage,
    setCurrentImage: (v) => { currentImage = v; },
    getCurrentVideo: () => currentVideo,
    setCurrentVideo: (v) => { currentVideo = v; },
    setMediaFailure: (v) => { mediaFailure = v; },
    setPreviousImage: (v) => { previousImage = v; },
    setCurrentTransition: (v) => { currentTransition = v; },
    getVideoStartTime: () => videoStartTime,
    setVideoStartTime: (v) => { videoStartTime = v; },
    getVideoEndTime: () => videoEndTime,
    setVideoEndTime: (v) => { videoEndTime = v; },
    getVideoLoopMode: () => videoLoopMode,
    setVideoLoopMode: (v) => { videoLoopMode = v; },
    getVideoLoopCount: () => videoLoopCount,
    setVideoLoopCount: (v) => { videoLoopCount = v; },
    getVideoElement: () => videoElement,
    setCurrentEffect: (v) => { currentEffect = v; },
    getCurrentFit: () => currentFit,
    setCurrentFit: (v) => { currentFit = v; },
    getMediaNaturalW: () => mediaNaturalW,
    setMediaNaturalW: (v) => { mediaNaturalW = v; },
    getMediaNaturalH: () => mediaNaturalH,
    setMediaNaturalH: (v) => { mediaNaturalH = v; },
    getTextPlacement: () => textPlacement,
    setTextPlacement: (v) => { textPlacement = v; },
    getSideColumnPx: () => sideColumnPx,
    setSideColumnPx: (v) => { sideColumnPx = v; },
    getLetterboxBandPx: () => letterboxBandPx,
    setLetterboxBandPx: (v) => { letterboxBandPx = v; },
    getPlacementPin: () => placementPin,
    getPlayerEl: () => playerEl,
    getPersistentMedia: () => persistentMedia,
    setPersistentMedia: (v) => { persistentMedia = v; },
    getMediaPlaylist: () => mediaPlaylist,
    setMediaPlaylistItems: (v) => { mediaPlaylist = v; },
    getMediaPlaylistIndex: () => mediaPlaylistIndex,
    setMediaPlaylistIndex: (v) => { mediaPlaylistIndex = v; },
    setLastLoadedStickyMedia: (v) => { lastLoadedStickyMedia = v; },
    reconcileTextCapacityAfterResize: () => textReveal.reconcileTextCapacityAfterResize(),
    refreshBackdrops: () => refreshBackdrops(),
  });
  const {
    rebuildMediaLibrary,
    setMediaPlaylist,
    displayMediaItem,
    cycleMedia,
    randomMedia,
    resolveAndApplyMedia,
    clearMediaState,
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoEnded,
    handleTransitionEnd,
    handleMediaError,
    handleImageLoad,
    schedulePlacementUpdate,
    resolveShot,
    reactToLine,
  } = media;

  // === FROSTED-PANE REFRESH ===
  // WebKit keeps a backdrop-filter's captured snapshot until the element's
  // compositing changes, so a same-size <img src> swap (or a video's first
  // frame) can leave the glass showing the PREVIOUS picture until a resize
  // relayouts it. Whenever new pixels land under the panes (the media
  // controller calls this from image load / video metadata / transition end
  // — every path that changes the picture — and the effect below covers
  // changes with no load event), drop each frosted element's backdrop-filter
  // for ONE frame and restore it. That destroys and recreates the backdrop
  // layer — what a pane resize does, and what fixed it by hand. A
  // `will-change` nudge (re-composite without recreating the layer) was
  // tried first and did NOT invalidate the capture. The single unblurred
  // frame is invisible at the default 1px blur.
  //
  // Panes are found by their `data-glass` marker — every element with a
  // backdrop-filter inside the player carries one (TextLayer's text box,
  // choices, inputs; the HUD bar and toasts; the timer overlay; the hamburger
  // menu; the death screen) — never by scanning computed styles: that walk
  // grew with the scene stack and ran on the main thread mid-typewriter on
  // every swap. The dev-mode audit below catches a frosted element that was
  // added without the marker.
  let backdropRefreshRaf = 0;
  function refreshBackdrops(): void {
    const root = playerEl;
    if (!root || backdropRefreshRaf) return;
    const panes = Array.from(root.querySelectorAll<HTMLElement>('[data-glass]'));
    if (import.meta.env.DEV) auditGlassMarkers(root);
    if (panes.length === 0) return;
    for (const el of panes) {
      el.style.setProperty('backdrop-filter', 'none');
      el.style.setProperty('-webkit-backdrop-filter', 'none');
    }
    backdropRefreshRaf = requestAnimationFrame(() => {
      backdropRefreshRaf = requestAnimationFrame(() => {
        backdropRefreshRaf = 0;
        for (const el of panes) {
          el.style.removeProperty('backdrop-filter');
          el.style.removeProperty('-webkit-backdrop-filter');
        }
      });
    });
  }

  // Dev-only audit (never runs in release): the computed-style scan the
  // refresh no longer does, at most once per 10 s, warning about any
  // backdrop-filter element that lacks `data-glass` — a stale-backdrop bug
  // waiting to be reported.
  let lastGlassAudit = 0;
  function auditGlassMarkers(root: HTMLElement): void {
    if (typeof getComputedStyle !== 'function') return;
    const now = Date.now();
    if (now - lastGlassAudit < 10_000) return;
    lastGlassAudit = now;
    const missing: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      if (el.hasAttribute('data-glass')) continue;
      const style = getComputedStyle(el);
      const filter =
        style.backdropFilter || (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter;
      if (filter && filter !== 'none') {
        missing.push(`${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).trim().replace(/\s+/g, '.') : ''}`);
      }
    }
    if (missing.length > 0) {
      console.warn(
        '[StoryPlayer] backdrop-filter elements without data-glass — their frosted backdrop will go stale on media swaps:',
        missing
      );
    }
  }

  // The picture under the glass can change WITHOUT an image load: a re-fired
  // # media: that resolves to the same file (same src → no load event) with a
  // new # media_effect:, or a # media_fit: change moving the image under the
  // panes. Recapture on those too (runs after the DOM update).
  $effect(() => {
    void currentEffect;
    void currentFit;
    refreshBackdrops();
  });

  // Container geometry: a ResizeObserver on .story-player sees window
  // resizes AND the transparency pane shrinking the element via
  // --transparency-pane-width (a window `resize` listener would miss that).
  $effect(() => {
    // jsdom (vitest) has no ResizeObserver; placement then stays 'overlay',
    // which is also the correct no-media default.
    if (!playerEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(schedulePlacementUpdate);
    ro.observe(playerEl);
    return () => {
      ro.disconnect();
      media.cancelPlacementRaf();
      if (backdropRefreshRaf) {
        cancelAnimationFrame(backdropRefreshRaf);
        backdropRefreshRaf = 0;
      }
    };
  });

  // --- HUD rail placement (pure rules in player/hudPlacement) ---
  // Text-layer pieces the bar must clear. The status rail spans the full
  // width but only its items are visible, so it contributes those.
  const HUD_OBSTACLE_SELECTOR = ':scope > :not(.status-rail), :scope > .status-rail .status-item';
  // The controller highlight on a HUD button freezes placement too.
  const hudFrozen = $derived(hudInteracting || ($padLit !== null && (hudBarEl?.contains($padLit) ?? false)));
  const hudBarShown = $derived(hudActions.length > 0 && !isEnd && !loading);
  const hudMode = $derived(hudPlacement?.mode ?? 'column');

  function updateHudPlacement(): void {
    const fresh = hudFreshPending;
    hudFreshPending = false;
    if (!playerEl || !hudBarEl) return;
    const pr = playerEl.getBoundingClientRect();
    const br = hudBarEl.getBoundingClientRect();
    const count = hudActions.length;
    const mode = hudPlacement?.mode ?? 'column';
    if (mode === 'column' && br.height > 0) {
      hudColumnCache = { count, x: br.left - pr.left, w: br.width, h: br.height };
    }
    // From a row the column isn't on screen: scale the last measured one to
    // the current action count (or estimate it before any measure).
    const perButton = hudColumnCache && hudColumnCache.count > 0
      ? (hudColumnCache.h + HUD_BUTTON_GAP_PX) / hudColumnCache.count
      : HUD_BUTTON_H_PX + HUD_BUTTON_GAP_PX;
    const column = {
      x: hudColumnCache?.x ?? HUD_TOP_INSET_PX,
      w: hudColumnCache?.w ?? 160,
      h: hudColumnCache && hudColumnCache.count === count
        ? hudColumnCache.h
        : Math.max(0, count * perButton - HUD_BUTTON_GAP_PX),
    };
    const obstacles: HudRect[] = textLayerEl
      ? Array.from(textLayerEl.querySelectorAll<HTMLElement>(HUD_OBSTACLE_SELECTOR)).map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left - pr.left, y: r.top - pr.top, w: r.width, h: r.height };
        })
      : [];
    const compact = typeof window.matchMedia === 'function' && window.matchMedia(HUD_COMPACT_QUERY).matches;
    const next = resolveHudPlacement({
      containerH: pr.height,
      compact,
      column,
      obstacles,
      topInset: HUD_TOP_INSET_PX,
      gap: HUD_GAP_PX,
      current: fresh ? null : hudPlacement,
      frozen: hudFrozen,
    });
    if (!hudPlacement || next.mode !== hudPlacement.mode || next.top !== hudPlacement.top) {
      hudPlacement = { mode: next.mode, top: next.top };
    }
    const rowPx = next.mode === 'bottom-row' && br.height > 0 ? Math.round(br.height) : null;
    if (rowPx !== hudBottomRowPx) hudBottomRowPx = rowPx;
    // A mode flip changes the bar's shape — re-measure once it has rendered.
    if (next.mode !== mode) scheduleHudPlacement(false);
  }

  function scheduleHudPlacement(fresh: boolean): void {
    if (fresh) hudFreshPending = true;
    if (hudRaf) return;
    hudRaf = requestAnimationFrame(() => {
      hudRaf = 0;
      updateHudPlacement();
    });
  }

  // Container resize (window, transparency pane) → fresh resolve: the only
  // path that can bring the bar back down.
  $effect(() => {
    if (!playerEl || !hudBarEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => scheduleHudPlacement(true));
    ro.observe(playerEl);
    return () => ro.disconnect();
  });

  // Text layer growing (choices appear) or the bar changing size (actions
  // added/removed) → ratchet resolve: can only push the bar up.
  $effect(() => {
    if (!hudBarEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => scheduleHudPlacement(false));
    ro.observe(hudBarEl);
    if (textLayerEl) ro.observe(textLayerEl);
    return () => {
      ro.disconnect();
      if (hudRaf) {
        cancelAnimationFrame(hudRaf);
        hudRaf = 0;
      }
    };
  });

  // A deferred move lands once the player lets go of the bar.
  $effect(() => {
    if (!hudFrozen && hudBarEl) scheduleHudPlacement(false);
  });

  // A new HUD set (actions cleared, then declared again) starts fresh.
  $effect(() => {
    if (hudActions.length === 0) {
      hudPlacement = null;
      hudBottomRowPx = null;
    }
  });

  // Media inputs: natural-size capture (img onload / video loadedmetadata),
  // fit changes, media clear (naturals nulled), future pin changes.
  $effect(() => {
    void mediaNaturalW;
    void mediaNaturalH;
    void currentFit;
    void placementPin;
    void textBoxPreferredHeightPx;
    schedulePlacementUpdate();
  });

  // Side placement measures the room left after all non-dialogue children.
  // A conditional status rail changes that budget without resizing the player,
  // so explicitly remeasure when the rail mounts or unmounts.
  $effect(() => {
    void statusRailVisible;
    schedulePlacementUpdate();
  });

  /**
   * Handle choice selection
   */
  async function selectChoice(index: number, autoFromGoal = false) {
    if (!engine || qteManager?.isActive()) return;

    // The player decided — the result of that decision comes first. Abort
    // helper work that was decorating the moment they just left: the wheel
    // fill for THIS input window and any background memory compaction. Both
    // re-arm on their own (fill: trigger effect; compaction: re-queue).
    cancelWheelFill();
    memoryRecall.interruptBackgroundWork();

    // A real choice click during an in-flight beat generation supersedes it:
    // abort the backend decode, keep whatever partial text is on screen, and
    // let the suspended pipeline exit silently. Tap-to-reveal never lands
    // here — plain taps go to handleClick/skipStreaming.
    // The same holds for a conversation reply (and the bystander interjection
    // behind it): with the buttons up during a reply, a pick mid-reply moves
    // the story on. Without the supersede the reply's reveal was unblocked by
    // the new walk and the cut-off line was recorded in full, in the scene the
    // player had already left.
    // And for the whole of a beat batch (flowState GENERATING), not only
    // while a stream is registered: a speculation hit reveals with no stream
    // at all (llmGenerationInFlight never rises), and a pick during that
    // reveal used to let the cut-off line through the same way.
    if (llmGenerationInFlight || conversationReplyInFlight || flowState === 'GENERATING') {
      supersedeActivePipeline(`choice selected during generation: "${(choices[index]?.text ?? '').slice(0, 40)}"`);
    }

    // Picking the exact choice a choice-speculation followed is the hit path
    // (generateDialogue consumes via key match on arrival). Any other pick —
    // or any pick while a timer speculation is in flight — kills it.
    if (speculation && !(speculation.source === 'choice' && speculation.choiceIndex === index)) {
      invalidateSpeculation(`choice #${index} picked, speculated ${speculation.source} -> ${speculation.destPath}`);
    }

    // Any choice resolves the deferred goal selection (this call may BE it, or
    // a manual pick that supersedes it). Clear so it can't fire again later.
    pendingGoalChoiceIndex = null;

    // Log to transparency pane. An auto-fired goal choice is the SYSTEM acting
    // on the player's typed input, not a manual pick — label it honestly.
    const choiceText = choices[index]?.text ?? '';
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'ink_engine',
      message: autoFromGoal
        ? `Goal detection auto-selected: "${choiceText.slice(0, 40)}${choiceText.length > 40 ? '...' : ''}"`
        : `Player chose: "${choiceText.slice(0, 40)}${choiceText.length > 40 ? '...' : ''}"`,
      details: { choiceIndex: index, fullText: choiceText, autoFromGoal }
    });

    // If in monologue, this is a breakout. The buttons are up for the whole
    // speech, so the pick can land while the opening walk is still suspended
    // inside beginMonologue (flowState ADVANCING) or a stream is registered:
    // tear the speech down, supersede that walk so it exits silently when it
    // resumes, and release the flow lock so this pick's advanceStory runs.
    if (monologueState.active) {
      breakOutOfMonologue();
      supersedeActivePipeline('choice picked during the monologue');
      if (flowState === 'ADVANCING') flowState = 'IDLE';
    }

    // Score before making the choice if scoring is active and conversation happened
    if (scoringConfig && !scoringAppliedForBeat && scoringConversation.length > 0) {
      await evaluateAndApplyScoring(scoringConfig, scoringConversation);
    }

    // Push the player's choice text to conversation history so the LLM knows
    // what was selected. Skip for auto-fired goal choices: the player's typed
    // input is already recorded as their utterance, and recording the choice
    // label too would duplicate it (e.g. a second "I understand").
    // Recorded as a choice (inputMode "choice"): Recent Exchanges can re-mark
    // a scene-changing pick as navigation (see the knot-change handler), and
    // every memory read path renders it as an action — `Player chose: "…"` —
    // never as something the player said aloud.
    if (choiceText && !autoFromGoal) {
      shownLines.commitPlayerLine({
        text: choiceText,
        inputMode: "choice",
        addressee: currentTags.speaker || undefined,
      });
    }

    // Log the pick so the Transparency Pane's Flow view shows navigation
    // (knot changes alone don't say WHY the story moved).
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'ink_engine',
      message: `Choice picked: "${choices[index]?.text ?? `#${index}`}"${currentKnot ? ` (in ${currentKnot})` : ''}`,
      details: { index, knot: currentKnot }
    });

    // Normal choice handling continues...
    engine.choose(index);
    choices = [];  // advanceStory snapshots this — a pick carries no buttons
    advanceStory();
  }

  /**
   * Handle player-line submission — typed free text, wheel say-segments AND
   * dictated speech ride this ONE pipeline (input_var capture, exchange
   * counting, memory, scoring, speculation invalidation all come along free).
   *
   * @param textOverride A wheel-selected line or a dictated transcript.
   *   Omitted = the bound free-text input (which is cleared on submit; a typed
   *   draft survives a wheel selection).
   * @param inputSource Recorded in the memory frame
   *   ("keyboard" | "wheel" | "voice").
   *
   * Flow: IDLE -> EVALUATING -> (GENERATING response) -> IDLE
   */
  /**
   * Write a player line into a # input_var: VAR (shared by the typed-reply
   * path and a monologue interjection). Logged to the Transparency Pane;
   * a failed set (undeclared VAR) warns and moves on.
   */
  function writeInputVar(variable: string, text: string): void {
    if (!engine) return;
    try {
      engine.setVariable(variable, text);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'input_var',
        message: `# input_var: captured player input into ${variable}`,
        details: { variable, length: text.length },
      });
    } catch (e) {
      console.warn(`[StoryPlayer] # input_var: failed to set ${variable}:`, e);
    }
  }

  /**
   * # on_reply: decide — judge a just-sent line against the conversation
   * beat's goals and, when one is met, play its stitch instead of the
   * ordinary reply ($lib/player/replyGoals has the contract).
   *
   *  'none'       no goal met — the caller carries on with the ordinary reply
   *  'routed'     the goal's stitch played (or the story left for another
   *               knot); the turn is settled
   *  'reply-owed' the stitch came straight back without anyone speaking —
   *               the caller answers the line, which is already recorded
   *  'superseded' the story moved on while the judge ran
   */
  async function routeReplyGoal(
    userInput: string,
    target: string | undefined,
    /** False for a line an # after_exchanges: cut held out of Recent
     *  Exchanges at submit — a goal that routes it puts it there after all. */
    lineInHistory: boolean,
  ): Promise<'none' | 'routed' | 'reply-owed' | 'superseded'> {
    if (!engine) return 'none';
    const sessionAtStart = generationSession;
    const epochAtStart = pipelineEpoch;

    // The judge is a short slot-1 call; the thinking row covers the wait.
    conversationReplyInFlight = true;
    thinkingSpeaker = target ?? null;
    let lastCharacterLine: string | undefined;
    for (let i = conversationHistory.length - 1; i >= 0 && !lastCharacterLine; i--) {
      if (conversationHistory[i].role === "assistant") lastCharacterLine = conversationHistory[i].content;
    }
    const verdict = await judgeReplyGoal(userInput, dialogueBeat.options, lastCharacterLine);
    if (generationSession !== sessionAtStart || pipelineEpoch !== epochAtStart || !engine) {
      return 'superseded';
    }
    if (!verdict.goal?.divert) return 'none';

    const conversationKnot = previousFlowLabel?.split('.')[0] ?? null;
    const parked: ParkedConversation = {
      location: dialogueBeatLocation,
      beat: dialogueBeat.beat ?? "",
      exchangeCount,
      playerLine: userInput,
      target,
      generationsAtRoute: beatGenerationsRun,
      scoringConversation: scoringConfig && !scoringAppliedForBeat
        ? [...scoringConversation, { role: "user", content: userInput, addressee: target }]
        : null,
    };

    // ownStep: a tags-only stitch that diverts back must still deliver its
    // own # beat: / # stat: instead of merging into the conversation's line.
    try {
      engine.jumpToKnot(verdict.goal.divert, { ownStep: true });
    } catch (e) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'on_reply',
        message: `Goal "${verdict.goal.label}" names "${verdict.goal.divert}", which is not a knot or stitch — ordinary reply instead`,
        details: { error: String(e) },
      });
      return 'none';
    }

    // The line was said, whichever scene answers it. It was recorded at
    // submit (memory always; Recent Exchanges unless a hard cut was owed) —
    // a goal answers the line in place of that cut, so it belongs in the
    // exchange the goal's scene sees.
    if (!lineInHistory) {
      pushConversationHistory({
        role: "user",
        content: userInput,
        addressee: target,
      });
    }

    const destinationKnot = engine.getCurrentStitchPath()?.split('.')[0] ?? null;
    if (conversationKnot && destinationKnot === conversationKnot) {
      // A detour inside the scene: park the conversation for its return.
      parkedConversation = parked;
    } else {
      // The goal leaves the scene: the conversation is over — judge it now,
      // before the destination's routing reads the score (as the hard cut does).
      parkedConversation = null;
      if (scoringConfig && !scoringAppliedForBeat && parked.scoringConversation) {
        scoringConversation = parked.scoringConversation;
        await evaluateAndApplyScoring(scoringConfig, scoringConversation);
        if (generationSession !== sessionAtStart || pipelineEpoch !== epochAtStart) return 'superseded';
      }
      inputDisabled = true;
    }

    parkedReplyOwed = false;
    flowState = 'IDLE';
    await advanceStory();
    if (generationSession !== sessionAtStart) return 'superseded';
    if (parkedReplyOwed) {
      parkedReplyOwed = false;
      return 'reply-owed';
    }
    return 'routed';
  }

  async function submitInput(
    textOverride?: string,
    inputSource: 'keyboard' | 'wheel' | 'voice' = 'keyboard'
  ) {
    // Defensive: `onclick={submitInput}` style handlers would pass an event.
    const override = typeof textOverride === 'string' ? textOverride : undefined;
    const userInput = (override ?? inputText).trim();
    if (!userInput || !engine) return;
    // The input stays mounted while a reply is in flight (player can type),
    // but submission waits until the turn is theirs again.
    if (!waitingForInput) return;

    // Typed text and dictation both come from the box, so both empty it. A
    // wheel pick leaves it alone — a half-typed draft survives choosing a
    // wheel line instead.
    if (override === undefined || inputSource === 'voice') inputText = "";
    waitingForInput = false;
    flowState = 'EVALUATING';

    // What they said goes into the box beneath the line they answered, so
    // they can scroll back through the exchange. Before the after_exchanges
    // cut below: a cut to a stitch in the same knot still shows it (a knot
    // change clears the stack as usual).
    stackCurrentUtterance();
    stackPlayerLine(userInput);

    // The player decided — free the GPU for their reply. The wheel fill for
    // this input window is moot (the window just closed), and a background
    // compaction can re-queue; a promoted first-seen recall also needs slot 2
    // NOW, not behind a half-done background job.
    cancelWheelFill();
    memoryRecall.interruptBackgroundWork();

    // # input_var: capture — the typed text ALSO lands in the named Ink VAR
    // (raw string) so the story can branch on it or feed it into expandable
    // tags ($var$), e.g. the showcase's Memory Desk writing a # memory_event:
    // from what the player asked to be remembered. One capture per tag.
    if (pendingInputVar) {
      writeInputVar(pendingInputVar, userInput);
      pendingInputVar = null;
    }

    // Player input changes the conversation history — any speculated beat's
    // prompt is now stale (its key would miss anyway; cancel to free decode).
    invalidateSpeculation(
      inputSource === 'wheel'
        ? 'player picked a wheel line'
        : inputSource === 'voice'
          ? 'player dictated a line'
          : 'player typed input'
    );

    // Capture the addressee once — $derived values must not be re-read across
    // the awaits below (tags can churn mid-flight).
    const target = effectiveSpeaker;
    interjectionFiredThisExchange = false;

    // Increment exchange count (StoryPlayer owns this now). One shared pool
    // per scene: sends count against max_exchanges regardless of addressee.
    exchangeCount++;
    sessionExchangeTimestamps.push(Date.now());

    // The line is on screen (stackPlayerLine above): record it — Recent
    // Exchanges and memory together (the memory half is skipped by
    // # no_memory: true / # memory_store: off). BEFORE the goal judge and the
    // after_exchanges cut below: both can leave without a reply, and a line
    // the player sent is still a line they said, whichever scene answers it —
    // the showcase's Memory Desk note went unrecorded when this lived on the
    // reply path only.
    //
    // One exception to "together": the line that triggers an
    // # after_exchanges: hard cut is remembered but NOT carried into Recent
    // Exchanges. The scene that takes over answers it from the captured
    // # input_var:, and the author clears that VAR when the request should
    // leave later prompts (the outfit-request handoff — pinned by
    // outfitRequestPromptPattern). A goal that routes the line instead puts
    // it back (routeReplyGoal).
    const hardCutOwed =
      !!dialogueBeat.afterExchanges && exchangeCount >= dialogueBeat.afterExchanges.count;
    shownLines.commitPlayerLine({
      text: userInput,
      inputMode: inputSource,
      addressee: target,
      history: !hardCutOwed,
    });

    // # on_reply: decide (conversation goals, 1.15): judge the line against
    // this beat's # option: goals BEFORE the character answers — and before
    // the hard cut, so a last line that meets a goal still counts. A turn-to
    // (the player addressing a bystander) is never judged: the goals belong
    // to the scripted speaker's scene, like # goal:.
    let lineAlreadyScored = false;
    if (dialogueBeat.onReplyDecide && !(target && currentTags.speaker && target !== currentTags.speaker)) {
      const outcome = await routeReplyGoal(userInput, target, !hardCutOwed);
      if (outcome === 'routed' || outcome === 'superseded') return;
      lineAlreadyScored = outcome === 'reply-owed';
    }

    // Check for after_exchanges hard cut BEFORE generating response
    if (dialogueBeat.afterExchanges && exchangeCount >= dialogueBeat.afterExchanges.count) {
      console.log(`[StoryPlayer] Hard cut after ${exchangeCount} exchanges -> ${dialogueBeat.afterExchanges.knot}`);

      // Score before hard cut if scoring is active (include final input)
      if (scoringConfig && !scoringAppliedForBeat) {
        if (!lineAlreadyScored) {
          scoringConversation = [...scoringConversation, { role: "user", content: userInput, addressee: target }];
        }
        await evaluateAndApplyScoring(scoringConfig, scoringConversation);
      }

      inputDisabled = true;
      engine.jumpToKnot(dialogueBeat.afterExchanges.knot);
      flowState = 'IDLE';
      await advanceStory();
      return;
    }

    // Update isPastMaxExchanges for nudging
    isPastMaxExchanges = dialogueSettings.maxExchanges !== -1 &&
                         exchangeCount >= dialogueSettings.maxExchanges;

    // Final allowed exchange in a scene with no Ink choices: the conversation
    // ends after this reply (scoring may still run). Unmount the input now so
    // nothing can be typed or queued during that window. Scenes WITH choices
    // keep the past-max "type or choose above" nudge behavior. inputDisabled
    // resets on the knot change that follows.
    if (isPastMaxExchanges && choices.length === 0) {
      inputDisabled = true;
    }

    // The last reply and the player's line are already stacked (above); show
    // "[name] is thinking" beneath them while the response generates. The
    // input stays mounted so the player can keep typing (Send re-enables when
    // the reply lands).
    conversationReplyInFlight = true;
    thinkingSpeaker = target ?? null;

    // (The player's line was recorded at submit — history and memory — ahead
    // of the goal judge and the after_exchanges cut.)

    // Track for scoring (beat-scoped history, separate from session-wide; a
    // line a goal detour handed back was added when it was routed).
    if (scoringConfig && !lineAlreadyScored) {
      scoringConversation = [...scoringConversation, { role: "user", content: userInput, addressee: target }];
    }

    // Generate response from whoever the player is addressing
    const speakerChar = getCharacterForSpeaker(target);
    if (target && speakerChar) {
      await generateResponseToInput(userInput, target);
    } else if (engine.canContinue()) {
      conversationReplyInFlight = false;
      thinkingSpeaker = null;
      flowState = 'IDLE';
      await advanceStory();
    } else {
      conversationReplyInFlight = false;
      thinkingSpeaker = null;
      flowState = 'IDLE';
    }
  }

  // The conversation-reply pipeline (generateResponseToInput,
  // maybeRunInterjection, generateInterjection) lives in
  // $lib/player/conversationReply (SPLIT-P8f). Prompt sections are pinned by
  // the outfitRequestPromptPattern canary; reply-UI $state stays here behind
  // the ctx accessors; textReveal / dialogueSlots / memoryRecall are passed
  // whole as ports.
  const conversationReply = createConversationReply({
    getEngine: () => engine,
    getCurrentTags: () => currentTags,
    getCharacterSlots: () => characterSlots,
    getPerSlotBeats: () => perSlotBeats,
    getGenerationSession: () => generationSession,
    getPipelineEpoch: () => pipelineEpoch,
    getDialogueBeat: () => dialogueBeat,
    getConversationHistory: () => conversationHistory,
    getIsMultiPartyScene: () => isMultiPartyScene,
    getAddressableSlots: () => addressableSlots,
    getChoices: () => choices,
    getExchangeCount: () => exchangeCount,
    getMaxExchanges: () => dialogueSettings.maxExchanges,
    getIsPastMaxExchanges: () => isPastMaxExchanges,
    getConversationPauseActive: () => conversationPauseActive,
    settlePausedConversation: (goalChoice) => settlePausedConversation(goalChoice),
    getScoringConfig: () => scoringConfig,
    getScoringConversation: () => scoringConversation,
    setScoringConversation: (v) => { scoringConversation = v; },
    getScoringAppliedForBeat: () => scoringAppliedForBeat,
    setScoringAppliedForBeat: (v) => { scoringAppliedForBeat = v; },
    getPendingGoalChoiceIndex: () => pendingGoalChoiceIndex,
    setPendingGoalChoiceIndex: (v) => { pendingGoalChoiceIndex = v; },
    getPendingProseLinesCount: () => pendingProseLines.length,
    getInputDisabled: () => inputDisabled,
    getInterjectionFiredThisExchange: () => interjectionFiredThisExchange,
    setInterjectionFiredThisExchange: (v) => { interjectionFiredThisExchange = v; },
    isMonologueActive: () => monologueState.active,
    setConversationReplyInFlight: (v) => { conversationReplyInFlight = v; },
    setThinkingSpeaker: (v) => { thinkingSpeaker = v; },
    setDisplaySpeakerOverride: (v) => { displaySpeakerOverride = v; },
    setIsStreaming: (v) => { isStreaming = v; },
    setDisplayedText: (v) => { displayedText = v; },
    setCurrentText: (v) => { currentText = v; },
    setActiveStreamParser: (v) => { activeStreamParser = v; },
    setActiveLlmStream: (v) => { activeLlmStream = v; },
    setPendingPlayerAcknowledgment: (v) => { pendingPlayerAcknowledgment = v; },
    setWaitingForContinue: (v) => { waitingForContinue = v; },
    setWaitingForInput: (v) => { waitingForInput = v; },
    setFlowState: (s) => { flowState = s; },
    textReveal,
    dialogueSlots,
    memoryRecall,
    getCharacterForSpeaker: (speaker) => getCharacterForSpeaker(speaker),
    getDisplayNameForSlot: (slotName) => getDisplayNameForSlot(slotName),
    getCharacterPromptForSpeaker: (speaker) => getCharacterPromptForSpeaker(speaker),
    effectiveMemoryScope: () => effectiveMemoryScope(),
    stampScene: (speaker) => shownLines.stampScene(speaker),
    commitCharacterLine: (line) => shownLines.commitCharacterLine(line),
    buildStatsSection: (speaker, speakerChar, identity) => buildStatsSection(speaker, speakerChar, identity),
    resolvePlayerIdentity: (speaker) => playerIdentity.resolveForSpeaker(speaker),
    getStandingDirection: (slotName) => getStandingDirection(slotName),
    shouldRevealAfterGeneration: () => shouldRevealAfterGeneration(),
    stackCurrentUtterance: () => stackCurrentUtterance(),
    showNextPendingProse: () => showNextPendingProse(),
    advanceStory: () => advanceStory(),
    focusInput: () => focusInput(),
    maybeStartSpeculation: () => { void maybeStartSpeculation(); },
    maybeAutosave: (reason) => { void settleSaves(reason); },
    reactToLine: (speaker, line, meta, epoch) => reactToLine(speaker, line, meta, epoch),
    evaluateAndApplyScoring: (config, conversation) => evaluateAndApplyScoring(config, conversation),
  });
  const { generateResponseToInput } = conversationReply;

  // maybeRunInterjection + generateInterjection live in
  // $lib/player/conversationReply (SPLIT-P8f) — internal to the reply
  // pipeline; nothing else calls them.

  /**
   * Handle keyboard input
   */
  function handleKeydown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    // Check if user is typing in an input field
    const activeEl = document.activeElement;
    const isTypingInInput = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;

    // Hide-UI toggle. Before the flowState guard so it
    // works mid-generation and mid-stream. Active QTEs never reach here:
    // handleQteKeydown is capture-phase and consumes Space as the A button.
    if (event.key === " " && !isTypingInInput) {
      event.preventDefault();
      toggleUiHidden();
      return;
    }

    // While hidden, all story input is disabled: advance keys only restore
    // the UI (clicks do the same in handleClick).
    if ($uiHidden) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        restoreUi();
      }
      return;
    }

    if ((flowState !== 'IDLE' || hudSandbox) && !isStreaming) return;

    if (event.key === "Enter" && !event.shiftKey) {
      // Enter in conversation input -> submit
      if (waitingForInput && inputText.trim()) {
        event.preventDefault();
        submitInput();
      } else if (isStreaming && !isTypingInInput) {
        event.preventDefault();
        textReveal.skipStreaming();
      // Enter outside input -> advance (but not if typing in input)
      } else if (waitingForContinue && !isTypingInInput) {
        event.preventDefault();
        if (monologueState.active) {
          void advanceMonologue();
        } else {
          resumeFromContinue();
        }
      } else if (monologueState.active && monologueState.autoAdvanceArmed && !isTypingInInput) {
        // Timed monologue: the gap is a timer — Enter never hurries it.
        event.preventDefault();
      } else if (conversationPauseActive && waitingForInput && !conversationReplyInFlight && !isTypingInInput) {
        // Enter outside the text field = Continue ▸ (the tap's keyboard twin).
        event.preventDefault();
        void endPausedConversation();
      }
    } else if (event.key === "Escape") {
      if (isStreaming) {
        textReveal.skipStreaming();
      }
    }
  }

  /**
   * Focus the input field
   */
  function focusInput() {
    // Input being requested auto-restores hidden UI. Every
    // `waitingForInput = true` site calls focusInput() right after.
    restoreUi();
    setTimeout(() => {
      inputElement?.focus();
    }, 100);
  }

  /**
   * Resume from a tap-to-continue pause, in document order: a parked beat
   * (prose preceded it) generates first; then queued post-beat prose plays
   * one line per tap; then a deferred goal choice fires; then the story
   * advances.
   */
  function resumeFromContinue() {
    waitingForContinue = false;
    if (deferredBeatGenerations) {
      void resumeDeferredBeat();
    } else if (pendingProseLines.length > 0) {
      void showNextPendingProse();
    } else if (pendingGoalChoiceIndex !== null) {
      // Auto-fire the deferred goal choice. Pass autoFromGoal so its label is
      // NOT recorded as a player line — the player's typed input already is.
      void selectChoice(pendingGoalChoiceIndex, true);
    } else if (pendingPauseGoalChoice !== null) {
      // A goal met before a `...`: its button exists only past the pause.
      const goalChoice = pendingPauseGoalChoice;
      pendingPauseGoalChoice = null;
      void (async () => {
        await advanceStory();
        const wanted = goalChoice.toLowerCase();
        const index = choices.findIndex(c => {
          const text = c.text.toLowerCase();
          return text.length > 0 && (text.includes(wanted) || wanted.includes(text));
        });
        if (index >= 0 && flowState === 'IDLE') await selectChoice(index, true);
      })();
    } else {
      void advanceStory();
    }
  }

  /**
   * A conversation a `...` was owed to has ended without the player choosing
   * to leave (out of exchanges, or the goal met): close the input and arm the
   * `...` tap. The tap clears the box like every `...` (consistent pause).
   */
  function settlePausedConversation(goalChoice?: string): void {
    conversationPauseActive = false;
    pendingPauseGoalChoice = goalChoice ?? null;
    conversationReplyInFlight = false;
    conversationInputReserved = false;
    waitingForInput = false;
    waitingForContinue = true;
    clearStackOnPauseResume = true;
    flowState = 'IDLE';
    void settleSaves('paused conversation settled');
  }

  /**
   * The player ends a `...` conversation early (Continue ▸, a tap outside
   * the input, the pad's accept button). Scores what was said FIRST — the
   * walk past the pause resets the scoring config on the next knot — then
   * moves on exactly like the `...` tap.
   */
  async function endPausedConversation(): Promise<void> {
    if (!conversationPauseActive || flowState !== 'IDLE' || !waitingForInput || conversationReplyInFlight) return;
    waitingForInput = false;
    conversationPauseActive = false;
    if (scoringConfig && !scoringAppliedForBeat && scoringConversation.length > 0) {
      await evaluateAndApplyScoring(scoringConfig, scoringConversation);
    }
    flowState = 'IDLE';
    clearStackOnPauseResume = true;
    resumeFromContinue();
  }

  /**
   * Generate a beat that was parked because authored prose preceded it in
   * its segment (the prose has been read; the player tapped). Mirrors the
   * conversation / max_exchanges: 0 logic at advanceAndCollect's generation
   * point — monologue beats are never parked.
   */
  async function resumeDeferredBeat(): Promise<void> {
    const gens = deferredBeatGenerations;
    deferredBeatGenerations = null;
    if (!gens || gens.length === 0 || !engine) {
      void advanceStory();
      return;
    }
    // The parked beat's prose stays on screen; the generated dialogue
    // streams in beneath it (same scene, same knot).
    stackCurrentUtterance();
    sameKnotContinuation = priorUtterances.length > 0;
    flowState = 'GENERATING';
    const epochAtStart = pipelineEpoch;
    const maxExchanges = dialogueSettings.maxExchanges;
    const shouldWaitForInput = maxExchanges === -1 || (maxExchanges > 0 && exchangeCount < maxExchanges);
    // Fresh choices before generating: the parked beat's prose already played,
    // so the engine sits at this stable point (cancel-and-select support).
    choices = engine.getChoices();
    choicesShownDuringGeneration = choices.some(c => c.text.trim().length > 0);
    await generateBatch(gens, shouldWaitForInput && !inputDisabled);
    if (hudSandbox) await hudSandboxSettled();
    if (pipelineEpoch !== epochAtStart) return;
    choices = engine.getChoices();
    isEnd = engine.isAtEnd();
    if (shouldWaitForInput) {
      if (!inputDisabled) {
        waitingForInput = true;
        conversationInputReserved = false;
        focusInput();
      }
      flowState = 'IDLE';
      void maybeStartSpeculation();
      return;
    }
    // max_exchanges: 0 — dialogue is on screen; a tap plays queued prose
    // (if any) or continues the story.
    waitingForContinue = true;
    waitingForInput = false;
    flowState = 'IDLE';
    void maybeStartSpeculation();
  }

  /**
   * Play the next queued post-beat prose line (authored text that shared a
   * segment with a beat, written after the beat tags). One line per tap;
   * when the queue runs dry, choices (if any) become the next stopping
   * point, otherwise the next tap advances the story.
   */
  async function showNextPendingProse(): Promise<void> {
    const line = pendingProseLines.shift();
    const lineScene = pendingProseScenes.shift();
    if (!line) {
      void advanceStory();
      return;
    }
    // Queued prose belongs to the same scene: keep earlier lines on screen
    // and stream the next beneath them.
    stackCurrentUtterance();
    const epochAtShow = pipelineEpoch;
    const sessionAtShow = generationSession;
    await textReveal.streamText(applyProseAttribution(line));
    // Shown in full (a tap that fills the line counts; a supersede or the
    // story ending mid-line does not): a quoted line was said by the speaker.
    if (pipelineEpoch === epochAtShow && generationSession === sessionAtShow) {
      commitQuotedProse(line, lineScene);
    }
    if (hudSandbox) await hudSandboxSettled();
    choices = engine?.getChoices() ?? [];
    isEnd = engine?.isAtEnd() ?? false;
    // Mirror the "..." pause handler: if real choices follow and nothing else
    // is queued, the menu is the stopping point — don't also ask for a tap.
    const choicesFollow = choices.some(c => c.text.trim().length > 0);
    // Draining the queue lands on a conversation stable point: reopen the
    // player's turn (mirrors the post-walk finalize) — queued prose must not
    // eat the input wait. This is the rules-briefing shape: generated list →
    // authored "Any questions?" → the player types a question or clicks the
    // skip button; without this the input never comes back after the prose.
    const conversationOpen =
      pendingProseLines.length === 0 && !isEnd &&
      dialogueSettings.type === "conversation" && !isPastMaxExchanges && !inputDisabled;
    waitingForContinue = pendingProseLines.length > 0 || (!choicesFollow && !conversationOpen);
    if (conversationOpen) {
      waitingForInput = true;
      focusInput();
    }
    flowState = 'IDLE';
  }

  /**
   * Handle click to advance/skip
   */
  function handleClick(event?: Event) {
    if (qteManager?.isActive()) return;
    // Hide-UI mode: while hidden, a click restores the UI and
    // is consumed — story advancing is fully disabled until the UI is back.
    if ($uiHidden) {
      restoreUi();
      return;
    }
    // The HUD buttons sit inside the click-to-advance area. A press is the
    // button's alone, never also a tap on the story.
    if (event?.target instanceof Element && event.target.closest('.hud-btn')) return;
    // A click that ends a text-selection drag (player copying dialogue) must
    // not advance. mousedown collapses any old selection before click fires,
    // so the next deliberate tap still advances normally.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    // A "▼ More" just withdrew because the reply ended with a short tail the
    // box grew to show: a tap this soon was aimed at that More, not at moving on.
    if (textReveal.isTapGuarded()) return;
    // Live paged typewriter (LLM replies). These run before the isStreaming and
    // flowState guards: the pipeline is suspended inside finishLiveReveal, and
    // the reveal tick keeps isStreaming toggling as it types.
    if (textReveal.hasPageOverflow()) {
      textReveal.advanceLivePage(); // ▼ More — condense this page, resume typing the next
      return;
    }
    if (textReveal.isLiveRevealRunning()) {
      textReveal.fillCurrentLivePage(); // still typing — fill the current page instantly
      return;
    }
    if (isStreaming) {
      textReveal.skipStreaming();
      return;
    }
    // Mid-page pagination tap: reveal the next page of the current utterance.
    // Runs before the flowState guard — the pipeline is still suspended inside
    // streamPaged (not IDLE) while it waits for this tap.
    if (textReveal.resumeParkedPageTap()) {
      return;
    }
    // Speaking is not idling. A tap (or the pointer-down that started the
    // hold) must not advance the story out from under a line the player is
    // still saying — that closes the turn mid-sentence and the finished words
    // have nowhere to go.
    if ($dictationActive) {
      return;
    }
    // hudSandbox: the engine is inside a HUD action knot, so advancing now
    // would walk that knot instead of the story.
    if (flowState !== 'IDLE' || hudSandbox) {
      return;
    } else if (waitingForContinue) {
      if (monologueState.active) {
        // Advance to next monologue statement
        void advanceMonologue();
      } else {
        // Normal continue — or fire a deferred goal-detection choice.
        resumeFromContinue();
      }
    } else if (monologueState.active && monologueState.autoAdvanceArmed) {
      // Timed monologue: the gap is a timer — a tap never hurries it.
    } else if (
      conversationPauseActive && waitingForInput && !conversationReplyInFlight &&
      !(event?.target instanceof Element && event.target.closest('.input-area'))
    ) {
      // A `...` follows this conversation: a tap on the story area or the
      // pad's accept button ends it, same as Continue ▸. Clicks inside the
      // input row (focusing the field, the mic, the To: selector) never do.
      void endPausedConversation();
    } else if (!monologueState.active && choices.length === 0 && !waitingForInput && !isEnd && engine?.canContinue()) {
      advanceStory();
    }
  }

  function isPresentationBlocked(): boolean {
    // The conversation-reply window never blocks: the kept text + the
    // in-box "[name] is thinking" row handle presentation instead. Same for
    // a reserved forthcoming input window and a within-knot continuation
    // (stitch move / idle-loop rotation) — the kept lines stay up and new
    // dialogue appends beneath them.
    return !monologueState.active &&
      !waitingForDialogueInput &&
      !isStreaming &&
      !conversationReplyInFlight &&
      !conversationInputReserved &&
      !sameKnotContinuation &&
      !pageWaiting &&
      (flowState === 'ADVANCING' || flowState === 'GENERATING' || flowState === 'EVALUATING');
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Theme tier of the CSS var chain (user > theme > app default): the
     --theme-* vars come from the active # theme: and fall through (null
     removes the directive) to the app defaults when unset. -->
<div
  bind:this={playerEl}
  class="story-player"
  class:is-ui-hidden={$uiHidden}
  class:wheel-open={wheelVisible && wheelOpen}
  class:hud-mode-bottom-row={hudBarShown && hudMode === 'bottom-row'}
  style:--hud-bottom-row-height={hudBottomRowPx != null ? `${hudBottomRowPx}px` : null}
  style:--user-text-box-alpha={userTextBoxAlpha ?? null}
  style:--user-text-box-blur={userTextBoxBlurPx != null ? `${userTextBoxBlurPx}px` : null}
  style:--theme-text-box-bg-rgb={themeCssVars['--theme-text-box-bg-rgb'] ?? null}
  style:--theme-text-box-alpha={themeCssVars['--theme-text-box-alpha'] ?? null}
  style:--theme-text-box-border={themeCssVars['--theme-text-box-border'] ?? null}
  style:--theme-text-box-border-width={themeCssVars['--theme-text-box-border-width'] ?? null}
  style:--theme-font-family={themeCssVars['--theme-font-family'] ?? null}
  style:--theme-font-color={themeCssVars['--theme-font-color'] ?? null}
  style:--theme-bg-pattern={themeCssVars['--theme-bg-pattern'] ?? null}
  style:--theme-bg-color={themeCssVars['--theme-bg-color'] ?? null}
  style:--theme-bg-border={themeCssVars['--theme-bg-border'] ?? null}
  style:--theme-bg-border-width={themeCssVars['--theme-bg-border-width'] ?? null}
  data-story-player
  onclick={handleClick}
  role="button"
  tabindex="0"
  onkeydown={(e) => e.key === 'Enter' && handleClick()}
  use:gestures={{
    onTwoFingerTap: toggleUiHidden,
    onEdgeSwipeFromRight: () => transparencyPaneVisible.set(true),
    // Long-press-and-drag arms ONLY while the wheel is eligible (the
    // recognizer checks for onLongPressDragStart at finger-down) — native
    // long-press behavior returns everywhere else.
    onLongPressDragStart: wheelVisible ? handleWheelDragStart : undefined,
    onLongPressDragMove: handleWheelDragMove,
    onLongPressDragEnd: handleWheelDragEnd,
    isEnabled: () => !qteManager?.isActive(),
  }}
>
  {#if loading}
    <LoadingScreen steps={loadSteps} resuming={!!resumeSlot} {waitingForEngine} />
  {:else if error}
    <ErrorScreen {error} {onExit} />
  {:else}
    <!-- Dismissible warning banner -->
    {#if warningMessage}
      <div class="warning-banner">
        <span>{warningMessage}</span>
        <button class="warning-dismiss" onclick={() => warningMessage = null}>✕</button>
      </div>
    {/if}

    <!-- Theme backdrop (background_color / background_pattern /
         background_border): sits under the media, shows through letterbox
         dead space when the media fit is 'contain' and fills the screen when
         no media is up. -->
    {#if themeCssVars['--theme-bg-color'] || themeCssVars['--theme-bg-pattern'] || themeCssVars['--theme-bg-border']}
      <div class="theme-backdrop" aria-hidden="true"></div>
    {/if}

    <!-- Background media — MediaLayer.svelte (SPLIT-P9a) -->
    <MediaLayer
      {currentVideo}
      {currentImage}
      {mediaFailure}
      {previousImage}
      {currentTransition}
      {currentFit}
      {currentEffect}
      {videoLoopMode}
      {videoEndTime}
      {themeCssVars}
      bind:videoElement
      {handleVideoLoadedMetadata}
      {handleVideoTimeUpdate}
      {handleVideoEnded}
      {handleTransitionEnd}
      {handleMediaError}
      {handleImageLoad}
    />

    <!-- Timer (non-top-right placements) & QTE overlays. The metronome pip and
         a top-right timer live in the top-right corner rail below, where they
         stack beneath the exit ✕ instead of overlapping it. The metronome's
         full-screen beat glow stays here at top level so it keeps its low
         global z-index (the pip would be trapped in the rail's stacking ctx). -->
    <TimerOverlay />
    <MetronomeOverlay part="flash" />
    <QteOverlay />

    <!-- ~ screen_flash(color, duration_ms): one-shot full-screen pulse on the
         metronome-glow z tier; {#key} restarts the animation on re-fire. -->
    {#if screenFlash}
      {#key screenFlash.key}
        <div
          class="screen-flash"
          style:background={screenFlash.color}
          style:animation-duration={`${screenFlash.durationMs}ms`}
          aria-hidden="true"
        ></div>
      {/key}
    {/if}

    <!-- HUD rail: action buttons + their toasts, placed together so the
         toasts always sit against the bar. Mode/top come
         from resolveHudPlacement; CSS in overlay-system.css §4. -->
    {#if hudBarShown || hudToasts.length > 0}
      <div
        class="hud-rail hud-mode-{hudMode}"
        class:hud-placed={hudPlacement?.mode === 'column'}
        style:--hud-top={hudPlacement?.mode === 'column' ? `${hudPlacement.top}px` : null}
      >
        {#if hudBarShown}
          <HudActionBar
            actions={hudActions}
            inFlight={hudActionInFlight}
            onActivate={activateHud}
            rejection={hudRejection}
            inputSuppressed={wheelVisible || $pendingSelectionMenu !== null}
            chordSuppressed={(wheelVisible && wheelOpen) || $pendingSelectionMenu !== null || $uiHidden || $activeOverlay !== null}
            mode={hudMode}
            bind:interacting={hudInteracting}
            bind:barEl={hudBarEl}
          />
        {/if}
        {#if hudToasts.length > 0}
          <HudToast toasts={hudToasts} />
        {/if}
      </div>
    {/if}

    <!-- Text overlay — the whole .text-layer subtree lives in
         TextLayer.svelte (SPLIT-P9c). Geometry elements + input drafts are
         bound so textReveal / the placement machine / focusInput keep
         reading the parent variables. -->
    <TextLayer
      {themeSpeakerLabelStyle}
      {textPlacement}
      {sideColumnPx}
      {letterboxBandPx}
      {textBoxEffectiveHeightPx}
      {textBoxHasHiddenTop}
      {displayedText}
      {isStreaming}
      {textStyles}
      {thinkingSpeaker}
      {pickingMedia}
      thinkingNotice={$generationStatus}
      {dockedBottomTimer}
      {priorUtterances}
      {priorUtteranceGroups}
      {showLiveSpeakerName}
      {liveSpeaker}
      {statusRailVisible}
      {showContinueStatus}
      {pageWaiting}
      {monologueState}
      {choices}
      {displayChoices}
      {llmGenerationInFlight}
      {choicesShownDuringGeneration}
      {sameKnotContinuation}
      {waitingForContinue}
      {dialogueSettings}
      {isPastMaxExchanges}
      {isPureChoiceScene}
      {flowState}
      {waitingForDialogueInput}
      {waitingForInput}
      {conversationReplyInFlight}
      {conversationInputReserved}
      {inputDisabled}
      {inputWheelOnly}
      {showAddresseeSelector}
      {effectiveSpeaker}
      {addressableSlots}
      {exchangeCount}
      turnLimit={dialogueSettings.type === "conversation"
        ? playerTurnLimit(dialogueSettings.maxExchanges, dialogueBeat.afterExchanges?.count)
        : null}
      conversationPause={conversationPauseActive}
      canEndConversation={conversationPauseActive && waitingForInput && !conversationReplyInFlight && flowState === 'IDLE'}
      endConversation={() => void endPausedConversation()}
      isEnd={isEnd && !deathScreenVisible}
      onExit={onEndExit ?? onExit}
      bind:textLayerEl
      bind:textBoxMainEl
      bind:textBoxScrollEl
      bind:measureEl
      bind:inputElement
      bind:inputText
      bind:interruptText
      {isPresentationBlocked}
      {getDisplayNameForSlot}
      {selectChoice}
      {submitInput}
      {submitMonologueInterrupt}
      {canSubmitMonologueInterrupt}
      {setActiveAddressee}
      {startTextBoxResize}
      {handleTextBoxResizeKey}
      {handleTextBoxScroll}
      resetIdleTimers={() => timerManager?.resetIdleTimers()}
    />

    <!-- Word wheel (P5b): mounts while the player's turn is open
         and the user chose wheel input (or the author forced wheel_only).
         Direct child of .story-player so its left-center anchor is the media
         area, not the bottom text band; hides with hide-UI like the rest of
         the text tier. Touch drags are fed in from the gesture layer. -->
    {#if wheelVisible && wheelAssembly && wheelDisplay && !$uiHidden && !isPresentationBlocked()}
      <WordWheel
        segments={wheelDisplay.segments}
        axes={{ x: wheelAssembly.spec.x, y: wheelAssembly.spec.y }}
        showAxes={wheelAssembly.spec.showAxes ?? false}
        colorCode={wheelAssembly.spec.colorCode ?? false}
        disabled={flowState === 'ADVANCING'}
        onSelect={onWheelSelect}
        touchAnchor={wheelTouchAnchor}
        externalHighlight={wheelTouchHighlight}
        onOpenChange={(open) => (wheelOpen = open)}
        onMeasure={(px) => (wheelSizePx = px)}
      />
    {/if}

    <!-- Top-right corner rail: persistent hamburger menu (took
         the exit ✕'s slot; Return to Title lives inside it) plus transient
         widgets (metronome pip, top-right timer) that stack beneath it
         instead of overlapping. Anchoring, stacking gap and compaction all
         come from overlay-system.css (.corner-rail); the rail sits inside
         .story-player so it slides left automatically when the transparency
         pane opens. -->
    <div class="corner-rail corner-top-right">
      <HamburgerMenu {onExit} onSaveLoad={() => (showSaveLoad = true)} />
      <MetronomeOverlay part="pip" />
      <TimerOverlay railSlot />
    </div>

    {#if showSaveLoad}
      <SaveLoadDialog
        {storyId}
        currentStoryHash={story?.content_hash ?? null}
        canSave={canSaveNow}
        onSave={handleSaveToSlot}
        onLoad={handleLoadFromSlot}
        onClose={() => (showSaveLoad = false)}
      />
    {/if}

    <!-- Selection-list overlay (# outfit_menu: and future pickers). The
         advance loop is parked on the store promise while this is mounted;
         its role="dialog" takes the pad (controller claim rules) and
         keeps A from advancing the story beneath it. -->
    {#if $pendingSelectionMenu}
      <SelectionList
        title={$pendingSelectionMenu.title}
        options={$pendingSelectionMenu.options}
        initialId={$pendingSelectionMenu.initialId}
        onConfirm={resolveSelectionMenu}
      />
    {/if}

    <!-- Death screen (# death:, Agentic Ink 1.7) — replaces "The End" when a
         death latched (TextLayer's isEnd is masked above). Every exit leaves
         the session: continue/restart remount via the parent, quit is the
         End screen's exit path. -->
    {#if deathScreenVisible && pendingDeath}
      <DeathScreen
        message={pendingDeath.message}
        hint={pendingDeath.hint}
        checkpoint={deathCheckpoint}
        onContinue={(slot) => onRequestResume?.(slot)}
        onRestart={() => onRequestResume?.(null)}
        onQuit={() => (onEndExit ?? onExit)?.()}
      />
    {/if}
  {/if}
</div>

<style>
  .story-player {
    position: fixed;
    top: 0;
    left: 0;
    right: var(--transparency-pane-width, 0);
    bottom: 0;
    background: #000;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    transition: right 0.2s ease;
  }

  /* Loading + error screens live in LoadingScreen.svelte /
     ErrorScreen.svelte (SPLIT-P9b); each spinner keyframe moved with its
     owner (`.thinking-spinner` went to TextLayer.svelte in P9c). */

  /* Warning banner */
  .warning-banner {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    z-index: var(--z-banner);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 1rem;
    background: rgba(180, 120, 0, 0.95);
    color: #fff;
    font-size: 0.9rem;
  }

  .warning-dismiss {
    background: none;
    border: none;
    color: #fff;
    font-size: 1.2rem;
    cursor: pointer;
    padding: 0 0.5rem;
    opacity: 0.8;
  }

  .warning-dismiss:hover {
    opacity: 1;
  }

  /* Media layer styles live in MediaLayer.svelte (SPLIT-P9a). */

  /* Theme backdrop (# background_color / # background_pattern /
     # background_border): under the media layer, so it fills the screen when
     no media is up and shows through 'contain' letterbox dead space. The
     pattern tiles at its natural size; the border is the same fixed-slice
     9-slice treatment as the text box. */
  .theme-backdrop {
    position: absolute;
    inset: 0;
    z-index: 0; /* .media-layer is 1, .text-layer 2 */
    pointer-events: none;
    background-color: var(--theme-bg-color, transparent);
    background-image: var(--theme-bg-pattern, none);
    background-repeat: repeat;
  }
  .theme-backdrop::after {
    content: "";
    position: absolute;
    inset: 0;
    /* Longhands only — see the .text-box::after shorthand note. */
    border-width: var(--theme-bg-border-width, 24px);
    border-style: solid;
    border-color: transparent;
    border-image-source: var(--theme-bg-border, none);
    border-image-slice: 33.34%;
    border-image-repeat: stretch;
  }

  /* ~ screen_flash(color, duration_ms): one-shot full-screen pulse. Same
     visual tier as the metronome beat glow; never intercepts input. The
     color and duration arrive inline from the handler. */
  .screen-flash {
    position: absolute;
    inset: 0;
    z-index: var(--z-screen-flash);
    pointer-events: none;
    animation-name: screen-flash-fade;
    animation-timing-function: ease-out;
    animation-fill-mode: both;
  }
  @keyframes screen-flash-fade {
    0% { opacity: 0.85; }
    100% { opacity: 0; }
  }

  /* ~ screen_shake(intensity, duration_ms): whole-player shake. Generalizes
     the QTE screen-shake pattern (QteOverlay.svelte) with author-controlled
     amplitude (--screen-shake-amp) and duration set by the handler. The
     shake class is added at RUNTIME (player/screenEffects.ts classList), so
     it must be :global-anchored — since P9a removed the media layer's
     interpolated class attr, a plain selector would be pruned as unused. */
  .story-player:global(.screen-effect-shake) {
    animation: screen-effect-shake var(--screen-shake-duration, 400ms) ease-out;
  }
  @keyframes screen-effect-shake {
    0%, 100% { transform: translate(0, 0); }
    15% { transform: translate(calc(var(--screen-shake-amp, 7px) * -1), calc(var(--screen-shake-amp, 7px) * 0.4)); }
    30% { transform: translate(var(--screen-shake-amp, 7px), calc(var(--screen-shake-amp, 7px) * -0.4)); }
    45% { transform: translate(calc(var(--screen-shake-amp, 7px) * -0.7), calc(var(--screen-shake-amp, 7px) * -0.3)); }
    60% { transform: translate(calc(var(--screen-shake-amp, 7px) * 0.5), calc(var(--screen-shake-amp, 7px) * 0.3)); }
    75% { transform: translate(calc(var(--screen-shake-amp, 7px) * -0.3), 0); }
    90% { transform: translate(calc(var(--screen-shake-amp, 7px) * 0.15), 0); }
  }
  /* reduce_motion (user setting or OS preference) disables the shake. */
  :global(html[data-reduce-motion]) .story-player:global(.screen-effect-shake) {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .story-player:global(.screen-effect-shake) {
      animation: none;
    }
  }

  /* The text layer's styles (box/scroll/choices/inputs/status/end screen,
     placement rules, high-contrast overrides, the 600px responsive block)
     live in TextLayer.svelte (SPLIT-P9c). */

  /* Hide-UI mode: `visibility`, not `display`, so the
     text box scroll position survives restore. Clicks fall through to the
     root handler, which while hidden only restores the UI — story advancing
     is fully disabled until the UI is back. HUD / timers / metronome pip
     hide via overlay-system.css; the hamburger menu and the transparency
     pane + traffic lights deliberately stay visible (a mouse way back out,
     and the transparency surface never hides). The .text-layer tail is
     :global since P9c moved the element into TextLayer.svelte (different
     scoping hash). */
  .story-player.is-ui-hidden :global(.text-layer) {
    visibility: hidden;
  }

  /* The persistent top-right button is now the hamburger menu
     (HamburgerMenu.svelte) — it inherits the same --exit-button-size
     footprint contract so compaction and the coarse-pointer 44px floor
     keep applying unchanged. */
</style>
