/**
 * Headless story checker core — the engine behind `agentic-story check`
 * (shipped, via the QuickJS crate) and `pnpm ink:check` (dev tsx).
 *
 * Static only: compiles in memory via the real preprocessor + vendored inkjs
 * (loadFromSource never runs continueAsync, executes no story externals, and
 * writes no player state), runs the load-time lint, and the beat/prose audit.
 * Every diagnostic carries a stable rule code and a helpId pointing into the
 * authoring-kit docs (`diagnostics/<rule>.md`) — that pointer is what lets a
 * small local model read the fix and iterate.
 */

import { InkEngine } from "./inkEngine";
import { auditInkSource } from "./inkAudit";
import type { LintRule } from "./inkLint";
import {
  describeIncludeProblem,
  formatIncludeProblem,
  includeRuleFor,
  type StoryIncludes,
} from "./inkInclude";

export interface CheckDiagnostic {
  /** Stable rule code: a LintRule, "compile-error", or "beat-prose-segment". */
  rule: LintRule | "compile-error" | "beat-prose-segment";
  severity: "error" | "warning";
  /** 1-based authored line, when known. */
  line: number | null;
  /**
   * The included file the line is in, relative to the story folder. Absent
   * for the main file (always absent for a single-file story).
   */
  file?: string;
  message: string;
  /** Bundle-relative docs page explaining the fix (when one exists). */
  helpId?: string;
}

export interface CheckResult {
  /** True when the story compiled (diagnostics may still contain warnings). */
  compiled: boolean;
  diagnostics: CheckDiagnostic[];
  /** Convenience severity counts. */
  errors: number;
  warnings: number;
  /**
   * `STUB:` placeholder prose lines still in the file — a structure pass
   * whose dialogue hasn't been written yet. Informational only: a structure
   * pass must pass `--strict`, so stubs never affect the exit code.
   */
  stubs: number;
}

/** A prose line that starts with `STUB:` (the structure-pass placeholder). */
const STUB_LINE = /^\s*STUB:/;

/** Count structure-pass placeholder lines, skipping block comments. */
export function countStubLines(source: string): number {
  let count = 0;
  let inBlockComment = false;
  for (const line of source.split("\n")) {
    if (inBlockComment) {
      if (line.includes("*/")) inBlockComment = false;
      continue;
    }
    if (/^\s*\/\*/.test(line) && !line.includes("*/")) {
      inBlockComment = true;
      continue;
    }
    if (STUB_LINE.test(line)) count++;
  }
  return count;
}

/** Rules with a dedicated docs page (lint rules + the audit rule). */
function helpIdFor(rule: string): string | undefined {
  if (rule === "compile-error") return undefined;
  if (rule === "beat-prose-segment") return undefined;
  return `diagnostics/${rule}.md`;
}

/** `line N`, or `'chapters/one.ink' line N` for a line in an included file. */
const COMPILE_LINE = /(?:'([^']+)' )?line (\d+)/;

/**
 * Check one story. Pure: no filesystem, no model, no state.
 *
 * `source` is the story's main file. For a multi-file story the caller
 * resolves and reads the INCLUDEd files and passes them as `includes` (the
 * Rust host for `agentic-story check`, `resolveIncludesNode` for
 * `pnpm ink:check`). Lines are reported per file: `file` is set on a
 * diagnostic whose line is in an included file.
 */
