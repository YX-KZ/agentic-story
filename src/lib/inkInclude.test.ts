import { describe, expect, it } from "vitest";
import {
  INCLUDE_PROBLEM_CODES,
  checkIncludePath,
  describeIncludeProblem,
  formatIncludeProblem,
  hasIncludeLine,
  includeRuleFor,
  locateMergedLine,
  mergeIncludes,
  relocateMessageLines,
  scanMainIncludes,
  stripInkComments,
  type IncludeProblemCode,
  type StoryIncludeProblem,
} from "./inkInclude";
import { LINT_RULES } from "./inkLint";

function problem(code: IncludeProblemCode, fields: Partial<StoryIncludeProblem> = {}): StoryIncludeProblem {
  return {
    code,
    severity: code === "ink-file-not-included" ? "warning" : "error",
    line: null,
    path: null,
    file: null,
    detail: null,
    other_line: null,
    ...fields,
  };
}

describe("stripInkComments", () => {
  it("drops // comments and keeps the line count of /* */ blocks", () => {
    const text = "a // one\n/* two\nthree */ b\nc";
    const stripped = stripInkComments(text);
    expect(stripped.text).toBe("a \n\n b\nc");
    expect(stripped.text.split("\n")).toHaveLength(text.split("\n").length);
    expect(stripped.openBlock).toBe(false);
  });

  it("reports a block comment that never closes", () => {
    const stripped = stripInkComments("a\n/* open\nmore\n");
    expect(stripped.openBlock).toBe(true);
    expect(stripped.text).toBe("a\n\n\n");
  });

  it("is not string-aware, exactly like the compiler", () => {
    expect(stripInkComments('VAR url = "http://x"').text).toBe('VAR url = "http:');
  });
});

describe("hasIncludeLine", () => {
  it("is false for a story with no INCLUDE, and for a commented-out one", () => {
    expect(hasIncludeLine("=== a ===\nHi.\n-> END\n")).toBe(false);
    expect(hasIncludeLine("// INCLUDE a.ink\n/* INCLUDE b.ink */\n-> END\n")).toBe(false);
    expect(hasIncludeLine("The price INCLUDEs tax.\n")).toBe(false);
  });

  it("is true for anything the compiler would parse as an INCLUDE", () => {
    expect(hasIncludeLine("INCLUDE a.ink\n")).toBe(true);
    expect(hasIncludeLine("  \tINCLUDE a.ink\n")).toBe(true);
    expect(hasIncludeLine("INCLUDEa.ink\n")).toBe(true);
    expect(hasIncludeLine("=== k ===\nINCLUDED in the price.\n")).toBe(true);
  });
});

describe("checkIncludePath", () => {
  it("accepts plain relative .ink paths", () => {
    for (const path of ["a.ink", "chapters/one.ink", "a-b_c/d.e.ink", "w/x/y/z/deep.ink", "Chapter_2.ink"]) {
      expect(checkIncludePath(path, ["main.ink"]), path).toBeNull();
    }
  });

  it("names the first thing wrong with a path", () => {
    const code = (path: string) => checkIncludePath(path, ["main.ink", "story.ink"])?.code;
    expect(code('"a.ink"')).toBe("include-quoted");
    expect(code("'a.ink'")).toBe("include-quoted");
    expect(code("a\\b.ink")).toBe("include-backslash");
    expect(code("\\\\nas\\share\\a.ink")).toBe("include-network");
    expect(code("/a.ink")).toBe("include-absolute");
    expect(code("~/a.ink")).toBe("include-absolute");
    expect(code("C:/a.ink")).toBe("include-drive");
    expect(code("a.ink:stream")).toBe("include-drive");
    expect(code("a//b.ink")).toBe("include-slashes");
    expect(code("a/")).toBe("include-slashes");
    expect(code("../a.ink")).toBe("include-parent");
    expect(code("a/../b.ink")).toBe("include-parent");
    expect(code("./a.ink")).toBe("include-dot");
    expect(code(".a.ink")).toBe("include-hidden");
    expect(code("a/.b/c.ink")).toBe("include-hidden");
    expect(code("a b.ink")).toBe("include-chars");
    expect(code("é.ink")).toBe("include-chars");
    expect(code("a*.ink")).toBe("include-chars");
    expect(code("a.ink.")).toBe("include-chars");
    expect(code("a.txt")).toBe("include-not-ink");
    expect(code("a.INK")).toBe("include-not-ink");
    expect(code("a")).toBe("include-not-ink");
    expect(code("nul.ink")).toBe("include-reserved-name");
    expect(code("COM1.ink")).toBe("include-reserved-name");
    expect(code("a/b/c/d/e/f.ink")).toBe("include-too-deep");
    expect(code(`${"a".repeat(200)}.ink`)).toBe("include-too-deep");
    expect(code("main.ink")).toBe("include-entry-name");
    expect(code("STORY.ink")).toBe("include-entry-name");
    // An entry name is only reserved at the story root.
    expect(code("parts/main.ink")).toBeUndefined();
  });
});

