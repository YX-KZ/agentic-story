import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import {
  activeEngineError,
  raiseEngineError,
  dismissEngineError,
  closeEngineErrorAfterRecovery,
  resetEngineErrorState,
  registerEngineRecoveryHandler,
  unregisterEngineRecoveryHandler,
  getEngineRecoveryHandler,
} from './engineErrorStore';
import type { EngineErrorPayload } from '$lib/bridge';

function payload(overrides: Partial<EngineErrorPayload> = {}): EngineErrorPayload {
  return {
    kind: 'out_of_memory',
    userMessage: 'Model X appears too large for your available memory.',
    technicalSummary: 'error: Insufficient Memory',
    modelName: 'x.gguf',
    context: 'dialogue',
    suggestedAction: 'pick_smaller_model',
    requestId: null,
    ...overrides,
  };
}

describe('engineErrorStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    resetEngineErrorState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the first error', () => {
    raiseEngineError(payload());
    expect(get(activeEngineError)?.kind).toBe('out_of_memory');
  });

  it('dedupes same-kind echoes while the dialog is showing', () => {
    // A broken engine fails every parallel request at once — the first
    // event opens the dialog, the storm behind it must not re-render it.
    raiseEngineError(payload({ requestId: 'a' }));
    raiseEngineError(payload({ requestId: 'b' }));
    expect(get(activeEngineError)?.requestId).toBe('a');
  });

  it('dedupes same-kind echoes shortly after dismissal', () => {
    raiseEngineError(payload());
    dismissEngineError();
    vi.setSystemTime(1_000_000 + 2000);
    raiseEngineError(payload());
    expect(get(activeEngineError)).toBeNull();
  });

  it('shows the same kind again after the dedupe window passes', () => {
    raiseEngineError(payload());
    dismissEngineError();
    vi.setSystemTime(1_000_000 + 10_000);
    raiseEngineError(payload());
    expect(get(activeEngineError)?.kind).toBe('out_of_memory');
  });

  it('a failure right after a recovery is a new failure, not an echo', () => {
    // The recovered engine crashes on its first reply, two seconds after
    // the dialog closed. That is inside the dedupe window, and it is not an
    // echo: the engine that failed first no longer exists.
    raiseEngineError(payload({ kind: 'crashed', requestId: 'first' }));
    closeEngineErrorAfterRecovery();
    expect(get(activeEngineError)).toBeNull();
    vi.setSystemTime(1_000_000 + 2000);
    raiseEngineError(payload({ kind: 'crashed', requestId: 'second' }));
    expect(get(activeEngineError)?.requestId).toBe('second');
  });

  it('a different kind is not an echo', () => {
    raiseEngineError(payload());
    dismissEngineError();
    raiseEngineError(payload({ kind: 'context_exceeded' }));
    expect(get(activeEngineError)?.kind).toBe('context_exceeded');
  });

  it('recovery handler registration is scoped to the registering owner', () => {
    const handler = async () => {};
    registerEngineRecoveryHandler(handler);
    expect(getEngineRecoveryHandler()).toBe(handler);

    // A stale unregister from a different owner must not clear the current one.
    const other = async () => {};
    unregisterEngineRecoveryHandler(other);
    expect(getEngineRecoveryHandler()).toBe(handler);

    unregisterEngineRecoveryHandler(handler);
    expect(getEngineRecoveryHandler()).toBeNull();
  });
});
