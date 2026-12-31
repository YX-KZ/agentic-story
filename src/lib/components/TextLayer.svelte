<script lang="ts">
  // The whole .text-layer subtree (SPLIT-P9c) — text box + kept transcript,
  // status rail, monologue breakout choices + interject input, main choices,
  // dialogue inputs, conversation input area, and the end screen — carved
  // out of StoryPlayer as ONE component: the monologue UI deliberately
  // reuses the standard .text-input/.send-button/.choices classes, so a
  // finer split would force those shared rules global. Markup and styles are
  // byte-identical; every referenced parent value arrives as a prop with the
  // same name, and the geometry elements + input drafts are $bindable so
  // textReveal / the placement machine / focusInput keep reading the parent
  // variables. WordWheel and the corner rail stay in StoryPlayer (outside
  // .text-layer). The parent keeps the hide-UI rule as
  // `.story-player.is-ui-hidden :global(.text-layer)`.

  import StyledText from "./StyledText.svelte";
  import DialogueTextInput from "./DialogueTextInput.svelte";
  import DictationButton from "./DictationButton.svelte";
  import { dictationActive, dictationState } from "$lib/dictation";
  import { timerProgress, formatTimerTime, timerUrgencyColor } from "$lib/timerFormat";
  import type { StyleMap } from "$lib/textMarkup";
  import type { StoryChoice, DialogueSettings } from "$lib/inkEngine";
  import type { MonologueState } from "$lib/player/monologue";
  import type { TimerState } from "$lib/timer";

  interface Props {
    // Geometry / theme
    themeSpeakerLabelStyle: string;
    textPlacement: string;
    sideColumnPx: number | null;
    letterboxBandPx: number | null;
    textBoxEffectiveHeightPx: number | null;
    textBoxHasHiddenTop: boolean;
    // Text box content
    displayedText: string;
    isStreaming: boolean;
    textStyles: StyleMap;
    thinkingSpeaker: string | null;
    /** An image is being picked for the next moment. With a thinkingSpeaker
     *  the row reads "[name] is thinking"; without one (narration) it reads
     *  "Setting the scene" — the wait is never blank. */
    pickingMedia?: boolean;
    /** Slow-generation status shown under the thinking indicator (null = quiet). */
    thinkingNotice: string | null;
    dockedBottomTimer: TimerState | null;
    priorUtterances: Array<{ speaker?: string; text: string }>;
    priorUtteranceGroups: Array<{ speaker?: string; player?: boolean; texts: string[] }>;
    showLiveSpeakerName: boolean;
    liveSpeaker: string | undefined;
    // Status rail
    statusRailVisible: boolean;
    showContinueStatus: boolean;
    pageWaiting: boolean;
    // Monologue
    monologueState: MonologueState;
    // Choices
    choices: StoryChoice[];
    displayChoices: StoryChoice[];
    llmGenerationInFlight: boolean;
    choicesShownDuringGeneration: boolean;
    sameKnotContinuation: boolean;
    waitingForContinue: boolean;
    dialogueSettings: DialogueSettings;
    isPastMaxExchanges: boolean;
    isPureChoiceScene: boolean;
    flowState: string;
    // Inputs
    waitingForDialogueInput: boolean;
    waitingForInput: boolean;
    conversationReplyInFlight: boolean;
    conversationInputReserved: boolean;
    inputDisabled: boolean;
    inputWheelOnly: boolean;
    showAddresseeSelector: boolean;
    effectiveSpeaker: string | undefined;
    addressableSlots: string[];
    exchangeCount: number;
    /** The player's reply budget here (# max_exchanges: capped by an
     *  # after_exchanges: cut); null = unlimited. Drives the counter. */
    turnLimit: number | null;
    /** A `...` follows this conversation (1.13): show Continue ▸. */
    conversationPause: boolean;
    /** Continue ▸ is live (the player's turn — not mid-reply). */
    canEndConversation: boolean;
    endConversation: () => void;
    // End screen
    isEnd: boolean;
    onExit?: () => void;
    // Bindables — parent-owned geometry elements + input drafts
    textLayerEl?: HTMLDivElement | null;
    textBoxMainEl?: HTMLDivElement | null;
    textBoxScrollEl?: HTMLDivElement | null;
    measureEl?: HTMLDivElement | null;
    inputElement?: HTMLInputElement | null;
    inputText?: string;
    interruptText?: string;
    // Parent callbacks
    isPresentationBlocked: () => boolean;
    getDisplayNameForSlot: (slotName: string) => string;
    selectChoice: (index: number) => void;
    submitInput: () => void;
    submitMonologueInterrupt: () => void;
    canSubmitMonologueInterrupt: () => boolean;
    setActiveAddressee: (slotName: string) => void;
    startTextBoxResize: (e: PointerEvent) => void;
    handleTextBoxResizeKey: (e: KeyboardEvent) => void;
    handleTextBoxScroll: () => void;
    resetIdleTimers: () => void;
  }

  let {
    themeSpeakerLabelStyle,
    textPlacement,
    sideColumnPx,
    letterboxBandPx,
    textBoxEffectiveHeightPx,
    textBoxHasHiddenTop,
    displayedText,
    isStreaming,
    textStyles,
    thinkingSpeaker,
    pickingMedia = false,
    thinkingNotice,
    dockedBottomTimer,
    priorUtterances,
    priorUtteranceGroups,
    showLiveSpeakerName,
    liveSpeaker,
    statusRailVisible,
    showContinueStatus,
    pageWaiting,
    monologueState,
    choices,
    displayChoices,
    llmGenerationInFlight,
    choicesShownDuringGeneration,
    sameKnotContinuation,
    waitingForContinue,
    dialogueSettings,
    isPastMaxExchanges,
    isPureChoiceScene,
    flowState,
    waitingForDialogueInput,
    waitingForInput,
    conversationReplyInFlight,
    conversationInputReserved,
    inputDisabled,
    inputWheelOnly,
    showAddresseeSelector,
    effectiveSpeaker,
    addressableSlots,
    exchangeCount,
    turnLimit,
    conversationPause,
    canEndConversation,
    endConversation,
    isEnd,
    onExit,
    textLayerEl = $bindable(null),
    textBoxMainEl = $bindable(null),
    textBoxScrollEl = $bindable(null),
    measureEl = $bindable(null),
    inputElement = $bindable(null),
    inputText = $bindable(""),
    interruptText = $bindable(""),
    isPresentationBlocked,
    getDisplayNameForSlot,
    selectChoice,
    submitInput,
    submitMonologueInterrupt,
    canSubmitMonologueInterrupt,
    setActiveAddressee,
    startTextBoxResize,
    handleTextBoxResizeKey,
    handleTextBoxScroll,
    resetIdleTimers,
  }: Props = $props();

  /** A push-to-talk hold is live: the transcript is streaming into the box. */
  const dictating = $derived($dictationState === "listening" || $dictationState === "finalizing");

  // Controller: no code here. The app's one navigator ($lib/input/
  // padNavigator, story-player root) reaches every button in this layer by
  // geometry; markup hooks only — the first choice is the default landing
  // (data-pad-default), and fields a pad can't type are data-pad-skip.

  /**
   * Split text into paragraphs on blank lines. Paragraphs render as separate
   * blocks with a small margin instead of a full pre-wrap blank line (see
   * `.para`). Single newlines stay as soft breaks inside a paragraph. Used by
   * the dialogueBody markup snippet; the reveal engine keeps its own copy.
   */
  function splitParas(text: string): string[] {
    return text.split(/\n{2,}/);
  }