describe("scanMainIncludes", () => {
  it("finds INCLUDE lines above the first knot, in order", () => {
    const source = "VAR a = 1\nINCLUDE one.ink\n  INCLUDE parts/two.ink // note\n\n=== k ===\nHi.\n";
    const scan = scanMainIncludes(source, []);
    expect(scan.problems).toEqual([]);
    expect(scan.directives).toEqual([
      { line: 2, path: "one.ink" },
      { line: 3, path: "parts/two.ink" },
    ]);
  });

  it("handles CRLF and a BOM", () => {
    const scan = scanMainIncludes("\ufeffINCLUDE one.ink\r\nINCLUDE two.ink\r\n=== k ===\r\n", []);
    expect(scan.directives).toEqual([
      { line: 1, path: "one.ink" },
      { line: 2, path: "two.ink" },
    ]);
  });
});

describe("mergeIncludes", () => {
  const MAIN = ["VAR a = 1", "INCLUDE one.ink", "INCLUDE two.ink", "-> start", "=== start ===", "Main.", "-> one_knot"].join("\n") + "\n";
  const ONE = ["// one", "VAR b = 2", "", "=== one_knot ===", "One.", "-> two_knot"].join("\n") + "\n";
  const TWO = ["=== two_knot ===", "Two.", "-> END"].join("\n") + "\n";
  const files = [
    { path: "one.ink", line: 2, content: ONE },
    { path: "two.ink", line: 3, content: TWO },
  ];

  it("returns a single-file story untouched, byte for byte", () => {
    const source = "\ufeff=== a ===\r\nHi.\r\n-> END";
    const merged = mergeIncludes(source, { files: [], problems: [] });
    expect(merged.source).toBe(source);
    expect(merged.segments).toBeNull();
    expect(merged.problems).toEqual([]);
    expect(mergeIncludes(source, undefined).source).toBe(source);
  });

  it("puts a file's declarations where its INCLUDE was and its knots after the main file", () => {
    const merged = mergeIncludes(MAIN, { files, problems: [] });
    expect(merged.problems).toEqual([]);
    expect(merged.source.split("\n")).toEqual([
      "VAR a = 1",
      "// one", // one.ink 1-3 replace the INCLUDE line
      "VAR b = 2",
      "",
      "", // two.ink has nothing above its knot: one blank line, still the main file's
      "-> start",
      "=== start ===",
      "Main.",
      "-> one_knot",
      "=== one_knot ===",
      "One.",
      "-> two_knot",
      "=== two_knot ===",
      "Two.",
      "-> END",
      "",
    ]);
    expect(merged.source).not.toMatch(/^\s*INCLUDE/m);
  });

  it("maps every merged line back to its file and line", () => {
    const { segments } = mergeIncludes(MAIN, { files, problems: [] });
    const at = (line: number) => locateMergedLine(segments, line);
    expect(at(1)).toEqual({ file: null, line: 1 });
    expect(at(2)).toEqual({ file: "one.ink", line: 1 });
    expect(at(3)).toEqual({ file: "one.ink", line: 2 });
    expect(at(5)).toEqual({ file: null, line: 3 }); // the second INCLUDE line itself
    expect(at(6)).toEqual({ file: null, line: 4 });
    expect(at(9)).toEqual({ file: null, line: 7 });
    expect(at(10)).toEqual({ file: "one.ink", line: 4 });
    expect(at(12)).toEqual({ file: "one.ink", line: 6 });
    expect(at(13)).toEqual({ file: "two.ink", line: 1 });
    expect(at(15)).toEqual({ file: "two.ink", line: 3 });
    // Past the end (a compiler "end of file" position) stays in the last file.
    expect(at(99)).toEqual({ file: "two.ink", line: 3 });
    expect(locateMergedLine(null, 7)).toEqual({ file: null, line: 7 });
  });

  it("rewrites line numbers in messages, keeping the main file's wording", () => {
    const { segments } = mergeIncludes(MAIN, { files, problems: [] });
    expect(relocateMessageLines("ERROR: line 8: bad", segments)).toBe("ERROR: line 6: bad");
    expect(relocateMessageLines("ERROR: line 11: bad", segments)).toBe("ERROR: 'one.ink' line 5: bad");
    expect(relocateMessageLines("WARNING: line 14: x (see line 1)", segments)).toBe(
      "WARNING: 'two.ink' line 2: x (see line 1)",
    );
    expect(relocateMessageLines("ERROR: line 3 (in framework-injected preamble): x", segments)).toBe(
      "ERROR: line 3 (in framework-injected preamble): x",
    );
    expect(relocateMessageLines("ERROR: line 8: bad", null)).toBe("ERROR: line 8: bad");
  });

  it("normalizes CRLF and a BOM in every file when it merges", () => {
    const merged = mergeIncludes(`\ufeff${MAIN.replace(/\n/g, "\r\n")}`, {
      files: files.map((f) => ({ ...f, content: `\ufeff${f.content.replace(/\n/g, "\r\n")}` })),
      problems: [],
    });
    expect(merged.source).toBe(mergeIncludes(MAIN, { files, problems: [] }).source);
    expect(merged.source).not.toContain("\r");
    expect(merged.source).not.toContain("\ufeff");
  });

  it("merges nothing when any INCLUDE has an error", () => {
    const merged = mergeIncludes(MAIN, {
      files: [files[0]],
      problems: [problem("include-missing", { line: 3, path: "two.ink" })],
    });
    expect(merged.source).toBe(MAIN);
    expect(merged.segments).toBeNull();
    expect(merged.problems.map((p) => p.code)).toEqual(["include-missing"]);
  });

  it("keeps a single-file story byte-identical when the host only has a warning", () => {
    const source = "=== a ===\nHi.\n-> END\n";
    const merged = mergeIncludes(source, {
      files: [],
      problems: [problem("ink-file-not-included", { file: "old.ink" })],
    });
    expect(merged.source).toBe(source);
    expect(merged.segments).toBeNull();
    expect(merged.problems).toHaveLength(1);
  });

  describe("refuses to load when the host and its own scan disagree", () => {
    const codes = (m: ReturnType<typeof mergeIncludes>) => m.problems.map((p) => `${p.code}@${p.line}`);

    it("an INCLUDE line and no included files at all", () => {
      expect(codes(mergeIncludes(MAIN, undefined))).toEqual(["include-not-loaded@2", "include-not-loaded@3"]);
      expect(mergeIncludes(MAIN, null).source).toBe(MAIN);
    });

    it("an INCLUDE line the host said nothing about", () => {
      expect(codes(mergeIncludes(MAIN, { files: [files[0]], problems: [] }))).toEqual(["include-internal@3"]);
    });

    it("a file delivered for a line that has no INCLUDE", () => {
      const extra = { path: "three.ink", line: 4, content: "=== three ===\nx\n-> END\n" };
      expect(codes(mergeIncludes(MAIN, { files: [...files, extra], problems: [] }))).toEqual(["include-internal@4"]);
    });

    it("a file delivered under a different path than the line names", () => {
      const renamed = [{ ...files[0], path: "secrets.ink" }, files[1]];
      expect(codes(mergeIncludes(MAIN, { files: renamed, problems: [] }))).toEqual([
        "include-internal@2",
        "include-internal@2",
      ]);
    });

    it("a file delivered under a path the rules don't allow", () => {
      const main = "INCLUDE ../x.ink\n=== k ===\nHi.\n-> END\n";
      const merged = mergeIncludes(main, {
        files: [{ path: "../x.ink", line: 1, content: "=== x ===\nSECRET\n-> END\n" }],
        problems: [],
      });
      expect(codes(merged)).toEqual(["include-internal@1", "include-internal@1"]);
      expect(merged.source).not.toContain("SECRET");
    });

    it("a file delivered for an INCLUDE below the first knot", () => {
      const main = "=== k ===\nHi.\nINCLUDE x.ink\n-> END\n";
      const merged = mergeIncludes(main, {
        files: [{ path: "x.ink", line: 3, content: "=== x ===\nSECRET\n-> END\n" }],
        problems: [],
      });
      expect(merged.problems.every((p) => p.code === "include-internal")).toBe(true);
      expect(merged.source).not.toContain("SECRET");
    });
  });

  it("applies the content rules to each included file", () => {
    const bad = (content: string) =>
      mergeIncludes("INCLUDE one.ink\n-> k\n", { files: [{ path: "one.ink", line: 1, content }], problems: [] })
        .problems.map((p) => `${p.code}@${p.file}:${p.line}${p.detail ? `(${p.detail})` : ""}`);

    expect(bad("=== k ===\nHi.\n-> END\n")).toEqual([]);
    expect(bad("VAR x = 1\nCONST Y = 2\nLIST l = a, b\nEXTERNAL f(a)\nSTORY_STAT s = 0\n\n=== k ===\nHi.\n-> END\n")).toEqual([]);
    expect(bad("Hello.\n-> k\n=== k ===\nHi.\n-> END\n")).toEqual(["include-header-content@one.ink:1"]);
    expect(bad("# title: x\n=== k ===\nHi.\n-> END\n")).toEqual(["include-header-content@one.ink:1"]);
    expect(bad("INCLUDE two.ink\n=== k ===\nHi.\n-> END\n")).toEqual(["include-nested@one.ink:1"]);
    expect(bad("=== k ===\nINCLUDEd in the price.\n-> END\n")).toEqual(["include-nested@one.ink:2"]);
    expect(bad("/*\nSTYLES:\n  x:\n    color: fff\n*/\n=== k ===\nHi.\n-> END\n")).toEqual([
      "include-block@one.ink:1(STYLES)",
    ]);
    expect(bad("VAR _agentic_ink_schema = \"2.0\"\n=== k ===\nHi.\n-> END\n")).toEqual([
      "include-metadata@one.ink:1(_agentic_ink_schema)",
    ]);
    // A framework VAR that is not story metadata is fine in any file.
    expect(bad("VAR _player_name = \"\"\nVAR _direction_guard = \"\"\n=== k ===\nHi.\n-> END\n")).toEqual([]);
    expect(bad("=== k ===\nHi.\n-> END\n/* open")).toEqual(["include-open-comment@one.ink:null"]);
    // A commented-out INCLUDE or block is not one.
    expect(bad("// INCLUDE two.ink\n/* INCLUDE three.ink */\n=== k ===\nHi.\n-> END\n")).toEqual([]);
  });

  it("refuses a main file that ends inside a comment (it would swallow the included knots)", () => {
    const merged = mergeIncludes("INCLUDE one.ink\n-> k\n/* open\n", {
      files: [{ path: "one.ink", line: 1, content: "=== k ===\nHi.\n-> END\n" }],
      problems: [],
    });
    expect(merged.problems.map((p) => `${p.code}@${p.file}`)).toEqual(["include-open-comment@null"]);
  });
});

