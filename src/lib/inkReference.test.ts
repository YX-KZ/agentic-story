import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PUBLIC_API_LABEL } from "./inkCatalog";
import { renderInkReference } from "./inkReferenceRender";

// Freshness gate: the shipped INK_REFERENCE.md must be exactly what the
// registry renders. Runs in plain `pnpm test`, so any registry change that
// forgets to regenerate the reference fails CI-locally.

describe("INK_REFERENCE.md freshness", () => {
  it("matches renderInkReference() output — run `pnpm gen:reference` if this fails", () => {
    const committed = readFileSync("guides/INK_REFERENCE.md", "utf8");
    expect(committed.replace(/\n+$/, "")).toBe(renderInkReference().replace(/\n+$/, ""));
  });
});

// INK_EXTENSIONS.md is hand-written, so a version bump can't regenerate it.
// This fails until its "current version" line and header example follow
// PUBLIC_API_LABEL.
describe("INK_EXTENSIONS.md version", () => {
  it(`names Agentic Ink ${PUBLIC_API_LABEL} as the current version`, () => {
    const doc = readFileSync("guides/INK_EXTENSIONS.md", "utf8");
    expect(doc).toContain(`The current version is **Agentic Ink ${PUBLIC_API_LABEL}**.`);
    expect(doc).toContain(`VAR _agentic_ink_schema = "${PUBLIC_API_LABEL}"`);
  });
});
