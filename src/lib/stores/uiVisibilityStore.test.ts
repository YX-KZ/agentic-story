import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { uiHidden, toggleUiHidden, restoreUi, resetUiVisibility } from './uiVisibilityStore';

describe('uiVisibilityStore', () => {
  beforeEach(() => {
    resetUiVisibility();
  });

  it('starts visible', () => {
    expect(get(uiHidden)).toBe(false);
  });

  it('toggles both ways (Space is a toggle, not hide-only)', () => {
    toggleUiHidden();
    expect(get(uiHidden)).toBe(true);
    toggleUiHidden();
    expect(get(uiHidden)).toBe(false);
  });

  it('restoreUi() is a no-op when visible and restores when hidden', () => {
    restoreUi();
    expect(get(uiHidden)).toBe(false);
    toggleUiHidden();
    restoreUi();
    expect(get(uiHidden)).toBe(false);
  });

  it('resetUiVisibility() clears a hide left over from a previous session', () => {
    toggleUiHidden();
    resetUiVisibility();
    expect(get(uiHidden)).toBe(false);
  });
});
