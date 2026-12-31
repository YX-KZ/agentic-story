<script lang="ts">
  // Reset / Delete dialog (character library phase 5). Reset checkboxes
  // target the Memories & Experiences classes. BOTH destructive buttons are
  // gated behind typing "delete" (2026-09-29): a reset
  // erases everything the character remembers about the player and cannot be
  // undone, so a stray click must not be enough. The full delete (library
  // characters only) removes the Soul too. Pure props/callbacks.
  let {
    characterName,
    isLibrary,
    onReset,
    onDelete,
    onCancel,
  }: {
    characterName: string;
    /** Library characters can be fully deleted; story-owned only reset. */
    isLibrary: boolean;
    onReset: (resetMemories: boolean, resetStats: boolean) => void;
    onDelete: () => void;
    onCancel: () => void;
  } = $props();

  let resetMemories = $state(true);
  let resetStats = $state(false);
  let confirmText = $state("");
  /** One typed confirmation arms both Reset and Delete forever. */
  const armed = $derived(confirmText.trim().toLowerCase() === "delete");
  const resetArmed = $derived(armed && (resetMemories || resetStats));

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={onCancel}>
  <div
    class="confirm-dialog"
    role="dialog"
    aria-modal="true"
    aria-label={`Reset ${characterName}`}
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <h2 class="dialog-title">Reset {characterName}</h2>
    <p>
      This erases what {characterName} remembers about you — every
      conversation, across every story they have been in. It cannot be undone.
      The Soul — what the writer wrote, and the character's images — is never
      touched. Choose what to erase:
    </p>

    <label class="reset-option">
      <input type="checkbox" bind:checked={resetMemories} />
      <span>
        <strong>Memories &amp; experiences</strong>
        <small>Everything they remember about you</small>
      </span>
    </label>
    <label class="reset-option">
      <input type="checkbox" bind:checked={resetStats} />
      <span>
        <strong>Relationship &amp; stats</strong>
        <small>
          How they feel about you, how often you've met, and anything else stories keep track of
        </small>
      </span>
    </label>

    <label class="confirm-row">
      <span>Type <code>delete</code> to confirm:</span>
      <input
        class="dialog-input"
        type="text"
        placeholder="delete"
        autocomplete="off"
        bind:value={confirmText}
        data-testid="delete-confirm-input"
      />
    </label>

    <div class="confirm-actions">
      <button
        class="btn btn-danger"
        disabled={!resetArmed}
        onclick={() => onReset(resetMemories, resetStats)}
        data-testid="reset-button"
      >
        OK, erase
      </button>
      <button class="btn btn-secondary" onclick={onCancel} data-pad-back>Cancel</button>
    </div>

    {#if isLibrary}
      <div class="danger-zone">
        <h3 class="danger-heading">Delete character</h3>
        <p class="dialog-note">
          Deletes {characterName} completely: Soul, images, memories and stats. Type
          "delete" above to confirm.
        </p>
        <div class="confirm-actions">
          <button
            class="btn btn-danger"
            disabled={!armed}
            onclick={onDelete}
            data-testid="delete-button"
          >
            Delete forever
          </button>
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .reset-option {
    align-items: flex-start;
    cursor: pointer;
    display: flex;
    gap: 0.6rem;
    margin-bottom: 0.7rem;
  }

  .reset-option input {
    margin-top: 0.25rem;
  }

  .reset-option span {
    display: flex;
    flex-direction: column;
  }

  .reset-option small {
    color: #d8dee9;
    font-size: 0.78rem;
    opacity: 0.75;
  }

  .confirm-row {
    align-items: center;
    display: flex;
    gap: 0.6rem;
    margin-top: 0.9rem;
  }

  .confirm-row span {
    flex-shrink: 0;
    font-size: var(--font-dialog-note);
    color: var(--ui-text-soft);
  }

  .danger-zone {
    border-top: 1px solid #4c566a;
    margin-top: 1.25rem;
    padding-top: 1rem;
  }

  .danger-heading {
    margin: 0 0 0.4rem;
    font-size: 1rem;
    color: var(--ui-danger-text);
  }
</style>