describe("messages", () => {
  // The exact sentence for every code. An author (or an agent) reads these
  // and nothing else, so a wording change is a deliberate edit here.
  const MESSAGES: Record<IncludeProblemCode, [Partial<StoryIncludeProblem>, string]> = {
    "include-empty": [{ line: 3 }, "ERROR: line 3: INCLUDE needs a space and a file name, for example: INCLUDE chapters/one.ink"],
    "include-quoted": [{ line: 3, path: '"a.ink"' }, 'ERROR: line 3: INCLUDE "a.ink": write the path without quotes.'],
    "include-backslash": [{ line: 3, path: "a\\b.ink" }, "ERROR: line 3: INCLUDE a\\b.ink: use forward slashes (/). Backslashes don't work on every OS."],
    "include-network": [{ line: 3, path: "\\\\nas\\a.ink" }, "ERROR: line 3: INCLUDE \\\\nas\\a.ink: network paths aren't allowed."],
    "include-absolute": [{ line: 3, path: "/a.ink" }, "ERROR: line 3: INCLUDE /a.ink: the path must be relative to the story folder. Absolute paths aren't allowed."],
    "include-drive": [{ line: 3, path: "C:/a.ink" }, 'ERROR: line 3: INCLUDE C:/a.ink: drive letters and ":" aren\'t allowed.'],
    "include-slashes": [{ line: 3, path: "a//b.ink" }, 'ERROR: line 3: INCLUDE a//b.ink: remove the doubled or trailing "/".'],
    "include-parent": [{ line: 3, path: "../a.ink" }, 'ERROR: line 3: INCLUDE ../a.ink: ".." isn\'t allowed. An included file must be inside this story\'s folder.'],
    "include-dot": [{ line: 3, path: "./a.ink" }, 'ERROR: line 3: INCLUDE ./a.ink: write the path without "./".'],
    "include-hidden": [{ line: 3, path: ".a.ink" }, 'ERROR: line 3: INCLUDE .a.ink: files and folders that start with "." can\'t be included.'],
    "include-chars": [{ line: 3, path: "a b.ink" }, 'ERROR: line 3: INCLUDE a b.ink: file names may use letters, digits, "_", "-" and "." only, and can\'t end with ".".'],
    "include-not-ink": [{ line: 3, path: "a.txt" }, 'ERROR: line 3: INCLUDE a.txt: only .ink files can be included (lowercase ".ink").'],
    "include-reserved-name": [{ line: 3, path: "con.ink", detail: "con.ink" }, 'ERROR: line 3: INCLUDE con.ink: "con.ink" is a reserved file name on Windows.'],
    "include-too-deep": [{ line: 3, path: "a/b/c/d/e/f.ink" }, "ERROR: line 3: INCLUDE a/b/c/d/e/f.ink: at most 4 folder levels and 200 characters."],
    "include-entry-name": [{ line: 3, path: "main.ink", detail: "main.ink" }, 'ERROR: line 3: INCLUDE main.ink: "main.ink" is a main-file name. Rename the included file.'],
    "include-position": [{ line: 9 }, "ERROR: line 9: INCLUDE must be at the top of the main file, above the first knot. If this line is story text, don't start it with the word INCLUDE."],
    "include-nested": [{ file: "a.ink", line: 2 }, "ERROR: 'a.ink' line 2: INCLUDE is only allowed in the story's main file. Move this line there. If it is story text, don't start it with the word INCLUDE."],
    "include-duplicate": [{ line: 4, path: "a.ink", detail: "a.ink", other_line: 3 }, "ERROR: line 4: INCLUDE a.ink: already included on line 3."],
    "include-case-clash": [{ line: 4, path: "A.ink", detail: "a.ink", other_line: 3 }, 'ERROR: line 4: INCLUDE A.ink: differs from "a.ink" (line 3) only by upper/lower case. That breaks on macOS and Windows.'],
    "include-missing": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: no such file in the story folder."],
    "include-case": [{ line: 3, path: "a.ink", detail: "A.ink" }, 'ERROR: line 3: INCLUDE a.ink: the file on disk is named "A.ink". Names must match exactly, including upper/lower case.'],
    "include-symlink": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: is a symbolic link, or is reached through one. Copy the file into the story folder."],
    "include-not-file": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: isn't a regular file."],
    "include-outside": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: resolves outside the story folder. Not loaded."],
    "include-not-utf8": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: isn't UTF-8 text."],
    "include-unreadable": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: couldn't be read."],
    "include-too-large": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: is larger than 1 MB."],
    "include-total-size": [{}, "ERROR: The story's .ink files total more than 4 MB."],
    "include-too-many": [{ line: 104 }, "ERROR: line 104: More than 100 INCLUDE lines."],
    "include-header-content": [{ file: "a.ink", line: 2 }, "ERROR: 'a.ink' line 2: Above its first knot, an included file can only have VAR, CONST, LIST, EXTERNAL and STORY_STAT lines. Move this line into a knot."],
    "include-block": [{ file: "a.ink", line: 1, detail: "CHARACTERS" }, "ERROR: 'a.ink' line 1: The CHARACTERS block belongs in the main file."],
    "include-metadata": [{ file: "a.ink", line: 1, detail: "_title" }, "ERROR: 'a.ink' line 1: VAR _title belongs in the main file. The launcher reads it there."],
    "include-open-comment": [{ file: "a.ink" }, "ERROR: 'a.ink': The file ends inside a /* comment. Close it with */."],
    "include-not-loaded": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: the included file wasn't given to the compiler. Check the story from its main file in its folder."],
    "include-internal": [{ line: 3, path: "a.ink" }, "ERROR: line 3: INCLUDE a.ink: the loader and the compiler disagree about this story's files (internal error). Not loaded."],
    "ink-file-not-included": [{ file: "old.ink" }, "WARNING: old.ink is in the story folder but no INCLUDE names it. Its knots aren't part of the story."],
  };

  it("has one sentence per code", () => {
    expect(Object.keys(MESSAGES).sort()).toEqual([...INCLUDE_PROBLEM_CODES].sort());
    for (const code of INCLUDE_PROBLEM_CODES) {
      const [fields, expected] = MESSAGES[code];
      expect(formatIncludeProblem(problem(code, fields)), code).toBe(expected);
    }
  });

  it("never shows an absolute path or file content: only what the author wrote", () => {
    for (const code of INCLUDE_PROBLEM_CODES) {
      const text = describeIncludeProblem(problem(code, { path: "parts/a.ink", file: "parts/a.ink", line: 1 }));
      expect(text).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\/);
    }
  });

  it("files every code under a checker rule that has a docs page", () => {
    for (const code of INCLUDE_PROBLEM_CODES) {
      expect(LINT_RULES as readonly string[], code).toContain(includeRuleFor(code));
    }
  });
});
