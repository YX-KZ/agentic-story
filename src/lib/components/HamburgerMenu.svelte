<script lang="ts">
  /**
   * Hamburger Menu
   *
   * Lives in the story's top-right corner rail, taking the persistent slot
   * the exit ✕ held (the ✕ becomes this menu's "Return to Title" entry).
   * Save/Load is listed when the parent passes `onSaveLoad`.
   *
   * Every click stops propagation — the menu must never advance the story
   * (the .story-player root click handler is tap-to-advance).
   */

  import { openOverlay } from '$lib/stores/overlayStore';
  import { toggleTransparencyPane } from '$lib/stores/transparencyStore';
  import { toggleUiHidden } from '$lib/stores/uiVisibilityStore';
  import { bindGlobal } from '$lib/input/controllerInput';

  interface Props {
    onExit?: () => void;
    /** Opens the save/load slots dialog. */
    onSaveLoad?: () => void;
  }
  let { onExit, onSaveLoad }: Props = $props();

  let open = $state(false);

  // Start / Options (the virtual MENU button — a host global no surface can
  // take) toggles this menu, the console convention. Open, it is a
  // role="menu", so the controller navigator traps to it; B sends Escape,
  // which closes it below.
  $effect(() =>
    bindGlobal({
      button: 'MENU',
      onPress: () => {
        open = !open;
      },
    }),
  );

  function toggle(e: MouseEvent) {
    e.stopPropagation();
    open = !open;
  }

  function run(e: MouseEvent, action: () => void) {
    e.stopPropagation();
    open = false;
    action();
  }

  // Any click that reaches the window landed outside the menu (menu clicks
  // stop propagation above) — close. Escape closes too.
  function onWindowClick() {
    if (open) open = false;
  }
  function onWindowKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') open = false;
  }
</script>

<svelte:window onclick={onWindowClick} onkeydown={onWindowKeydown} />

<div class="hamburger-root">
  <!-- data-pad-skip: the pad reaches this menu with MENU, so the D-pad
       never wanders up here from the story. -->
  <button
    class="hamburger-button"
    data-pad-skip
    onclick={toggle}
    aria-label="Menu"
    aria-expanded={open}
    aria-haspopup="menu"
  >
    &#8801;
  </button>

  {#if open}
    <div class="hamburger-dropdown" data-glass role="menu">
      {#if onSaveLoad}
        <button role="menuitem" onclick={(e) => run(e, () => onSaveLoad?.())}>
          💾 Save / Load
        </button>
      {/if}
      <button role="menuitem" onclick={(e) => run(e, () => openOverlay('settings'))}>
        ⚙️ Settings
      </button>
      <button role="menuitem" onclick={(e) => run(e, toggleTransparencyPane)}>
        🔍 Transparency Pane
      </button>
      <button role="menuitem" onclick={(e) => run(e, toggleUiHidden)}>
        👁 Hide UI <span class="key-hint">Space</span>
      </button>
      <div class="menu-divider"></div>
      <button role="menuitem" onclick={(e) => run(e, () => onExit?.())}>
        🏠 Return to Title
      </button>
    </div>
  {/if}
</div>

<style>
  .hamburger-root {
    position: relative;
    pointer-events: auto;
    z-index: var(--z-corner-persistent);
  }

  /* Same footprint contract as the exit ✕ it replaces: sized by
     --exit-button-size so compaction / coarse-pointer floors from
     overlay-system.css keep applying unchanged. */
  .hamburger-button {
    background: rgba(0, 0, 0, 0.5);
    border: none;
    color: #fff;
    width: var(--exit-button-size);
    height: var(--exit-button-size);
    border-radius: 50%;
    font-size: calc(var(--exit-button-size) * 0.55);
    line-height: 1;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.2s, width 0.2s ease, height 0.2s ease;
  }

  .hamburger-button:hover,
  .hamburger-button[aria-expanded='true'] {
    background: rgba(0, 0, 0, 0.8);
  }

  .hamburger-dropdown {
    position: absolute;
    top: calc(100% + 0.5rem);
    right: 0;
    min-width: 200px;
    background: rgba(30, 34, 42, 0.95);
    backdrop-filter: blur(10px);
    border: 1px solid #4c566a;
    border-radius: 10px;
    padding: 0.4rem;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  }

  .hamburger-dropdown button {
    background: none;
    border: none;
    color: #eceff4;
    text-align: left;
    font-size: 0.9rem;
    padding: 0.55rem 0.75rem;
    border-radius: 6px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    white-space: nowrap;
  }

  .hamburger-dropdown button:hover {
    background: rgba(136, 192, 208, 0.15);
  }

  .key-hint {
    margin-left: auto;
    color: #81a1c1;
    font-size: 0.7rem;
    border: 1px solid #4c566a;
    border-radius: 4px;
    padding: 0.05rem 0.35rem;
  }

  .menu-divider {
    height: 1px;
    background: #434c5e;
    margin: 0.25rem 0.5rem;
  }
</style>
