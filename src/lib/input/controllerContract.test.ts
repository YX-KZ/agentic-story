// The controller contract,
// checked over the whole frontend source. These rules are what make a NEW
// element or popup controller-usable with zero controller code — the one
// navigator reaches anything focusable and traps to anything modal — so a
// change that breaks them fails here instead of in a player's hands.
//
// 1. Clickable things are real focusables. An `onclick` on a plain element
//    must carry `role` + `tabindex` (or be a backdrop: role="presentation"
//    / "none", whose click-outside is never the only way out — B/Escape is).
// 2. A popup is a modal. A component that paints at the popup tiers
//    (--z-modal / --z-overlay-panel / --z-analysis-dialog) or uses a backdrop
//    class must declare role="dialog" aria-modal="true" or role="menu".
// 3. One pad reader. Only the virtual controller (src/lib/input/) and the
//    gilrs polyfill (gamepadBridge.ts) call navigator.getGamepads().

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(SRC).filter((f) => !f.includes(`${join("src", "lib", "ink")}`));
const svelteFiles = files.filter((f) => f.endsWith(".svelte"));
const rel = (f: string) => relative(ROOT, f);

/** Markup only: drop <script>, <style> and comments. */
function markup(src: string): string {
  return src
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/** Opening tags with their attribute text (attribute values may hold `{…}`
 *  expressions with nested braces — matched two levels deep). */
const TAG = /<([a-zA-Z][\w:-]*)((?:[^<>{}]|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*?)\s*\/?>/g;
const NATIVE_FOCUSABLE = new Set(["button", "a", "input", "select", "textarea", "summary"]);
/** `onclick={(e) => e.stopPropagation()}` only keeps a click from bubbling —
 *  not a control. */
const STOPPER = /^\s*\(?\s*e(?:vent)?\s*\)?\s*=>\s*\{?\s*e(?:vent)?\.stopPropagation\(\)\s*;?\s*\}?\s*$/;

describe("controller contract", () => {
  it("every clickable element is a real focusable (or a backdrop)", () => {
    const violations: string[] = [];
    for (const f of svelteFiles) {
      for (const m of markup(readFileSync(f, "utf8")).matchAll(TAG)) {
        const [, name, attrs] = m;
        if (!/\bonclick\s*=/.test(attrs)) continue;
        // Components and svelte:* elements forward props — not DOM targets.
        if (NATIVE_FOCUSABLE.has(name.toLowerCase()) || /^[A-Z]/.test(name) || name.startsWith("svelte:")) continue;
        const handler = /onclick\s*=\s*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/.exec(attrs)?.[1] ?? "";
        if (STOPPER.test(handler)) continue;
        const role = /\brole\s*=\s*"([^"]+)"/.exec(attrs)?.[1];
        if (role === "presentation" || role === "none") continue;
        if (role && /\btabindex\s*=/.test(attrs)) continue;
        violations.push(`${rel(f)}: <${name} …onclick…> — use a <button>, or add role + tabindex`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("every popup-tier component declares a modal role", () => {
    const POPUP_TIER = /var\(--z-(?:modal|overlay-panel|analysis-dialog)\)|class="(?:confirm-overlay|dialog-backdrop|overlay-panel)\b/;
    const MODAL_ROLE = /role="dialog"[^>]*aria-modal="true"|aria-modal="true"[^>]*role="dialog"|role="menu"/;
    const violations = svelteFiles
      .filter((f) => POPUP_TIER.test(readFileSync(f, "utf8")))
      .filter((f) => !MODAL_ROLE.test(readFileSync(f, "utf8")))
      .map((f) => `${rel(f)}: paints at a popup tier but has no role="dialog" aria-modal="true" / role="menu"`);
    expect(violations).toEqual([]);
  });

  it("only the virtual controller reads the pad", () => {
    const allowed = (f: string) =>
      f.startsWith(join(SRC, "lib", "input") + sep) ||
      f === join(SRC, "lib", "gamepadBridge.ts") ||
      /\.test\.ts$/.test(f);
    const violations = files
      .filter((f) => /\.(ts|svelte)$/.test(f) && !allowed(f))
      .filter((f) => /\bgetGamepads\s*\(/.test(readFileSync(f, "utf8")))
      .map((f) => `${rel(f)}: calls navigator.getGamepads() — claim the virtual controller ($lib/input/controllerInput) instead`);
    expect(violations).toEqual([]);
  });
});
