import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InkEngine, isPassiveGateLooseEnd, parseDialogueBeat, parseInkTimerDuration, parseTimerGate, type StoryContent } from "./inkEngine";

describe("parseInkTimerDuration", () => {
  it("treats numeric Ink timer durations as seconds", () => {
    expect(parseInkTimerDuration("10")).toBe(10000);
    expect(parseInkTimerDuration("1.5")).toBe(1500);
  });

  it("preserves preset durations and defaults", () => {
    expect(parseInkTimerDuration("short")).toBe("short");
    expect(parseInkTimerDuration(undefined)).toBe("medium");
  });
});

describe("compile-error line mapping (P2C.2)", () => {
  it("reports compile errors at the author's line numbers despite injections", () => {
    // Line 4 (1-based) diverts to a missing knot. The story uses ~ media(),
    // so the preprocessor injects its framework preamble above the author's
    // lines — without mapping, inkjs would report a line ~40+ lines off.
    const src = [
      "=== start ===",           // author line 1
      '~ media("x.jpg")',        // author line 2
      "Hello.",                  // author line 3
      "-> no_such_knot",         // author line 4
    ].join("\n");
    const engine = new InkEngine();
    const ok = engine.loadFromSource(src);
    expect(ok).toBe(false);
    const errors = engine.getCompileErrors().join("\n");
    expect(errors).toContain("line 4");
    expect(errors).not.toMatch(/line ([4-9]\d|\d{3,})/); // no preprocessed-coordinate lines
  });

  it("refuses an INCLUDE it was given no file for, at its line, without reading anything", () => {
    // The engine never opens a file: a host (Rust `get_story`, `readStory`
    // under vitest) resolves and reads the included files and passes them in.
    // A bare source with an INCLUDE line and no files is a named error — it
    // must not reach the compiler, which has no file handler and would throw.
    const src = [
      "VAR x = 1",               // author line 1
      "INCLUDE other.ink",       // author line 2
      "-> start",
      "=== start ===",
      '~ media("x.jpg")',        // forces the injected preamble
      "Hello.",
      "-> END",
    ].join("\n");
    const engine = new InkEngine();
    expect(engine.loadFromSource(src)).toBe(false);
    const errors = engine.getCompileErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(
      "ERROR: line 2: INCLUDE other.ink: the included file wasn't given to the compiler. Check the story from its main file in its folder.",
    );
    expect(engine.getIncludeProblems().map((p) => p.code)).toEqual(["include-not-loaded"]);
  });

  it("loads a multi-file story from the files a host hands over", () => {
    const main = ["INCLUDE parts/room.ink", "-> room", ""].join("\n");
    const engine = new InkEngine();
    const ok = engine.loadFromSource(main, undefined, {
      files: [{ path: "parts/room.ink", line: 1, content: "=== room ===\nIn the room.\n-> END\n" }],
      problems: [],
    });
    expect(engine.getCompileErrors()).toEqual([]);
    expect(ok).toBe(true);
    // The merged text is what whole-story scans read; each line maps back.
    expect(engine.getSourceText()).toContain("=== room ===");
    expect(engine.getSourceText()).not.toMatch(/^\s*INCLUDE/m);
    const roomLine = engine.getSourceText().split("\n").indexOf("In the room.") + 1;
    expect(engine.locateSourceLine(roomLine)).toEqual({ file: "parts/room.ink", line: 2 });
  });

  it("keeps a single-file story's source exactly as given", () => {
    const src = "=== start ===\nHello.\n-> END\n";
    const engine = new InkEngine();
    expect(engine.loadFromSource(src)).toBe(true);
    expect(engine.getSourceText()).toBe(src);
    expect(engine.getIncludeProblems()).toEqual([]);
    expect(engine.locateSourceLine(2)).toEqual({ file: null, line: 2 });
  });

  it("keeps the author's line numbers below a ~ STORY_STAT.set line", () => {
    // The preprocessor turns each `~ STORY_STAT.set/increment/add` into TWO
    // statements. The added line is part of the line map: without it every
    // message below is one line off per rewrite (and in a multi-file story
    // could point into the wrong file).
    const src = [
      "STORY_STAT wins = 0",              // author line 1
      "-> start",                         // 2
      "=== start ===",                    // 3
      '~ STORY_STAT.increment("wins")',   // 4
      '~ STORY_STAT.set("wins", 3)',      // 5
      "Hello.",                           // 6
      "-> no_such_knot",                  // 7
    ].join("\n");
    const engine = new InkEngine();
    expect(engine.loadFromSource(src)).toBe(false);
    const errors = engine.getCompileErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^ERROR: line 7: /);
  });
});

