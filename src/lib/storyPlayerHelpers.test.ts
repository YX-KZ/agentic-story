import { describe, expect, it } from "vitest";
import type { Character, RawMoment, StoryMedia } from "$lib/bridge";
import type { StoryTags } from "$lib/inkTagRegistry";
import {
  parseDelta,
  dedupeMomentsByFrame,
  splitEventFramesFromMoments,
  formatDirectorsRecall,
  computeOutfitSeriesStep,
  resolveOutfitSlotName,
  parseHudActionValue,
  computeOutfitVarWrites,
  computeOutfitClearVars,
  computeOutfitTransitionPlan,
  pickTransitionImage,
  parseMediaOptions,
  buildDefaultPlaylist,
  resolveFolderPlaylistCursor,
  paginateText,
  planPage,
  choosePageBreak,
  liveTypingLimit,
  resolveTextBoxCapacity,
  computeContainDeadSpace,
  resolveTextPlacement,
  SIDE_ENTER_PX,
  SIDE_EXIT_PX,
  LETTERBOX_ENTER_PX,
  LETTERBOX_EXIT_PX,
  type TextPlacement,
  type PlacementInput,
  resolveProseBeatOrder,
  spokenProseText,
  extractDialogue,
  extractJsonStringField,
  clampLocalStat,
  parseTimeString,
  formatCompactedMemories,
  formatRawMomentsForGreeting,
  buildOutfitMenuOptions,
} from "./storyPlayerHelpers";
import {
  seriesStates,
  findTransitionInto,
  resolveOutfitFolder,
  resolveTransitionFolder,
  outfitCount,
} from "./outfitSelector";

// These test the REAL StoryPlayer logic (extracted in P3.2a) — previously the
// component had zero direct coverage and ladderStub.test.ts hand-copied a
// simplified reimplementation.

