import { describe, expect, it } from "vitest";
import {
  preprocessInk,
  usesExtensions,
  checkStringLiteralComments,
  mapCompiledLineToAuthor,
  parseCharacterSlots,
  characterSlotIssues,
} from "./inkPreprocessor";
import { InkEngine } from "./inkEngine";

describe("parseCharacterSlots — launcher casting keys", () => {
  const src = [
    "// header",
    "/*",
    "CHARACTERS:",
    "  warden:",
    "    description: The warden",
    "    default: briggs",
    "    cast: story",
    "    secret: true",
    "    pronouns: she/her",
    "  barkeep:",
    "    name: Old Tom",
    "    description: The bartender who knows everyone's secrets.",
    "    temperature: 0.6",
    "  inmate:",
    "    requires: transitions",
    "    min_stages: 3",
    "  extra:",
    "    min_stages: 1",
    "    colour: red",
    "*/",
    "=== start ===",
    "-> END",
  ].join("\n");

  it("parses cast / secret / pronouns and normalizes implied requirement levels", () => {
    const [warden, barkeep, inmate, extra] = parseCharacterSlots(src);
    expect(warden).toMatchObject({ cast: "story", secret: true, pronouns: "she/her" });
    expect(warden.requires).toBeUndefined();
    // name: is the generated character's display name; the slot id stays `name`.
    expect(barkeep).toMatchObject({
      name: "barkeep",
      displayName: "Old Tom",
      description: "The bartender who knows everyone's secrets.",
      temperature: 0.6,
    });
    expect(inmate.requires).toEqual(["outfit", "staged_outfit", "transitions"]);
    expect(inmate.minStages).toBe(3);
    expect(inmate.cast).toBeUndefined(); // absent = player (launcher default)
    expect(extra.requires).toEqual(["outfit"]); // one stage = just an outfit
  });

  it("reports ignored lines with author line numbers", () => {
    expect(characterSlotIssues(src)).toEqual([
      expect.objectContaining({ line: 19, slot: "extra", key: "colour", kind: "unknown-key" }),
    ]);
  });

  it("min_stages ≥ 2 implies a staged outfit", () => {
    const [slot] = parseCharacterSlots("/*\nCHARACTERS:\n  host:\n    min_stages: 3\n*/\n");
    expect(slot.requires).toEqual(["outfit", "staged_outfit"]);
  });

  it("the new keys do not change compilation", () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource(src)).toBe(true);
  });
});

