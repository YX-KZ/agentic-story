/**
 * Renders the shipped `INK_REFERENCE.md` from the central tag registry —
 * the generated, always-fresh counterpart to the hand-written
 * `INK_EXTENSIONS.md` overview.
 *
 * Pure function of the registry: no filesystem access here (the writer lives
 * in scripts/generate-ink-reference.ts; the freshness test in
 * inkReference.test.ts re-renders and diffs against the committed file).
 *
 * Doc-split rule: reserved names appear ONLY in the compact "do not use"
 * appendix, without feature descriptions — external docs must not advertise
 * unbuilt features.
 */

import {
  TAG_REGISTRY,
  TAG_FAMILIES,
  RESERVED_FUTURE_EXTERNALS,
  RESERVED_EXTERNAL_PREFIXES,
  RESERVED_EXTERNAL_FAMILY_PREFIXES,
  RESERVED_TAG_PREFIXES,
  RESERVED_TAG_NAMES,
  BLOCK_NAMES,
  RESERVED_VAR_PREFIXES,
  RESERVED_PREFIX_EXEMPT_VARS,
  SLOT_VARS,
  AUTHOR_TAG_PREFIX,
  STORY_METADATA_VARS,
  RESERVED_IDENTIFIERS,
  RESERVED_KEYWORDS,
  TIMER_DURATION_PRESETS,
  FRAMEWORK_EXTERNALS,
  FRAMEWORK_RESULT_VARS,
  type TagEntry,
  type ValueGrammar,
} from "./inkTagRegistry";
import { PUBLIC_API_LABEL } from "./inkCatalog";

/** Escape raw pipes so table cells survive (also inside backticks). */
function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|");
}

function grammarLabel(g: ValueGrammar): string {
  switch (g.kind) {
    case "prose":
      return "prose";
    case "enum": {
      const values = g.values.join(" \\| ");
      return `\`${values}\``;
    }
    case "boolean":
      return "`true`/`false` (bare tag ≡ `true`)";
    case "number": {
      const bounds =
        g.min !== undefined || g.max !== undefined
          ? ` ${g.min ?? ""}–${g.max ?? ""}`
          : "";
      return `number${g.integer ? " (integer)" : ""}${bounds}`;
    }
    case "seconds":
      return "seconds or preset";
    case "comma-list":
      return "comma-list";
    case "divert":
      return "`-> knot_name`";
    case "compound":
      return `\`${escapeCell(g.pattern)}\``;
    case "delta-expr":
      return "`+N` / `-N` / `N`";
    case "flag":
      return "flag (no value)";
  }
}

interface NamedEntry {
  key: string;
  entry: TagEntry;
}

function implementedTags(): NamedEntry[] {
  return Object.entries(TAG_REGISTRY)
    .map(([key, entry]) => ({ key, entry: entry as TagEntry }))
    .filter(({ entry }) => entry.status === "implemented" && !entry.internal);
}

function reservedTags(): NamedEntry[] {
  return Object.entries(TAG_REGISTRY)
    .map(([key, entry]) => ({ key, entry: entry as TagEntry }))
    .filter(({ entry }) => entry.status === "reserved");
}

/** Group implemented tags for readable sections. Order matters (render order). */
const TAG_GROUPS: ReadonlyArray<{ title: string; match: (key: string) => boolean }> = [
  {
    title: "Dialogue & scene",
    match: (k) =>
      [
        "speaker", "type", "max_exchanges", "max_statements", "show_choices",
        "input", "room", "addressing", "interjections", "beat", "goal",
        "goal_choice", "after_exchanges", "input_var",
      ].includes(k),
  },
  {
    title: "Memory",
    match: (k) => k.startsWith("memory_") || k === "no_memory" || k === "no_image_context",
  },
  {
    title: "Stats & scoring",
    match: (k) =>
      k.startsWith("score_") ||
      ["stat", "llm_scoring", "standing_target", "trait_observer"].includes(k),
  },
  { title: "Media", match: (k) => k.startsWith("media") },
  { title: "Timers", match: (k) => k.startsWith("timer") },
  { title: "Metronome", match: (k) => k.startsWith("metronome_") },
  { title: "QTE", match: (k) => k.startsWith("qte_") },
  { title: "Audio", match: (k) => k === "sfx" },
  { title: "HUD actions", match: (k) => k.startsWith("hud_") },
  { title: "Outfits", match: (k) => k.startsWith("outfit") },
];

