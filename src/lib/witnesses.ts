/**
 * Pure witness-list computation for memory storage.
 *
 * Extracted from StoryPlayer so the filtering rules are unit-testable:
 * room tokens that are empty or that don't resolve to a known character
 * slot must never be recorded as witnesses (e.g. `# room: guard, $wire$`
 * with an empty wire VAR, or a typo'd slot name).
 */

/**
 * Build the witness list for a stored exchange.
 *
 * - `"player"` is always a witness.
 * - The speaker is always a witness; it comes from the engine's own
 *   `# speaker:` handling, so an unresolvable speaker is kept as-is
 *   (matching historical behavior) rather than dropped.
 * - Room tokens are dropped when empty/whitespace or when `resolveKnown`
 *   returns null (token is neither a slot name nor a slotted character id).
 *
 * @param roomTokens tokens from the `# room:` tag (already split)
 * @param speaker    current speaker slot name or character id, if any
 * @param resolveKnown maps a token to a character store id, or null if the
 *                     token is unknown
 * @param onUnknownToken optional callback for dropped unknown room tokens
 */
export function computeWitnessList(
  roomTokens: string[] | undefined,
  speaker: string | undefined,
  resolveKnown: (token: string) => string | null,
  onUnknownToken?: (token: string) => void,
): string[] {
  const witnesses = new Set<string>(["player"]);
  if (speaker) {
    witnesses.add(resolveKnown(speaker) ?? speaker);
  }
  if (roomTokens) {
    for (const raw of roomTokens) {
      const token = raw.trim();
      if (token.length === 0) continue;
      const resolved = resolveKnown(token);
      if (resolved === null) {
        onUnknownToken?.(token);
        continue;
      }
      witnesses.add(resolved);
    }
  }
  return Array.from(witnesses);
}
