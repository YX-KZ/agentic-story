/**
 * Name-collision rules for the 2.0 freeze (pre-2.0 namespace pass,
 * 2026-10-11):
 *
 * 1. Author functions / knots / stitches reusing a framework function name
 *    (built-in or reserved) are HARD errors; functions under `game_` too.
 * 2. Author functions / EXTERNALs under a framework family prefix warn.
 * 3. Leading-underscore VARs belong to the framework (metadata list +
 *    registered families exempt) — and the two metadata parsers (Rust
 *    launcher, TS engine) read ONE key list.
 * 4. The per-slot `<slot>_<x>` VAR set is frozen — every one the player code
 *    writes is in SLOT_VARS.
 * 5. `x_` tags are author-private: never "unknown".
 *
 * Added 2026-12-31, before the public 2.0:
 *
 * 6. Tag names reserved by name only, the media/video/generate tag
 *    namespaces, and `# media_generate:` as an enum.
 * 7. An ALL-CAPS block-comment header the framework does not read warns.
 * 8. A function added after 2.0 stands down in a story that defines a
 *    function, knot or stitch of the same name.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { InkEngine } from "./inkEngine";
import { lintInkSource, type LintFinding } from "./inkLint";
import {
  checkReservedFlowNames,
  frameworkExternalsToInject,
  usesExtensions,
  yieldedExternalNames,
  FRAMEWORK_EXTERNALS,
  type FrameworkExternal,
} from "./inkPreprocessor";
import {
  AUTHOR_BLOCK_NAMES,
  BLOCK_NAMES,
  RESERVED_FUTURE_EXTERNALS,
  RESERVED_TAG_NAMES,
  SLOT_VARS,
  STORY_METADATA_VARS,
  getTagEntry,
  isKnownTag,
} from "./inkTagRegistry";

const rules = (findings: LintFinding[]) => findings.map((f) => f.rule);

function load(source: string): InkEngine {
  const engine = new InkEngine();
  engine.loadFromSource(source);
  return engine;
}

describe("framework function names cannot be reused by author flows (hard error)", () => {
  const cases: Array<[string, string]> = [
    ["built-in function", "=== function media(x) ===\n~ return x\n"],
    ["reserved function", "=== function haptic(x) ===\n~ return x\n"],
    ["reserved function (new 2026-10-11)", "=== function input_speech(p) ===\n~ return p\n"],
    ["slot external function", "=== function standing(c) ===\n~ return 0\n"],
    ["game_ prefix function", "=== function game_roll(n) ===\n~ return n\n"],
    ["knot", "=== media ===\nA knot.\n-> END\n"],
    ["reserved-name knot", "=== region_pos ===\nA knot.\n-> END\n"],
    ["stitch", "=== hub ===\n-> timer_stop\n= timer_stop\nA stitch.\n-> END\n"],
  ];

  for (const [label, body] of cases) {
    it(`${label}: the loader refuses it with a line-numbered message`, () => {
      const source = `-> start\n=== start ===\nHello.\n-> END\n${body}`;
      // Even a story that uses no other extension reaches the check.
      expect(usesExtensions(source)).toBe(true);
      const engine = load(source);
      const errors = engine.getCompileErrors();
      expect(errors.length, label).toBeGreaterThan(0);
      expect(errors[0]).toMatch(/^line \d+: /);
      expect(errors[0]).toMatch(/Rename/);
    });
  }

  it("commented-out definitions and ordinary names are fine", () => {
    expect(
      checkReservedFlowNames(
        "// === function media(x) ===\n/* === haptic === */\n=== function my_media(x) ===\n=== game_over ===\n= media_demo\n",
      ),
    ).toEqual([]);
  });

  it("the error points at the author's line", () => {
    const errors = checkReservedFlowNames("-> a\n=== a ===\nHi.\n-> END\n=== function haptic(x) ===\n~ return x\n");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^line 5: "function haptic"/);
  });
});

