// Text streaming / pagination / live-reveal engine for StoryPlayer (SPLIT-P5).
// Owns every private reveal variable (page-tap park, live typewriter cursors,
// the legacy interval typewriter, the pacing-reveal flag). The markup-facing
// reactive state (displayedText, isStreaming, pageWaiting, waitingForContinue,
// currentText, textBoxStickToBottom, textBoxEffectiveHeightPx,
// thinkingSpeaker) deliberately STAYS in StoryPlayer — the engine reads and
// writes it through the ctx accessors, so the component markup and the
// mounted-test DOM contract are untouched. Behavior identical to the
// pre-extraction component code.

import { tick } from "svelte";
import { restoreUi } from "$lib/stores/uiVisibilityStore";
import {
  choosePageBreak,
  liveTypingLimit,
  planPage,
  resolveTextBoxCapacity,
  type PageCapacity,
  type TextPlacement,
} from "$lib/storyPlayerHelpers";
import { balanceStyledSlice, type StyleMap } from "$lib/textMarkup";
import type { PacingController } from "$lib/pacing";

export const TEXT_BOX_MIN_HEIGHT = 96;
const LIVE_REVEAL_MS = 16;
const LIVE_REVEAL_STEP = 2; // ~125 chars/sec — close to live decode pace
/**
 * A streaming reply whose unseen remainder could still turn out to be a short
 * tail waits this long (typing state) before showing "▼ More".
 */
export const LIVE_TAIL_WAIT_MS = 1000;
/**
 * After a "▼ More" withdraws because the reply ended with a short tail, a tap
 * this soon was aimed at the vanished More: swallow it so it cannot skip the
 * tail the box just grew to show.
 */
export const TAP_GUARD_MS = 300;

/** Width of TextLayer's styled `.text-box-scroll::-webkit-scrollbar`. */
const TEXT_BOX_SCROLLBAR_PX = 6;

let scrollbarGutterSupport: boolean | null = null;
function supportsScrollbarGutter(): boolean {
  if (scrollbarGutterSupport === null) {
    try {
      scrollbarGutterSupport =
        typeof CSS !== "undefined" &&
        typeof CSS.supports === "function" &&
        CSS.supports("scrollbar-gutter", "stable");
    } catch {
      scrollbarGutterSupport = false;
    }
  }
  return scrollbarGutterSupport;
}

/** Matches TextLayer's `@media (max-width: 600px)` phone layout. */
function isNarrowScreen(): boolean {
  try {
    return typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 600px)").matches;
  } catch {
    return false;
  }
}

/** What the live typewriter does with the current page (see livePlan). */
type LivePlanKind = "all" | "typing" | "tail-wait" | "more";
interface LivePlan {
  kind: LivePlanKind;
  show: number;
  growPx: number;
}

export interface TextRevealCtx {
  // Markup-facing reactive state (owned by StoryPlayer)
  getCurrentText(): string;
  setCurrentText(v: string): void;
  getDisplayedText(): string;
  setDisplayedText(v: string): void;
  getIsStreaming(): boolean;
  setIsStreaming(v: boolean): void;
  setPageWaiting(v: boolean): void;
  setWaitingForContinue(v: boolean): void;
  clearThinkingSpeaker(): void;
  setTextBoxStickToBottom(v: boolean): void;
  getTextBoxEffectiveHeightPx(): number;
  setTextBoxEffectiveHeightPx(v: number): void;
  // Layout inputs
  getPlayerEl(): HTMLElement | null;
  getTextLayerEl(): HTMLElement | null;
  getTextBoxMainEl(): HTMLElement | null;
  getTextBoxScrollEl(): HTMLElement | null;
  getMeasureEl(): HTMLElement | null;
  getTextPlacement(): TextPlacement;
  getLetterboxBandPx(): number | null;
  getTextBoxPreferredHeightPx(): number | null;
  getShowLiveSpeakerName(): boolean;
  getTextStyles(): StyleMap;
  // Reveal pacing + live-stream source
  getPacingController(): PacingController | null;
  getActiveStreamParser(): { getAccumulatedDialogue(): string } | null;
}

