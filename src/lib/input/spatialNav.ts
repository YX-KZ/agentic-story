/**
 * Spatial navigation geometry — pick the next focus target in a direction.
 *
 * Pure (plain boxes in, index out) so the "which element is 'down' from
 * here" decision is unit-testable without a DOM. The DOM half — scopes,
 * candidate collection, the gamepad poll, the highlight — lives in
 * `src/lib/launcher/padNavigator.ts`.
 *
 * Scoring (the standard TV/console heuristic): a candidate must lie in the
 * pressed direction's half-plane; among those, the lowest
 * `primary + ORTHOGONAL_WEIGHT * orthogonal` wins, where `primary` is the
 * edge-to-edge gap along the pressed axis and `orthogonal` is the gap
 * between the two boxes' spans on the other axis (0 when they overlap). So
 * "down" prefers the element directly beneath over a nearer one off to the
 * side, but still reaches a lone off-axis element when nothing is aligned.
 */

export type NavDirection = "up" | "down" | "left" | "right";

export interface NavBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How much sideways misalignment costs relative to forward distance. */
export const ORTHOGONAL_WEIGHT = 2;

/** Gap between two 1-D spans; 0 when they overlap. */
function spanGap(a0: number, a1: number, b0: number, b1: number): number {
  if (b1 < a0) return a0 - b1;
  if (b0 > a1) return b0 - a1;
  return 0;
}

/**
 * Index of the best candidate in `dir` from `from`, or -1 when nothing lies
 * that way (the caller keeps focus where it is — no wrap-around; edges of
 * the screen are edges).
 */
export function pickNext(from: NavBox, candidates: NavBox[], dir: NavDirection): number {
  const fcx = from.x + from.w / 2;
  const fcy = from.y + from.h / 2;
  let best = -1;
  let bestScore = Infinity;
  let bestCenterDist = Infinity;

  candidates.forEach((c, i) => {
    const ccx = c.x + c.w / 2;
    const ccy = c.y + c.h / 2;
    // Half-plane test on CENTERS (1px slack so same-row siblings with
    // sub-pixel jitter don't count as "below").
    let inDirection: boolean;
    let primary: number;
    let orthogonal: number;
    switch (dir) {
      case "down":
        inDirection = ccy > fcy + 1;
        primary = Math.max(0, c.y - (from.y + from.h));
        orthogonal = spanGap(from.x, from.x + from.w, c.x, c.x + c.w);
        break;
      case "up":
        inDirection = ccy < fcy - 1;
        primary = Math.max(0, from.y - (c.y + c.h));
        orthogonal = spanGap(from.x, from.x + from.w, c.x, c.x + c.w);
        break;
      case "right":
        inDirection = ccx > fcx + 1;
        primary = Math.max(0, c.x - (from.x + from.w));
        orthogonal = spanGap(from.y, from.y + from.h, c.y, c.y + c.h);
        break;
      case "left":
        inDirection = ccx < fcx - 1;
        primary = Math.max(0, from.x - (c.x + c.w));
        orthogonal = spanGap(from.y, from.y + from.h, c.y, c.y + c.h);
        break;
    }
    if (!inDirection) return;

    const score = primary + ORTHOGONAL_WEIGHT * orthogonal;
    const centerDist = Math.hypot(ccx - fcx, ccy - fcy);
    // Tie-break on center distance so equal-score candidates pick the
    // nearer one deterministically.
    if (score < bestScore || (score === bestScore && centerDist < bestCenterDist)) {
      best = i;
      bestScore = score;
      bestCenterDist = centerDist;
    }
  });

  return best;
}

/**
 * Page up/down: walk `pickNext` steps in `dir` until the highlight has
 * travelled at least `distance` px (typically ~80% of the visible scroll
 * area), and return the last candidate reached — or -1 when nothing lies
 * that way. Walking the same neighbour chain as the D-pad keeps paging
 * consistent with single steps (it never skips into another column).
 */
export function pickPage(
  from: NavBox,
  candidates: NavBox[],
  dir: "up" | "down",
  distance: number
): number {
  let cursor = from;
  let last = -1;
  for (let guard = 0; guard < candidates.length; guard++) {
    const next = pickNext(cursor, candidates, dir);
    if (next < 0 || next === last) break;
    last = next;
    cursor = candidates[next];
    if (Math.abs(cursor.y - from.y) >= distance) break;
  }
  return last;
}
