// Playthrough test for the _coach_workout set loop (stories/_coach_workout/):
// the per-exercise pace picker (coin flip → metronome at a random 10–25 BPM
// for exactly `reps` clicks, or own pace), the metronome being stopped on the
// way out, and the data-driven stage climb (`step_up`) for staged exercises.
//
// Headless: outfit VARs are written by StoryPlayer, not the engine, so the
// test sets the slot VARs an applied exercise would have and simulates the
// +1 stage advance when the transition knot plays.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createConformanceEngine } from "./conformance/walk";
import type { InkEngine, StoryContent } from "./inkEngine";

const SOURCE = readFileSync("stories/_coach_workout/_coach_workout.ink", "utf8");

interface Exercise {
  outfit: string;
  label: string;
  count: number;
}

const PLANKS: Exercise = { outfit: "planks", label: "Forearm plank hold", count: 1 };
const ROWING: Exercise = { outfit: "rowing", label: "Rowing intervals", count: 2 };

interface RunLog {
  steps: Array<{ knot: string | null; lineTags: StoryContent["lineTags"] }>;
  stepUps: number;
  engine: InkEngine;
}

/** Every # stat: on a step, as StoryPlayer reads them. */
const statsOf = ({ lineTags }: Pick<StoryContent, "lineTags">): string[] =>
  (lineTags._stats as unknown as string[] | undefined) ?? (lineTags.stat ? [lineTags.stat as string] : []);

/** Run one exercise from do_set through its 3 sets back to the hub. */
async function runExercise(ex: Exercise): Promise<RunLog> {
  const engine = createConformanceEngine(SOURCE);
  engine.setVariable("coach_request_outfit", ex.outfit);
  engine.setVariable("coach_request_label", ex.label);
  engine.setVariable("coach_outfit", ex.outfit);
  engine.setVariable("coach_outfit_count", ex.count);
  engine.setVariable("coach_outfit_index", 1);
  engine.setVariable("coach_outfit_at_end", ex.count === 1);
  engine.jumpToKnot("do_set");

  const log: RunLog = { steps: [], stepUps: 0, engine };
  for (let i = 0; i < 60; i++) {
    const content = await engine.continueAsync();
    log.steps.push({ knot: content.currentKnot, lineTags: { ...content.lineTags } });
    if (content.currentKnot === "step_up" && content.lineTags.outfit_transition !== undefined) {
      // StoryPlayer's # outfit_transition handler advances the series +1.
      log.stepUps++;
      const next = Number(engine.getVariable("coach_outfit_index")) + 1;
      engine.setVariable("coach_outfit_index", next);
      engine.setVariable("coach_outfit_at_end", next >= ex.count);
    }
    // The finished set's # stat: tags flush as a step of their own, before the
    // hub's tags.
    if (content.currentKnot === "ask_next" && statsOf(content).length === 0) return log;
    if (engine.isPausedOnAsync()) continue;
    if (!content.canContinue && content.choices.length > 0) {
      const next = content.choices.findIndex((c) => c.text === "Next set");
      engine.choose(next >= 0 ? next : 0);
    }
  }
  throw new Error("set loop never returned to the hub");
}

const metronomeStarts = (log: RunLog) =>
  log.steps.filter((s) => s.lineTags.metronome_bpm !== undefined).map((s) => s.lineTags);

