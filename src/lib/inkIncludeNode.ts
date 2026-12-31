/**
 * INCLUDE resolution for Node hosts: vitest and the dev CLI (`pnpm ink:check`).
 *
 * The app and the shipped checker never use this file. There, Rust resolves,
 * checks and reads the included files (`src-tauri/checker/src/include.rs`),
 * and the JS side only receives their contents. Node hosts can't call Rust,
 * so this applies the SAME rules with `node:fs`: the path grammar and
 * placement rules come from the shared scan in `inkInclude.ts`, and the disk
 * checks below mirror the Rust gate step for step. The case tables in
 * `conformance/include_cases/` run against both implementations.
 *
 * Never import this from app code or from the checker bundle entry: it is the
 * only INCLUDE code that opens files.
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  type Dirent,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  INCLUDE_LIMITS,
  entryFileNames,
  scanMainIncludes,
  type IncludeProblemCode,
  type StoryIncludeFile,
  type StoryIncludeProblem,
  type StoryIncludes,
} from "./inkInclude";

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

type Located =
  | { ok: true; absolute: string }
  | { ok: false; code: IncludeProblemCode; detail: string | null };

/**
 * Find `relative` under `storyDir` one component at a time, never following a
 * link, and requiring each name to match the directory listing exactly.
 */
function locate(storyDir: string, relative: string): Located {
  const segments = relative.split("/");
  let dir = storyDir;
  const actual: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const isLast = i === segments.length - 1;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return { ok: false, code: "include-missing", detail: null };
    }
    const exact = entries.find((e) => e.name === segment);
    if (!exact) {
      const otherCase = entries.find((e) => e.name.toLowerCase() === segment.toLowerCase());
      if (otherCase) {
        const spelled = [...actual, otherCase.name, ...segments.slice(i + 1)].join("/");
        return { ok: false, code: "include-case", detail: spelled };
      }
      return { ok: false, code: "include-missing", detail: null };
    }
    if (exact.isSymbolicLink()) return { ok: false, code: "include-symlink", detail: null };
    if (isLast) {
      if (!exact.isFile()) return { ok: false, code: "include-not-file", detail: null };
    } else if (!exact.isDirectory()) {
      return { ok: false, code: "include-missing", detail: null };
    }
    actual.push(segment);
    dir = join(dir, segment);
  }
  return { ok: true, absolute: dir };
}

type ReadResult =
  | { ok: true; content: string; bytes: number }
  | { ok: false; code: IncludeProblemCode; detail: string | null };

function readCapped(absolute: string): ReadResult {
  let fd: number;
  try {
    fd = openSync(absolute, "r");
  } catch (e) {
    return { ok: false, code: "include-unreadable", detail: errorKind(e) };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { ok: false, code: "include-not-file", detail: null };
    if (stat.size > INCLUDE_LIMITS.maxFileBytes) {
      return { ok: false, code: "include-too-large", detail: null };
    }
    const buffer = Buffer.alloc(INCLUDE_LIMITS.maxFileBytes + 1);
    let total = 0;
    for (;;) {
      const read = readSync(fd, buffer, total, buffer.length - total, null);
      if (read === 0) break;
      total += read;
      if (total > INCLUDE_LIMITS.maxFileBytes) {
        return { ok: false, code: "include-too-large", detail: null };
      }
    }
    try {
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, total),
      );
      return { ok: true, content, bytes: total };
    } catch {
      return { ok: false, code: "include-not-utf8", detail: null };
    }
  } catch (e) {
    return { ok: false, code: "include-unreadable", detail: errorKind(e) };
  } finally {
    closeSync(fd);
  }
}

/**
 * No detail for a failed read: the OS error names differ between Node and
 * Rust, and the two hosts must report the same thing.
 */
function errorKind(_e: unknown): string | null {
  return null;
}

/** Every `.ink` file under the story folder, relative with `/`, links and hidden folders skipped. */
function listInkFiles(storyDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, prefix: string[], depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        // The story's own cast lives in characters/; its files are not chapters.
        if (depth === 0 && entry.name === "characters") continue;
        if (depth < INCLUDE_LIMITS.maxFolders) walk(join(dir, entry.name), [...prefix, entry.name], depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".ink")) {
        found.push([...prefix, entry.name].join("/"));
      }
    }
  };
  walk(storyDir, [], 0);
  return found.sort();
}

/**
 * Resolve, check and read the files a main file INCLUDEs.
 * `storyDir` is the folder the main file is in; `mainFileName` its file name.
 */
