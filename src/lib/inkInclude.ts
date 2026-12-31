/**
 * Multi-file stories: `INCLUDE <path>` in a story's main `.ink` file.
 *
 * The vendored compiler never sees an INCLUDE. A host resolves and reads the
 * files first (Rust in the app and the shipped checker; `inkIncludeNode.ts`
 * under vitest and `pnpm ink:check`), and `mergeIncludes` here turns the main
 * file plus the included files into ONE source string with a line → file
 * map. The preprocessor, lint, audit and compiler then run on that one string
 * exactly as they do for a single-file story.
 *
 * Rules (the narrowest useful set; loosening later is additive):
 * - INCLUDE lines live in the main file only, above its first knot.
 * - A path is relative to the story folder, uses `/`, ASCII names and ends in
 *   `.ink`; it can't leave the folder.
 * - Above its first knot an included file holds only declarations (`VAR`,
 *   `CONST`, `LIST`, `EXTERNAL`, `STORY_STAT`), comments and blank lines.
 * - The CHARACTERS / STYLES / THEMES / WHEELS blocks and the story metadata
 *   VARs belong in the main file (the launcher reads them there).
 *
 * This file is pure: no filesystem access. The JS side of the app and of the
 * shipped checker can only use the file contents the host handed over.
 */

import { STORY_METADATA_VARS } from "./inkTagRegistry";

/** Limits. The Rust resolver (`src-tauri/checker/src/include.rs`) holds the same numbers. */
export const INCLUDE_LIMITS = {
  /** INCLUDE lines per story. */
  maxFiles: 100,
  /** Bytes per included file (1 MiB). */
  maxFileBytes: 1024 * 1024,
  /** Bytes for the main file plus every included file (4 MiB). */
  maxTotalBytes: 4 * 1024 * 1024,
  /** Folder levels below the story folder. */
  maxFolders: 4,
  /** Characters in one INCLUDE path. */
  maxPathLength: 200,
} as const;

/** Every problem code a host or the merge can report. */
export const INCLUDE_PROBLEM_CODES = [
  // Path form (checked on the text, before the disk is touched).
  "include-empty",
  "include-quoted",
  "include-backslash",
  "include-network",
  "include-absolute",
  "include-drive",
  "include-slashes",
  "include-parent",
  "include-dot",
  "include-hidden",
  "include-chars",
  "include-not-ink",
  "include-reserved-name",
  "include-too-deep",
  "include-entry-name",
  // Placement.
  "include-position",
  "include-nested",
  "include-duplicate",
  "include-case-clash",
  // Disk.
  "include-missing",
  "include-case",
  "include-symlink",
  "include-not-file",
  "include-outside",
  "include-not-utf8",
  "include-unreadable",
  // Limits.
  "include-too-large",
  "include-total-size",
  "include-too-many",
  // Content of an included file.
  "include-header-content",
  "include-block",
  "include-metadata",
  "include-open-comment",
  // Host problems.
  "include-not-loaded",
  "include-internal",
  // Warning.
  "ink-file-not-included",
] as const;

export type IncludeProblemCode = (typeof INCLUDE_PROBLEM_CODES)[number];

/** The checker rule (one docs page each) a problem code is reported under. */
export type IncludeRule =
  | "include-path"
  | "include-placement"
  | "include-not-found"
  | "include-outside-story"
  | "include-limits"
  | "include-file-content"
  | "include-not-loaded"
  | "ink-file-not-included";

