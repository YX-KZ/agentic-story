/**
 * Slow-generation status store
 *
 * A generation that is taking a long time is still a live generation. Every
 * `streamCompletion` caller that owns on-screen presentation reports its
 * `onSlow` notices here; TextLayer renders the latest one under the thinking
 * indicator so the wait reads as "the engine is working" instead of a hang.
 *
 * Ownership is single-writer by design: whoever starts a stream calls
 * `claimGenerationStatus()` and gets a token back. Late notices from a
 * superseded stream are dropped, so an abandoned prefill can never leave its
 * status behind on screen. `clearGenerationStatus(token)` is a no-op once
 * another stream has claimed the slot.
 */

import { writable } from 'svelte/store';
import type { StreamSlowNotice } from '$lib/bridge';

/** Latest status line for the in-flight generation (null = nothing to say). */
export const generationStatus = writable<string | null>(null);

export type GenerationStatusToken = number;

let currentToken: GenerationStatusToken = 0;

/** Take ownership of the status line for a new stream; clears any stale text. */
export function claimGenerationStatus(): GenerationStatusToken {
  currentToken += 1;
  generationStatus.set(null);
  return currentToken;
}

/** Publish a notice, ignored unless the caller still owns the status line. */
export function reportGenerationStatus(
  token: GenerationStatusToken,
  notice: StreamSlowNotice,
): void {
  if (token !== currentToken) return;
  generationStatus.set(notice.message);
}

/** Drop the status line (first token, done, error). Ignored if superseded. */
export function clearGenerationStatus(token: GenerationStatusToken): void {
  if (token !== currentToken) return;
  generationStatus.set(null);
}

/** Test-only: reset ownership and text. */
export function resetGenerationStatus(): void {
  currentToken = 0;
  generationStatus.set(null);
}
