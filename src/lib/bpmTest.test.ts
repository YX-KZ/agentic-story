import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";

function loadEngine(): InkEngine {
  const engine = new InkEngine();
  const source = readFileSync("stories/bpm_test/bpm_test.ink", "utf8");
  if (!engine.loadFromSource(source)) {
    throw new Error(engine.getCompileErrors().join("\n"));
  }
  // Stub the externals StoryPlayer normally binds
  engine.registerAsyncHandler("metronome_set_bpm", async () => "");
  engine.registerAsyncHandler("metronome_stop", async () => "");
  engine.registerAsyncHandler("dialogue_text", async () => "90");
  engine.registerAsyncHandler("hud_route", async () => "");
  engine.bindAsyncHandlers();
  return engine;
}

describe("bpm_test playthrough", () => {
  it("walks every room to END without runtime errors", async () => {
    const engine = loadEngine();

    // Scripted route: intro → ignition → hub → bpm_entry (type a BPM via
    // dialogue_text stub, quick-set 60, back) → stop_lab (stop, restart at
    // 120, back) → knot walk A→B→C → hub → finale → END.
    const route = [
      0, // intro: start metronome
      0, // ignition: to hub
      0, // hub menu: bpm_entry
      0, // entry_menu: type a BPM (dialogue_text returns "90")
      1, // entry_menu: quick set 60
      3, // entry_menu: back to hub
      1, // hub menu: stop_lab
      0, // controls: stop
      1, // controls: start at 120
      3, // controls: back to hub
      2, // hub menu: knot walk
      0, // walk_a: onward to B
      0, // walk_b: onward to C
      1, // walk_c: back to hub
      4, // hub menu: end the test
      1, // finale: End
    ];
    let routeStep = 0;

    const visitedKnots = new Set<string>();
    let reachedEnd = false;
    for (let step = 0; step < 200; step++) {
      const content = await engine.continueAsync();
      if (content.currentKnot) visitedKnots.add(content.currentKnot);
      if (content.isEnd) {
        reachedEnd = true;
        break;
      }
      if (engine.isPausedOnAsync()) continue;
      if (!content.canContinue && content.choices.length > 0) {
        const pick = route[routeStep++];
        if (pick === undefined) {
          throw new Error(
            `Route exhausted at knot "${content.currentKnot}" — story offered more choice points than scripted`
          );
        }
        engine.choose(pick);
      } else if (!content.canContinue && content.choices.length === 0) {
        throw new Error(
          `Story stuck at knot "${content.currentKnot}" with no content and no choices`
        );
      }
    }

    expect(reachedEnd).toBe(true);
    for (const knot of [
      "intro",
      "ignition",
      "hub",
      "bpm_entry",
      "stop_lab",
      "walk_a",
      "walk_b",
      "walk_c",
      "finale",
    ]) {
      expect(visitedKnots).toContain(knot);
    }
  });

  it("reset_room returns to the room recorded in came_from", async () => {
    const engine = loadEngine();

    // Walk to the hub so the story is properly started
    for (let step = 0; step < 20; step++) {
      const content = await engine.continueAsync();
      if (engine.isPausedOnAsync()) continue;
      if (content.currentKnot === "hub" && !content.canContinue) break;
      if (!content.canContinue && content.choices.length > 0) {
        engine.choose(0);
      }
    }

    // Simulate the HUD reset flow from Room B: hud_route jumps to reset_room
    engine.setVariable("came_from", "walk_b");
    engine.jumpToKnot("reset_room");

    let backChosen = false;
    let landedKnot = "";
    for (let step = 0; step < 20; step++) {
      const content = await engine.continueAsync();
      if (engine.isPausedOnAsync()) continue;
      if (!content.canContinue && content.choices.length > 0) {
        if (backChosen) {
          landedKnot = content.currentKnot ?? "";
          break;
        }
        engine.choose(0); // "Back to where I was"
        backChosen = true;
      } else if (!content.canContinue && backChosen) {
        landedKnot = content.currentKnot ?? "";
        break;
      }
    }

    expect(landedKnot).toBe("walk_b");
  });
});