export function renderInkReference(): string {
  const lines: string[] = [];
  const push = (s = "") => lines.push(s);

  push(`# Agentic Ink ${PUBLIC_API_LABEL} Reference`);
  push();
  push("<!-- GENERATED FILE — do not edit by hand. -->");
  push("<!-- Source of truth: src/lib/inkTagRegistry.ts. Regenerate with: pnpm gen:reference -->");
  push();
  push(
    `The complete Agentic Ink ${PUBLIC_API_LABEL} API surface, generated from the engine's tag ` +
      "registry. For the guided introduction and the rules of the dialect, read " +
      "[INK_EXTENSIONS.md](INK_EXTENSIONS.md) first."
  );
  push();
  push(
    "**The 2.0 contract:** this surface only ever grows. Tags, functions, and " +
      "variables listed here keep their names, value grammars, and behavior in " +
      "every 2.x release — a 2.0 story never needs updating. Stories that " +
      "declare a 1.x schema (the 2.0 beta) load and mean the same as 2.0. " +
      "Unknown or misused tags warn and the story still plays; the one hard " +
      "block is a story declaring a newer `_agentic_ink_schema` than the engine supports."
  );
  push();
  push("Lifecycle: **sticky** tags persist within a knot until overridden and clear on knot");
  push("change; **per-beat** tags fire once and clear. Values marked *expands `$var$`* run");
  push("variable expansion before use. Durations are **seconds** or a named preset");
  push(`(${TIMER_DURATION_PRESETS.map((p) => `\`${p}\``).join(", ")}); unit suffixes are illegal.`);
  push();

  // ---- Implemented tags by group ----
  push("## Tags");
  const seen = new Set<string>();
  for (const group of TAG_GROUPS) {
    const members = implementedTags().filter(
      ({ key }) => !seen.has(key) && group.match(key)
    );
    if (members.length === 0) continue;
    members.forEach(({ key }) => seen.add(key));
    push();
    push(`### ${group.title}`);
    push();
    push("| Tag | Lifecycle | Value | Description |");
    push("|-----|-----------|-------|-------------|");
    for (const { key, entry } of members) {
      const expands = entry.expandable ? " *(expands `$var$`)*" : "";
      push(
        `| \`# ${key}:\` | ${entry.lifecycle} | ${grammarLabel(entry.value)}${expands} | ${escapeCell(entry.doc)} |`
      );
    }
  }
  const ungrouped = implementedTags().filter(({ key }) => !seen.has(key));
  if (ungrouped.length > 0) {
    push();
    push("### Other");
    push();
    push("| Tag | Lifecycle | Value | Description |");
    push("|-----|-----------|-------|-------------|");
    for (const { key, entry } of ungrouped) {
      const expands = entry.expandable ? " *(expands `$var$`)*" : "";
      push(
        `| \`# ${key}:\` | ${entry.lifecycle} | ${grammarLabel(entry.value)}${expands} | ${escapeCell(entry.doc)} |`
      );
    }
  }

  // ---- Dynamic families ----
  push();
  push("## Per-character-slot tag families");
  push();
  push("`<slot>` is a character slot name from the story's `/* CHARACTERS: */` block.");
  push();
  push("| Tag | Lifecycle | Value | Description |");
  push("|-----|-----------|-------|-------------|");
  for (const family of TAG_FAMILIES) {
    const expands = family.expandable ? " *(expands `$var$`)*" : "";
    push(
      `| \`# ${family.prefix}<slot>:\` | ${family.lifecycle} | ${grammarLabel(family.value)}${expands} | ${escapeCell(family.doc)} |`
    );
  }

  // ---- Framework externals ----
  push();
  push("## Framework functions (auto-declared EXTERNALs)");
  push();
  push("Provided automatically — no `EXTERNAL` declaration needed. A redundant manual");
  push("declaration with the identical signature is accepted with a warning; one with a");
  push("different argument count is a compile error. Arguments are positional,");
  push("fixed-arity, and time values are **seconds**, decimals allowed (`pacing_pause(1.5)`).");
  push("The one exception: the sub-second flourishes `screen_shake`/`screen_flash` take");
  push("`duration_ms` (milliseconds), as the argument name says.");
  push();
  push("| Function |");
  push("|----------|");
  for (const ext of FRAMEWORK_EXTERNALS) {
    push(`| \`~ ${ext.signature}\` |`);
  }

  // ---- Result variables ----
  push();
  push("## Framework result variables (auto-declared VARs)");
  push();
  push("Written by the engine at runtime; read them freely (`{last_media_filename}`).");
  push("Redeclaring one with `VAR` is allowed — the auto-injector skips it.");
  push();
  push("| Variable | Default |");
  push("|----------|---------|");
  for (const v of FRAMEWORK_RESULT_VARS) {
    push(`| \`${v.name}\` | \`${v.default}\` |`);
  }

  // ---- Story metadata VARs ----
  push();
  push("## Story metadata variables (`_` VARs you declare)");
  push();
  push("Declare these at the top of the story; the launcher and the engine read them once at");
  push("load. Every other leading-underscore VAR belongs to the framework (lint warns).");
  push();
  push("| Variable | Value | Meaning |");
  push("|----------|-------|---------|");
  for (const v of STORY_METADATA_VARS) {
    if (v.name === "_game_engine") continue; // reserved (game.js not built) — appendix only
    const value =
      v.kind === "list" ? 'quoted comma list' : v.kind === "bool" ? "`true` / `false`" : v.kind === "number" ? "number" : "quoted string";
    push(`| \`${v.name}\` | ${value} | ${escapeCell(v.doc)} |`);
  }

  // ---- Reserved appendix (compact, no feature descriptions) ----
  push();
  push("## Appendix: reserved names — do not use");
  push();
  push(
    "These names are frozen for future engine features. The engine warns on the " +
      "tags/variables and refuses the EXTERNALs/keyword. No descriptions here by design."
  );
  push();
  push(
    `- **Reserved tags:** ${[...reservedTags().map(({ key }) => key), ...RESERVED_TAG_NAMES].map((key) => `\`# ${key}:\``).join(", ")}`
  );
  push(
    `- **Reserved tag namespaces:** ${RESERVED_TAG_PREFIXES.map((p) => `\`# ${p}*\``).join(", ")}`
  );
  push(
    `- **Reserved enum values:** ${Object.entries(TAG_REGISTRY)
      .flatMap(([key, entry]) => {
        const grammar = (entry as TagEntry).value;
        return grammar.kind === "enum" && grammar.reservedValues
          ? grammar.reservedValues.map((v) => `\`# ${key}: ${v}\``)
          : [];
      })
      .join(", ")}`
  );
  push(
    `- **Reserved EXTERNAL functions:** ${RESERVED_FUTURE_EXTERNALS.map((e) => `\`${e.name}\``).join(", ")}` +
      `; prefixes ${RESERVED_EXTERNAL_PREFIXES.map((p) => `\`${p}*\``).join(", ")}` +
      ` (error). Your own Ink functions, knots and stitches can't reuse a framework or reserved function name either (error). A function added in a later version never replaces a function, knot or stitch a story already defines.`
  );
  push(
    `- **Reserved block names:** a block comment whose first line is a name in capitals and a colon — built: ${BLOCK_NAMES.map((b) => `\`${b}\``).join(", ")}; any other warns.`
  );
  push(
    `- **Framework function families:** ${RESERVED_EXTERNAL_FAMILY_PREFIXES.map((p) => `\`${p}*\``).join(", ")}` +
      ` — future framework functions are only added under these (or \`game_*\`); an author function/EXTERNAL under one warns.`
  );
  push(
    `- **Reserved VAR prefixes:** ${RESERVED_VAR_PREFIXES.map((p) => `\`${p}\``).join(", ")}` +
      ` (\`_\` = every leading-underscore VAR; exempt: the result variables above, \`_direction_<slot>\`, and ${RESERVED_PREFIX_EXEMPT_VARS.map((v) => `\`${v}\``).join(", ")})`
  );
  push(
    `- **Per-slot VARs:** the framework owns exactly ${SLOT_VARS.map((v) => `\`<slot>${v.suffix}\``).join(", ")}` +
      ` and never adds another \`<slot>_*\` VAR — any other \`<slot>_<name>\` is yours. Future per-slot framework VARs use \`_<name>_<slot>\`.`
  );
  push(
    `- **Author-private tags:** \`# ${AUTHOR_TAG_PREFIX}*\` — never a framework tag, never warned about, ignored at runtime.`
  );
  push(
    `- **Reserved identifiers:** ${RESERVED_IDENTIFIERS.map((i) => `\`${i}\``).join(", ")}`
  );
  push(
    `- **Reserved keywords:** ${RESERVED_KEYWORDS.map((k) => `\`${k}\``).join(", ")} (line-leading; not supported — always an error)`
  );
  push();

  return lines.join("\n");
}
