/**
 * Recipe fixture playthroughs — every stories/recipe_* fixture must walk to
 * END headlessly (the same guarantee conformance fixtures give). Runs in the
 * `pnpm test:stories` gate. Unlike conformance fixtures, recipe fixtures are
 * NOT frozen: they evolve with the docs, and the snippet freshness test keeps
 * the published recipes in sync.
 */
import { describe, expect, it } from "vitest";
import { InkEngine } from "../inkEngine";
import { readFixture, walkToEnd } from "../conformance/walk";
import { RECIPES } from "../inkCatalog";

/**
 * Same defensive stub set as the conformance walker, plus the QTE externals
 * recipe fixtures exercise (createConformanceEngine predates them and is
 * shared with frozen 1.0 suites, so we extend here rather than edit there).
 */
function createRecipeEngine(source: string): InkEngine {
  const engine = new InkEngine();
  const loaded = engine.loadFromSource(source);
  if (!loaded) {
    throw new Error(`Fixture failed to compile:\n${engine.getCompileErrors().join("\n")}`);
  }

  engine.bindExternalFunction("standing", () => 0);
  engine.bindExternalFunction("willing", () => 0);
  engine.bindExternalFunction("familiar", () => 0);
  engine.bindExternalFunction("stat", () => 0);

  const asyncNoops = [
    "story_stat_set",
    "story_stat_increment",
    "story_stat_unlock",
    "hud_route",
    "dialogue_text",
    "media",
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
    "qte_prompt",
    "qte_sequence",
    "qte_mash",
    "qte_choice",
  ];
  for (const name of asyncNoops) {
    engine.registerAsyncHandler(name, async () => "");
  }
  engine.registerAsyncHandler("story_stat_has", async () => false);
  engine.bindAsyncHandlers();

  return engine;
}

describe("recipe fixtures walk to END", () => {
  for (const recipe of RECIPES) {
    it(`${recipe.fixture} (${recipe.id})`, async () => {
      const engine = createRecipeEngine(readFixture(recipe.fixture));
      const result = await walkToEnd(engine);
      expect(result.reachedEnd).toBe(true);
    });
  }
});
