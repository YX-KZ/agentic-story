// LLM slot contract guard (AGENTS.md §4).
//
// Slots 3+ belong to the characters' dialogue — one slot per character, its
// system prompt kept in the KV cache for the whole session. A helper call that
// lands there (media pick, classifier, judge) evicts that cache and the
// character's next line re-prefills everything. Media selection did exactly
// this for months by pinning a constant to 3.
//
// Dialogue call sites take their slot from the slot registry at runtime, so in
// source no fixed slot number may be 3 or above: neither a `*_SLOT` /
// `LLM_SLOT_*` constant nor an `idSlot:` literal. Behavioral counterpart:
// mediaPlanner.test.ts "LLM slot contract".

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DIALOGUE_SLOT_BASE } from "./player/slotRegistry";

// Repo-relative, like the other source-reading tests (vitest runs from the root).
const LIB_DIR = "src/lib";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "ink") continue; // vendored, minified inkjs bundle
      out.push(...sourceFiles(path));
    } else if (/\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

interface FixedSlot {
  file: string;
  line: number;
  text: string;
  slot: number;
}

function fixedSlots(): FixedSlot[] {
  // `const DECIDE_SLOT = 1`, `export const LLM_SLOT_MEMORY_QUERY = 1`, `idSlot: 3`.
  // DIALOGUE_SLOT_BASE is the registry's own base and does not match (_SLOT_BASE).
  const constant = /\bconst\s+([A-Z0-9_]*_SLOT|LLM_SLOT_[A-Z0-9_]+)\s*(?::\s*number\s*)?=\s*(\d+)/;
  const literal = /\bidSlot\s*:\s*(\d+)/;
  const found: FixedSlot[] = [];
  for (const path of sourceFiles(LIB_DIR)) {
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((text, i) => {
        const m = constant.exec(text) ?? literal.exec(text);
        if (!m) return;
        found.push({
          file: relative(LIB_DIR, path),
          line: i + 1,
          text: text.trim(),
          slot: Number(m[m.length - 1]),
        });
      });
  }
  return found;
}

describe("LLM slot contract", () => {
  it("finds the helper slot constants (the scan is not vacuous)", () => {
    const files = fixedSlots().map((s) => s.file);
    for (const expected of ["decide.ts", "mediaPlanner.ts", "outfitSelector.ts", "shotSelector.ts"]) {
      expect(files).toContain(expected);
    }
  });

  it("pins no fixed slot at or above the first dialogue slot", () => {
    const violations = fixedSlots()
      .filter((s) => s.slot >= DIALOGUE_SLOT_BASE)
      .map((s) => `${s.file}:${s.line}  ${s.text}`);
    expect(violations).toEqual([]);
  });
});
