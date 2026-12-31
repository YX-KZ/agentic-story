// The engine prints one "[TextBox] … plan" console line per page decision;
// keep the sweep's hundreds of them out of the test output.
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

// Live paged typewriter: short-tail absorption, the streaming tail wait, the
// tentative "▼ More" that withdraws when a reply ends short, and the tap guard.
// Geometry is stubbed: 20 chars per line, 10px per line, a 3-line
// page that a final tail may grow to 5 lines.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextReveal, LIVE_TAIL_WAIT_MS, TAP_GUARD_MS, type TextRevealCtx } from "./textReveal";

const LINE = 10;
const measure = (s: string): number =>
  s === ""
    ? 0
    : s.split("\n").reduce((n, part) => n + Math.max(1, Math.ceil(part.length / 20)), 0) * LINE;

function setup() {
  const state = {
    displayed: "",
    current: "",
    pageWaiting: false,
    waitingForContinue: false,
    streaming: false,
    everPageWaiting: false,
  };
  const ctx = {
    getCurrentText: () => state.current,
    setCurrentText: (v: string) => { state.current = v; },
    getDisplayedText: () => state.displayed,
    setDisplayedText: (v: string) => { state.displayed = v; },
    getIsStreaming: () => state.streaming,
    setIsStreaming: (v: boolean) => { state.streaming = v; },
    setPageWaiting: (v: boolean) => {
      state.pageWaiting = v;
      if (v) state.everPageWaiting = true;
    },
    setWaitingForContinue: (v: boolean) => { state.waitingForContinue = v; },
    clearThinkingSpeaker: () => {},
    setTextBoxStickToBottom: () => {},
    getTextBoxEffectiveHeightPx: () => 0,
    setTextBoxEffectiveHeightPx: () => {},
    getPlayerEl: () => null,
    getTextLayerEl: () => null,
    getTextBoxMainEl: () => null,
    getTextBoxScrollEl: () => null,
    getMeasureEl: () => null,
    getTextPlacement: () => "overlay",
    getLetterboxBandPx: () => null,
    getTextBoxPreferredHeightPx: () => null,
    getShowLiveSpeakerName: () => false,
    getTextStyles: () => ({}),
    getPacingController: () => null,
    getActiveStreamParser: () => null,
  } satisfies TextRevealCtx;
  const reveal = createTextReveal(ctx);
  // Stub the DOM-measured geometry; internal calls go through `api.`.
  reveal.pageCapacity = () => ({ pageBudgetPx: 3 * LINE, absorbBudgetPx: 5 * LINE, lineHeightPx: LINE });
  reveal.measurePageHeight = measure;
  let source = "";
  const parser = { getAccumulatedDialogue: () => source };
  return {
    state,
    reveal,
    parser,
    setSource: (s: string) => { source = s; },
  };
}

// 3 full lines (60 chars), then the tail.
const PAGE = "I waited by the door for an hour and then a little longer, so";
const TAIL = " she smiles.";

