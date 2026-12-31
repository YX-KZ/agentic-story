/**
 * Relationship stat → stage-direction ladder resolution.
 *
 * A ladder is a character-authored list of bands (`[standing]`/`[willing]`/
 * `[familiar]` in the TOML) mapping a stat value to a line of stage direction.
 * The character loader (`src-tauri/src/modules/character.rs`) parses each band's
 * `from` key, sorts the bands ascending, and validates that the lowest band sits
 * at the axis floor — so a non-empty ladder covers every value with no gaps.
 *
 * This resolver turns the current stat value into the active band's text, which
 * StoryPlayer injects live into the dialogue prompt (see `buildStatLadderLines`).
 * Pure + dependency-free so it's unit-testable in isolation.
 */
import type { StatBand } from "./bridge";

/**
 * Resolve a ladder band's text for `value`: the band with the largest `from`
 * that is ≤ value (a floor step-function). Bands are assumed sorted ascending by
 * `from` (loader-guaranteed). Returns null for an absent/empty ladder.
 */
export function resolveLadderBand(
  bands: ReadonlyArray<StatBand> | undefined,
  value: number
): string | null {
  if (!bands || bands.length === 0) return null;
  let active: string | null = null;
  for (const band of bands) {
    if (value >= band.from) active = band.text;
    else break;
  }
  return active;
}
