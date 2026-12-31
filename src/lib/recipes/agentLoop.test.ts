/**
 * The offline-authoring-loop acceptance gates (DOC-LOOP):
 *
 * 1. Canonical question: a plain lexical match of the target user request
 *    against index.json must rank the capture-player-name recipe first —
 *    if a dumb scorer finds it, a 20B model will too.
 * 2. Context budget: the simulated agent path for that question
 *    (AGENT_INSTRUCTIONS + START_HERE + index.md + the recipe) must fit
 *    ~8K tokens, leaving half of a 16K window for the model's own work.
 * 3. The recipe teaches the full symbol chain it promises.
 * 4. `agentic-ink reference <symbol>` round-trips to the right page.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..", "..");
const DOCS_ROOT = join(REPO_ROOT, "authoring-kit", "docs");

const CANONICAL_QUESTION =
  "I want to add a gameplay loop where it asks for a name, stores it and then characters can remember it";

const STOP_WORDS = new Set([
  "i", "want", "to", "add", "a", "the", "it", "and", "then", "where", "of",
  "in", "for", "with", "that", "this", "can",
]);

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

describe("offline authoring loop", () => {
  const index = JSON.parse(readFileSync(join(DOCS_ROOT, "index.json"), "utf-8"));

  it("the canonical question ranks the capture-player-name recipe first", () => {
    const queryWords = new Set(contentWords(CANONICAL_QUESTION));
    const scored = index.tasks
      .map((t: { task: string; keywords: string[]; file: string }) => {
        const haystack = contentWords(`${t.task} ${t.keywords.join(" ")}`);
        const score = haystack.filter((w) => queryWords.has(w)).length;
        return { file: t.file, score };
      })
      .sort((a: { score: number }, b: { score: number }) => b.score - a.score);
    expect(scored[0].file).toBe("recipes/capture-player-name.md");
    expect(scored[0].score).toBeGreaterThan(scored[1].score);
  });

  it("the simulated agent path fits the 8K-token context budget", () => {
    const files = [
      "AGENT_INSTRUCTIONS.md",
      "START_HERE.md",
      "index.md",
      "recipes/capture-player-name.md",
    ];
    let chars = 0;
    for (const f of files) chars += readFileSync(join(DOCS_ROOT, f), "utf-8").length;
    const approxTokens = Math.ceil(chars / 4);
    expect(approxTokens, `agent path is ~${approxTokens} tokens`).toBeLessThanOrEqual(8000);
  });

  it("the capture recipe teaches the full symbol chain", () => {
    const recipe = readFileSync(
      join(DOCS_ROOT, "recipes", "capture-player-name.md"),
      "utf-8",
    );
    for (const symbol of ["# input_var:", "_player_name", "# memory_event:", "# memory_recall:"]) {
      expect(recipe, `recipe missing ${symbol}`).toContain(symbol);
    }
  });

  it("agentic-ink reference resolves a symbol to its page", () => {
    // node --import tsx, not node_modules/.bin/tsx: on Windows that is a
    // POSIX shell shim execFileSync cannot spawn (only tsx.CMD runs there).
    const out = execFileSync(
      process.execPath,
      ["--import", "tsx", join(REPO_ROOT, "scripts", "agentic-ink.ts"), "reference", "input_var"],
      { encoding: "utf-8", cwd: REPO_ROOT },
    );
    expect(out).toContain("reference/tags/input_var.md");
    expect(out).toContain("# `# input_var:`");
  });
});
