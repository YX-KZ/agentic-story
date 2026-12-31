/**
 * Engine error store
 *
 * Receives classified llama-server failures (`engine-error` events: OOM,
 * compute error, context overflow, crash) and drives the global
 * EngineErrorDialog. One dialog at a time; repeat events of the same kind
 * are deduped while it's visible and for a short window after, because a
 * broken engine fails every in-flight request at once (observed: parallel
 * dialogue + helper calls all 500 within ~3s of a Metal OOM).
 *
 * Recovery handler slot: StoryPlayer registers an in-story handler on mount
 * (swap model with unchanged slot topology + remount from autosave). When
 * no handler is registered (main menu), the dialog recovers the engine
 * directly without a story resume.
 */

import { writable, get } from 'svelte/store';
import { isTauriRuntime, onEngineError, type EngineErrorPayload } from '$lib/bridge';
import type { UnlistenFn } from '@tauri-apps/api/event';

/** The error currently shown in the dialog (null = hidden). */
export const activeEngineError = writable<EngineErrorPayload | null>(null);

/** Same-kind events inside this window are considered echoes of one failure. */
const DEDUPE_WINDOW_MS = 5000;

let lastKind: string | null = null;
let lastShownAt = 0;

/**
 * In-story recovery handler (registered by StoryPlayer while a story is
 * mounted; null on the main menu). Receives the model path the user picked
 * in the dialog; relaunches the engine and resumes from autosave.
 */
export type EngineRecoveryHandler = (modelPath: string) => Promise<void>;
let recoveryHandler: EngineRecoveryHandler | null = null;

export function registerEngineRecoveryHandler(handler: EngineRecoveryHandler): void {
  recoveryHandler = handler;
}

export function unregisterEngineRecoveryHandler(handler: EngineRecoveryHandler): void {
  if (recoveryHandler === handler) recoveryHandler = null;
}

export function getEngineRecoveryHandler(): EngineRecoveryHandler | null {
  return recoveryHandler;
}

/** Show an engine error unless it's an echo of the one already showing. */
export function raiseEngineError(payload: EngineErrorPayload): void {
  const now = Date.now();
  const showing = get(activeEngineError) !== null;
  const isEcho =
    payload.kind === lastKind && (showing || now - lastShownAt < DEDUPE_WINDOW_MS);
  if (isEcho) return;

  lastKind = payload.kind;
  lastShownAt = now;
  activeEngineError.set(payload);
}

export function dismissEngineError(): void {
  lastShownAt = Date.now();
  activeEngineError.set(null);
}

/**
 * Close the dialog after the engine was relaunched. The engine that failed
 * is gone, so nothing can still echo its failure: the next error is a new
 * failure of the new engine and must show, even one of the same kind a
 * moment later. Without this, a model that crashed again within the dedupe
 * window of its own recovery left only the placeholder line (live check,
 * 2026-12-03).
 */
export function closeEngineErrorAfterRecovery(): void {
  lastKind = null;
  lastShownAt = 0;
  activeEngineError.set(null);
}

/** Test-only: clear dedupe memory and any visible error. */
export function resetEngineErrorState(): void {
  lastKind = null;
  lastShownAt = 0;
  recoveryHandler = null;
  activeEngineError.set(null);
}

let unlisten: UnlistenFn | null = null;

/** Subscribe to engine-error events. Call once from the root layout. */
export async function initEngineErrors(): Promise<void> {
  if (!isTauriRuntime() || unlisten) return;
  unlisten = await onEngineError(raiseEngineError);
}

export function stopEngineErrors(): void {
  unlisten?.();
  unlisten = null;
}
