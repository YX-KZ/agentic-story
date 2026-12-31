// Who fills each slot, for `{vendor.she}` / `{vendor.first_name}` /
// `{player.them}` in story text (Agentic Ink 1.14). StoryPlayer hands the
// result to InkEngine.setSlotWordSource; the words themselves are resolved
// by pronounForms.ts.
//
// Slots: the cast character's TOML (`first_name`, `last_name`, `pronouns` —
// already validated by the Rust loader), with a launcher display-name
// override winning for both name keys so text never mixes two names.
// Player: `_player_pronouns` (story) > the settings sheet — the same order as
// resolvePlayerIdentity — read on EVERY call, so a story that sets the VAR
// prints the new pronouns on the very next line.
//
// Pronouns that parse to nothing usable (an unknown short set) fall back to
// they/them and are reported to the Transparency Pane once per value.

import type { CharacterDefinition, PlayerSettings } from "$lib/bridge";
import { PLAYER_OWNER, parsePronouns, type SlotWordIdentity } from "$lib/pronounForms";

export interface SlotWordSlotInfo {
  /** What `{slot}` prints (getDisplayNameForSlot). */
  displayName: string;
  /** Launcher display-name override, when one is set. */
  override?: string | null;
  /** The cast character's definition, when one loaded. */
  definition?: CharacterDefinition | null;
}

export interface SlotWordSourceCtx {
  getSlot(owner: string): SlotWordSlotInfo | null;
  getVar(name: string): unknown;
  getSheet(): PlayerSettings | null | undefined;
  /** Transparency Pane warning (called once per distinct problem). */
  warn(message: string, details: Record<string, unknown>): void;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

export function createSlotWordSource(ctx: SlotWordSourceCtx): (owner: string) => SlotWordIdentity | null {
  const reported = new Set<string>();

  function checkPronouns(owner: string, raw: string | null): void {
    if (!raw) return;
    const parsed = parsePronouns(raw);
    if (parsed.source !== "fallback") return;
    const key = `${owner}\u0000${raw}`;
    if (reported.has(key)) return;
    reported.add(key);
    ctx.warn(
      `Names and pronouns: ${owner === PLAYER_OWNER ? "the player's" : `"${owner}"`} ${parsed.problem} — story text uses they/them`,
      { owner, pronouns: raw }
    );
  }

  return (owner: string) => {
    if (owner === PLAYER_OWNER) {
      const pronouns = str(ctx.getVar("_player_pronouns")) ?? str(ctx.getSheet()?.pronouns);
      checkPronouns(owner, pronouns);
      return { displayName: str(ctx.getVar("_player_name")) ?? str(ctx.getSheet()?.name) ?? "", pronouns };
    }
    const slot = ctx.getSlot(owner);
    if (!slot) return null; // engine default (CHARACTERS block) takes over
    const def = slot.definition ?? null;
    const override = str(slot.override);
    const pronouns = str(def?.pronouns);
    checkPronouns(owner, pronouns);
    return {
      displayName: slot.displayName,
      firstName: override ?? def?.first_name ?? null,
      lastName: override ?? def?.last_name ?? null,
      pronouns,
    };
  };
}
