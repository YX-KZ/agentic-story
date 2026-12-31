/**
 * Resume-equivalence property test.
 *
 * THE save/load oracle: at every choice point of a story walk, serialize the
 * engine state (`getState()` — the exact string a SaveSnapshot stores),
 * restore it into a FRESH engine (new InkEngine + same source + loadState),
 * and require (a) the round-tripped state to be deep-equal and (b) the
 * restored engine to reproduce the remainder of the walk exactly — same
 * text, same knots, same choice menus, same END.
 *
 * The configuration axes people worry about (model, quantization, slot
 * count, context size) are NOT in the save by design — snapshots are
 * text-level and engine-config-agnostic (KV cache is never saved; dialogue
 * context rebuilds from the transcript). They are out of this test matrix
 * BY CONSTRUCTION, not by sampling.
 *
 * Deterministic: story tests run with zero LLM (externals stubbed exactly
 * like the playthrough regressions). Choice picks derive from the global
 * choice counter (counter % optionCount), so both walks make identical
 * picks — and hub loops still make progress instead of pinning on option 0.
 */

import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";
import { readStoryFile, type StoryOnDisk } from "./inkIncludeNode";

interface CorpusStory {
  name: string;
  path: string;
  setup: (engine: InkEngine) => void;
  /** Step budget — generous; hub-loop stories end at the cap, which is fine
   *  (equality over the recorded region is the property). */
  maxSteps: number;
  /** Sanity floor so a story that dead-ends immediately can't fake a pass. */
  minChoicePoints: number;
}

// A corpus story that isn't in this tree is skipped: `the_new_guard` is not
// part of every snapshot of the repository. prison_systems_test always is,
// and the guard below keeps the corpus from ever going empty.
const ALL_STORIES: CorpusStory[] = [
  {
    name: "prison_systems_test",
    path: "stories/prison_systems_test/prison_systems_test.ink",
    setup: (engine) => {
      engine.registerAsyncHandler("story_stat_set", async () => "");
      engine.registerAsyncHandler("story_stat_increment", async () => "");
      engine.registerAsyncHandler("story_stat_unlock", async () => "");
      engine.registerAsyncHandler("story_stat_has", async () => false);
      engine.bindExternalFunction("affinity", () => 0);
      engine.bindExternalFunction("trust", () => 0);
      engine.bindExternalFunction("respect", () => 0);
      engine.bindExternalFunction("familiar", () => 0);
      engine.bindExternalFunction("stat", () => 60);
      engine.bindAsyncHandlers();
    },
    maxSteps: 150,
    minChoicePoints: 3,
  },
  {
    name: "the_new_guard",
    path: "stories/the_new_guard/the_new_guard.ink",
    setup: (engine) => {
      engine.registerAsyncHandler("story_stat_set", async () => "");
      engine.registerAsyncHandler("story_stat_increment", async () => "");
      engine.registerAsyncHandler("story_stat_unlock", async () => "");
      engine.registerAsyncHandler("story_stat_has", async () => false);
      engine.registerAsyncHandler("dialogue_text", async () => "Ward");
      engine.bindExternalFunction("standing", () => 0);
      engine.bindExternalFunction("willing", () => 0);
      engine.bindExternalFunction("familiar", () => 0);
      engine.bindExternalFunction("stat", () => 0);
      engine.bindAsyncHandlers();
    },
    maxSteps: 260,
    minChoicePoints: 3,
  },
];
const CORPUS = ALL_STORIES.filter((s) => existsSync(s.path));
if (!CORPUS.some((s) => s.name === "prison_systems_test")) {
  throw new Error("saveResume corpus lost prison_systems_test");
}

/** One walk step, stringified for order-sensitive comparison. */
function traceEntry(content: {
  text?: string;
  currentKnot?: string | null;
  choices: { text: string }[];
  isEnd?: boolean;
}): string {
  return JSON.stringify({
    t: content.text ?? "",
    k: content.currentKnot ?? null,
    c: content.choices.map((c) => c.text),
    e: !!content.isEnd,
  });
}

interface ChoicePointRecord {
  /** Serialized engine state BEFORE the pick (what a save stores). */
  state: string;
  /** Global choice counter at this point (drives the pick). */
  counter: number;
  /** Choice labels presented (the restored engine must re-present them). */
  labels: string[];
  /** Index into the baseline trace of the entry that presented the menu. */
  traceIndex: number;
}

/**
 * Walk recording every step; at each choice point (before picking) capture
 * the serialized state when `capture` is set.
 */
