/**
 * Playthrough coverage for the shipped feature tour (stories/_showcase/).
 * Headless engine walk — no StoryPlayer, no LLM — so what it pins is the
 * story's STRUCTURE: which rooms are knots versus stitches, and therefore
 * which sticky tags survive which doors.
 *
 * Field report 2026-11-09: Goal Detection Room → its "what next?" menu →
 * Scoring Room skipped straight to scoring_result without ever opening the
 * text input. The menu was a stitch of wing_dialogue with # input: blocked,
 * and # input: is knot-sticky, so the block rode into the Scoring Room (a
 * sibling stitch). The menu is now the top-level knot goal_menu: arriving and
 * leaving are knot changes, so the block ends with the menu.
 */
import { describe, expect, it } from "vitest";
import { createConformanceEngine, readStory } from "./conformance/walk";
import { parseDialogueBeat } from "./inkEngine";
import { mediaEffectToCssFilter } from "./mediaEffects";
import { parseMediaOptions } from "./storyPlayerHelpers";

const STORY = "_showcase";

/** The tour's externals beyond the conformance walker's stub set (Timing Wing
 *  QTEs). ink validates every binding on the first continue, so stub them even
 *  though these walks never reach that wing. */
function createShowcaseEngine() {
  // The tour is a multi-file story: the main file plus its wings/ files.
  const engine = createConformanceEngine(readStory(STORY));
  for (const name of ["qte_prompt", "qte_sequence", "qte_mash", "qte_choice"]) {
    engine.bindExternalFunction(name, () => "");
  }
  return engine;
}

/** Continue until the engine stops on choices (or runs dry). An async
 *  external (`~ clear_media()`) pauses the engine for one step; keep going. */
async function settle(engine: ReturnType<typeof createConformanceEngine>) {
  let content = await engine.continueAsync();
  while (content.canContinue || engine.isPausedOnAsync()) content = await engine.continueAsync();
  return content;
}

/** Continue until a step carries a # beat: (the choice line itself is an empty step). */
async function stepToBeat(engine: ReturnType<typeof createConformanceEngine>) {
  for (let i = 0; i < 10; i++) {
    const content = await engine.continueAsync();
    if (content.tags.beat) return content;
    if (!content.canContinue) break;
  }
  throw new Error("no beat segment reached");
}

function chooseLabel(engine: ReturnType<typeof createConformanceEngine>, choices: { text: string }[], label: string) {
  const i = choices.findIndex((c) => c.text.includes(label));
  if (i < 0) throw new Error(`no choice "${label}" in ${choices.map((c) => c.text).join(" / ")}`);
  engine.choose(i);
}

/** Continue to the next choice menu (or the end), gathering every line. */
async function collect(engine: ReturnType<typeof createConformanceEngine>) {
  const texts: string[] = [];
  let content = await engine.continueAsync();
  texts.push(content.text);
  while (content.canContinue || engine.isPausedOnAsync()) {
    content = await engine.continueAsync();
    texts.push(content.text);
  }
  return { text: texts.join("\n"), choices: content.choices, knot: content.currentKnot };
}

// New Game, not "come back": a save keeps its cast, so Continue would bring the stand-in back.
const STAND_IN_HINT =
  "open Coach Workout, right-click Reyes Mendez in its cast and choose Add to My Characters. Then start a New Game here (Continue keeps the old trainer).";