const RULE_FOR_CODE: Record<IncludeProblemCode, IncludeRule> = {
  "include-empty": "include-path",
  "include-quoted": "include-path",
  "include-backslash": "include-path",
  "include-network": "include-path",
  "include-absolute": "include-path",
  "include-drive": "include-path",
  "include-slashes": "include-path",
  "include-parent": "include-path",
  "include-dot": "include-path",
  "include-hidden": "include-path",
  "include-chars": "include-path",
  "include-not-ink": "include-path",
  "include-reserved-name": "include-path",
  "include-too-deep": "include-path",
  "include-entry-name": "include-path",
  "include-position": "include-placement",
  "include-nested": "include-placement",
  "include-duplicate": "include-placement",
  "include-case-clash": "include-placement",
  "include-missing": "include-not-found",
  "include-case": "include-not-found",
  "include-not-file": "include-not-found",
  "include-not-utf8": "include-not-found",
  "include-unreadable": "include-not-found",
  "include-symlink": "include-outside-story",
  "include-outside": "include-outside-story",
  "include-too-large": "include-limits",
  "include-total-size": "include-limits",
  "include-too-many": "include-limits",
  "include-header-content": "include-file-content",
  "include-block": "include-file-content",
  "include-metadata": "include-file-content",
  "include-open-comment": "include-file-content",
  "include-not-loaded": "include-not-loaded",
  "include-internal": "include-not-loaded",
  "ink-file-not-included": "ink-file-not-included",
};

export function includeRuleFor(code: IncludeProblemCode): IncludeRule {
  return RULE_FOR_CODE[code] ?? "include-not-loaded";
}

/** One included file, as the host read it. */
export interface StoryIncludeFile {
  /** The path exactly as written after `INCLUDE`, relative to the story folder. */
  path: string;
  /** 1-based line of the INCLUDE in the main file. */
  line: number;
  content: string;
}

export interface StoryIncludeProblem {
  code: IncludeProblemCode;
  severity: "error" | "warning";
  /** 1-based line in `file` (in the main file when `file` is null). */
  line: number | null;
  /** The INCLUDE path as the author wrote it, when the problem is about one. */
  path: string | null;
  /** The included file the problem is IN; null = the main file. */
  file: string | null;
  /** Code-specific extra: the other path, the name on disk, a VAR name, an error kind. */
  detail: string | null;
  /** Code-specific line reference (the earlier INCLUDE of a duplicate). */
  other_line: number | null;
}

/** What a host hands to the compiler for one story. */
export interface StoryIncludes {
  files: StoryIncludeFile[];
  problems: StoryIncludeProblem[];
}

function problem(
  code: IncludeProblemCode,
  fields: Partial<Omit<StoryIncludeProblem, "code">> = {},
): StoryIncludeProblem {
  return {
    code,
    severity: code === "ink-file-not-included" ? "warning" : "error",
    line: fields.line ?? null,
    path: fields.path ?? null,
    file: fields.file ?? null,
    detail: fields.detail ?? null,
    other_line: fields.other_line ?? null,
  };
}

// ── Comment stripping ────────────────────────────────────────────────────────

/**
 * Remove comments the way the vendored compiler's `CommentEliminator` does:
 * `//` to the end of the line, and `/* … *\/` blocks replaced by the newlines
 * they contained, so line numbers stay the same. Like the compiler, it does
 * not know about string literals. `openBlock` is true when the text ends
 * inside a block comment.
 */
export function stripInkComments(text: string): { text: string; openBlock: boolean } {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const body = end === -1 ? text.slice(i + 2) : text.slice(i + 2, end);
      for (const ch of body) if (ch === "\n") out += "\n";
      if (end === -1) return { text: out, openBlock: true };
      i = end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return { text: out, openBlock: false };
}

/** Strip a BOM and turn CRLF (or a lone CR) into LF. Line count is unchanged. */
export function normalizeInkText(text: string): string {
  const noBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return noBom.replace(/\r\n?/g, "\n");
}

/**
 * A line the compiler would parse as an INCLUDE statement. No word boundary
 * after the keyword, exactly like the compiler: `INCLUDEfoo.ink` and a prose
 * line that starts with the word are both caught, so neither can reach it.
 */
const INCLUDE_LINE = /^[ \t]*INCLUDE(.*)$/;
/** A knot header (`== name`, `=== name ===`). One `=` is a stitch. */
const KNOT_HEADER = /^[ \t]*={2,}/;

interface IncludeCandidate {
  /** 1-based line. */
  line: number;
  /** Text after the keyword, untrimmed. */
  rest: string;
  /** True when the line is above the file's first knot (or the file has none). */
  aboveFirstKnot: boolean;
}

