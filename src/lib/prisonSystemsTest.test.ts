import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine, parseTags } from "./inkEngine";

describe("prison_systems_test story", () => {
  it("compiles through the preprocessor and engine", () => {
    const engine = new InkEngine();
    const source = readFileSync(
      "stories/prison_systems_test/prison_systems_test.ink",
      "utf8"
    );
    const loaded = engine.loadFromSource(source);
    if (!loaded) {
      console.error(engine.getCompileErrors());
    }
    expect(loaded).toBe(true);
  });

  it("parses three character slots with defaults", () => {
    const engine = new InkEngine();
    const source = readFileSync(
      "stories/prison_systems_test/prison_systems_test.ink",
      "utf8"
    );
    engine.loadFromSource(source);
    const slots = engine.getCharacterSlots();
    expect(slots.map((s) => s.name)).toEqual([
      "guard",
      "prisoner_a",
      "prisoner_b",
    ]);
    expect(slots.map((s) => s.default)).toEqual([
      "test_guard",
      "test_prisoner_a",
      "test_prisoner_b",
    ]);
  });
});

describe("prison_systems_test playthrough", () => {
  it("plays through to END without runtime errors", async () => {
    const engine = new InkEngine();
    const source = readFileSync(
      "stories/prison_systems_test/prison_systems_test.ink",
      "utf8"
    );
    expect(engine.loadFromSource(source)).toBe(true);

    // Stub the externals StoryPlayer normally binds
    engine.registerAsyncHandler("story_stat_set", async () => "");
    engine.registerAsyncHandler("story_stat_increment", async () => "");
    engine.registerAsyncHandler("story_stat_unlock", async () => "");
    engine.registerAsyncHandler("story_stat_has", async () => false);
    engine.bindExternalFunction("affinity", () => 0);
    engine.bindExternalFunction("trust", () => 0);
    engine.bindExternalFunction("respect", () => 0);
    engine.bindExternalFunction("familiar", () => 0);
    engine.bindExternalFunction("stat", () => 60); // drunk path
    engine.bindAsyncHandlers();

    const visitedKnots = new Set<string>();
    let reachedEnd = false;
    // Always picks choice 0; generous step cap for pause markers
    for (let step = 0; step < 150; step++) {
      const content = await engine.continueAsync();
      if (content.currentKnot) visitedKnots.add(content.currentKnot);
      if (content.isEnd) {
        reachedEnd = true;
        break;
      }
      if (engine.isPausedOnAsync()) continue;
      if (!content.canContinue && content.choices.length > 0) {
        engine.choose(0);
      } else if (!content.canContinue && content.choices.length === 0) {
        throw new Error(
          `Story stuck at knot "${content.currentKnot}" with no content and no choices`
        );
      }
    }

    expect(reachedEnd).toBe(true);
    // The drunk path (stat stub = 60) covers every scene of the story
    for (const knot of [
      "setup",
      "guard_post",
      "cell_a",
      "yard",
      "memory_check",
      "outcome_result",
      "addressing_test",
      "interjection_test",
      "locked_test",
      "slot_beat_test",
      "standing_direction_test",
      "store_off_test",
      "scope_story_test",
      "horizon_check_test",
      "finish",
    ]) {
      expect(visitedKnots).toContain(knot);
    }
  });
});

describe("memory scope / store / horizon tags", () => {
  it("parses the read/write split tag family", () => {
    const tags = parseTags([
      "memory_scope: story",
      "memory_store: off",
      "memory_horizon: true",
    ]);
    expect(tags.memory_scope).toBe("story");
    expect(tags.memory_store).toBe("off");
    expect(tags.memory_horizon).toBe("true");
  });
});

describe("multi-character addressing tags", () => {
  it("parses addressing, interjections, and per-slot tag families", () => {
    const tags = parseTags([
      "addressing: locked",
      "interjections: off",
      "beat_prisoner_b: Complain about the new guard.",
      "direction_prisoner_a: Never volunteer the spoon.",
      "interjection_topics_prisoner_b: cards, cigarettes",
    ]);
    expect(tags.addressing).toBe("locked");
    expect(tags.interjections).toBe("off");
    expect(tags.beat_prisoner_b).toBe("Complain about the new guard.");
    expect(tags.direction_prisoner_a).toBe("Never volunteer the spoon.");
    expect(tags.interjection_topics_prisoner_b).toBe("cards, cigarettes");
  });

  it("expands $var$ in beat_/direction_ tags; beat_ clears per-beat, direction_ is sticky", async () => {
    const source = [
      'VAR mood = "wary"',
      "",
      "-> scene",
      "",
      "=== scene ===",
      "# speaker: guard",
      "# beat_prisoner_b: React in a $mood$ way.",
      "# direction_prisoner_b: Stay $mood$ tonight.",
      "First line.",
      "Second line.",
      "-> END",
    ].join("\n");

    const engine = new InkEngine();
    expect(engine.loadFromSource(source)).toBe(true);

    const first = await engine.continueAsync();
    expect(first.tags.beat_prisoner_b).toBe("React in a wary way.");
    expect(first.tags.direction_prisoner_b).toBe("Stay wary tonight.");

    const second = await engine.continueAsync();
    // beat_<slot> is per-beat (cleared after the continue that carried it)
    expect(second.tags.beat_prisoner_b).toBeUndefined();
    // direction_<slot> is sticky within the knot
    expect(second.tags.direction_prisoner_b).toBe("Stay wary tonight.");
  });
});

describe("multiple # stat: tags per beat", () => {
  it("accumulates stat tags into _stats and keeps last in stat", () => {
    const tags = parseTags([
      "speaker: guard",
      "stat: guard, tiredness, +2d6",
      "stat: guard, suspicion, =10",
    ]);
    expect(tags._stats).toEqual([
      "guard, tiredness, +2d6",
      "guard, suspicion, =10",
    ]);
    expect(tags.stat).toBe("guard, suspicion, =10");
  });

  it("single stat tag still populates both fields", () => {
    const tags = parseTags(["stat: guard, drunkenness, -80"]);
    expect(tags._stats).toEqual(["guard, drunkenness, -80"]);
    expect(tags.stat).toBe("guard, drunkenness, -80");
  });
});
