// 2.0 conformance: what a multi-file story may NOT do
// (src/lib/conformance/include_cases/, one story folder per case).
// ADDITIVE-FOREVER: every future release keeps this file, the case folders
// and expected.json green UNMODIFIED — extend by adding cases.
//
// expected.json is the shared table. This file runs it against the Node
// resolver (the one vitest and `pnpm ink:check` use); the Rust resolver the
// app and the shipped checker use runs the same table in
// src-tauri/tests/include_cases.rs. A host that reads a file one of these
// cases refuses fails here.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkStorySource } from "../inkCheck";
import { INCLUDE_LIMITS } from "../inkInclude";
import { readStoryFile, resolveIncludesNode } from "../inkIncludeNode";

const ROOT = "src/lib/conformance/include_cases";

interface ExpectedCase {
  resolve: { files: { path: string; line: number }[]; problems: unknown[] };
  check: { compiled: boolean; diagnostics: { rule: string; severity: string; line: number | null; file: string | null }[] };
}
const EXPECTED = JSON.parse(readFileSync(join(ROOT, "expected.json"), "utf-8")) as Record<string, ExpectedCase>;

const caseFolders = readdirSync(ROOT)
  .filter((name) => statSync(join(ROOT, name)).isDirectory())
  .sort();

describe("conformance: INCLUDE cases on disk", () => {
  it("every case folder has an expectation, and the other way round", () => {
    expect(caseFolders).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const name of caseFolders) {
    it(`${name}: resolves as expected`, () => {
      const story = readStoryFile(join(ROOT, name, `${name}.ink`));
      expect({
        files: story.includes.files.map((f) => ({ path: f.path, line: f.line })),
        problems: story.includes.problems,
      }).toEqual(EXPECTED[name].resolve);
    });

    it(`${name}: checks as expected`, () => {
      const story = readStoryFile(join(ROOT, name, `${name}.ink`));
      const result = checkStorySource(story.source, story.includes);
      expect({
        compiled: result.compiled,
        diagnostics: result.diagnostics.map((d) => ({
          rule: d.rule,
          severity: d.severity,
          line: d.line,
          file: d.file ?? null,
        })),
      }).toEqual(EXPECTED[name].check);
    });
  }

  it("the escape attempt reads nothing from the folder next door", () => {
    // The target is real and would compile: only the folder rule refuses it.
    expect(statSync(join(ROOT, "basic/parts/scene.ink")).isFile()).toBe(true);
    const story = readStoryFile(join(ROOT, "escape/escape.ink"));
    expect(story.includes.files).toEqual([]);
    expect(JSON.stringify(story.includes)).not.toContain("A scene from an included file");
  });
});

// Cases git can't hold (links, invalid bytes, sizes) are built in a temp folder.
describe("conformance: INCLUDE cases built at test time", () => {
  const temp = mkdtempSync(join(tmpdir(), "include-cases-"));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));

  /** A story folder `name/` with `name.ink` holding the given INCLUDE lines. */
  function story(name: string, includeLines: string[]): { dir: string; main: string; source: string } {
    const dir = join(temp, name);
    mkdirSync(dir, { recursive: true });
    const source = [...includeLines, "-> start", "=== start ===", "Hi.", "-> END", ""].join("\n");
    writeFileSync(join(dir, `${name}.ink`), source);
    return { dir, main: `${name}.ink`, source };
  }
  const codes = (dir: string, main: string, source: string) =>
    resolveIncludesNode(dir, main, source).problems.map((p) => `${p.code}@${p.line}`);

  const outside = join(temp, "outside_secret.ink");
  writeFileSync(outside, "=== secret ===\nSECRET from outside the story folder.\n-> END\n");

  // Windows needs a privilege to create a link; the rule is the same there.
  const canLink = process.platform !== "win32";

  it.runIf(canLink)("a symbolic link to a file is refused, and its target is not read", () => {
    const s = story("link_file", ["INCLUDE chapter.ink"]);
    symlinkSync(outside, join(s.dir, "chapter.ink"));
    const resolved = resolveIncludesNode(s.dir, s.main, s.source);
    expect(resolved.files).toEqual([]);
    expect(resolved.problems.map((p) => p.code)).toEqual(["include-symlink"]);
    expect(JSON.stringify(resolved)).not.toContain("SECRET");
  });

  it.runIf(canLink)("a file reached through a linked folder is refused", () => {
    const elsewhere = join(temp, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "chapter.ink"), "=== c ===\nSECRET via a linked folder.\n-> END\n");
    const s = story("link_folder", ["INCLUDE parts/chapter.ink"]);
    symlinkSync(elsewhere, join(s.dir, "parts"));
    const resolved = resolveIncludesNode(s.dir, s.main, s.source);
    expect(resolved.files).toEqual([]);
    expect(resolved.problems.map((p) => p.code)).toEqual(["include-symlink"]);
    expect(JSON.stringify(resolved)).not.toContain("SECRET");
  });

  it.runIf(canLink)("a story FOLDER that is itself a link still loads its own files", () => {
    const real = story("real_story", ["INCLUDE chapter.ink"]);
    writeFileSync(join(real.dir, "chapter.ink"), "=== c ===\nFrom the chapter.\n-> END\n");
    // The link carries the story's name, so its main file is found by the usual rule.
    const linkParent = join(temp, "linked_stories");
    mkdirSync(linkParent, { recursive: true });
    const linked = join(linkParent, "real_story");
    symlinkSync(real.dir, linked);
    const resolved = resolveIncludesNode(linked, real.main, real.source);
    expect(resolved.problems).toEqual([]);
    expect(resolved.files.map((f) => f.path)).toEqual(["chapter.ink"]);
  });

  it("a file that isn't UTF-8 text is refused", () => {
    const s = story("not_utf8", ["INCLUDE chapter.ink"]);
    writeFileSync(join(s.dir, "chapter.ink"), Buffer.from([0x3d, 0x3d, 0x3d, 0xff, 0xfe, 0x0a]));
    expect(codes(s.dir, s.main, s.source)).toEqual(["include-not-utf8@1"]);
  });

  it("a file over the size limit is refused; one exactly at the limit loads", () => {
    const s = story("too_large", ["INCLUDE big.ink", "INCLUDE edge.ink"]);
    writeFileSync(join(s.dir, "big.ink"), "x".repeat(INCLUDE_LIMITS.maxFileBytes + 1));
    writeFileSync(join(s.dir, "edge.ink"), "x".repeat(INCLUDE_LIMITS.maxFileBytes));
    const resolved = resolveIncludesNode(s.dir, s.main, s.source);
    expect(resolved.problems.map((p) => `${p.code}@${p.line}`)).toEqual(["include-too-large@1"]);
    expect(resolved.files.map((f) => f.path)).toEqual(["edge.ink"]);
  });

  it("the story's .ink files together stay under the total limit", () => {
    const names = ["a", "b", "c", "d", "e"];
    const s = story("total_size", names.map((n) => `INCLUDE ${n}.ink`));
    for (const n of names) writeFileSync(join(s.dir, `${n}.ink`), "x".repeat(INCLUDE_LIMITS.maxFileBytes - 10));
    const resolved = resolveIncludesNode(s.dir, s.main, s.source);
    expect(resolved.problems.map((p) => p.code)).toEqual(["include-total-size"]);
    expect(resolved.problems[0].line).toBeNull();
  });

  it("more than the allowed number of INCLUDE lines is refused once, at the first one over", () => {
    const count = INCLUDE_LIMITS.maxFiles + 3;
    const s = story("too_many", Array.from({ length: count }, (_, i) => `INCLUDE c${i}.ink`));
    for (let i = 0; i < count; i++) writeFileSync(join(s.dir, `c${i}.ink`), `=== k${i} ===\nx\n-> END\n`);
    const resolved = resolveIncludesNode(s.dir, s.main, s.source);
    expect(resolved.files).toHaveLength(INCLUDE_LIMITS.maxFiles);
    expect(resolved.problems.map((p) => `${p.code}@${p.line}`)).toEqual([
      `include-too-many@${INCLUDE_LIMITS.maxFiles + 1}`,
    ]);
  });
});
