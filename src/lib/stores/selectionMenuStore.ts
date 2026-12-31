/**
 * Selection Menu Store — promise bridge between a tag handler parked inside
 * advanceAndCollect() and the SelectionList overlay component.
 *
 * Flow (mirrors dialogueStore's single-slot resolve-callback pattern):
 * 1. A tag handler (e.g. # outfit_menu:) calls requestSelectionMenu() and
 *    awaits the promise — the advance loop is parked, story state frozen.
 * 2. StoryPlayer mounts SelectionList while $pendingSelectionMenu is set.
 * 3. The component confirms a row → resolveSelectionMenu(id) → the handler
 *    resumes and the overlay unmounts.
 *
 * There is deliberately NO player-facing cancel: the menu is a mandatory
 * pick (the author provides any decline path as a choice on the follow-up
 * confirmation knot). The promise resolves null ONLY via
 * resetSelectionMenuStore() on story switch/remount — resolving (never
 * abandoning) the promise there is what keeps a parked advanceAndCollect
 * from leaking; handlers treat null as "story torn down, write nothing".
 */

import { writable, get } from "svelte/store";
import type { SelectionOption } from "$lib/selectionList";

/** A pending selection-menu request (null = no overlay). */
export interface SelectionMenuRequest {
  /** Unique id for this request (debug/logging). */
  id: string;
  /** Overlay title, e.g. "Choose Kestrel's outfit". */
  title: string;
  /** Rows to present, in order. Never empty. */
  options: SelectionOption[];
  /** Row to pre-highlight (falls back to the first row). */
  initialId?: string;
}

let requestCounter = 0;

/** Current pending request; StoryPlayer mounts the overlay off this. */
export const pendingSelectionMenu = writable<SelectionMenuRequest | null>(null);

let resolveCallback: ((selectedId: string | null) => void) | null = null;

/**
 * Open the selection overlay and wait for the player's pick.
 * Resolves with the chosen option id, or null only when the store is reset
 * mid-menu (story switch/remount) — never from player input.
 */
export function requestSelectionMenu(
  title: string,
  options: SelectionOption[],
  initialId?: string
): Promise<string | null> {
  if (get(pendingSelectionMenu) !== null) {
    // Single-slot contract, same as dialogueStore: a second concurrent menu
    // is an authoring/engine bug — fail loudly instead of clobbering the
    // parked promise.
    return Promise.reject(new Error("A selection menu is already open"));
  }
  if (options.length === 0) {
    return Promise.reject(new Error("requestSelectionMenu requires at least one option"));
  }
  return new Promise((resolve) => {
    resolveCallback = resolve;
    pendingSelectionMenu.set({
      id: `selection_${++requestCounter}`,
      title,
      options,
      initialId,
    });
  });
}

/** Called by the overlay when the player confirms a row. */
export function resolveSelectionMenu(selectedId: string): void {
  const cb = resolveCallback;
  resolveCallback = null;
  pendingSelectionMenu.set(null);
  cb?.(selectedId);
}

/**
 * Reset on story switch/remount. Resolves any parked promise with null so
 * the suspended advance loop can unwind against the torn-down engine.
 */
export function resetSelectionMenuStore(): void {
  const cb = resolveCallback;
  resolveCallback = null;
  pendingSelectionMenu.set(null);
  cb?.(null);
}