describe("preprocessInk — STORY_STAT", () => {
  it("is a no-op when no STORY_STAT is declared", () => {
    const src = `
=== start ===
Hello world.
-> END
`;
    const result = preprocessInk(src);
    expect(result.storyStats).toEqual([]);
    expect(result.source).not.toContain("_story_stat_");
    expect(result.source).not.toContain("story_stat_set");
  });

  it("strips STORY_STAT declarations and emits mirror VARs + EXTERNALs", () => {
    const src = `
STORY_STAT times_completed = 0
STORY_STAT gems = 0

=== start ===
Hello.
-> END
`;
    const result = preprocessInk(src);
    expect(result.storyStats).toEqual(["times_completed", "gems"]);
    expect(result.source).toContain("VAR _story_stat_times_completed = 0");
    expect(result.source).toContain("VAR _story_stat_gems = 0");
    expect(result.source).toContain("EXTERNAL story_stat_set(name, value)");
    expect(result.source).toContain("EXTERNAL story_stat_increment(name, by)");
    expect(result.source).toContain("EXTERNAL story_stat_unlock(name)");
    expect(result.source).toContain("EXTERNAL story_stat_has(name)");
    expect(result.source).not.toMatch(/^STORY_STAT\s+times_completed/m);
  });

  it("rewrites bare property access to mirror VAR", () => {
    const src = `
STORY_STAT times_completed = 0

=== start ===
{ STORY_STAT.times_completed > 0:
    Welcome back.
}
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("{ _story_stat_times_completed > 0:");
    expect(result.source).not.toContain("STORY_STAT.times_completed");
  });

  it("rewrites .increment to a mirror update plus an external call", () => {
    const src = `
STORY_STAT times_completed = 0

=== victory ===
~ STORY_STAT.increment("times_completed")
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain(
      "~ _story_stat_times_completed = _story_stat_times_completed + 1"
    );
    expect(result.source).toContain(
      `~ story_stat_increment("times_completed", 1)`
    );
  });

  it("rewrites .add with the expression both in the mirror update and the external", () => {
    const src = `
STORY_STAT gems = 0

=== pickup ===
~ STORY_STAT.add("gems", 5)
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("~ _story_stat_gems = _story_stat_gems + (5)");
    expect(result.source).toContain(`~ story_stat_increment("gems", 5)`);
  });

  it(".add with a bare variable does not wrap it in parens (Ink would read a list literal)", () => {
    const src = `
STORY_STAT tab = 0
STORY_STAT bonus = 0
VAR price = 5

=== buy ===
~ STORY_STAT.add("tab", price)
~ STORY_STAT.add("tab", STORY_STAT.bonus)
~ STORY_STAT.add("tab", price * 2)
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("~ _story_stat_tab = _story_stat_tab + price\n");
    expect(result.source).toContain("~ _story_stat_tab = _story_stat_tab + _story_stat_bonus\n");
    expect(result.source).toContain("~ _story_stat_tab = _story_stat_tab + (price * 2)\n");
    const engine = new InkEngine();
    expect(engine.loadFromSource(src), engine.getCompileErrors().join("\n")).toBe(true);
  });

  it("rewrites .set to absolute assignment + external", () => {
    const src = `
STORY_STAT gems = 0

=== reset ===
~ STORY_STAT.set("gems", 0)
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("~ _story_stat_gems = 0");
    expect(result.source).toContain(`~ story_stat_set("gems", _story_stat_gems)`);
  });

  it("rewrites .unlock and .has to direct external calls", () => {
    const src = `
STORY_STAT times_completed = 0

=== finale ===
~ STORY_STAT.unlock("first_victory")
{ STORY_STAT.has("museum_regular"): hi }
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain(`~ story_stat_unlock("first_victory")`);
    expect(result.source).toContain(`{ story_stat_has("museum_regular"): hi }`);
  });

  it("rewrites .get to the mirror VAR", () => {
    const src = `
STORY_STAT gems = 0

=== check ===
~ temp x = STORY_STAT.get("gems")
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("~ temp x = _story_stat_gems");
  });

  it("rewrites $STORY_STAT.x$ tag expansions to $_story_stat_x$", () => {
    const src = `
STORY_STAT times_completed = 0

=== start ===
# beat: Run number $STORY_STAT.times_completed$.
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("# beat: Run number $_story_stat_times_completed$.");
  });

  it("warns about references to undeclared stats", () => {
    const src = `
STORY_STAT gems = 0

=== bad ===
~ STORY_STAT.increment("undeclared_stat")
-> END
`;
    const result = preprocessInk(src);
    const w = result.warnings.join("\n");
    expect(w).toContain("undeclared_stat");
  });

  it("ignores STORY_STAT mentions inside // comments (no warning, no rewrite)", () => {
    const src = `
STORY_STAT gems = 0

// Doc note: $STORY_STAT.x$ works in beats and {STORY_STAT.x} in prose.
=== start ===
// STORY_STAT.increment("phantom") — commented-out example code
~ STORY_STAT.increment("gems") // trailing comment mentioning STORY_STAT.y
Gems: {STORY_STAT.gems}.
-> END
`;
    const result = preprocessInk(src);
    const w = result.warnings.join("\n");
    // Comment mentions produce no undeclared warnings...
    expect(w).not.toContain('"x"');
    expect(w).not.toContain('"y"');
    expect(w).not.toContain("phantom");
    // ...and the comment text survives verbatim (not rewritten).
    expect(result.source).toContain("$STORY_STAT.x$ works in beats and {STORY_STAT.x} in prose");
    expect(result.source).toContain('STORY_STAT.increment("phantom")');
    // Real code on the same lines still rewrites.
    expect(result.source).toContain("Gems: {_story_stat_gems}.");
  });

  it("usesExtensions detects STORY_STAT", () => {
    expect(usesExtensions("STORY_STAT foo = 0\n=== start ===\n-> END")).toBe(true);
    expect(usesExtensions("=== start ===\nHello.\n-> END")).toBe(false);
  });
});

