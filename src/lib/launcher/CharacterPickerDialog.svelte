<script lang="ts">
  // Launcher character picker (character library phase 4). NOT the in-game
  // SelectionList — that component's mandatory-pick/no-dismiss contract is
  // load-bearing for `# outfit_menu:`. This one is cancellable (Escape /
  // scrim), sectioned (story cast vs. My Characters), and pure
  // props/callbacks so tests mount it directly. Keyboard: ↑/↓ + Enter via
  // the shared moveIndex helper; right-click rows surface through
  // onRowContext (Reset/Delete/Promote menus arrive in phase 5).
  import { moveIndex } from "$lib/selectionList";
  import type { PickerRow, PickerSection } from "./pickerTypes";

  let {
    title,
    subtitle,
    sections,
    selectedId = null,
    onPick,
    onCancel,
    onRowContext,
  }: {
    title: string;
    /** What the slot asks for (e.g. "Needs a staged outfit") — rows that
     *  fit are sorted first by the caller. */
    subtitle?: string;
    sections: PickerSection[];
    selectedId?: string | null;
    onPick: (id: string | null) => void;
    onCancel: () => void;
    onRowContext?: (event: MouseEvent, row: PickerRow) => void;
  } = $props();

  const flatRows = $derived(sections.flatMap((s) => s.rows).filter((r) => !r.disabled));
  let highlight = $state(0);

  function rowKey(row: PickerRow): string {
    return row.id ?? "__default__";
  }

  function isHighlighted(row: PickerRow): boolean {
    return flatRows[highlight] === row;
  }

  function handleKeydown(event: KeyboardEvent) {
    // A context menu opened from one of our rows sits above us and owns
    // Escape (keyboard, or the controller's B) — don't also cancel the picker.
    if (document.querySelector('[role="menu"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      highlight = moveIndex(highlight, 1, flatRows.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      highlight = moveIndex(highlight, -1, flatRows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = flatRows[highlight];
      if (row) onPick(row.id);
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="picker-scrim" role="presentation" onclick={onCancel}>
  <div
    class="picker-dialog"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <div class="picker-header">
      <div class="picker-titles">
        <h3>{title}</h3>
        {#if subtitle}<p class="picker-subtitle">{subtitle}</p>{/if}
      </div>
      <button class="picker-close" aria-label="Cancel" onclick={onCancel} data-pad-back>✕</button>
    </div>
    <div class="picker-scroll">
      {#each sections as section (section.label)}
        {#if section.rows.length > 0}
          <p class="picker-section-label">{section.label}</p>
          {#each section.rows as row (rowKey(row))}
            <button
              class="picker-row"
              class:selected={row.id === selectedId}
              class:highlighted={isHighlighted(row)}
              disabled={row.disabled}
              data-pad-default={row.id === selectedId ? "" : undefined}
              onclick={() => onPick(row.id)}
              oncontextmenu={(e) => {
                if (onRowContext) {
                  e.preventDefault();
                  onRowContext(e, row);
                }
              }}
            >
              {#if row.thumbnailUrl}
                <img class="picker-thumb" src={row.thumbnailUrl} alt="" />
              {:else}
                <span class="picker-thumb picker-thumb-placeholder" aria-hidden="true">?</span>
              {/if}
              <span class="picker-row-body">
                <span class="picker-row-name">
                  {row.name}
                  {#if row.badge}<span class="picker-badge">{row.badge}</span>{/if}
                </span>
                {#if row.description}
                  <span class="picker-row-desc">{row.description}</span>
                {/if}
              </span>
            </button>
          {/each}
        {/if}
      {/each}
    </div>
  </div>
</div>

<style>
  .picker-scrim {
    align-items: center;
    background: rgba(20, 24, 32, 0.72);
    display: flex;
    inset: 0;
    justify-content: center;
    position: fixed;
    z-index: 50;
  }

  .picker-dialog {
    background: #3b4252;
    border: 1px solid #4c566a;
    border-radius: 12px;
    display: flex;
    flex-direction: column;
    max-height: min(75vh, 640px);
    width: min(480px, 92vw);
  }

  .picker-header {
    align-items: center;
    border-bottom: 1px solid #4c566a;
    display: flex;
    justify-content: space-between;
    padding: 0.9rem 1.1rem;
  }

  .picker-header h3 {
    font-size: 1.05rem;
    margin: 0;
  }

  .picker-subtitle {
    color: #88c0d0;
    font-size: 0.8rem;
    margin: 0.2rem 0 0;
  }

  .picker-close {
    background: none;
    border: none;
    color: #d8dee9;
    cursor: pointer;
    font-size: 1rem;
    padding: 0.2rem 0.4rem;
  }

  .picker-scroll {
    overflow-y: auto;
    padding: 0.6rem;
  }

  .picker-section-label {
    color: #88c0d0;
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    margin: 0.6rem 0.4rem 0.3rem;
    text-transform: uppercase;
  }

  .picker-row {
    align-items: center;
    background: none;
    border: 1px solid transparent;
    border-radius: 8px;
    color: inherit;
    cursor: pointer;
    display: flex;
    gap: 0.75rem;
    padding: 0.5rem;
    text-align: left;
    width: 100%;
  }

  .picker-row:hover,
  .picker-row.highlighted {
    background: #434c5e;
  }

  .picker-row.selected {
    border-color: #88c0d0;
  }

  .picker-row:disabled {
    cursor: not-allowed;
    opacity: 0.45;
  }

  .picker-thumb {
    background: #2e3440;
    border-radius: 8px;
    flex-shrink: 0;
    height: 3rem;
    object-fit: cover;
    width: 3rem;
  }

  .picker-thumb-placeholder {
    align-items: center;
    border: 1px dashed #4c566a;
    color: #4c566a;
    display: flex;
    justify-content: center;
  }

  .picker-row-body {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .picker-row-name {
    font-weight: 600;
  }

  .picker-badge {
    background: #4c566a;
    border-radius: 999px;
    color: #eceff4;
    font-size: 0.68rem;
    font-weight: 500;
    margin-left: 0.5rem;
    padding: 0.1rem 0.5rem;
    vertical-align: middle;
  }

  .picker-row-desc {
    color: #d8dee9;
    font-size: 0.82rem;
    opacity: 0.8;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
