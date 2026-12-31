// Buttons, popups and panels look the same everywhere because one stylesheet
// says how: dialog-system.css. These checks keep it that way.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/lib/styles/dialog-system.css", "utf8");

const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".svelte"))
  .map((f) => ({ name: f.replaceAll("\\", "/"), source: readFileSync(join("src", f), "utf8") }));

/** Classes no component may restyle. */
const SHARED =
  /\.(btn(-[a-z]+)?|confirm-(overlay|dialog|actions)|dialog-(title|note|error|close|input|check)|panel-(container|actions|head|tabs?|tab-flag)|overlay-panel|ui-progress(-fill|-stats)?)(?![\w-])/;

function restyledSelectors(source: string): string[] {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(source)?.[1] ?? "";
  return style
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/[{}]/)
    .filter((_, i, all) => i < all.length - 1)
    // A rule that steps around the shared classes is not restyling them.
    .map((s) => s.replace(/:not\([^)]*\)/g, "").trim())
    .filter((s) => !s.includes(";") && SHARED.test(s));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function token(name: string): string {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(css)?.[1];
  expect(value, `--${name} is missing from dialog-system.css`).toBeTruthy();
  return value!;
}

describe("dialog system", () => {
  it("the restyle check finds a restyled class", () => {
    expect(restyledSelectors("<style>.x .btn-go { color: red; }</style>")).toEqual([".x .btn-go"]);
    expect(restyledSelectors("<style>button:not(.btn) { color: red; }</style>")).toEqual([]);
  });

  it("no component restyles a shared class", () => {
    const found = files.flatMap((f) => restyledSelectors(f.source).map((s) => `${f.name}: ${s}`));
    expect(found).toEqual([]);
  });

  it("every button in a shared dialog's action row uses a shared button class", () => {
    const found: string[] = [];
    for (const f of files) {
      for (const [, row] of f.source.matchAll(/<div class="confirm-actions">([\s\S]*?)<\/div>/g)) {
        for (const [tag] of row.matchAll(/<button\b[^>]*/g)) {
          // class="btn btn-go" or class={['btn', cond ? 'btn-stop' : 'btn-go']}
          if (!/class=("btn |\{\['btn', [^\]]*)btn-(go|stop|primary|secondary|danger)\b/.test(tag)) found.push(`${f.name}: ${tag}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it.each(["btn-go", "btn-go-hover", "btn-stop", "btn-stop-hover", "btn-primary", "btn-primary-hover"])(
    "white text on --%s is readable (4.5:1)",
    (name) => {
      expect(contrast("#ffffff", token(name))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("red text on a dialog is readable (4.5:1)", () => {
    expect(contrast(token("ui-danger-text"), token("ui-surface"))).toBeGreaterThanOrEqual(4.5);
  });
});
