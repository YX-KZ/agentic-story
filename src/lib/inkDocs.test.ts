/**
 * Authoring-kit docs gates (run in plain `pnpm test`):
 * - freshness: generated files and injected snippets match a fresh render
 *   (edit the registry/notes/fixtures without `pnpm docs:generate` → fail);
 * - link integrity: every relative Markdown link resolves inside the tree;
 * - index integrity: every catalog docPath exists; every indexed file exists;
 * - size caps: pages stay small enough for a 16K-context model;
 * - privacy: no absolute user paths, no links escaping the shipped tree;
 * - CommonMark hazard: no raw `<` outside code spans/HTML comments.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { renderGeneratedDocs } from "./inkDocsRender";
import { extractSnippets, injectSnippets } from "./docSnippets";
import { buildCatalog, RECIPES } from "./inkCatalog";

const REPO_ROOT = join(__dirname, "..", "..");
const DOCS_ROOT = join(REPO_ROOT, "authoring-kit", "docs");

function allDocFiles(dir = DOCS_ROOT): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...allDocFiles(full));
    else out.push(full);
  }
  return out;
}

const relOf = (full: string) => full.slice(DOCS_ROOT.length + 1).split(sep).join("/");

/** Strip fenced blocks, inline code, and HTML comments for prose-only scans. */
function proseOnly(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

function wordCount(markdown: string): number {
  return markdown.split(/\s+/).filter(Boolean).length;
}

describe("authoring-kit docs", () => {
  it("generated files are fresh (run pnpm docs:generate)", () => {
    const stale: string[] = [];
    for (const [relPath, content] of renderGeneratedDocs()) {
      const full = join(DOCS_ROOT, relPath);
      if (!existsSync(full)) {
        stale.push(`${relPath} (missing)`);
        continue;
      }
      if (readFileSync(full, "utf-8") !== content) stale.push(relPath);
    }
    expect(stale, `stale generated files: ${stale.join(", ")}`).toEqual([]);
  });

  it("recipe snippets are fresh (run pnpm docs:generate)", () => {
    const snippetCache = new Map<string, Map<string, string>>();
    const resolveSnippet = (fixture: string, region: string): string => {
      let regions = snippetCache.get(fixture);
      if (!regions) {
        regions = extractSnippets(
          readFileSync(join(REPO_ROOT, "stories", fixture, `${fixture}.ink`), "utf-8"),
        );
        snippetCache.set(fixture, regions);
      }
      const code = regions.get(region);
      if (code === undefined) throw new Error(`${fixture} has no region ${region}`);
      return code;
    };
    const stale: string[] = [];
    for (const recipe of RECIPES) {
      const full = join(DOCS_ROOT, recipe.docPath);
      const committed = readFileSync(full, "utf-8");
      const { content, refs } = injectSnippets(committed, resolveSnippet);
      if (content !== committed) stale.push(recipe.docPath);
      if (refs.length === 0) stale.push(`${recipe.docPath} (no snippet anchors)`);
    }
    expect(stale, `stale recipes: ${stale.join(", ")}`).toEqual([]);
  });

  it("every snippet region in a recipe fixture is used by a recipe page", () => {
    const used = new Set<string>();
    for (const recipe of RECIPES) {
      const committed = readFileSync(join(DOCS_ROOT, recipe.docPath), "utf-8");
      const { refs } = injectSnippets(committed, () => "x");
      for (const r of refs) used.add(`${r.fixture}#${r.region}`);
    }
    const dead: string[] = [];
    for (const recipe of RECIPES) {
      const regions = extractSnippets(
        readFileSync(join(REPO_ROOT, "stories", recipe.fixture, `${recipe.fixture}.ink`), "utf-8"),
      );
      for (const region of regions.keys()) {
        if (!used.has(`${recipe.fixture}#${region}`)) {
          dead.push(`${recipe.fixture}#${region}`);
        }
      }
    }
    expect(dead, `unused snippet regions: ${dead.join(", ")}`).toEqual([]);
  });

  it("every catalog docPath and indexed file exists", () => {
    const missing: string[] = [];
    for (const entry of buildCatalog()) {
      if (!existsSync(join(DOCS_ROOT, entry.docPath))) {
        missing.push(`${entry.id}: ${entry.docPath}`);
      }
    }
    const index = JSON.parse(readFileSync(join(DOCS_ROOT, "index.json"), "utf-8"));
    for (const e of [...index.entries, ...index.tasks]) {
      if (!existsSync(join(DOCS_ROOT, e.file))) missing.push(`index: ${e.file}`);
    }
    expect(missing, `missing files: ${missing.join(", ")}`).toEqual([]);
  });

  it("every relative markdown link resolves inside the tree", () => {
    const broken: string[] = [];
    for (const full of allDocFiles()) {
      if (!full.endsWith(".md")) continue;
      const rel = relOf(full);
      const content = readFileSync(full, "utf-8");
      for (const match of content.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1];
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const targetPath = resolve(dirname(full), target.split("#")[0]);
        if (!targetPath.startsWith(DOCS_ROOT)) {
          broken.push(`${rel} -> ${target} (escapes the tree)`);
        } else if (!existsSync(targetPath)) {
          broken.push(`${rel} -> ${target}`);
        }
      }
    }
    expect(broken, `broken links: ${broken.join(", ")}`).toEqual([]);
  });

  it("pages respect the small-context size caps", () => {
    const EXEMPT = new Set([
      "index.md",
      "index-symbols.md",
      "SUMMARY.md",
      "llms.txt",
      "index.json",
      "api.json",
      "reference/reserved.md",
      "diagnostics/index.md",
      // A walkthrough people read top to bottom, not a lookup page.
      "DIRECTORS_GUIDE.md",
      // The one sanctioned over-cap grouped page: all 20 wheel tags are one
      // feature and belong in one read (~1.2K tokens, still small-context OK).
      "reference/tags/wheel.md",
    ]);
    const over: string[] = [];
    for (const full of allDocFiles()) {
      const rel = relOf(full);
      if (EXEMPT.has(rel) || !rel.endsWith(".md")) continue;
      const words = wordCount(readFileSync(full, "utf-8"));
      const cap = rel.startsWith("reference/tags/") ||
        rel.startsWith("reference/functions/") ||
        rel.startsWith("reference/variables/") ||
        rel.startsWith("diagnostics/")
          ? 700
          : 1000;
      if (words > cap) over.push(`${rel} (${words} words > ${cap})`);
    }
    expect(over, `pages over cap: ${over.join(", ")}`).toEqual([]);
  });

  it("no private paths or repo-internal references leak into the tree", () => {
    const leaks: string[] = [];
    for (const full of allDocFiles()) {
      const rel = relOf(full);
      const content = readFileSync(full, "utf-8");
      if (content.includes("/Users/")) leaks.push(`${rel}: absolute user path`);
      if (/\]\((\.\.\/)*(docs|src|src-tauri|scripts)\//.test(content)) {
        leaks.push(`${rel}: link into the private repo tree`);
      }
    }
    expect(leaks, `leaks: ${leaks.join(", ")}`).toEqual([]);
  });

  it("no raw angle brackets outside code spans (CommonMark hazard)", () => {
    const hazards: string[] = [];
    for (const full of allDocFiles()) {
      if (!full.endsWith(".md")) continue;
      const rel = relOf(full);
      const prose = proseOnly(readFileSync(full, "utf-8"));
      if (/(^|[^\\])</m.test(prose)) hazards.push(rel);
    }
    expect(hazards, `raw < in: ${hazards.join(", ")}`).toEqual([]);
  });
});
