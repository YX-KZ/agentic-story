import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InkEngine } from "./inkEngine";
import { readStoryFile } from "./inkIncludeNode";

// Lint gate for every story in stories/. The runtime policy is warn-and-play
// (a shipped story with findings still runs), but for THIS repo's stories
// every lint finding is an error — run with: pnpm test:stories
//
// If a finding is intentional (e.g. a deliberate out-of-range value in a
// *_test story), fix the lint rule or the story — don't skip the test.
//
// A story is linted the way the app lints it: the main file plus every file
// it INCLUDEs, as one story (a divert into another file's knot is not a
// missing knot). Findings name the file they are in. An `.ink` file left in
// a story folder that nothing INCLUDEs is a finding too.

const storiesRoot = "stories";

const storyDirs = readdirSync(storiesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join(storiesRoot, name, `${name}.ink`)));

describe("all stories lint clean", () => {
  it.each(storyDirs)("%s has zero lint findings", (name) => {
    const story = readStoryFile(join(storiesRoot, name, `${name}.ink`));
    const engine = new InkEngine();
    engine.loadFromSource(story.source, undefined, story.includes);
    const findings = engine.getLintFindings();
    if (findings.length > 0) {
      const report = findings
        .map((f) => `  ${f.file ?? `${name}.ink`}:${f.line} [${f.rule}] ${f.message}`)
        .join("\n");
      throw new Error(`${name} has ${findings.length} lint finding(s):\n${report}`);
    }
    expect(findings).toEqual([]);
  });
});