interface ScannedFile {
  /** Comment-stripped lines. */
  lines: string[];
  /** 0-based index of the first knot header, or -1. */
  firstKnot: number;
  openBlock: boolean;
  candidates: IncludeCandidate[];
}

function scanFile(normalized: string): ScannedFile {
  const stripped = stripInkComments(normalized);
  const lines = stripped.text.split("\n");
  const firstKnot = lines.findIndex((l) => KNOT_HEADER.test(l));
  const candidates: IncludeCandidate[] = [];
  lines.forEach((line, i) => {
    const m = INCLUDE_LINE.exec(line);
    if (m) {
      candidates.push({
        line: i + 1,
        rest: m[1],
        aboveFirstKnot: firstKnot === -1 || i < firstKnot,
      });
    }
  });
  return { lines, firstKnot, openBlock: stripped.openBlock, candidates };
}

/** The path a candidate names, or null when it names none. */
function candidatePath(rest: string): string | null {
  if (rest === "" || !/^[ \t]/.test(rest)) return null;
  // Spaces and tabs only, as the compiler trims them (and as the Rust scan does).
  const path = rest.replace(/^[ \t]+|[ \t]+$/g, "");
  return path === "" ? null : path;
}

// ── Path grammar ─────────────────────────────────────────────────────────────

const WINDOWS_DEVICE_NAMES = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

/**
 * Check the FORM of an INCLUDE path (no disk access). Returns the first
 * failing code, or null. `entryNames` are the lowercase main-file names this
 * story folder could use; an included file can't be called one of them.
 */
export function checkIncludePath(
  path: string,
  entryNames: readonly string[] = [],
): { code: IncludeProblemCode; detail: string | null } | null {
  const fail = (code: IncludeProblemCode, detail: string | null = null) => ({ code, detail });
  if (path.startsWith('"') || path.startsWith("'")) return fail("include-quoted");
  if (path.startsWith("\\\\")) return fail("include-network");
  if (path.includes("\\")) return fail("include-backslash");
  if (path.startsWith("//")) return fail("include-network");
  if (path.startsWith("/") || path.startsWith("~")) return fail("include-absolute");
  if (path.includes(":")) return fail("include-drive");
  const segments = path.split("/");
  if (segments.some((s) => s === "")) return fail("include-slashes");
  if (segments.some((s) => s === "..")) return fail("include-parent");
  if (segments.some((s) => s === ".")) return fail("include-dot");
  if (segments.some((s) => s.startsWith("."))) return fail("include-hidden");
  if (segments.some((s) => !/^[A-Za-z0-9_.-]+$/.test(s) || s.endsWith("."))) {
    return fail("include-chars");
  }
  const last = segments[segments.length - 1];
  if (!last.endsWith(".ink") || last.length <= ".ink".length) return fail("include-not-ink");
  for (const segment of segments) {
    const stem = segment.split(".")[0].toLowerCase();
    if (WINDOWS_DEVICE_NAMES.has(stem)) return fail("include-reserved-name", segment);
  }
  if (segments.length - 1 > INCLUDE_LIMITS.maxFolders || path.length > INCLUDE_LIMITS.maxPathLength) {
    return fail("include-too-deep");
  }
  if (segments.length === 1 && entryNames.includes(last.toLowerCase())) {
    return fail("include-entry-name", last);
  }
  return null;
}

/** The lowercase main-file names of a story folder, plus the main file actually used. */
export function entryFileNames(storyFolderName: string, mainFileName: string): string[] {
  return [
    ...new Set([
      mainFileName.toLowerCase(),
      `${storyFolderName.toLowerCase()}.ink`,
      "main.ink",
      "story.ink",
    ]),
  ];
}

export interface IncludeDirective {
  /** 1-based line of the INCLUDE in the main file. */
  line: number;
  path: string;
}

/**
 * Scan a main file for INCLUDE lines and apply every rule that needs no disk:
 * placement, path form, duplicates, the count limit. A host then runs its
 * filesystem checks on `directives`. The Rust resolver implements the same
 * scan; `includeCases.json` pins the two to each other.
 */
