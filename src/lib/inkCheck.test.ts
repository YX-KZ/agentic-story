/**
 * Checker gates:
 * - audit parity: the TS port (inkAudit.ts) reports byte-identical findings
 *   to scripts/audit_ink.sh over EVERY story in the repo — the shell script
 *   stays the gate of record, the port can never drift;
 * - clean fixtures pass; a deliberately broken story fails with helpId
 *   diagnostics whose docs pages exist;
 * - exit-code policy.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { auditInkSource } from "./inkAudit";
import { checkStorySource, checkExitCode, formatCheckReport } from "./inkCheck";
import { readStoryFile } from "./inkIncludeNode";

const REPO_ROOT = join(__dirname, "..", "..");
const DOCS_ROOT = join(REPO_ROOT, "authoring-kit", "docs");

/** Every story's main file. */
function allStoryMainFiles(): string[] {
  const out: string[] = [];
  const storiesDir = join(REPO_ROOT, "stories");
  for (const name of readdirSync(storiesDir)) {
    const ink = join(storiesDir, name, `${name}.ink`);
    if (existsSync(ink)) out.push(ink);
  }
  return out;
}

/** Every `.ink` file of every story: the main files plus the files they INCLUDE. */
function allStoryFiles(): string[] {
  return allStoryMainFiles().flatMap((main) => [
    main,
    ...readStoryFile(main).includes.files.map((f) => join(dirname(main), f.path)),
  ]);
}

describe("inkAudit parity with scripts/audit_ink.sh", () => {
  it("reports identical findings over every story in the repo", () => {
    // Repo-relative paths: the script word-splits its file list, so an
    // absolute path under a home folder with a space would break it.
    const files = allStoryFiles().map((f) => relative(REPO_ROOT, f).split(sep).join("/"));
    const ours = files.flatMap((file) =>
      auditInkSource(readFileSync(join(REPO_ROOT, file), "utf-8")).map(
        (f) => `${file} ${f.scene}: beat+prose segment beat@${f.beatLine} prose@${f.proseLine}`,
      ),
    );
    // ONE shell for every story. Spawning `sh` per file cost ~30 ms each on
    // Windows (Git's MSYS2 runtime start-up, vs ~1-2 ms on macOS): 73 stories
    // took ~2.5 s idle and blew vitest's 5 s timeout under the full suite.
    const out = execFileSync("sh", ["scripts/audit_ink.sh", "--warn", ...files], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    });
    const shell = out.split("\n").filter((l) => l.includes("beat+prose segment"));
    expect(shell).toEqual(ours);
  }, 30_000);

  it("audits a multi-file story as a whole exactly as it audits each of its files", () => {
    // The shell script audits file by file; the checker audits the merged
    // story. A knot never spans files, so the two must agree, with every
    // finding of the whole-story audit landing in the right file.
    let multiFileStories = 0;
    for (const main of allStoryMainFiles()) {
      const story = readStoryFile(main);
      if (story.includes.files.length === 0) continue;
      multiFileStories++;
      const perFile = [
        ...auditInkSource(story.source).map((f) => `<main>:${f.beatLine}`),
        ...story.includes.files.flatMap((file) =>
          auditInkSource(file.content).map((f) => `${file.path}:${f.beatLine}`),
        ),
      ].sort();
      const whole = checkStorySource(story.source, story.includes)
        .diagnostics.filter((d) => d.rule === "beat-prose-segment")
        .map((d) => `${d.file ?? "<main>"}:${d.line}`)
        .sort();
      expect(whole, main).toEqual(perFile);
    }
    expect(multiFileStories).toBeGreaterThan(0);
  });

  it("the script's own story sweep finds the files of a multi-file story", () => {
    // With no arguments the script audits every .ink under stories/, so a
    // chapter in a subfolder is not skipped by the strict gate.
    const script = readFileSync(join(REPO_ROOT, "scripts/audit_ink.sh"), "utf-8");
    const sweep = script.split("\n").find((l) => l.includes("find stories"));
    expect(sweep).toBeDefined();
    expect(sweep).not.toContain("-maxdepth");
    const found = execFileSync(
      "sh",
      ["-c", sweep!.replace(/^\s*files=\$\(/, "").replace(/\)\s*$/, "")],
      { cwd: REPO_ROOT, encoding: "utf-8" },
    )
      .split("\n")
      .filter(Boolean)
      .sort();
    const expected = allStoryFiles()
      .map((f) => relative(REPO_ROOT, f).split(sep).join("/"))
      .sort();
    // The sweep may also find an .ink file nothing INCLUDEs (a lint finding
    // elsewhere); it must never miss one that is part of a story.
    expect(found).toEqual(expect.arrayContaining(expected));
  });

  it("never flags a conversation segment's narration (1.13) — both implementations", () => {
    const src = [
      "=== scored ===",
      "# speaker: vendor",
      "# max_exchanges: 2",
      "# beat: Ask for a poem.",
      "She lets the moment hang.",
      "-> once",
      "=== judged ===",
      "# speaker: vendor",
      "# llm_scoring: true",
      "# beat: Haggle.",
      "The cart sizzles.",
      "-> once",
      "=== once ===",
      "# speaker: vendor",
      "# max_exchanges: 0",
      "# beat: Say goodbye.",
      "She waves.",
      "-> END",
      "",
    ].join("\n");
    const ours = auditInkSource(src);
    expect(ours.map((f) => f.scene)).toEqual(["=== once ==="]);
    const dir = mkdtempSync(join(tmpdir(), "audit-conv-"));
    // Forward slashes: `sh` (Git's MSYS2 shell on Windows) eats the
    // backslashes of a C:\… path, so the script's report wouldn't match.
    const file = join(dir, "conv.ink").split(sep).join("/");
    writeFileSync(file, src);
    const out = execFileSync("sh", [join(REPO_ROOT, "scripts/audit_ink.sh"), "--warn", file], { encoding: "utf-8" });
    expect(out.split("\n").filter((l) => l.includes("beat+prose segment"))).toEqual(
      ours.map((f) => `${file} ${f.scene}: beat+prose segment beat@${f.beatLine} prose@${f.proseLine}`),
    );
  });
});

