import { describe, expect, it } from "vitest";
import { lintInkSource, type LintFinding } from "./inkLint";

const rules = (findings: LintFinding[]) => findings.map((f) => f.rule);

describe("lintInkSource — tag rules", () => {
  it("accepts a clean story", () => {
    const src = [
      "VAR _agentic_ink_schema = \"2.0\"",
      "VAR mood = \"wary\"",
      "=== scene_one ===",
      "# speaker: sarah",
      "# max_exchanges: 0",
      "# timer: scene_timer",
      "# timer_duration: 20",
      "# timer_warning: 5",
      "# media: rainy street corner",
      "# beat: Greet the player.",
      "...",
      "-> DONE",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("accepts $var$ in the timing tags (1.11) and still checks a timer_idle target", () => {
    const src = [
      "VAR bpm = 18",
      "VAR secs = 30",
      "=== s ===",
      "# metronome_bpm: $bpm$",
      "# metronome_beats: $secs$",
      "# metronome_duration: $secs$",
      "# timer: $secs$ -> s",
      "# timer_duration: $secs$",
      "# timer_idle: $secs$ -> s",
      "Go.",
      "-> DONE",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
    expect(rules(lintInkSource("# timer_idle: $secs$ -> 9bad"))).toEqual(["bad-timer-idle-value"]);
  });

  it("flags unknown tags with a nearest-known hint", () => {
    const findings = lintInkSource("# speeker: sarah");
    expect(rules(findings)).toEqual(["unknown-tag"]);
    expect(findings[0].message).toContain("speaker");
    expect(findings[0].line).toBe(1);
  });

  it("flags reserved tags as recognized-but-not-built", () => {
    // wheel_topics moved reserved→implemented in 1.2; music stays reserved.
    const findings = lintInkSource("# scene: The Yard\n# music: main_theme");
    expect(rules(findings)).toEqual(["reserved-tag", "reserved-tag"]);
    expect(findings[1].line).toBe(2);
  });

  it("flags bad and reserved enum values, case-insensitively", () => {
    expect(rules(lintInkSource("# timer_style: bar"))).toEqual([]);
    expect(rules(lintInkSource("# timer_style: BAR"))).toEqual([]);
    expect(rules(lintInkSource("# timer_style: fancy"))).toEqual(["bad-enum-value"]);
    expect(rules(lintInkSource("# timer_urgency: accelerate"))).toEqual(["reserved-enum-value"]);
    expect(rules(lintInkSource("# timer_position: middle"))).toEqual(["bad-enum-value"]);
  });

  it("rejects duration suffixes as errors (frozen grammar: seconds, no units)", () => {
    const findings = lintInkSource("# timer: t\n# timer_duration: 10s");
    expect(rules(findings)).toEqual(["duration-suffix"]);
    expect(findings[0].severity).toBe("error");
    expect(rules(lintInkSource("# timer_warning: 500ms"))).toEqual(["duration-suffix"]);
  });

  it("accepts numeric seconds and named presets, rejects garbage", () => {
    expect(lintInkSource("# timer: t\n# timer_duration: 12.5")).toEqual([]);
    expect(lintInkSource("# timer: t\n# timer_duration: very_short")).toEqual([]);
    const findings = lintInkSource("# timer: t\n# timer_duration: soonish");
    expect(rules(findings)).toEqual(["bad-number"]);
    expect(findings[0].severity).toBe("error");
  });

  it("checks booleans and flags", () => {
    expect(lintInkSource("# no_memory: true")).toEqual([]);
    expect(lintInkSource("# no_memory")).toEqual([]); // bare flag ≡ true
    expect(rules(lintInkSource("# no_memory: yes"))).toEqual(["bad-boolean"]);
    expect(lintInkSource("# timer_stop")).toEqual([]);
    expect(rules(lintInkSource("# timer_stop: now"))).toEqual(["bad-boolean"]);
  });

  it("checks diverts", () => {
    expect(lintInkSource("# timer: t\n# timer_fail: -> caught")).toEqual([]);
    // Underscores and digits are legal identifier characters in targets —
    // stitch names like ed0_12 must lint clean (2026-07-13 report).
    expect(lintInkSource("# timer: t\n# timer_fail: -> ed0_12")).toEqual([]);
    expect(lintInkSource("# timer: t\n# timer_fail: -> knot.stitch_01")).toEqual([]);
    expect(rules(lintInkSource("# timer: t\n# timer_fail: caught"))).toEqual(["bad-divert"]);
  });

  it("warns on timer settings tags in a knot that never creates a timer", () => {
    const orphaned = [
      "=== scene ===",
      "# timer_duration: 3",
      "# timer_fail: -> ed0_12",
      "Line.",
      "-> DONE",
    ].join("\n");
    const findings = lintInkSource(orphaned);
    expect(rules(findings)).toEqual([
      "timer-settings-without-timer",
      "timer-settings-without-timer",
    ]);
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].line).toBe(2);

    // A # timer: anywhere in the same knot (any stitch) legitimizes them.
    const withTimer = [
      "=== scene ===",
      "# timer_duration: 3",
      "# timer_fail: -> later",
      "# timer: scene_timer",
      "Line.",
      "-> DONE",
    ].join("\n");
    expect(lintInkSource(withTimer)).toEqual([]);

    // A timer in a DIFFERENT knot does not.
    const otherKnot = [
      "=== a ===",
      "# timer_fail: -> b",
      "-> DONE",
      "=== b ===",
      "# timer: t",
      "-> DONE",
    ].join("\n");
    expect(rules(lintInkSource(otherKnot))).toEqual(["timer-settings-without-timer"]);
  });

  it("flags only drive-letter paths in # media_from: (grammar: story | story-relative | slot)", () => {
    expect(lintInkSource("# media_from: story")).toEqual([]);
    expect(lintInkSource("# media_from: sarah")).toEqual([]);
    expect(lintInkSource("# media_from: workout/close_ups")).toEqual([]);
    // Leading "/" and trailing "/" are in-grammar: story-relative subfolders.
    expect(lintInkSource("# media_from: /forest")).toEqual([]);
    expect(lintInkSource("# media_from: forest/")).toEqual([]);
    expect(rules(lintInkSource("# media_from: C:\\photos"))).toEqual(["bad-path"]);
    expect(rules(lintInkSource("# media_from: D:/photos"))).toEqual(["bad-path"]);
  });

  it("warns on # media: with an .svg filename (unsupported format)", () => {
    const findings = lintInkSource("# media: logo.svg");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("unsupported-media-format");
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].message).toContain(".svg is not a supported media format");
    expect(rules(lintInkSource("# media: art/LOGO.SVG"))).toEqual(["unsupported-media-format"]);
  });

  it("warns on # media: with TIFF/HEIC/JXL/mkv files (not shown on every OS)", () => {
    for (const file of ["scan.tiff", "scan.TIF", "phone/IMG_0001.HEIC", "art.jxl", "clip.mkv", "clip.avi"]) {
      expect(rules(lintInkSource(`# media: ${file}`)), file).toEqual(["unsupported-media-format"]);
    }
    expect(lintInkSource("# media: scan.tiff")[0].message).toContain("Can't decode");
    // Supported files (AVIF included), semantic prose, and $var$ values stay clean.
    expect(lintInkSource("# media: photo.avif")).toEqual([]);
    expect(lintInkSource("# media: photo.png")).toEqual([]);
    expect(lintInkSource("# media: clips/intro.mp4")).toEqual([]);
    expect(lintInkSource("# media: a rainy street at night")).toEqual([]);
    expect(lintInkSource("# media: $current_scene$")).toEqual([]);
  });

  it("warns on # media_effect: unknown names or unreadable strengths, accepts lists", () => {
    expect(lintInkSource("# media_effect: sepia")).toEqual([]);
    expect(lintInkSource("# media_effect: grayscale blur(1px)")).toEqual([]);
    expect(lintInkSource("# media_effect: sepia(0.5), contrast(120%)")).toEqual([]);
    expect(lintInkSource("# media_effect: $look$")).toEqual([]);
    const unknown = lintInkSource("# media_effect: grayscale vignette");
    expect(rules(unknown)).toEqual(["bad-media-effect"]);
    expect(unknown[0].severity).toBe("warning");
    expect(unknown[0].message).toContain('"vignette" ignored');
    expect(rules(lintInkSource("# media_effect: blur(soft)"))).toEqual(["bad-media-effect"]);
    expect(rules(lintInkSource("# media_effect: sepia(3px)"))).toEqual(["bad-media-effect"]);
  });

  it("warns when ~ media_video() is given an image file or a non-video # media_type:", () => {
    expect(lintInkSource('~ media_video("a short looping clip")')).toEqual([]);
    expect(lintInkSource('~ media_video("clip.mp4")')).toEqual([]);
    expect(lintInkSource("~ media_video(clip_query)")).toEqual([]);
    expect(lintInkSource('# media_type: video\n# media_loop: 3\n~ media_video("clip")')).toEqual([]);
    const image = lintInkSource('~ media_video("animation.gif")');
    expect(rules(image)).toEqual(["media-video-not-video"]);
    expect(image[0].severity).toBe("warning");
    expect(image[0].message).toContain('~ media("animation.gif")');
    expect(rules(lintInkSource('# media_type: photo\n# media_loop: 3\n~ media_video("clip")'))).toEqual([
      "media-video-not-video",
    ]);
    // A tag further up, past prose, belongs to an earlier fire — not flagged here.
    expect(lintInkSource('# media_type: photo\nSome prose.\n~ media_video("clip")')).toEqual([]);
  });

  it("warns when ~ pacing_pause() is given what reads as milliseconds", () => {
    expect(lintInkSource("~ pacing_pause(2)")).toEqual([]);
    expect(lintInkSource("~ pacing_pause(1.5)")).toEqual([]);
    expect(lintInkSource("~ pacing_pause(60)")).toEqual([]);
    expect(lintInkSource("~ pacing_pause(pause_len)")).toEqual([]);
    const ms = lintInkSource("~ pacing_pause(2000)");
    expect(rules(ms)).toEqual(["pause-looks-like-ms"]);
    expect(ms[0].severity).toBe("warning");
    expect(ms[0].message).toContain("pacing_pause(2)");
  });

  it("accepts full delta grammar on # stat: but not on # outfit_series:", () => {
    expect(lintInkSource("# stat: guard, tiredness, +2d6")).toEqual([]);
    expect(lintInkSource("# stat: guard, drunkenness, +ran(55,70)")).toEqual([]);
    expect(lintInkSource("# outfit_series: +1")).toEqual([]);
    expect(rules(lintInkSource("# outfit_series: +2d6"))).toEqual(["delta-expr-reserved"]);
  });

  it("skips value checks when the value contains $var$ expansion", () => {
    expect(lintInkSource("# timer: t\n# timer_duration: $pace$")).toEqual([]);
    // ...but the key itself is still checked.
    expect(rules(lintInkSource("# timer_durashun: $pace$"))).toEqual(["unknown-tag"]);
  });

  it("knows dynamic per-slot tag families", () => {
    const src = [
      "# beat_guard: React to the noise.",
      "# direction_prisoner_a: Stay nervous.",
      "# interjection_topics_sarah: rain, money",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("handles multiple tags on one content line", () => {
    const findings = lintInkSource('She waits. # speaker: sarah # timer_duration: 10s');
    expect(rules(findings)).toEqual(["duration-suffix"]);
  });

  it("ignores comments, block comments, and escaped hashes", () => {
    const src = [
      "// # timer_duration: 10s — commented out",
      "/* # bogus_tag: x",
      "   # timer_duration: 99s */",
      "The sign reads \\#1 Best Diner.",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("ignores STYLES/CHARACTERS block contents (inside block comments)", () => {
    const src = [
      "/*",
      "STYLES:",
      "  shout: #ff0000 bold",
      "*/",
      "/*",
      "CHARACTERS:",
      "  guard: A tired prison guard",
      "*/",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });
});

describe("lintInkSource — reserved namespaces", () => {
  it("warns on reserved VAR prefixes but exempts sanctioned names", () => {
    expect(lintInkSource('VAR _agentic_ink_schema = "2.0"')).toEqual([]);
    expect(lintInkSource('VAR last_media_path = ""')).toEqual([]); // framework var redeclaration is supported
    expect(rules(lintInkSource('VAR last_choice = ""'))).toEqual(["reserved-var-prefix"]);
    expect(rules(lintInkSource("VAR qte_custom = 0"))).toEqual(["reserved-var-prefix"]);
  });

  it("warns on reserved identifiers, case-insensitively", () => {
    expect(rules(lintInkSource("VAR dice = 0"))).toEqual(["reserved-identifier"]);
    expect(rules(lintInkSource("CONST BOARD = 1"))).toEqual(["reserved-identifier"]);
    expect(lintInkSource("VAR dice_roll = 0")).toEqual([]);
    // Added 2026-12-31 for game modules.
    for (const name of ["turn", "MODULE", "Activity"]) {
      expect(rules(lintInkSource(`VAR ${name} = 0`)), name).toEqual(["reserved-identifier"]);
    }
    expect(lintInkSource("VAR turn_number = 0\nVAR whose_turn = 0")).toEqual([]);
  });

  it("warns on reserved EXTERNAL names and the game_ prefix", () => {
    expect(rules(lintInkSource("EXTERNAL media(source)"))).toEqual(["reserved-external"]);
    expect(rules(lintInkSource("EXTERNAL audio_music(f, i, l)"))).toEqual(["reserved-external"]);
    expect(rules(lintInkSource("EXTERNAL game_roll(n)"))).toEqual(["reserved-external"]);
    // The removed dialogue_choice() menu is no longer a framework name: an
    // author declaring it now gets the ordinary dialogue_ family warning.
    expect(rules(lintInkSource("EXTERNAL dialogue_choice(a, b, c, d, e)"))).toEqual([
      "reserved-function-prefix",
    ]);
  });
});

describe("lintInkSource — outfit_transition knots", () => {
  const knot = (lines: string[]) => ["=== armor_hit ===", ...lines].join("\n");

  it("accepts a clean transition knot (beat + pause + final divert)", () => {
    const src = knot([
      "# speaker: host",
      "# outfit_transition",
      "# max_exchanges: 0",
      "# beat: React to the hit.",
      "...",
      "-> stage_router",
    ]);
    expect(lintInkSource(src)).toEqual([]);
  });

  it("allows choices inside a transition knot (branching narrative)", () => {
    const src = knot([
      "# outfit_transition",
      "The blow lands.",
      "+ [Grit your teeth] -> armor_hit.recover",
      "= recover",
      "Back on your feet.",
      "-> stage_router",
    ]);
    expect(lintInkSource(src)).toEqual([]);
  });

  it("warns when the knot lacks an unconditional final divert (the skip exit)", () => {
    expect(rules(lintInkSource(knot(["# outfit_transition", "A line.", "-> DONE"])))).toEqual([
      "transition-knot-exit",
    ]);
    expect(rules(lintInkSource(knot(["# outfit_transition", "A line.", "-> END"])))).toEqual([
      "transition-knot-exit",
    ]);
    expect(rules(lintInkSource(knot(["# outfit_transition", "A trailing prose line."])))).toEqual([
      "transition-knot-exit",
    ]);
  });

  it("warns on ~ logic inside a transition knot", () => {
    const src = knot(["# outfit_transition", "~ hits = hits + 1", "A line.", "-> stage_router"]);
    expect(rules(lintInkSource(src))).toEqual(["transition-knot-logic"]);
  });

  it("warns on a contentless transition knot (tags + divert only)", () => {
    const src = knot(["# outfit_transition", "-> stage_router"]);
    expect(rules(lintInkSource(src))).toEqual(["transition-knot-empty"]);
  });

  it("ignores knots without the tag", () => {
    const src = ["=== plain ===", "~ x = 1", "No divert here at all."].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });
});

describe("lintInkSource — dialogue wheel (Agentic Ink 1.2)", () => {
  const WHEELS_BLOCK = [
    "/*",
    "WHEELS:",
    "  interrogate:",
    "    x: Back off, Press",
    "    y: Hostile, Sympathetic",
    '    down: "I\'m done talking."',
    "    up: soften them up",
    "    options: 6",
    "*/",
  ];

  it("accepts a clean WHEELS block with # wheel: applications and overrides", () => {
    const src = [
      ...WHEELS_BLOCK,
      "=== scene ===",
      "# wheel: interrogate",
      "# wheel_right: \"Yes. Show me.\"",
      "# wheel_mood: tense",
      "# beat: Ask about the car.",
      "-> DONE",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("flags undeclared wheel names but exempts the empty reset", () => {
    const src = [...WHEELS_BLOCK, "# wheel: nope", "# wheel:"].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["undeclared-wheel"]);
    expect(findings[0].message).toContain("interrogate");
    expect(findings[0].line).toBe(10);
  });

  it("flags # wheel: when no WHEELS block exists", () => {
    const findings = lintInkSource("# wheel: anything");
    expect(rules(findings)).toEqual(["undeclared-wheel"]);
    expect(findings[0].message).toContain("no /* WHEELS: */ block");
  });

  it("flags bad block values with line anchors (bad-wheel-value)", () => {
    const src = [
      "/*",
      "WHEELS:",
      "  broken:",
      "    x: only one pole",
      "    options: 12",
      "    banana: nope",
      "*/",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["bad-wheel-value", "bad-wheel-value", "bad-wheel-value"]);
    expect(findings[0].line).toBe(4);
    expect(findings[1].line).toBe(5);
    expect(findings[2].line).toBe(6);
  });

  it("flags hint positions on a static preset regardless of property order", () => {
    const src = [
      "/*",
      "WHEELS:",
      "  fixed:",
      "    up: a hint that can never realize",
      "    static: true",
      '    down: "Verbatim is fine."',
      "*/",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["bad-wheel-value"]);
    expect(findings[0].line).toBe(4);
    expect(findings[0].message).toContain("static");
  });

  it("accepts # wheel_slot: inside the choice bracket and on bare choice text", () => {
    const src = [
      "=== scene ===",
      "* [Get in the car # wheel_slot: right]",
      "    -> DONE",
      "+ Walk away # wheel_slot: left",
      "    -> DONE",
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("flags # wheel_slot: after the bracket (does not attach) and on content lines", () => {
    const src = [
      "=== scene ===",
      "# wheel_slot: right",
      "* [Go] # wheel_slot: right",
      "    -> DONE",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["wheel-slot-misplaced", "wheel-slot-misplaced"]);
    expect(findings[0].line).toBe(2);
    expect(findings[1].line).toBe(3);
  });

  it("validates # wheel_slot: enum values without tripping on the bracket", () => {
    const good = lintInkSource("* [Go # wheel_slot: up_left]\n    -> DONE");
    expect(good).toEqual([]);
    const bad = lintInkSource("* [Go # wheel_slot: middle]\n    -> DONE");
    expect(rules(bad)).toEqual(["bad-enum-value"]);
  });

  it("still warns on unimplemented wheel_ names via the reserved prefix", () => {
    const findings = lintInkSource("# wheel_timeout: 10");
    expect(rules(findings)).toEqual(["reserved-tag"]);
  });

  it("validates inline wheel override values via the registry grammar", () => {
    expect(rules(lintInkSource("# wheel_options: 12"))).toEqual(["bad-number"]);
    expect(rules(lintInkSource("# wheel_static: yes"))).toEqual(["bad-boolean"]);
    expect(rules(lintInkSource("# wheel_options: 6"))).toEqual([]);
  });
});

describe("lintInkSource — knot/stitch name conventions", () => {
  it("warns on a digit-leading knot name (compiles, but the flow-tracker can't see it)", () => {
    const findings = lintInkSource("=== 4a ===\nHello.\n-> END");
    expect(rules(findings)).toEqual(["bad-knot-name"]);
    expect(findings[0].line).toBe(1);
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].message).toContain('"4a"');
  });

  it("warns on a digit-leading stitch name and reports Stitch vs Knot", () => {
    const knot = lintInkSource("=== 2b ===\n-> END");
    expect(knot[0].message.startsWith("Knot")).toBe(true);
    const stitch = lintInkSource("=== ok ===\n= 4b\n-> END");
    expect(rules(stitch)).toEqual(["bad-knot-name"]);
    expect(stitch[0].message.startsWith("Stitch")).toBe(true);
    expect(stitch[0].line).toBe(2);
  });

  it("accepts letter-first and underscore-first names (the whole legal set)", () => {
    expect(rules(lintInkSource("=== stage_4 ===\n= s4a\n= _4b\n-> END"))).toEqual([]);
    expect(rules(lintInkSource("=== round4 ===\n-> END"))).toEqual([]);
    // `function`-prefixed keyword is a separate rule; this one only sees the name.
    expect(rules(lintInkSource("=== media_function_demo ===\n-> END"))).toEqual([]);
  });

  it("does not mistake tilde-assignments or gathers for declarations", () => {
    // A `~ x = 4` assignment and a `- (gather)` line both contain digits/`=`
    // but are not knot/stitch declarations.
    expect(rules(lintInkSource("=== ok ===\n~ temp x = 4\n- (g) done\n-> END"))).toEqual([]);
  });
});

describe("lintInkSource — # decide: structure", () => {
  const goodDecide = [
    "=== route ===",
    "# decide: $said$",
    "# option: rest, wants to stop -> tapping_out",
    "# option: push, wants more -> harder",
    "-> fallback",
  ].join("\n");

  it("accepts the divert-routed shape (options with -> targets)", () => {
    expect(rules(lintInkSource(goodDecide))).toEqual([]);
  });

  it("warns on # decide: with no # option: lines in the knot", () => {
    const findings = lintInkSource("=== route ===\n# decide: $said$\n-> fallback");
    expect(rules(findings)).toEqual(["decide-without-options"]);
    expect(findings[0].line).toBe(2);
    expect(findings[0].severity).toBe("warning");
  });

  it("warns on orphan # option: lines with no # decide:", () => {
    const findings = lintInkSource("=== route ===\n# option: rest, stop -> out\n-> fallback");
    expect(rules(findings)).toEqual(["decide-without-options"]);
    expect(findings[0].tag).toBe("option");
  });

  it("flags a {decide_var} branch in the SAME knot (stale read)", () => {
    const src = [
      "=== route ===",
      "# decide: $said$",
      "# option: rest, wants to stop",
      "# decide_var: intent",
      '{ intent == "rest": -> out }',
      "-> fallback",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["decide-var-same-knot"]);
    expect(findings[0].line).toBe(5);
    expect(findings[0].message).toContain("previous value");
  });

  it("accepts branching on the decide var in a LATER knot", () => {
    const src = [
      "=== route ===",
      "# decide: $said$",
      "# option: rest, wants to stop",
      "# decide_var: intent",
      "-> branch",
      "=== branch ===",
      '{ intent == "rest": -> out }',
      "-> fallback",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([]);
  });
});

describe("lintInkSource — # outfit_request: clarification route", () => {
  it("accepts an outfit request with an authored unresolved divert", () => {
    const src = [
      "=== resolve ===",
      "# outfit_request: $said$",
      "# on_unresolved: -> clarify",
      "-> explain",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([]);
  });

  it("warns when an outfit request could fall through unresolved", () => {
    const findings = lintInkSource(
      "=== resolve ===\n# outfit_request: $said$\n-> explain"
    );
    expect(rules(findings)).toEqual(["outfit-request-without-unresolved"]);
    expect(findings[0].tag).toBe("outfit_request");
    expect(findings[0].message).toContain("empty result VARs");
  });

  it("warns on an orphan unresolved route", () => {
    const findings = lintInkSource(
      "=== resolve ===\n# on_unresolved: -> clarify\n-> explain"
    );
    expect(rules(findings)).toEqual(["outfit-request-without-unresolved"]);
    expect(findings[0].tag).toBe("on_unresolved");
  });
});

describe("lintInkSource — # outfit_menu: stale-read trap (Agentic Ink 1.6)", () => {
  it("accepts the canonical shape: contentless menu knot, VARs read in the destination", () => {
    const src = [
      "=== open_menu ===",
      "# outfit_menu: Choose an outfit",
      "# outfit_menu_for: dresser",
      "-> confirm",
      "=== confirm ===",
      "# speaker: dresser",
      "# beat: This is the $dresser_request_label$ — $dresser_request_desc$. Ask if they want it.",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([]);
  });

  it("warns on a <slot>_request_* read after the menu tag in the same knot", () => {
    const src = [
      "=== open_menu ===",
      "# outfit_menu: Choose",
      "# beat: Describe the $dresser_request_label$.",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["outfit-menu-var-same-knot"]);
    expect(findings[0].tag).toBe("outfit_menu");
    expect(findings[0].line).toBe(3);
    expect(findings[0].message).toContain("previous value");
  });

  it("warns on a {var} text read too", () => {
    const src = [
      "=== open_menu ===",
      "# outfit_menu: Choose",
      "You picked {dresser_request_outfit}.",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["outfit-menu-var-same-knot"]);
  });
});

describe("lintInkSource — # checkpoint: / # death: usage (Agentic Ink 1.7)", () => {
  it("accepts the canonical shapes: labeled checkpoint knot, death knot ending the story", () => {
    const src = [
      "=== chapter_two ===",
      "# checkpoint: Chapter Two",
      "The gates open.",
      "-> gates",
      "=== gates ===",
      "# death: The portcullis falls.",
      "# death_hint: Listen for the chains next time.",
      "You hear chains too late.",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([]);
  });

  it("warns on an empty checkpoint label", () => {
    const findings = lintInkSource("=== c ===\n# checkpoint:\n-> END");
    expect(rules(findings)).toEqual(["checkpoint-empty-label"]);
    expect(findings[0].tag).toBe("checkpoint");
  });

  it("warns when two labels slug to the same slot (file-wide)", () => {
    const src = [
      "=== a ===",
      "# checkpoint: Chapter One",
      "-> b",
      "=== b ===",
      "# checkpoint: chapter one!",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["checkpoint-duplicate-label"]);
    expect(findings[0].line).toBe(5);
    expect(findings[0].message).toContain("checkpoint_chapter_one");
  });

  it("warns on a checkpoint sharing a knot with # death:", () => {
    const src = [
      "=== trap ===",
      "# checkpoint: Trap Room",
      "# death: The floor gives way.",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual(["checkpoint-in-death-knot"]);
  });

  it("warns on a death knot that never diverts to END", () => {
    const src = [
      "=== pit ===",
      "# death: You fell.",
      "-> somewhere_else",
      "=== somewhere_else ===",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["death-missing-end"]);
    expect(findings[0].tag).toBe("death");
  });

  it("warns on a # death_hint: with no # death: in the knot", () => {
    const findings = lintInkSource("=== safe ===\n# death_hint: Duck.\n-> END");
    expect(rules(findings)).toEqual(["death-hint-orphan"]);
    expect(findings[0].tag).toBe("death_hint");
  });
});

describe("# media_count: / # media_per_line: (1.16)", () => {
  const rules = (f: LintFinding[]) => f.map((x) => x.rule);

  it("warns on a # media_count: with no search in the knot", () => {
    const findings = lintInkSource("=== gallery ===\n# media_count: 12\nNothing searches here.\n-> END");
    expect(rules(findings)).toEqual(["media-count-orphan"]);
    expect(findings[0].tag).toBe("media_count");
  });

  it("accepts # media_count: beside a # media: tag or a ~ media() call in the same knot", () => {
    expect(
      rules(lintInkSource("=== a ===\n# media: waist-up portrait\n# media_count: 30\nHello.\n-> END"))
    ).toEqual([]);
    expect(
      rules(lintInkSource("=== b ===\n# media_count: 5\n~ media(\"portrait\")\nHello.\n-> END"))
    ).toEqual([]);
  });

  it("rejects a non-integer count and a non-boolean per-line value", () => {
    const findings = lintInkSource(
      "=== c ===\n# media: portrait\n# media_count: many\n# media_per_line: yes\nHello.\n-> END"
    );
    expect(rules(findings).sort()).toEqual(["bad-boolean", "bad-number"]);
  });

  it("takes # media_per_line: true and the bare form without complaint", () => {
    expect(rules(lintInkSource("=== d ===\n# media_per_line: true\nHello.\n-> END"))).toEqual([]);
    expect(rules(lintInkSource("=== e ===\n# media_per_line\nHello.\n-> END"))).toEqual([]);
  });
});

describe("# hud_cooldown: / multi-id hud_enable + hud_disable (1.17)", () => {
  const rules = (f: LintFinding[]) => f.map((x) => x.rule);
  const story = (body: string) =>
    `=== deck ===\n# hud_action: flip, Flip, flip_action\n# hud_action: scan, Scan, scan_action\n${body}\nText.\n-> END`;

  it("accepts every valid shape without a finding", () => {
    for (const ok of [
      "# hud_cooldown: flip, 5",
      "# hud_cooldown: flip, 2.5",
      "# hud_cooldown: flip, 5, Coin is back in [time]s",
      "# hud_cooldown: flip, 5, Wait, please — [time]",
      "# hud_disable: flip, scan",
      "# hud_enable: flip",
    ]) {
      expect(rules(lintInkSource(story(ok))), ok).toEqual([]);
    }
  });

  it("flags unusable seconds and a message with { } or |", () => {
    for (const bad of [
      "# hud_cooldown: flip",
      "# hud_cooldown: flip, 0",
      "# hud_cooldown: flip, 5s",
      "# hud_cooldown: flip, soon",
      "# hud_cooldown: flip, 5, back in {t}",
      "# hud_cooldown: flip, 5, one | two",
    ]) {
      expect(rules(lintInkSource(story(bad))), bad).toEqual(["hud-cooldown-bad-value"]);
    }
  });

  it("flags an id no # hud_action: declares — once per bad id in a list", () => {
    const findings = lintInkSource(story("# hud_disable: flip, ghost, phantom"));
    expect(rules(findings)).toEqual(["hud-unknown-id", "hud-unknown-id"]);
    expect(rules(lintInkSource(story("# hud_cooldown: ghost, 5")))).toEqual(["hud-unknown-id"]);
    expect(rules(lintInkSource(story("# hud_enable: ghost")))).toEqual(["hud-unknown-id"]);
  });
});

describe("lintInkSource — STORY_STAT value grammar (Agentic Ink 1.4)", () => {
  it("accepts numeric and quoted-string declarations (with trailing comments)", () => {
    const src = [
      "STORY_STAT runs = 0",
      'STORY_STAT greatest_fear = ""',
      'STORY_STAT motto = "carpe diem" // persisted text',
      "=== start ===",
      '~ STORY_STAT.set("greatest_fear", "spiders")',
      "~ STORY_STAT.increment(\"runs\")",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([]);
  });

  it("warns on a default that is neither a number nor a complete quoted string", () => {
    const findings = lintInkSource(
      'STORY_STAT broken = "unterminated\nSTORY_STAT weird = true\n=== start ===\n-> END'
    );
    expect(rules(findings)).toEqual([
      "story-stat-bad-default",
      "story-stat-bad-default",
    ]);
    expect(findings[0].line).toBe(1);
  });

  it("warns on .increment/.add of a text stat", () => {
    const src = [
      'STORY_STAT greatest_fear = ""',
      "=== start ===",
      '~ STORY_STAT.increment("greatest_fear")',
      '~ STORY_STAT.add("greatest_fear", 2)',
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual([
      "story-stat-text-arith",
      "story-stat-text-arith",
    ]);
    expect(findings[0].message).toContain("STORY_STAT.set");
  });

  it("warns when a built-in counter is declared with a string default", () => {
    const findings = lintInkSource(
      'STORY_STAT times_played = "oops"\n=== start ===\n-> END'
    );
    expect(rules(findings)).toEqual(["story-stat-hardcoded-text"]);
  });
});

describe("lintInkSource — CHARACTERS block casting keys", () => {
  const block = (...slotLines: string[]) => ["/*", "CHARACTERS:", ...slotLines, "*/"];

  it("flags an unknown key with a did-you-mean, on the author's line", () => {
    const src = [...block("  hero:", "    description: A hero", "    requries: outfit"), "=== start ===", "-> END"].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["bad-character-slot"]);
    expect(findings[0].line).toBe(5);
    expect(findings[0].message).toContain('Did you mean "requires"?');
  });

  it("flags unusable values", () => {
    const src = [
      ...block("  hero:", "    cast: villain", "    secret: maybe", "    requires: wings", "    min_stages: two"),
      "=== start ===",
      "-> END",
    ].join("\n");
    expect(rules(lintInkSource(src))).toEqual([
      "bad-character-slot",
      "bad-character-slot",
      "bad-character-slot",
      "bad-character-slot",
    ]);
  });

  it("stories that never use the casting keys get no requirement hints", () => {
    const src = [...block("  trainer:", "    description: A trainer"), "=== start ===", "# outfit_series: +1", "-> END"].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("hints when a slot's outfit use outruns its requires (explicit _for, any order)", () => {
    const src = [
      ...block("  guard:", "    cast: story", "  inmate:", "    requires: outfit"),
      "=== start ===",
      "# outfit: jumpsuit",
      "# outfit_for: inmate",
      "...",
      "# speaker: guard",
      "# outfit_series: +1",
      "...",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    // inmate: `# outfit:` (its _for comes AFTER it in the same segment) is
    // covered by requires: outfit. guard: the next segment's series step
    // resolves to the speaker.
    expect(rules(findings)).toEqual(["slot-requirement-undeclared"]);
    expect(findings[0].message).toContain('Slot "guard"');
    expect(findings[0].message).toContain("requires: staged_outfit");
  });

  it("reports the highest level a slot needs, from tags and slot VARs", () => {
    const src = [
      ...block("  host:", "    requires: outfit"),
      "=== start ===",
      "# outfit_series: +1",
      "{host_outfit_has_transition: Transition ready.}",
      "-> END",
    ].join("\n");
    const findings = lintInkSource(src);
    expect(rules(findings)).toEqual(["slot-requirement-undeclared"]);
    expect(findings[0].message).toContain("requires: transitions");
    expect(findings[0].line).toBe(8);
  });

  it("declared requirements and outfit: none are clean; unresolved targets are skipped", () => {
    const src = [
      ...block("  a:", "    requires: transitions", "  b:", "    cast: player"),
      "=== start ===",
      "# outfit_transition: a",
      "# outfit: none",
      "...",
      "=== other ===",
      "# outfit_series: +1",
      "-> END",
    ].join("\n");
    const casting = lintInkSource(src).filter((f) => f.rule === "slot-requirement-undeclared");
    expect(casting).toEqual([]);
  });
});

describe("lintInkSource — outfit-hardcoded (character data copied into a story)", () => {
  const block = (...slotLines: string[]) => ["/*", "CHARACTERS:", ...slotLines, "*/"];
  const hardcoded = (src: string) => lintInkSource(src).filter((f) => f.rule === "outfit-hardcoded");

  it("flags a menu pick mapped to stage numbers by label (the local-model pattern)", () => {
    const src = [
      ...block("  host:", "    description: The host"),
      "VAR start_index = 1",
      "=== outfit_confirm_pick ===",
      '{ host_request_label == "dress": start_index = 1 }',
      '{ host_request_label == "snow_line": start_index = 5 }',
      "-> END",
    ].join("\n");
    const findings = hardcoded(src);
    expect(findings.map((f) => f.line)).toEqual([8, 9]);
    expect(findings[0].message).toContain('"dress"');
    expect(findings[0].message).toContain("# outfit: $host_request_outfit$");
  });

  it("flags ids and current-outfit compares too, including != and multi-word slots", () => {
    const src = [
      ...block("  lead_dancer:", "    requires: outfit"),
      "=== start ===",
      '{ lead_dancer_request_outfit != "tutu": Not that. }',
      '{ lead_dancer_outfit == "gala": Fancy. }',
      "-> END",
    ].join("\n");
    expect(hardcoded(src)).toHaveLength(2);
  });

  it("is clean for empty-string checks, story-owned slots, and numeric series VARs", () => {
    const src = [
      ...block("  host:", "    description: The host", "  vendor:", "    cast: story"),
      "=== start ===",
      '{ host_request_outfit == "": -> END }',
      '{ vendor_outfit == "apron": Back to work. }',
      "{ host_outfit_index == host_outfit_count: Last stage. }",
      "# outfit: $host_request_outfit$",
      "# outfit_series: +1",
      "-> END",
    ].join("\n");
    expect(hardcoded(src)).toEqual([]);
  });
});

describe("lintInkSource — conversation beats and `...` (Agentic Ink 1.13)", () => {
  const PAUSE_RULES = new Set([
    "conversation-pause-before-choices",
    "pause-beat-default-exchanges",
    "infinite-conversation-no-exit",
  ]);
  const pauseRules = (src: string) => rules(lintInkSource(src)).filter((r) => PAUSE_RULES.has(r));

  it("a conversation `...` before prose or a divert is the rule working — clean", () => {
    const src = [
      "=== challenge ===",
      "# speaker: vendor",
      "# max_exchanges: 2",
      "# llm_scoring: true",
      "# score_hints: +5 a real poem",
      "# beat: Ask for a poem.",
      "...",
      "She lets it hang.",
      "-> verdict",
      "=== verdict ===",
      "-> END",
    ].join("\n");
    expect(pauseRules(src)).toEqual([]);
  });

  it("conversation-pause-before-choices: the buttons would hide all conversation", () => {
    const src = [
      "=== ask ===",
      "# speaker: guide",
      "# max_exchanges: 2",
      "# goal: agree",
      "# goal_choice: [Agree]",
      "# beat: Convince them.",
      "...",
      "* [Agree] -> END",
      "* [Refuse] -> END",
    ].join("\n");
    expect(pauseRules(src)).toEqual(["conversation-pause-before-choices"]);
  });

  it("speak-once beats (# max_exchanges: 0, inherited or own) keep `...` before choices", () => {
    const src = [
      "=== menu ===",
      "# speaker: guide",
      "# max_exchanges: 0",
      "# beat: List the options.",
      "...",
      "+ [Food] -> END",
      "= later",
      "# beat: Another one-liner (inherits 0).",
      "...",
      "+ [Drink] -> END",
    ].join("\n");
    expect(pauseRules(src)).toEqual([]);
  });

  it("pause-beat-default-exchanges: no count in scope means 3 exchanges now", () => {
    const src = ["=== s ===", "# speaker: guide", "# beat: Say hi.", "...", "-> END"].join("\n");
    expect(pauseRules(src)).toEqual(["pause-beat-default-exchanges"]);
    // Explicit conversation tags say the author meant a conversation.
    const scored = ["=== s ===", "# speaker: guide", "# llm_scoring: true", "# score_hints: x", "# beat: Talk.", "...", "-> END"].join("\n");
    expect(pauseRules(scored)).toEqual([]);
  });

  it("monologues are exempt: their `...` rides the speech", () => {
    const src = [
      "=== speech ===",
      "# speaker: guide",
      "# type: monologue",
      "# max_interrupts: 1",
      "# input_var: outburst",
      "# beat: Deliver the speech.",
      "...",
      "* [Applaud] -> END",
    ].join("\n");
    expect(pauseRules(src)).toEqual([]);
  });

  it("infinite-conversation-no-exit: talk forever, never leave", () => {
    const stuck = ["=== chat ===", "# speaker: guide", "# max_exchanges: infinite", "# beat: Chat.", "Hi.", "-> END"].join("\n");
    expect(pauseRules(stuck)).toEqual(["infinite-conversation-no-exit"]);
  });

  it("an infinite chat with a `...`, a choice, a cut, or a timer has a way out", () => {
    const head = ["=== chat ===", "# speaker: guide", "# max_exchanges: infinite"];
    const withPause = [...head, "# beat: Chat.", "...", "-> END"].join("\n");
    const withChoice = [...head, "# show_choices: always", "# beat: Chat.", "+ [Leave] -> END"].join("\n");
    const withCut = [...head, "# after_exchanges: 5 -> END", "# beat: Chat.", "Hi.", "-> END"].join("\n");
    const withTimer = [...head, "# timer_idle: long -> END", "# beat: Chat.", "Hi.", "-> END"].join("\n");
    for (const src of [withPause, withChoice, withCut, withTimer]) expect(pauseRules(src)).toEqual([]);
  });
});

describe("lintInkSource — names and pronouns (Agentic Ink 1.14)", () => {
  const cast = "/*\nCHARACTERS:\n  vendor:\n    description: A vendor.\n*/\n";
  const ownerRules = (src: string) =>
    lintInkSource(src).filter((f) => f.rule === "slot-word-unknown-owner");

  it("flags a key on a slot the story never declares", () => {
    const findings = ownerRules(cast + "{vender.she} left.\n-> END\n");
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(6);
    expect(findings[0].message).toContain("Did you mean {vendor.she}?");
  });

  it("flags a she/he-only verb right after a subject key", () => {
    const verbRules = (line: string) =>
      lintInkSource(cast + line + "\n-> END\n").filter((f) => f.rule === "slot-word-verb-after-pronoun");
    for (const bad of [
      "{vendor.She} is tired.",
      "{vendor.she}'s gone.",
      "{vendor.She} raises a glass.",
      "{vendor.They} looks up.",
      "{player.She} doesn't care.",
    ]) {
      expect(verbRules(bad), bad).toHaveLength(1);
    }
    for (const ok of [
      "{vendor.She} looked tired.",
      "{vendor.she}'ll be back.",
      "{vendor.She} can wait.",
      "{vendor.She} always knew.",
      "{vendor.first_name} raises a glass.",
      "You hand {vendor.her} cash.",
      "Ask {vendor.him} this.",
      "{vendor.She} pass.",
    ]) {
      expect(verbRules(ok), ok).toEqual([]);
    }
  });

  it("leaves declared slots, the player, knots and non-keys alone", () => {
    const src =
      cast +
      "{vendor.she} {player.them} {intro.her} {vender.score}\n-> intro\n=== intro ===\n= her\nHi.\n-> END\n";
    expect(ownerRules(src)).toEqual([]);
  });
});