export function scanMainIncludes(
  mainSource: string,
  entryNames: readonly string[],
): { directives: IncludeDirective[]; problems: StoryIncludeProblem[] } {
  const scanned = scanFile(normalizeInkText(mainSource));
  const directives: IncludeDirective[] = [];
  const problems: StoryIncludeProblem[] = [];
  const byLowerPath = new Map<string, IncludeDirective>();
  let reportedTooMany = false;

  for (const candidate of scanned.candidates) {
    const line = candidate.line;
    if (!candidate.aboveFirstKnot) {
      problems.push(problem("include-position", { line }));
      continue;
    }
    const path = candidatePath(candidate.rest);
    if (path === null) {
      problems.push(problem("include-empty", { line }));
      continue;
    }
    const formError = checkIncludePath(path, entryNames);
    if (formError) {
      problems.push(problem(formError.code, { line, path, detail: formError.detail }));
      continue;
    }
    const earlier = byLowerPath.get(path.toLowerCase());
    if (earlier) {
      problems.push(
        problem(earlier.path === path ? "include-duplicate" : "include-case-clash", {
          line,
          path,
          detail: earlier.path,
          other_line: earlier.line,
        }),
      );
      continue;
    }
    if (directives.length >= INCLUDE_LIMITS.maxFiles) {
      if (!reportedTooMany) problems.push(problem("include-too-many", { line }));
      reportedTooMany = true;
      continue;
    }
    const directive = { line, path };
    byLowerPath.set(path.toLowerCase(), directive);
    directives.push(directive);
  }
  return { directives, problems };
}

/** True when the source has a line the compiler would parse as an INCLUDE. */
export function hasIncludeLine(source: string): boolean {
  // Cheap pre-test so a single-file story never pays for the comment strip.
  if (!/^[ \t]*INCLUDE/m.test(source)) return false;
  return scanFile(normalizeInkText(source)).candidates.length > 0;
}

// ── Content rules for an included file ───────────────────────────────────────

const HEADER_DECLARATION = /^[ \t]*(VAR|CONST|LIST|EXTERNAL|STORY_STAT)\b/;
const FRAMEWORK_BLOCK = /\/\*[ \t]*\n[ \t]*(CHARACTERS|STYLES|THEMES|WHEELS):/g;
const VAR_DECLARATION = /^[ \t]*VAR[ \t]+([A-Za-z_]\w*)/;
const METADATA_VAR_NAMES: ReadonlySet<string> = new Set(STORY_METADATA_VARS.map((v) => v.name));

function checkIncludedFileContent(
  path: string,
  normalized: string,
  scanned: ScannedFile,
): StoryIncludeProblem[] {
  const problems: StoryIncludeProblem[] = [];
  if (scanned.openBlock) problems.push(problem("include-open-comment", { file: path }));

  for (const candidate of scanned.candidates) {
    problems.push(problem("include-nested", { file: path, line: candidate.line }));
  }

  // Only the first offending header line: one message says what to move.
  const headerEnd = scanned.firstKnot === -1 ? scanned.lines.length : scanned.firstKnot;
  for (let i = 0; i < headerEnd; i++) {
    const line = scanned.lines[i];
    if (line.trim() === "" || HEADER_DECLARATION.test(line) || INCLUDE_LINE.test(line)) continue;
    problems.push(problem("include-header-content", { file: path, line: i + 1 }));
    break;
  }

  FRAMEWORK_BLOCK.lastIndex = 0;
  let block: RegExpExecArray | null;
  while ((block = FRAMEWORK_BLOCK.exec(normalized)) !== null) {
    const line = normalized.slice(0, block.index).split("\n").length;
    problems.push(problem("include-block", { file: path, line, detail: block[1] }));
  }

  scanned.lines.forEach((line, i) => {
    const m = VAR_DECLARATION.exec(line);
    if (m && METADATA_VAR_NAMES.has(m[1])) {
      problems.push(problem("include-metadata", { file: path, line: i + 1, detail: m[1] }));
    }
  });
  return problems;
}

