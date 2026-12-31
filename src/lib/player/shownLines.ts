// "A line was shown" — the ONE place a spoken line becomes a record.
//
// The rule: a line shown to the player (a character's or the player's own),
// not opted out with `# no_memory: true` / `# memory_store: off`, is written
// to the `.mv2` of everyone who witnessed it, when it has actually been
// shown. A line that never reached the text box is never written.
//
// A line has two records, and they are made together here so they cannot
// drift apart: the in-session history entry (Recent Exchanges) and the memory
// frame (`story.mv2` + each witness's store). This module is the only
// importer of `storeDialogue` — a source-scan test pins that.
//
// Callers decide WHEN a line counts as shown (its reveal finished and the
// pipeline was not superseded meanwhile). This module decides WHAT is
// recorded and for WHOM:
//
//   - `stampScene()` captures the scene a line belongs to — the write gate,
//     the witnesses and the present cast — while that scene is still current.
//     A beat is generated after the walk has moved on, sometimes into another
//     knot; reading the live tags at write time recorded it under the wrong
//     scene's `# no_memory:` and `# room:`.
//   - `commitCharacterLine()` / `commitPlayerLine()` record one shown line.
//     Without a stamp they take one now (the scene is current — a typed line,
//     a choice click).

import { storeDialogue } from "$lib/bridge";
import type { AttributedEntry } from "$lib/dialoguePrompt";

/** The scene a line was spoken in, captured while that scene is current. */
export interface SceneStamp {
  /** Neither `# no_memory: true` nor `# memory_store: off` was in force. */
  writeEnabled: boolean;
  /** `"player"` + character-store ids: who gets the memory frame. */
  witnesses: string[];
  /** Slot names present: who sees the line in Recent Exchanges. */
  witnessSlots: string[];
}

/** How the player entered a line (the frame's `inputMode`). */
export type PlayerInputMode = "keyboard" | "wheel" | "voice" | "choice";

export interface CharacterLine {
  /** Slot name of who spoke; omitted = the narrator. */
  speaker?: string;
  text: string;
  /** The scene direction the line was generated under, when there was one. */
  beat?: string;
  /** The speaker's private thought / expression on this line. */
  internal?: string;
  expression?: string;
  /** Slot name the line was directed at; omitted = the player. */
  addressee?: string;
  /** The line's scene. Omitted = the scene current right now. */
  stamp?: SceneStamp;
}

export interface PlayerLine {
  text: string;
  inputMode: PlayerInputMode;
  /** Slot name the player was addressing, if any. */
  addressee?: string;
  /** Recent Exchanges wording when it differs from what is stored. */
  historyContent?: string;
  /**
   * `false` = remembered, but NOT carried into Recent Exchanges. The one use
   * is the line that triggers an `# after_exchanges:` hard cut: the scene
   * that takes over was authored to answer it from the captured VAR, and the
   * author decides whether the request lives on (clearing the VAR drops it
   * from later prompts — the outfit-request handoff relies on this).
   */
  history?: boolean;
  /** The line's scene. Omitted = the scene current right now. */
  stamp?: SceneStamp;
}

export interface ShownLinesCtx {
  getMemorySessionId(): string | null;
  /** The write gate for the CURRENT scene. */
  memoryWriteEnabled(): boolean;
  /** Witnesses of a line spoken in the CURRENT scene (no side effects). */
  listWitnesses(speaker?: string): string[];
  /** Count these witnesses as participants of the session. */
  markParticipants(witnesses: string[]): void;
  /** Slot names the player could address in the CURRENT scene. */
  getAddressableSlots(): string[];
  resolveToCharacterDisplayName(slotOrId: string): string;
  pushConversationHistory(entry: AttributedEntry): void;
}

export function createShownLines(ctx: ShownLinesCtx) {
  /**
   * Capture the current scene for a line `speaker` is about to say (or the
   * player is about to say to them). Call it while the line's own tags are
   * the live ones.
   */
  function stampScene(speaker?: string): SceneStamp {
    return {
      writeEnabled: ctx.memoryWriteEnabled(),
      witnesses: ctx.listWitnesses(speaker),
      witnessSlots: [...ctx.getAddressableSlots()],
    };
  }

  function write(
    stamp: SceneStamp,
    dialogue: Parameters<typeof storeDialogue>[1],
    what: string,
  ): void {
    const memorySessionId = ctx.getMemorySessionId();
    if (!memorySessionId || !stamp.writeEnabled) return;
    ctx.markParticipants(stamp.witnesses);
    storeDialogue(memorySessionId, dialogue, stamp.witnesses).catch((e) => {
      console.warn(`[Memory] Failed to store ${what}:`, e);
    });
  }

  /**
   * A character's line (or a narrator-voiced quoted line) was shown in full.
   * Returns false when there was nothing to record (empty text).
   */
  function commitCharacterLine(line: CharacterLine): boolean {
    if (!line.text.trim()) return false;
    const stamp = line.stamp ?? stampScene(line.speaker);
    const entry: AttributedEntry = {
      role: "assistant",
      content: line.text,
      speaker: line.speaker,
      addressee: line.addressee ?? "player",
      witnessSlots: [...stamp.witnessSlots],
    };
    if (line.internal) entry.internal = line.internal;
    ctx.pushConversationHistory(entry);
    write(
      stamp,
      {
        type: "Exact",
        speaker: line.speaker ? ctx.resolveToCharacterDisplayName(line.speaker) : "narrator",
        text: line.text,
        beat: line.beat,
        internal: line.internal,
        expression: line.expression,
        addressee: line.addressee ? ctx.resolveToCharacterDisplayName(line.addressee) : "player",
      },
      "a character line",
    );
    return true;
  }

  /**
   * The player's own line was shown: typed, picked from the wheel, dictated,
   * or a clicked choice. Returns false when there was nothing to record.
   */
  function commitPlayerLine(line: PlayerLine): boolean {
    if (!line.text.trim()) return false;
    const stamp = line.stamp ?? stampScene(line.addressee);
    if (line.history !== false) {
      const entry: AttributedEntry = {
        role: "user",
        content: line.historyContent ?? line.text,
        addressee: line.addressee,
        witnessSlots: [...stamp.witnessSlots],
      };
      // Tagged so a scene-changing choice can be re-marked as navigation and
      // rendered as an action, not speech.
      if (line.inputMode === "choice") entry.inputMode = "choice";
      ctx.pushConversationHistory(entry);
    }
    write(
      stamp,
      {
        type: "PlayerInput",
        text: line.text,
        inputMode: line.inputMode,
        addressee: line.addressee ? ctx.resolveToCharacterDisplayName(line.addressee) : undefined,
      },
      "a player line",
    );
    return true;
  }

  return { stampScene, commitCharacterLine, commitPlayerLine };
}

export type ShownLines = ReturnType<typeof createShownLines>;
