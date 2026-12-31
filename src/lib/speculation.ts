/**
 * Deterministic speculative pre-generation ("beat cache").
 *
 * While the player idles at a stable point whose next destination is
 * DETERMINISTIC — a passive timer gate, an armed # timer_fail:, or a scene
 * with exactly one choice button — StoryPlayer pre-generates that
 * destination's beat on the speaking character's own dialogue slot. When the
 * story actually arrives, the cached output plays through the normal display
 * path with no "Thinking…" pulse.
 *
 * Correctness is guaranteed by the CACHE KEY, not by invalidation: the key
 * is a hash of the final assembled prompts (system + user + slot +
 * temperature + maxTokens). The user prompt embeds the expanded beat, stats,
 * memories, story-context VARs, and the conversation transcript — ANY state
 * divergence between speculation time and consumption time changes the key
 * and forces a normal generation. Explicit invalidation (cancelling the
 * speculative stream) is purely a resource optimization.
 *
 * HUD sidebar buttons are never predicted (they can fire at any time);
 * multi-choice scenes are never predicted (v1 is deterministic-only).
 */

import type { StreamDonePayload } from "./bridge";

export type SpeculationStatus = 'streaming' | 'done';

export interface SpeculationEntry {
  /** Prompt hash — must match the real call's key exactly to be consumed. */
  key: string;
  /** What armed this speculation: a deterministic timer divert, or the only
   *  choice button on screen. */
  source: 'timer' | 'choice';
  /** The choice index this speculation followed (choice source only). */
  choiceIndex: number | null;
  /** Real destination the shadow arrived in (knot or knot.stitch) — resolved
   *  by execution. Used to keep the speculation alive when the story actually
   *  moves there, and kill it when the story goes anywhere else. */
  destPath: string;
  /** Speaker slot the beat belongs to (diagnostics only). */
  speaker: string;
  status: SpeculationStatus;
  requestId: string;
  /** Full raw LLM output once status === 'done'. */
  fullText: string;
  doneResult: StreamDonePayload | null;
  /** Resolves when the stream finishes (done, cancelled, or errored). */
  promise: Promise<void>;
}

/** FNV-1a 32-bit, hex — stable, fast, good enough for a same-session cache key. */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Cache key over everything that affects LLM output. The '\0' separators
 * prevent boundary ambiguity between sections.
 */
export function speculationKey(
  systemPrompt: string,
  userPrompt: string,
  idSlot: number | undefined,
  temperature: number,
  maxTokens: number,
): string {
  return fnv1a(
    [systemPrompt, userPrompt, String(idSlot ?? ''), String(temperature), String(maxTokens)].join('\0'),
  );
}
