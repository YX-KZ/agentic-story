<script lang="ts">
  /** Settings → Input: how the player answers. */
  import type { Settings, SpeechCapability } from '$lib/bridge';
  import { LOW_MEMORY_MB } from '$lib/dictation';
  import { CONTROLLER_CONTROLS, keyboardControls, type ControlRow } from '$lib/input/controlsReference';

  interface Props {
    settings: Settings;
    /** On-device dictation; null until the probe answers. */
    speechCapability: SpeechCapability | null;
  }
  let { settings = $bindable(), speechCapability }: Props = $props();

  const lowMemoryWarning = $derived(
    speechCapability !== null &&
      speechCapability.totalMemoryMb > 0 &&
      speechCapability.totalMemoryMb < LOW_MEMORY_MB
  );

  const isMac = /Mac/.test(navigator.userAgent);
  const canTalk = $derived(speechCapability?.available ?? false);
  const usable = (rows: ControlRow[]) => rows.filter((row) => canTalk || !row.needsSpeech);

  // Blank clears the override so the responsive default wins again; the
  // clamps mirror the Rust doc ranges and uiSettings.ts.
  function setWheelField(key: 'scale' | 'label_scale' | 'scrim_alpha', raw: string) {
    const bounds = { scale: [0.5, 2], label_scale: [0.7, 1.6], scrim_alpha: [0, 0.8] }[key];
    const n = parseFloat(raw);
    settings.ui.wheel = {
      ...settings.ui.wheel,
      [key]: isNaN(n) ? null : Math.min(bounds[1], Math.max(bounds[0], n)),
    };
  }
</script>

{#snippet controlsTable(label: string, rows: ControlRow[])}
  <table class="controls" aria-label={label}>
    <tbody>
      {#each usable(rows) as row}
        <tr>
          <th scope="row">
            {#each row.keys as key, i}{#if i > 0}{' or '}{/if}<kbd>{key}</kbd>{/each}
          </th>
          <td>{row.does}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/snippet}

<!-- Input -->
<section class="card">
  <h2>Input</h2>
  <div class="field">
    <label for="input-method">Dialogue Input</label>
    <select id="input-method" bind:value={settings.ui.input_method}>
      <option value="text">Text</option>
      <option value="wheel">Word Wheel</option>
    </select>
  </div>
  <p class="panel-hint section-hint">
    Word Wheel adds a radial menu of response options (mouse, keys 1–8,
    touch long-press, or controller stick) next to the text box. Free-text
    typing always stays available.
  </p>

  <!-- Voice input is a separate axis from Dialogue Input on purpose: it's
       additive to the text box (the transcript lands there so you can read
       it), not an alternative to it. -->
  <div class="field">
    <label for="voice-input">Voice Input</label>
    <input
      id="voice-input"
      type="checkbox"
      bind:checked={settings.ui.voice_input}
      disabled={speechCapability !== null && !speechCapability.available}
    />
  </div>
  <div class="field">
    <label for="voice-auto-send">Send When I Let Go</label>
    <input
      id="voice-auto-send"
      type="checkbox"
      bind:checked={settings.ui.voice_auto_send}
      disabled={!settings.ui.voice_input}
    />
  </div>
  {#if speechCapability === null}
    <p class="panel-hint section-hint">Checking for on-device speech support…</p>
  {:else if speechCapability.available}
    <p class="panel-hint section-hint">
      Hold <kbd>Right Option</kbd>, the 🎤 button, or <kbd>L2</kbd> on a
      controller to speak — your words appear in the text box as you talk.
      {#if settings.ui.voice_auto_send}
        Let go to send.
      {:else}
        Let go, fix anything it misheard, then press Send.
      {/if}
      Speech is transcribed
      <strong>on this Mac</strong> by Apple's built-in engine
      ({speechCapability.locale}) — the audio is never saved and never
      leaves your computer. Turning this on asks for microphone permission
      once; the microphone only opens while you're holding the button.
      {#if lowMemoryWarning}
        <br /><br />
        <strong>Note:</strong> this Mac has
        {Math.round(speechCapability.totalMemoryMb / 1024)} GB of memory.
        Dictation needs about 1 GB while you speak, so it may compete with
        a large story model.
      {/if}
    </p>
  {:else}
    <p class="panel-hint section-hint">
      Not available on this machine{speechCapability.reason
        ? `: ${speechCapability.reason}`
        : "."}
    </p>
  {/if}
</section>

<!-- Word Wheel appearance -->
<section class="card">
  <h2>Word Wheel</h2>
  <p class="panel-hint section-hint">
    The wheel already sizes itself to your screen and input device — full width on a
    phone, up to half the screen on a TV. Use these only if it still reads too small or
    too large from where you sit. Leave blank for the automatic size.
  </p>
  <div class="field">
    <label for="wheel-scale">Size (0.5–2, blank = automatic)</label>
    <input
      id="wheel-scale"
      type="number"
      min="0.5"
      max="2"
      step="0.05"
      value={settings.ui.wheel?.scale ?? ''}
      oninput={(e) => setWheelField('scale', e.currentTarget.value)}
    />
  </div>
  <div class="field">
    <label for="wheel-label-scale">Center text size (0.7–1.6, blank = automatic)</label>
    <input
      id="wheel-label-scale"
      type="number"
      min="0.7"
      max="1.6"
      step="0.05"
      value={settings.ui.wheel?.label_scale ?? ''}
      oninput={(e) => setWheelField('label_scale', e.currentTarget.value)}
    />
  </div>
  <div class="field">
    <label for="wheel-scrim">Background dimming (0–0.8, blank = default)</label>
    <input
      id="wheel-scrim"
      type="number"
      min="0"
      max="0.8"
      step="0.05"
      value={settings.ui.wheel?.scrim_alpha ?? ''}
      oninput={(e) => setWheelField('scrim_alpha', e.currentTarget.value)}
    />
  </div>
</section>

<!-- Keyboard and Controller: what the keys do; they can't be changed. -->
<section class="card">
  <h2>Keyboard</h2>
  {@render controlsTable('Keyboard controls', keyboardControls(isMac))}
</section>

<section class="card">
  <h2>Controller</h2>
  <p class="panel-hint section-hint">Xbox names first, then PlayStation where they differ.</p>
  {@render controlsTable('Controller controls', CONTROLLER_CONTROLS)}
</section>

<style>
  .controls { width: 100%; border-collapse: collapse; font-size: 0.85rem; color: var(--ui-text-soft); }
  .controls tr + tr { border-top: 1px solid var(--ui-raised); }
  .controls th { width: 40%; padding: 0.45rem 1rem 0.45rem 0; text-align: left; font-weight: 400; }
  .controls td { padding: 0.45rem 0; }
  .controls kbd {
    display: inline-block;
    padding: 0.05rem 0.4rem;
    background: var(--ui-raised);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    font-family: inherit;
    color: var(--ui-text);
  }
</style>
