/**
 * Authoring-kit docs renderer — turns the catalog into the generated half of
 * `authoring-kit/docs/` (per-symbol reference pages, diagnostics pages, the
 * keyword index, SUMMARY.md nav, llms.txt, api.json).
 *
 * Authored pages (START_HERE, AGENT_INSTRUCTIONS, recipes/, concepts/,
 * blocks/, grammar.md, lifecycle.md) are NOT produced here — they are
 * committed by hand and only listed in the generated index/nav. Recipe
 * snippet injection lives in docSnippets.ts.
 *
 * Output rules (small-LLM-first):
 * - plain CommonMark, no MDX/JSX/HTML beyond `<!-- keywords -->` comments;
 * - raw `<` escaped outside code spans (registry docs use `<slot>`, `<delta>`);
 * - every page opens with a greppable keywords comment;
 * - bundle-relative links only.
 */

import {
  buildCatalog,
  reservedSurface,
  grammarSummary,
  tagDocPath,
  functionDocPath,
  PUBLIC_API_LABEL,
  RECIPES,
  RESERVED_DOC_PATH,
  RESULT_VARS_DOC_PATH,
  FAMILIES_DOC_PATH,
  type CatalogEntry,
} from "./inkCatalog";
import { SHOWCASE_DIR, SHOWCASE_DOC_PATH, SHOWCASE_WINGS, showcaseFilesFor } from "./showcaseWings";
import { CONCEPT_ENTRIES, BLOCK_ENTRIES } from "./inkCatalogNotes";
import type { ValueGrammar } from "./inkTagRegistry";

/** Escape raw `<` outside backtick code spans (CommonMark HTML hazard). */
export function escapeAngles(text: string): string {
  let out = "";
  let inCode = false;
  for (const ch of text) {
    if (ch === "`") inCode = !inCode;
    if (ch === "<" && !inCode) out += "\\<";
    else out += ch;
  }
  return out;
}

/** Relative link from one bundle path to another. */
export function relLink(fromPath: string, toPath: string): string {
  const fromParts = fromPath.split("/").slice(0, -1);
  const toParts = toPath.split("/");
  while (fromParts.length && toParts.length && fromParts[0] === toParts[0]) {
    fromParts.shift();
    toParts.shift();
  }
  return [...fromParts.map(() => ".."), ...toParts].join("/");
}

function grammarDetail(v: ValueGrammar): string[] {
  const lines: string[] = [];
  if (v.kind === "enum") {
    lines.push(`- **Value:** one of ${v.values.map((x) => `\`${x}\``).join(" · ")}`);
    if (v.reservedValues?.length) {
      lines.push(
        `- **Reserved value names (no behavior yet):** ${v.reservedValues
          .map((x) => `\`${x}\``)
          .join(" · ")}`,
      );
    }
  } else if (v.kind === "compound") {
    lines.push(`- **Value:** \`${v.pattern}\``);
  } else if (v.kind === "flag") {
    lines.push(`- **Value:** none (a bare tag means \`true\`)`);
  } else if (v.kind === "seconds") {
    lines.push(
      "- **Value:** seconds (plain number) or a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`) — unit suffixes are illegal",
    );
  } else if (v.kind === "number") {
    const bounds = [
      v.integer ? "integer" : "number",
      v.min !== undefined ? `min ${v.min}` : "",
      v.max !== undefined ? `max ${v.max}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(`- **Value:** ${bounds}`);
  } else if (v.kind === "divert") {
    lines.push("- **Value:** `-> knot_name`");
  } else if (v.kind === "comma-list") {
    lines.push("- **Value:** comma-separated list (tokens trimmed, empties dropped)");
  } else if (v.kind === "boolean") {
    lines.push("- **Value:** `true` / `false` (bare tag means `true`)");
  } else {
    lines.push("- **Value:** prose");
  }
  return lines;
}

function keywordsComment(keywords: readonly string[]): string {
  return `<!-- keywords: ${keywords.join(", ")} -->`;
}

function renderEntrySection(
  entry: CatalogEntry,
  pagePath: string,
  byId: Map<string, CatalogEntry>,
  heading: string,
  showcaseLine = true,
): string[] {
  const lines: string[] = [];
  lines.push(`${heading} \`${entry.name}\``);
  lines.push("");
  // Registry tag docs are written without a closing period; catalog-note
  // summaries (functions, variables) end with one. Close only the former.
  const summary = escapeAngles(entry.summary);
  lines.push(/[.!?]$/.test(summary) ? summary : summary + ".");
  lines.push("");
  const meta: string[] = [];
  if (entry.kind === "tag" || entry.kind === "tag-family") {
    if (entry.lifecycle) {
      meta.push(
        `- **Lifecycle:** ${
          entry.lifecycle === "sticky"
            ? "sticky (persists within the knot, clears on knot change)"
            : "per-beat (fires once, then clears)"
        }`,
      );
    }
    if (entry.grammar) meta.push(...grammarDetail(entry.grammar));
    meta.push(`- **Expands \`$var$\`:** ${entry.expandable ? "yes" : "no"}`);
  } else if (entry.kind === "function") {
    meta.push(`- **Call as:** \`~ ${entry.signature}\``);
  } else if (entry.kind === "var" && entry.defaultValue !== undefined) {
    meta.push(`- **Auto-declared** (never write \`VAR\` for it); default \`${entry.defaultValue}\``);
  }
  lines.push(...meta);
  lines.push("");
  if (entry.note?.prose) {
    lines.push(escapeAngles(entry.note.prose));
    lines.push("");
  }
  const pitfalls = entry.note?.pitfalls ?? [];
  if (pitfalls.length) {
    lines.push("**Pitfalls**");
    lines.push("");
    for (const p of pitfalls) lines.push(`- ${escapeAngles(p)}`);
    lines.push("");
  }
  const related = (entry.note?.related ?? [])
    .map((id) => byId.get(id))
    .filter((e): e is CatalogEntry => Boolean(e));
  if (related.length) {
    lines.push(
      "**Related:** " +
        related
          .map((r) => `[\`${r.name}\`](${relLink(pagePath, r.docPath)})`)
          .join(", "),
    );
    lines.push("");
  }
  if (showcaseLine) lines.push(...showcaseExampleLines([entry]));
  return lines;
}

