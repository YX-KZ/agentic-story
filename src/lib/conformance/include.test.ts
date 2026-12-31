// 2.0 conformance: multi-file stories (stories/conformance_include_test).
// ADDITIVE-FOREVER: every future release keeps this file green UNMODIFIED —
// extend by adding new fixtures/tests, never by editing it.
//
// Engine-level walk (no LLM/media). The main file INCLUDEs four files from
// its own folder; the story plays as one. Also locked: where an error or a
// lint finding in an included file is reported, and that the merged story
// plays exactly like the same files compiled by stock Ink's own INCLUDE.
// What a host must REFUSE is locked next door (includeCases.test.ts, and
// tests/include_cases.rs on the Rust side).

import { describe, expect, it } from "vitest";
import { Compiler, CompilerOptions, JsonFileHandler } from "../ink";
import { InkEngine } from "../inkEngine";
import { checkStorySource } from "../inkCheck";
import { createConformanceEngine, readStory, walkFixture, walkToEnd } from "./walk";

const FIXTURE = "conformance_include_test";

/** The story with one included file's text replaced. */
function withFile(path: string, edit: (text: string) => string) {
  const story = readStory(FIXTURE);
  return {
    ...story,
    includes: {
      ...story.includes,
      files: story.includes.files.map((f) => (f.path === path ? { ...f, content: edit(f.content) } : f)),
    },
  };
}

describe("conformance: INCLUDE (multi-file stories)", () => {
  it("resolves the four included files, in INCLUDE order, with no problems", () => {
    const story = readStory(FIXTURE);
    expect(story.includes.problems).toEqual([]);
    expect(story.includes.files.map((f) => f.path)).toEqual([
      "parts/state.ink",
      "parts/first_room.ink",
      "parts/second_room.ink",
      "helpers.ink",
    ]);
    // The commented-out INCLUDE lines are not INCLUDEs.
    expect(story.source).toContain("INCLUDE parts/nowhere.ink");
    expect(story.source).toContain("INCLUDE parts/also_nowhere.ink");
  });

  it("plays as one story: knots, stitches, functions and declarations are global", async () => {
    const r = await walkFixture(FIXTURE);

    expect(r.reachedEnd).toBe(true);
    expect([...r.visitedKnots]).toEqual(
      expect.arrayContaining(["opening", "first_room", "second_room", "ending"]),
    );
    const text = r.steps.map((s) => s.text).join("\n");
    expect(text).toContain("The main file opens. The score starts at 0.");
    expect(text).toContain("The first room is in parts/first_room.ink.");
    expect(text).toContain("The main file's flag is visible here.");
    expect(text).toContain("A stitch inside an included knot. The first room's note: seen.");
    expect(text).toContain("Both rooms counted. Final score: 2.");
    expect(r.engine.getVariable("score")).toBe(2);
    expect(r.engine.getMetadata().agentic_ink_schema).toBe("2.0");
  });

  it("compiles and checks clean", () => {
    const story = readStory(FIXTURE);
    const result = checkStorySource(story.source, story.includes);
    expect(result.diagnostics).toEqual([]);
    expect(result.compiled).toBe(true);
  });

  it("reports a compile error in an included file under that file and line", () => {
    // Line 7 of parts/second_room.ink becomes a divert to a knot that doesn't exist.
    const broken = withFile("parts/second_room.ink", (text) =>
      text.replace("~ score = bump(score)", "-> no_such_knot"),
    );
    const engine = new InkEngine();
    expect(engine.loadFromSource(broken.source, undefined, broken.includes)).toBe(false);
    const errors = engine.getCompileErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^ERROR: 'parts\/second_room\.ink' line 7: /);
    expect(errors[0]).toContain("no_such_knot");

    const diagnostic = checkStorySource(broken.source, broken.includes).diagnostics.find(
      (d) => d.rule === "compile-error",
    );
    expect(diagnostic).toMatchObject({ file: "parts/second_room.ink", line: 7 });
  });

  it("reports a compile error in the main file with today's wording (no file name)", () => {
    const story = readStory(FIXTURE);
    const source = story.source.replace("-> first_room", "-> no_such_knot");
    const engine = new InkEngine();
    expect(engine.loadFromSource(source, undefined, story.includes)).toBe(false);
    const line = source.split("\n").findIndex((l) => l === "-> no_such_knot") + 1;
    expect(engine.getCompileErrors()[0]).toMatch(new RegExp(`^ERROR: line ${line}: `));
  });

  it("reports a lint finding in an included file under that file and line", () => {
    const tagged = withFile("parts/first_room.ink", (text) =>
      text.replace(
        "The first room is in parts/first_room.ink.",
        "# timer_duration: 10s\nThe first room is in parts/first_room.ink.",
      ),
    );
    const engine = new InkEngine();
    engine.loadFromSource(tagged.source, undefined, tagged.includes);
    const finding = engine.getLintFindings().find((f) => f.rule === "duration-suffix");
    expect(finding).toMatchObject({ file: "parts/first_room.ink", line: 7 });
  });

  it("plays exactly like the same files compiled by stock Ink's own INCLUDE", async () => {
    const story = readStory(FIXTURE);

    // Stock inkjs, its own INCLUDE handling, the same file contents.
    const files: Record<string, string> = { [`${FIXTURE}.ink`]: story.source };
    for (const f of story.includes.files) files[f.path] = f.content;
    const compiler = new Compiler(
      story.source,
      new CompilerOptions(`${FIXTURE}.ink`, [], false, null, new JsonFileHandler(files)),
    );
    const stock = compiler.Compile();
    expect(compiler.errors).toEqual([]);
    const stockLines: string[] = [];
    for (let guard = 0; guard < 50; guard++) {
      while (stock.canContinue) stockLines.push(String(stock.Continue()).trim());
      if (stock.currentChoices.length === 0) break;
      stock.ChooseChoiceIndex(0);
    }

    const merged = await walkToEnd(createConformanceEngine(story));
    const mergedLines = merged.steps.map((s) => s.text.trim());

    const spoken = (lines: string[]) => lines.filter((l) => l !== "");
    expect(spoken(mergedLines)).toEqual(spoken(stockLines));
    expect(spoken(stockLines).length).toBeGreaterThan(4);
  });
});