</script>

<!-- Text overlay. speaker-label-* mirrors the active theme's
     speaker_label_style (inline is the unclassed default). -->
<div
  class="text-layer"
  bind:this={textLayerEl}
  class:speaker-label-banner={themeSpeakerLabelStyle === 'banner'}
  class:speaker-label-floating={themeSpeakerLabelStyle === 'floating'}
  class:speaker-label-none={themeSpeakerLabelStyle === 'none'}
  class:placement-side-right={textPlacement === 'side-right'}
  class:placement-letterbox-bottom={textPlacement === 'letterbox-bottom'}
  style:--side-column-width={sideColumnPx != null ? `${sideColumnPx}px` : null}
  style:--letterbox-band-height={letterboxBandPx != null ? `${letterboxBandPx}px` : null}
>
  {#snippet dockedTimerBar(timer: TimerState)}
    <!-- Docked bottom timer (# timer_position: bottom): a progress bar
         along the box's bottom edge for an at-a-glance read, plus the
         exact seconds tucked in the corner. Style tags don't apply
         here — this integrated form is always bar + number. Rendered in
         both the main text box AND the Thinking box, so a running timer
         never disappears while the LLM generates. -->
    <div class="docked-timer-track" aria-hidden="true">
      <div
        class="docked-timer-fill"
        style="width: {timerProgress(timer) * 100}%; background: {timerUrgencyColor(timer)};"
      ></div>
    </div>
    <div
      class="docked-timer-num"
      role="status"
      style="color: {timerUrgencyColor(timer)};"
      aria-label="{timer.name}: {formatTimerTime(timer)} remaining"
    >{formatTimerTime(timer)}</div>
  {/snippet}
  <!-- The ONE choice-button renderer. Every path that shows story choices
       (monologue breakout options, the main choice block) renders through
       here, so layout rules — the >6 compact grid, button geometry — can't
       drift between them. Callers keep their own visibility gates. -->
  {#snippet choiceList(list: StoryChoice[], onPick: (choice: StoryChoice) => void)}
    {@const grid = list.length > 6}
    <!-- The navigator lights these with `pad-focus` (global rule in
         routes/+page.svelte, painted only under controller modality) so play
         and menus light up alike; the first D-pad press lands on the first
         choice (data-pad-default). -->
    <div class="choices" class:choices-grid={grid}>
      {#each list as choice, i}
        <button
          class="choice-button"
          data-glass
          data-pad-default={i === 0 ? "" : undefined}
          data-pad-key="choice:{i}:{choice.text}"
          class:choice-button-grid={grid}
          onclick={(event) => {
            // Don't bubble to handleClick: a choice pick must never double
            // as a tap-to-reveal/advance.
            event.stopPropagation();
            onPick(choice);
          }}
        >
          <span class="choice-text">{choice.text}</span>
        </button>
      {/each}
    </div>
  {/snippet}
  <!-- Dialogue body: paragraphs (blank-line-separated) render as `.para`
       blocks with a small gap instead of a full pre-wrap blank line. The
       streaming cursor rides the last paragraph. -->
  {#snippet dialogueBody(text: string, streaming: boolean)}
    {@const paras = splitParas(text)}
    {#each paras as para, i (i)}
      <div class="para"><StyledText text={para} styles={textStyles} streaming={streaming && i === paras.length - 1} />{#if streaming && i === paras.length - 1}<span class="cursor">|</span>{/if}</div>
    {/each}
  {/snippet}
  {#if isPresentationBlocked()}
    <div
      class="text-box text-box-thinking"
      data-glass
      class:has-docked-timer={!!dockedBottomTimer}
      aria-live="polite"
    >
      <span>{thinkingSpeaker ? `${getDisplayNameForSlot(thinkingSpeaker)} is thinking...` : pickingMedia ? 'Setting the scene...' : 'Thinking...'}</span>
      {#if thinkingNotice}
        <span class="thinking-notice">{thinkingNotice}</span>
      {/if}
      {#if dockedBottomTimer}
        {@render dockedTimerBar(dockedBottomTimer)}
      {/if}
    </div>
  {:else}
    <div
      class="text-box text-box-main"
      data-glass
      class:has-docked-timer={!!dockedBottomTimer}
      bind:this={textBoxMainEl}
      style:--text-box-effective-max-height={textBoxEffectiveHeightPx ? `${textBoxEffectiveHeightPx}px` : null}
    >
      <!-- Drag (or focus + arrow keys) to resize the box's height cap.
           Focusable separator is the ARIA window-splitter pattern, which
           the linter doesn't recognize as interactive. Not in the side
           column: that column is dead space the box always fills, so a
           drag there would change nothing. -->
      {#if textPlacement !== 'side-right'}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="text-box-resize-handle"
        data-pad-skip
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize text box (drag or arrow keys)"
        tabindex="0"
        onpointerdown={startTextBoxResize}
        onkeydown={handleTextBoxResizeKey}
        onclick={(e) => e.stopPropagation()}
      ></div>
      {/if}
      <div
        class="text-box-scroll"
        class:has-hidden-top={textBoxHasHiddenTop}
        bind:this={textBoxScrollEl}
        onscroll={handleTextBoxScroll}
      >
        <!-- Offscreen probe: measures candidate page heights (same font /
             wrap as .dialogue) so streamPaged can bound pages to the box. -->
        <div class="dialogue measure-probe" bind:this={measureEl} aria-hidden="true"></div>
        <!-- Kept transcript: earlier lines stay readable while the next
             reply/interjection generates and streams in beneath them.
             Grouped by speaker run so the name shows once per run and the
             lines beneath it read as tight paragraphs. The player's own
             lines (typed, wheel, dictated) sit in the run under "You", so
             they can scroll back and see what they said. -->
        {#each priorUtteranceGroups as group, g (g)}
          <div class="prior-group" class:player-group={group.player}>
            {#if group.player}
              <div class="speaker-name player-name">You</div>
            {:else if group.speaker}
              <div class="speaker-name">{getDisplayNameForSlot(group.speaker)}</div>
            {/if}
            {#each group.texts as text, t (t)}
              <div class="dialogue prior-line">{@render dialogueBody(text, false)}</div>
            {/each}
          </div>
        {/each}
        {#if displayedText || isStreaming || priorUtterances.length === 0}
          {#if showLiveSpeakerName}
            <div class="speaker-name">{getDisplayNameForSlot(liveSpeaker!)}</div>
          {/if}
          <div class="dialogue">{@render dialogueBody(displayedText, isStreaming)}</div>
        {/if}
        {#if thinkingSpeaker || pickingMedia}
          <div class="thinking-row" aria-live="polite">
            <span class="thinking-spinner" aria-hidden="true"></span>
            <span>{thinkingSpeaker ? `${getDisplayNameForSlot(thinkingSpeaker)} is thinking` : 'Setting the scene'}</span>
            {#if thinkingNotice}
              <span class="thinking-notice">{thinkingNotice}</span>
            {/if}
          </div>
        {/if}
      </div>
      {#if dockedBottomTimer}
        {@render dockedTimerBar(dockedBottomTimer)}
      {/if}
    </div>
  {/if}

  {#if statusRailVisible}
    <div class="status-rail">
      <div class="status-slot">
        <!-- Click to continue indicator (for monologue mode) -->
        {#if showContinueStatus}
          <div class="continue-prompt status-item">
            <span class="continue-text">{pageWaiting ? 'More' : 'Click to continue'}</span>
            <span class="continue-arrow">▼</span>
            {#if monologueState.active}
              <span class="statement-counter">
                {monologueState.displayedIndex + 1} / {monologueState.maxStatements}
              </span>
            {/if}
          </div>
        {:else if monologueState.active}
          <!-- Monologue: the counter stays up for the WHOLE speech — while a
               line types, during a # gap:, while the next line generates —
               so the rail never collapses and the box never jumps. -->
          <div class="continue-prompt status-item">
            <span class="statement-counter">
              {Math.max(1, monologueState.displayedIndex + 1)} / {monologueState.maxStatements}
            </span>
          </div>
        {:else}
          <!-- Text is already up in the box and something is generating
               with no in-box indicator — feedback lives down here. -->
          <div class="status-hint status-item">Thinking...</div>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Breakout buttons: choices that share the monologue's segment (its
       tags ride them, no `...`) stay on screen for the WHOLE speech — while
       statement 1 generates, while a line types, during a gap, during an
       acknowledgment. A pick ends the speech on the spot (breakOut in
       player/monologue.ts). The hidden `+ []` fallthrough is filtered out.
       Same renderer as the main choice block — the monologue is not a
       different visual system — and never unmounted mid-speech, so a
       controller highlight keeps its place. -->
  {#if choices.filter(c => c.text.trim()).length > 0 && monologueState.active}
    {@render choiceList(choices.filter(c => c.text.trim()), (choice) => selectChoice(choice.index))}
  {/if}

  <!-- Free-text interrupt during monologue: the STANDARD input area
       (same classes/geometry as the conversation input — that branch is
       gated off while type is monologue, so exactly one renders). Stays
       MOUNTED for the whole monologue like the conversation input —
       drafting is always allowed; only the Send button gates (via
       canSubmitMonologueInterrupt) while a statement streams or an
       acknowledgment is in flight. -->
  {#if monologueState.active && monologueState.maxInterrupts > 0 && monologueState.interruptCount < monologueState.maxInterrupts}
    <!-- Child controls stop propagation so clicks don't trigger story advance -->
    <div class="input-area">
      <input
        type="text"
        bind:value={interruptText}
        placeholder="Interject..."
        class="text-input"
        data-pad-skip
        data-glass
        onclick={(e) => e.stopPropagation()}
        oninput={() => resetIdleTimers()}
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            submitMonologueInterrupt();
          }
        }}
      />
      <button
        class="send-button"
        onclick={(e) => {
          e.stopPropagation();
          submitMonologueInterrupt();
        }}
        onkeydown={(e) => e.stopPropagation()}
        disabled={!interruptText.trim() || !canSubmitMonologueInterrupt()}
      >
        Interject
      </button>
    </div>
    <!-- No separate "Preparing next line" text: the in-box thinking row
         (setThinkingSpeaker in advanceMonologue's wait) is the standard
         affordance while the next statement finishes generating. -->
  {/if}

  <!-- Show message when interrupt limit reached -->
  {#if monologueState.active && monologueState.maxInterrupts > 0 && monologueState.interruptCount >= monologueState.maxInterrupts}
    <div class="interrupt-exhausted">
      The speaker continues uninterrupted.
    </div>
  {/if}

  <!-- Choices - visibility controlled by show_choices setting -->
  <!-- Also auto-show for pure-choice scenes without explicit show_choices tag -->
  <!-- Gated on !waitingForContinue: at a "..." tap-to-continue pause, show ONLY
       the continue prompt, not the menu buttons. Otherwise both affordances
       render at once and the player can advance dialogue AND click a button. -->
  <!-- During a beat generation, choices stay live (cancel-and-select) IF
       they were refreshed for the current stable point (choicesShown
       DuringGeneration). Typewriter reveals of authored prose keep the
       old behavior: buttons hidden, tap reveals. -->
  {#if displayChoices.filter(c => c.text.trim()).length > 0 && (!isStreaming || (llmGenerationInFlight && choicesShownDuringGeneration) || sameKnotContinuation) && !waitingForContinue && (!isPresentationBlocked() || (llmGenerationInFlight && choicesShownDuringGeneration)) && !monologueState.active && (
    dialogueSettings.showChoices === "always" ||
    (dialogueSettings.showChoices === "after_max" && isPastMaxExchanges) ||
    isPureChoiceScene
  )}
    {@render choiceList(displayChoices.filter(c => c.text.trim()), (choice) => {
      // Snapshot buttons are visual continuity only — while the
      // engine is mid-walk it has no live choice to consume.
      if (choices.length === 0 || flowState === 'ADVANCING') return;
      selectChoice(choice.index);
    })}
  {/if}

  <!-- Dialogue input from the async external function dialogue_text() -->
  {#if waitingForDialogueInput && !isStreaming && !isPresentationBlocked()}
    <DialogueTextInput />
  {/if}

  <!-- Free conversation text input (conversation mode only, not monologue).
       Reserves its final layout once an upcoming input turn's real LLM
       stream begins, and stays mounted while a reply/interjection is in
       flight. Drafting is always allowed; Send enables only when the turn
       is actually ready (`waitingForInput`). -->
  <!-- `$dictationActive` joins the reservation flags for the same reason they
       exist: the gate keys off `waitingForInput`, which can flip to false
       WHILE the player is still speaking (the story advances, a timer fires).
       Without it the text box, the microphone and the live transcript all
       unmount mid-sentence, and the finished words land in a box that is no
       longer on screen. -->
  {#if (waitingForInput || conversationReplyInFlight || conversationInputReserved || $dictationActive) && !isPresentationBlocked() && !waitingForDialogueInput && dialogueSettings.type === "conversation" && !inputDisabled && !inputWheelOnly}
    <div class="input-area">
      {#if showAddresseeSelector}
        <label class="addressee-label" for="addressee-select">To:</label>
        <select
          id="addressee-select"
          class="addressee-select"
          data-glass
          aria-label="Who you are speaking to"
          value={effectiveSpeaker}
          onchange={(e) => setActiveAddressee((e.currentTarget as HTMLSelectElement).value)}
        >
          {#each addressableSlots as slotName (slotName)}
            <option value={slotName}>{getDisplayNameForSlot(slotName)}</option>
          {/each}
        </select>
      {/if}
      <!-- While dictating, the words stream straight into this box (appended
           to any typed draft) and it is read-only so typing can't fight the
           stream; the provisional styling clears once the transcript lands. -->
      <input
        type="text"
        bind:value={inputText}
        bind:this={inputElement}
        oninput={() => resetIdleTimers()}
        readonly={dictating}
        placeholder={dictating
          ? "Listening…"
          : isPastMaxExchanges ? "Type your response... (or choose above)" : "Type your response..."}
        class="text-input"
        data-glass
        data-pad-skip
        class:dictating
      />
      <DictationButton disabled={!waitingForInput} />
      <button
        class="send-button"
        data-pad-key="send"
        data-turn-ready={waitingForInput}
        onclick={() => submitInput()}
        disabled={!inputText.trim() || !waitingForInput}
      >
        Send
      </button>
      <!-- A `...` follows this conversation (Agentic Ink 1.13): the player
           may move on any time. Disabled while the character is replying. -->
      {#if conversationPause}
        <button
          class="continue-button"
          data-pad-key="continue"
          onclick={(e) => {
            e.stopPropagation();
            endConversation();
          }}
          disabled={!canEndConversation}
        >
          Continue ▸
        </button>
      {/if}
    </div>
    <!-- How many replies the player has left, from the very first turn
         (the budget is the scene's # max_exchanges:, cut short by an
         # after_exchanges:). Unlimited chats and the soft "or choose above"
         overflow show no count. -->
    {#if turnLimit !== null && turnLimit - exchangeCount > 0}
      <div class="exchange-counter" data-replies-left={turnLimit - exchangeCount}>
        {turnLimit - exchangeCount === 1 ? "Last reply" : `${turnLimit - exchangeCount} replies left`}
      </div>
    {/if}
  {/if}

  <!-- End screen -->
  {#if isEnd}
    <!-- A dialog: the controller navigator traps to it and lands on Exit. -->
    <div class="end-screen" role="dialog" aria-modal="true" aria-label="The End">
      <p>The End</p>
      <button data-pad-default onclick={onExit}>Exit</button>
    </div>
  {/if}
</div>

<style>
  /* Text layer */
  .text-layer {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 2;
    padding: 1rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    /* One knob for the text column width: .text-box, .choices, .input-area
       all cap to this (each keeps margin: 0 auto).
       Side placement overrides it to fill its measured column. */
    --text-content-max-width: 800px;
    /* Primary font chain: user override (Settings > Text) > story theme >
       app font. Form controls do NOT inherit it on their own (browsers give
       them system-ui) — the rule below makes them. */
    font-family: var(--user-font-family, var(--theme-font-family, inherit));
  }

  /* Every control in the text layer — choices, the conversation input, the
     monologue Interject box, the addressee select — speaks in the same font
     as the dialogue. Family only: each control keeps its own size. */
  .text-layer :global(:is(button, input, textarea, select)) {
    font-family: inherit;
  }

  /* --- P3 media-aware placement --- */
  /* Pillarboxed media: the text column moves into the right dead-space band.
     Width comes from the placement machine (--side-column-width = measured
     pillar width); the column is full height with content bottom-anchored.
     No transition between placements v1 — auto↔px `left` can't interpolate,
     and flips ride media changes that already carry the motion. */
  .text-layer.placement-side-right {
    left: auto;
    top: 0;
    width: var(--side-column-width, 340px);
    --text-content-max-width: none;
    justify-content: flex-end;
    /* Clear the top-right corner rail (exit ✕ / timers, overlay-system.css)
       instead of sliding under it. */
    padding-top: calc(var(--exit-button-size, 40px) + 1.5rem);
  }
  /* The side column can spend nearly all vertical room left after status,
     choices, and input. JS resolves the exact measured cap; this fallback is
     only for the first pre-measure frame. The resize handle remains available
     so an explicit user preference is honored in every placement. */
  .text-layer.placement-side-right .text-box-main {
    --text-box-default-cap: calc(100% - 8rem);
  }
  .text-layer.placement-side-right .choices {
    max-height: 35vh;
  }

  /* Letterboxed media: geometry is the classic bottom anchor, but the box's
     DEFAULT cap pulls into the dead band so the text sits on the theme
     backdrop instead of the media (6rem allowance ≈ layer padding + status
     rail + gaps; 96px floor = TEXT_BOX_MIN_HEIGHT so the box stays readable
     near the exit threshold). A user drag cap still wins; overflow past the
     band extends over the media exactly like the overlay default. */
  .text-layer.placement-letterbox-bottom .text-box-main {
    --text-box-default-cap: max(calc(var(--letterbox-band-height, 20vh) - 6rem), 96px);
  }

  .text-box {
    /* Background color/alpha + backdrop blur resolution: user setting >
       story theme > app default (black / 0.25 / 1px — light-touch chrome;
       the default-on text drop shadow carries legibility). The user opacity
       slider REPLACES the theme alpha (never multiplies). Alpha is in the
       background color, not element opacity, so text stays fully opaque at
       any slider value. Blur is a separate control — it fogs the media behind
       the box independently of the alpha (themes have no blur property; that
       chain is user > app default only). */
    --text-box-bg-rgb: var(--theme-text-box-bg-rgb, 0 0 0);
    --text-box-bg-alpha: var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25));
    --text-box-blur: var(--user-text-box-blur, 1px);
    --text-box-frame-width: var(--theme-text-box-border-width, 0px);
    border-radius: 8px;
    box-sizing: border-box;
    border: var(--text-box-frame-width) solid transparent;
    border-image: var(--theme-text-box-border, none) 33.34% / var(--text-box-frame-width) / 0 stretch;
    background: rgb(var(--text-box-bg-rgb) / var(--text-box-bg-alpha));
    /* Every element with a backdrop-filter inside the player carries
       `data-glass` in its markup: StoryPlayer's refreshBackdrops() nudges
       those when the picture under them changes (WebKit otherwise keeps the
       previous picture under the glass). A frosted element without the
       marker shows a stale backdrop — the dev-mode audit warns about it. */
    backdrop-filter: blur(var(--text-box-blur));
    padding: 1.25rem;
    max-width: var(--text-content-max-width);
    margin: 0 auto;
    width: 100%;
    /* Anchor + own stacking context for the theme chrome layers. */
    position: relative;
    isolation: isolate;
  }

  .text-box > * {
    position: relative;
    z-index: 2;
  }

  /* The main dialogue box: capped height (default 20% of the viewport,
     resizable via the top handle), scrolls inside instead of growing
     forever as the kept transcript accumulates. */
  .text-box-main {
    display: flex;
    flex-direction: column;
    /* Adaptive cap: measured user/placement/safe-space result > placement
       fallback > app default. The 10rem pre-measure floor prevents a short
       viewport's 20vh from collapsing below a useful nameplate + text area. */
    max-height: calc(var(--text-box-effective-max-height, max(var(--text-box-default-cap, 20vh), 10rem)) + var(--text-box-frame-width) + var(--text-box-frame-width));
    padding: 0;
    /* Positioning context + clipping so the docked bottom timer's bar follows
       the box's rounded corners. The max-height includes the frame thickness
       so thick border art does not steal the text scroll area's 20vh budget. */
    position: relative;
    overflow: hidden;
  }

  /* Reserve a little room at the bottom so the docked timer's bar/number don't
     sit on top of the last line of dialogue. */
  .text-box-main.has-docked-timer .text-box-scroll {
    padding-bottom: 1.4rem;
  }

  /* --- Docked bottom timer (# timer_position: bottom) --- */
  .docked-timer-track {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 5px;
    background: rgba(255, 255, 255, 0.14);
    z-index: 3;
  }

  .docked-timer-fill {
    position: absolute;
    /* Anchored RIGHT so the remaining-time bar empties from the left: the left
       end (100%/start) is consumed first and the fill recedes toward the right
       end (0%). Flip to `left: 0` to drain the other way. */
    right: 0;
    bottom: 0;
    height: 5px;
    transition: width 0.15s linear;
  }

  .docked-timer-num {
    position: absolute;
    right: 0.75rem;
    bottom: 0.4rem;
    z-index: 4;
    font-size: 0.85rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.03em;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9), 0 0 2px rgba(0, 0, 0, 0.9);
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .docked-timer-fill {
      transition: none;
    }
  }

  /* Settings > Reduce Motion mirrors the OS-level preference */
  :global(html[data-reduce-motion]) .docked-timer-fill {
    transition: none;
  }

  .text-box-resize-handle {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    /* Generous hit area: near-misses land on this element (which swallows
       the click) instead of bubbling to the story-advance handler. */
    padding: 0.75rem 0 0.5rem;
    margin-top: -0.35rem;
    cursor: ns-resize;
    touch-action: none;
  }

  .text-box-resize-handle::before {
    content: "";
    width: 44px;
    height: 4px;
    border-radius: 2px;
    background: #4c566a;
    transition: background 0.2s;
  }

  .text-box-resize-handle:hover::before {
    background: #88c0d0;
  }

  .text-box-scroll {
    overflow-y: auto;
    min-height: 0;
    padding: 0 1.25rem 1.25rem;
    /* The styled scrollbar below takes layout width. Without a reserved
       gutter, kept lines that start the box scrolling narrow the text by its
       width mid-reveal: a block measured at full width rewraps one line
       taller and its top line is cut. Reserve the gutter always so the
       measured width IS the rendered width (measurePageHeight subtracts it
       itself where scrollbar-gutter is unsupported). */
    scrollbar-gutter: stable;
  }

  /* Paragraphs within a dialogue block: a small gap instead of the full blank
     line a raw `\n\n` would make under pre-wrap. Single newlines inside a
     paragraph stay as soft breaks. */
  .para {
    white-space: pre-wrap;
    margin-bottom: 0.45em;
  }
  .para:last-child {
    margin-bottom: 0;
  }

  /* Offscreen pagination probe: laid out (so scrollHeight is real) but never
     visible and out of flow. Inherits .dialogue metrics for accurate wrapping;
     min-height is reset so an empty/short candidate measures honestly. */
  .measure-probe {
    position: absolute;
    left: -9999px;
    top: 0;
    visibility: hidden;
    pointer-events: none;
    min-height: 0;
    height: auto;
  }
  /* The probe's `.para` children are created in script (measurePageHeight),
     so they lack this component's scoping class and the scoped `.para` rule
     above never reached them: every paragraph gap went unmeasured and a
     multi-paragraph page rendered ~0.45em per gap taller than planned (the
     box scrolled instead of fitting). Same metrics, reached via :global. */
  .measure-probe :global(.para) {
    white-space: pre-wrap;
    margin-bottom: 0.45em;
  }
  .measure-probe :global(.para:last-child) {
    margin-bottom: 0;
  }

  /* Soft top fade so earlier (scrolled-off) kept lines recede into the box
     edge — visual context for "there's more above". Only applied once content
     is actually scrolled up (toggled in handleTextBoxScroll). */
  .text-box-scroll.has-hidden-top {
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 1.4rem);
    mask-image: linear-gradient(to bottom, transparent 0, black 1.4rem);
  }

  .text-box-scroll::-webkit-scrollbar {
    width: 6px;
  }

  .text-box-scroll::-webkit-scrollbar-thumb {
    background: #4c566a;
    border-radius: 3px;
  }

  .text-box-thinking {
    color: #88c0d0;
    font-size: 0.95rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    text-align: center;
    animation: pulse-subtle 2s ease-in-out infinite;
  }

  /* Keep a docked timer visible while Thinking: same absolute bar/number as
     the main box, so it needs the positioning context + corner clipping and
     room below the label. */
  .text-box-thinking.has-docked-timer {
    position: relative;
    overflow: hidden;
    padding-bottom: 1.8rem;
  }

  .speaker-name {
    font-weight: 600;
    color: #88c0d0;
    margin-bottom: 0.5rem;
    font-size: 0.9rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .dialogue {
    /* Theme font color (# font_color) > app default. */
    color: var(--theme-font-color, #eceff4);
    /* User font size (Settings > Text) is the dialogue base; ui_scale
       handles everything else via the root font-size. */
    font-size: var(--user-font-size, 1.1rem);
    line-height: 1.6;
    min-height: 1.6em;
    white-space: pre-wrap; /* Preserve newlines in accumulated text */
    /* Chiseled drop shadow (Settings > Text, on by default): text carries
       its own legibility so the box opacity/blur can go lower. */
    text-shadow: var(--user-text-shadow, none);
  }

  .speaker-name {
    text-shadow: var(--user-text-shadow, none);
  }

  /* Theme speaker_label_style (# speaker_label_style).
     `inline` is the unclassed default above; `none` hides the nameplate;
     `banner` runs a full-width bar across the box top; `floating` lifts the
     name into a pill riding the box edge. */
  .speaker-label-none .speaker-name {
    display: none;
  }
  .speaker-label-banner .speaker-name {
    display: block;
    margin: 0 -1.25rem 0.75rem;
    padding: 0.35rem 1.25rem;
    background: rgb(var(--text-box-bg-rgb, 0 0 0) / 0.55);
    border-bottom: 1px solid rgba(255, 255, 255, 0.18);
  }
  .speaker-label-floating .speaker-name {
    display: inline-block;
    align-self: flex-start;
    padding: 0.15rem 0.75rem;
    border-radius: 999px;
    background: rgb(var(--text-box-bg-rgb, 0 0 0) / 0.8);
    border: 1px solid rgba(255, 255, 255, 0.25);
    transform: translateY(-0.35rem);
  }

  /* High contrast: solid surfaces, no transparency/blur.
     Wins over the user opacity/blur sliders AND story themes by design. */
  :global(html.high-contrast) .text-box {
    --text-box-frame-width: 0px;
    background: #000000;
    backdrop-filter: none;
    border: 2px solid #ffffff;
    border-image: none;
  }
  :global(html.high-contrast) .dialogue {
    color: #ffffff;
  }
  :global(html.high-contrast) .choice-button,
  :global(html.high-contrast) .addressee-select,
  :global(html.high-contrast) .text-input,
  :global(html.high-contrast) .end-screen {
    background: #000000;
    border-color: #ffffff;
    backdrop-filter: none;
  }

  .status-rail {
    height: 2.5rem;
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }

  /* Status labels take the same chiseled shadow as the dialogue (Settings >
     Text Drop Shadow, on by default). The rail, the reply counter and the
     interrupt notice float straight on the scene image with no backing, and
     would otherwise get lost in bright photos; the in-box thinking lines
     match the dialogue beside them. */
  .status-rail,
  .exchange-counter,
  .interrupt-exhausted,
  .text-box-thinking,
  .thinking-row {
    text-shadow: var(--user-text-shadow, none);
  }

  .status-slot {
    width: 100%;
    height: 2.5rem;
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }

  .status-item {
    box-sizing: border-box;
    height: 2.5rem;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }

  .status-hint {
    font-size: 0.75rem;
    color: #d8dee9;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    opacity: 0.8;
    animation: pulse-subtle 2s ease-in-out infinite;
    pointer-events: none;
    margin: 0;
  }

  .cursor {
    animation: blink 0.7s infinite;
    color: #88c0d0;
  }

  @keyframes blink {
    0%, 50% { opacity: 1; }
    51%, 100% { opacity: 0; }
  }

  /* Choices */
  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    /* The list scrolls (overflow-y below), and a scroll container clips
       everything past its padding box — including the controller highlight
       ring (.pad-focus: 3px outline at 3px offset + 6px glow), which got its
       top/left edges sliced off. A --choice-ring-room gutter gives the ring
       room; content-box sizing keeps the button column exactly as wide as
       the text box, and the negative margins + align-self: center put it
       back where it was (centering holds even when the gutter overhangs a
       narrow layer, unlike auto margins). */
    --choice-ring-room: 6px;
    box-sizing: content-box;
    padding: var(--choice-ring-room);
    margin: calc(-1 * var(--choice-ring-room)) 0;
    align-self: center;
    max-width: var(--text-content-max-width);
    width: 100%;
    max-height: 50vh;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: rgba(136, 192, 208, 0.4) transparent;
  }

  /* Grid layout for many choices (>6) */
  .choices-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 0.4rem;
  }

  .choice-button {
    /* Follows the user text-box opacity/blur sliders (app default when
       unset) so every text-layer surface dims/clears together; the user
       text shadow keeps labels legible over a near-clear button. */
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25)));
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 1rem 1.5rem;
    border-radius: 6px;
    font-size: 1rem;
    cursor: pointer;
    transition: all 0.2s;
    text-align: left;
    backdrop-filter: blur(var(--user-text-box-blur, 1px));
    overflow: hidden;
    /* overflow:hidden drops the flex min-height to 0, so without this a
       long list in the height-capped .choices column crushes every button
       (clipped labels) instead of scrolling. */
    flex-shrink: 0;
    text-shadow: var(--user-text-shadow, none);
  }

  /* Compact grid buttons */
  .choice-button-grid {
    padding: 0.6rem 0.8rem;
    font-size: 0.9rem;
  }

  .choice-text {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: none;
  }

  /* Unclip a long label for the button being aimed at: mouse hover, or the
     controller highlight (.pad-focus, scoped like its ring in +page.svelte so
     a stale class never expands a label for mouse/touch users). :global —
     the navigator adds the class at runtime, so Svelte can't see it in the
     markup and would prune the rule. */
  .choice-button:hover .choice-text,
  :global(:root[data-input-method="controller"]) .choice-button:global(.pad-focus) .choice-text {
    overflow: visible;
    white-space: normal;
    word-break: break-word;
  }

  .choice-button:hover {
    background: rgba(136, 192, 208, 0.2);
    border-color: #88c0d0;
  }

  .choice-button:focus {
    outline: 2px solid #88c0d0;
    outline-offset: 2px;
  }

  /* Input area */
  .input-area {
    display: flex;
    gap: 0.5rem;
    max-width: var(--text-content-max-width);
    margin: 0 auto;
    width: 100%;
  }

  /* Kept transcript: earlier utterances above the active one, at full
     brightness — the only fade is the scroll mask where lines leave the top
     of the box (.has-hidden-top). Grouped by speaker run — a small gap
     between runs, no divider line (the once-per-run nameplate carries the
     separation). */
  .prior-group {
    margin-bottom: 0.55rem;
  }

  /* Paragraphs within a kept speaker run: tight, no reserved 1.6em min-height
     so several stacked lines don't each cost a blank line of slack. */
  .prior-line.dialogue {
    min-height: 0;
    margin-bottom: 0.2rem;
  }
  .prior-line.dialogue:last-child {
    margin-bottom: 0;
  }

  /* The player's own lines: set apart by an indent and a thin accent rule
     rather than a different color, so they read as part of the exchange,
     not as UI. The "You" label stays a small inline label whatever the
     theme's speaker_label_style — it isn't a character nameplate. */
  .player-group {
    padding-left: 0.75rem;
    border-left: 2px solid rgba(136, 192, 208, 0.45);
  }
  .player-group .prior-line.dialogue {
    opacity: 0.85;
  }
  .speaker-label-banner .player-name,
  .speaker-label-floating .player-name {
    display: block;
    margin: 0 0 0.35rem;
    padding: 0;
    background: none;
    border: none;
    border-radius: 0;
    transform: none;
  }
  .player-name {
    color: #81a1c1;
    font-size: 0.8rem;
    margin-bottom: 0.25rem;
  }

  /* "[Name] is thinking" row inside the text box */
  .thinking-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.75rem;
    color: #d8dee9;
    opacity: 0.8;
    font-style: italic;
    font-size: 0.95rem;
  }

  /* Slow-generation status. Deliberately quieter than the thinking line —
     it explains the wait without competing with the story text. */
  .thinking-notice {
    opacity: 0.65;
    font-size: 0.85em;
    font-style: normal;
  }

  .text-box-thinking .thinking-notice {
    display: block;
    margin-top: 0.35rem;
  }

  .thinking-spinner {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    border: 2px solid rgba(136, 192, 208, 0.25);
    border-top-color: #88c0d0;
    border-radius: 50%;
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  /* Recipient selector (multi-character scenes) */
  .addressee-label {
    align-self: center;
    color: #d8dee9;
    font-size: 0.9rem;
    opacity: 0.8;
  }

  .addressee-select {
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25)));
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0 0.75rem;
    border-radius: 6px;
    font-size: 1rem;
    backdrop-filter: blur(var(--user-text-box-blur, 1px));
    cursor: pointer;
  }

  .addressee-select:focus {
    outline: 2px solid #88c0d0;
    outline-offset: 2px;
    border-color: #88c0d0;
  }

  .text-input {
    flex: 1;
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25)));
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 1rem;
    border-radius: 6px;
    font-size: 1rem;
    backdrop-filter: blur(var(--user-text-box-blur, 1px));
  }

  .text-input::placeholder {
    color: #4c566a;
  }

  .text-input:focus {
    outline: 2px solid #88c0d0;
    outline-offset: 2px;
    border-color: #88c0d0;
  }

  .send-button {
    background: #5e81ac;
    border: none;
    color: #fff;
    padding: 1rem 1.5rem;
    border-radius: 6px;
    font-size: 1rem;
    cursor: pointer;
    transition: background 0.2s;
  }

  .send-button:hover:not(:disabled) {
    background: #81a1c1;
  }

  .send-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Continue ▸ — leave a `...` conversation early. Secondary to Send. */
  .continue-button {
    background: transparent;
    border: 1px solid #5e81ac;
    color: #d8dee9;
    padding: 1rem 1.25rem;
    border-radius: 6px;
    font-size: 1rem;
    cursor: pointer;
    transition: background 0.2s;
    white-space: nowrap;
  }

  .continue-button:hover:not(:disabled) {
    background: rgba(94, 129, 172, 0.25);
  }

  .continue-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Exchange counter */
  .exchange-counter {
    text-align: center;
    font-size: 0.75rem;
    color: #d8dee9;
    margin-top: 0.25rem;
    opacity: 0.8;
  }

  /* Live dictation transcript, streaming into the input itself. Provisional
     until the engine finalizes, so it is styled as clearly not-yet-committed
     text. */
  .text-input.dictating {
    color: #88c0d0;
    font-style: italic;
    border-color: #88c0d0;
  }

  /* Continue prompt (monologue mode) */
  .continue-prompt {
    gap: 0.5rem;
    padding: 0;
    color: #88c0d0;
    font-size: 0.9rem;
    opacity: 0.9;
    cursor: pointer;
    animation: pulse-subtle 2s ease-in-out infinite;
  }

  .continue-text {
    text-transform: uppercase;
    letter-spacing: 0.1em;
  }

  .continue-arrow {
    animation: bounce-down 1s ease-in-out infinite;
  }

  @keyframes pulse-subtle {
    0%, 100% { opacity: 0.7; }
    50% { opacity: 1; }
  }

  @keyframes bounce-down {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(4px); }
  }

  /* Monologue "2 / 5" counter: part of the status rail, so it takes the
     rail's color and size (the continue prompt's), just quieter. In a timed
     monologue it is the only status text, so it must stay readable. */
  .statement-counter {
    letter-spacing: 0.1em;
    opacity: 0.7;
    margin-left: 1rem;
  }
  .continue-prompt .statement-counter:only-child {
    margin-left: 0;
  }
  /* The monologue breakout choices and interject input reuse the standard
     .choices / .input-area / .text-input / .send-button styles — the
     monologue is not a separate visual system (the old dashed
     .interrupt-* variants are gone). */

  .interrupt-exhausted {
    text-align: center;
    font-size: 0.8rem;
    color: #d8dee9;
    font-style: italic;
    margin-top: 0.5rem;
  }

  /* End screen */
  .end-screen {
    text-align: center;
    padding: 2rem;
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / var(--user-text-box-alpha, var(--theme-text-box-alpha, 0.25)));
    border-radius: 8px;
    max-width: 400px;
    margin: 0 auto;
  }

  .end-screen p {
    font-size: 1.5rem;
    color: #eceff4;
    margin-bottom: 1rem;
  }

  .end-screen button {
    background: #5e81ac;
    border: none;
    color: #fff;
    padding: 0.75rem 2rem;
    border-radius: 6px;
    font-size: 1rem;
    cursor: pointer;
  }

  /* Responsive adjustments */
  @media (max-width: 600px) {
    .text-layer {
      padding: 0.5rem;
    }

    .text-box {
      padding: 1rem;
    }

    /* Small screens need a taller DEFAULT cap. It feeds the measured cap
       (pageCapacity uses the same 30% on narrow screens) instead of
       replacing max-height, which used to override the measured height so
       pages and the box disagreed. Side/letterbox rules set their own. */
    .text-box-main {
      padding: 0;
      --text-box-default-cap: 30vh;
    }

    .text-box-scroll {
      padding: 0 1rem 1rem;
    }

    .dialogue {
      font-size: var(--user-font-size, 1rem);
    }

    .choice-button,
    .text-input,
    .send-button,
    .continue-button {
      padding: 0.75rem 1rem;
    }

    .choices-grid {
      grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    }
  }
</style>