async function walk(
  engine: InkEngine,
  opts: {
    maxSteps: number;
    startCounter: number;
    capture?: ChoicePointRecord[];
  }
): Promise<string[]> {
  const trace: string[] = [];
  let counter = opts.startCounter;
  for (let step = 0; step < opts.maxSteps; step++) {
    const content = await engine.continueAsync();
    trace.push(traceEntry(content));
    if (content.isEnd) break;
    if (engine.isPausedOnAsync()) continue;
    if (!content.canContinue && content.choices.length > 0) {
      opts.capture?.push({
        state: engine.getState()!,
        counter,
        labels: content.choices.map((c) => c.text),
        traceIndex: trace.length - 1,
      });
      engine.choose(counter % content.choices.length);
      counter++;
    } else if (!content.canContinue && content.choices.length === 0) {
      break; // scene-hold territory in the real player — end of the walk here
    }
  }
  return trace;
}

function freshEngine(story: CorpusStory, source: StoryOnDisk): InkEngine {
  const engine = new InkEngine();
  expect(engine.loadFromSource(source.source, undefined, source.includes)).toBe(true);
  story.setup(engine);
  return engine;
}

describe.each(CORPUS)("resume equivalence: $name", (story) => {
  it("restores identically at every choice point and reproduces the walk", async () => {
    // The main file plus every file it INCLUDEs, as the app loads a story.
    const source = readStoryFile(story.path);

    // Baseline walk, capturing a snapshot at every choice point.
    const baselineEngine = freshEngine(story, source);
    const snapshots: ChoicePointRecord[] = [];
    const baseline = await walk(baselineEngine, {
      maxSteps: story.maxSteps,
      startCounter: 0,
      capture: snapshots,
    });
    expect(snapshots.length).toBeGreaterThanOrEqual(story.minChoicePoints);

    for (const snap of snapshots) {
      // Fresh engine + same source + restored state.
      const resumed = freshEngine(story, source);
      resumed.loadState(snap.state);

      // (a) Round-trip fidelity: the restored engine re-serializes to the
      // same state (deep-equal — key order may differ).
      expect(JSON.parse(resumed.getState()!)).toEqual(JSON.parse(snap.state));

      // (b) The restored engine re-presents the same choice menu…
      const represented = await resumed.continueAsync();
      expect(represented.choices.map((c) => c.text)).toEqual(snap.labels);

      // …and after the same pick, reproduces the rest of the walk exactly.
      resumed.choose(snap.counter % snap.labels.length);
      const tail = await walk(resumed, {
        maxSteps: story.maxSteps,
        startCounter: snap.counter + 1,
      });
      expect(tail).toEqual(baseline.slice(snap.traceIndex + 1));
    }
  });
});

describe("RANDOM() determinism across restore", () => {
  // inkjs serializes storySeed/previousRandom in the state JSON — a restored
  // story must continue the SAME random sequence, or a save/load could
  // reroll an outcome the player already saw. Inline source (not a story
  // folder) so the strict ink audit gate doesn't apply.
  const SOURCE = `
VAR x = 0
-> start
=== start ===
~ x = RANDOM(1, 1000000)
Roll: {x}
+ [Again] -> start
+ [Done] -> END
`;

  /** Step until the choice menu is current, collecting emitted text. */
  async function stepToChoices(engine: InkEngine): Promise<string> {
    let text = "";
    for (let i = 0; i < 20; i++) {
      const content = await engine.continueAsync();
      if (content.text) text += content.text;
      if (content.isEnd) break;
      if (!content.canContinue && content.choices.length > 0) break;
    }
    return text;
  }

  it("continues the same random sequence after restore", async () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(SOURCE)).toBe(true);
    engine.bindAsyncHandlers();

    // Advance through a couple of rolls, then snapshot at the choice point.
    const first = await stepToChoices(engine);
    expect(first).toContain("Roll:");
    engine.choose(0);
    await stepToChoices(engine);
    const state = engine.getState()!;

    // Both branches continue with "Again" three more times.
    async function rollsFrom(target: InkEngine): Promise<string[]> {
      const rolls: string[] = [];
      for (let i = 0; i < 3; i++) {
        target.choose(0);
        rolls.push(await stepToChoices(target));
      }
      return rolls;
    }

    const restored = new InkEngine();
    expect(restored.loadFromSource(SOURCE)).toBe(true);
    restored.bindAsyncHandlers();
    restored.loadState(state);
    await stepToChoices(restored); // re-present the choice point

    const original = await rollsFrom(engine);
    const resumed = await rollsFrom(restored);
    expect(resumed).toEqual(original);
    // Sanity: the rolls actually vary (RANDOM is live, not constant).
    expect(new Set(original).size).toBeGreaterThan(1);
  });
});
