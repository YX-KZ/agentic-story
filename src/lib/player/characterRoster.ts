// Character roster resolution (SPLIT-P8e) — the speaker→character/slot/
// display-name resolvers, the character-prompt builder, and the memory
// scope/cutoff/witness helpers that hang off the same slot state. The
// `characterSlots` $state stays in the component and reaches this module as
// a live proxy on every access.
//
// Stays in StoryPlayer: initializeCharacterSlots / setupDialogueSlots (the
// LLM slot contract) and getActiveOutfitBeatHint (prompt-assembly seam
// beside assembleBeatPrompt).

import { addLogEntry } from "$lib/stores/transparencyStore";
import { buildCharacterPrompt, type Character } from "$lib/bridge";
import { computeWitnessList } from "$lib/witnesses";
import { INTERNAL_CARRY_SYSTEM, STYLE_MARKUP_SYSTEM } from "$lib/dialoguePrompt";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

/** The slice of the component's character-slot state the roster needs. */
export interface RosterSlot {
  slotName: string; // "vendor", "sidekick"
  characterId: string; // "sarah", "my_buddy"
  definition: Character | null; // Loaded character definition
  stats: Record<string, number>; // Current stat values
  displayName?: string; // Custom display name override (e.g., "Detective Noir")
}

export interface RosterSlotsState {
  slots: Record<string, RosterSlot>;
}

// If fewer than HOT_CONTEXT_SIZE exchanges have occurred, the whole session
// is still in hot context (see getMemorySearchCutoff).
const HOT_CONTEXT_SIZE = 20;

export interface CharacterRosterCtx {
  /** The component's live characterSlots $state proxy. */
  getCharacterSlots(): RosterSlotsState;
  /** The prop-based fallback character. */
  getCharacter(): Character | null;
  getEngine(): InkEngine | null;
  getCurrentTags(): StoryTags;
  getStoryId(): string;
  getSessionExchangeTimestamps(): number[];
  getMemorySessionStartTime(): number;
  /** Live Set — markParticipants / computeWitnesses record into it. */
  getParticipatingCharacters(): Set<string>;
}

