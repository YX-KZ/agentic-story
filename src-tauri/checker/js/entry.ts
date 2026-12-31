/**
 * Entry point for the SHIPPED checker bundle (`agentic-story check …`).
 *
 * esbuild bundles this file (with the real preprocessor, vendored inkjs
 * compiler, lint, and audit) into js/bundle.js, which the Rust crate embeds
 * and runs under QuickJS — the same checker core the dev CLI
 * (scripts/agentic-ink.ts) runs under tsx. ALL behavior lives here in TS;
 * the Rust host only reads the file and prints what this returns.
 *
 * Rebuild with `scripts/build-checker.sh` after ANY change to the checker closure
 * (inkCheck/inkAudit/inkLint/inkPreprocessor/inkEngine/inkInclude/ink-full.mjs) — CI
 * diffs the shipped bundle's output against the TS path over every story.
 */
import {
  checkStorySource,
  checkExitCode,
  formatCheckReport,
} from "../../../src/lib/inkCheck";
import type { StoryIncludes } from "../../../src/lib/inkInclude";

interface CliResult {
  output: string;
  exitCode: number;
}

/**
 * `includesJson` is the story's INCLUDEd files, resolved, checked and read by
 * the Rust host (`include::resolution_to_json`). This bundle has no file
 * access: an INCLUDE the host did not deliver is an error, never a read.
 */
function runCheckCli(
  source: string,
  fileName: string,
  strict: boolean,
  json: boolean,
  includesJson: string,
): CliResult {
  const includes = JSON.parse(includesJson) as StoryIncludes;
  const result = checkStorySource(source, includes);
  const exitCode = checkExitCode(result, strict);
  const output = json
    ? JSON.stringify({ file: fileName, strict, ...result, exitCode })
    : formatCheckReport(fileName, result, strict);
  return { output, exitCode };
}

(globalThis as Record<string, unknown>).__agenticCheckCli = (
  source: string,
  fileName: string,
  strict: boolean,
  json: boolean,
  includesJson: string,
): string => JSON.stringify(runCheckCli(source, fileName, strict, json, includesJson));
