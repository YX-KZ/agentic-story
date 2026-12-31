/**
 * Regenerate the authoring-kit docs tree (`pnpm docs:generate`).
 *
 * - Renders every generated file (reference pages, diagnostics, index.json,
 *   index.md, SUMMARY.md, llms.txt, api.json) from the catalog.
 * - Re-injects recipe snippets from their stories/recipe_* fixtures.
 *
 * Authored pages are never overwritten (only their snippet blocks are
 * rewritten in place). The freshness tests in src/lib/inkDocs.test.ts fail
 * `pnpm test` when this script's output differs from what is committed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderGeneratedDocs } from "../src/lib/inkDocsRender";
import { extractSnippets, injectSnippets } from "../src/lib/docSnippets";
import { RECIPES } from "../src/lib/inkCatalog";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = join(SCRIPT_DIR, "..", "authoring-kit", "docs");
const STORIES_ROOT = join(SCRIPT_DIR, "..", "stories");

let written = 0;

for (const [relPath, content] of renderGeneratedDocs()) {
  const target = join(DOCS_ROOT, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  written++;
}

const snippetCache = new Map<string, Map<string, string>>();
function resolveSnippet(fixture: string, region: string): string {
  let regions = snippetCache.get(fixture);
  if (!regions) {
    const source = readFileSync(
      join(STORIES_ROOT, fixture, `${fixture}.ink`),
      "utf-8",
    );
    regions = extractSnippets(source);
    snippetCache.set(fixture, regions);
  }
  const code = regions.get(region);
  if (code === undefined) {
    throw new Error(`fixture ${fixture} has no snippet region "${region}"`);
  }
  return code;
}

let injected = 0;
for (const recipe of RECIPES) {
  const target = join(DOCS_ROOT, recipe.docPath);
  const markdown = readFileSync(target, "utf-8");
  const { content, refs } = injectSnippets(markdown, resolveSnippet);
  writeFileSync(target, content);
  injected += refs.length;
}

console.log(
  `docs:generate — ${written} generated files written, ${injected} snippets injected across ${RECIPES.length} recipes.`,
);