describe("parseTimerGate", () => {
  it("splits the combined passive-gate form into duration + destination", () => {
    expect(parseTimerGate("10 -> next_scene")).toEqual({
      duration: "10",
      destination: "next_scene",
    });
  });

  it("accepts preset durations and tolerates loose whitespace", () => {
    expect(parseTimerGate("medium->finish")).toEqual({
      duration: "medium",
      destination: "finish",
    });
    expect(parseTimerGate("  short   ->   the_end  ")).toEqual({
      duration: "short",
      destination: "the_end",
    });
  });

  it("allows an empty left side (duration falls back to default downstream)", () => {
    expect(parseTimerGate("-> next")).toEqual({ duration: "", destination: "next" });
  });

  it("returns null for named-timer values (no arrow) or a missing destination", () => {
    expect(parseTimerGate("bomb_timer")).toBeNull();
    expect(parseTimerGate("10 ->")).toBeNull();
    expect(parseTimerGate(undefined)).toBeNull();
    expect(parseTimerGate("")).toBeNull();
  });
});

// Engine-level regression for the passive timer gate (# timer: N -> knot).
// The timer itself is created by StoryPlayer, so here we exercise the three
// engine-side pieces the gate depends on: (1) the tag value survives parsing
// with its `->`, (2) running out of content after the gate tag does NOT throw
// "ran out of content" (the onError swallow), and (3) keyed scene holds
// (acquireSceneHold/releaseSceneHold) keep the scene open (isAtEnd() ===
// false) so StoryPlayer's end-of-story shutdown never fires, release
// independently per holder, and release cleanly so the destination knot
// reaches the end.
describe("passive timer gate (engine mechanism)", () => {
  // Note the top-level `-> start`: Ink begins flow at global scope, so a story
  // whose first line is a knot header would end immediately. Knot `a` is a
  // passive gate — it ends after the inline `# timer:` tag with no terminator.
  const GATE_STORY = `-> start

=== start ===
Intro line.
-> a

=== a ===
The clock is ticking. # timer: 1 -> b

=== b ===
You made it.
-> DONE
`;

  it("holds at the dead-end without throwing, then resumes to the destination", async () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(GATE_STORY)).toBe(true);

    // Walk to the gate. The gate line has no terminator, so the underlying
    // Continue() would throw "ran out of content" without the onError swallow —
    // reaching here without an exception is itself an assertion.
    let gateValue: string | undefined;
    let steps = 0;
    while (engine.canContinue() && steps < 20) {
      steps++;
      const content: StoryContent = await engine.continueAsync();
      if (typeof content.tags.timer === "string") gateValue = content.tags.timer;
    }
    expect(gateValue).toBe("1 -> b");
    expect(parseTimerGate(gateValue!)).toEqual({ duration: "1", destination: "b" });

    // Without a hold, the exhausted knot reads as story end.
    expect(engine.isAtEnd()).toBe(true);

    // StoryPlayer acquires a hold when it creates the gate timer: scene is
    // held open, NOT ended (so the memory-session shutdown never fires).
    engine.acquireSceneHold("timer:timer_0", "gate -> b");
    expect(engine.isAtEnd()).toBe(false);

    // Holds are keyed per timer: a SECOND live timer's hold keeps the scene
    // open when the first releases (the old single-boolean regression).
    engine.acquireSceneHold("timer:timer_1", "second gate");
    engine.releaseSceneHold("timer:timer_0");
    expect(engine.isAtEnd()).toBe(false);

    // Timer fires: release the last hold, jump to the destination, resume.
    engine.releaseSceneHold("timer:timer_1");
    engine.jumpToKnot("b");
    let sawDestination = false;
    let reachedEnd = false;
    for (let i = 0; i < 20 && engine.canContinue(); i++) {
      const content: StoryContent = await engine.continueAsync();
      if (content.text.includes("You made it")) sawDestination = true;
      if (content.isEnd) reachedEnd = true;
    }
    expect(sawDestination).toBe(true);
    expect(reachedEnd || engine.isAtEnd()).toBe(true);
  });
});

describe("parseDialogueBeat", () => {
  it("accepts dotted divert paths for after_exchanges", () => {
    expect(parseDialogueBeat({ after_exchanges: "4 -> phase.timeout" }).afterExchanges).toEqual({
      count: 4,
      knot: "phase.timeout",
    });
  });
});

describe("InkEngine.jumpToKnot", () => {
  it("resolves a local stitch relative to the current knot", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> test

=== test ===
Ready.
* [Wait] -> wait

= wait
Waiting.
-> END

= timeout
Timed out.
-> END
`);

    expect(loaded).toBe(true);
    expect(engine.continue().text).toBe("Ready.");
    expect(engine.getChoices()).toHaveLength(1);

    engine.choose(0);
    expect(engine.continue().text).toBe("Waiting.");

    engine.jumpToKnot("timeout");
    expect(engine.continue().text).toBe("Timed out.");
  });

  it("still jumps to top-level knots directly", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> start

=== start ===
Start.
-> END

=== elsewhere ===
Elsewhere.
-> END
`);

    expect(loaded).toBe(true);
    expect(engine.continue().text).toBe("Start.");

    engine.jumpToKnot("elsewhere");
    expect(engine.continue().text).toBe("Elsewhere.");
  });
});

