<script lang="ts">
  /**
   * Right-click menu for a file the app shows (an image, a clip): open its
   * folder with the file selected, or copy its real path.
   *
   * The caller cancels the webview's own menu (`preventDefault` on
   * `contextmenu`) and renders this at the pointer. That menu's "Copy image
   * link" gives the app-internal asset address, which opens nowhere else.
   *
   * A role="menu", so the controller navigator traps to it; B sends Escape,
   * which closes it.
   */
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { fileManagerName, nativePath } from "$lib/osPath";

  interface Props {
    /** The file's path on disk. */
    path: string;
    /** Pointer position (viewport px). */
    x: number;
    y: number;
    onClose: () => void;
    /** One line saying what happened: the copied path, or why it failed. */
    onNotice?: (text: string) => void;
  }
  let { path, x, y, onClose, onNotice }: Props = $props();

  const shownPath = $derived(nativePath(path));
  const showLabel = `Show in ${fileManagerName()}`;

  // Keep the whole menu on screen when the click was near an edge.
  let menuEl = $state<HTMLElement | null>(null);
  let left = $state(0);
  let top = $state(0);
  $effect(() => {
    const margin = 8;
    const width = menuEl?.offsetWidth ?? 0;
    const height = menuEl?.offsetHeight ?? 0;
    left = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    top = Math.max(margin, Math.min(y, window.innerHeight - height - margin));
  });

  // Both actions read every prop BEFORE closing. Closing clears the caller's
  // menu state, and the props are live views of it: read afterwards, `path`
  // throws (the caller's `menu.path` with `menu` already null).
  async function show() {
    const file = path;
    const shown = shownPath;
    const notice = onNotice;
    onClose();
    try {
      await revealItemInDir(file);
    } catch (err) {
      notice?.(`Could not show ${shown}: ${err}`);
    }
  }

  async function copyPath() {
    const shown = shownPath;
    const notice = onNotice;
    onClose();
    try {
      await navigator.clipboard.writeText(shown);
      notice?.(`Copied: ${shown}`);
    } catch (err) {
      notice?.(`Could not copy the path: ${err}`);
    }
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    onClose();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- The scrim catches the next click (or right-click) anywhere and closes the menu. -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="file-menu-scrim"
  role="presentation"
  onclick={onClose}
  oncontextmenu={(e) => {
    e.preventDefault();
    onClose();
  }}
></div>
<div
  class="file-menu"
  role="menu"
  tabindex="-1"
  bind:this={menuEl}
  style="left: {left}px; top: {top}px;"
  oncontextmenu={(e) => e.preventDefault()}
>
  <button class="file-menu-item" role="menuitem" data-pad-default onclick={show}>{showLabel}</button>
  <button class="file-menu-item" role="menuitem" onclick={copyPath}>Copy file path</button>
  <p class="file-menu-path">{shownPath}</p>
</div>

<style>
  .file-menu-scrim {
    inset: 0;
    position: fixed;
    z-index: 60;
  }

  .file-menu {
    background: #2e3440;
    border: 1px solid #4c566a;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    max-width: min(420px, calc(100vw - 16px));
    min-width: 220px;
    padding: 0.35rem;
    position: fixed;
    z-index: 61;
  }

  .file-menu-item {
    background: none;
    border: none;
    border-radius: 4px;
    color: #eceff4;
    cursor: pointer;
    display: block;
    font-size: 0.85rem;
    padding: 0.5rem 0.6rem;
    text-align: left;
    width: 100%;
  }

  .file-menu-item:hover {
    background: #3b4252;
  }

  .file-menu-path {
    border-top: 1px solid #434c5e;
    color: #81a1c1;
    font-size: 0.75rem;
    margin: 0.25rem 0 0;
    overflow-wrap: anywhere;
    padding: 0.45rem 0.6rem 0.25rem;
    user-select: text;
  }
</style>