describe("framework family prefixes (warning)", () => {
  it("an author function under a family prefix warns reserved-function-prefix", () => {
    const findings = lintInkSource("=== function audio_foo(x) ===\n~ return x\n");
    expect(rules(findings)).toEqual(["reserved-function-prefix"]);
    expect(findings[0].message).toContain('"audio_"');
    expect(findings[0].line).toBe(1);
  });

  it("covers every family and EXTERNAL declarations too", () => {
    for (const p of ["media_", "timer_", "metronome_", "pacing_", "qte_", "screen_", "hud_", "dialogue_", "input_"]) {
      expect(rules(lintInkSource(`=== function ${p}mine(x) ===\n~ return x\n`)), p).toEqual([
        "reserved-function-prefix",
      ]);
    }
    expect(rules(lintInkSource("EXTERNAL screen_wobble(n)\n"))).toEqual(["reserved-function-prefix"]);
  });

  it("framework names themselves do not get the family warning", () => {
    // Exact framework names are the preprocessor's hard error, not this rule.
    expect(rules(lintInkSource("=== function media_next() ===\n~ return 0\n"))).toEqual([]);
  });

  it("knots and stitches under a family prefix are not linted", () => {
    expect(rules(lintInkSource("=== media_lifecycle ===\n= timer_demo\nHi.\n-> END\n"))).toEqual([]);
  });

  it("the full loader still plays a family-prefixed function (warn-and-play)", () => {
    const engine = load("-> start\n=== start ===\n{audio_foo(2)}\n-> END\n=== function audio_foo(x) ===\n~ return x\n");
    expect(engine.getCompileErrors()).toEqual([]);
    expect(rules(engine.getLintFindings())).toEqual(["reserved-function-prefix"]);
  });
});

describe("leading-underscore VARs are framework space", () => {
  it("an unregistered _ VAR warns reserved-var-prefix with the _ message", () => {
    const findings = lintInkSource('VAR _my_flag = false\n');
    expect(rules(findings)).toEqual(["reserved-var-prefix"]);
    expect(findings[0].message).toContain("leading-underscore");
  });

  it("every metadata VAR, identity VAR, and _direction_<slot> is clean", () => {
    const src = [
      ...STORY_METADATA_VARS.map((v) => `VAR ${v.name} = ""`),
      'VAR _player_name = ""',
      'VAR _player_unknown = ""',
      'VAR _direction_guard = ""',
    ].join("\n");
    expect(lintInkSource(src)).toEqual([]);
  });

  it("specific framework prefixes keep their own message", () => {
    const findings = lintInkSource('VAR _player_mood = ""\n');
    expect(findings[0].message).toContain('"_player_" prefix');
  });

  it("the engine's getMetadata reads exactly the registry list", () => {
    const decls = STORY_METADATA_VARS.map((v) => `VAR ${v.name} = "x${v.name}"`).join("\n");
    const engine = load(`${decls}\nHello.\n-> END\n`);
    const meta = engine.getMetadata();
    expect(Object.keys(meta).sort()).toEqual(STORY_METADATA_VARS.map((v) => v.name.slice(1)).sort());
  });

  it("the Rust launcher parser (story.rs extract_metadata) matches the same key set", () => {
    const rust = readFileSync("src-tauri/src/modules/story.rs", "utf8");
    const start = rust.indexOf("fn extract_metadata(");
    expect(start).toBeGreaterThan(-1);
    const end = rust.indexOf("_ => {}", start);
    expect(end).toBeGreaterThan(start);
    const keys = [...rust.slice(start, end).matchAll(/^\s*"(\w+)"\s*=>/gm)].map((m) => m[1]);
    expect(keys.sort()).toEqual(STORY_METADATA_VARS.map((v) => v.name.slice(1)).sort());
  });
});

describe("the per-slot VAR set is frozen", () => {
  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, name.name);
      if (name.isDirectory()) {
        if (name.name !== "ink" && name.name !== "conformance") sourceFiles(p, out);
      } else if (/\.(ts|svelte)$/.test(name.name) && !/\.test\.ts$/.test(name.name)) {
        out.push(p);
      }
    }
    return out;
  }

  it("every `${slot}_<suffix>` VAR the app code names is in SLOT_VARS", () => {
    const allowed = new Set(SLOT_VARS.map((v) => v.suffix));
    const seen = new Set<string>();
    for (const file of sourceFiles("src/lib")) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/`\$\{[A-Za-z_.]+\}(_[a-z][a-z_]*)`/g)) {
        seen.add(m[1]);
        expect(allowed.has(m[1]), `${file}: \${slot}${m[1]} is not in the frozen SLOT_VARS set — future per-slot framework VARs use _<name>_<slot>`).toBe(true);
      }
    }
    // Sanity: the scan actually sees the player code's writes.
    expect(seen.has("_outfit")).toBe(true);
    expect(seen.has("_memory_count")).toBe(true);
  });
});