describe("InkEngine.getCurrentStitchPath", () => {
  it("names the stitch (not just the knot) and survives choice points", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> hub

=== hub ===
= intro
Intro line.
+ [Go] -> hub.branch

= branch
Branch line.
+ [Stay] -> hub.branch
`);

    expect(loaded).toBe(true);

    // Entering the intro stitch: Flow shows knot.stitch, not just the knot.
    expect(engine.continue().text).toBe("Intro line.");
    expect(engine.getCurrentStitchPath()).toBe("hub.intro");
    // At the choice point ink nulls currentPathString — must not report null.
    expect(engine.getChoices()).toHaveLength(1);
    expect(engine.getCurrentStitchPath()).toBe("hub.intro");

    // Diverting into a second stitch updates the location.
    engine.choose(0);
    expect(engine.continue().text).toBe("Branch line.");
    expect(engine.getCurrentStitchPath()).toBe("hub.branch");
  });

  it("reports the bare knot when content sits directly under it", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> plain

=== plain ===
Just a knot.
+ [ok] -> plain
`);

    expect(loaded).toBe(true);
    expect(engine.continue().text).toBe("Just a knot.");
    expect(engine.getCurrentStitchPath()).toBe("plain");
  });

  it("never reports null once a location has been visited (regression: 'moved to null')", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> hub

=== hub ===
= intro
Intro line.
* [Go] -> hub.branch

= branch
Branch line.
-> END
`);

    expect(loaded).toBe(true);
    engine.continue(); // Intro line.
    expect(engine.getCurrentStitchPath()).toBe("hub.intro");
    engine.choose(0);
    engine.continue(); // Branch line., then -> END nulls both ink pointers
    // Ink exposes no path at story end, but Flow must show a real location,
    // not "null" — it falls back to the last one seen.
    expect(engine.getCurrentStitchPath()).not.toBeNull();
  });
});

describe("InkEngine lineTags", () => {
  it("tracks only the current line's tags in lineTags", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> test

=== test ===
# speaker: tester
One.
...
# metronome_stop
Two.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.tags.speaker).toBe("tester");
    expect(first.lineTags.speaker).toBe("tester");
    expect(first.lineTags.metronome_stop).toBeUndefined();

    const pause = engine.continue();
    expect(pause.text).toBe("...");

    const second = engine.continue();
    expect(second.lineTags.speaker).toBeUndefined();
    expect(second.lineTags.metronome_stop).toBe("true");
  });

  it("preserves sticky tags across a choice within the same knot", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> test

=== test ===
# qte_attempts: 3
# qte_time_penalty: 2
Choose.
* [Go] -> go

= go
After choice.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.tags.qte_attempts).toBe("3");
    expect(first.tags.qte_time_penalty).toBe("2");

    engine.choose(0);

    const second = engine.continue();
    expect(second.text).toBe("After choice.");
    expect(second.tags.qte_attempts).toBe("3");
    expect(second.tags.qte_time_penalty).toBe("2");
    expect(engine.getCurrentTags().qte_attempts).toBe("3");
  });
});

describe("InkEngine HUD tags", () => {
  async function executeHudActionForTest(engine: InkEngine, targetKnot: string): Promise<{
    outputText: string;
    route: string | null;
    changedVars: Record<string, string | number | boolean>;
  }> {
    const savedState = engine.getState();
    expect(savedState).not.toBeNull();

    pendingTestHudRoute = null;
    const varsBefore = engine.getStoryVariables();
    engine.jumpToKnot(targetKnot);

    const actionTexts: string[] = [];
    while (engine.canContinue() || engine.isPausedOnAsync()) {
      const content = await engine.continueAsync();
      const trimmed = content.text.trim();
      if (trimmed && trimmed !== "...") {
        actionTexts.push(trimmed);
      }
    }

    const varsAfter = engine.getStoryVariables();
    const changedVars: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(varsAfter)) {
      if (varsBefore[key] !== value) {
        changedVars[key] = value;
      }
    }

    engine.loadState(savedState!);
    for (const [key, value] of Object.entries(changedVars)) {
      engine.setVariable(key, value);
    }

    return {
      outputText: actionTexts.join(" "),
      route: pendingTestHudRoute,
      changedVars,
    };
  }

  let pendingTestHudRoute: string | null = null;

  function loadHudTestEngine(): InkEngine {
    const engine = new InkEngine();
    const source = readFileSync("stories/hud_test/hud_test.ink", "utf8");
    const loaded = engine.loadFromSource(source);
    expect(loaded).toBe(true);
    bindHudRouteForTest(engine);
    return engine;
  }

  function bindHudRouteForTest(engine: InkEngine): void {
    pendingTestHudRoute = null;
    engine.registerAsyncHandler("hud_route", async (target?: unknown) => {
      if (!pendingTestHudRoute) {
        pendingTestHudRoute = String(target ?? "").replace(/^->\s*/, "").trim();
      }
      return "";
    });
    engine.bindAsyncHandlers();
  }

  function continueUntilStable(engine: InkEngine): void {
    while (engine.canContinue()) {
      engine.continue();
    }
  }

  function collectUntilStable(engine: InkEngine): StoryContent[] {
    const contents: StoryContent[] = [];
    while (engine.canContinue()) {
      contents.push(engine.continue());
    }
    return contents;
  }

  function chooseByText(engine: InkEngine, text: string): void {
    const choice = engine.getChoices().find((candidate) => candidate.text === text);
    expect(choice).toBeDefined();
    engine.choose(choice!.index);
  }

  it("preserves sticky hud_output at a choice point", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> combat_zone

=== combat_zone ===
# hud_output: inline
Combat zone.
* [Retreat] -> END
`);

    expect(loaded).toBe(true);

    const content = engine.continue();
    expect(content.text).toBe("Combat zone.");
    expect(content.tags.hud_output).toBe("inline");
    expect(engine.getCurrentTags().hud_output).toBe("inline");
    expect(engine.getChoices()).toHaveLength(1);
  });

  it("sets inline HUD output after navigating to the hud_test combat zone", () => {
    const engine = loadHudTestEngine();

    continueUntilStable(engine);

    chooseByText(engine, "Begin mission");

    continueUntilStable(engine);

    chooseByText(engine, "Enter combat zone");

    let lastContent: StoryContent | null = null;
    while (engine.canContinue()) {
      lastContent = engine.continue();
    }

    expect(lastContent?.tags.hud_output).toBe("inline");
    expect(engine.getCurrentTags().hud_output).toBe("inline");
  });

  it("returns from the hud_test fire tunnel choice instead of ending the story", () => {
    const engine = loadHudTestEngine();

    continueUntilStable(engine);
    chooseByText(engine, "Begin mission");

    continueUntilStable(engine);
    chooseByText(engine, "Test tunnel call");

    continueUntilStable(engine);
    chooseByText(engine, "Fire using tunnel syntax");

    continueUntilStable(engine);

    expect(engine.isAtEnd()).toBe(false);
    expect(engine.getVariable("torpedoes")).toBe(9);
    expect(engine.getChoices().map((choice) => choice.text)).toContain("Scan using tunnel syntax");
    expect(engine.getChoices().map((choice) => choice.text)).toContain("Back to bridge");
  });

  it("clears HUD actions in the tunnel test and restores them on bridge return", () => {
    const engine = loadHudTestEngine();

    continueUntilStable(engine);
    chooseByText(engine, "Begin mission");

    const bridgeContents = collectUntilStable(engine);
    expect(bridgeContents.some((content) => Array.isArray(content.tags._hud_actions))).toBe(true);

    chooseByText(engine, "Test tunnel call");
    const tunnelContents = collectUntilStable(engine);
    expect(tunnelContents.some((content) => content.tags.hud_clear === "true")).toBe(true);

    chooseByText(engine, "Back to bridge");
    const returnedBridgeContents = collectUntilStable(engine);
    expect(returnedBridgeContents.some((content) => Array.isArray(content.tags._hud_actions))).toBe(true);
  });

  it("captures a HUD route request, applies variables, and advances the real story", async () => {
    const engine = loadHudTestEngine();

    continueUntilStable(engine);
    chooseByText(engine, "Begin mission");

    continueUntilStable(engine);
    chooseByText(engine, "Enter combat zone");

    continueUntilStable(engine);
    const result = await executeHudActionForTest(engine, "overload_reactor_action");

    expect(result.outputText).toContain("Reactor overload engaged.");
    expect(result.route).toBe("reactor_overload");
    expect(result.changedVars.shields).toBe(65);
    expect(engine.getVariable("shields")).toBe(65);

    engine.jumpToKnot(result.route!);
    const routedContents = collectUntilStable(engine);

    expect(routedContents.map((content) => content.text).join("\n")).toContain("Shields now read 65%.");
    expect(engine.getChoices().map((choice) => choice.text)).toContain("Vent plasma and return to bridge");
  });

  it("can revisit the emergency HUD route scene", async () => {
    const engine = loadHudTestEngine();

    continueUntilStable(engine);
    chooseByText(engine, "Begin mission");
    continueUntilStable(engine);

    const firstJump = await executeHudActionForTest(engine, "emergency_jump_action");
    expect(firstJump.route).toBe("emergency_jump");

    engine.jumpToKnot(firstJump.route!);
    let routedContents = collectUntilStable(engine);
    expect(routedContents.map((content) => content.text).join("\n")).toContain("The ship lurches through emergency jump space.");
    expect(engine.getChoices().map((choice) => choice.text)).toContain("Stabilize and return to bridge");

    chooseByText(engine, "Stabilize and return to bridge");
    continueUntilStable(engine);

    const secondJump = await executeHudActionForTest(engine, "emergency_jump_action");
    expect(secondJump.route).toBe("emergency_jump");

    engine.jumpToKnot(secondJump.route!);
    routedContents = collectUntilStable(engine);
    expect(routedContents.map((content) => content.text).join("\n")).toContain("The ship lurches through emergency jump space.");
    expect(engine.getChoices().map((choice) => choice.text)).toContain("Stabilize and return to bridge");
  });
});