export function createTextReveal(ctx: TextRevealCtx) {
  // ── Private engine state ─────────────────────────────────────────────────
  // streamPaged parks here between pages; resolvePageTap resolves when the
  // player taps for the next page.
  let resolvePageTap: (() => void) | null = null;
  let pageWaitBudgetPx = 0;
  // Live paged typewriter: the on-screen page holds at the box height once
  // full (livePageOverflow) and resumes on tap.
  let livePageOverflow = false;
  let liveShownChars = 0;
  let livePageChars = 0;
  // "▼ More" shown while the reply was still streaming and its remainder was
  // within the tail allowance: withdraws if the reply ends that short.
  let livePageTentative = false;
  let tailWaitStartedAt: number | null = null;
  let tapGuardUntil = 0;
  // Growth granted to the utterance on screen so a short final tail fits
  // without a tap. Reset when the next utterance (or page) starts.
  let tailGrowPx = 0;
  // The growing source while streaming; at completion liveFinalText takes over.
  let liveParser: { getAccumulatedDialogue(): string } | null = null;
  let liveSourceDone = false;
  let liveFinalText = "";
  let liveRevealTimer: ReturnType<typeof setInterval> | null = null;
  let resolveLiveDisplay: (() => void) | null = null;
  // Legacy interval typewriter + pacing-reveal flag.
  let streamingInterval: ReturnType<typeof setInterval> | null = null;
  let pacingRevealActive = false;

  /**
   * The "skip pressed" hook. streamText's typewriter installs its own resolve
   * here; generateDialogue/generateResponseToInput install a custom closure
   * while a real LLM stream is in flight (skip then shows the accumulated
   * parser text and lets the stream finish in the background).
   */
  const api = {
    onSkip: null as (() => void) | null,

    /**
     * Stream text character by character (authored prose / queued lines).
     * Pacing-controlled when a controller exists; the legacy interval
     * typewriter otherwise. Cached LLM text (speculation hits, monologue
     * statements) does NOT come through here — it reveals via
     * finishLiveReveal, the one live paged typewriter.
     */
    async streamText(
      text: string,
      visiblePrefix = "",
    ): Promise<void> {
      // New text beginning to reveal auto-restores hidden UI
      restoreUi();
      ctx.setCurrentText(visiblePrefix + text);

      const pacingController = ctx.getPacingController();
      if (pacingController) {
        ctx.setIsStreaming(true);
        pacingRevealActive = true;
        ctx.setDisplayedText(visiblePrefix);
        api.onSkip = null;
        try {
          await pacingController.feed(text, (revealed, done) => {
            ctx.setDisplayedText(visiblePrefix + revealed);
            if (done) {
              ctx.setIsStreaming(false);
            }
          });
        } finally {
          pacingRevealActive = false;
          ctx.setIsStreaming(false);
        }
        return;
      }

      return new Promise((resolve) => {
        ctx.setIsStreaming(true);
        ctx.setDisplayedText(visiblePrefix);
        let charIndex = 0;

        // Store resolve function so skipStreaming can call it
        api.onSkip = resolve;

        // Clear any existing interval
        if (streamingInterval) {
          clearInterval(streamingInterval);
        }

        streamingInterval = setInterval(() => {
          if (charIndex < text.length) {
            ctx.setDisplayedText(ctx.getDisplayedText() + text[charIndex]);
            charIndex++;
          } else {
            clearInterval(streamingInterval!);
            streamingInterval = null;
            api.onSkip = null;
            ctx.setIsStreaming(false);
            resolve();
          }
        }, 20); // 20ms per character = ~50 chars/sec
      });
    },

    /**
     * The largest box the current placement can safely provide. Overlay and
     * letterbox modes retain the existing 80%-of-player safety rail. The
     * full-height side column instead spends its actual remaining flex space
     * after status, choices, and input.
     */
    safeTextBoxCapPx(): number {
      const playerEl = ctx.getPlayerEl();
      const textLayerEl = ctx.getTextLayerEl();
      const textBoxMainEl = ctx.getTextBoxMainEl();
      const playerHeight = playerEl?.clientHeight || window.innerHeight;
      if (ctx.getTextPlacement() !== "side-right" || !textLayerEl) {
        return Math.max(0, playerHeight * 0.8);
      }

      const layerStyle = getComputedStyle(textLayerEl);
      const padV =
        parseFloat(layerStyle.paddingTop || "0") +
        parseFloat(layerStyle.paddingBottom || "0");
      const gap = parseFloat(layerStyle.rowGap || layerStyle.gap || "0");
      let occupied = 0;
      let flowChildren = 0;
      for (const child of Array.from(textLayerEl.children)) {
        if (!(child instanceof HTMLElement) || child === textBoxMainEl) continue;
        const cs = getComputedStyle(child);
        if (cs.display === "none" || cs.position === "absolute") continue;
        const height = outerHeight(child);
        if (height <= 0) continue;
        occupied += height;
        flowChildren++;
      }
      // Include the box itself in the number of flex items when accounting for
      // gaps between the visible in-flow children.
      const gapCount = flowChildren > 0 ? flowChildren : 0;
      return Math.max(0, textLayerEl.clientHeight - padV - occupied - gap * gapCount);
    },

    /**
     * Height (px) a page of text may occupy. Three complete lines are
     * guaranteed where possible; a truly unusable sub-line layout falls back
     * to native scrolling (budget 0) instead of word-sized pages.
     */
    pageBudgetPx(): number {
      return api.pageCapacity().pageBudgetPx;
    },

    /**
     * The page geometry for the planner: page budget, the tallest a final tail
     * may grow to, and one line's height. Also refreshes the box's effective
     * max height (resting cap + any granted tail growth). Scroll fallback →
     * all zero.
     *
     * Free room: the side column and the letterbox band are dead space, so a
     * smaller dragged height never caps the box below them — the drag only
     * limits how far the box covers the picture.
     */
    pageCapacity(): PageCapacity {
      const none: PageCapacity = { pageBudgetPx: 0, absorbBudgetPx: 0, lineHeightPx: 0 };
      const textBoxScrollEl = ctx.getTextBoxScrollEl();
      if (!textBoxScrollEl) return none;
      const cs = getComputedStyle(textBoxScrollEl);
      const padV = parseFloat(cs.paddingTop || "0") + parseFloat(cs.paddingBottom || "0");
      const handle = ctx.getTextBoxMainEl()?.querySelector<HTMLElement>(".text-box-resize-handle");
      const handleHeight = handle && getComputedStyle(handle).display !== "none"
        ? outerHeight(handle)
        : 0;
      const nameplate = textBoxScrollEl.querySelector<HTMLElement>(".speaker-name");
      const nameplateHeight = nameplate ? outerHeight(nameplate) : (ctx.getShowLiveSpeakerName() ? 32 : 0);
      const measureEl = ctx.getMeasureEl();
      const probeStyle = measureEl ? getComputedStyle(measureEl) : cs;
      const fontSize = parseFloat(probeStyle.fontSize || cs.fontSize || "16");
      const parsedLineHeight = parseFloat(probeStyle.lineHeight || "");
      const lineHeight = Number.isFinite(parsedLineHeight)
        ? parsedLineHeight
        : (Number.isFinite(fontSize) ? fontSize * 1.6 : 0);
      const chrome = handleHeight + padV + nameplateHeight;
      const safeCap = api.safeTextBoxCapPx();
      const playerHeight = ctx.getPlayerEl()?.clientHeight || window.innerHeight;
      const letterboxBandPx = ctx.getLetterboxBandPx();
      const placement = ctx.getTextPlacement();
      // Free room the box may always fill (dead space beside/under the media).
      const freeCap =
        placement === "side-right"
          ? safeCap
          : placement === "letterbox-bottom" && letterboxBandPx != null
            ? Math.max(TEXT_BOX_MIN_HEIGHT, letterboxBandPx - 96)
            : 0;
      // Bottom overlay default: 20% of the player, 30% on a narrow (phone)
      // screen — the same split as TextLayer's --text-box-default-cap.
      const overlayDefault = playerHeight * (isNarrowScreen() ? 0.3 : 0.2);
      const placementDefault = freeCap > 0 ? freeCap : overlayDefault;
      const capacity = resolveTextBoxCapacity({
        preferredCapPx: ctx.getTextBoxPreferredHeightPx() ?? placementDefault,
        freeCapPx: freeCap,
        safeCapPx: safeCap,
        chromePx: chrome,
        lineHeightPx: lineHeight,
        tailGrowPx,
      });

      // Round UP: a box half a pixel short of its text scrolls.
      const roundedCap = Math.ceil(capacity.effectiveCapPx);
      if (roundedCap > 0 && roundedCap !== ctx.getTextBoxEffectiveHeightPx()) {
        ctx.setTextBoxEffectiveHeightPx(roundedCap);
      }
      if (capacity.mode === "scroll") return none;
      return {
        pageBudgetPx: capacity.pageBudgetPx,
        absorbBudgetPx: capacity.absorbBudgetPx,
        lineHeightPx: lineHeight,
      };
    },

    /**
     * A tap landing just after a "▼ More" withdrew (the reply ended with a
     * short tail and the box grew instead) was aimed at the vanished More —
     * the caller swallows it.
     */
    isTapGuarded(): boolean {
      return Date.now() < tapGuardUntil;
    },

    /**
     * Measure how tall `candidate` would render in the dialogue box. Builds the
     * SAME paragraph-block structure the box renders (`.para` divs) into the
     * hidden probe, width-matched to the scroll content, so wrapping AND the
     * paragraph gaps match the real line. Returns 0 before layout (safe fallback).
     */
    measurePageHeight(candidate: string): number {
      const measureEl = ctx.getMeasureEl();
      const textBoxScrollEl = ctx.getTextBoxScrollEl();
      if (!measureEl || !textBoxScrollEl) return 0;
      const cs = getComputedStyle(textBoxScrollEl);
      const padH = parseFloat(cs.paddingLeft || "0") + parseFloat(cs.paddingRight || "0");
      // Measure at the width the text will have once the box scrolls: the
      // gutter is reserved by CSS (scrollbar-gutter), else subtract the
      // styled scrollbar ourselves while it isn't showing yet.
      const scrollbarPending =
        !supportsScrollbarGutter() &&
        textBoxScrollEl.scrollHeight <= textBoxScrollEl.clientHeight;
      const width = textBoxScrollEl.clientWidth - padH - (scrollbarPending ? TEXT_BOX_SCROLLBAR_PX : 0);
      measureEl.style.width = `${Math.max(0, width)}px`;
      measureEl.replaceChildren();
      for (const para of candidate.split(/\n{2,}/)) {
        const d = document.createElement("div");
        d.className = "para";
        d.textContent = para;
        measureEl.appendChild(d);
      }
      return measureEl.scrollHeight;
    },

    /**
     * Unblock any streamPaged parked on a page tap without a real tap — on
     * story end, a supersede, or a fresh pipeline walk. The parked call
     * re-checks its isStale() right after and returns without mutating state
     * the new flow owns.
     */
    flushPageTap(): void {
      if (resolvePageTap) {
        const resume = resolvePageTap;
        resolvePageTap = null;
        resume();
      }
      ctx.setPageWaiting(false);
      pageWaitBudgetPx = 0;
    },

    /** Player tapped mid-page pagination: resume the parked streamPaged. */
    resumeParkedPageTap(): boolean {
      if (!resolvePageTap) return false;
      const resume = resolvePageTap;
      resolvePageTap = null;
      resume();
      return true;
    },

    /**
     * Stream `text` one box-height PAGE at a time so a long beat / monologue
     * statement never overflows the box. Each full page waits for a tap
     * (▼ more), then condenses into the kept stack and the next page streams
     * beneath it. Reveal pacing applies within each page. `isStale` lets the
     * caller abort a mid-read supersede without mutating state the new
     * pipeline owns.
     */
    async streamPaged(
      text: string,
      isStale: () => boolean = () => false,
    ): Promise<void> {
      // Clear any orphaned park from a superseded run before claiming the slot.
      api.flushPageTap();
      setTailGrow(0); // a new utterance starts from the resting size
      // A first authored line can reach this function in the same render turn
      // that replaces Loading/Thinking with the real text box. Let the DOM mount
      // before measuring; otherwise a transient null probe disables pagination
      // for the entire utterance.
      await tick();
      let cursor = 0;
      while (cursor < text.length) {
        // A page seam consumes layout-only whitespace. The authoritative raw
        // utterance is restored after the final page, so no authored text is
        // lost from storage/history.
        while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
        if (cursor >= text.length) break;

        // Resolve ONE page at a time. Any resize while the player reads affects
        // the unseen remainder on the next iteration instead of being trapped in
        // a stale precomputed page array.
        // The page plan: all of it, all of it with a short tail grown into, or
        // a sentence-ended break with the last page balanced.
        const remaining = text.slice(cursor);
        const cap = api.pageCapacity();
        const plan = planPage(remaining, api.measurePageHeight, cap);
        logPagePlan("static", remaining, cap, plan.end, plan.growPx);
        // A fresh page starts from the resting size; only a final tail grows.
        setTailGrow(plan.growPx);
        const end = Math.min(text.length, cursor + Math.max(1, plan.end));
        const textStyles = ctx.getTextStyles();
        const visiblePrefix = cursor > 0
          ? balanceStyledSlice(text, 0, cursor, textStyles)
          : "";
        const visiblePage = balanceStyledSlice(text, cursor, end, textStyles);
        // Each new page must be scrolled fully into view — override any earlier
        // scroll-up so the player always lands at the fresh page, not below it.
        ctx.setTextBoxStickToBottom(true);
        await api.streamText(visiblePage, visiblePrefix);
        if (isStale()) return;
        cursor = end;
        if (!text.slice(cursor).trim()) break;
        // Full page shown — wait for the player's tap before revealing the next.
        ctx.setPageWaiting(true);
        ctx.setWaitingForContinue(true);
        pageWaitBudgetPx = api.pageBudgetPx();
        await new Promise<void>((resolve) => { resolvePageTap = resolve; });
        resolvePageTap = null;
        pageWaitBudgetPx = 0;
        ctx.setPageWaiting(false);
        ctx.setWaitingForContinue(false);
        if (isStale()) return;
      }
      // Page balancing injects temporary closing/opening delimiters at seams.
      // Commit the untouched source once the complete logical utterance is shown.
      ctx.setCurrentText(text);
      ctx.setDisplayedText(text);
    },

    /** Begin the paged typewriter for a fresh reply streaming into `parser`. */
    startLiveReveal(parser: { getAccumulatedDialogue(): string }): void {
      stopLiveReveal();
      liveParser = parser;
      liveSourceDone = false;
      liveFinalText = "";
      liveShownChars = 0;
      livePageChars = 0;
      livePageOverflow = false;
      resetLivePageHold();
      setTailGrow(0);
      ctx.setDisplayedText("");
      liveRevealTimer = setInterval(liveRevealTick, LIVE_REVEAL_MS);
    },

    /**
     * Advance to the next page (player tapped ▼ More): retain the read prefix
     * in the current logical utterance and resume beneath it.
     */
    advanceLivePage(): void {
      if (!livePageOverflow) return;
      liveShownChars += livePageChars;
      livePageChars = 0;
      livePageOverflow = false;
      resetLivePageHold();
      setTailGrow(0); // the next page starts from the resting size
      ctx.setPageWaiting(false);
      ctx.setWaitingForContinue(false);
      // Typing resumes in the same frame the ▼ More prompt drops; without
      // this the rail showed "Thinking..." until the next tick raised it.
      ctx.setIsStreaming(true);
      ctx.setTextBoxStickToBottom(true);
      ctx.setDisplayedText(liveBalancedPage(liveSource()));
      if (!liveRevealTimer) liveRevealTimer = setInterval(liveRevealTick, LIVE_REVEAL_MS);
    },

    /**
     * Tap while the current page is still typing: fill it instantly (to the
     * page break) rather than dumping the whole reply.
     */
    fillCurrentLivePage(): void {
      if (livePageChars === 0) return; // page not started yet — let the tick begin it
      const src = liveSource();
      const plan = livePlan(src.slice(liveShownChars));
      if (plan.growPx > 0) setTailGrow(plan.growPx);
      livePageChars = Math.max(livePageChars, plan.show);
      ctx.setDisplayedText(liveBalancedPage(src));
      // A definite break holds now; a possible short tail keeps the tick's
      // wait (it decides grow vs ▼ More); otherwise keep typing / awaiting.
      if (plan.kind === "more") holdLivePage(false);
    },

    /**
     * Reconcile a live layout-only hold after geometry changes. Growing the box
     * resumes into newly available room; shrinking never retracts text already
     * shown.
     */
    reconcileTextCapacityAfterResize(): void {
      const budget = api.pageBudgetPx(); // also refreshes --text-box-effective-max-height
      if (resolvePageTap && budget > pageWaitBudgetPx + 1) {
        // The pause exists only because the old layout was full. Expanding the
        // box is an explicit request to see more, so continue into a freshly
        // measured next slice without requiring a redundant tap.
        const resume = resolvePageTap;
        resolvePageTap = null;
        ctx.setPageWaiting(false);
        ctx.setWaitingForContinue(false);
        pageWaitBudgetPx = 0;
        resume();
        return;
      }
      if (!livePageOverflow) return;
      const plan = livePlan(liveSource().slice(liveShownChars));
      if (plan.show <= livePageChars && plan.kind !== "all") return;

      livePageOverflow = false;
      resetLivePageHold();
      ctx.setPageWaiting(false);
      ctx.setWaitingForContinue(false);
      ctx.setIsStreaming(true);
      ctx.setTextBoxStickToBottom(true);
      if (!liveRevealTimer) liveRevealTimer = setInterval(liveRevealTick, LIVE_REVEAL_MS);
    },

    /**
     * Called when generation completes: hand the authoritative full text to the
     * reveal and wait until the player has read (tapped through) every page.
     * For a reply that was hidden during streaming (revealAfterGeneration / a
     * speculation hit) this also starts the reveal from scratch.
     */
    finishLiveReveal(finalText: string): Promise<void> {
      liveFinalText = finalText;
      liveSourceDone = true;
      // No live reveal is running and none is paused → this reply never
      // streamed to the box (a speculation hit / reveal-after-generation).
      // Reveal it from the top through the same paged typewriter.
      if (liveRevealTimer === null && !livePageOverflow) {
        liveShownChars = 0;
        livePageChars = 0;
        resetLivePageHold();
        setTailGrow(0);
        ctx.setDisplayedText("");
        liveParser = null;
        liveRevealTimer = setInterval(liveRevealTick, LIVE_REVEAL_MS);
      }
      // Otherwise the live reveal (running or paused on a page) finishes the
      // remaining buffer; resolve once the player has read every page.
      return new Promise<void>((resolve) => { resolveLiveDisplay = resolve; });
    },

    /** Tear down the live reveal (supersede / story end); unblock any awaiter. */
    flushLiveReveal(): void {
      stopLiveReveal();
      livePageOverflow = false;
      livePageChars = 0;
      resetLivePageHold();
      tapGuardUntil = 0;
      ctx.setPageWaiting(false);
      const done = resolveLiveDisplay;
      resolveLiveDisplay = null;
      done?.();
    },

    /**
     * Skip streaming and show full text instantly.
     * Works with both fake typewriter (streamText) and real LLM streaming.
     */
    skipStreaming(): void {
      const pacingController = ctx.getPacingController();
      const activeStreamParser = ctx.getActiveStreamParser();
      if (pacingRevealActive && pacingController) {
        pacingController.revealAll();
      } else if (streamingInterval) {
        // Fake typewriter mode — clear interval and show full text
        clearInterval(streamingInterval);
        streamingInterval = null;
        ctx.setDisplayedText(ctx.getCurrentText());
      } else if (activeStreamParser) {
        // Real LLM streaming — show accumulated dialogue instantly
        ctx.setDisplayedText(activeStreamParser.getAccumulatedDialogue());
        // Stream continues in background; onDone will set final text
      } else {
        ctx.setDisplayedText(ctx.getCurrentText());
      }
      ctx.setIsStreaming(false);

      // Resolve the pending streamText promise so advanceAndCollect can continue
      if (api.onSkip) {
        api.onSkip();
        api.onSkip = null;
      }
    },

    /**
     * Cancel the active typewriter/pacing reveal without touching the live
     * paged reveal (supersede / story-end shutdown path — the callers follow
     * with flushPageTap + flushLiveReveal).
     */
    cancelActive(): void {
      if (streamingInterval) {
        clearInterval(streamingInterval);
        streamingInterval = null;
      }
      if (api.onSkip) {
        api.onSkip();
        api.onSkip = null;
      }
      pacingRevealActive = false;
    },

    /** Idle probe: is any reveal output still owed to the player? */
    isBusy(): boolean {
      return pacingRevealActive || liveRevealTimer !== null || livePageOverflow;
    },

    /** handleClick dispatch: ▼ More page held? */
    hasPageOverflow(): boolean {
      return livePageOverflow;
    },

    /** handleClick dispatch: live typewriter still ticking? */
    isLiveRevealRunning(): boolean {
      return liveRevealTimer !== null;
    },

    /** handleClick dispatch: streamPaged parked on a page tap? */
    hasParkedPageTap(): boolean {
      return resolvePageTap !== null;
    },

    /** Component teardown. */
    destroy(): void {
      if (streamingInterval) {
        clearInterval(streamingInterval);
        streamingInterval = null;
      }
      stopLiveReveal();
    },
  };

  // ── Private helpers ──────────────────────────────────────────────────────

  /** Height occupied by an in-flow element, including vertical margins. */
  function outerHeight(el: HTMLElement): number {
    const cs = getComputedStyle(el);
    return el.getBoundingClientRect().height +
      parseFloat(cs.marginTop || "0") +
      parseFloat(cs.marginBottom || "0");
  }

  /** The live reveal source: the growing parser buffer, then the final text. */
  function liveSource(): string {
    return liveSourceDone ? liveFinalText : (liveParser?.getAccumulatedDialogue() ?? "");
  }

  function stopLiveReveal(): void {
    if (liveRevealTimer !== null) {
      clearInterval(liveRevealTimer);
      liveRevealTimer = null;
    }
  }

  /**
   * One readable console line per page decision, in rendered lines, so a
   * report of "it scrolled" / "it paged for nothing" can be checked against
   * what the box measured (no object expansion needed).
   */
  function logPagePlan(
    path: "static" | "live",
    text: string,
    cap: PageCapacity,
    end: number,
    growPx: number,
  ): void {
    const line = cap.lineHeightPx;
    if (line <= 0 || cap.pageBudgetPx <= 0) return;
    const lines = (px: number) => (px / line).toFixed(1);
    const height = api.measurePageHeight(text);
    const outcome = end >= text.length
      ? (growPx > 0 ? `grow ${lines(growPx)} lines, no tap` : "fits")
      : `page break, ▼ More (page ${lines(api.measurePageHeight(text.slice(0, end)))} lines)`;
    console.log(
      `[TextBox] ${path} plan: text ${lines(height)} lines · page ${lines(cap.pageBudgetPx)} · ` +
        `max with tail ${lines(cap.absorbBudgetPx)} → ${outcome}`,
    );
  }

  /** Grant (or drop) tail growth and refresh the box's effective max height. */
  function setTailGrow(px: number): void {
    const next = Math.max(0, Number.isFinite(px) ? px : 0);
    if (next === tailGrowPx) return;
    tailGrowPx = next;
    api.pageCapacity();
    if (next > 0) ctx.setTextBoxStickToBottom(true);
  }

  function resetLivePageHold(): void {
    livePageTentative = false;
    tailWaitStartedAt = null;
  }

  /**
   * What the current live page does next (`page` = unseen source from the
   * page start). Recomputed each tick so it tracks the reply as it streams:
   *  - "all":       the reply is complete and the rest fits (growing the box
   *                 by `growPx` for a short final tail) — type it and finish;
   *  - "typing":    streaming and the page isn't full — type up to `show`
   *                 (past ⅔ full only whole sentences: liveTypingLimit);
   *  - "tail-wait": streaming, the page is full, but what spilled so far is
   *                 within the tail allowance — wait up to LIVE_TAIL_WAIT_MS
   *                 for the reply to end short before showing ▼ More;
   *  - "more":      a real page break at `show` (sentence-ended where the
   *                 page stays ⅔ full; last page balanced once complete).
   * Budget 0 (scroll fallback / not laid out) shows everything.
   */
  function livePlan(page: string): LivePlan {
    const cap = api.pageCapacity();
    const measure = api.measurePageHeight;
    const budget = cap.pageBudgetPx;
    if (!page || budget <= 0) {
      return { kind: liveSourceDone ? "all" : "typing", show: page.length, growPx: 0 };
    }
    const height = measure(page);
    if (height <= budget) {
      if (liveSourceDone) return { kind: "all", show: page.length, growPx: 0 };
      const limit = liveTypingLimit(page, measure, budget);
      return { kind: "typing", show: Math.max(livePageChars, limit), growPx: 0 };
    }
    if (liveSourceDone) {
      const plan = planPage(page, measure, cap, livePageChars);
      return plan.end >= page.length
        ? { kind: "all", show: page.length, growPx: plan.growPx }
        : { kind: "more", show: plan.end, growPx: 0 };
    }
    const show = choosePageBreak(page, measure, budget, livePageChars);
    return { kind: height <= cap.absorbBudgetPx ? "tail-wait" : "more", show, growPx: 0 };
  }

  /**
   * The logical utterance as rendered through the current page end. Style
   * balancing closes any span cut by the live end.
   */
  function liveBalancedPage(src: string): string {
    return balanceStyledSlice(src, 0, liveShownChars + livePageChars, ctx.getTextStyles());
  }

  /**
   * Pause the reveal on a full page (▼ More). `tentative` = the reply was
   * still streaming with a remainder inside the tail allowance: the tick
   * withdraws the More if the reply ends that short.
   */
  function holdLivePage(tentative: boolean): void {
    ctx.setDisplayedText(liveBalancedPage(liveSource()));
    livePageOverflow = true;
    livePageTentative = tentative;
    tailWaitStartedAt = null;
    ctx.setPageWaiting(true);
    ctx.setWaitingForContinue(true);
    ctx.setIsStreaming(false);
  }

  /**
   * One tick of the paged typewriter. Types the current page in char by char
   * and acts on livePlan at the page end: finish, wait for tokens, wait
   * briefly for a short tail, or pause (▼ More). Budget 0 reveals at once.
   */
  function liveRevealTick(): void {
    if (livePageOverflow) {
      // Paused on ▼ More. A tentative More withdraws when the reply ended
      // with a tail short enough to grow into; otherwise wait for the tap.
      if (!livePageTentative || !liveSourceDone) return;
      livePageTentative = false;
      if (livePlan(liveSource().slice(liveShownChars)).kind !== "all") return;
      livePageOverflow = false;
      ctx.setPageWaiting(false);
      ctx.setWaitingForContinue(false);
      tapGuardUntil = Date.now() + TAP_GUARD_MS;
    }
    const src = liveSource();
    // At a fresh page, skip the leading whitespace left at the seam (the blank
    // line between paragraphs, or the space at a word break).
    if (livePageChars === 0) {
      while (liveShownChars < src.length && /\s/.test(src[liveShownChars])) liveShownChars++;
    }
    const page = src.slice(liveShownChars);
    if (page.length === 0) {
      if (liveSourceDone) finishLiveRevealNow();
      return;
    }
    const plan = livePlan(page);
    if (plan.growPx > 0) setTailGrow(plan.growPx);
    if (livePageChars < plan.show) {
      ctx.clearThinkingSpeaker();
      ctx.setIsStreaming(true);
      livePageChars = Math.min(plan.show, livePageChars + LIVE_REVEAL_STEP);
      ctx.setDisplayedText(liveBalancedPage(src));
      return;
    }
    // Reached the plan's end for now.
    livePageChars = plan.show;
    ctx.setDisplayedText(liveBalancedPage(src));
    if (plan.kind === "all" || plan.kind === "more") {
      logPagePlan("live", page, api.pageCapacity(), plan.show, tailGrowPx);
    }
    switch (plan.kind) {
      case "all":
        finishLiveRevealNow();
        return;
      case "typing":
        tailWaitStartedAt = null;
        ctx.setIsStreaming(true); // caught up (or holding a sentence); wait for tokens
        return;
      case "tail-wait": {
        const now = Date.now();
        if (tailWaitStartedAt === null) tailWaitStartedAt = now;
        if (now - tailWaitStartedAt >= LIVE_TAIL_WAIT_MS) holdLivePage(true);
        else ctx.setIsStreaming(true);
        return;
      }
      case "more":
        holdLivePage(false);
        return;
    }
  }

  /** Reveal complete: stop the timer and unblock finishLiveReveal's awaiter. */
  function finishLiveRevealNow(): void {
    ctx.setIsStreaming(false);
    stopLiveReveal();
    const done = resolveLiveDisplay;
    resolveLiveDisplay = null;
    done?.();
  }

  return api;
}

export type TextReveal = ReturnType<typeof createTextReveal>;