// ── Merge ────────────────────────────────────────────────────────────────────

/** A run of consecutive merged lines that came from one file. */
export interface MergeSegment {
  /** 1-based first line in the merged source. */
  mergedStart: number;
  count: number;
  /** Included file path; null = the main file. */
  file: string | null;
  /** 1-based first line in that file. */
  fileStart: number;
}

export interface MergeResult {
  /** The source to preprocess and compile. The input, untouched, for a single-file story. */
  source: string;
  /** Line map of the merged source; null for a single-file story (identity). */
  segments: MergeSegment[] | null;
  /** Host problems plus the content problems found here. */
  problems: StoryIncludeProblem[];
}

/**
 * Merge a main file and its included files into one source.
 *
 * Each INCLUDE line is replaced by the lines its file has above the first
 * knot (declarations only), and the file's knots are appended after the main
 * file. That is where stock Ink puts them too, so a story that follows the
 * rules compiles the same there.
 *
 * The merge does its own scan of the main file and compares it with what the
 * host delivered. An INCLUDE line the host did not account for, or a file the
 * host delivered for a line that has no INCLUDE, is `include-internal`: the
 * story does not load on a disagreement.
 *
 * With any error, nothing is merged: `source` is the main file and the caller
 * reports `problems` instead of compiling.
 */
export function mergeIncludes(
  mainSource: string,
  includes: StoryIncludes | null | undefined,
): MergeResult {
  const hostFiles = includes?.files ?? [];
  const hostProblems = includes?.problems ?? [];
  if (hostFiles.length === 0 && hostProblems.length === 0 && !hasIncludeLine(mainSource)) {
    return { source: mainSource, segments: null, problems: [] };
  }

  const main = normalizeInkText(mainSource);
  const scannedMain = scanFile(main);
  const problems: StoryIncludeProblem[] = [...hostProblems];

  // Cross-check the host against this scan, line by line.
  const fileByLine = new Map<number, StoryIncludeFile>();
  for (const file of hostFiles) {
    const candidate = scannedMain.candidates.find((c) => c.line === file.line);
    const agrees =
      candidate !== undefined &&
      candidate.aboveFirstKnot &&
      candidatePath(candidate.rest) === file.path &&
      checkIncludePath(file.path) === null &&
      !fileByLine.has(file.line) &&
      ![...fileByLine.values()].some((f) => f.path.toLowerCase() === file.path.toLowerCase());
    if (!agrees) {
      problems.push(problem("include-internal", { line: file.line, path: file.path }));
      continue;
    }
    fileByLine.set(file.line, file);
  }
  for (const candidate of scannedMain.candidates) {
    if (fileByLine.has(candidate.line)) continue;
    const reported = hostProblems.some((p) => p.file === null && p.line === candidate.line);
    if (reported) continue;
    const path = candidatePath(candidate.rest);
    problems.push(
      problem(includes ? "include-internal" : "include-not-loaded", { line: candidate.line, path }),
    );
  }
  if (scannedMain.openBlock && fileByLine.size > 0) {
    problems.push(problem("include-open-comment"));
  }

  // Content rules, per included file.
  const prepared = [...fileByLine.values()]
    .sort((a, b) => a.line - b.line)
    .map((file) => {
      const normalized = normalizeInkText(file.content);
      const scanned = scanFile(normalized);
      problems.push(...checkIncludedFileContent(file.path, normalized, scanned));
      const lines = normalized.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const headerEnd = scanned.firstKnot === -1 ? lines.length : Math.min(scanned.firstKnot, lines.length);
      return { file, lines, headerEnd };
    });

  // Errors: nothing is merged. No files (only a warning about an unused
  // .ink file, say): the story is single-file and stays byte-identical.
  if (problems.some((p) => p.severity === "error") || prepared.length === 0) {
    return { source: mainSource, segments: null, problems };
  }

  const out: string[] = [];
  const segments: MergeSegment[] = [];
  const emit = (file: string | null, fileLine: number, text: string) => {
    out.push(text);
    const last = segments[segments.length - 1];
    if (last && last.file === file && last.fileStart + last.count === fileLine) {
      last.count++;
    } else {
      segments.push({ mergedStart: out.length, count: 1, file, fileStart: fileLine });
    }
  };

  const mainLines = main.split("\n");
  if (mainLines[mainLines.length - 1] === "") mainLines.pop();
  const preparedByLine = new Map(prepared.map((p) => [p.file.line, p]));
  mainLines.forEach((text, i) => {
    const included = preparedByLine.get(i + 1);
    if (!included) {
      emit(null, i + 1, text);
      return;
    }
    // The INCLUDE line becomes the file's declarations (possibly none). A
    // file with no declarations leaves one blank line, attributed to the
    // INCLUDE line itself, so the main file keeps a line to point at.
    if (included.headerEnd === 0) {
      emit(null, i + 1, "");
      return;
    }
    for (let j = 0; j < included.headerEnd; j++) emit(included.file.path, j + 1, included.lines[j]);
  });
  for (const included of prepared) {
    for (let j = included.headerEnd; j < included.lines.length; j++) {
      emit(included.file.path, j + 1, included.lines[j]);
    }
  }

  return { source: out.join("\n") + "\n", segments, problems };
}