describe("live reveal — short tails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a finished reply with a short tail never shows ▼ More (fast tokens)", async () => {
    const { state, reveal, parser, setSource } = setup();
    const full = PAGE + TAIL;
    expect(measure(full)).toBe(4 * LINE);
    setSource(full);
    reveal.startLiveReveal(parser);
    const done = reveal.finishLiveReveal(full);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(state.everPageWaiting).toBe(false);
    expect(state.displayed).toBe(full);
  });

  it("streaming: a tail that ends within the wait grows the box, no tap", async () => {
    const { state, reveal, parser, setSource } = setup();
    setSource(PAGE + " she");
    reveal.startLiveReveal(parser);
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_WAIT_MS / 2);
    expect(state.pageWaiting).toBe(false); // waiting, typing state
    const done = reveal.finishLiveReveal(PAGE + TAIL);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(state.everPageWaiting).toBe(false);
    expect(state.displayed).toBe(PAGE + TAIL);
  });

  it("slow tokens: ▼ More shows after the wait, then withdraws if the reply ends short", async () => {
    const { state, reveal, parser, setSource } = setup();
    setSource(PAGE + " she");
    reveal.startLiveReveal(parser);
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_WAIT_MS + 600);
    expect(state.pageWaiting).toBe(true); // tentative More
    const done = reveal.finishLiveReveal(PAGE + TAIL);
    await vi.advanceTimersByTimeAsync(50);
    expect(state.pageWaiting).toBe(false); // withdrawn
    expect(reveal.isTapGuarded()).toBe(true); // a tap now was aimed at the More
    await vi.advanceTimersByTimeAsync(TAP_GUARD_MS + 500);
    await done;
    expect(reveal.isTapGuarded()).toBe(false);
    expect(state.displayed).toBe(PAGE + TAIL);
  });

  it("a long remainder is a real page: ▼ More stays until the tap", async () => {
    const { state, reveal, parser, setSource } = setup();
    const long =
      "We walked to the river. It was colder than we thought. My brother kept talking " +
      "about the old mill and the fire that took it, and the man who never came back.";
    setSource(long);
    reveal.startLiveReveal(parser);
    const done = reveal.finishLiveReveal(long);
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.pageWaiting).toBe(true);
    // The page ends on a sentence.
    expect(state.displayed).toBe("We walked to the river. It was colder than we thought.");
    expect(reveal.hasPageOverflow()).toBe(true);
    let finished = false;
    void done.then(() => { finished = true; });
    for (let taps = 0; taps < 10 && !finished; taps++) {
      reveal.advanceLivePage();
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(finished).toBe(true);
    expect(state.displayed.replace(/\s+/g, " ")).toBe(long);
  });
});

// ── Repeatable sweep: fake replies × screens × token speeds ──────────────────
// No LLM: a seeded generator writes the reply, a fake stream feeds it at a
// fixed rate, and a simulated player taps ▼ More after reading it briefly.

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = (
  "the a rain door river night she he we they said looked waited walked " +
  "slowly again never always cold quiet old long little house road light window"
).split(" ");

/** Sentences 0.3–1.0 lines long, so the last third of any page holds a sentence end. */
function fakeReply(rand: () => number, cpl: number, sentences: number): string {
  let out = "";
  for (let s = 0; s < sentences; s++) {
    const target = Math.max(6, Math.floor(cpl * (0.3 + 0.7 * rand())));
    let sentence = "";
    while (!sentence || sentence.length < target - 6) {
      sentence += (sentence ? " " : "") + WORDS[Math.floor(rand() * WORDS.length)];
    }
    sentence = sentence[0].toUpperCase() + sentence.slice(1) + ".!?"[Math.floor(rand() * 3)];
    if (out) out += rand() < 0.15 ? "\n\n" : " ";
    out += sentence;
  }
  return out;
}

interface Tap {
  pageText: string;
  remainingFromPage: string;
  sourceDone: boolean;
}