export function checkStorySource(source: string, includes?: StoryIncludes | null): CheckResult {
  const diagnostics: CheckDiagnostic[] = [];

  const engine = new InkEngine();
  let compiled = false;
  try {
    compiled = engine.loadFromSource(source, undefined, includes);
  } catch (e) {
    diagnostics.push({
      rule: "compile-error",
      severity: "error",
      line: null,
      message: e instanceof Error ? e.message : String(e),
    });
  }

  // INCLUDE errors stop the load. Report each under its own rule (with a
  // docs page) rather than as an anonymous compile error.
  const includeErrors = engine.getIncludeProblems().filter((p) => p.severity === "error");
  for (const problem of includeErrors) {
    const rule = includeRuleFor(problem.code);
    diagnostics.push({
      rule,
      severity: "error",
      line: problem.line,
      ...(problem.file !== null ? { file: problem.file } : {}),
      message: describeIncludeProblem(problem),
      helpId: helpIdFor(rule),
    });
  }
  const includeErrorTexts = new Set(includeErrors.map(formatIncludeProblem));

  for (const err of engine.getCompileErrors()) {
    if (includeErrorTexts.has(err)) continue;
    const match = err.match(COMPILE_LINE);
    diagnostics.push({
      rule: "compile-error",
      severity: "error",
      line: match ? parseInt(match[2], 10) : null,
      ...(match?.[1] ? { file: match[1] } : {}),
      message: err,
    });
  }

  for (const finding of engine.getLintFindings()) {
    diagnostics.push({
      rule: finding.rule,
      severity: finding.severity,
      line: finding.line,
      ...(finding.file ? { file: finding.file } : {}),
      message: finding.message,
      helpId: helpIdFor(finding.rule),
    });
  }

  // The audit reads the whole story (the merged source of a multi-file one);
  // a knot never spans files, so both lines of a finding are in one file.
  const storyText = engine.getSourceText() || source;
  for (const finding of auditInkSource(storyText)) {
    const beat = engine.locateSourceLine(finding.beatLine);
    const prose = engine.locateSourceLine(finding.proseLine);
    diagnostics.push({
      rule: "beat-prose-segment",
      severity: "warning",
      line: beat.line,
      ...(beat.file !== null ? { file: beat.file } : {}),
      message:
        `Beat and authored prose share one segment (${finding.scene.trim()}: beat@${beat.line}, prose@${prose.line}) — legal, but each piece costs the player a tap, and monologue beats are not covered. ` +
        "If the tap is the rhythm you want, mark it with `// audit-ok: beat-prose` inside the segment. If it isn't, fold the line into the beat's direction or move it to its own scene. " +
        "For a one-line beat (`# max_exchanges: 0`) a `...` between beat and prose also separates them — but a `...` after a conversation beat waits for the conversation to end first.",
    });
  }

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.filter((d) => d.severity === "warning").length;
  return { compiled, diagnostics, errors, warnings, stubs: countStubLines(storyText) };
}

/**
 * The path to show for a diagnostic: the checked file, or an included file
 * beside it (`stories/x/x.ink` + `wings/a.ink` → `stories/x/wings/a.ink`).
 */
function diagnosticPath(fileName: string, file: string | undefined): string {
  if (!file) return fileName;
  const cut = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
  return cut === -1 ? file : `${fileName.slice(0, cut + 1)}${file}`;
}

/** Exit-code policy shared by every checker frontend. */
export function checkExitCode(result: CheckResult, strict: boolean): 0 | 1 {
  if (!result.compiled || result.errors > 0) return 1;
  if (strict && result.warnings > 0) return 1;
  return 0;
}

/** Human-readable report (one line per diagnostic + a summary line). */
export function formatCheckReport(
  fileName: string,
  result: CheckResult,
  strict: boolean,
): string {
  const lines: string[] = [];
  for (const d of result.diagnostics) {
    const path = diagnosticPath(fileName, d.file);
    const loc = d.line === null ? path : `${path}:${d.line}`;
    const help = d.helpId ? `  (help: ${d.helpId})` : "";
    lines.push(`${d.severity.toUpperCase()} [${d.rule}] ${loc}: ${d.message}${help}`);
  }
  const verdict =
    checkExitCode(result, strict) === 0
      ? result.warnings > 0
        ? `PASS with ${result.warnings} warning(s)`
        : "PASS"
      : "FAIL";
  lines.push(
    `${fileName}: ${verdict} — compiled=${result.compiled}, errors=${result.errors}, warnings=${result.warnings}${strict ? " (strict)" : ""}`,
  );
  if (result.stubs > 0) {
    lines.push(
      `${fileName}: ${result.stubs} STUB line(s) remain — structure pass, dialogue not added yet (not an error)`,
    );
  }
  return lines.join("\n");
}