describe("paginateText", () => {
  // Fake measurer: `width` chars per visual line, `H` px per line. Wraps each
  // \n-delimited part independently — models .dialogue's white-space: pre-wrap.
  const LINE_PX = 10;
  const makeMeasure =
    (width: number) =>
    (s: string): number => {
      if (s === "") return 0;
      const lines = s
        .split("\n")
        .reduce((n, part) => n + Math.max(1, Math.ceil(part.length / width)), 0);
      return lines * LINE_PX;
    };

  const nonWs = (s: string) => s.replace(/\s+/g, "");

  it("returns a single page when the whole text fits the budget", () => {
    const measure = makeMeasure(20);
    expect(paginateText("short line", measure, 100)).toEqual(["short line"]);
  });

  it("returns a single page (no-op) when the budget is non-positive or unmeasured", () => {
    const long = "a ".repeat(200).trim();
    expect(paginateText(long, makeMeasure(20), 0)).toEqual([long]);
    // A measurer that always reports 0 (jsdom / not yet laid out) => one page.
    expect(paginateText(long, () => 0, 50)).toEqual([long]);
  });

  it("falls back to one scrollable page when the budget is shorter than one line", () => {
    const text = "This must never become one word per page.";
    expect(paginateText(text, makeMeasure(20), 9)).toEqual([text]);
  });

  it("splits long text into pages that each fit the budget", () => {
    const measure = makeMeasure(10); // 10 chars/line, 10px/line
    const budget = 30; // 3 lines
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`);
    const text = words.join(" ");
    const pages = paginateText(text, measure, budget);

    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(measure(page)).toBeLessThanOrEqual(budget);
  });

  it("never loses non-whitespace content", () => {
    const measure = makeMeasure(8);
    const text = "The quick brown fox jumps over the lazy dog near the river bank at dawn.";
    const pages = paginateText(text, measure, 20);
    expect(nonWs(pages.join(""))).toBe(nonWs(text));
  });

  it("gives an atom taller than the whole budget its own page rather than dropping it", () => {
    const measure = makeMeasure(5); // 5 chars/line
    const giant = "supercalifragilisticexpialidocious"; // one huge word
    const text = `hi ${giant} bye`;
    const pages = paginateText(text, measure, 10); // 1 line budget
    expect(nonWs(pages.join(""))).toBe(nonWs(text));
    expect(pages.some((p) => p.includes(giant))).toBe(true);
  });

  it("does not start a page with leading blank lines from the seam", () => {
    const measure = makeMeasure(10);
    const text = "first paragraph here\n\n\nsecond paragraph here too";
    const pages = paginateText(text, measure, 20);
    for (const page of pages) expect(page).toBe(page.replace(/^\s+/, ""));
  });

  it("ends pages on sentences where the page stays two-thirds full", () => {
    const measure = makeMeasure(20);
    const text =
      "The rain had not stopped for days. Nobody in town remembered why the " +
      "bridge was closed, and nobody asked. The ferry ran twice a day.";
    const pages = paginateText(text, measure, 30); // 3 lines
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].trimEnd()).toMatch(/[.!?]$/);
    expect(nonWs(pages.join(""))).toBe(nonWs(text));
  });
});

describe("page planning (tail absorb, sentence breaks, last-page balance)", () => {
  const LINE = 10;
  // 20 chars per line, 10px per line (no word wrap: ceil(len / 20)).
  const measure = (s: string): number =>
    s === ""
      ? 0
      : s.split("\n").reduce((n, part) => n + Math.max(1, Math.ceil(part.length / 20)), 0) * LINE;
  // Resting page 3 lines; a final tail may grow it to 5.
  const cap = { pageBudgetPx: 30, absorbBudgetPx: 50, lineHeightPx: LINE };

  it("a three-word tail grows the box instead of costing a tap", () => {
    const text = "I waited by the door for an hour and a half, then I left. She smiles.";
    expect(measure(text)).toBe(40); // one line past the page
    const plan = planPage(text, measure, cap);
    expect(plan.end).toBe(text.length);
    expect(plan.growPx).toBe(10);
  });

  it("a two-line tail still grows; a longer one becomes a real page", () => {
    const twoLines = "x".repeat(60) + " " + "y".repeat(39); // 100 chars = 5 lines
    expect(planPage(twoLines, measure, cap)).toEqual({ end: twoLines.length, growPx: 20 });
    const threeLines = twoLines + " " + "z".repeat(19); // 6 lines
    expect(planPage(threeLines, measure, cap).end).toBeLessThan(threeLines.length);
  });

  it("breaks after the last sentence that keeps the page two-thirds full", () => {
    const text =
      "We walked to the river. It was colder than we thought. " +
      "My brother kept talking about the old mill and the fire that took it.";
    const { end, growPx } = planPage(text, measure, cap);
    expect(growPx).toBe(0);
    expect(text.slice(0, end)).toBe("We walked to the river. It was colder than we thought.");
    expect(measure(text.slice(0, end))).toBeGreaterThanOrEqual(20);
  });

  it("falls back to a word break when no sentence end is two-thirds in", () => {
    const text = "Yes. " + "and then the long road went on and on past every farm we knew";
    const end = choosePageBreak(text, measure, 30);
    expect(end).toBeGreaterThan("Yes.".length);
    expect(measure(text.slice(0, end))).toBeLessThanOrEqual(30);
    expect(/\s/.test(text[end] ?? " ")).toBe(true); // never mid-word
  });

  it("balances a one-line last page when the box cannot grow", () => {
    // Box already at its safe ceiling: no tail allowance.
    const atCeiling = { pageBudgetPx: 30, absorbBudgetPx: 30, lineHeightPx: LINE };
    const text = "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo";
    expect(measure(text)).toBe(40);
    const { end } = planPage(text, measure, atCeiling);
    const rest = text.slice(end).trimStart();
    expect(measure(rest)).toBeGreaterThanOrEqual(2 * LINE);
    expect(measure(text.slice(0, end))).toBeLessThanOrEqual(30);
  });

  it("never retracts text already on screen", () => {
    const text = "One two three. Four five six seven eight nine ten eleven twelve thirteen.";
    const shown = 40;
    expect(choosePageBreak(text, measure, 30, shown)).toBeGreaterThanOrEqual(shown);
  });

  it("an unmeasured layout or zero budget shows everything", () => {
    const text = "a ".repeat(100).trim();
    expect(planPage(text, () => 0, cap)).toEqual({ end: text.length, growPx: 0 });
    expect(planPage(text, measure, { ...cap, pageBudgetPx: 0 })).toEqual({ end: text.length, growPx: 0 });
  });

  it("live typing holds at a sentence end once the page is two-thirds full", () => {
    const full = "We walked to the river. It was colder than we thought. My bro";
    expect(liveTypingLimit(full, measure, 30)).toBe(
      "We walked to the river. It was colder than we thought.".length,
    );
    // Below two-thirds: type freely.
    const early = "We walked. It was co";
    expect(liveTypingLimit(early, measure, 30)).toBe(early.length);
    // Nothing pending after the last sentence end: type freely.
    const done = "We walked to the river. It was colder than we thought.";
    expect(liveTypingLimit(done, measure, 30)).toBe(done.length);
  });
});

describe("resolveTextBoxCapacity", () => {
  const base = {
    preferredCapPx: 140,
    safeCapPx: 420,
    chromePx: 56,
    lineHeightPx: 24,
    contentHeightPx: 80,
  };

  it("absorbs up to two lines of final tail by growing, only while granted", () => {
    const capacity = resolveTextBoxCapacity({
      ...base,
      contentHeightPx: 100,
    });
    // Page = resting cap 140 − chrome 56; a final tail may reach + 2 lines.
    expect(capacity.mode).toBe("grow");
    expect(capacity.pageBudgetPx).toBe(84);
    expect(capacity.absorbBudgetPx).toBe(84 + 48);
    // The box stays at its resting cap until the reveal grants the growth.
    expect(capacity.effectiveCapPx).toBe(140);
    expect(resolveTextBoxCapacity({ ...base, tailGrowPx: 16 }).effectiveCapPx).toBe(156);
    // Never more than the tail allowance, whatever is asked.
    expect(resolveTextBoxCapacity({ ...base, tailGrowPx: 999 }).effectiveCapPx).toBe(188);
  });

  it("paginates only after the utterance exceeds the page plus the tail allowance", () => {
    const capacity = resolveTextBoxCapacity({
      ...base,
      contentHeightPx: 240,
    });
    expect(capacity.mode).toBe("paginate");
    expect(capacity.pageBudgetPx).toBeGreaterThanOrEqual(24 * 3);
  });

  it("tail growth never passes the safe cap", () => {
    const capacity = resolveTextBoxCapacity({
      ...base,
      preferredCapPx: 400,
      safeCapPx: 420,
      tailGrowPx: 48,
    });
    expect(capacity.effectiveCapPx).toBe(420);
    expect(capacity.absorbBudgetPx).toBe(420 - 56);
  });

  it("a smaller drag never caps the box below the placement's free room", () => {
    // Letterbox band (free room 200) with a 120px drag: the band still counts.
    const band = resolveTextBoxCapacity({ ...base, preferredCapPx: 120, freeCapPx: 200 });
    expect(band.pageBudgetPx).toBe(200 - 56);
    // A drag LARGER than the band covers the picture on purpose — honored.
    const tall = resolveTextBoxCapacity({ ...base, preferredCapPx: 300, freeCapPx: 200 });
    expect(tall.pageBudgetPx).toBe(300 - 56);
    // Side column: free room = the whole safe column; no tail growth past it.
    const side = resolveTextBoxCapacity({ ...base, preferredCapPx: 120, freeCapPx: 420 });
    expect(side.pageBudgetPx).toBe(420 - 56);
    expect(side.absorbBudgetPx).toBe(420 - 56);
  });

  it("uses scrolling when the placement cannot provide one full dialogue line", () => {
    expect(resolveTextBoxCapacity({
      ...base,
      safeCapPx: 70,
      chromePx: 52,
      contentHeightPx: 200,
    }).mode).toBe("scroll");
  });

  it("clamps effective height without mutating the preferred height", () => {
    const input = {
      ...base,
      preferredCapPx: 600,
      safeCapPx: 300,
      contentHeightPx: 100,
    };
    const capacity = resolveTextBoxCapacity(input);
    expect(capacity.effectiveCapPx).toBe(300);
    expect(input.preferredCapPx).toBe(600);
  });

  it("can spend the full measured side-column allowance", () => {
    const capacity = resolveTextBoxCapacity({
      ...base,
      preferredCapPx: 620,
      safeCapPx: 620,
      contentHeightPx: 500,
    });
    expect(capacity.effectiveCapPx).toBe(620);
    expect(capacity.pageBudgetPx).toBe(564);
    expect(capacity.mode).toBe("fit");
  });
});

describe("parseDelta", () => {
  it.each([
    ["+10", 10, false],
    ["-5", -5, false],
    ["7", 7, false],
    ["=50", 50, true],
    ["=0", 0, true],
    [" +3 ", 3, false],
  ])("parses %s", (raw, value, isAbsolute) => {
    expect(parseDelta(raw)).toEqual({ value, isAbsolute });
  });

  it("returns 0 for garbage input", () => {
    expect(parseDelta("banana")).toEqual({ value: 0, isAbsolute: false });
    expect(parseDelta("=banana")).toEqual({ value: 0, isAbsolute: true });
    expect(parseDelta("")).toEqual({ value: 0, isAbsolute: false });
  });

  it("rolls dice deterministically with an injected rng", () => {
    // rng → 0 rolls the minimum face (1 per die); rng → just-under-1 the max.
    expect(parseDelta("+2d6", () => 0)).toEqual({ value: 2, isAbsolute: false });
    expect(parseDelta("+2d6", () => 0.999999)).toEqual({ value: 12, isAbsolute: false });
    expect(parseDelta("-1d4", () => 0.999999)).toEqual({ value: -4, isAbsolute: false });
  });

  it("resolves ran(min,max) deterministically with an injected rng", () => {
    expect(parseDelta("+ran(5,15)", () => 0)).toEqual({ value: 5, isAbsolute: false });
    expect(parseDelta("+ran(5,15)", () => 0.999999)).toEqual({ value: 15, isAbsolute: false });
    expect(parseDelta("-ran(2,4)", () => 0)).toEqual({ value: -2, isAbsolute: false });
  });

  it("stays within dice/ran bounds with the real rng", () => {
    for (let i = 0; i < 50; i++) {
      const dice = parseDelta("+2d6").value;
      expect(dice).toBeGreaterThanOrEqual(2);
      expect(dice).toBeLessThanOrEqual(12);
      const ran = parseDelta("+ran(5,15)").value;
      expect(ran).toBeGreaterThanOrEqual(5);
      expect(ran).toBeLessThanOrEqual(15);
    }
  });
});

describe("computeOutfitSeriesStep", () => {
  it.each([
    // raw, currentIndex, count → next, wasClamped
    ["+1", 3, 10, 4, false],
    ["-1", 3, 10, 2, false],
    ["+2", 9, 10, 10, true], // clamped at top? 9+2=11 → 10
    ["5", 1, 10, 5, false], // absolute
    ["-5", 3, 10, 1, true], // 3-5=-2 → clamp to 1
    ["0", 3, 10, 1, true], // absolute 0 → clamp to 1
    ["99", 3, 10, 10, true], // absolute past end
    [" +1 ", 1, 3, 2, false], // whitespace tolerated
  ])("%s from index %i of %i → %i (clamped: %s)", (raw, index, count, next, wasClamped) => {
    expect(computeOutfitSeriesStep(raw, index, count)).toEqual({ next, wasClamped });
  });

  it("returns null on unparseable values (dice/ran are # stat:-only)", () => {
    expect(computeOutfitSeriesStep("banana", 1, 5)).toBeNull();
    expect(computeOutfitSeriesStep("+1d6", 1, 5)).toBeNull();
    expect(computeOutfitSeriesStep("ran(1,3)", 1, 5)).toBeNull();
    expect(computeOutfitSeriesStep("", 1, 5)).toBeNull();
    expect(computeOutfitSeriesStep("+", 1, 5)).toBeNull();
  });
});

describe("computeOutfitVarWrites", () => {
  const character = (path: string): Character =>
    ({
      id: "trainer",
      path,
      definition_path: `${path}/trainer.toml`,
      images: [],
      definition: {
        name: "Trainer",
        personality: "",
        outfit: {
          default: "workout",
          items: [
            {
              id: "workout",
              prompt: "gym clothes",
              folder: "workout",
              // States without explicit folders resolve to workout/1, workout/2, …
              // A transition into state 2 (folder workout/t2) sits between 1 and 2.
              series: [
                { state: 1, label: "fresh", prompt: "tier 1" },
                {
                  transition: 2,
                  label: "warmup",
                  beat_hint: "you are mid warm-up — breathe hard",
                  prompts: ["wiping sweat, mid workout"],
                },
                { state: 2, prompt: "tier 2" },
                { state: 3, prompt: "tier 3" },
              ],
            },
            { id: "formal", prompt: "a formal suit", folder: "formal" },
          ],
        },
      },
    }) as unknown as Character;

  it("produces the full VAR set for a series outfit", () => {
    const w = computeOutfitVarWrites("host", character("/chars/trainer"), "workout", 2, "");
    expect(w).not.toBeNull();
    expect(w!.vars).toMatchObject({
      host_outfit: "workout",
      host_outfit_index: 2,
      host_outfit_count: 3,
      host_outfit_at_start: false,
      host_outfit_at_end: false,
    });
    expect(String(w!.vars.host_outfit_folder)).toContain("/chars/trainer/");
  });

  it("clamps the index and sets at_start/at_end", () => {
    const first = computeOutfitVarWrites("host", character("/c"), "workout", 0, "");
    expect(first!.vars.host_outfit_index).toBe(1);
    expect(first!.vars.host_outfit_at_start).toBe(true);
    const last = computeOutfitVarWrites("host", character("/c"), "workout", 99, "");
    expect(last!.vars.host_outfit_index).toBe(3);
    expect(last!.vars.host_outfit_at_end).toBe(true);
  });

  it("returns null for an unknown outfit id", () => {
    expect(computeOutfitVarWrites("host", character("/c"), "nope", 1, "")).toBeNull();
  });

  // P2A.4 regression: an outfit LAYER folder change must reset the playlist so
  // media_next cycles the new tier instead of the previous one.
  it("requests a playlist reset when the layer folder changes (P2A.4)", () => {
    const w1 = computeOutfitVarWrites("host", character("/c"), "workout", 1, "");
    expect(w1!.resetPlaylist).toBe(true); // "" → workout/01

    const sameFolder = computeOutfitVarWrites("host", character("/c"), "workout", 1, w1!.folderAbs);
    expect(sameFolder!.resetPlaylist).toBe(false); // re-selecting the same layer is a no-op

    const nextLayer = computeOutfitVarWrites("host", character("/c"), "workout", 2, w1!.folderAbs);
    expect(nextLayer!.resetPlaylist).toBe(true); // workout/01 → workout/02
  });

  // _outfit_has_transition: YAML transition into NEXT state exists AND its
  // edge folder holds indexed images (probe injected; default = no assets).
  it("sets _outfit_has_transition from the YAML edge + asset probe", () => {
    const withAssets = (folder: string) => folder.endsWith("/workout/t2");

    // At state 1: transition into 2 declared + assets → true.
    const w1 = computeOutfitVarWrites("host", character("/c"), "workout", 1, "", withAssets);
    expect(w1!.vars.host_outfit_has_transition).toBe(true);

    // Same edge but no assets → false (default probe).
    const w1NoAssets = computeOutfitVarWrites("host", character("/c"), "workout", 1, "");
    expect(w1NoAssets!.vars.host_outfit_has_transition).toBe(false);

    // At state 2: no transition into 3 declared → false even with assets everywhere.
    const w2 = computeOutfitVarWrites("host", character("/c"), "workout", 2, "", () => true);
    expect(w2!.vars.host_outfit_has_transition).toBe(false);

    // At the final state: no next state → false.
    const w3 = computeOutfitVarWrites("host", character("/c"), "workout", 3, "", () => true);
    expect(w3!.vars.host_outfit_has_transition).toBe(false);

    // Plain outfit → false.
    const wp = computeOutfitVarWrites("host", character("/c"), "formal", 1, "", () => true);
    expect(wp!.vars.host_outfit_has_transition).toBe(false);
  });

  it("counts STATES only — transitions never consume an index", () => {
    const w = computeOutfitVarWrites("host", character("/c"), "workout", 2, "");
    expect(w!.vars.host_outfit_count).toBe(3); // 3 states, 1 transition in the list
    expect(String(w!.vars.host_outfit_folder)).toBe("/c/workout/2");
  });
});

describe("computeOutfitClearVars (# outfit: none / un-worn state)", () => {
  it("resets to the empty/un-worn VAR set → bare character-root scope", () => {
    const w = computeOutfitClearVars("host", "/c/workout/2");
    expect(w.vars).toEqual({
      host_outfit: "",
      host_outfit_label: "",
      host_outfit_folder: "",
      host_outfit_index: 1,
      host_outfit_count: 1,
      host_outfit_at_start: true,
      host_outfit_at_end: true,
      host_outfit_has_transition: false,
    });
    expect(w.folderAbs).toBe("");
  });

  it("resets the playlist only when a layer folder was active", () => {
    // Was wearing an outfit (non-empty folder) → dropping it changes the layer.
    expect(computeOutfitClearVars("host", "/c/workout/2").resetPlaylist).toBe(true);
    // Already un-worn (empty/absent folder) → nothing to reset.
    expect(computeOutfitClearVars("host", "").resetPlaylist).toBe(false);
    expect(computeOutfitClearVars("host", null).resetPlaylist).toBe(false);
  });
});

describe("computeOutfitTransitionPlan", () => {
  const character = (path = "/c"): Character =>
    ({
      id: "trainer",
      path,
      definition_path: `${path}/trainer.toml`,
      images: [],
      definition: {
        name: "Trainer",
        personality: "",
        outfit: {
          items: [
            {
              id: "armor",
              prompt: "plate armor",
              series: [
                { state: 1, label: "pristine", prompt: "pristine plate" },
                {
                  transition: 2,
                  label: "flail hit",
                  beat_hint: "you are being struck — react with pain",
                  prompts: ["struck by ball and chain"],
                },
                { state: 2, label: "scratched", prompt: "scratched plate" },
                { state: 3, label: "charred", prompt: "charred plate" }, // jump cut: no transition
              ],
            },
            { id: "casual", prompt: "hoodie and jeans" },
          ],
        },
      },
    }) as unknown as Character;

  it("plays when the edge has a declared transition and assets (advance +1)", () => {
    const plan = computeOutfitTransitionPlan(character(), "armor", 1, (f) => f === "/c/armor/t2");
    expect(plan).toMatchObject({
      kind: "show",
      nextIndex: 2,
      edgeFolderAbs: "/c/armor/t2",
      transitionLabel: "flail hit",
      transitionBeatHint: "you are being struck — react with pain",
      destLabel: "scratched",
    });
  });

  it("skips with no_assets but STILL advances when the edge folder is empty", () => {
    const plan = computeOutfitTransitionPlan(character(), "armor", 1, () => false);
    expect(plan).toMatchObject({ kind: "skip", reason: "no_assets", nextIndex: 2, destLabel: "scratched" });
  });

  it("skips with no_assets when the definition has no transition entry (jump cut)", () => {
    // State 2 → 3 has no transition declared; assets everywhere can't help.
    const plan = computeOutfitTransitionPlan(character(), "armor", 2, () => true);
    expect(plan).toMatchObject({ kind: "skip", reason: "no_assets", nextIndex: 3, destLabel: "charred" });
  });

  it("skips at_end WITHOUT advancing", () => {
    const plan = computeOutfitTransitionPlan(character(), "armor", 3, () => true);
    expect(plan).toMatchObject({ kind: "skip", reason: "at_end", nextIndex: 3 });
  });

  it("skips not_series for plain outfits and unknown ids, index untouched", () => {
    expect(computeOutfitTransitionPlan(character(), "casual", 1, () => true)).toMatchObject({
      kind: "skip", reason: "not_series", nextIndex: 1,
    });
    expect(computeOutfitTransitionPlan(character(), "nope", 4, () => true)).toMatchObject({
      kind: "skip", reason: "not_series", nextIndex: 4,
    });
  });

  it("honours an explicit transition folder: override", () => {
    const char = character();
    const item = char.definition.outfit!.items![0];
    (item.series![1] as { folder?: string }).folder = "armor/special_fx";
    const plan = computeOutfitTransitionPlan(char, "armor", 1, (f) => f === "/c/armor/special_fx");
    expect(plan).toMatchObject({ kind: "show", edgeFolderAbs: "/c/armor/special_fx" });
  });
});

describe("pickTransitionImage", () => {
  const media = (path: string): StoryMedia =>
    ({ path, filename: path.split("/").pop()! }) as StoryMedia;
  const files = [
    media("/c/armor/t2/hit_a.png"),
    media("/c/armor/t2/hit_b.png"),
    media("/c/armor/2/state.png"), // outside the edge folder — never picked
  ];

  it("picks deterministically with an injected rng, edge-folder scoped", () => {
    expect(pickTransitionImage(files, "/c/armor/t2", () => 0)!.filename).toBe("hit_a.png");
    expect(pickTransitionImage(files, "/c/armor/t2", () => 0.999)!.filename).toBe("hit_b.png");
  });

  it("returns null on an empty pool", () => {
    expect(pickTransitionImage(files, "/c/armor/t3", () => 0)).toBeNull();
    expect(pickTransitionImage([], "/c/armor/t2", () => 0)).toBeNull();
  });
});

describe("series resolution helpers (outfitSelector)", () => {
  const item = {
    id: "armor",
    prompt: "plate armor",
    series: [
      { state: 1, label: "pristine", prompt: "pristine plate" },
      { transition: 2, prompts: ["hit"] },
      { state: 2, prompt: "scratched plate", folder: "armor/scuffed" },
      { state: 3, prompt: "charred plate" },
    ],
  };

  it("seriesStates filters transitions and keeps document order", () => {
    expect(seriesStates(item).map((s) => s.state)).toEqual([1, 2, 3]);
    expect(outfitCount(item)).toBe(3);
  });

  it("findTransitionInto keys on the explicit destination number", () => {
    expect(findTransitionInto(item, 2)?.prompts).toEqual(["hit"]);
    expect(findTransitionInto(item, 3)).toBeNull(); // jump cut
  });

  it("resolveOutfitFolder keeps ordinal defaults with transitions interleaved", () => {
    expect(resolveOutfitFolder(item, 1)).toBe("armor/1");
    expect(resolveOutfitFolder(item, 2)).toBe("armor/scuffed"); // per-state override
    expect(resolveOutfitFolder(item, 3)).toBe("armor/3");
  });

  it("resolveTransitionFolder defaults to <base>/t<N> with folder override", () => {
    expect(resolveTransitionFolder(item, 2)).toBe("armor/t2");
    const overridden = {
      ...item,
      series: [
        { state: 1, prompt: "a" },
        { transition: 2, prompts: ["x"], folder: "armor/impact" },
        { state: 2, prompt: "b" },
      ],
    };
    expect(resolveTransitionFolder(overridden, 2)).toBe("armor/impact");
  });
});

describe("parseHudActionValue", () => {
  it("parses the sandboxed action-knot form", () => {
    expect(parseHudActionValue("fire, Fire Weapons, fire_action")).toEqual({
      id: "fire", label: "Fire Weapons", targetKnot: "fire_action", direct: false,
    });
  });

  it("parses the direct -> route form", () => {
    expect(parseHudActionValue("advance, Advance Level, -> stage_advance")).toEqual({
      id: "advance", label: "Advance Level", targetKnot: "stage_advance", direct: true,
    });
  });

  it("rejects malformed values", () => {
    expect(parseHudActionValue("only, two")).toBeNull();
    expect(parseHudActionValue("a, b, ->")).toBeNull();
    expect(parseHudActionValue("a, , knot")).toBeNull();
  });
});

describe("resolveOutfitSlotName", () => {
  it("prefers # outfit_for: over the speaker", () => {
    expect(resolveOutfitSlotName("host", "guide", ["host", "guide"])).toBe("host");
  });

  it("falls back to the speaker", () => {
    expect(resolveOutfitSlotName(undefined, "guide", ["host", "guide"])).toBe("guide");
  });

  it("falls back to the sole slot of a single-character story", () => {
    // A logic-only knot after a knot change has no # speaker: in scope —
    // the ladder's stage_advance_countup regression.
    expect(resolveOutfitSlotName(undefined, undefined, ["host"])).toBe("host");
  });

  it("returns null with no target in a multi-character story", () => {
    expect(resolveOutfitSlotName(undefined, undefined, ["host", "guide"])).toBeNull();
  });

  it("treats blank values as absent", () => {
    expect(resolveOutfitSlotName("  ", "", ["host"])).toBe("host");
  });
});

describe("parseMediaOptions", () => {
  it("maps every media_* companion tag", () => {
    const tags = {
      media_transition: "fade",
      media_effect: "blur",
      media_loop: "true",
      media_start: "2",
      media_end: "8",
      media_persistent: "true",
      media_threshold: "0.25",
      media_not: "cart, night",
      media_from: "story",
      media_type: "video",
      media_fit: "cover",
    } as unknown as StoryTags;
    expect(parseMediaOptions(tags)).toEqual({
      transition: "fade",
      effect: "blur",
      loop: "true",
      start: "2",
      end: "8",
      persistent: true,
      threshold: 0.25,
      not: "cart, night",
      from: "story",
      type: "video",
      fit: "cover",
    });
  });

  it("defaults cleanly when no media tags are present", () => {
    const o = parseMediaOptions({} as StoryTags);
    expect(o.transition).toBeNull();
    // Tri-state: an absent tag must NOT read as "false" — it means "leave the
    // persistence mode alone".
    expect(o.persistent).toBeUndefined();
    expect(o.threshold).toBeUndefined();
    expect(o.from).toBeNull();
  });

  it("treats non-'true' persistent values as false", () => {
    expect(parseMediaOptions({ media_persistent: "yes" } as unknown as StoryTags).persistent).toBe(false);
    expect(parseMediaOptions({ media_persistent: "false" } as unknown as StoryTags).persistent).toBe(false);
  });
});

describe("buildDefaultPlaylist", () => {
  const media = (path: string): StoryMedia =>
    ({ path, filename: path.split("/").pop()!, media_type: "Image" }) as unknown as StoryMedia;
  const files = [
    media("/story/media/b.png"),
    media("/chars/t/workout/02.png"),
    media("/chars/t/workout/01.png"),
    media("/chars/t/workout2/01.png"), // boundary trap: not under workout/
    media("/story/media/a.png"),
  ];

  it("filters to the first tier (boundary-aware) and sorts by filename", () => {
    const built = buildDefaultPlaylist(files, [["/chars/t/workout"], null]);
    expect(built.files.map((m) => m.path)).toEqual([
      "/chars/t/workout/01.png",
      "/chars/t/workout/02.png",
    ]);
    expect(built.key).toBe("/chars/t/workout");
  });

  it("falls through an empty tier to the next one", () => {
    // Empty outfit layer folder → broaden to character + story, like the
    // semantic-search door does.
    const built = buildDefaultPlaylist(files, [
      ["/chars/t/ladder/3"],
      ["/chars/t", "/story/media"],
      null,
    ]);
    expect(built.files.map((m) => m.filename)).toEqual(["01.png", "01.png", "02.png", "a.png", "b.png"]);
    expect(built.key).toBe("/chars/t;/story/media");
  });

  it("a story-root tier is story media only — the story's characters/ cast stays out", () => {
    const lib = [
      media("/story/scene.png"),
      media("/story/media/a.png"),
      media("/story/characters/bob/front.png"),
    ];
    const asStory = buildDefaultPlaylist(lib, [["/story"], null], "/story");
    expect(asStory.files.map((m) => m.path)).toEqual(["/story/media/a.png", "/story/scene.png"]);
    // The cast member's own root admits its files.
    const asCast = buildDefaultPlaylist(lib, [["/story/characters/bob", "/story"]], "/story");
    expect(asCast.files.map((m) => m.filename)).toEqual(["a.png", "front.png", "scene.png"]);
  });

  it("returns all files sorted for a null (all-media) tier", () => {
    const built = buildDefaultPlaylist(files, [null]);
    expect(built.files).toHaveLength(files.length);
    expect(built.files.map((m) => m.filename)).toEqual(["01.png", "01.png", "02.png", "a.png", "b.png"]);
    expect(built.key).toBe("__all__");
  });

  it("returns an empty playlist keyed to the last tier when every tier is empty", () => {
    const built = buildDefaultPlaylist([], [["/chars/t/ladder/3"], null]);
    expect(built.files).toEqual([]);
    expect(built.key).toBe("__all__");
  });

  it("does not mutate the input array", () => {
    const before = [...files];
    buildDefaultPlaylist(files, [null]);
    expect(files).toEqual(before);
  });
});

describe("resolveFolderPlaylistCursor", () => {
  it("resumes the saved cursor for the same folder key", () => {
    expect(resolveFolderPlaylistCursor("f", "f", 3, 5)).toEqual({ index: 3, key: "f", cursor: 3, fresh: false });
  });

  it("restarts fresh at 0 for a new folder key", () => {
    expect(resolveFolderPlaylistCursor("g", "f", 3, 5)).toEqual({ index: 0, key: "g", cursor: 0, fresh: true });
  });

  it("restarts fresh at 0 when the saved cursor is out of range", () => {
    expect(resolveFolderPlaylistCursor("f", "f", 7, 5)).toEqual({ index: 0, key: "f", cursor: 0, fresh: true });
  });

  it("restarts fresh at 0 when there was no previous key", () => {
    expect(resolveFolderPlaylistCursor("f", null, 0, 5)).toEqual({ index: 0, key: "f", cursor: 0, fresh: true });
  });
});

describe("splitEventFramesFromMoments / formatDirectorsRecall", () => {
  const frame = (timestamp: number, text: string, kind = "input") => ({
    speaker: kind === "event" ? "[Memory event]" : null,
    text,
    beat: null,
    timestamp,
    kind,
  });
  const moment = (...frames: ReturnType<typeof frame>[]): RawMoment => ({
    frames,
    relevance: 1.0,
    center_timestamp: frames[0]?.timestamp ?? 0,
  });

  it("extracts event frames verbatim and leaves the window dialogue behind", () => {
    const input = [
      moment(
        frame(100, "New York Knicks!", "utterance"),
        frame(101, "The player asked you to remember purple cows.", "event")
      ),
      moment(frame(200, "The player completed the story.", "outcome")),
    ];
    const { moments, events } = splitEventFramesFromMoments(input);
    expect(events).toEqual([
      { timestamp: 101, text: "The player asked you to remember purple cows." },
    ]);
    // Dialogue window survives; the outcome frame stays for compaction.
    expect(moments).toHaveLength(2);
    expect(moments[0].frames.map((f) => f.kind)).toEqual(["utterance"]);
    expect(moments[1].frames.map((f) => f.kind)).toEqual(["outcome"]);
  });

  it("drops moments that were only an event frame, dedupes, caps, truncates newest-first", () => {
    const long = "x".repeat(400);
    const input = [
      moment(frame(10, "oldest note", "event")),
      moment(frame(40, long, "event")),
      moment(frame(30, "note c", "event")),
      moment(frame(20, "note b", "event")),
      moment(frame(30, "note c", "event")), // duplicate across moments
    ];
    const { moments, events } = splitEventFramesFromMoments(input);
    expect(moments).toEqual([]); // every moment lost all frames
    expect(events).toHaveLength(3); // capped
    expect(events.map((e) => e.timestamp)).toEqual([40, 30, 20]); // newest-first, oldest dropped
    expect(events[0].text.length).toBe(300);
    expect(events[0].text.endsWith("…")).toBe(true);
  });

  it("formats the Director's-recall block with time-ago labels, empty for no events", () => {
    expect(formatDirectorsRecall([], () => "never")).toBe("");
    const block = formatDirectorsRecall(
      [{ timestamp: 101, text: "purple cows on the side of the road" }],
      () => "3 days ago"
    );
    expect(block).toContain("📌 Director's recall");
    expect(block).toContain("word for word");
    expect(block).toContain("- [3 days ago] purple cows on the side of the road");
  });
});

describe("dedupeMomentsByFrame", () => {
  const frame = (timestamp: number, text: string) => ({
    speaker: null,
    text,
    beat: null,
    timestamp,
    kind: "input",
  });
  const moment = (relevance: number, ...frames: ReturnType<typeof frame>[]): RawMoment => ({
    frames,
    relevance,
    center_timestamp: frames[0]?.timestamp ?? 0,
  });

  it("drops frames already seen in an earlier moment (earlier moment wins)", () => {
    const authored = moment(1.0, frame(100, "dragon slain"), frame(101, "New York Knicks!"));
    const search = moment(0.8, frame(101, "New York Knicks!"), frame(102, "what a day"));
    const out = dedupeMomentsByFrame([authored, search]);
    expect(out).toHaveLength(2);
    expect(out[0].frames.map((f) => f.text)).toEqual(["dragon slain", "New York Knicks!"]);
    expect(out[1].frames.map((f) => f.text)).toEqual(["what a day"]);
  });

  it("drops moments that lose every frame", () => {
    const a = moment(1.0, frame(100, "same"));
    const b = moment(0.5, frame(100, "same"));
    expect(dedupeMomentsByFrame([a, b])).toHaveLength(1);
  });

  it("keeps same-second frames with different text distinct", () => {
    const a = moment(1.0, frame(100, "first line"));
    const b = moment(0.5, frame(100, "second line"));
    const out = dedupeMomentsByFrame([a, b]);
    expect(out).toHaveLength(2);
  });

  it("returns empty for empty input", () => {
    expect(dedupeMomentsByFrame([])).toEqual([]);
  });
});


describe("text-box placement (P3)", () => {
  // Helper: a landscape 1920×1080 container unless overridden.
  const base = (over: Partial<PlacementInput> = {}): PlacementInput => ({
    containerW: 1920,
    containerH: 1080,
    mediaW: 800,
    mediaH: 1200,
    fit: "contain",
    current: "overlay",
    ...over,
  });

  describe("computeContainDeadSpace", () => {
    it("portrait media in a landscape container pillarboxes symmetrically", () => {
      // scale = min(1920/800, 1080/1200) = 0.9 → dispW 720 → pillar 600/side
      const d = computeContainDeadSpace(1920, 1080, 800, 1200);
      expect(d.pillarPerSidePx).toBeCloseTo(600);
      expect(d.letterboxPerBandPx).toBe(0);
    });

    it("ultrawide media letterboxes top and bottom", () => {
      // scale = min(1920/2000, 1080/500) = 0.96 → dispH 480 → band 300
      const d = computeContainDeadSpace(1920, 1080, 2000, 500);
      expect(d.letterboxPerBandPx).toBeCloseTo(300);
      expect(d.pillarPerSidePx).toBe(0);
    });

    it("exact aspect match has no dead space", () => {
      const d = computeContainDeadSpace(1920, 1080, 960, 540);
      expect(d.pillarPerSidePx).toBe(0);
      expect(d.letterboxPerBandPx).toBe(0);
    });

    it("degenerate dimensions yield zeros", () => {
      expect(computeContainDeadSpace(0, 1080, 800, 1200)).toEqual({
        pillarPerSidePx: 0,
        letterboxPerBandPx: 0,
      });
      expect(computeContainDeadSpace(1920, 1080, -5, 1200)).toEqual({
        pillarPerSidePx: 0,
        letterboxPerBandPx: 0,
      });
    });
  });

  describe("resolveTextPlacement", () => {
    it("no media → overlay with null geometry", () => {
      const r = resolveTextPlacement(base({ mediaW: null, mediaH: null }));
      expect(r).toEqual({ placement: "overlay", sideColumnPx: null, letterboxBandPx: null });
    });

    it("cover fit → overlay even with pillar-friendly media", () => {
      expect(resolveTextPlacement(base({ fit: "cover" })).placement).toBe("overlay");
    });

    it("zero-size container → overlay", () => {
      expect(resolveTextPlacement(base({ containerW: 0 })).placement).toBe("overlay");
    });

    // Container width giving EXACTLY pillar = p for a media narrower than
    // tall: media 100×1080 in W×1080 → dispW 100 → pillar = (W-100)/2.
    const withPillar = (p: number, current: TextPlacement = "overlay") =>
      base({ containerW: 100 + 2 * p, mediaW: 100, mediaH: 1080, current });

    it("enters side-right at the enter gate, not below", () => {
      expect(resolveTextPlacement(withPillar(SIDE_ENTER_PX - 1)).placement).toBe("overlay");
      const r = resolveTextPlacement(withPillar(SIDE_ENTER_PX));
      expect(r.placement).toBe("side-right");
      expect(r.sideColumnPx).toBe(SIDE_ENTER_PX);
      expect(r.letterboxBandPx).toBeNull();
    });

    it("holds side-right down to the exit gate (hysteresis)", () => {
      expect(resolveTextPlacement(withPillar(SIDE_EXIT_PX + 5, "side-right")).placement).toBe(
        "side-right"
      );
      expect(resolveTextPlacement(withPillar(SIDE_EXIT_PX - 1, "side-right")).placement).toBe(
        "overlay"
      );
    });

    // Container height giving EXACTLY band = b: media 1920×100 in 1920×H →
    // dispH 100 → band = (H-100)/2.
    const withBand = (b: number, current: TextPlacement = "overlay") =>
      base({ containerH: 100 + 2 * b, mediaW: 1920, mediaH: 100, current });

    it("enters letterbox-bottom at the enter gate, not below", () => {
      expect(resolveTextPlacement(withBand(LETTERBOX_ENTER_PX - 1)).placement).toBe("overlay");
      const r = resolveTextPlacement(withBand(LETTERBOX_ENTER_PX));
      expect(r.placement).toBe("letterbox-bottom");
      expect(r.letterboxBandPx).toBe(LETTERBOX_ENTER_PX);
      expect(r.sideColumnPx).toBeNull();
    });

    it("holds letterbox-bottom down to the exit gate", () => {
      expect(
        resolveTextPlacement(withBand(LETTERBOX_EXIT_PX + 1, "letterbox-bottom")).placement
      ).toBe("letterbox-bottom");
      expect(
        resolveTextPlacement(withBand(LETTERBOX_EXIT_PX - 1, "letterbox-bottom")).placement
      ).toBe("overlay");
    });

    it("hysteresis discount applies only to the held placement", () => {
      // Held side-right but the pillar collapsed; the letterbox candidate is
      // above ITS exit gate yet below its enter gate → must NOT be adopted.
      const r = resolveTextPlacement(
        withBand(LETTERBOX_ENTER_PX - 10, "side-right")
      );
      expect(r.placement).toBe("overlay");
    });

    it("media swap letterbox→side uses the side ENTER gate", () => {
      expect(
        resolveTextPlacement(withPillar(SIDE_ENTER_PX, "letterbox-bottom")).placement
      ).toBe("side-right");
      expect(
        resolveTextPlacement(withPillar(SIDE_ENTER_PX - 1, "letterbox-bottom")).placement
      ).toBe("overlay");
    });

    it("tiny container → overlay", () => {
      expect(
        resolveTextPlacement(base({ containerW: 400, containerH: 300 })).placement
      ).toBe("overlay");
    });

    it("pin forces the placement and floors geometry to the enter gate", () => {
      // Pin side-right with NO dead space (cover fit) → still side-right,
      // column floored to a usable width.
      const pinned = resolveTextPlacement(base({ fit: "cover", pin: "side-right" }));
      expect(pinned.placement).toBe("side-right");
      expect(pinned.sideColumnPx).toBe(SIDE_ENTER_PX);
      // Pin with real dead space wider than the floor → measured width wins.
      const wide = resolveTextPlacement({ ...withPillar(600), pin: "side-right" });
      expect(wide.sideColumnPx).toBe(600);
      // Pin overlay while auto would pick side-right → overlay.
      expect(resolveTextPlacement({ ...withPillar(600), pin: "overlay" }).placement).toBe(
        "overlay"
      );
      // Pin letterbox with no dead space → floored band.
      const band = resolveTextPlacement(base({ mediaW: null, mediaH: null, pin: "letterbox-bottom" }));
      expect(band.placement).toBe("letterbox-bottom");
      expect(band.letterboxBandPx).toBe(LETTERBOX_ENTER_PX);
    });

    it("never produces side-left over an input sweep", () => {
      const seen = new Set<string>();
      for (const w of [300, 700, 1280, 1920, 3440]) {
        for (const h of [200, 480, 720, 1080, 1440]) {
          for (const [mw, mh] of [[800, 1200], [2000, 500], [960, 540], [100, 1080]]) {
            for (const current of ["overlay", "side-right", "letterbox-bottom"] as const) {
              seen.add(
                resolveTextPlacement({
                  containerW: w, containerH: h, mediaW: mw, mediaH: mh,
                  fit: "contain", current,
                }).placement
              );
            }
          }
        }
      }
      expect([...seen].sort()).toEqual(["letterbox-bottom", "overlay", "side-right"]);
    });
  });
});

// ── SPLIT-P1 extractions ────────────────────────────────────────────────────

describe("spokenProseText (a quoted authored line is said by the speaker)", () => {
  it("returns the words of a wholly quoted line, without the marks", () => {
    expect(spokenProseText('"Sit down."')).toBe("Sit down.");
    expect(spokenProseText("  “Sit down.”  ")).toBe("Sit down.");
  });

  it("is null for narration — including narration that quotes mid-line", () => {
    expect(spokenProseText("She raises a hand.")).toBeNull();
    expect(spokenProseText('She says "stop" and turns away.')).toBeNull();
    expect(spokenProseText("")).toBeNull();
    expect(spokenProseText("...")).toBeNull();
  });

  it("keeps only the spoken spans of a quote + narration line, in order", () => {
    expect(spokenProseText('"Stop." She raises a hand. "Not here."')).toBe("Stop. Not here.");
    expect(spokenProseText("“Stop,” she says. “Not here.”")).toBe("Stop, Not here.");
  });

  it("takes an unclosed quote whole, and treats empty quotes as nothing said", () => {
    expect(spokenProseText('"I never finished')).toBe("I never finished");
    expect(spokenProseText('""')).toBeNull();
  });

  it("leaves apostrophes and inner single quotes alone", () => {
    expect(spokenProseText(`"Don't call it 'luck'."`)).toBe("Don't call it 'luck'.");
  });
});

describe("resolveProseBeatOrder (document-order prose/beat playout)", () => {
  it("returns 'none' when no prose has accumulated", () => {
    expect(
      resolveProseBeatOrder({
        contentText: "some text",
        accumulatedText: [],
        accumulatedTextStitch: null,
        beatStitch: "scene.beat",
      })
    ).toEqual({ holdBackLastLine: false, order: "none" });
  });

  it("holds back the beat's own tag-line prose (last accumulated line matches)", () => {
    const decision = resolveProseBeatOrder({
      contentText: "She smiles.",
      accumulatedText: ["She smiles."],
      accumulatedTextStitch: "scene.beat",
      beatStitch: "scene.beat",
    });
    // Only line was the beat's own prose → nothing earlier remains.
    expect(decision).toEqual({ holdBackLastLine: true, order: "none" });
  });

  it("does not hold back the '...' pause marker", () => {
    const decision = resolveProseBeatOrder({
      contentText: "...",
      accumulatedText: ["..."],
      accumulatedTextStitch: "scene.a",
      beatStitch: "scene.b",
    });
    expect(decision.holdBackLastLine).toBe(false);
    expect(decision.order).toBe("append");
  });

  it("appends (no tap) when prose finished in an earlier stitch of the SAME knot", () => {
    const decision = resolveProseBeatOrder({
      contentText: null,
      accumulatedText: ["The stage darkens."],
      accumulatedTextStitch: "scene.stage_2",
      beatStitch: "scene.beat_stitch",
    });
    expect(decision.order).toBe("append");
  });

  it("defers (tap) when the prose came from a DIFFERENT knot", () => {
    const decision = resolveProseBeatOrder({
      contentText: null,
      accumulatedText: ["Elsewhere..."],
      accumulatedTextStitch: "intro.outro",
      beatStitch: "scene.beat",
    });
    expect(decision.order).toBe("defer");
  });

  it("defers when prose and beat share the same stitch (tap-to-generate)", () => {
    const decision = resolveProseBeatOrder({
      contentText: "Beat tag-line prose",
      accumulatedText: ["Earlier prose in segment", "Beat tag-line prose"],
      accumulatedTextStitch: "scene.beat",
      beatStitch: "scene.beat",
    });
    expect(decision).toEqual({ holdBackLastLine: true, order: "defer" });
  });

  it("defers when either stitch label is unknown", () => {
    expect(
      resolveProseBeatOrder({
        contentText: null,
        accumulatedText: ["prose"],
        accumulatedTextStitch: null,
        beatStitch: "scene.beat",
      }).order
    ).toBe("defer");
    expect(
      resolveProseBeatOrder({
        contentText: null,
        accumulatedText: ["prose"],
        accumulatedTextStitch: "scene.a",
        beatStitch: null,
      }).order
    ).toBe("defer");
  });

  it("does not hold back when the last accumulated line differs from content text", () => {
    const decision = resolveProseBeatOrder({
      contentText: "New line",
      accumulatedText: ["Old line"],
      accumulatedTextStitch: "scene.a",
      beatStitch: "scene.b",
    });
    expect(decision.holdBackLastLine).toBe(false);
    expect(decision.order).toBe("append");
  });
});

describe("extractDialogue (LLM response parsing)", () => {
  it("parses a complete JSON response", () => {
    expect(extractDialogue('{"dialogue": "Hello there."}')).toBe("Hello there.");
  });

  it("strips code fences before parsing", () => {
    expect(extractDialogue('```json\n{"dialogue": "Fenced."}\n```')).toBe("Fenced.");
  });

  it("extracts from truncated JSON and unescapes", () => {
    expect(extractDialogue('{"dialogue": "Line one\\nLine two')).toBe("Line one\nLine two");
  });

  it("flags unparseable JSON-looking content as truncated", () => {
    expect(extractDialogue('{"internal": "no dialogue key here"')).toBe("[Response was truncated]");
  });

  it("suppresses prompt leakage", () => {
    expect(extractDialogue("## OUTPUT FORMAT\nRespond with...")).toBe(
      "[The character pauses thoughtfully...]"
    );
  });

  it("suppresses conversation-format echoing (Name: ...)", () => {
    expect(extractDialogue("Esmeralda: I already said this.")).toBe(
      "[The character pauses thoughtfully...]"
    );
  });

  it("still flags an echoed internal key, but action is no longer a prompt field to flag", () => {
    expect(extractDialogue('Sure. "internal": leaked')).toBe("[The character pauses thoughtfully...]");
    // `action` was dropped from the output format (2026-10-19); a reply that
    // happens to contain the token is ordinary text.
    expect(extractDialogue('The "action": here is yours.')).toBe('The "action": here is yours.');
  });

  it("passes plain text through", () => {
    expect(extractDialogue("Just a plain reply.")).toBe("Just a plain reply.");
  });

  // The 2026-11-03 failure: under a repeat penalty the model returned the
  // monologue's numbered list as a JSON ARRAY and every model statement was
  // dropped. Flag-off fallback — with the grammar on this shape cannot occur.
  it("joins an array-shaped dialogue into lines", () => {
    const reply =
      '```json\n{\n  "dialogue": [\n    "1. Every clue matters.",\n    "2. Patience pays off.",\n    "3. \\"The truth always surfaces.\\""\n  ],\n  "internal": "x",\n  "expression": "Composed"\n}\n```';
    expect(extractDialogue(reply)).toBe(
      '1. Every clue matters.\n2. Patience pays off.\n3. "The truth always surfaces."'
    );
    // Non-string items are ignored; an all-junk array still reads as truncated.
    expect(extractDialogue('{"dialogue": ["a", 2, "b"]}')).toBe("a\nb");
    expect(extractDialogue('{"dialogue": [1, 2]}')).toBe("[Response was truncated]");
  });

  it("recovers the complete elements of a truncated array-shaped dialogue", () => {
    expect(extractDialogue('{"dialogue": ["First line.", "Second li')).toBe("First line.");
    expect(extractDialogue('{"dialogue": ["One\\nTwo", "Three"')).toBe("One\nTwo\nThree");
  });
});

describe("extractJsonStringField", () => {
  it("extracts a named string field", () => {
    expect(extractJsonStringField('{"internal": "thinking hard"}', "internal")).toBe("thinking hard");
  });
  it("unescapes JSON escapes via JSON.parse", () => {
    expect(extractJsonStringField('{"internal": "line\\none"}', "internal")).toBe("line\none");
  });
  it("returns null when the field is absent", () => {
    expect(extractJsonStringField('{"other": "x"}', "internal")).toBeNull();
  });
});

describe("clampLocalStat", () => {
  it("bounds relationship stats to [-100, 100]", () => {
    expect(clampLocalStat("standing", 150)).toBe(100);
    expect(clampLocalStat("willing", -150)).toBe(-100);
    expect(clampLocalStat("standing", 42)).toBe(42);
  });
  it("floors custom stats at 0", () => {
    expect(clampLocalStat("coins", -5)).toBe(0);
    expect(clampLocalStat("coins", 7)).toBe(7);
  });
});

describe("parseTimeString", () => {
  it("parses HH:MM:SS, MM:SS, and SS", () => {
    expect(parseTimeString("1:02:03")).toBe(3723);
    expect(parseTimeString("2:30")).toBe(150);
    expect(parseTimeString("45")).toBe(45);
  });
});

// A character's .mv2 is witness-scoped — it holds lines other characters
// spoke in their presence. These two formatters are the last step before the
// prompt, and both used to present every stored line as the character's own.
describe("formatCompactedMemories", () => {
  const block = (said: string[], heard: string[] = [], unattributed: string[] = []) =>
    formatCompactedMemories({ said, heard, unattributed });

  it("returns nothing when every channel is empty", () => {
    expect(block([], [], [])).toBe("");
  });

  it("keeps the pre-split shape when nothing was overheard", () => {
    // Every single-party story takes this path; the block (and its KV-cache
    // prefix) must not drift.
    expect(block(["You remember the player hates basketball."])).toBe(
      "🧠 Your memories (background from past sessions):\n" +
        "- You remember the player hates basketball.\n" +
        "IMPORTANT: These are BACKGROUND CONTEXT only. Do NOT dump or list them.\n" +
        "For greetings: Say their name if you know it. Pick ONE memory to reference naturally — " +
        "like reminding them of something that happened. Let your current read on the player set the tone " +
        "(warm if they stand well with you, cold/hostile if not).\n"
    );
  });

  it("splits the two channels under their own headers", () => {
    const out = block(["You warned them off."], ["You heard Briggs call them a rookie."]);
    expect(out).toContain("Things YOU said or did:\n- You warned them off.");
    expect(out).toContain(
      "Things you OVERHEARD — other people said these, NOT you:\n- You heard Briggs call them a rookie."
    );
    expect(out).toContain("never as your own words or your own experience.");
  });

  it("omits an empty channel's header", () => {
    const out = block([], ["You heard Briggs call them a rookie."]);
    expect(out).not.toContain("Things YOU said or did:");
    expect(out).toContain("Things you OVERHEARD");
  });

  it("claims no authorship for unattributed statements", () => {
    // The model ignored the schema or the JSON was salvaged — nobody vouched
    // for whose memory these are, so neither header may appear.
    const out = block([], [], ["Something happened."]);
    expect(out).toContain("- Something happened.");
    expect(out).not.toContain("Things YOU said or did:");
    expect(out).not.toContain("Things you OVERHEARD");
  });
});

describe("formatRawMomentsForGreeting", () => {
  const moment = (frames: Array<Partial<RawMoment["frames"][number]>>): RawMoment => ({
    frames: frames.map((f) => ({
      speaker: null,
      text: "line",
      beat: null,
      internal: null,
      expression: null,
      timestamp: 100,
      kind: "utterance",
      ...f,
    })),
    relevance: 0.9,
    center_timestamp: 100,
  });

  it("attributes each frame to whoever actually spoke it", () => {
    const out = formatRawMomentsForGreeting(
      [
        moment([
          { speaker: "Control", text: "Voice match confirmed." },
          { speaker: "Sergeant Briggs", text: "Sit down, kid." },
          { speaker: null, text: "Who are you?" },
        ]),
      ],
      "Control",
      7
    );
    expect(out).toContain(`You (Control): "Voice match confirmed."`);
    expect(out).toContain(`Sergeant Briggs: "Sit down, kid."`);
    expect(out).toContain(`Player: "Who are you?"`);
    // The bug: Briggs's line presented as Control's own speech.
    expect(out).not.toContain(`You (Control): "Sit down, kid."`);
    expect(out).toContain("things you OVERHEARD");
  });

  it("leaves the player's button clicks out — a menu label was never said", () => {
    const out = formatRawMomentsForGreeting(
      [
        moment([
          { speaker: "Control", text: "Voice match confirmed." },
          { speaker: null, kind: "input", input_mode: "keyboard", text: "Who are you?" },
          { speaker: null, kind: "input", input_mode: "choice", text: "Return to hub" },
        ]),
      ],
      "Control",
      7
    );
    expect(out).toContain(`Player: "Who are you?"`);
    expect(out).not.toContain("Return to hub");
  });

  it("matches the character's own name case-insensitively and skips the overheard note", () => {
    const out = formatRawMomentsForGreeting(
      [moment([{ speaker: "sarah", text: "Hey again." }])],
      "Sarah",
      7
    );
    expect(out).toContain(`You (Sarah): "Hey again."`);
    expect(out).not.toContain("things you OVERHEARD");
  });

  it("keeps salient frames as bracketed labels, never as speech", () => {
    const out = formatRawMomentsForGreeting(
      [moment([{ speaker: "[Memory event]", kind: "event", text: "The vault was sealed." }])],
      "Control",
      7
    );
    expect(out).toContain("[Memory event] The vault was sealed.");
    expect(out).not.toContain(`You (Control):`);
  });

  it("labels cross-story moments 'another adventure' from frame stamps", () => {
    const out = formatRawMomentsForGreeting(
      [
        moment([{ speaker: "Control", text: "Hey again.", story_id: "story_p" }]),
        moment([{ speaker: "Control", text: "You fought the alien.", story_id: "story_q" }]),
      ],
      "Control",
      7,
      "story_p"
    );
    expect(out).toContain(", another adventure]");
    expect(out).toContain("different story world");
    // Same-story and unstamped moments never carry the label; and without a
    // current story id the labeling is disabled entirely.
    const unlabeled = formatRawMomentsForGreeting(
      [moment([{ speaker: "Control", text: "You fought the alien.", story_id: "story_q" }])],
      "Control",
      7
    );
    expect(unlabeled).not.toContain("another adventure");
  });

  it("tells the character to use only a name the player gave them", () => {
    const out = formatRawMomentsForGreeting(
      [moment([{ speaker: "Control", text: "Hey." }])],
      "Control",
      7
    );
    expect(out).toContain("the name the player gave you");
    expect(out).not.toContain("their name if you know it");
  });
});

describe("buildOutfitMenuOptions — # outfit_menu: row builder", () => {
  const character = (path: string): Character =>
    ({
      id: "trainer",
      path,
      definition_path: `${path}/trainer.toml`,
      images: [],
      definition: {
        name: "Trainer",
        personality: "",
        outfit: {
          default: "workout",
          items: [
            {
              id: "workout",
              label: "Workout gear",
              prompt: "gym clothes, sweat towel",
              fits: "anything athletic — training, cardio, sparring",
              folder: "workout",
              series: [
                { state: 1, prompt: "tier 1" },
                { state: 2, prompt: "tier 2" },
              ],
            },
            { id: "formal", prompt: "a formal suit", folder: "formal" },
            { id: "beach_day", prompt: "swim shorts" }, // no label, no folder → id humanized, folder=id
          ],
        },
      },
    }) as unknown as Character;

  const media = (paths: string[]) => paths.map((p) => ({ path: p }));
  const url = (p: string) => `asset://${p}`;

  it("labels rows like # outfit_request: and describes with fits, else prompt", () => {
    const rows = buildOutfitMenuOptions(character("/c"), [], url);
    expect(rows.map((r) => r.id)).toEqual(["workout", "formal", "beach_day"]);
    expect(rows[0].label).toBe("Workout gear");
    expect(rows[0].description).toBe("anything athletic — training, cardio, sparring");
    expect(rows[1].description).toBe("a formal suit");
    expect(rows[2].label).toBe("Beach day"); // humanized id fallback
  });

  it("prefers an authored thumbnail.* over the alphabetically-first image", () => {
    const rows = buildOutfitMenuOptions(
      character("/c"),
      media([
        "/c/formal/aaa_front.png",
        "/c/formal/thumbnail.webp",
        "/c/formal/zzz_back.png",
      ]),
      url
    );
    expect(rows[1].thumbnailUrl).toBe("asset:///c/formal/thumbnail.webp");
  });

  it("falls back to the alphabetically-first image (full-path sort)", () => {
    const rows = buildOutfitMenuOptions(
      character("/c"),
      media(["/c/formal/zzz.png", "/c/formal/aaa.png"]),
      url
    );
    expect(rows[1].thumbnailUrl).toBe("asset:///c/formal/aaa.png");
  });

  it("series outfits thumbnail their state-1 folder", () => {
    const rows = buildOutfitMenuOptions(
      character("/c"),
      media([
        "/c/workout/1/start.png",
        "/c/workout/2/late.png",
        "/c/workout/1/thumbnail.png",
      ]),
      url
    );
    expect(rows[0].thumbnailUrl).toBe("asset:///c/workout/1/thumbnail.png");
  });

  it("a subfolder's thumbnail.* never wins for the parent folder", () => {
    const rows = buildOutfitMenuOptions(
      character("/c"),
      media(["/c/formal/gala/thumbnail.png", "/c/formal/suit.png"]),
      url
    );
    expect(rows[1].thumbnailUrl).toBe("asset:///c/formal/suit.png");
  });

  it("returns null thumbnails for empty folders", () => {
    const rows = buildOutfitMenuOptions(character("/c"), media(["/c/elsewhere/z.png"]), url);
    expect(rows[1].thumbnailUrl).toBeNull();
  });

  it("returns an empty list for a character without outfits", () => {
    const bare = {
      id: "d",
      path: "/d",
      definition: { name: "D", personality: "" },
    } as unknown as Character;
    expect(buildOutfitMenuOptions(bare, [], url)).toEqual([]);
  });
});