describe("x_ tags are author-private", () => {
  it("lint never reports them; the runtime keeps playing", () => {
    expect(lintInkSource("Hello. # x_todo: tighten this\n# x_review\n")).toEqual([]);
    const engine = load("-> start\n=== start ===\nHello. # x_note: mine\n-> END\n");
    expect(engine.getCompileErrors()).toEqual([]);
  });

  it("a non-x_ unknown tag still warns", () => {
    expect(rules(lintInkSource("Hello. # xtodo: nope\n"))).toEqual(["unknown-tag"]);
  });
});

describe("tag names reserved before the public 2.0 (2026-12-31)", () => {
  it("the name-only list warns reserved-tag, with the x_ way out", () => {
    for (const name of RESERVED_TAG_NAMES) {
      const findings = lintInkSource(`Hello. # ${name}: something\n`);
      expect(rules(findings), name).toEqual(["reserved-tag"]);
      expect(findings[0].message).toContain(`# x_${name}:`);
    }
    expect([...RESERVED_TAG_NAMES]).toEqual([
      "generate", "video", "animate", "audio", "game", "module", "activity",
    ]);
  });

  it("a name-only reservation is never also a registry tag or an author tag", () => {
    for (const name of RESERVED_TAG_NAMES) {
      expect(isKnownTag(name), name).toBe(false);
      expect(name.startsWith("x_"), name).toBe(false);
    }
  });

  it("the media_, video_ and generate_ namespaces are reserved", () => {
    for (const tag of ["media_animate", "video_audio", "generate_seed"]) {
      const findings = lintInkSource(`Hello. # ${tag}: x\n`);
      expect(rules(findings), tag).toEqual(["reserved-tag"]);
      expect(findings[0].message).toContain("namespace is reserved");
    }
  });

  it("a misspelled built tag under a reserved prefix still gets the nearest name", () => {
    const findings = lintInkSource("Hello. # media_tranistion: fade\n");
    expect(rules(findings)).toEqual(["reserved-tag"]);
    expect(findings[0].message).toContain("Did you mean # media_transition:?");
  });

  it("# media_generate: is a reserved enum (never, fallback, always), not a boolean", () => {
    const entry = getTagEntry("media_generate");
    expect(entry?.status).toBe("reserved");
    expect(entry?.value).toEqual({ kind: "enum", values: ["never", "fallback", "always"] });
    expect(rules(lintInkSource("# media_generate: fallback\n# media: a red door\n"))).toEqual(["reserved-tag"]);
  });
});

describe("block names in capitals are framework space", () => {
  it("an unknown ALL-CAPS block header warns on its own line", () => {
    const findings = lintInkSource("VAR a = 1\n/*\nMODULES:\n  poker: games/poker\n*/\n=== k ===\nHi.\n-> END\n");
    expect(rules(findings)).toEqual(["reserved-block-name"]);
    expect(findings[0].line).toBe(3);
    expect(findings[0].message).toContain("MODULES");
  });

  it("the built blocks, note words, lower-case headers and one-line comments are fine", () => {
    for (const name of [...BLOCK_NAMES, ...AUTHOR_BLOCK_NAMES]) {
      expect(
        rules(lintInkSource(`/*\n${name}:\n*/\nHi.\n`)).includes("reserved-block-name"),
        name,
      ).toBe(false);
    }
    expect(lintInkSource("/*\nmodules:\n  mine\n*/\nHi.\n")).toEqual([]);
    expect(lintInkSource("/* MODULES: none */\nHi.\n")).toEqual([]);
    expect(lintInkSource("/*\nMODULES: are planned\n*/\nHi.\n")).toEqual([]);
  });

  it("the built list matches the blocks the preprocessor reads", () => {
    expect([...BLOCK_NAMES]).toEqual(["CHARACTERS", "STYLES", "THEMES", "WHEELS"]);
    const preprocessor = readFileSync("src/lib/inkPreprocessor.ts", "utf8");
    const read = new Set(
      [...preprocessor.matchAll(/\\\/\\\*\\s\*\\n([A-Z]+):\\s\*\\n/g)].map((m) => m[1]),
    );
    expect([...read].sort()).toEqual([...BLOCK_NAMES].sort());
  });
});