describe("_coach_workout set loop", () => {
  it("coin-flips the pace once per exercise: a beat run clicks exactly reps per set, an own-pace run never starts one", async () => {
    const seen = { beat: 0, own: 0 };
    for (let trial = 0; trial < 60 && (seen.beat === 0 || seen.own === 0); trial++) {
      const log = await runExercise(PLANKS);
      const useBeat = log.engine.getVariable("use_beat") === true;
      const starts = metronomeStarts(log);
      if (useBeat) {
        seen.beat++;
        const bpm = Number(log.engine.getVariable("bpm"));
        expect(bpm).toBeGreaterThanOrEqual(10);
        expect(bpm).toBeLessThanOrEqual(25);
        // One start per set — stop + tempo + click count on ONE step (the
        // handler reads metronome_beats beside metronome_bpm and applies the
        // stop first, so each set is a clean restart for exactly `reps`).
        expect(starts).toHaveLength(3);
        for (const tags of starts) {
          expect(tags.metronome_bpm).toBe(String(bpm));
          expect(tags.metronome_beats).toBe("8");
          expect(tags.metronome_stop).toBe("true");
        }
        // The set clock covers every rep plus 5 s of grace.
        const timers = log.steps.filter((s) => s.lineTags.timer !== undefined);
        expect(timers.map((s) => s.lineTags.timer)).toEqual(
          Array(3).fill(`${Math.floor(480 / bpm) + 5} -> do_set.set_open`)
        );
      } else {
        seen.own++;
        expect(starts).toHaveLength(0);
        const timers = log.steps.filter((s) => s.lineTags.timer !== undefined);
        expect(timers.map((s) => s.lineTags.timer)).toEqual(
          Array(3).fill("25 -> do_set.set_open")
        );
      }
      // Back at the hub, whatever was running is stopped.
      const hub = log.steps[log.steps.length - 1];
      expect(hub.knot).toBe("ask_next");
      expect(hub.lineTags.metronome_stop).toBe("true");
    }
    expect(seen.beat).toBeGreaterThan(0);
    expect(seen.own).toBeGreaterThan(0);
  });

  it("climbs a staged exercise one stage per set until its last stage; a plain one never transitions", async () => {
    const rowing = await runExercise(ROWING);
    expect(rowing.stepUps).toBe(1);
    expect(rowing.engine.getVariable("coach_outfit_index")).toBe(2);
    // The water break never ticks.
    const stepUp = rowing.steps.find((s) => s.knot === "step_up" && s.lineTags.outfit_transition !== undefined);
    expect(stepUp?.lineTags.metronome_stop).toBe("true");

    const planks = await runExercise(PLANKS);
    expect(planks.stepUps).toBe(0);
  });

  it("keeps the coach's picture up across knots: persistence is on from the first knot and again at the hub", async () => {
    const engine = createConformanceEngine(SOURCE);
    const persistent = new Map<string, string | undefined>();
    let hubHead: StoryContent["lineTags"] = {};
    for (let i = 0; i < 20 && !persistent.has("ask_next"); i++) {
      const { currentKnot, lineTags } = await engine.continueAsync();
      if (currentKnot && !persistent.has(currentKnot)) {
        persistent.set(currentKnot, lineTags.media_persistent);
        hubHead = { ...lineTags };
      }
    }
    // The hub's # beat: sits in a conditional, so it arrives on a later step
    // than the knot's tags. A bare # shot: there has no line to match and
    // shows nothing; # media_next needs no beat.
    expect(hubHead.beat).toBeUndefined();
    expect(hubHead.shot).toBeUndefined();
    expect(hubHead.media_next).toBeDefined();
    expect(persistent.get("opening")).toBe("true");
    expect(persistent.get("ask_next")).toBe("true");
    // Nothing turns it off or blanks the screen later.
    expect(SOURCE).not.toMatch(/^\s*(# media_persistent: false|~ clear_media\(\))/m);
  });

  it("finishing every set raises standing and willing, exactly once", async () => {
    for (const exercise of [PLANKS, ROWING]) {
      const log = await runExercise(exercise);
      const stats = log.steps.flatMap(statsOf);
      expect(stats).toEqual(["coach, standing, +5", "coach, willing, +3"]);
    }
  });

  it("quitting costs standing only, and only with a set in progress; an injury costs nothing", async () => {
    const statsFrom = async (knot: string, setNo: number, pick?: string) => {
      const engine = createConformanceEngine(SOURCE);
      engine.setVariable("coach_request_outfit", "planks");
      engine.setVariable("set_no", setNo);
      engine.jumpToKnot(knot);
      const stats: string[] = [];
      for (let i = 0; i < 20 && !engine.isAtEnd(); i++) {
        const content = await engine.continueAsync();
        stats.push(...statsOf(content));
        if (content.choices.length > 0) {
          engine.choose(content.choices.findIndex((c) => c.text === pick));
        }
      }
      expect(engine.isAtEnd()).toBe(true);
      return stats;
    };
    expect(await statsFrom("quit_early", 1)).toEqual(["coach, standing, -5"]);
    expect(await statsFrom("quit_early", 3)).toEqual(["coach, standing, -5"]);
    expect(await statsFrom("quit_early", 0)).toEqual([]); // nothing started
    expect(await statsFrom("quit_early", 4)).toEqual([]); // every set done
    expect(await statsFrom("take_a_break", 2, "Call it a day")).toEqual([]);
    // The "done" answer is the one that leads to quit_early.
    expect(SOURCE).toMatch(/=== read_reason ===[^=]*# option: done,[^\n]*-> quit_early/);
  });

  it("lets the player talk without a limit during the break, with both ways out on screen", async () => {
    const engine = createConformanceEngine(SOURCE);
    engine.jumpToKnot("take_a_break");
    let content = await engine.continueAsync();
    const tags = { ...content.lineTags };
    for (let i = 0; i < 5 && content.choices.length === 0; i++) content = await engine.continueAsync();
    expect(tags.max_exchanges).toBe("infinite");
    expect(tags.show_choices).toBe("always");
    expect(content.choices.map((c) => c.text)).toEqual(["It's passing — back at it", "Call it a day"]);
  });

  it("closes with whoever is cast as the coach, in their own name and pronouns", async () => {
    const closing = async (identity: { displayName: string; firstName: string; pronouns: string }) => {
      const engine = createConformanceEngine(SOURCE);
      engine.setSlotWordSource((owner) => (owner === "coach" ? identity : null));
      engine.jumpToKnot("cool_down");
      const texts: string[] = [];
      for (let i = 0; i < 20 && !engine.isAtEnd(); i++) {
        texts.push((await engine.continueAsync()).text);
      }
      return texts.join("\n");
    };
    expect(await closing({ displayName: "Reyes Mendez", firstName: "Reyes", pronouns: "he/him" })).toContain(
      "Reyes tosses you a water bottle on his way to the next client."
    );
    expect(await closing({ displayName: "Aria Vale", firstName: "Aria", pronouns: "she/her" })).toContain(
      "Aria tosses you a water bottle on her way to the next client."
    );
  });
});
