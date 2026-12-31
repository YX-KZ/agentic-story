/**
 * Shared headless walker for the 1.0 conformance suite (P3.3).
 *
 * Conformance fixtures live in stories/conformance_*_test/ and are walked
 * with the engine only — no StoryPlayer, no LLM. What is observable here:
 * knot traversal, text, parsed/expanded tags (including per-beat clearing and
 * the dynamic <slot> families), choices, Ink variables, and END. StoryPlayer
 * side effects (actual media swaps, timer runtime, outfit VAR writes) are
 * covered by the storyPlayerHelpers unit tests and the mounted smoke test.
 *
 * ADDITIVE-FOREVER RULE: these fixtures and their assertions define the 1.0
 * Ink API surface. Every future release keeps them green UNMODIFIED — extend
 * coverage by adding new fixtures, never by editing 1.0 ones.
 */

import { readFileSync } from "node:fs";
import { InkEngine, type StoryContent } from "../inkEngine";
import { readStoryFile, type StoryOnDisk } from "../inkIncludeNode";
import type { StoryTags } from "../inkTagRegistry";

/** One continueAsync() step of a walk. */
export interface WalkStep {
  knot: string | null;
  text: string;
  /** Accumulated tags visible at this step (sticky + this step's per-beat). */
  tags: StoryTags;
  choices: string[];
}

export interface WalkResult {
  visitedKnots: Set<string>;
  steps: WalkStep[];
  reachedEnd: boolean;
  engine: InkEngine;
}

export interface WalkOptions {
  /** Safety cap on continueAsync() iterations. */
  maxSteps?: number;
  /** Choice picker; defaults to always taking choice 0. */
  chooseIndex?: (choices: string[], visitedKnots: Set<string>) => number;
  /** Called after every step, before choice handling (for custom probes). */
  onStep?: (content: StoryContent, engine: InkEngine) => void;
}

/**
 * Load a story's MAIN file by its folder name. For a multi-file story (one
 * whose main file INCLUDEs others) use `readStory`, which also reads those.
 */
export function readFixture(name: string): string {
  return readFileSync(`stories/${name}/${name}.ink`, "utf8");
}

/**
 * Load a story by its folder name the way the app does: the main file plus
 * every file it INCLUDEs, resolved and checked with the same rules. Works for
 * single-file stories too (then `includes.files` is empty).
 */
export function readStory(name: string): StoryOnDisk {
  return readStoryFile(`stories/${name}/${name}.ink`);
}

/**
 * Compile a fixture and stub every framework external a headless walk can
 * encounter — the same defensive set StoryPlayer binds for real. Sync slot
 * externals return neutral values; async handlers resolve to benign no-ops.
 *
 * Pass a `readStory(...)` result for a multi-file story; a plain string is a
 * single-file source.
 */
export function createConformanceEngine(story: string | StoryOnDisk): InkEngine {
  const engine = new InkEngine();
  const loaded =
    typeof story === "string"
      ? engine.loadFromSource(story)
      : engine.loadFromSource(story.source, undefined, story.includes);
  if (!loaded) {
    throw new Error(`Fixture failed to compile:\n${engine.getCompileErrors().join("\n")}`);
  }

  // Sync slot externals (injected per character slot by the preprocessor).
  engine.bindExternalFunction("standing", () => 0);
  engine.bindExternalFunction("willing", () => 0);
  engine.bindExternalFunction("familiar", () => 0);
  engine.bindExternalFunction("stat", () => 0);

  // Async framework externals a fixture might call.
  const asyncNoops = [
    "story_stat_set",
    "story_stat_increment",
    "story_stat_unlock",
    "hud_route",
    "dialogue_text",
    "media",
    "media_video",
    "media_stop_persistent",
    "clear_media",
    "media_next",
    "media_prev",
    "media_random",
    "timer_cancel",
    "timer_pause",
    "timer_resume",
    "timer_stop",
    "metronome_set_bpm",
    "metronome_stop",
    "pacing_pause",
    "pacing_speed",
    "screen_shake",
    "screen_flash",
  ];
  for (const name of asyncNoops) {
    engine.registerAsyncHandler(name, async () => "");
  }
  engine.registerAsyncHandler("story_stat_has", async () => false);
  engine.bindAsyncHandlers();

  return engine;
}

/**
 * Walk the story to END (donor pattern: prisonSystemsTest.test.ts). Throws if
 * the story gets stuck (no content, no choices, not ended) or the step cap is
 * hit — a conformance fixture must always terminate.
 */
export async function walkToEnd(engine: InkEngine, opts: WalkOptions = {}): Promise<WalkResult> {
  const maxSteps = opts.maxSteps ?? 200;
  const visitedKnots = new Set<string>();
  const steps: WalkStep[] = [];

  for (let step = 0; step < maxSteps; step++) {
    const content = await engine.continueAsync();
    if (content.currentKnot) visitedKnots.add(content.currentKnot);
    steps.push({
      knot: content.currentKnot,
      text: content.text,
      tags: { ...content.tags },
      choices: content.choices.map((c) => c.text),
    });
    opts.onStep?.(content, engine);

    if (content.isEnd) {
      return { visitedKnots, steps, reachedEnd: true, engine };
    }
    if (engine.isPausedOnAsync()) continue;
    if (!content.canContinue && content.choices.length > 0) {
      const index = opts.chooseIndex
        ? opts.chooseIndex(
            content.choices.map((c) => c.text),
            visitedKnots
          )
        : 0;
      engine.choose(index);
    } else if (!content.canContinue && content.choices.length === 0) {
      throw new Error(
        `Fixture stuck at knot "${content.currentKnot}" with no content and no choices`
      );
    }
  }

  throw new Error(`Fixture did not reach END within ${maxSteps} steps`);
}

/** Convenience: compile + walk a fixture by folder name. */
export async function walkFixture(name: string, opts: WalkOptions = {}): Promise<WalkResult> {
  return walkToEnd(createConformanceEngine(readStory(name)), opts);
}

/** The steps (in order) whose accumulated tags carry the given key. */
export function stepsWithTag(result: WalkResult, key: keyof StoryTags): WalkStep[] {
  return result.steps.filter((s) => s.tags[key] !== undefined);
}

/** First step whose text matches, or throw. */
export function stepWithText(result: WalkResult, needle: string): WalkStep {
  const found = result.steps.find((s) => s.text.includes(needle));
  if (!found) {
    throw new Error(
      `No step contains ${JSON.stringify(needle)}. Steps: ${result.steps
        .map((s) => JSON.stringify(s.text))
        .join(", ")}`
    );
  }
  return found;
}
