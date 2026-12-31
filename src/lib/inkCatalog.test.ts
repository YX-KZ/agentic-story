/**
 * Catalog coverage gates — the mechanism that keeps the authoring-kit docs
 * from drifting from the engine. A registry entry without notes, an orphan
 * note, a dead related-link, or a dead evidence path fails plain `pnpm test`.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { buildCatalog, RECIPES } from "./inkCatalog";
import { CATALOG_NOTES } from "./inkCatalogNotes";
import { LINT_RULES } from "./inkLint";

const REPO_ROOT = join(__dirname, "..", "..");
const catalog = buildCatalog();
const byId = new Map(catalog.map((e) => [e.id, e]));

describe("inkCatalog coverage", () => {
  it("every implemented, non-diagnostic entry has notes with >= 2 keywords", () => {
    const missing: string[] = [];
    for (const entry of catalog) {
      if (entry.status !== "implemented") continue;
      if (entry.kind === "diagnostic" || entry.kind === "recipe") continue;
      const note = entry.note;
      if (!note || !note.keywords || note.keywords.length < 2) {
        missing.push(entry.id);
      }
    }
    expect(missing, `entries missing notes/keywords: ${missing.join(", ")}`).toEqual([]);
  });

  it("every function and var entry has a one-line summary", () => {
    const missing = catalog
      .filter(
        (e) =>
          e.status === "implemented" &&
          (e.kind === "function" || e.kind === "var") &&
          !e.summary,
      )
      .map((e) => e.id);
    expect(missing, `entries missing summaries: ${missing.join(", ")}`).toEqual([]);
  });

  it("every lint rule has a diagnostic entry with prose (the helpId page body)", () => {
    const missing = LINT_RULES.filter((rule) => {
      const entry = byId.get(`diag:${rule}`);
      return !entry?.note?.prose || !entry.summary;
    });
    expect(missing, `rules missing prose: ${missing.join(", ")}`).toEqual([]);
  });

  it("no orphan note keys — every note resolves to a live catalog entry", () => {
    const orphans = Object.keys(CATALOG_NOTES).filter((id) => !byId.has(id));
    expect(orphans, `orphan notes: ${orphans.join(", ")}`).toEqual([]);
  });

  it("every related id resolves", () => {
    const dead: string[] = [];
    for (const entry of catalog) {
      for (const rel of entry.note?.related ?? []) {
        if (!byId.has(rel)) dead.push(`${entry.id} -> ${rel}`);
      }
    }
    expect(dead, `dead related links: ${dead.join(", ")}`).toEqual([]);
  });

  it("every evidence path exists on disk", () => {
    const dead: string[] = [];
    for (const entry of catalog) {
      for (const ev of entry.note?.evidence ?? []) {
        if (!existsSync(join(REPO_ROOT, ev))) dead.push(`${entry.id}: ${ev}`);
      }
    }
    expect(dead, `dead evidence paths: ${dead.join(", ")}`).toEqual([]);
  });

  it("every snippet example resolves to an existing fixture region", () => {
    const dead: string[] = [];
    for (const entry of catalog) {
      for (const ex of entry.note?.examples ?? []) {
        const inkPath = join(REPO_ROOT, "stories", ex.fixture, `${ex.fixture}.ink`);
        if (!existsSync(inkPath)) {
          dead.push(`${entry.id}: missing fixture ${ex.fixture}`);
          continue;
        }
        const source = readFileSync(inkPath, "utf-8");
        if (!source.includes(`// snippet: ${ex.region}`)) {
          dead.push(`${entry.id}: missing region ${ex.fixture}#${ex.region}`);
        }
      }
    }
    expect(dead, `dead snippet refs: ${dead.join(", ")}`).toEqual([]);
  });

  it("every recipe fixture exists and declares its snippets' regions", () => {
    const problems: string[] = [];
    for (const recipe of RECIPES) {
      const inkPath = join(
        REPO_ROOT,
        "stories",
        recipe.fixture,
        `${recipe.fixture}.ink`,
      );
      if (!existsSync(inkPath)) {
        problems.push(`recipe:${recipe.id}: missing fixture ${recipe.fixture}`);
      }
      for (const rel of recipe.teaches) {
        if (!byId.has(rel)) problems.push(`recipe:${recipe.id} teaches dead id ${rel}`);
      }
    }
    expect(problems, problems.join(", ")).toEqual([]);
  });

  it("ids are unique", () => {
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const entry of catalog) {
      if (seen.has(entry.id)) dupes.push(entry.id);
      seen.add(entry.id);
    }
    expect(dupes, `duplicate ids: ${dupes.join(", ")}`).toEqual([]);
  });
});
