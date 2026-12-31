<script lang="ts">
  /** Settings → You: who the player is, and the pace they want. */
  import type { Settings } from '$lib/bridge';
  import {
    TIMER_PRESETS,
    defaultTimerRanges,
    invalidTimerPresets,
    type PresetKey,
  } from './timerRanges';

  interface Props { settings: Settings; }
  let { settings = $bindable() }: Props = $props();

  const invalidPresets = $derived(invalidTimerPresets(settings.timer.ranges));

  function setTimerRangeSeconds(key: PresetKey, end: 'min' | 'max', raw: string) {
    settings.timer.ranges ??= defaultTimerRanges();
    const sec = parseFloat(raw);
    // NaN is kept so the row shows as invalid (and Save stays off) until fixed.
    settings.timer.ranges[key][end] = sec;
  }

  function resetTimerRanges() {
    settings.timer.ranges = defaultTimerRanges();
  }

  const TIMER_POSITIONS: { value: string; label: string }[] = [
    { value: '', label: 'Story default' },
    { value: 'top', label: 'Top (center)' },
    { value: 'bottom', label: 'Bottom (center)' },
    { value: 'top_left', label: 'Top left' },
    { value: 'top_right', label: 'Top right' },
    { value: 'bottom_left', label: 'Bottom left' },
    { value: 'bottom_right', label: 'Bottom right' },
  ];

  function setTimerPosition(value: string) {
    settings.timer.appearance ??= {};
    settings.timer.appearance.position = value || undefined;
  }

  function setTimerOpacity(raw: string) {
    settings.timer.appearance ??= {};
    const n = parseFloat(raw);
    settings.timer.appearance.opacity = isNaN(n) ? undefined : Math.min(1, Math.max(0.1, n));
  }

  function setTimerHighContrast(on: boolean) {
    settings.timer.appearance ??= {};
    settings.timer.appearance.high_contrast = on;
  }

  // Empty string clears the field to null (anonymous default). Persona is
  // soft-capped in the input — it rides every dialogue generation.
  function setPlayerField(key: 'name' | 'pronouns' | 'persona', raw: string) {
    const trimmed = raw.trim();
    settings.player = { ...settings.player, [key]: trimmed || null };
  }
</script>

<!-- Your Stable Identity -->
<section class="card">
  <h2>Your Stable Identity</h2>
  <p class="panel-hint section-hint">
    Characters know you by this in every story. Leave it blank and they'll
    ask your name, then go by what you tell them.
  </p>
  <div class="field">
    <label for="player-name">Name</label>
    <input
      id="player-name"
      type="text"
      maxlength="60"
      placeholder="Anonymous — characters will ask"
      value={settings.player.name ?? ''}
      oninput={(e) => setPlayerField('name', e.currentTarget.value)}
    />
  </div>
  <div class="field">
    <label for="player-pronouns">Pronouns</label>
    <input
      id="player-pronouns"
      type="text"
      maxlength="30"
      placeholder="they/them"
      value={settings.player.pronouns ?? ''}
      oninput={(e) => setPlayerField('pronouns', e.currentTarget.value)}
    />
  </div>
  <div class="field">
    <label for="player-persona">About you (one line)</label>
    <input
      id="player-persona"
      type="text"
      maxlength="120"
      placeholder="e.g. a retired detective with bad knees"
      value={settings.player.persona ?? ''}
      oninput={(e) => setPlayerField('persona', e.currentTarget.value)}
    />
  </div>
</section>

<!-- Timers -->
<section class="card">
  <h2>Timers</h2>
  <p class="panel-hint section-hint">
    Stories that use these names (e.g. <code># timer: short</code>) let you
    set their pace. A timer picks a time in your range each time it starts —
    set both numbers the same for a fixed time. In seconds; decimals like
    2.3 are fine.
  </p>
  {#if settings.timer.ranges}
    {#each TIMER_PRESETS as preset}
      {@const bad = invalidPresets.includes(preset.key)}
      <div class="timer-range-row" class:invalid={bad}>
        <span class="timer-range-label" id="timer-{preset.key}-label">
          {preset.label} <span class="timer-range-hint">{preset.hint}</span>
        </span>
        <span class="timer-range-inputs" role="group" aria-labelledby="timer-{preset.key}-label">
          <input
            type="number"
            min="0"
            step="0.1"
            aria-label="{preset.label} minimum seconds"
            value={settings.timer.ranges[preset.key].min}
            oninput={(e) => setTimerRangeSeconds(preset.key, 'min', e.currentTarget.value)}
          />
          <span aria-hidden="true">–</span>
          <input
            type="number"
            min="0"
            step="0.1"
            aria-label="{preset.label} maximum seconds"
            value={settings.timer.ranges[preset.key].max}
            oninput={(e) => setTimerRangeSeconds(preset.key, 'max', e.currentTarget.value)}
          />
          <span class="timer-range-unit">s</span>
        </span>
      </div>
      {#if bad}
        <p class="timer-range-error">Enter two numbers of 0 or more, with the second at least the first.</p>
      {/if}
    {/each}
    <div class="field">
      <button class="btn btn-secondary" onclick={resetTimerRanges}>Reset to defaults</button>
    </div>
  {/if}
  <div class="field checkbox-field">
    <input id="timer-pause-blur" type="checkbox" bind:checked={settings.timer.pause_on_blur} />
    <label for="timer-pause-blur">Pause timers when the window loses focus</label>
  </div>
</section>

<!-- Timer Appearance -->
<section class="card">
  <h2>Timer Appearance</h2>
  <p class="panel-hint section-hint">
    These override what a story asks for, so timers stay readable and clear of your media.
    Leave Position on "Story default" and Opacity blank to let each story decide.
  </p>
  <div class="field">
    <label for="timer-position">Position</label>
    <select
      id="timer-position"
      value={settings.timer.appearance?.position ?? ''}
      onchange={(e) => setTimerPosition(e.currentTarget.value)}
    >
      {#each TIMER_POSITIONS as p}
        <option value={p.value}>{p.label}</option>
      {/each}
    </select>
  </div>
  <div class="field">
    <label for="timer-opacity">Opacity (0.1–1, blank = story default)</label>
    <input
      id="timer-opacity"
      type="number"
      min="0.1"
      max="1"
      step="0.05"
      value={settings.timer.appearance?.opacity ?? ''}
      oninput={(e) => setTimerOpacity(e.currentTarget.value)}
    />
  </div>
  <div class="field checkbox-field">
    <input
      id="timer-contrast"
      type="checkbox"
      checked={settings.timer.appearance?.high_contrast ?? false}
      onchange={(e) => setTimerHighContrast(e.currentTarget.checked)}
    />
    <label for="timer-contrast">High-contrast timer (stronger dark backing for legibility)</label>
  </div>
</section>

<style>
  .timer-range-row {
    display: flex; align-items: center; justify-content: space-between;
    gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.6rem;
  }
  .timer-range-label { color: #d8dee9; font-size: 0.85rem; }
  .timer-range-hint { opacity: 0.6; margin-left: 0.35rem; font-size: 0.8rem; }
  .timer-range-inputs { display: flex; align-items: center; gap: 0.4rem; color: #d8dee9; }
  .timer-range-inputs input[type="number"] { width: 80px; }
  .timer-range-row.invalid .timer-range-inputs input { border-color: #bf616a; }
  .timer-range-unit { opacity: 0.7; font-size: 0.85rem; }
  .timer-range-error { color: var(--ui-danger-text); font-size: 0.85rem; margin: -0.3rem 0 0.6rem; }
</style>
