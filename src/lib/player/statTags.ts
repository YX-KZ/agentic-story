// Stat-tag handling (SPLIT-P8a) — the `# stat:` tag processor, the
// character-stat reader behind the standing()/willing()/familiar()/stat()
// Ink externals, and the slot resolver they share. The `characterSlots`
// $state stays in the component; the live proxy reaches this module through
// ctx on every access, so `slot.stats[...] = value` writes remain reactive
// (the monologueState precedent).
//
// Stays in StoryPlayer: initializeCharacterSlots / setupDialogueSlots (the
// LLM slot contract) and the character_stat_changed event listener that
// syncs bridge-side stat writes back into the slots.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { updateCharacterStat, type Character } from "$lib/bridge";
import {
  updateSlotStats,
  recordStatRead,
  recordStatWrite,
} from "$lib/stores/gameStateStore";
import { parseDelta, clampLocalStat } from "$lib/storyPlayerHelpers";
import type { InkEngine } from "$lib/inkEngine";

/** The slice of the component's character-slot state stat handling needs. */
export interface StatSlot {
  characterId: string; // "sarah", "my_buddy"
  definition: Character | null; // Loaded character definition
  stats: Record<string, number>; // Current stat values
  displayName?: string; // Custom display name override (e.g., "Detective Noir")
}

export interface StatSlotsState {
  slots: Record<string, StatSlot>;
}

export interface StatTagsCtx {
  /** The component's live characterSlots $state proxy — re-read on every
   *  access so deep mutations stay reactive. */
  getCharacterSlots(): StatSlotsState;
  /** The active story — widens backend character resolution to that story's
   *  own characters/ cast, so story-owned characters persist stats to their
   *  own folder (library copy still wins). */
  getStoryId(): string;
}

export function createStatTags(ctx: StatTagsCtx) {
  /**
   * Resolve a slot by slot name, character ID, or display name.
   * Ink calls like stat(guard, ...) pass the slot VAR, which StoryPlayer
   * rewrites to the character's display name at init — so a strict
   * slot-name lookup alone would miss.
   */
  function resolveSlot(name: string): StatSlot | undefined {
    const characterSlots = ctx.getCharacterSlots();
    const direct = characterSlots.slots[name];
    if (direct) return direct;
    for (const slot of Object.values(characterSlots.slots)) {
      if (slot.characterId === name) return slot;
      const displayName = slot.displayName ?? slot.definition?.definition?.name;
      if (displayName === name) return slot;
    }
    return undefined;
  }

  /**
   * Get a character stat from slots
   */
  function getCharacterStat(slotName: string, statName: string): number {
    // Record the read so the Transparency Pane can surface stat activity —
    // including read-only stats that never receive a write. Recorded even for
    // an unknown slot so a mistyped read is visible rather than silent.
    recordStatRead(slotName, statName);
    const slot = resolveSlot(slotName);
    if (!slot) {
      console.warn(`[CharacterSlots] Unknown slot: ${slotName}`);
      return 0;
    }
    return slot.stats[statName] ?? 0;
  }

  /**
   * Process a # stat: tag
   * Format: "slot, stat_name, +5" or "slot, stat_name, +2d6"
   *
   * Routes through Bridge API for:
   * - Transparency logging
   * - Immediate persistence (crash-safe)
   * - Store sync via events
   */
  async function processStatTag(tagValue: string): Promise<void> {
    const match = tagValue.match(/^(\w+),\s*(\w+),\s*(.+)$/);
    if (!match) {
      console.warn(`[CharacterSlots] Invalid stat tag format: ${tagValue}`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'character_slots',
        message: `Stat tag ignored — bad format "${tagValue}". Expected: # stat: <slot>, <stat>, <delta>`,
        details: { tagValue }
      });
      return;
    }

    const [, slotName, statName, deltaStr] = match;
    const { value, isAbsolute } = parseDelta(deltaStr);

    const slot = ctx.getCharacterSlots().slots[slotName];
    if (!slot) {
      console.warn(`[CharacterSlots] Unknown slot in stat tag: ${slotName}`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'character_slots',
        message: `Stat tag ignored — unknown character slot "${slotName}" (from "${tagValue}"). Check the slot name — it comes first: # stat: <slot>, <stat>, <delta>.`,
        details: { tagValue, slotName }
      });
      return;
    }

    // Record the write for Transparency Pane stat activity (once per applied
    // write; the character_stat_changed event listener only syncs the value and
    // must not also count, or user-owned writes would double-count).
    recordStatWrite(slotName, statName);

    // Persist through the backend — every slot is a folder character now
    // (a CHARACTERS-block slot is a story-owned folder, see ensureStoryCast).
    if (slot.characterId) {
      try {
        // Route through bridge for transparency + persistence
        const result = await updateCharacterStat(
          slot.characterId,
          statName,
          value,
          isAbsolute,
          ctx.getStoryId()
        );

        // Update local slot state for immediate UI response
        slot.stats[statName] = result.new_value;

        console.log(`[CharacterSlots] Stat change: ${slotName}.${statName} ${isAbsolute ? '=' : (value >= 0 ? '+' : '')}${value} -> ${result.new_value}`);
      } catch (e) {
        console.error(`[CharacterSlots] Failed to update stat via bridge:`, e);
        // Fall back to local-only update
        const oldValue = slot.stats[statName] ?? 0;
        const newValue = clampLocalStat(statName, isAbsolute ? value : oldValue + value);
        slot.stats[statName] = newValue;
      }
    } else {
      // Story-provided character or no character ID - local-only update
      const oldValue = slot.stats[statName] ?? 0;
      const newValue = clampLocalStat(statName, isAbsolute ? value : oldValue + value);
      slot.stats[statName] = newValue;

      console.log(`[CharacterSlots] Stat change (local): ${slotName}.${statName} ${isAbsolute ? '=' : (value >= 0 ? '+' : '')}${value} -> ${newValue}`);

      // Still log to transparency pane for observability
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'character_slots',
        message: `Stat: ${slotName}.${statName} ${isAbsolute ? '=' : (value >= 0 ? '+' : '')}${value} -> ${newValue}`,
        details: { slotName, statName, delta: value, isAbsolute, oldValue, newValue }
      });
    }

    // Sync to store for UI reactivity
    updateSlotStats(slotName, { ...slot.stats });
  }

  function bindSlotFunctions(inkEngine: InkEngine): void {
    // standing(slot) -> how they FEEL about the player (-100..100)
    inkEngine.bindExternalFunction("standing", (slotName: unknown) => {
      return getCharacterStat(String(slotName), "standing");
    });

    // willing(slot) -> how much they'll DO for the player (-100..100)
    inkEngine.bindExternalFunction("willing", (slotName: unknown) => {
      return getCharacterStat(String(slotName), "willing");
    });

    // familiar(slot) -> meeting count (KNOW)
    inkEngine.bindExternalFunction("familiar", (slotName: unknown) => {
      return getCharacterStat(String(slotName), "familiar");
    });

    // stat(slot, stat_name) -> returns any stat (built-in or custom)
    inkEngine.bindExternalFunction("stat", (slotName: unknown, statName: unknown) => {
      return getCharacterStat(String(slotName), String(statName));
    });

    console.log("[CharacterSlots] Bound external functions: standing, willing, familiar, stat");
  }

  return { resolveSlot, getCharacterStat, processStatTag, bindSlotFunctions };
}
