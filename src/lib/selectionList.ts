/**
 * Pure navigation logic for the SelectionList overlay (the generic
 * list-selection primitive — outfit menus today, character/level pickers
 * later). Mirrors the wheel.ts pairing: every input-math decision lives here
 * so it is unit-testable and the component stays a thin shell.
 *
 * Nothing in this file knows about outfits, Svelte, or the DOM beyond plain
 * numbers — keep it that way so future consumers (character select, class
 * pickers) reuse it unchanged.
 */

/** One selectable row. Generic — the data source decides what these mean. */
export interface SelectionOption {
  /** Stable identifier returned on confirm. */
  id: string;
  /** Short human-facing row title. */
  label: string;
  /** Optional one-line description shown under the label. */
  description?: string;
  /** Optional square thumbnail URL; null/undefined renders a placeholder. */
  thumbnailUrl?: string | null;
}

/**
 * Move a highlight index by `delta`, wrapping in both directions
 * (…→ count-1 → 0 → 1 …). Wrapping matches controller ergonomics — holding
 * down past the end should come back around, same contract as
 * advancePlaylistCursor in mediaService. Returns 0 for an empty list.
 */
export function moveIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return ((current + delta) % count + count) % count;
}

// Stick/D-pad reading and hold-to-repeat timing live in $lib/input/holdRepeat —
// the ONE repeat curve every controller-driven list uses (2026-09-24; the
// old stick-only stepFromAxis curve here was retired in its favour).

/**
 * Scroll-position math: the minimal scrollTop that keeps row `index` fully
 * visible in a viewport of `viewportH` px with uniform `rowH` px rows.
 * Returns the current scrollTop unchanged when the row is already visible.
 */
export function ensureVisibleScrollTop(
  index: number,
  rowH: number,
  viewportH: number,
  scrollTop: number
): number {
  const rowTop = index * rowH;
  const rowBottom = rowTop + rowH;
  if (rowTop < scrollTop) return rowTop;
  if (rowBottom > scrollTop + viewportH) return rowBottom - viewportH;
  return scrollTop;
}
