// The showcase sample is a multi-file story with ONE index of what each file
// shows (showcaseWings.ts). That index feeds the authoring kit, so an agent
// asked for "a timer example" opens one file of a few hundred lines. These
// tests keep the index honest against the story itself.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalog } from "./inkCatalog";
import { stripInkComments } from "./inkInclude";
import { readStoryFile } from "./inkIncludeNode";
import { SHOWCASE_DIR, SHOWCASE_DOC_PATH, SHOWCASE_WINGS, showcaseFilesFor } from "./showcaseWings";

const story = readStoryFile(join(SHOWCASE_DIR, "_showcase.ink"));
const textOf = (file: string): string =>
  file === "_showcase.ink" ? story.source : story.includes.files.find((f) => f.path === file)!.content;

describe("the showcase wing index", () => {
  it("lists the main file first, then exactly the files the main file INCLUDEs, in order", () => {
    expect(story.includes.problems).toEqual([]);
    expect(SHOWCASE_WINGS[0].file).toBe("_showcase.ink");
    expect(SHOWCASE_WINGS.slice(1).map((w) => w.file)).toEqual(story.includes.files.map((f) => f.path));
  });

  it("matches the WING INDEX comment at the top of the main file, line by line", () => {
    const lines = story.source.split("\n");
    const start = lines.findIndex((l) => l.startsWith("// WING INDEX"));
    expect(start).toBeGreaterThan(-1);
    const rows: Array<{ file: string; shows: string }> = [];
    for (let i = start + 1; i < lines.length; i++) {
      const m = /^\/\/ {3}(\S+\.ink)\s+(.+)$/.exec(lines[i]);
      if (!m) break;
      rows.push({ file: m[1], shows: m[2].trim() });
    }
    expect(rows).toEqual(SHOWCASE_WINGS.map((w) => ({ file: w.file, shows: w.shows })));
  });

  it("says what each file shows, with phrases to find it by", () => {
    for (const wing of SHOWCASE_WINGS) {
      expect(wing.shows.length, wing.file).toBeGreaterThan(20);
      expect(wing.keywords.length, wing.file).toBeGreaterThanOrEqual(2);
    }
  });

  it("only claims a file teaches something that file really uses", () => {
    const catalog = new Map(buildCatalog().map((e) => [e.id, e]));
    const missing: string[] = [];
    for (const wing of SHOWCASE_WINGS) {
      // Comments explain features without using them, so they don't count.
      const code = stripInkComments(textOf(wing.file)).text;
      for (const id of wing.teaches) {
        const entry = catalog.get(id);
        if (!entry || entry.status !== "implemented") {
          missing.push(`${wing.file}: ${id} is not an implemented catalog entry`);
          continue;
        }
        const name = id.slice(id.indexOf(":") + 1);
        const used =
          id.startsWith("tag:")
            ? new RegExp(`#\\s*${name}\\b`).test(code)
            : id.startsWith("family:")
              ? new RegExp(`#\\s*${name}\\w+:`).test(code)
              : id.startsWith("fn:")
                ? new RegExp(`\\b${name}\\(`).test(code)
                : id.startsWith("var:")
                  ? new RegExp(`\\b${name}\\b`).test(code)
                  : true; // blocks and concepts: no single token to look for
        if (!used) missing.push(`${wing.file}: says it teaches ${id}, but never uses it`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("names the files that demonstrate an entry, for its reference page", () => {
    expect(showcaseFilesFor("tag:timer")).toEqual([
      "stories/_showcase/wings/small_talk.ink",
      "stories/_showcase/wings/timing.ink",
    ]);
    expect(showcaseFilesFor("fn:qte_mash")).toEqual(["stories/_showcase/wings/timing.ink"]);
    expect(showcaseFilesFor("tag:no_such_tag")).toEqual([]);
  });

  it("keeps every file small enough to read in one go", () => {
    // The point of the split. The main file is the longest: it holds every
    // declaration and its comments.
    for (const wing of SHOWCASE_WINGS) {
      const lines = textOf(wing.file).split("\n").length;
      expect(lines, `${wing.file} has ${lines} lines`).toBeLessThan(800);
    }
  });

  it("is written into the kit: the sample page, and the tag pages that point at a file", () => {
    const docs = join("authoring-kit", "docs");
    const page = readFileSync(join(docs, SHOWCASE_DOC_PATH), "utf-8");
    for (const wing of SHOWCASE_WINGS) expect(page).toContain(`\`${SHOWCASE_DIR}/${wing.file}\``);
    const timerPage = readFileSync(join(docs, "reference/tags/timer.md"), "utf-8");
    expect(timerPage).toContain("**Showcase example:** `stories/_showcase/wings/small_talk.ink`, `stories/_showcase/wings/timing.ink`");
  });
});

describe("a shipped sample's included files are bundled with it", () => {
  it("every .ink file of a `_` sample is covered by a release resource entry", () => {
    // Release resources are listed file by file. A wing that no entry covers
    // would be missing from the installed app, and the sample would fail to
    // load there (`include-missing`) while every test here stayed green.
    const conf = JSON.parse(readFileSync(join("src-tauri", "tauri.release.conf.json"), "utf-8"));
    const sources = Object.keys(conf.bundle.resources as Record<string, string>).map((s) =>
      s.replace(/^\.\.\//, ""),
    );
    const covered = (file: string) =>
      sources.some((source) => {
        if (source === file) return true;
        if (!source.includes("*")) return file.startsWith(`${source}/`);
        const pattern = source.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
        return new RegExp(`^${pattern}$`).test(file);
      });
    for (const sample of ["_showcase", "_sarah_street_corner", "_debrief", "_coach_workout"]) {
      const s = readStoryFile(join("stories", sample, `${sample}.ink`));
      expect(s.includes.problems, sample).toEqual([]);
      for (const file of [`${sample}.ink`, ...s.includes.files.map((f) => f.path)]) {
        const path = `stories/${sample}/${file}`;
        expect(covered(path), `${path} is not in tauri.release.conf.json resources`).toBe(true);
      }
    }
  });
});