export function createCharacterRoster(ctx: CharacterRosterCtx) {
  /**
   * Get the character definition for a speaker
   * Looks up the speaker in character slots, falls back to prop-based character
   *
   * Launcher-selected characters are assigned to slots during initialization.
   * At generation time, the slot definition is the source of truth; if the
   * speaker is not a slot, fall back to the prop-based character.
   */
  function getCharacterForSpeaker(speaker?: string): Character | null {
    // If speaker is provided, try to find it in slots
    if (speaker) {
      const slot = ctx.getCharacterSlots().slots[speaker];
      if (slot?.definition) {
        return slot.definition;
      }
    }
    // Fall back to prop-based character
    return ctx.getCharacter();
  }

  /**
   * Get the display name for a slot.
   * Priority: slot.displayName > character.definition.name > slotName
   */
  function getDisplayNameForSlot(slotName: string): string {
    const slot = ctx.getCharacterSlots().slots[slotName];
    if (!slot) return slotName;

    // User-configured display name takes priority
    if (slot.displayName) return slot.displayName;

    // Fall back to character's name
    if (slot.definition?.definition?.name) return slot.definition.definition.name;

    // Last resort: use slot name
    return slotName;
  }

  /**
   * Get the character prompt for a speaker — the Rust builder for every
   * character (a CHARACTERS-block slot is a story-owned folder by the time
   * the story plays, see `ensureStoryCast`).
   */
  async function getCharacterPromptForSpeaker(speaker?: string): Promise<string> {
    const char = getCharacterForSpeaker(speaker);
    if (!char) {
      return "";
    }

    // Strict recall scope modes (story/story_open) restrict the injected
    // sidecar key-memories to this story; other modes inject the cross-story
    // top-5 as always.
    const scope = effectiveMemoryScope();
    const restrictStoryId =
      scope === "story" || scope === "story_open" ? ctx.getStoryId() : undefined;
    // Append the private-thought carry-over and delivery-markup teaching to the
    // system ("master") prompt. Both slot warming and generation call this, so
    // the cached prefix stays identical (KV-cache safe). Taught once here rather
    // than per user message.
    // The third arg widens folder resolution to this story's own cast
    // (unrelated to the memory-scope restrictStoryId; library copy wins).
    return (
      (await buildCharacterPrompt(char.id, restrictStoryId, ctx.getStoryId())) +
      INTERNAL_CARRY_SYSTEM +
      STYLE_MARKUP_SYSTEM
    );
  }

  /**
   * Resolve a speaker slot name or character name to its character store ID.
   * E.g., "guide" → "sarah" (slot name lookup)
   * E.g., "sarah" → "sarah" (direct character ID match)
   * Returns null for a speaker that is in no slot (narration-style
   * `# speaker:` names) — the only case left that reads the story store.
   */
  function getCharacterStoreId(speakerId?: string): string | null {
    if (!speakerId) return null;
    const characterSlots = ctx.getCharacterSlots();
    // Try as slot name first (e.g., "guide" → slot with characterId "sarah")
    const slot = characterSlots.slots[speakerId];
    if (slot) {
      return slot.characterId;
    }
    // Try as direct character ID (e.g., "sarah" matches a slot's characterId)
    for (const s of Object.values(characterSlots.slots)) {
      if (s.characterId === speakerId) {
        return s.characterId;
      }
    }
    return null;
  }

  /**
   * Resolve a speaker slot name to the character's display name for compaction.
   * If the slot name maps to the target character (e.g., "guide" → Sarah), return
   * the character's name. Otherwise return the slot name as-is (for other NPCs).
   */
  function resolveSlotSpeakerName(slotName: string, targetCharName: string): string {
    // Check if slot name directly matches the character name (case-insensitive)
    if (slotName.toLowerCase() === targetCharName.toLowerCase()) return targetCharName;

    const characterSlots = ctx.getCharacterSlots();
    // Check if slot name maps to a character whose name matches
    const slot = characterSlots.slots[slotName];
    if (slot?.definition?.definition?.name) {
      if (slot.definition.definition.name.toLowerCase() === targetCharName.toLowerCase()) {
        return targetCharName;
      }
      // Different character — use their name instead of slot name
      return slot.definition.definition.name;
    }

    // Check if any slot's characterId matches this slot name
    for (const s of Object.values(characterSlots.slots)) {
      if (s.characterId === slotName && s.definition?.definition?.name) {
        if (s.definition.definition.name.toLowerCase() === targetCharName.toLowerCase()) {
          return targetCharName;
        }
        return s.definition.definition.name;
      }
    }

    // Unknown slot — return as-is
    return slotName;
  }

  /**
   * Compute the cutoff timestamp for memory searches.
   * If fewer than HOT_CONTEXT_SIZE exchanges have occurred, returns
   * memorySessionStartTime (all current-session content is in hot context).
   * Otherwise returns the timestamp of the oldest exchange still in hot context,
   * so that older exchanges become searchable by semantic memory.
   */
  function getMemorySearchCutoff(): number {
    const sessionExchangeTimestamps = ctx.getSessionExchangeTimestamps();
    if (sessionExchangeTimestamps.length <= HOT_CONTEXT_SIZE) {
      return ctx.getMemorySessionStartTime();
    }
    const oldestHotIndex = sessionExchangeTimestamps.length - HOT_CONTEXT_SIZE;
    return sessionExchangeTimestamps[oldestHotIndex];
  }

  /**
   * Effective recall scope mode for the current scene.
   * Resolution order: `# no_memory: true` (always "none") > sticky
   * `# memory_scope:` scene tag > story-level `_memory_scope` VAR > "open".
   * The sticky tag clears on knot change, automatically reverting to the
   * story default — capture the value ONCE per recall pipeline entry, since
   * tags churn across awaits.
   */
  function effectiveMemoryScope(): string {
    const currentTags = ctx.getCurrentTags();
    if (currentTags.no_memory === "true") return "none";
    const tag = currentTags.memory_scope as string | undefined;
    return tag ?? ctx.getEngine()?.getMetadata().memory_scope ?? "open";
  }

  /**
   * Write-side memory gate: should the current scene be stored to memory?
   * `# no_memory: true` (the shorthand that kills both axes) and
   * `# memory_store: off` (dream/reverie — recall stays alive) disable it.
   */
  function memoryWriteEnabled(): boolean {
    const currentTags = ctx.getCurrentTags();
    if (currentTags.no_memory === "true") return false;
    return (currentTags.memory_store as string | undefined)?.toLowerCase() !== "off";
  }

  /**
   * Resolve a slot name (e.g., "vendor", "guide") to the character's display name
   * for memory storage. This ensures .mv2 files always contain
   * the character's real name, not the story role name.
   */
  function resolveToCharacterDisplayName(slotOrId: string): string {
    const characterSlots = ctx.getCharacterSlots();
    // Check if it's a slot name with a loaded character
    const slot = characterSlots.slots[slotOrId];
    if (slot?.definition?.definition?.name) return slot.definition.definition.name;
    // Check if it's a character ID used in a slot
    for (const s of Object.values(characterSlots.slots)) {
      if (s.characterId === slotOrId && s.definition?.definition?.name) return s.definition.definition.name;
    }
    // Fallback to the raw name
    return slotOrId;
  }

  /**
   * Resolve a slot name or character ID to the character ID, returning null
   * for unknown names — used to drop bogus room tokens from witness lists.
   */
  function resolveKnownCharacterId(name: string): string | null {
    const characterSlots = ctx.getCharacterSlots();
    const slot = characterSlots.slots[name];
    if (slot?.characterId) return slot.characterId;
    for (const s of Object.values(characterSlots.slots)) {
      if (s.characterId === name) return name;
    }
    return null;
  }

  /**
   * The witness list for a line spoken in the CURRENT scene: the player, the
   * speaker, and every character in the room (from # room:). Resolves slot
   * names to character IDs so character stores are found correctly. Empty or
   * unknown-slot room tokens are never recorded (e.g. `# room: $wire$` with
   * an empty wire VAR contributes nothing).
   *
   * Pure with respect to the session: it does NOT record participation, so a
   * scene can be stamped when a line is collected and the participants only
   * counted when the line is actually written (see markParticipants).
   */
  function listWitnesses(speaker?: string): string[] {
    return computeWitnessList(ctx.getCurrentTags().room, speaker, resolveKnownCharacterId, (token) => {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'memory',
        severity: 'warning',
        source: 'witnesses',
        message: `Ignoring unknown # room: token "${token}" — not a character slot`,
        details: { token, knownSlots: Object.keys(ctx.getCharacterSlots().slots) },
      });
    });
  }

  /**
   * Record who witnessed something that was stored this session, so finalize
   * can route the session outcome + END summary to the right character stores.
   */
  function markParticipants(witnesses: string[]): void {
    const participatingCharacters = ctx.getParticipatingCharacters();
    for (const w of witnesses) {
      if (w !== "player" && w !== "narrator") participatingCharacters.add(w);
    }
  }

  /**
   * Witnesses for a write happening NOW in the current scene (list + mark).
   * Spoken lines go through $lib/player/shownLines, which stamps the scene
   * when the line is collected instead; this is for `# memory_event:`.
   */
  function computeWitnesses(speaker?: string): string[] {
    const witnesses = listWitnesses(speaker);
    markParticipants(witnesses);
    return witnesses;
  }

  return {
    getCharacterForSpeaker,
    getDisplayNameForSlot,
    getCharacterPromptForSpeaker,
    getCharacterStoreId,
    resolveSlotSpeakerName,
    getMemorySearchCutoff,
    effectiveMemoryScope,
    memoryWriteEnabled,
    resolveToCharacterDisplayName,
    resolveKnownCharacterId,
    listWitnesses,
    markParticipants,
    computeWitnesses,
  };
}