describe("a function added after 2.0 never replaces a story's own name", () => {
  const later: FrameworkExternal[] = [
    { name: "media", signature: "media(source)" },
    { name: "video_done", signature: "video_done()", since: "2.1" },
    { name: "game_over", signature: "game_over(reason)", since: "2.1" },
    { name: "audio_sting", signature: "audio_sting(file)", since: "2.1" },
  ];

  it("stands down for a knot, a stitch and a function of the same name", () => {
    const source =
      "-> video_done\n=== video_done ===\nDone.\n-> hub\n=== hub ===\n= game_over\nOver.\n-> END\n" +
      "=== function audio_sting(x) ===\n~ return x\n";
    const yielded = yieldedExternalNames(source, later);
    expect([...yielded.keys()].sort()).toEqual(["audio_sting", "game_over", "video_done"]);
    expect(yielded.get("video_done")).toEqual({ line: 2, kind: "knot" });
    expect(yielded.get("game_over")).toEqual({ line: 6, kind: "stitch" });
    expect(yielded.get("audio_sting")).toEqual({ line: 9, kind: "function" });
    expect(frameworkExternalsToInject(source, later).map((e) => e.name)).toEqual(["media"]);
  });

  it("is injected as usual when the story does not define the name", () => {
    const source = "-> start\n=== start ===\n// === video_done ===\nHi.\n-> END\n";
    expect(yieldedExternalNames(source, later).size).toBe(0);
    expect(frameworkExternalsToInject(source, later).map((e) => e.name)).toEqual([
      "media", "video_done", "game_over", "audio_sting",
    ]);
  });

  it("a 2.0 name never stands down: reusing it stays a hard error", () => {
    const source = "-> media\n=== media ===\nA knot.\n-> END\n";
    expect(yieldedExternalNames(source, later).size).toBe(0);
    expect(checkReservedFlowNames(source)).toHaveLength(1);
  });

  it("the 2.0 function baseline is frozen: every later function carries `since`", () => {
    // Names built or reserved at 2.0. This list NEVER grows: a new framework
    // function is added with `since: "2.x"`, so it stands down in any story
    // that already used the name. (A reserved name moving to
    // FRAMEWORK_EXTERNALS keeps the list unchanged.)
    const BASELINE_2_0 = [
      "audio_clear_effect", "audio_crossfade", "audio_effect", "audio_fade_out",
      "audio_music", "audio_sfx", "audio_stop", "clear_media", "dialogue_text",
      "dialogue_wheel", "haptic", "hud_route", "input_speech", "media",
      "media_generate", "media_generate_cancel", "media_next", "media_prev",
      "media_random", "media_video", "metronome_set_bpm", "metronome_stop",
      "pacing_pause", "pacing_speed", "qte_choice", "qte_mash", "qte_prompt",
      "qte_sequence", "region", "region_pos", "screen_fade", "screen_fade_in",
      "screen_flash", "screen_shake", "timer_cancel", "timer_pause",
      "timer_resume", "timer_stop", "wait_for_input",
    ];
    const withoutSince = [
      ...FRAMEWORK_EXTERNALS.filter((e) => !e.since).map((e) => e.name),
      ...RESERVED_FUTURE_EXTERNALS.map((e) => e.name),
    ].sort();
    expect(withoutSince).toEqual(BASELINE_2_0);
    for (const e of FRAMEWORK_EXTERNALS.filter((x) => x.since)) {
      expect(e.since, e.name).toMatch(/^2\.[1-9]\d*$/);
      expect(BASELINE_2_0.includes(e.name), e.name).toBe(false);
    }
  });

  it("today's stories load with nothing standing down", () => {
    const engine = load("-> game_over\n=== game_over ===\nOver.\n-> END\n");
    expect(engine.getCompileErrors()).toEqual([]);
  });
});