/**
 * Where the showcase sample uses these entries: one file of a few hundred
 * lines, not the whole story. Paths (not links): the sample lives outside the
 * docs tree, relative to the AgenticStory folder. A grouped page says it
 * once for the whole page, to stay inside its size cap.
 */
function showcaseExampleLines(entries: CatalogEntry[]): string[] {
  const files = [...new Set(entries.flatMap((e) => showcaseFilesFor(e.id)))];
  if (files.length === 0) return [];
  return [`**Showcase example:** ${files.map((f) => `\`${f}\``).join(", ")}`, ""];
}

/** The generated "showcase sample, file by file" page. */
function renderShowcasePage(): string {
  const lines: string[] = [];
  lines.push(
    keywordsComment([
      "showcase", "sample story", "example of a feature", "see it working", "which file shows",
      ...new Set(SHOWCASE_WINGS.flatMap((w) => w.keywords)),
    ]),
  );
  lines.push("");
  lines.push("# The showcase sample, file by file");
  lines.push("");
  lines.push(
    `\`${SHOWCASE_DIR}/\` is a sample story that uses every feature, with a comment on nearly every line. It is split into several files: \`_showcase.ink\` is the main file and each wing of its museum is a file under \`wings/\` ([how a story is split](${relLink(SHOWCASE_DOC_PATH, "reference/concepts/multi-file-stories.md")})). To see one feature working, open ONLY the file that shows it. Paths are relative to the AgenticStory folder.`,
  );
  lines.push("");
  lines.push("| File | What it shows | Ask for it as |");
  lines.push("|---|---|---|");
  for (const wing of SHOWCASE_WINGS) {
    // A pipe would end the table cell.
    const cell = (text: string) => escapeAngles(text).replace(/\|/g, "\\|");
    lines.push(
      `| \`${SHOWCASE_DIR}/${wing.file}\` | ${cell(wing.shows)} | ${cell(wing.keywords.join(", "))} |`,
    );
  }
  lines.push("");
  lines.push(
    "Each tag and function page under `reference/` names the file that demonstrates it (\"Showcase example\"). To find a knot by name, grep the folder for `=== knot_name`.",
  );
  lines.push("");
  lines.push(
    "The showcase is a shipped sample (its folder starts with `_`): the app refreshes it when the app is updated. Copy the folder to a name without `_` before changing it, and rename the main file to match the new folder name.",
  );
  lines.push("");
  return lines.join("\n").trimEnd() + "\n";
}

function pageTitle(pagePath: string, entries: CatalogEntry[]): string {
  if (entries.length === 1) return entries[0].name;
  const stem = pagePath.split("/").pop()!.replace(/\.md$/, "");
  return stem.replace(/-/g, " ");
}