describe("preprocessInk — string STORY_STATs (Agentic Ink 1.4)", () => {
  it("classifies quoted defaults as text and numeric defaults as number", () => {
    const src = `
STORY_STAT greatest_fear = ""
STORY_STAT motto = "carpe diem" // trailing comment allowed
STORY_STAT runs = 0

=== start ===
Hello.
-> END
`;
    const result = preprocessInk(src);
    expect(result.storyStats).toEqual(["greatest_fear", "motto", "runs"]);
    expect(result.storyStatKinds).toEqual({
      greatest_fear: "text",
      motto: "text",
      runs: "number",
    });
    expect(result.source).toContain('VAR _story_stat_greatest_fear = ""');
    expect(result.source).toContain('VAR _story_stat_motto = "carpe diem"');
    expect(result.warnings.join("\n")).not.toContain("malformed");
  });

  it("warns on a malformed string default but still emits it", () => {
    const src = `
STORY_STAT broken = "unterminated

=== start ===
Hello.
-> END
`;
    const result = preprocessInk(src);
    expect(result.storyStatKinds.broken).toBe("text");
    expect(result.warnings.join("\n")).toContain("malformed string default");
  });

  it(".set with a string literal keeps the type-agnostic 2-line rewrite", () => {
    const src = `
STORY_STAT greatest_fear = ""

=== capture ===
~ STORY_STAT.set("greatest_fear", "spiders")
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain('~ _story_stat_greatest_fear = "spiders"');
    expect(result.source).toContain(
      '~ story_stat_set("greatest_fear", _story_stat_greatest_fear)'
    );
  });

  it("warns on .increment/.add of a text stat and never concatenates the mirror", () => {
    const src = `
STORY_STAT greatest_fear = ""

=== bad ===
~ STORY_STAT.increment("greatest_fear")
~ STORY_STAT.add("greatest_fear", 2)
-> END
`;
    const result = preprocessInk(src);
    const w = result.warnings.join("\n");
    expect(w).toContain('STORY_STAT.increment("greatest_fear")');
    expect(w).toContain('STORY_STAT.add("greatest_fear")');
    // Identity assignment keeps the 2-line shape without string-concatenating.
    expect(result.source).toContain(
      "~ _story_stat_greatest_fear = _story_stat_greatest_fear\n"
    );
    expect(result.source).not.toContain("_story_stat_greatest_fear + 1");
    expect(result.source).not.toContain("_story_stat_greatest_fear + (2)");
  });

  it("expands $STORY_STAT.x$ in tags and {STORY_STAT.x} in prose for text stats", () => {
    const src = `
STORY_STAT greatest_fear = ""

=== start ===
# beat: The visitor fears $STORY_STAT.greatest_fear$.
You fear {STORY_STAT.greatest_fear}.
-> END
`;
    const result = preprocessInk(src);
    expect(result.source).toContain("# beat: The visitor fears $_story_stat_greatest_fear$.");
    expect(result.source).toContain("You fear {_story_stat_greatest_fear}.");
  });
});

describe("preprocessInk — framework externals", () => {
  const countMatches = (s: string, re: RegExp) => (s.match(re) ?? []).length;

  it("auto-injects framework EXTERNAL declarations for stories that use them", () => {
    const src = `
=== start ===
~ media("start.jpg")
Hi.
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors).toEqual([]);
    expect(result.source).toContain("EXTERNAL media(source)");
    expect(result.source).toContain("EXTERNAL timer_cancel()");
    expect(result.source).toContain("EXTERNAL qte_prompt(action, duration, fail)");
  });

  it("tolerantly dedups a manual framework EXTERNAL with identical arity (warn, not error)", () => {
    const src = `
EXTERNAL media(source)

=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((w) => w.includes("media") && w.includes("unnecessary"))).toBe(true);
    // The author's declaration stands; no duplicate is injected.
    expect(countMatches(result.source, /EXTERNAL media\(/g)).toBe(1);
  });

  it("warns once per redundant declaration", () => {
    const src = `
EXTERNAL media(source)
EXTERNAL timer_stop()

=== start ===
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((w) => w.includes("unnecessary")).length).toBe(2);
  });

  it("hard-errors when a manual framework EXTERNAL has the wrong arity", () => {
    const src = `
EXTERNAL media(source, extra)

=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("media(source)");
    expect(result.errors[0]).toContain("2 arguments");
  });

  it("errors when a story declares a reserved FUTURE external", () => {
    const src = `
EXTERNAL audio_music(file, fade, loop)

=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("audio_music");
    expect(result.errors[0].toLowerCase()).toContain("reserved for a future version");
  });

  it("errors on the reserved game_* EXTERNAL prefix", () => {
    const src = `
EXTERNAL game_roll(sides)

=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("game_roll");
    expect(result.errors[0]).toContain('"game_*"');
  });

  it("errors clearly on the reserved, unsupported PERSIST keyword", () => {
    const src = `
PERSIST VAR met_sarah = false

=== start ===
Plain line.
-> END
`;
    expect(usesExtensions(src)).toBe(true); // PERSIST routes through the preprocessor
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("PERSIST is not supported");
    expect(result.errors[0]).toContain("character stats");
    expect(result.errors[0]).toContain("STORY_STAT");
    expect(result.errors[0]).toContain("story-owned character");
  });

  it('errors on the `CHARACTER x = "..."` declaration form', () => {
    // Not Ink syntax and not preprocessor syntax — it used to fall through to
    // the compiler as prose (printing verbatim at story start) while leaving
    // the name unbound, so `# speaker: esmeralda` silently resolved to the
    // prop character and memory compaction read the character's own lines as
    // a third party.
    const src = `
CHARACTER esmeralda = "Esmeralda"

=== start ===
Plain line.
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain("is not supported");
    expect(result.errors[0]).toContain("CHARACTERS:");
    expect(result.errors[0]).toContain("esmeralda");
  });

  it("does not flag the CHARACTERS: block header or prose as a CHARACTER declaration", () => {
    const src = `
/*
CHARACTERS:
  mystic:
    description: A fortune teller.
    default: esmeralda
*/

=== start ===
CHARACTER studies are a fine major = so they say.
-> END
`;
    const result = preprocessInk(src);
    expect(result.errors.length).toBe(0);
    expect(result.characterSlots.map((s) => s.name)).toEqual(["mystic"]);
  });

  it("does not infer reserved game-primitive identifiers as characters", () => {
    const src = `
=== start ===
{ dice.stat("luck") > 2: Lucky! }
{ sarah.standing > 10: Friendly. }
-> END
`;
    const result = preprocessInk(src);
    expect(result.characters).toContain("sarah");
    expect(result.characters).not.toContain("dice");
  });


  it("usesExtensions detects framework function usage", () => {
    expect(usesExtensions(`=== s ===\n~ media("x.jpg")\n-> END`)).toBe(true);
    expect(usesExtensions(`=== s ===\n~ qte_prompt("U", 3, "f")\n-> END`)).toBe(true);
    expect(usesExtensions("=== s ===\nPlain.\n-> END")).toBe(false);
  });
});

describe("preprocessInk — STYLES block", () => {
  const withStyles = `/*
STYLES:
  ghost:
    color: 88ccff      # eerie blue
    italic: true
    float: true
  banner:
    size: xl
    bold: true
*/

=== start ===
A @ghost@chill@@ in the air. !!LOUD!! and [[KeyTerm]].
-> END
`;

  it("is a no-op when no STYLES block is declared", () => {
    const result = preprocessInk("=== start ===\nPlain.\n-> END");
    expect(result.textStyles).toEqual({});
  });

  it("parses declared custom styles with coerced types", () => {
    const result = preprocessInk(withStyles);
    expect(result.textStyles.ghost).toMatchObject({
      color: "88ccff",
      italic: true,
      float: true,
    });
    expect(result.textStyles.banner).toMatchObject({ size: "xl", bold: true });
  });

  it("strips the STYLES block so Ink never sees it", () => {
    const result = preprocessInk(withStyles);
    expect(result.source).not.toContain("STYLES:");
    expect(result.source).not.toContain("ghost:");
    // The inline @…@/!!/[[ markup in body prose is left untouched for the
    // display layer — it must survive to the compiled story as literal text.
    expect(result.source).toContain("@ghost@chill@@");
    expect(result.source).toContain("!!LOUD!!");
  });

  it("usesExtensions detects a STYLES block", () => {
    expect(usesExtensions(withStyles)).toBe(true);
  });
});

describe("preprocessInk — framework result variables", () => {
  const mediaStory = `
=== start ===
# media: a rainy alley
You see it.
-> END
`;

  it("auto-declares last_media_* and playlist vars when the story uses media", () => {
    const result = preprocessInk(mediaStory);
    expect(result.source).toContain('VAR last_media_description = ""');
    expect(result.source).toContain('VAR last_media_filename = ""');
    expect(result.source).toContain('VAR last_media_source = "none"');
    expect(result.source).toContain("VAR last_media_confidence = 0");
    expect(result.source).toContain("VAR last_media_was_generated = false");
    expect(result.source).toContain("VAR media_playlist_index = 0");
    expect(result.source).toContain("VAR media_playlist_count = 0");
  });

  it("skips injection for result vars the author already declared (no duplicate)", () => {
    const src = `
VAR last_media_description = ""
=== start ===
# media: a rainy alley
-> END
`;
    const result = preprocessInk(src);
    const count = (result.source.match(/VAR last_media_description\b/g) ?? []).length;
    expect(count).toBe(1);
    // Others the author didn't declare are still injected.
    expect(result.source).toContain('VAR last_media_filename = ""');
  });

  it("injects media_next/media_prev externals", () => {
    const result = preprocessInk(mediaStory);
    expect(result.source).toContain("EXTERNAL media_next()");
    expect(result.source).toContain("EXTERNAL media_prev()");
  });

  it("usesExtensions detects the # media: tag (not just the ~ media() function)", () => {
    expect(usesExtensions(mediaStory)).toBe(true);
    expect(usesExtensions("# media_from: workout/\n# media: any")).toBe(true);
  });

  it("leaves plain stories untouched via the usesExtensions gate", () => {
    // preprocessInk itself always injects; the engine only calls it when
    // usesExtensions is true, so a plain story is never preprocessed.
    const plain = `
=== start ===
Hello.
-> END
`;
    expect(usesExtensions(plain)).toBe(false);
  });
});

describe("preprocessInk — scoring-only stories (P2C.4)", () => {
  it("usesExtensions detects # llm_scoring: so total_score gets injected", () => {
    const src = `
=== market ===
Talk to the vendor. # type: conversation # llm_scoring: true # score_hints: haggling
-> END
`;
    expect(usesExtensions(src)).toBe(true);
    const result = preprocessInk(src);
    expect(result.source).toContain("VAR total_score = 0");
    expect(result.source).toContain("VAR last_score_change = 0");
  });
});

describe("preprocessInk — injection placement (P2C.3)", () => {
  it("injects after the FIRST contiguous EXTERNAL block, not a later one", () => {
    const src = `EXTERNAL my_fn(x)

=== start ===
~ media("x.jpg")
-> middle

=== middle ===
EXTERNAL my_late_fn(y)
Some text.
-> END
`;
    const result = preprocessInk(src);
    const lines = result.source.split("\n");
    const firstResultVar = lines.findIndex((l) => l.includes("VAR last_media_path"));
    const lateExternal = lines.findIndex((l) => l.includes("EXTERNAL my_late_fn"));
    expect(firstResultVar).toBeGreaterThan(-1);
    expect(lateExternal).toBeGreaterThan(-1);
    // Result VARs must land near the top (after the first block), never after
    // the mid-story EXTERNAL.
    expect(firstResultVar).toBeLessThan(lateExternal);
  });
});

describe("compile-error line mapping (P2C.2)", () => {
  it("preserves author line count through block extraction (blank, not delete)", () => {
    const src = `/*
CHARACTERS:
  vendor:
    description: a vendor
*/
=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    // Total lines = author lines + exactly the injected regions' lines.
    const injected = result.injectedRegions.reduce((n, r) => n + r.count, 0);
    expect(result.source.split("\n").length).toBe(src.split("\n").length + injected);
  });

  it("maps compiled line numbers back to author lines", () => {
    const src = `=== start ===
~ media("x.jpg")
-> END
`;
    const result = preprocessInk(src);
    const compiledLines = result.source.split("\n");
    // Find where the author's first line ended up in the compiled source.
    const compiledIndex = compiledLines.findIndex((l) => l.startsWith("=== start ==="));
    expect(compiledIndex).toBeGreaterThan(0); // injections shifted it down
    const mapped = mapCompiledLineToAuthor(compiledIndex + 1, result.injectedRegions);
    expect(mapped).toBe(1);
  });

  it("flags lines inside injected blocks as unmappable", () => {
    const result = preprocessInk(`=== start ===\n~ media("x.jpg")\n-> END\n`);
    const compiledLines = result.source.split("\n");
    const injectedIndex = compiledLines.findIndex((l) =>
      l.includes("EXTERNAL media(source)")
    );
    expect(injectedIndex).toBeGreaterThan(-1);
    expect(mapCompiledLineToAuthor(injectedIndex + 1, result.injectedRegions)).toBeNull();
  });
});