describe("room tag expansion", () => {
  it("drops empty tokens at parse time", async () => {
    const { parseTags } = await import("./inkEngine");
    const tags = parseTags(["room: guard, , "]);
    expect(tags.room).toEqual(["guard"]);
  });

  it("expands $var$ in room tokens and drops empty results", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
VAR wire = ""

-> scene_empty

=== scene_empty ===
# room: guard, $wire$
Empty wire.
~ wire = "vasquez"
-> scene_single

=== scene_single ===
# room: guard, $wire$
Single wire.
~ wire = "briggs, vasquez"
-> scene_list

=== scene_list ===
# room: guard, $wire$
Comma list.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.text).toBe("Empty wire.");
    expect(first.tags.room).toEqual(["guard"]);

    const second = engine.continue();
    expect(second.text).toBe("Single wire.");
    expect(second.tags.room).toEqual(["guard", "vasquez"]);

    const third = engine.continue();
    expect(third.text).toBe("Comma list.");
    expect(third.tags.room).toEqual(["guard", "briggs", "vasquez"]);
  });
});

describe("underscore VARs — the private-variable contract (Agentic Ink 1.5)", () => {
  it("keeps _-prefixed VARs out of getStoryVariables but expands them in direction tags and getVariable", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
VAR _direction_guard = ""
VAR public_var = "visible"

-> scene

=== scene ===
~ _direction_guard = "SECRET BRIEF - you are the killer"
-> talk

=== talk ===
# direction_guard: $_direction_guard$
The corridor hums.
-> END
`);
    expect(loaded).toBe(true);

    // The logic knot is contentless — the first continue() may ride straight
    // through into talk. Walk until the line lands.
    let step = engine.continue();
    while (!step.text.includes("corridor") && step.canContinue) step = engine.continue();
    expect(step.text).toContain("The corridor hums.");
    // The tag path expands the underscore VAR like any other.
    expect(step.tags.direction_guard).toBe("SECRET BRIEF - you are the killer");

    // getVariable reads it raw (the standing-direction VAR fallback path)...
    expect(engine.getVariable("_direction_guard")).toBe("SECRET BRIEF - you are the killer");
    // ...but getStoryVariables never surfaces underscore VARs.
    const vars = engine.getStoryVariables();
    expect(Object.keys(vars)).not.toContain("_direction_guard");
    expect(vars.public_var).toBe("visible");
  });
});

describe("memory_horizon tag", () => {
  it("is per-beat: present on its line, cleared on the next step", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> finale

=== finale ===
# memory_horizon: true
The tour is over.
...
Lights out.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.text).toBe("The tour is over.");
    expect(first.tags.memory_horizon).toBe("true");

    const pause = engine.continue();
    expect(pause.text).toBe("...");
    expect(pause.tags.memory_horizon).toBeUndefined();
  });
});

describe("memory_event and memory_recall tags", () => {
  it("are per-beat, with $var$ expansion in their prose values", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
VAR final_score = 87
VAR foe = "the warden"

-> finale

=== finale ===
# memory_event: The player defeated $foe$ with $final_score$ points.
# memory_recall: outcome
Victory.
...
Quiet now.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.text).toBe("Victory.");
    expect(first.tags.memory_event).toBe(
      "The player defeated the warden with 87 points."
    );
    expect(first.tags.memory_recall).toBe("outcome");

    // Per-beat: both cleared on the next step (the ... pause marker).
    const pause = engine.continue();
    expect(pause.text).toBe("...");
    expect(pause.tags.memory_event).toBeUndefined();
    expect(pause.tags.memory_recall).toBeUndefined();
  });

  it("memory_recall semantic queries expand $var$s too", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
VAR topic = "the dragon battle"

-> reunion

=== reunion ===
# memory_recall: what happened during $topic$
Long time no see.
-> END
`);

    expect(loaded).toBe(true);
    const first = engine.continue();
    expect(first.tags.memory_recall).toBe("what happened during the dragon battle");
  });
});

