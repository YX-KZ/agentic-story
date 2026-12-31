/**
 * Dialogue Input Store
 *
 * Manages state for dialogue_text() calls that require UI interaction before
 * Ink execution can continue. (Constrained picks are ordinary Ink `*`/`+`
 * choices — there is no separate menu function.)
 *
 * Flow:
 * 1. Ink calls dialogue_text(), engine sets pendingInput
 * 2. UI component subscribes, shows input field
 * 3. Player types and submits
 * 4. Store calls resolve callback, engine resumes
 */

import { writable, derived, get } from "svelte/store";

/**
 * State for a pending dialogue input request
 */
export interface DialogueInputRequest {
  /** Unique ID for this request */
  id: string;
  /** Prompt to display above the text field */
  prompt: string;
  /** Timestamp when request was created */
  timestamp: number;
}

/**
 * Result of dialogue input
 */
export interface DialogueInputResult {
  /** The request this is responding to */
  requestId: string;
  /** The input value */
  value: string;
  /** Whether input was cancelled */
  cancelled: boolean;
}

let requestIdCounter = 0;

/**
 * Generate unique request ID
 */
function generateRequestId(): string {
  return `dialogue_${++requestIdCounter}_${Date.now()}`;
}

/**
 * Current pending input request (null if none)
 */
export const pendingInput = writable<DialogueInputRequest | null>(null);

/**
 * Whether we're currently waiting for dialogue input
 */
export const isWaitingForInput = derived(
  pendingInput,
  ($pending) => $pending !== null
);

/**
 * Callback to resolve the pending input
 */
let resolveCallback: ((result: DialogueInputResult) => void) | null = null;

/**
 * Request typed dialogue input from the user
 *
 * @param prompt Prompt to display
 * @returns Promise that resolves with the typed value
 */
export function requestDialogueInput(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request: DialogueInputRequest = {
      id: generateRequestId(),
      prompt,
      timestamp: Date.now(),
    };

    // Store the resolve callback
    resolveCallback = (result: DialogueInputResult) => {
      if (result.cancelled) {
        reject(new Error("Dialogue input cancelled"));
      } else {
        resolve(result.value);
      }
    };

    // Set the pending input (triggers UI)
    pendingInput.set(request);
  });
}

/**
 * Submit dialogue input result
 *
 * Called by UI when player submits input.
 *
 * @param value The input value
 */
export function submitDialogueInput(value: string): void {
  const current = get(pendingInput);
  if (!current) {
    console.warn("submitDialogueInput called with no pending request");
    return;
  }

  const result: DialogueInputResult = {
    requestId: current.id,
    value,
    cancelled: false,
  };

  // Clear pending state
  pendingInput.set(null);

  // Call the resolve callback
  if (resolveCallback) {
    resolveCallback(result);
    resolveCallback = null;
  }
}

/**
 * Cancel pending dialogue input
 *
 * Called when player presses Escape or dismisses input.
 */
export function cancelDialogueInput(): void {
  const current = get(pendingInput);
  if (!current) return;

  const result: DialogueInputResult = {
    requestId: current.id,
    value: "",
    cancelled: true,
  };

  pendingInput.set(null);

  if (resolveCallback) {
    resolveCallback(result);
    resolveCallback = null;
  }
}

/**
 * Reset dialogue store state
 *
 * Called when switching stories or resetting game state.
 */
export function resetDialogueStore(): void {
  pendingInput.set(null);
  resolveCallback = null;
  requestIdCounter = 0;
}
