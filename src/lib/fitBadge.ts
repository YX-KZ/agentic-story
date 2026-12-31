/**
 * Which fit badge a model gets, for every screen that lists models.
 *
 * A model that runs partly from system RAM is only "slower" when a large
 * part of it is there. One that keeps most of itself on the graphics card
 * (`FitEstimate.light_spill`, decided in Rust) plays fast and reads as
 * fitting, like one that sits on the card whole.
 */

import type { FitEstimate } from "$lib/bridge";

/** Hover text for a "Fits" badge on a model with a small part in RAM. */
export const LIGHT_SPILL_TITLE =
  "Most of this model runs on the graphics card and the rest from system RAM. It plays fast.";

/** Hover text for the "Fits — slower" badge. */
export const SLOWER_TITLE =
  "A large part of this model runs from system RAM instead of the graphics card. It works; replies are slower.";

/** The model runs well here: wholly on the graphics card, or with so little
 *  of it in system RAM that it still plays fast. The "Fits" badge. */
export function fitsOnThisPc(fit: FitEstimate | null | undefined): boolean {
  return fit?.verdict === "fits" || (fit?.verdict === "fits_spill" && fit.light_spill === true);
}

/** The model runs with a large part of it in system RAM: it works, and
 *  replies are slower than a size that stays on the card. The "Fits —
 *  slower" badge. */
export function fitsSlower(fit: FitEstimate | null | undefined): boolean {
  return fit?.verdict === "fits_spill" && fit.light_spill !== true;
}
