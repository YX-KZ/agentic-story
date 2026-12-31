/**
 * Dev CLI for the story checker (`pnpm ink:check <file.ink> [--strict] [--json]`,
 * `pnpm ink:check reference <symbol>`). The SHIPPED equivalent is the app
 * executable's CLI mode (`agentic-story check …`), which runs the same
 * checker core through the QuickJS crate; CI diffs the two over the full
 * story corpus so they cannot drift.
 *
 * Exit codes: 0 clean (or warnings, non-strict) · 1 validation failure
 * (compile errors, or warnings under --strict) · 2 tool/usage failure.
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkStorySource,
  checkExitCode,
  formatCheckReport,
} from "../src/lib/inkCheck";
import { readStoryFile, storyMainFor } from "../src/lib/inkIncludeNode";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = join(SCRIPT_DIR, "..", "authoring-kit", "docs");

function usage(): never {
  console.error(
    [
      "usage:",
      "  agentic-ink check <story.ink> [--strict] [--json]",
      "  agentic-ink reference <symbol>",
      "",
      "Give the story's main .ink file. Files it INCLUDEs are read from the same",
      "folder and checked with it; given an included file, the whole story is",
      "checked from its main file.",
    ].join("\n"),
  );
  process.exit(2);
}

function runCheck(args: string[]): never {
  const strict = args.includes("--strict");
  const json = args.includes("--json");
  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length !== 1) usage();
  if (!existsSync(files[0])) {
    console.error(`agentic-ink: file not found: ${files[0]}`);
    process.exit(2);
  }
  // A chapter of a multi-file story can't be checked alone (its knots divert
  // into the other files): check the whole story from its main file.
  const { mainPath: file, chapterOf } = storyMainFor(files[0]);
  if (chapterOf && !json) {
    console.log(`${files[0]} is part of ${file} (it is INCLUDEd there). Checking the whole story.`);
  }
  const story = readStoryFile(file);
  // The preprocessor logs progress via console.log; keep stdout reserved for
  // the report (mandatory for --json consumers) by routing it to stderr.
  const realLog = console.log;
  console.log = (...a: unknown[]) => console.error(...a);
  let result;
  try {
    result = checkStorySource(story.source, story.includes);
  } finally {
    console.log = realLog;
  }
  if (json) {
    console.log(
      JSON.stringify({ file, strict, ...result, exitCode: checkExitCode(result, strict) }),
    );
  } else {
    console.log(formatCheckReport(file, result, strict));
  }
  process.exit(checkExitCode(result, strict));
}

function runReference(args: string[]): never {
  if (args.length !== 1) usage();
  const symbol = args[0].toLowerCase().replace(/^#\s*/, "").replace(/:$/, "");
  const index = JSON.parse(readFileSync(join(DOCS_ROOT, "index.json"), "utf-8"));
  const normalized = (name: string) =>
    name.toLowerCase().replace(/^#\s*/, "").replace(/:$/, "").replace(/\(.*\)$/, "");
  const hit =
    index.entries.find((e: { name: string }) => normalized(e.name) === symbol) ??
    index.entries.find(
      (e: { name: string; keywords: string[] }) =>
        normalized(e.name).includes(symbol) ||
        e.keywords.some((k: string) => k.includes(symbol)),
    );
  if (!hit) {
    console.error(`agentic-ink: no reference entry matches "${args[0]}" — search index.md instead.`);
    process.exit(1);
  }
  console.log(`# ${hit.file}\n`);
  console.log(readFileSync(join(DOCS_ROOT, hit.file), "utf-8"));
  process.exit(0);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "check") runCheck(rest);
else if (command === "reference") runReference(rest);
else usage();