/** Where a 1-based line of the merged source came from. */
export function locateMergedLine(
  segments: MergeSegment[] | null,
  mergedLine: number,
): { file: string | null; line: number } {
  if (segments === null) return { file: null, line: mergedLine };
  for (const s of segments) {
    if (mergedLine >= s.mergedStart && mergedLine < s.mergedStart + s.count) {
      return { file: s.file, line: s.fileStart + (mergedLine - s.mergedStart) };
    }
  }
  // Past the end (a compiler "end of file" position): stay in the last file.
  const last = segments[segments.length - 1];
  return last
    ? { file: last.file, line: last.fileStart + last.count - 1 }
    : { file: null, line: mergedLine };
}

/**
 * Rewrite every `line N` in a message from merged-source coordinates to the
 * file the line came from. A main-file line keeps today's wording
 * (`line 12`); a line from an included file reads `'wings/timing.ink' line 3`,
 * the compiler's own format for included files.
 */
export function relocateMessageLines(message: string, segments: MergeSegment[] | null): string {
  if (segments === null) return message;
  // A line inside the framework-injected preamble has no author line: the
  // engine marks it and leaves the number alone, and so does this.
  return message.replace(/\bline (\d+)\b(?! \(in framework-injected)/g, (_whole, num: string) => {
    const where = locateMergedLine(segments, parseInt(num, 10));
    return where.file === null ? `line ${where.line}` : `'${where.file}' line ${where.line}`;
  });
}

// ── Messages ─────────────────────────────────────────────────────────────────

/** The sentence for a problem, without the `ERROR: line N:` prefix. */
export function describeIncludeProblem(p: StoryIncludeProblem): string {
  const P = p.path ?? "";
  switch (p.code) {
    case "include-empty":
      return "INCLUDE needs a space and a file name, for example: INCLUDE chapters/one.ink";
    case "include-quoted":
      return `INCLUDE ${P}: write the path without quotes.`;
    case "include-backslash":
      return `INCLUDE ${P}: use forward slashes (/). Backslashes don't work on every OS.`;
    case "include-network":
      return `INCLUDE ${P}: network paths aren't allowed.`;
    case "include-absolute":
      return `INCLUDE ${P}: the path must be relative to the story folder. Absolute paths aren't allowed.`;
    case "include-drive":
      return `INCLUDE ${P}: drive letters and ":" aren't allowed.`;
    case "include-slashes":
      return `INCLUDE ${P}: remove the doubled or trailing "/".`;
    case "include-parent":
      return `INCLUDE ${P}: ".." isn't allowed. An included file must be inside this story's folder.`;
    case "include-dot":
      return `INCLUDE ${P}: write the path without "./".`;
    case "include-hidden":
      return `INCLUDE ${P}: files and folders that start with "." can't be included.`;
    case "include-chars":
      return `INCLUDE ${P}: file names may use letters, digits, "_", "-" and "." only, and can't end with ".".`;
    case "include-not-ink":
      return `INCLUDE ${P}: only .ink files can be included (lowercase ".ink").`;
    case "include-reserved-name":
      return `INCLUDE ${P}: "${p.detail ?? ""}" is a reserved file name on Windows.`;
    case "include-too-deep":
      return `INCLUDE ${P}: at most ${INCLUDE_LIMITS.maxFolders} folder levels and ${INCLUDE_LIMITS.maxPathLength} characters.`;
    case "include-entry-name":
      return `INCLUDE ${P}: "${p.detail ?? P}" is a main-file name. Rename the included file.`;
    case "include-position":
      return "INCLUDE must be at the top of the main file, above the first knot. If this line is story text, don't start it with the word INCLUDE.";
    case "include-nested":
      return "INCLUDE is only allowed in the story's main file. Move this line there. If it is story text, don't start it with the word INCLUDE.";
    case "include-duplicate":
      return `INCLUDE ${P}: already included on line ${p.other_line ?? "?"}.`;
    case "include-case-clash":
      return `INCLUDE ${P}: differs from "${p.detail ?? ""}" (line ${p.other_line ?? "?"}) only by upper/lower case. That breaks on macOS and Windows.`;
    case "include-missing":
      return `INCLUDE ${P}: no such file in the story folder.`;
    case "include-case":
      return `INCLUDE ${P}: the file on disk is named "${p.detail ?? ""}". Names must match exactly, including upper/lower case.`;
    case "include-symlink":
      return `INCLUDE ${P}: is a symbolic link, or is reached through one. Copy the file into the story folder.`;
    case "include-not-file":
      return `INCLUDE ${P}: isn't a regular file.`;
    case "include-outside":
      return `INCLUDE ${P}: resolves outside the story folder. Not loaded.`;
    case "include-not-utf8":
      return `INCLUDE ${P}: isn't UTF-8 text.`;
    case "include-unreadable":
      return `INCLUDE ${P}: couldn't be read${p.detail ? ` (${p.detail})` : ""}.`;
    case "include-too-large":
      return `INCLUDE ${P}: is larger than 1 MB.`;
    case "include-total-size":
      return "The story's .ink files total more than 4 MB.";
    case "include-too-many":
      return `More than ${INCLUDE_LIMITS.maxFiles} INCLUDE lines.`;
    case "include-header-content":
      return "Above its first knot, an included file can only have VAR, CONST, LIST, EXTERNAL and STORY_STAT lines. Move this line into a knot.";
    case "include-block":
      return `The ${p.detail ?? "CHARACTERS"} block belongs in the main file.`;
    case "include-metadata":
      return `VAR ${p.detail ?? ""} belongs in the main file. The launcher reads it there.`;
    case "include-open-comment":
      return "The file ends inside a /* comment. Close it with */.";
    case "include-not-loaded":
      return P
        ? `INCLUDE ${P}: the included file wasn't given to the compiler. Check the story from its main file in its folder.`
        : "INCLUDE: the included file wasn't given to the compiler. Check the story from its main file in its folder.";
    case "include-internal":
      return `INCLUDE ${P}: the loader and the compiler disagree about this story's files (internal error). Not loaded.`;
    case "ink-file-not-included":
      return `${p.file ?? P} is in the story folder but no INCLUDE names it. Its knots aren't part of the story.`;
  }
}

/** A problem as one compile-style message: `ERROR: 'file' line N: …`. */
export function formatIncludeProblem(p: StoryIncludeProblem): string {
  const level = p.severity === "warning" ? "WARNING" : "ERROR";
  // The unused-file warning already names its file in the sentence.
  const file = p.code === "ink-file-not-included" ? null : p.file;
  const where =
    file !== null
      ? p.line !== null
        ? `'${file}' line ${p.line}: `
        : `'${file}': `
      : p.line !== null
        ? `line ${p.line}: `
        : "";
  return `${level}: ${where}${describeIncludeProblem(p)}`;
}
