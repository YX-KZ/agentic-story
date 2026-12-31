// Launcher cast fitting — pure helpers that match a story slot's
// CHARACTERS-block `requires:` / `min_stages:` / `tags:` against a
// character's capability summary (Rust `CharacterCapabilities`), so the
// picker can sort characters that fit to the top and badge the ones that
// don't. Requirements never block a pick: play degrades gracefully for a
// character that lacks them.

import type { CharacterCapabilities, CharacterIndexEntry } from "$lib/bridge";
import type { CharacterSlotDefinition } from "$lib/inkPreprocessor";

const NO_CAPABILITIES: CharacterCapabilities = {
  outfit_count: 0,
  has_default_outfit: false,
  max_stages: 0,
  transitions_declared: false,
  transitions_with_images: false,
  ladders: [],
};

/** What a slot asks of a character, in player-facing words (null = nothing). */
export function describeRequirements(slot: CharacterSlotDefinition | null | undefined): string | null {
  const requires = slot?.requires ?? [];
  if (requires.length === 0) return null;
  const minStages = slot?.minStages ?? 0;
  if (requires.includes("transitions")) {
    return minStages >= 2
      ? `Needs a staged outfit (${minStages}+ stages) with transitions`
      : "Needs a staged outfit with transitions";
  }
  if (requires.includes("staged_outfit")) {
    return minStages >= 2 ? `Needs a staged outfit (${minStages}+ stages)` : "Needs a staged outfit";
  }
  return "Needs an outfit";
}

/**
 * The requirements this character is missing for the slot, as short labels
 * ("outfit", "staged outfit", "3+ stages", "transitions", "transition images").
 * Empty = fits (or the slot asks for nothing).
 */
export function missingRequirements(
  slot: CharacterSlotDefinition | null | undefined,
  character: CharacterIndexEntry
): string[] {
  const requires = slot?.requires ?? [];
  if (requires.length === 0) return [];
  const caps = character.capabilities ?? NO_CAPABILITIES;
  const missing: string[] = [];

  if (caps.outfit_count === 0) {
    // Nothing above "has an outfit" can hold either; name the whole ask once.
    missing.push(requires.includes("staged_outfit") ? "staged outfit" : "outfit");
    if (requires.includes("transitions")) missing.push("transitions");
    return missing;
  }
  if (requires.includes("staged_outfit") && caps.max_stages < 2) {
    missing.push("staged outfit");
  } else if ((slot?.minStages ?? 0) > caps.max_stages) {
    missing.push(`${slot!.minStages}+ stages`);
  }
  if (requires.includes("transitions") && !caps.transitions_with_images) {
    missing.push(caps.transitions_declared ? "transition images" : "transitions");
  }
  return missing;
}

/** Picker badge for a character that doesn't fit the slot (undefined = fits). */
export function fitBadge(missing: string[]): string | undefined {
  return missing.length > 0 ? `Missing: ${missing.join(", ")}` : undefined;
}

/**
 * Sort characters for a slot's picker: fits all requirements first, then
 * the story's `_compatible_characters`, then the most tags shared with the
 * slot, then by name (the backend list is in OS directory order).
 * Broken entries sink to the bottom. Returns a new array.
 */
export function sortForSlot(
  characters: CharacterIndexEntry[],
  slot: CharacterSlotDefinition | null | undefined,
  compatible: string[] = []
): CharacterIndexEntry[] {
  const slotTags = new Set((slot?.tags ?? []).map((t) => t.toLowerCase()));
  const rank = (c: CharacterIndexEntry) => ({
    broken: c.error ? 1 : 0,
    misfit: missingRequirements(slot, c).length > 0 ? 1 : 0,
    incompatible: compatible.includes(c.id) ? 0 : 1,
    sharedTags: c.tags.filter((t) => slotTags.has(t.toLowerCase())).length,
  });
  return characters
    .map((character) => ({ character, key: rank(character) }))
    .sort(
      (a, b) =>
        a.key.broken - b.key.broken ||
        a.key.misfit - b.key.misfit ||
        a.key.incompatible - b.key.incompatible ||
        b.key.sharedTags - a.key.sharedTags ||
        a.character.name.localeCompare(b.character.name)
    )
    .map(({ character }) => character);
}
