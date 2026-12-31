import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";
import { readStoryFile } from "./inkIncludeNode";

// Compile gate for every story in stories/. Any .ink edit must keep this
// green — run with: pnpm test:stories
// This catches compile/preprocessor errors only. Runtime flow problems
// (knots running dry, beat/prose collisions) need a playthrough test like
// prisonSystemsTest.test.ts and the audit script (scripts/audit_ink.sh).
//
// A story is loaded the way the app loads it: the main file plus every file
// it INCLUDEs (readStoryFile applies the app's own INCLUDE rules). A file
// that is only INCLUDEd is never compiled as a story of its own.

const storiesRoot = "stories";

const storyDirs = readdirSync(storiesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join(storiesRoot, name, `${name}.ink`)));

describe("all stories compile", () => {
  it.each(storyDirs)("%s compiles through preprocessor and engine", (name) => {
    const story = readStoryFile(join(storiesRoot, name, `${name}.ink`));
    const engine = new InkEngine();
    const loaded = engine.loadFromSource(story.source, undefined, story.includes);
    if (!loaded) {
      throw new Error(
        `${name}.ink failed to compile:\n${engine.getCompileErrors().join("\n")}`
      );
    }
    expect(loaded).toBe(true);
  });
});