describe("memory scope tags and metadata", () => {
  it("exposes _memory_scope via getMetadata", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
VAR _memory_scope = "horizon"

-> start

=== start ===
Hello.
-> END
`);

    expect(loaded).toBe(true);
    expect(engine.getMetadata().memory_scope).toBe("horizon");
  });

  it("leaves memory_scope metadata unset when no VAR is declared", () => {
    const engine = new InkEngine();
    engine.loadFromSource(`
-> start

=== start ===
Hello.
-> END
`);
    expect(engine.getMetadata().memory_scope).toBeUndefined();
  });

  it("keeps # memory_scope: sticky within a knot and clears it on knot change", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> recap

=== recap ===
# memory_scope: story
# memory_store: off
One.
...
Two.
-> next_scene

=== next_scene ===
Three.
Four.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.tags.memory_scope).toBe("story");
    expect(first.tags.memory_store).toBe("off");

    const pause = engine.continue();
    expect(pause.text).toBe("...");
    expect(pause.tags.memory_scope).toBe("story"); // sticky within knot
    expect(pause.tags.memory_store).toBe("off");

    const second = engine.continue();
    expect(second.tags.memory_scope).toBe("story");

    const third = engine.continue();
    expect(third.text).toBe("Three.");
    expect(third.tags.memory_scope).toBeUndefined(); // cleared on knot change
    expect(third.tags.memory_store).toBeUndefined();
  });

  // FIXED (was a known limitation): a knot whose
  // only emitted line is immediately followed by `-> END` used to keep the
  // previous knot's sticky tags — after Continue() reached END the pointer was
  // gone, getCurrentKnotName() fell back to the OLD knot, and the knot-change
  // clear never fired. The fork's Story.lastContentPathString (records the
  // container each step executes in; survives END and dry-outs) now detects
  // the change, so the stale tag clears even on single-line terminal knots.
  it("clears sticky tags on a single-line terminal knot (fixed via lastContentPathString)", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> opener

=== opener ===
# room: guard
First.
-> ending

=== ending ===
The end.
-> END
`);

    expect(loaded).toBe(true);

    const first = engine.continue();
    expect(first.text).toBe("First.");
    expect(first.tags.room).toEqual(["guard"]);

    // The single line of `ending` ends with -> END; the knot change is still
    // detected (via lastContentPathString), so opener's # room: does not leak.
    const last = engine.continue();
    expect(last.text).toBe("The end.");
    expect(last.tags.room).toBeUndefined();
  });

  it("clears sticky tags on a terminal knot with >=2 lines (the workaround)", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
-> opener

=== opener ===
# room: guard
First.
-> ending

=== ending ===
Penultimate.
The end.
-> END
`);

    expect(loaded).toBe(true);

    expect(engine.continue().text).toBe("First.");

    // The first line of a multi-line terminal knot still has a live pointer to
    // the next line, so the knot change IS detected and sticky tags clear.
    const penult = engine.continue();
    expect(penult.text).toBe("Penultimate.");
    expect(penult.tags.room).toBeUndefined();
  });
});

describe("InkEngine.peekDestinationSegment", () => {
  const PEEK_STORY = `
/*
CHARACTERS:
  sarah:
    description: A friendly guide.
*/

VAR mood = "calm"

-> waiting_room

=== waiting_room ===
You wait.
+ [Knock] -> office

=== office ===
~ mood = "tense"
# speaker: sarah
# max_exchanges: 0
# beat: Greet the player. The mood is $mood$.
...
-> hallway

=== hallway ===
A long hallway.
-> END

=== stat_gate ===
{ standing("sarah") >= 5:
    # speaker: sarah
    # beat: Warm greeting.
- else:
    # speaker: sarah
    # beat: Cold greeting.
}
...
-> hallway

=== async_room ===
~ media("a dark room")
Nothing else here.
-> END
`;

  function loadPeekStory(): InkEngine {
    const engine = new InkEngine();
    const ok = engine.loadFromSource(PEEK_STORY, ["sarah"]);
    if (!ok) throw new Error(`peek story failed to compile:\n${engine.getCompileErrors().join("\n")}`);
    engine.bindExternalFunction("standing", () => 0);
    engine.bindExternalFunction("willing", () => 0);
    engine.bindExternalFunction("familiar", () => 0);
    engine.bindExternalFunction("stat", () => 0);
    engine.registerAsyncHandler("media", async () => "");
    engine.bindAsyncHandlers();
    return engine;
  }

  it("collects the destination's beat with shadow-expanded VARs, without touching live state", () => {
    const engine = loadPeekStory();
    engine.continue(); // "You wait." — at the choice point

    const stateBefore = engine.getState();
    const peeked = engine.peekDestinationSegment({ dest: "office" }, {});

    expect(peeked).not.toBeNull();
    expect(peeked!.stoppedOn === "beat" || peeked!.stoppedOn === "pause").toBe(true);
    expect(peeked!.tags.speaker).toBe("sarah");
    // The shadow ran the destination's ~ mood = "tense" before the beat,
    // so $mood$ expanded to the POST-arrival value.
    expect(peeked!.tags.beat).toContain("The mood is tense");
    expect(peeked!.vars.mood).toBe("tense");
    expect(peeked!.arrivedPath?.split(".")[0]).toBe("office");

    // Live story is untouched: same state, same variables, still at choices.
    expect(engine.getState()).toBe(stateBefore);
    expect(engine.getStoryVariables().mood).toBe("calm");
    expect(engine.getChoices()).toHaveLength(1);
  });

  it("follows a CHOICE by execution and reports the real destination", () => {
    const engine = loadPeekStory();
    engine.continue();

    const stateBefore = engine.getState();
    const peeked = engine.peekDestinationSegment({ choiceIndex: 0 }, {});

    expect(peeked).not.toBeNull();
    expect(peeked!.tags.beat).toContain("The mood is tense");
    expect(peeked!.arrivedPath?.split(".")[0]).toBe("office");
    // Live story untouched — the choice was only taken in the shadow.
    expect(engine.getState()).toBe(stateBefore);
    expect(engine.getChoices()).toHaveLength(1);
  });

  it("returns null for an out-of-range choice index", () => {
    const engine = loadPeekStory();
    engine.continue();
    expect(engine.peekDestinationSegment({ choiceIndex: 5 }, {})).toBeNull();
  });

  it("evaluates stat-conditional destination logic through provided sync externals", () => {
    const engine = loadPeekStory();
    engine.continue();

    const warm = engine.peekDestinationSegment({ dest: "stat_gate" }, { standing: () => 10 });
    expect(warm!.tags.beat).toContain("Warm");

    const cold = engine.peekDestinationSegment({ dest: "stat_gate" }, { standing: () => 0 });
    expect(cold!.tags.beat).toContain("Cold");
  });

  it("stops with 'async' on a framework external and never resumes past it", () => {
    const engine = loadPeekStory();
    engine.continue();

    const peeked = engine.peekDestinationSegment({ dest: "async_room" }, {});
    expect(peeked).not.toBeNull();
    expect(peeked!.stoppedOn).toBe("async");
    // The line after the async call was never reached.
    expect(peeked!.text.join(" ")).not.toContain("Nothing else here");
  });

  it("returns null for an unknown destination", () => {
    const engine = loadPeekStory();
    engine.continue();
    expect(engine.peekDestinationSegment({ dest: "no_such_knot" }, {})).toBeNull();
  });
});

describe("isPassiveGateLooseEnd (compile-warning filter)", () => {
  const GATE_SOURCE = `
=== intro ===
Welcome.
-> wait_here

=== wait_here ===
# timer_style: digital
The countdown falls. # timer: 4 -> after

=== after ===
Done.
-> END
`;

  it("suppresses the compiler's loose-end warning for passive-gate scenes at load", () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(GATE_SOURCE)).toBe(true);
    const warnings = engine.getCompileWarnings().join("\n");
    expect(warnings).not.toMatch(/loose end/i);
  });

  it("keeps loose-end warnings for genuinely dangling scenes", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(`
=== intro ===
Welcome.
-> dangling

=== dangling ===
This scene has no timer, no choices, and no divert.
`);
    expect(loaded).toBe(true);
    const warnings = engine.getCompileWarnings().join("\n");
    expect(warnings).toMatch(/loose end/i);
  });

  it("matches only gate-form timers in the enclosing section", () => {
    const src = GATE_SOURCE.split("\n");
    // A loose-end warning pointing INTO the gate stitch is filtered...
    const gateLine = src.findIndex(l => l.includes("# timer: 4 ->")) + 1;
    expect(isPassiveGateLooseEnd(`WARNING: line ${gateLine}: Apparent loose end exists where the flow runs out.`, GATE_SOURCE)).toBe(true);
    // ...but the same warning pointing at a gate-free section is not.
    const introLine = src.findIndex(l => l.includes("Welcome.")) + 1;
    expect(isPassiveGateLooseEnd(`WARNING: line ${introLine}: Apparent loose end exists where the flow runs out.`, GATE_SOURCE)).toBe(false);
    // Non-loose-end warnings never match.
    expect(isPassiveGateLooseEnd(`WARNING: line ${gateLine}: something else entirely`, GATE_SOURCE)).toBe(false);
  });

  it("suppresses the loose-end warning for a # timer_idle: gated scene", () => {
    // The silence clock IS the scene's exit — same contract as the passive
    // gate (keyed scene hold + autonomous divert), same false positive.
    const engine = new InkEngine();
    expect(engine.loadFromSource(`
=== lounge ===
# speaker: host
# timer_idle: 4 -> moving_on
An authored line with no divert, no choices.

=== moving_on ===
Time to go.
-> END
`)).toBe(true);
    expect(engine.getCompileWarnings().join("\n")).not.toMatch(/loose end/i);
  });

  it("suppresses the loose-end warning for a named # timer: plus # timer_fail:", () => {
    // The named form + fail divert is also a pending autonomous exit
    // (timerStitchRepro finding 2 — the timer with a destination IS the divert).
    const engine = new InkEngine();
    expect(engine.loadFromSource(`
=== vault ===
# timer: bomb
# timer_duration: 10
# timer_fail: -> boom
The fuse hisses.

=== boom ===
Boom.
-> END
`)).toBe(true);
    expect(engine.getCompileWarnings().join("\n")).not.toMatch(/loose end/i);
  });

  it("keeps the loose-end warning when # timer_fail: has no # timer: to arm it", () => {
    // Settings tags alone never create a timer (the timerStitchRepro trap) —
    // the scene really is a dead end, so the compiler warning must survive.
    const engine = new InkEngine();
    expect(engine.loadFromSource(`
=== trap ===
# timer_duration: 3
# timer_fail: -> nowhere
An authored line.

=== nowhere ===
Unreached.
-> END
`)).toBe(true);
    expect(engine.getCompileWarnings().join("\n")).toMatch(/loose end/i);
  });
});

describe("namedPathsTraversed (per-segment flow traversal)", () => {
  // A logic-only routing stitch (tags + divert) is entered and left inside a
  // single Continue — no pointer sample ever rests there. The traversal
  // record is the only evidence the flow moved through it (the Transparency
  // Pane's pass-through flow log depends on this).
  const ROUTER_SOURCE = `
VAR took_router = false

-> intro

=== intro ===
Intro line.
-> waypoint.router

=== waypoint ===
= landing
Never shown.
-> END
= router
~ took_router = true
-> dest_room

=== dest_room ===
Arrived.
-> END
`;

  it("records a ridden-through logic-only stitch", () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(ROUTER_SOURCE)).toBe(true);
    const segments = [];
    while (engine.canContinue()) {
      segments.push(engine.continue());
    }
    const allTraversed = segments.flatMap((s) => s.namedPathsTraversed);
    expect(allTraversed).toContain("waypoint.router");
    // The sibling stitch the flow never touched must NOT appear.
    expect(allTraversed).not.toContain("waypoint.landing");
    expect(engine.getVariable("took_router")).toBe(true);
  });

  it("does not record locations only visited by the newline lookahead", () => {
    // Ink's Continue() steps ahead past a divert to check for glue, then
    // rolls the state back — those phantom visits must be rewound too, or
    // every stitch would appear "traversed" one segment early.
    const engine = new InkEngine();
    expect(engine.loadFromSource(`
-> briefing
=== briefing ===
= opening
First line.
-> closing
= closing
Second line.
-> END
`)).toBe(true);
    const first = engine.continue();
    expect(first.text).toBe("First line.");
    expect(first.namedPathsTraversed).toEqual(["briefing", "briefing.opening"]);
    const second = engine.continue();
    expect(second.text).toBe("Second line.");
    expect(second.namedPathsTraversed).toEqual(["briefing.closing"]);
  });
});

describe("InkEngine CRLF sources", () => {
  // Windows authors (Notepad, git core.autocrlf) save CRLF. The preprocessor's
  // block parsers split on "\n", so loadFromSource must normalize first or
  // every CHARACTERS entry keeps a trailing "\r" and the slot is dropped.
  const LF_SOURCE = `/*
CHARACTERS:
  guide:
    default: sarah
*/

Hello there.
-> END
`;

  it("parses a CRLF CHARACTERS block exactly like the LF original", () => {
    const lf = new InkEngine();
    expect(lf.loadFromSource(LF_SOURCE)).toBe(true);

    const crlf = new InkEngine();
    expect(crlf.loadFromSource(LF_SOURCE.replace(/\n/g, "\r\n"))).toBe(true);

    expect(crlf.getCharacterSlots().map((s) => [s.name, s.default])).toEqual([["guide", "sarah"]]);
    expect(crlf.getCharacterSlots()).toEqual(lf.getCharacterSlots());
    expect(crlf.continue().text).toBe("Hello there.");
  });
});
