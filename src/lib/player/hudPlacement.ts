/**
 * HUD action bar placement — pure geometry, no DOM.
 *
 * The bar must never overlap the text layer, and it must not chase the text
 * layer around either. So it ratchets: it starts as a vertically centred
 * column on the left edge; when the text layer actually reaches it, it slides
 * UP to clear it and stays there — text shrinking never brings it back down.
 * When a column can't fit above the text at all, the whole set becomes ONE
 * horizontal row along the top (never a wrapped half-column/half-row).
 * Only a fresh resolve (`current: null`, i.e. a window/container resize) can
 * move it back down. Phones/narrow portrait always get a bottom row that the
 * text layer sits on top of.
 *
 * The DOM half (measuring the text layer's rects, the rail element, the
 * ResizeObservers) lives in StoryPlayer.svelte.
 */

export type HudMode = "column" | "top-row" | "bottom-row";

export interface HudRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HudPlacement {
  mode: HudMode;
  /** Column top in container px (0 for the row modes). */
  top: number;
}

export interface HudPlacementInput {
  containerH: number;
  /** Phone / narrow portrait → always the bottom row. */
  compact: boolean;
  /** The bar's column footprint: left edge (x), size. `y` is ignored. */
  column: { x: number; w: number; h: number };
  /** Text-layer pieces (text box, choices, input, status items), container px. */
  obstacles: HudRect[];
  /** Highest the column may go (below the top inset / corner rail). */
  topInset: number;
  /** Breathing room kept between the bar and an obstacle. */
  gap: number;
  /** The placement on screen now; null = start fresh (resize / first frame). */
  current: HudPlacement | null;
  /** Mouse over the bar, a hold in progress, or a D-pad light on a HUD button:
   *  never move it out from under the player. */
  frozen: boolean;
}

export interface HudPlacementResult extends HudPlacement {
  /** A move was wanted but deferred because the bar was frozen. */
  pending: boolean;
}

/**
 * The media query for "compact" — the same portrait/narrow signal the
 * overlay system uses for corner compaction (overlay-system.css §2), minus
 * its short-landscape clause: a short desktop window still has room for a
 * column or a top row. One constant so the matchMedia call and the docs agree.
 */
export const HUD_COMPACT_QUERY = "(max-aspect-ratio: 1/1), (max-width: 600px)";

function overlapsX(a: { x: number; w: number }, b: HudRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x;
}

function blockers(
  column: { x: number; w: number; h: number },
  top: number,
  obstacles: HudRect[],
  gap: number,
): HudRect[] {
  return obstacles.filter(
    (o) =>
      o.w > 0 &&
      o.h > 0 &&
      overlapsX(column, o) &&
      top < o.y + o.h + gap &&
      top + column.h + gap > o.y,
  );
}

export function resolveHudPlacement(input: HudPlacementInput): HudPlacementResult {
  const { compact, column, obstacles, topInset, gap, current, frozen, containerH } = input;

  if (compact) {
    const moved = current !== null && current.mode !== "bottom-row";
    if (moved && frozen) return { ...current!, pending: true };
    return { mode: "bottom-row", top: 0, pending: false };
  }

  // Fresh resolve starts centred; otherwise the ratchet keeps where it is.
  // A top row (or a bottom row left over from compact, now gone) stays a
  // top row until a fresh resolve — it never drops back by itself.
  let start: HudPlacement;
  if (current === null || current.mode === "bottom-row") {
    start = { mode: "column", top: Math.max(topInset, Math.round((containerH - column.h) / 2)) };
  } else {
    start = current;
  }
  if (start.mode === "top-row") {
    return { ...start, pending: false };
  }

  // Push up past everything the column touches. Loop because clearing one
  // piece can land on another stacked above it (bounded by obstacle count).
  let top = start.top;
  for (let i = 0; i <= obstacles.length; i++) {
    const hit = blockers(column, top, obstacles, gap);
    if (hit.length === 0) break;
    top = Math.min(top, ...hit.map((o) => o.y - gap - column.h));
  }

  let next: HudPlacement =
    top < topInset ? { mode: "top-row", top: 0 } : { mode: "column", top: Math.round(top) };

  if (current !== null && frozen && (next.mode !== current.mode || next.top !== current.top)) {
    return { ...current, pending: true };
  }
  return { ...next, pending: false };
}

/**
 * One shared label size for a row of equal-width buttons: the largest size
 * (≤ base) at which every label fits its slot, never below `floor`. Labels
 * that still don't fit at the floor are ellipsized by CSS.
 *
 * @param naturalWidths each label's width rendered at `base` px
 * @param slotWidths    each label's available width (same order)
 */
export function fitRowFontSize(
  naturalWidths: number[],
  slotWidths: number[],
  base: number,
  floor = 11,
): number {
  let size = base;
  naturalWidths.forEach((natural, i) => {
    const slot = slotWidths[i] ?? 0;
    if (natural <= 0 || slot <= 0) return;
    if (natural > slot) size = Math.min(size, (base * slot) / natural);
  });
  // Half-pixel steps: stable against sub-pixel jitter between measures.
  return Math.max(floor, Math.floor(size * 2) / 2);
}