describe("checkStringLiteralComments — `//` inside a string literal", () => {
  it("flags a scheme in _llm_url and names the fix", () => {
    const errors = checkStringLiteralComments(
      `VAR _llm_url = "https://huggingface.co/org/repo/resolve/main/model.gguf"\n`
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("line 1");
    expect(errors[0]).toContain("Remove the scheme");
    // The suggested replacement is the bare host+path, ready to paste.
    expect(errors[0]).toContain(
      `VAR _llm_url = "huggingface.co/org/repo/resolve/main/model.gguf"`
    );
  });

  it("accepts the bare host+path form", () => {
    expect(
      checkStringLiteralComments(
        `VAR _llm_url = "huggingface.co/org/repo/resolve/main/model.gguf"\n`
      )
    ).toEqual([]);
  });

  it("allows a trailing // comment after a closed string", () => {
    expect(
      checkStringLiteralComments(`VAR _title = "My Story" // the title\n`)
    ).toEqual([]);
  });

  it("ignores // inside a block comment", () => {
    expect(
      checkStringLiteralComments(
        `/*\nSee "https://example.com/docs" for details.\n*/\nVAR _title = "X"\n`
      )
    ).toEqual([]);
  });

  it("ignores a URL in a // line comment", () => {
    expect(
      checkStringLiteralComments(`// grab it from https://example.com/model.gguf\n`)
    ).toEqual([]);
  });

  it("reports the author's line number in a multi-line file", () => {
    const errors = checkStringLiteralComments(
      `VAR _title = "X"\n\nVAR _llm_url = "https://example.com/m.gguf"\n`
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("line 3");
  });

  it("replaces the opaque inkjs close-quote error at load time", () => {
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(
      `VAR _title = "Repro"\nVAR _llm_url = "https://huggingface.co/o/r/resolve/main/m.gguf"\n\n-> start\n=== start ===\nHello.\n-> END\n`
    );
    expect(loaded).toBe(false);
    const errors = engine.getCompileErrors();
    expect(errors.join("\n")).toContain("Remove the scheme");
    expect(errors.join("\n")).not.toContain("Expected close quote");
  });
});

describe("names and pronouns in story text (1.14)", () => {
  const cast = `/*\nCHARACTERS:\n  vendor:\n    description: A vendor.\n    pronouns: he/him\n*/\n`;

  function load(body: string) {
    const engine = new InkEngine();
    const ok = engine.loadFromSource(cast + body);
    return { engine, ok, errors: engine.getCompileErrors().join("\n") };
  }

  it("rewrites only printable keys, leaves comments alone, keeps line count", () => {
    const src = cast + "{vendor.She} left. // {vendor.her} stays in the comment\n-> END\n";
    const out = preprocessInk(src);
    expect(out.errors).toEqual([]);
    expect(out.source).toContain('{_agentic_slot_word("vendor", "She")} left.');
    expect(out.source).toContain("// {vendor.her} stays in the comment");
    expect(out.source).toContain("EXTERNAL _agentic_slot_word(owner, key)");
  });

  it("injects nothing for a story that never uses the form", () => {
    const out = preprocessInk(cast + "Hello.\n-> END\n");
    expect(out.source).not.toContain("_agentic_slot_word");
  });

  it("an unknown key is a hard error with a suggestion", () => {
    const { ok, errors } = load("{vendor.shee} left.\n-> END\n");
    expect(ok).toBe(false);
    expect(errors).toContain("line 7: {vendor.shee}");
    expect(errors).toContain("Did you mean {vendor.she}?");
  });

  it("the stat dot form is not a slot-word error", () => {
    const { ok, errors } = load("{vendor.standing}\n-> END\n");
    expect(errors).not.toContain("not a name or pronoun key");
    expect(ok).toBe(true);
  });

  it("{player.first_name} points at {_player_name}", () => {
    const { ok, errors } = load("{player.first_name}\n-> END\n");
    expect(ok).toBe(false);
    expect(errors).toContain("{_player_name}");
  });

  it("a slot named player is an error", () => {
    const engine = new InkEngine();
    const ok = engine.loadFromSource(
      `/*\nCHARACTERS:\n  player:\n    description: Me.\n*/\nHi.\n-> END\n`
    );
    expect(ok).toBe(false);
    expect(engine.getCompileErrors().join("\n")).toContain(`a slot can't be named "player"`);
  });

  it("the internal function can't be declared or shadowed", () => {
    expect(load("EXTERNAL _agentic_slot_word(a, b)\n-> END\n").errors).toContain("internal to Agentic Story");
    expect(load("-> END\n=== function _agentic_slot_word(a, b) ===\n~ return a\n").errors).toContain(
      "built-in Agentic Story"
    );
  });

  it("{player.she} alone turns preprocessing on", () => {
    const engine = new InkEngine();
    expect(engine.loadFromSource("VAR _player_pronouns = \"he/him\"\n{player.She} waits.\n-> END\n")).toBe(true);
    expect(engine.continue().text).toContain("He waits.");
  });
});