async function playThrough(opts: {
  text: string;
  cpl: number;
  lines: number;
  charsPerSec: number | null; // null = reply complete before the reveal starts
}): Promise<{ taps: Tap[]; finalPage: string; displayed: string }> {
  const { text, cpl, lines, charsPerSec } = opts;
  const m = (s: string): number =>
    s === ""
      ? 0
      : s.split("\n").reduce((n, part) => n + Math.max(1, Math.ceil(part.length / cpl)), 0) * LINE;
  const { state, reveal, parser, setSource } = setup();
  reveal.measurePageHeight = m;
  reveal.pageCapacity = () => ({
    pageBudgetPx: lines * LINE,
    absorbBudgetPx: (lines + 2) * LINE,
    lineHeightPx: LINE,
  });

  let sourceDone = false;
  let finished = false;
  let donePromise: Promise<void> | null = null;
  let streamed = 0;
  const finish = () => {
    sourceDone = true;
    donePromise = reveal.finishLiveReveal(text).then(() => { finished = true; });
  };
  let streamTimer: ReturnType<typeof setInterval> | null = null;
  if (charsPerSec === null) {
    setSource(text);
    reveal.startLiveReveal(parser);
    finish();
  } else {
    reveal.startLiveReveal(parser);
    const perTick = Math.max(1, Math.round(charsPerSec / 20)); // every 50 ms
    streamTimer = setInterval(() => {
      streamed = Math.min(text.length, streamed + perTick);
      setSource(text.slice(0, streamed));
      if (streamed >= text.length && !sourceDone) {
        clearInterval(streamTimer!);
        finish();
      }
    }, 50);
  }

  const taps: Tap[] = [];
  let pageStart = 0;
  let waited = 0;
  const player = setInterval(() => {
    if (!state.pageWaiting) {
      waited = 0;
      return;
    }
    waited += 50;
    if (waited < 200 || reveal.isTapGuarded() || !reveal.hasPageOverflow()) return;
    const shownEnd = state.displayed.length;
    taps.push({
      pageText: text.slice(pageStart, shownEnd).trim(),
      remainingFromPage: text.slice(pageStart).trim(),
      sourceDone,
    });
    pageStart = shownEnd;
    waited = 0;
    reveal.advanceLivePage();
  }, 50);

  for (let elapsed = 0; elapsed < 600_000 && !finished; elapsed += 500) {
    await vi.advanceTimersByTimeAsync(500);
  }
  clearInterval(player);
  if (streamTimer) clearInterval(streamTimer);
  await donePromise;
  return { taps, finalPage: text.slice(pageStart).trim(), displayed: state.displayed };
}

describe("live reveal sweep — repeatable fake replies", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // chars per line ≈ box width ÷ font size: desktop 16px, desktop 26px,
  // phone portrait 16px, phone at the 32px maximum font.
  const SCREENS = [
    { name: "desktop 16px", cpl: 95 },
    { name: "desktop 26px", cpl: 60 },
    { name: "phone 16px", cpl: 42 },
    { name: "phone 32px", cpl: 20 },
  ];
  const BOXES = [3, 6]; // resting page height in lines
  const SPEEDS: { name: string; cps: number | null }[] = [
    { name: "complete (speculation hit / fast GPU)", cps: null },
    { name: "~21 tok/s", cps: 85 },
    { name: "~5 tok/s (CPU)", cps: 20 },
  ];
  const SEEDS = [1, 2, 3, 4, 5, 6];

  for (const screen of SCREENS) {
    for (const lines of BOXES) {
      for (const speed of SPEEDS) {
        it(`${screen.name}, ${lines}-line box, ${speed.name}`, async () => {
          for (const seed of SEEDS) {
            const rand = mulberry32(seed * 7919 + screen.cpl * 31 + lines);
            const text = fakeReply(rand, screen.cpl, 1 + Math.floor(rand() * 12));
            const m = (s: string): number =>
              s === ""
                ? 0
                : s.split("\n").reduce((n, p) => n + Math.max(1, Math.ceil(p.length / screen.cpl)), 0) * LINE;
            const { taps, finalPage, displayed } = await playThrough({
              text,
              cpl: screen.cpl,
              lines,
              charsPerSec: speed.cps,
            });
            const where = `seed ${seed}: ${JSON.stringify(text)}`;
            // Nothing lost, nothing added.
            expect(displayed.replace(/\s+/g, " "), where).toBe(text.replace(/\s+/g, " "));
            for (const tap of taps) {
              // Every tapped page fits the resting page and ends on a sentence.
              expect(m(tap.pageText), where).toBeLessThanOrEqual(lines * LINE);
              expect(tap.pageText, where).toMatch(/[.!?]$/);
              // Never a tap for a tail the box could have grown into (once
              // the reply is complete — a player may tap a tentative More
              // before a slow reply has finished).
              if (tap.sourceDone) {
                expect(m(tap.remainingFromPage), where).toBeGreaterThan((lines + 2) * LINE);
              }
            }
            // The last page fits the page plus the 2-line tail allowance.
            expect(m(finalPage), where).toBeLessThanOrEqual((lines + 2) * LINE);
          }
        });
      }
    }
  }
});
