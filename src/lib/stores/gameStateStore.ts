/**
 * Game State Store
 *
 * Manages reactive state for the current game session:
 * - Character state (relationship, memories, facts)
 * - Character slots (slot-based character management)
 * - Ink variables (trust_level, detective_familiar, etc.)
 *
 * Components (like StoryPlayer) update these stores when state changes,
 * and the TransparencyPane displays them reactively.
 */

import { writable, derived } from 'svelte/store';
import type { CharacterState, Relationship } from '$lib/bridge';

// Re-export types for convenience
export type { CharacterState, Relationship };

/**
 * Character slot state for session tracking
 */
export interface CharacterSlotState {
  slotName: string;
  characterId: string;
  stats: Record<string, number>;
  displayName?: string;  // Custom display name override
}

/**
 * Full character slots state
 */
export interface CharacterSlotsState {
  slots: Record<string, CharacterSlotState>;
}

// Current character state (null when no story is playing)
export const currentCharacterState = writable<CharacterState | null>(null);

// Current character ID (null when no story is playing)
export const currentCharacterId = writable<string | null>(null);

// Current story ID (null when no story is playing)
export const currentStoryId = writable<string | null>(null);

// Current Ink variables (empty object when no story is playing)
export const currentInkVariables = writable<Record<string, unknown>>({});

// Current character slots state (empty when no story is playing)
export const currentCharacterSlots = writable<CharacterSlotsState>({ slots: {} });

// Cumulative stat read/write activity for the current session, keyed by
// slot name then stat name. Feeds the Transparency Pane so developers can see
// which stats are being touched (and how often) — including read-only stats
// that never receive a write and so never appear in `slot.stats`. Reset on
// story load via resetStatActivity(). Counts are session-cumulative (never
// reset per beat), matching the developer's "how many times touched" intent.
export interface StatActivity {
  reads: number;
  writes: number;
}
export const statActivity = writable<Record<string, Record<string, StatActivity>>>({});

// Derived: is a story currently active?
export const isStoryActive = derived(
  [currentStoryId],
  ([$storyId]) => $storyId !== null
);

// Derived: relationship summary for display
export const relationshipSummary = derived(
  currentCharacterState,
  ($state) => {
    if (!$state) return null;

    const r = $state.relationship;
    return {
      standing: r.standing,
      willing: r.willing,
      interactionCount: $state.interaction_count,
      lastInteraction: $state.last_interaction,
    };
  }
);

// Derived: character slots summary for display
export const characterSlotsSummary = derived(
  currentCharacterSlots,
  ($slots) => {
    const entries = Object.entries($slots.slots);
    if (entries.length === 0) return null;

    return entries.map(([name, slot]) => ({
      slot: name,
      character: slot.characterId,
      stats: slot.stats,
    }));
  }
);

/**
 * Update character state from backend response.
 * Call this after any character state change (relationship update, memory add, etc.)
 */
export function updateCharacterState(state: CharacterState): void {
  currentCharacterState.set(state);
}

/**
 * Update character slots state.
 * Call this when character slots are initialized or stats change.
 */
export function updateCharacterSlots(slots: CharacterSlotsState): void {
  currentCharacterSlots.set(slots);
}

/**
 * Update a single slot's stats.
 */
export function updateSlotStats(slotName: string, stats: Record<string, number>): void {
  currentCharacterSlots.update((current) => {
    if (current.slots[slotName]) {
      return {
        slots: {
          ...current.slots,
          [slotName]: {
            ...current.slots[slotName],
            stats,
          },
        },
      };
    }
    return current;
  });
}

/** Increment the read counter for a (slot, stat). Registers the stat even if
 * it has never been written, so read-only stats become visible. */
export function recordStatRead(slotName: string, statName: string): void {
  bumpStatActivity(slotName, statName, "reads");
}

/** Increment the write counter for a (slot, stat). */
export function recordStatWrite(slotName: string, statName: string): void {
  bumpStatActivity(slotName, statName, "writes");
}

function bumpStatActivity(
  slotName: string,
  statName: string,
  field: "reads" | "writes"
): void {
  statActivity.update((current) => {
    const slot = current[slotName] ?? {};
    const entry = slot[statName] ?? { reads: 0, writes: 0 };
    return {
      ...current,
      [slotName]: {
        ...slot,
        [statName]: { ...entry, [field]: entry[field] + 1 },
      },
    };
  });
}

/** Clear all stat activity — called when a new story loads. */
export function resetStatActivity(): void {
  statActivity.set({});
}

/**
 * Update a single Ink variable.
 * Call this from StoryPlayer when Ink variables change.
 */
export function updateInkVariable(name: string, value: unknown): void {
  currentInkVariables.update((vars) => ({
    ...vars,
    [name]: value,
  }));
}

/**
 * Set multiple Ink variables at once.
 * Useful for batch updates or initial state.
 */
export function setInkVariables(variables: Record<string, unknown>): void {
  currentInkVariables.set(variables);
}

/**
 * Clear a specific Ink variable.
 */
export function clearInkVariable(name: string): void {
  currentInkVariables.update((vars) => {
    const { [name]: _, ...rest } = vars;
    return rest;
  });
}

/**
 * Start a new game session.
 * Call this when StoryPlayer mounts and loads a story.
 */
export function startSession(storyId: string, characterId: string | null): void {
  currentStoryId.set(storyId);
  currentCharacterId.set(characterId);
  currentInkVariables.set({});
  // Character state will be loaded separately via updateCharacterState
}

/**
 * End the current game session.
 * Call this when StoryPlayer unmounts or exits.
 */
export function endSession(): void {
  currentStoryId.set(null);
  currentCharacterId.set(null);
  currentCharacterState.set(null);
  currentInkVariables.set({});
  currentCharacterSlots.set({ slots: {} });
}

/**
 * Get a formatted string of key Ink variables for display.
 * Returns a simplified view of the most important variables.
 */
export function getInkVariablesSummary(vars: Record<string, unknown>): string {
  const lines: string[] = [];

  // Common story variables to highlight
  const importantVars = [
    'standing_level',
    'willing_level',
    'detective_familiar',
    'case_discussed',
  ];

  for (const varName of importantVars) {
    if (varName in vars) {
      lines.push(`${varName}: ${vars[varName]}`);
    }
  }

  // Add any other variables not in the important list
  for (const [key, value] of Object.entries(vars)) {
    if (!importantVars.includes(key)) {
      lines.push(`${key}: ${value}`);
    }
  }

  return lines.join('\n') || '(no variables)';
}