describe("checkStorySource", () => {
  it("passes a clean recipe fixture with zero diagnostics", () => {
    const source = readFileSync(
      join(REPO_ROOT, "stories", "recipe_capture_name", "recipe_capture_name.ink"),
      "utf-8",
    );
    const result = checkStorySource(source);
    expect(result.compiled).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(checkExitCode(result, true)).toBe(0);
  });

  it("fails a broken story with authored lines and resolvable helpIds", () => {
    const broken = [
      "=== broken ===",
      "# beat: hi",
      "# timer_duration: 10s",
      "Some prose here.",
      "-> missing",
    ].join("\n");
    const result = checkStorySource(broken);
    expect(result.compiled).toBe(false);
    expect(result.errors).toBeGreaterThan(0);
    expect(checkExitCode(result, false)).toBe(1);

    const suffix = result.diagnostics.find((d) => d.rule === "duration-suffix");
    expect(suffix?.line).toBe(3);
    const withHelp = result.diagnostics.filter((d) => d.helpId);
    expect(withHelp.length).toBeGreaterThan(0);
    for (const d of withHelp) {
      expect(existsSync(join(DOCS_ROOT, d.helpId!)), `missing ${d.helpId}`).toBe(true);
    }
  });

  it("warnings pass non-strict and fail strict", () => {
    const warned = [
      "=== scene ===",
      "# beat: speak",
      "Prose sharing the beat segment.",
      "-> END",
    ].join("\n");
    const result = checkStorySource(warned);
    expect(result.compiled).toBe(true);
    expect(result.warnings).toBeGreaterThan(0);
    expect(result.errors).toBe(0);
    expect(checkExitCode(result, false)).toBe(0);
    expect(checkExitCode(result, true)).toBe(1);
  });

  it("counts STUB lines without failing strict (structure pass)", () => {
    const structure = [
      "/*",
      "STUB: inside a block comment does not count",
      "*/",
      "=== scene ===",
      "STUB: the vendor greets the player.",
      "  STUB: indented still counts.",
      "Not a STUB: mid-line does not count.",
      "+ [Go to: ending] -> ending",
      "=== ending ===",
      "STUB: the story wraps up.",
      "-> END",
    ].join("\n");
    const result = checkStorySource(structure);
    expect(result.compiled).toBe(true);
    expect(result.stubs).toBe(3);
    expect(checkExitCode(result, true)).toBe(0);
    expect(formatCheckReport("s.ink", result, true)).toContain("3 STUB line(s) remain");
  });
});
