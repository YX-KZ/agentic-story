<script lang="ts">
  /** Settings → Display: the interface's look, and the dialogue text. */
  import { onMount } from 'svelte';
  import type { Settings } from '$lib/bridge';

  interface Props {
    settings: Settings;
    onError: (message: string) => void;
  }
  let { settings = $bindable(), onError }: Props = $props();

  // FONT_STACKS keywords (textMarkup.ts) — the same web-safe allowlist story
  // themes resolve through; '' = story theme font (user > theme > app default).
  const FONT_FAMILIES: { value: string; label: string }[] = [
    { value: '', label: 'Story default' },
    { value: 'sans', label: 'Sans-serif' },
    { value: 'serif', label: 'Serif' },
    { value: 'mono', label: 'Monospace' },
    { value: 'display', label: 'Display' },
    { value: 'handwriting', label: 'Handwriting' },
  ];

  function setFontFamilyOverride(value: string) {
    settings.ui.font_family_override = value || null;
  }

  function setTextBoxOpacity(raw: string) {
    const n = parseFloat(raw);
    settings.ui.text_box_opacity = isNaN(n) ? null : Math.min(1, Math.max(0.2, n));
  }

  function setTextBoxBlur(raw: string) {
    const n = parseFloat(raw);
    settings.ui.text_box_blur = isNaN(n) ? null : Math.min(30, Math.max(0, n));
  }

  // Live window state, not persisted (matches how the OS treats fullscreen).
  let isFullscreen = $state(false);
  async function toggleFullscreen() {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      await win.setFullscreen(next);
      isFullscreen = next;
    } catch (e) {
      onError(String(e));
    }
  }

  onMount(() => {
    // Current fullscreen state for the toggle (best effort).
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().isFullscreen())
      .then((fs) => { isFullscreen = fs; })
      .catch(() => {});
  });
</script>

<!-- Display -->
<section class="card">
  <h2>Display</h2>
  <div class="field">
    <label for="ui-scale">Interface Size (0.75–1.5)</label>
    <input id="ui-scale" type="number" step="0.05" min="0.75" max="1.5" bind:value={settings.ui.ui_scale} />
  </div>
  <div class="field">
    <label for="text-box-opacity">
      Text Box Opacity — {settings.ui.text_box_opacity != null ? `${Math.round(settings.ui.text_box_opacity * 100)}%` : 'Story default (25%)'}
    </label>
    <div class="slider-row">
      <input
        id="text-box-opacity"
        type="range"
        min="0.2"
        max="1"
        step="0.05"
        value={settings.ui.text_box_opacity ?? 0.25}
        oninput={(e) => setTextBoxOpacity(e.currentTarget.value)}
      />
      <button
        class="btn btn-secondary btn-small"
        disabled={settings.ui.text_box_opacity == null}
        onclick={() => { settings.ui.text_box_opacity = null; }}
      >Story default</button>
    </div>
    <p class="panel-hint section-hint">
      Background transparency for the dialogue box, choice buttons, and
      text input. Text always stays fully opaque. Lower it to see more of
      the picture — or press Space in a story to hide the UI entirely.
    </p>
  </div>
  <div class="field">
    <label for="text-box-blur">
      Text Box Blur — {settings.ui.text_box_blur != null ? `${Math.round(settings.ui.text_box_blur)}px` : 'Story default (1px)'}
    </label>
    <div class="slider-row">
      <input
        id="text-box-blur"
        type="range"
        min="0"
        max="30"
        step="1"
        value={settings.ui.text_box_blur ?? 1}
        oninput={(e) => setTextBoxBlur(e.currentTarget.value)}
      />
      <button
        class="btn btn-secondary btn-small"
        disabled={settings.ui.text_box_blur == null}
        onclick={() => { settings.ui.text_box_blur = null; }}
      >Story default</button>
    </div>
    <p class="panel-hint section-hint">
      How much the picture blurs behind the dialogue box, choice buttons,
      and text input. Separate from opacity — set it to 0 for a fully
      clear view through transparent surfaces.
    </p>
  </div>
  <div class="field checkbox-field">
    <input id="high-contrast" type="checkbox" bind:checked={settings.ui.high_contrast} />
    <label for="high-contrast">High Contrast</label>
  </div>
  <div class="field checkbox-field">
    <input id="reduce-motion" type="checkbox" bind:checked={settings.ui.reduce_motion} />
    <label for="reduce-motion">Reduce Motion</label>
  </div>
  <div class="field">
    <button class="btn btn-secondary" onclick={toggleFullscreen}>
      {isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
    </button>
  </div>
</section>

<!-- Text -->
<section class="card">
  <h2>Text</h2>
  <div class="field">
    <label for="font-size">Font Size (px)</label>
    <input id="font-size" type="number" min="10" max="32" bind:value={settings.ui.font_size} />
  </div>
  <div class="field">
    <label for="font-family">Font Family</label>
    <select
      id="font-family"
      value={settings.ui.font_family_override ?? ''}
      onchange={(e) => setFontFamilyOverride(e.currentTarget.value)}
    >
      {#each FONT_FAMILIES as f}
        <option value={f.value}>{f.label}</option>
      {/each}
    </select>
  </div>
  <p class="panel-hint section-hint">
    Replaces the story's dialogue font. "Story default" lets each story's
    theme pick; all options are built-in system fonts (nothing downloads).
  </p>
  <div class="field checkbox-field">
    <input id="text-shadow" type="checkbox" bind:checked={settings.ui.text_shadow_enabled} />
    <label for="text-shadow">Text Drop Shadow</label>
  </div>
  <p class="panel-hint section-hint">
    A chiseled shadow under dialogue and button text keeps it readable on
    top of the picture, so you can lower the box opacity and blur further.
  </p>
  <div class="field shadow-sub" class:disabled={!settings.ui.text_shadow_enabled}>
    <label for="shadow-softness">Softness (px)</label>
    <input
      id="shadow-softness"
      type="number"
      min="0"
      max="12"
      step="0.5"
      disabled={!settings.ui.text_shadow_enabled}
      bind:value={settings.ui.text_shadow_softness}
    />
  </div>
  <div class="field shadow-sub" class:disabled={!settings.ui.text_shadow_enabled}>
    <label for="shadow-distance">Distance (px)</label>
    <input
      id="shadow-distance"
      type="number"
      min="0"
      max="6"
      step="0.5"
      disabled={!settings.ui.text_shadow_enabled}
      bind:value={settings.ui.text_shadow_distance}
    />
  </div>
</section>

<style>
  /* The hint below has a negative top margin: keep it off the button. */
  .slider-row { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.75rem; }
  .slider-row input[type="range"] { flex: 1; accent-color: #88c0d0; }

  .shadow-sub { margin-left: 1.5rem; }
  .shadow-sub.disabled label { opacity: 0.4; }
  .shadow-sub input:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