export function resolveIncludesNode(
  storyDir: string,
  mainFileName: string,
  mainSource: string,
): StoryIncludes {
  const scan = scanMainIncludes(mainSource, entryFileNames(basename(storyDir), mainFileName));
  const problems: StoryIncludeProblem[] = [...scan.problems];
  const files: StoryIncludeFile[] = [];
  let totalBytes = Buffer.byteLength(mainSource, "utf-8");

  let root: string | null = null;
  try {
    root = realpathSync(storyDir);
  } catch {
    root = null;
  }

  for (const directive of scan.directives) {
    const at = { line: directive.line, path: directive.path };
    const located = locate(storyDir, directive.path);
    if (!located.ok) {
      problems.push(problem(located.code, { ...at, detail: located.detail }));
      continue;
    }
    // Belt and braces after the no-link walk: the canonical path must still
    // be inside the canonical story folder.
    let real: string;
    try {
      real = realpathSync(located.absolute);
    } catch {
      problems.push(problem("include-outside", at));
      continue;
    }
    if (root === null || !real.startsWith(root + sep)) {
      problems.push(problem("include-outside", at));
      continue;
    }
    const read = readCapped(located.absolute);
    if (!read.ok) {
      problems.push(problem(read.code, { ...at, detail: read.detail }));
      continue;
    }
    totalBytes += read.bytes;
    files.push({ path: directive.path, line: directive.line, content: read.content });
  }

  problems.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
  if (files.length > 0 && totalBytes > INCLUDE_LIMITS.maxTotalBytes) {
    problems.push(problem("include-total-size"));
  }

  // Only for a real story folder (the main file carries one of the folder's
  // entry names): a scratch folder of unrelated .ink files is not a story.
  // And only when every INCLUDE resolved: with an error above, "this file
  // isn't included" is usually the same mistake said twice.
  const isStoryFolder = [`${basename(storyDir)}.ink`, "main.ink", "story.ink"].includes(mainFileName);
  if (isStoryFolder && problems.length === 0) {
    const included = new Set(files.map((f) => f.path));
    for (const inkFile of listInkFiles(storyDir)) {
      if (inkFile === mainFileName || included.has(inkFile)) continue;
      problems.push(problem("ink-file-not-included", { file: inkFile }));
    }
  }

  return { files, problems };
}

/** A story as a Node host reads it: the main file plus its resolved includes. */
export interface StoryOnDisk {
  /** The main file's text. */
  source: string;
  includes: StoryIncludes;
  /** Absolute or caller-relative path of the main file. */
  mainPath: string;
}

/**
 * The main file of a story folder: `<folder>.ink`, then `main.ink`, then
 * `story.ink` (the app's own order). A link is never the main file.
 */
export function findMainInkFile(storyDir: string): string | null {
  for (const name of [`${basename(storyDir)}.ink`, "main.ink", "story.ink"]) {
    const candidate = join(storyDir, name);
    try {
      const stat = lstatSync(candidate);
      if (stat.isSymbolicLink()) return null;
      if (stat.isFile()) return candidate;
    } catch {
      // Not there: try the next name.
    }
  }
  return null;
}

/** Read a main `.ink` file and resolve what it INCLUDEs from the folder it is in. */
export function readStoryFile(mainPath: string): StoryOnDisk {
  const source = readFileSync(mainPath, "utf-8");
  const includes = resolveIncludesNode(dirname(mainPath), basename(mainPath), source);
  return { source, includes, mainPath };
}

/**
 * For a path the user gave the checker. When it is a chapter of a multi-file
 * story (some main file in a folder above INCLUDEs it), return that story's
 * main file, so the whole story is checked; otherwise the path itself.
 */
export function storyMainFor(inkPath: string): { mainPath: string; chapterOf: string | null } {
  // Absolute, so every folder on the way up has a name (`<folder>.ink`).
  let dir = dirname(resolve(inkPath));
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const target = real(inkPath);
  for (let up = 0; up <= INCLUDE_LIMITS.maxFolders; up++) {
    const main = findMainInkFile(dir);
    if (main && real(main) !== target && existsSync(main)) {
      const story = readStoryFile(main);
      const isChapter = story.includes.files.some((f) => real(join(dir, f.path)) === target);
      if (isChapter) {
        // Shown to the user: relative to where they ran the command.
        const shown = relative(process.cwd(), main) || main;
        return { mainPath: shown, chapterOf: shown };
      }
    }
    if (main && real(main) === target) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { mainPath: inkPath, chapterOf: null };
}