/** Render every generated file. Returns bundle-relative path → content. */
export function renderGeneratedDocs(): Map<string, string> {
  const catalog = buildCatalog();
  const byId = new Map(catalog.map((e) => [e.id, e]));
  const files = new Map<string, string>();

  // ── Reference pages (grouped by docPath) ─────────────────────────────────
  const referencePages = new Map<string, CatalogEntry[]>();
  for (const entry of catalog) {
    if (entry.status !== "implemented") continue;
    if (entry.kind === "concept" || entry.kind === "block" || entry.kind === "recipe") {
      continue; // authored pages
    }
    if (entry.kind === "diagnostic") continue; // rendered below
    (referencePages.get(entry.docPath) ?? referencePages.set(entry.docPath, []).get(entry.docPath)!).push(
      entry,
    );
  }

  for (const [pagePath, entries] of referencePages) {
    const keywords = [...new Set(entries.flatMap((e) => e.note?.keywords ?? []))];
    const lines: string[] = [];
    lines.push(keywordsComment(keywords));
    lines.push("");
    if (entries.length === 1) {
      lines.push(...renderEntrySection(entries[0], pagePath, byId, "#"));
    } else {
      lines.push(`# ${escapeAngles(pageTitle(pagePath, entries))}`);
      lines.push("");
      lines.push(...showcaseExampleLines(entries));
      for (const entry of entries) {
        lines.push(...renderEntrySection(entry, pagePath, byId, "##", false));
      }
    }
    files.set(pagePath, lines.join("\n").trimEnd() + "\n");
  }

  // ── The showcase sample, file by file (from the wing table) ──────────────
  files.set(SHOWCASE_DOC_PATH, renderShowcasePage());

  // ── Diagnostics pages ────────────────────────────────────────────────────
  for (const entry of catalog) {
    if (entry.kind !== "diagnostic") continue;
    const lines: string[] = [];
    lines.push(keywordsComment([entry.name, "checker diagnostic", "lint rule"]));
    lines.push("");
    lines.push(`# \`${entry.name}\``);
    lines.push("");
    lines.push(escapeAngles(entry.summary));
    lines.push("");
    lines.push(escapeAngles(entry.note?.prose ?? ""));
    lines.push("");
    files.set(entry.docPath, lines.join("\n").trimEnd() + "\n");
  }

  // ── Reserved appendix ────────────────────────────────────────────────────
  {
    const r = reservedSurface();
    const lines: string[] = [];
    lines.push(keywordsComment(["reserved names", "do not use", "future features"]));
    lines.push("");
    lines.push("# Reserved names — do not use");
    lines.push("");
    lines.push(
      "These names are frozen for future releases and have NO behavior today. Using them warns at load and does nothing at runtime. Do not design a story around any of them.",
    );
    lines.push("");
    lines.push("## Reserved tags");
    lines.push("");
    for (const t of r.tags) lines.push(`- \`${t.name}\``);
    for (const name of r.tagNames) lines.push(`- \`${name}\``);
    lines.push("");
    lines.push("## Reserved functions");
    lines.push("");
    for (const sig of r.externals) lines.push(`- \`${escapeAngles(sig)}\``);
    lines.push("");
    lines.push("## Reserved prefixes and identifiers");
    lines.push("");
    lines.push(`- Tag prefixes: ${r.tagPrefixes.map((p) => `\`${p}\``).join(" · ")}`);
    lines.push(
      `- VAR prefixes: ${r.varPrefixes.map((p) => `\`${p}\``).join(" · ")} (\`_\` = every leading-underscore VAR; the exceptions are the documented \`_player_*\` identity VARs, \`_direction_<slot>\`, and the story metadata VARs ${r.metadataVars.map((v) => `\`${v}\``).join(" · ")})`,
    );
    lines.push(
      `- External prefixes: ${r.externalPrefixes.map((p) => `\`${p}\``).join(" · ")} (error), and the function families ${r.externalFamilyPrefixes.map((p) => `\`${p}\``).join(" · ")} (warning) — future framework functions are only added under these. Your own functions, knots and stitches can never reuse a framework or reserved function name (load error). A function added in a later version never replaces a function, knot or stitch your story already defines: the story's own name wins.`,
    );
    lines.push(
      `- Block names: a block comment whose first line is a name in capitals and a colon is framework space. ${r.blockNames.map((p) => `\`${p}\``).join(" · ")} are built; any other warns and is a plain comment today.`,
    );
    lines.push(`- Identifiers: ${r.identifiers.map((p) => `\`${p}\``).join(" · ")}`);
    lines.push(
      `- Keywords: ${r.keywords.map((p) => `\`${p}\``).join(" · ")} (not supported — always an error, never a future feature)`,
    );
    lines.push("");
    lines.push("## Names that are yours");
    lines.push("");
    lines.push(
      `- Tags starting with \`${r.authorTagPrefix}\` (\`# ${r.authorTagPrefix}todo: …\`) are author-private: never a framework tag, never warned about, ignored at runtime.`,
    );
    lines.push(
      `- Comment headers ${r.authorBlockNames.map((p) => `\`${p}:\``).join(" · ")} are never block names.`,
    );
    lines.push(
      "- VARs without a leading `_` outside the prefixes above, including `<slot>_<anything>` beyond the slot VARs the framework already declares — the framework never adds new `<slot>_` VARs (its future per-slot VARs are `_<name>_<slot>`).",
    );
    lines.push("");
    files.set(RESERVED_DOC_PATH, lines.join("\n").trimEnd() + "\n");
  }

  // ── index.json + index.md ────────────────────────────────────────────────
  const indexEntries = catalog
    .filter((e) => e.status === "implemented" && e.kind !== "recipe")
    .map((e) => ({
      id: e.id,
      name: e.name,
      file: e.docPath,
      keywords: e.note?.keywords ?? [],
      related: e.note?.related ?? [],
    }));
  const tasks = RECIPES.map((r) => ({
    task: r.task,
    keywords: r.keywords,
    file: r.docPath,
  }));
  files.set(
    "index.json",
    JSON.stringify({ apiVersion: PUBLIC_API_LABEL, entries: indexEntries, tasks }, null, 2) + "\n",
  );

  // index.md is the FIRST read of the agent path and must stay small: tasks
  // (whole workflows) plus concepts and a pointer to the full symbol listing.
  {
    const lines: string[] = [];
    lines.push(keywordsComment(["index", "search", "find a tag", "what tag does"]));
    lines.push("");
    lines.push(`# Index — Agentic Ink ${PUBLIC_API_LABEL}`);
    lines.push("");
    lines.push(
      "Match your task against the phrases below and open ONLY the matched files. Tasks first — they cover whole workflows. For a single symbol lookup (one tag/function/variable), grep [index-symbols.md](index-symbols.md) for a keyword, or construct the path directly: tag `# foo:` → `reference/tags/foo.md`, function `bar()` → `reference/functions/bar.md`.",
    );
    lines.push("");
    lines.push("## Tasks (recipes)");
    lines.push("");
    for (const t of tasks) {
      lines.push(`- ${t.task} — *${t.keywords.join(", ")}* → [${t.file}](${t.file})`);
    }
    lines.push("");
    lines.push("## Concepts");
    lines.push("");
    for (const e of indexEntries.filter((x) => byId.get(x.id)?.kind === "concept")) {
      lines.push(`- \`${e.name}\` — *${e.keywords.join(", ")}* → [${e.file}](${e.file})`);
    }
    lines.push("");
    files.set("index.md", lines.join("\n").trimEnd() + "\n");
  }

  // index-symbols.md is the grep target: every symbol with its search phrases.
  {
    const lines: string[] = [];
    lines.push(keywordsComment(["symbol index", "all tags", "all functions", "all variables"]));
    lines.push("");
    lines.push(`# Symbol index — Agentic Ink ${PUBLIC_API_LABEL}`);
    lines.push("");
    lines.push("Grep this file for what you need, then open only the matched page.");
    const kinds: Array<[string, string]> = [
      ["tag", "## Tags"],
      ["tag-family", "## Per-slot tag families"],
      ["function", "## Functions"],
      ["var", "## Variables"],
      ["block", "## Declaration blocks"],
    ];
    for (const [kind, heading] of kinds) {
      lines.push("");
      lines.push(heading);
      lines.push("");
      for (const e of indexEntries.filter((x) => byId.get(x.id)?.kind === kind)) {
        lines.push(
          `- \`${e.name}\` — *${e.keywords.join(", ")}* → [${e.file}](${e.file})`,
        );
      }
    }
    lines.push("");
    files.set("index-symbols.md", lines.join("\n").trimEnd() + "\n");
  }

  // ── llms.txt ─────────────────────────────────────────────────────────────
  files.set(
    "llms.txt",
    [
      `# Agentic Ink ${PUBLIC_API_LABEL} — local authoring docs`,
      "",
      "> Small per-topic files for writing Agentic Ink stories. Read",
      "> AGENT_INSTRUCTIONS.md first, then navigate via index.json (machine)",
      "> or index.md (grep-friendly). Never read a whole showcase story.",
      "",
      "- START_HERE.md: what this dialect is + the non-negotiable rules",
      "- DIRECTORS_GUIDE.md: how to direct characters; a first character and story",
      "- AGENT_INSTRUCTIONS.md: the write → check → fix workflow for agents",
      "- index.md: task recipes + concepts (read this first, it is small)",
      "- index-symbols.md: every tag/function/variable with search phrases (grep it)",
      "- index.json: the same index, structured, for machines",
      "- recipes/: one file per task, with tested code",
      "- reference/: one small file per tag/function/variable/concept",
      "- diagnostics/: one file per checker rule (the helpId targets)",
      "",
    ].join("\n"),
  );

  // ── api.json (full catalog, optional payload) ────────────────────────────
  files.set(
    "api.json",
    JSON.stringify(
      {
        apiVersion: PUBLIC_API_LABEL,
        entries: catalog.map((e) => ({
          id: e.id,
          kind: e.kind,
          name: e.name,
          status: e.status,
          file: e.docPath,
          summary: e.summary,
          lifecycle: e.lifecycle,
          grammar: e.grammar ? grammarSummary(e.grammar) : undefined,
          signature: e.signature,
          expandable: e.expandable,
          keywords: e.note?.keywords,
          related: e.note?.related,
        })),
      },
      null,
      2,
    ) + "\n",
  );

  // ── SUMMARY.md (mdBook nav) ──────────────────────────────────────────────
  {
    const lines: string[] = [];
    lines.push("# Summary");
    lines.push("");
    lines.push("[Start Here](START_HERE.md)");
    lines.push("[Director's Guide](DIRECTORS_GUIDE.md)");
    lines.push("[Authoring with an LLM](AGENT_INSTRUCTIONS.md)");
    lines.push("[Index](index.md)");
    lines.push("[Symbol Index](index-symbols.md)");
    lines.push("");
    lines.push("# Recipes");
    lines.push("");
    for (const r of RECIPES) {
      lines.push(`- [${r.task}](${r.docPath})`);
    }
    lines.push("");
    lines.push("# Concepts");
    lines.push("");
    for (const c of CONCEPT_ENTRIES) lines.push(`- [${c.name}](${c.docPath})`);
    lines.push("");
    lines.push("# Reference");
    lines.push("");
    const sortedRef = [...referencePages.keys()].sort();
    const sections: Array<[string, string]> = [
      ["reference/tags/", "Tags"],
      ["reference/functions/", "Functions"],
      ["reference/variables/", "Variables"],
    ];
    for (const [prefix, label] of sections) {
      lines.push(`- [${label}]()`);
      for (const p of sortedRef.filter((x) => x.startsWith(prefix))) {
        const entries = referencePages.get(p)!;
        lines.push(`  - [${escapeAngles(pageTitle(p, entries))}](${p})`);
      }
    }
    lines.push("");
    lines.push("# Declaration blocks");
    lines.push("");
    for (const b of BLOCK_ENTRIES) lines.push(`- [${b.name}](${b.docPath})`);
    lines.push("");
    lines.push("# Appendix");
    lines.push("");
    lines.push(`- [Reserved names](${RESERVED_DOC_PATH})`);
    lines.push("- [Diagnostics](diagnostics/index.md)");
    for (const entry of catalog.filter((e) => e.kind === "diagnostic")) {
      lines.push(`  - [${entry.name}](${entry.docPath})`);
    }
    lines.push("");
    files.set("SUMMARY.md", lines.join("\n").trimEnd() + "\n");
  }

  // Small diagnostics landing page (SUMMARY parent).
  {
    const lines: string[] = [];
    lines.push(keywordsComment(["diagnostics", "checker errors", "fix a warning"]));
    lines.push("");
    lines.push("# Diagnostics");
    lines.push("");
    lines.push(
      "One page per checker rule. When `agentic-story check` reports a finding, its help id names the matching file here.",
    );
    lines.push("");
    for (const entry of catalog.filter((e) => e.kind === "diagnostic")) {
      lines.push(`- [\`${entry.name}\`](${relLink("diagnostics/index.md", entry.docPath)}) — ${escapeAngles(entry.summary)}`);
    }
    lines.push("");
    files.set("diagnostics/index.md", lines.join("\n").trimEnd() + "\n");
  }

  return files;
}

export { FAMILIES_DOC_PATH, RESULT_VARS_DOC_PATH, tagDocPath, functionDocPath };
