<script lang="ts">
  /**
   * SelectionList — the generic modal list-selection overlay ("dropdown").
   *
   * First consumer is `# outfit_menu:` (pick an outfit from the roster), but
   * the component is deliberately data-agnostic — rows are plain
   * `SelectionOption`s — so future pickers (character select, class/role,
   * level select) mount the same surface with a different source.
   *
   * Input grammar (WordWheel doctrine — one confirm() funnel, four sources):
   * - Mouse:      hover highlights, click commits (a precise pointer is
   *               one-step, same rationale as the wheel).
   * - Keyboard:   ArrowUp/Down move (wrapping), Enter commits. Guarded by
   *               isTypingTarget + modifier bail.
   * - Gamepad:    claims the shared controller service ($lib/controllerInput
   *               — one poll, app-wide hold-repeat curve, arming after
   *               release). D-pad / left-stick Y move (a fresh press wraps,
   *               a repeat clamps at the ends); triggers/bumpers page; A
   *               commits the highlighted row.
   * - Touch:      tap highlights; tapping the already-highlighted row
   *               commits; an explicit footer Confirm button always works.
   *               An imprecise pointer never single-tap-commits.
   *
   * There is NO dismiss: the menu is a mandatory pick (B/Escape do nothing).
   * The story author provides any decline path on the knot this resolves
   * into. role="dialog" aria-modal makes this the topmost modal, so the
   * story player's A-to-advance (the navigator root) stands down
   * while open; data-gesture-exempt keeps the surface gesture layer out.
   */
  import { onDestroy, onMount, tick } from "svelte";
  import {
    ensureVisibleScrollTop,
    moveIndex,
    type SelectionOption,
  } from "$lib/selectionList";
  import { claimController, type ControllerAction } from "$lib/input/controllerInput";
  import { hapticTick } from "$lib/haptics";
  import { mediaFileName } from "$lib/player/mediaFailure";

  interface Props {
    title: string;
    options: SelectionOption[];
    /** Row to pre-highlight; falls back to the first row. */
    initialId?: string;
    onConfirm: (id: string) => void;
  }

  const { title, options, initialId, onConfirm }: Props = $props();

  let highlighted = $state(0);
  let listEl = $state<HTMLElement | null>(null);
  let confirmed = false;
  /** Thumbnails the web view couldn't decode — drawn as a labelled box
   *  ("can't decode", file name on hover), never a broken-image icon. */
  let failedThumbs = $state<Set<string>>(new Set());
  function thumbFailed(url: string) {
    failedThumbs = new Set(failedThumbs).add(url);
    console.warn(`[SelectionList] Can't decode thumbnail ${mediaFileName(url)}`);
  }

  onMount(() => {
    const start = initialId ? options.findIndex((o) => o.id === initialId) : -1;
    if (start >= 0) highlighted = start;
    void scrollHighlightedIntoView();
  });

  function setHighlight(index: number): void {
    if (index === highlighted) return;
    highlighted = index;
    hapticTick();
    void scrollHighlightedIntoView();
  }

  async function scrollHighlightedIntoView(): Promise<void> {
    await tick();
    const el = listEl;
    const row = el?.children[highlighted] as HTMLElement | undefined;
    if (!el || !row) return;
    el.scrollTop = ensureVisibleScrollTop(
      highlighted,
      row.offsetHeight,
      el.clientHeight,
      el.scrollTop
    );
  }

  /** The single commit funnel — every input source ends here. */
  function confirm(): void {
    if (confirmed) return; // one resolve per menu — the promise is single-shot
    const option = options[highlighted];
    if (!option) return;
    confirmed = true;
    onConfirm(option.id);
  }

  function step(delta: number): void {
    setHighlight(moveIndex(highlighted, delta, options.length));
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────

  function isTypingTarget(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return (
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable
    );
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      step(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      confirm();
    }
    // Escape deliberately unhandled: mandatory pick, no dismiss.
  }

  // ── Gamepad: claims the shared controller service ($lib/controllerInput)
  // — repeat curve, arming-after-release, and topmost-owner rules live
  // there. B does nothing: mandatory pick.

  /** One direction step. A fresh press wraps around the ends; an
   *  auto-repeat clamps, so holding stops at the end of a long list. */
  function repeatStep(delta: 1 | -1, repeating: boolean): void {
    const count = options.length;
    if (repeating) {
      setHighlight(Math.min(count - 1, Math.max(0, highlighted + delta)));
    } else {
      step(delta);
    }
  }

  /** Trigger/bumper paging: about one visible screenful, clamped. */
  function pageStep(dir: "up" | "down"): void {
    const el = listEl;
    const row = el?.children[highlighted] as HTMLElement | undefined;
    const perPage =
      el && row && row.offsetHeight > 0
        ? Math.max(1, Math.floor(el.clientHeight / row.offsetHeight) - 1)
        : 5;
    const delta = dir === "down" ? perPage : -perPage;
    setHighlight(Math.min(options.length - 1, Math.max(0, highlighted + delta)));
  }

  function onPadAction(action: ControllerAction): void {
    if (action.type === "move" && (action.dir === "up" || action.dir === "down")) {
      repeatStep(action.dir === "down" ? 1 : -1, action.repeating);
    } else if (action.type === "page") {
      pageStep(action.dir);
    } else if (action.type === "accept") {
      confirm();
    }
  }

  /** The claim's scope: eligible while this dialog is the topmost modal. */
  let dialogEl = $state<HTMLDivElement | null>(null);
  let releasePad: () => void = () => {};
  onMount(() => {
    releasePad = claimController({ onAction: onPadAction, axes: "vertical", scope: () => dialogEl });
  });
  onDestroy(() => releasePad());

  // ── Pointer: mouse one-step, touch two-step ──────────────────────────────

  /** Swallows the synthetic click that follows a handled touch tap. */
  let swallowClick = false;

  function onRowPointerUp(index: number, e: PointerEvent): void {
    if (e.pointerType === "mouse") return; // mouse commits via click
    swallowClick = true;
    if (index === highlighted) {
      confirm(); // second tap on the lit row commits
    } else {
      setHighlight(index); // first tap only highlights
    }
  }

  function onRowClick(index: number): void {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    setHighlight(index);
    confirm();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- data-gesture-exempt: touches starting on the menu are menu interactions,
     never surface gestures (rows are role-less buttons inside a dialog). -->
<div class="selection-scrim" data-gesture-exempt>
  <div class="selection-dialog" role="dialog" aria-modal="true" aria-label={title} bind:this={dialogEl}>
    <h2 class="selection-title">{title}</h2>

    <!-- tabindex -1: arrow/Enter handling is window-level (the dialog is
         modal), so the listbox needs only programmatic focusability. -->
    <div
      class="selection-rows"
      bind:this={listEl}
      role="listbox"
      tabindex="-1"
      aria-activedescendant={`selection-row-${highlighted}`}
    >
      {#each options as option, i (option.id)}
        <button
          type="button"
          id={`selection-row-${i}`}
          class="selection-row"
          class:highlighted={i === highlighted}
          role="option"
          aria-selected={i === highlighted}
          onpointerup={(e) => onRowPointerUp(i, e)}
          onclick={() => onRowClick(i)}
          onmouseenter={() => setHighlight(i)}
        >
          {#if option.thumbnailUrl && failedThumbs.has(option.thumbnailUrl)}
            <div class="selection-thumb selection-thumb-placeholder selection-thumb-failed">
              can't decode
            </div>
          {:else if option.thumbnailUrl}
            <img
              class="selection-thumb"
              src={option.thumbnailUrl}
              alt=""
              draggable="false"
              onerror={() => thumbFailed(option.thumbnailUrl!)}
            />
          {:else}
            <div class="selection-thumb selection-thumb-placeholder" aria-hidden="true"></div>
          {/if}
          <span class="selection-text">
            <span class="selection-label">{option.label}</span>
            {#if option.description}
              <span class="selection-desc">{option.description}</span>
            {/if}
          </span>
        </button>
      {/each}
    </div>

    <div class="selection-footer">
      <span class="selection-hint" aria-hidden="true">[A] Select</span>
      <button type="button" class="selection-confirm" onclick={() => confirm()}>
        Confirm
      </button>
    </div>
  </div>
</div>

<style>
  .selection-scrim {
    position: absolute;
    inset: 0;
    z-index: var(--z-modal, 95);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--overlay-inset-top, 1rem) var(--overlay-inset-right, 1rem)
      var(--overlay-inset-bottom, 1rem) var(--overlay-inset-left, 1rem);
    background: rgb(0 0 0 / 0.45);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .selection-dialog {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    width: min(30rem, 100%);
    max-height: min(34rem, 100%);
    padding: 1rem;
    border-radius: 12px;
    border: 1px solid rgb(255 255 255 / 0.12);
    background: rgb(var(--theme-text-box-bg-rgb, 0 0 0) / 0.85);
    backdrop-filter: blur(var(--user-text-box-blur, 1px));
    color: var(--theme-font-color, #eceff4);
    font-family: var(--user-font-family, var(--theme-font-family, inherit));
    text-shadow: var(--user-text-shadow, none);
  }

  .selection-title {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 600;
    opacity: 0.9;
  }

  .selection-rows {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    /* Vertical panning only would fight the highlight taps; the list scrolls
       natively while taps stay taps. */
    touch-action: pan-y;
  }

  .selection-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem;
    border: 1px solid transparent;
    border-radius: 8px;
    background: rgb(255 255 255 / 0.05);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .selection-row.highlighted {
    border-color: var(--theme-wheel-choice-accent, #88c0d0);
    background: rgb(255 255 255 / 0.12);
  }

  .selection-thumb {
    /* Square by contract — the same authored thumbnail.[ext] asset serves
       future character-select screens. */
    flex: 0 0 auto;
    width: 4.5rem;
    height: 4.5rem;
    border-radius: 6px;
    object-fit: cover;
    background: rgb(255 255 255 / 0.08);
    pointer-events: none;
  }

  .selection-thumb-placeholder {
    display: flex;
    border: 1px dashed rgb(255 255 255 / 0.2);
  }

  .selection-thumb-failed {
    align-items: center;
    justify-content: center;
    text-align: center;
    font-size: 0.7rem;
    line-height: 1.1;
    opacity: 0.8;
    border-color: rgb(235 203 139 / 0.6);
  }

  .selection-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }

  .selection-label {
    font-weight: 600;
  }

  .selection-desc {
    font-size: 0.85rem;
    opacity: 0.75;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .selection-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .selection-hint {
    font-size: 0.8rem;
    opacity: 0.55;
    letter-spacing: 0.02em;
  }

  /* Hide the controller hint when the last-used input is touch or mouse —
     the Confirm button and the pointer itself are the affordance there. */
  :global(html[data-input-method="touch"]) .selection-hint,
  :global(html[data-input-method="mouse"]) .selection-hint {
    visibility: hidden;
  }

  .selection-confirm {
    padding: 0.5rem 1.25rem;
    border: 1px solid var(--theme-wheel-choice-accent, #88c0d0);
    border-radius: 8px;
    background: rgb(136 192 208 / 0.15);
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .selection-confirm:hover {
    background: rgb(136 192 208 / 0.3);
  }
</style>