describe("_showcase outfit exhibits without the real trainer", () => {
  // The trainer's default (reyes_mendez_coach) is Coach Workout's own cast
  // member, so until the player promotes him the slot plays a stand-in with
  // no outfits. A headless walk applies no outfit tags, so the outfit VARs
  // keep their defaults (count 1, no pick) — exactly the stand-in's state.
  it("the Outfit Transitions exhibit plays to its end, with the how-to hint", async () => {
    const engine = createShowcaseEngine();
    engine.jumpToKnot("outfit_transition_demo");
    const demo = await collect(engine);
    expect(demo.text).toContain(STAND_IN_HINT);
    chooseLabel(engine, demo.choices, "Call a water break");
    const after = await collect(engine);
    expect(after.choices.map((c) => c.text)).toContain("Back to the media wing");
  });

  it("the Outfit Series exhibit shows the hint, and drops it for a trainer with a rowing series", async () => {
    const standIn = createShowcaseEngine();
    standIn.jumpToKnot("outfit_series_demo");
    expect((await collect(standIn)).text).toContain(STAND_IN_HINT);

    const reyes = createShowcaseEngine();
    reyes.setVariable("trainer_outfit_count", 2); // StoryPlayer writes this after # outfit: rowing
    reyes.jumpToKnot("outfit_series_demo");
    const shown = await collect(reyes);
    expect(shown.text).not.toContain(STAND_IN_HINT);
    expect(shown.choices.map((c) => c.text)).toContain("Advance a state — skip the transition");
  });

  // The same door with the outfit tags really applied: showcaseWardrobe.test.ts.
  it("the Outfit Menu explains an empty wardrobe at the door, before offering to open it", async () => {
    const engine = createShowcaseEngine();
    engine.jumpToKnot("wing_media.media_tag_demo");
    chooseLabel(engine, (await collect(engine)).choices, "Open the outfit menu");
    const empty = await collect(engine);
    expect(empty.knot).toBe("outfit_menu_empty");
    expect(empty.text).toContain("This trainer has no outfits to browse");
    expect(empty.text).toContain(STAND_IN_HINT);
    expect(empty.choices.map((c) => c.text)).toEqual(["Back to the media wing"]);

    const reyes = createShowcaseEngine();
    reyes.setVariable("trainer_outfit", "warmup"); // StoryPlayer writes this after # outfit: default
    reyes.jumpToKnot("outfit_menu_enter");
    expect((await collect(reyes)).choices.map((c) => c.text)).toContain("Open the wardrobe");
    reyes.setVariable("trainer_request_outfit", "rowing"); // the menu's pick
    reyes.jumpToKnot("outfit_menu_confirm");
    expect((await collect(reyes)).choices.map((c) => c.text)).toContain("Wear it");
  });
});

