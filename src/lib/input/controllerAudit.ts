/**
 * Dev-only controller audit (never runs in release) — the runtime half of
 * the controller contract; the
 * static half is controllerContract.test.ts.
 *
 * Catches a popup that shipped without the markup that makes the one
 * navigator reach it: a visible, interactive surface painted at the popup
 * tiers (z-index ≥ the overlay-panel tier) that is not a modal
 * (`role="dialog" aria-modal="true"` / `role="menu"`), not inside a
 * registered navigator root, and not explicitly exempt (`data-pad-skip`).
 * Such a surface is unreachable with a controller — and, worse, can't be
 * dismissed by one.
 *
 * Same shape as the frosted-glass audit: a computed-style scan, at most
 * once every 10 s, triggered by DOM changes. Warns to the console.
 */

import { MODAL_SCOPES } from "./controllerInput";
import { padRootElements } from "./padNavigator";

/** --z-overlay-panel (overlay-system.css). Popups live at or above it. */
const POPUP_TIER_Z = 90;
const FOCUSABLE =
  'button, [href], input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

function describe(el: Element): string {
  const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "";
  return `${el.tagName.toLowerCase()}${cls}`;
}

/** Interactive popup-tier surfaces the navigator can't reach. */
export function findUnreachablePopups(doc: Document = document): string[] {
  if (typeof getComputedStyle !== "function") return [];
  const roots = padRootElements();
  const found: string[] = [];
  for (const el of doc.body.querySelectorAll<HTMLElement>("*")) {
    const style = getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "absolute") continue;
    const z = parseInt(style.zIndex, 10);
    if (!(z >= POPUP_TIER_Z)) continue;
    if (el.closest(MODAL_SCOPES) || el.closest("[data-pad-skip]") || el.closest("[hidden]")) continue;
    if (roots.some((r) => r.contains(el))) continue;
    if (el.getClientRects().length === 0 || style.visibility === "hidden") continue;
    if (!el.querySelector(FOCUSABLE)) continue;
    found.push(describe(el));
  }
  return found;
}

/**
 * Start the audit (call once from the root layout, dev builds only).
 * Returns the stop function.
 */
export function startControllerAudit(doc: Document = document): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  let last = 0;
  let pending: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    pending = null;
    last = Date.now();
    const gaps = findUnreachablePopups(doc);
    if (gaps.length > 0) {
      console.warn(
        '[controller] popup-tier surfaces a controller cannot reach — add role="dialog" aria-modal="true" (or role="menu"), or data-pad-skip if a pad must never use them:',
        gaps,
      );
    }
  };
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = setTimeout(run, Math.max(0, 10_000 - (Date.now() - last)));
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    if (pending) clearTimeout(pending);
  };
}