describe("_showcase feature tour", () => {
  it("the Goal Menu's blocked input does not follow the visitor into the Scoring Room", async () => {
    const engine = createShowcaseEngine();
    engine.jumpToKnot("wing_dialogue.goal_room");

    const room = await settle(engine);
    expect(room.currentKnot).toBe("wing_dialogue");
    expect(room.tags.goal).toContain("goal detection");
    expect(room.tags.input).toBeUndefined();

    // Goal reached (the engine sees the goal_choice like any other choice).
    chooseLabel(engine, room.choices, "I understand goal detection!");
    const menu = await settle(engine);
    expect(menu.currentKnot).toBe("goal_menu"); // its own knot, not a wing_dialogue stitch
    expect(menu.tags.input).toBe("blocked");
    expect(menu.text).toContain("what would you like to do next");

    // Next door: a knot change back into the wing clears the sticky block,
    // so the Scoring Room's conversation can actually take the visitor's lines.
    chooseLabel(engine, menu.choices, "Next: Scoring Room");
    // The room opens on a nameless narration line that spells out the rubric
    // (its own `...` tap), then the beat segment. Stop on the beat: the room
    // diverts on to scoring_result with no pause, so settle() would overshoot.
    let note = await engine.continueAsync(); // the choice line itself: empty
    while (!note.text.trim() && note.canContinue) note = await engine.continueAsync();
    expect(note.text).toContain("The LLM will grade your open-ended responses");
    expect(note.text).toContain("+3 for asking thoughtful questions");
    const scoring = await stepToBeat(engine);
    expect(scoring.currentKnot).toBe("wing_dialogue");
    expect(scoring.tags.llm_scoring).toBe("true");
    // Room for the case to be laid out AND reasoned about before the cut.
    expect(scoring.tags.max_exchanges).toBe("4");
    expect(scoring.tags.trait_observer).toBe("detective");
    expect(scoring.tags.input).toBeUndefined();
  });

  it("the Goal Menu's other door is the wing menu, also a knot change", async () => {
    const engine = createShowcaseEngine();
    engine.jumpToKnot("goal_menu");
    const menu = await settle(engine);
    expect(menu.tags.input).toBe("blocked");
    chooseLabel(engine, menu.choices, "Back to Dialogue Wing menu");
    const wing = await settle(engine);
    expect(wing.currentKnot).toBe("wing_dialogue");
    expect(wing.tags.input).toBeUndefined();
  });

  it("the Memory Room's flashback (no_memory + the black-and-white picture) ends with its knot", async () => {
    const engine = createShowcaseEngine();
    engine.jumpToKnot("memory_room");

    // Walk into the flashback beat: the detective in the rain, grayscale +
    // one-pixel blur, memory storage off — all knot-sticky, all in one knot.
    let step = await engine.continueAsync();
    while (step.canContinue && !(step.tags.no_memory && step.tags.beat)) step = await engine.continueAsync();
    expect(step.currentKnot).toBe("memory_room"); // its own knot, not a wing_dialogue stitch
    expect(step.tags.no_memory).toBe("true");
    expect(step.tags.speaker).toBe("detective");
    expect(step.tags.media).toBe("portrait_00001_.jpeg");
    const opts = parseMediaOptions(step.tags);
    expect(opts.effect).toBe("grayscale blur(1px)");
    expect(mediaEffectToCssFilter(opts.effect)).toBe("grayscale(1) blur(1px)");
    expect(opts.transition).toBe("fade");

    // Leaving for the wing menu is a knot change: the sibling rooms play
    // with memory on and without the flashback's picture or effect.
    const room = await settle(engine);
    chooseLabel(engine, room.choices, "Back to Dialogue Wing menu");
    const wing = await settle(engine);
    expect(wing.currentKnot).toBe("wing_dialogue");
    expect(wing.tags.no_memory).toBeUndefined();
    expect(wing.tags.media).toBeUndefined();
    expect(wing.tags.media_effect).toBeUndefined();
  });

  // The Conversation Goals Room: one open talk about a case whose three
  // written scenes (the victim, the suspect, the detective's theory) are
  // goal stitches of the SAME knot. The play behavior is the mounted proof
  // (components/replyGoalsPattern.test.ts, "the feature tour's room shape");
  // this pins the real room's structure.
  describe("Conversation Goals Room", () => {
    async function openCaseTalk() {
      const engine = createShowcaseEngine();
      engine.setVariable("detective", "Detective Vale");
      engine.jumpToKnot("conversation_goals_room");
      const note = await engine.continueAsync();
      const talk = await stepToBeat(engine);
      return { engine, note, talk };
    }

    /** Enter a goal's stitch the way a met goal does: as its own step. */
    async function detour(engine: ReturnType<typeof createConformanceEngine>, stitch: string) {
      engine.jumpToKnot(`conversation_goals_room.${stitch}`, { ownStep: true });
      const steps = [];
      for (let i = 0; i < 4; i++) {
        const step = await engine.continueAsync();
        steps.push(step);
        if (step.choices.length > 0) break;
      }
      return steps;
    }

    it("the narrator names the three goals, then one conversation beat carries them", async () => {
      const { note, talk } = await openCaseTalk();
      // The resting picture goes up with the note, before the conversation.
      expect(note.tags.media).toBe("case_files_00006_.jpeg");
      expect(note.tags.media_from).toBe("detective");
      expect(note.text).toContain("Detective Vale will ask what you make of it");
      for (const goal of ["[[the victim]]", "[[the suspect]]", "[[thinks happened]]"]) {
        expect(note.text).toContain(goal);
      }

      expect(talk.currentKnot).toBe("conversation_goals_room");
      expect(talk.lineTags.speaker).toBe("detective");
      expect(talk.lineTags.on_reply).toBe("decide");
      expect(talk.lineTags.max_exchanges).toBe("6");
      expect(talk.lineTags.after_exchanges).toBe("6 -> time_up");
      // No picture on the conversation beat: it is read again on every return.
      expect(talk.lineTags.media).toBeUndefined();
      const beat = parseDialogueBeat(talk.tags);
      expect(beat.onReplyDecide).toBe(true);
      expect(beat.options?.map((o) => o.split(" -> ")[1])).toEqual(["about_victim", "about_suspect", "own_theory"]);
      // Nothing from the case file is in the prompt until it is asked for.
      for (const fact of ["Otto Brandt", "Lena Marsh"]) expect(talk.lineTags.beat).not.toContain(fact);
      expect(talk.choices.map((c) => c.text)).toEqual(["That's enough of the case"]);
    });

    it("each goal's stitch plays its own picture and facts, then adds them to the talk", async () => {
      const { engine } = await openCaseTalk();

      const [victim, back] = await detour(engine, "about_victim");
      expect(victim.lineTags.beat).toContain("They asked about the victim");
      expect(victim.lineTags.beat).toContain("Otto Brandt");
      expect(victim.lineTags.media).toBe("case_files_00001_.jpeg");
      expect(victim.lineTags.max_exchanges).toBe("0");
      expect(victim.lineTags.on_reply).toBeUndefined();
      expect(back.lineTags.on_reply).toBe("decide");
      expect(back.lineTags.beat).toContain("Otto Brandt");
      expect(back.lineTags.beat).not.toContain("Lena Marsh");

      // Asking what the detective thinks also moves standing — and the notes
      // now hold both pieces.
      const [theory, both] = await detour(engine, "own_theory");
      expect(theory.lineTags.beat).toContain("They asked what YOU think");
      expect(theory.tags._stats).toEqual(["detective, standing, +2"]);
      expect(both.lineTags.beat).toContain("Otto Brandt");
      expect(both.lineTags.beat).toContain("YOUR THEORY");
      expect(engine.getVariable("case_scenes")).toBe(2);
    });

    it("a scene plays once per visit, and the room's door resets the case", async () => {
      const { engine } = await openCaseTalk();
      await detour(engine, "about_suspect");
      const again = await detour(engine, "about_suspect");
      // Straight back on the conversation: no step, no picture, no count.
      expect(again).toHaveLength(1);
      expect(again[0].lineTags.on_reply).toBe("decide");
      expect(again[0].lineTags.media).toBeUndefined();
      expect(engine.getVariable("case_scenes")).toBe(1);

      // Walking back in starts a fresh case.
      engine.jumpToKnot("conversation_goals_room");
      await engine.continueAsync();
      const fresh = await stepToBeat(engine);
      expect(fresh.lineTags.beat).not.toContain("Lena Marsh");
      expect(engine.getVariable("case_scenes")).toBe(0);
      const [replay] = await detour(engine, "about_suspect");
      expect(replay.lineTags.beat).toContain("Lena Marsh");
    });

    it("the hard cut's stitch speaks once, then recaps how many scenes played", async () => {
      const { engine } = await openCaseTalk();
      await detour(engine, "own_theory");
      engine.jumpToKnot("conversation_goals_room.time_up");
      const cut = await engine.continueAsync();
      expect(cut.lineTags.beat).toContain("witness waiting downstairs");
      expect(cut.lineTags.max_exchanges).toBe("0");
      const recap = await settle(engine);
      expect(recap.text).toContain("You set off 1 of its 3 written scenes");
      expect(recap.choices.map((c) => c.text)).toEqual(["Back to Dialogue Wing menu", "Return to hub"]);
    });

    it("the wing menu has a door to it", async () => {
      const engine = createShowcaseEngine();
      engine.jumpToKnot("wing_dialogue");
      const wing = await settle(engine);
      chooseLabel(engine, wing.choices, "Conversation Goals Room");
      let step = await engine.continueAsync();
      while (!step.text.trim() && step.canContinue) step = await engine.continueAsync();
      expect(step.currentKnot).toBe("conversation_goals_room");
      expect(step.text).toContain("This room is one open conversation about a case");
    });
  });

  // The HUD Room: a loop whose way out is a HUD button. Here, the structure
  // (door from the hub, the buttons, the loop, the endings, hud_clear on
  // every exit); the presses themselves are the mounted proof in
  // components/showcaseHudRoom.test.ts.
  describe("HUD Room", () => {
    it("is reachable from the hub, declares its three buttons, and the loop repeats", async () => {
      const engine = createShowcaseEngine();
      engine.jumpToKnot("hub");
      const hub = await settle(engine);
      chooseLabel(engine, hub.choices, "HUD Room - Buttons That Stay or Leave");

      let step = await engine.continueAsync();
      while (!step.text.trim() && step.canContinue) step = await engine.continueAsync();
      expect(step.currentKnot).toBe("hud_room");
      expect(step.text).toContain("You step onto a running track");
      expect(step.tags._hud_actions).toEqual([
        "tally, Count a Lap, hud_tally_action",
        "leave, Leave the Track, hud_leave_action",
        "finish, Finish Line, -> hud_finish_line",
      ]);

      // Lap after lap: the same knot, the same line, the same two choices.
      let lap = await collect(engine);
      for (let i = 0; i < 3; i++) {
        expect(lap.knot).toBe("hud_lap");
        expect(lap.text).toContain("You are on the track. Laps counted: 0.");
        expect(lap.choices.map((c) => c.text)).toEqual(["Keep going", "Back to the hub"]);
        chooseLabel(engine, lap.choices, "Keep going");
        lap = await collect(engine);
      }
    });

    it("its action knots end with -> DONE, and the leave action routes by bare name", async () => {
      const wing = readStory(STORY).includes.files.find((f) => f.path === "wings/hud.ink")!.content;
      const knot = (name: string) => {
        const m = new RegExp(`^=== ${name} ===\\n([\\s\\S]*?)(?=^=== |(?![\\s\\S]))`, "m").exec(wing);
        if (!m) throw new Error(`no knot ${name}`);
        return m[1].split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"));
      };
      expect(knot("hud_tally_action").at(-1)).toBe("-> DONE");
      expect(knot("hud_leave_action")).toEqual(['~ hud_route("hud_track_exit")', "-> DONE"]);

      // The tally action, run on its own: the VAR moves and the action is done.
      const engine = createShowcaseEngine();
      engine.jumpToKnot("hud_tally_action");
      const tally = await settle(engine);
      expect(tally.text).toContain("Lap counted. That makes 1.");
      expect(tally.choices).toEqual([]);
      expect(engine.getVariable("hud_laps")).toBe(1);
    });

    it("every way out removes the buttons", async () => {
      for (const exit of ["hud_track_exit", "hud_finish_line", "hud_room_door"]) {
        const engine = createShowcaseEngine();
        engine.jumpToKnot(exit);
        const first = await engine.continueAsync();
        expect(first.tags.hud_clear, exit).toBe("true");
      }
    });
  });

  it("the Identity Parlor's mirror placards print each cast character's own names and pronouns", async () => {
    const engine = createShowcaseEngine();
    engine.setSlotWordSource((owner) => {
      if (owner === "detective") {
        return { displayName: "Detective Vale", firstName: "Aria", lastName: "Vale", pronouns: "she/her" };
      }
      if (owner === "trainer") return { displayName: "Sam Reed", firstName: "Sam", lastName: "Reed", pronouns: "they/them" };
      return null; // player → the engine default (_player_pronouns)
    });
    // StoryPlayer writes each slot VAR's display name at bind time.
    engine.setVariable("detective", "Detective Vale");
    engine.jumpToKnot("identity_parlor.ip_names_pronouns");
    const texts: string[] = [];
    for (let i = 0; i < 20; i++) {
      const c = await engine.continueAsync();
      texts.push(c.text);
      if (!c.canContinue && !engine.isPausedOnAsync()) break;
    }
    const all = texts.join("\n");
    expect(all).toContain('calling card: Detective Vale. Underneath, in smaller type: "Aria, if we\'re friends. Vale, if we\'re not."');
    expect(all).toContain("She can't help a glance at herself in the glass. The coat is hers; the vanity is all her own");
    // Written he-minded, cast they/them.
    expect(all).toContain("You toss them a towel; they'll want their water bottle next, and the spare one is theirs too.");
    // The placard casts the player as xe/xem for one line.
    expect(all).toContain("Xe could stare at xemself all day, and the reflection would still be xyrs.");
    // Restored after the placard.
    expect(engine.getVariable("_player_pronouns")).toBe("");
  });
});
