<script lang="ts">
  /**
   * TransparencyPane Component
   *
   * A slide-in audit panel that shows all app activity:
   * - Three privacy lights: Network, Disk, External Inference
   * - Log entries (real-time from Rust backend)
   * - Live state (character state + Ink variables)
   *
   * Toggle with Ctrl+D (or Cmd+D on Mac).
   */

  import {
    transparencyLogs,
    trafficLights,
    transparencyPaneVisible,
    toggleTransparencyPane,
    clearLogs,
    resetTrafficLights,
    analysisProgress,
    privacyLightOrder,
    categoryLabel,
    lightLabel,
    entryMatchesLight,
    entryDisplaySeverity,
    type Category,
    type PrivacyLight,
    type Severity,
    type TransparencyLogEntry,
    clipIndexProgress,
  } from '$lib/stores/transparencyStore';
  import {
    currentCharacterState,
    currentInkVariables,
    isStoryActive,
    relationshipSummary,
    characterSlotsSummary,
    statActivity,
    type StatActivity,
  } from '$lib/stores/gameStateStore';
  import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
  import { fileManagerName, isAbsolutePath, nativePath } from '$lib/osPath';

  // A row whose details name a file by full path gets a "File:" line: the
  // path the way the OS writes it (the JSON below doubles every backslash)
  // and a button that shows the file in the file manager.
  const showFileLabel = `Show in ${fileManagerName()}`;

  function entryFilePath(details: Record<string, unknown> | null | undefined): string | null {
    const path = details?.path;
    return typeof path === 'string' && isAbsolutePath(path) ? nativePath(path) : null;
  }

  /** Why the last "Show in …" click did nothing (a file since moved or deleted). */
  let showFileError = $state<{ path: string; text: string } | null>(null);

  async function showFile(path: string) {
    showFileError = null;
    try {
      await revealItemInDir(path);
    } catch (err) {
      showFileError = { path, text: `Could not show it: ${err}` };
    }
  }

  function modelPageUrl(downloadUrl: string): string {
    try {
      const u = new URL(downloadUrl);
      if (u.hostname === 'huggingface.co' || u.hostname === 'cdn-lfs.huggingface.co') {
        const resolveIdx = u.pathname.indexOf('/resolve/');
        if (resolveIdx > 0) {
          return `https://huggingface.co${u.pathname.slice(0, resolveIdx)}`;
        }
      }
      return downloadUrl;
    } catch {
      return downloadUrl;
    }
  }

  // Pane width constant - used for CSS variable
  const PANE_WIDTH = 520;

  // Active tab: 'logs' | 'state'
  let activeTab = $state<'logs' | 'state'>('logs');
  let activeLightFilter = $state<PrivacyLight | null>(null);
  let activeTagFilter = $state<Category | null>(null);
  let showAttentionOnly = $state(false);
  let showFlowOnly = $state(false);
  let searchQuery = $state('');

  /** "Flow" preset: story movement only — knot changes, choices, routing,
   *  run-dry warnings (ink engine events) and HUD action fires/routes. */
  function entryIsFlow(entry: TransparencyLogEntry): boolean {
    return (entry.category === 'ink' && entry.source === 'ink_engine') || entry.category === 'hud';
  }

  const filteredLogs = $derived.by(() => {
    const query = searchQuery.trim().toLowerCase();
    return $transparencyLogs
      .filter((entry) => !activeLightFilter || entryMatchesLight(entry, activeLightFilter))
      .filter((entry) => !activeTagFilter || entry.category === activeTagFilter)
      .filter((entry) => !showAttentionOnly || entryDisplaySeverity(entry) !== 'safe')
      .filter((entry) => !showFlowOnly || entryIsFlow(entry))
      .filter(
        (entry) =>
          !query ||
          entry.message.toLowerCase().includes(query) ||
          entry.source.toLowerCase().includes(query) ||
          entry.category.toLowerCase().includes(query)
      )
      .slice()
      .reverse();
  });

  // Set global CSS variable when pane visibility changes
  // This allows any fixed-position component to respect the pane width.
  // Hide-UI mode deliberately does NOT touch the pane: hiding
  // the transparency surface would read as the app concealing its activity,
  // and the pane/traffic lights are also a mouse-reachable way back out of a
  // hidden UI. Only story chrome hides.
  $effect(() => {
    const width = $transparencyPaneVisible ? PANE_WIDTH : 0;
    document.documentElement.style.setProperty('--transparency-pane-width', `${width}px`);
  });

  // Handle keyboard shortcut (Ctrl+D or Cmd+D)
  function handleKeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'd') {
      e.preventDefault();
      toggleTransparencyPane();
    }
  }

  // Format timestamp for display (show only time portion)
  function formatTime(timestamp: string): string {
    const time = timestamp.split('T')[1];
    return time?.slice(0, 12) || timestamp; // HH:MM:SS.mmm
  }

  // Get CSS class for severity
  function severityClass(severity: Severity): string {
    return `severity-${severity}`;
  }

  // Get tooltip for traffic light
  function trafficLightTooltip(light: PrivacyLight, severity: Severity): string {
    const statusText = severity === 'safe' ? 'Green' : severity === 'info' ? 'Yellow' : 'Red';
    const detail: Record<PrivacyLight, Record<Severity, string>> = {
      network: {
        safe: 'No outbound traffic recorded',
        info: 'Contacted an outside service; it can see your IP address',
        warning: 'Private content or model data was sent outside your device',
      },
      disk: {
        safe: 'Routine file operations within permitted folders',
        info: 'File access outside the intended folders',
        warning: 'File deletion, unauthorized personal-file access, or private file content sent outside',
      },
      external_inference: {
        safe: 'All inference is local',
        info: 'External inference has no yellow state',
        warning: 'Content was sent to a third-party model',
      },
    };
    return `${lightLabel(light)}: ${statusText}. ${detail[light][severity]}`;
  }

  function toggleLightFilter(light: PrivacyLight): void {
    activeTab = 'logs';
    activeLightFilter = activeLightFilter === light ? null : light;
  }

  function toggleTagFilter(category: Category): void {
    activeTab = 'logs';
    activeTagFilter = activeTagFilter === category ? null : category;
  }

  function clearFilters(): void {
    activeLightFilter = null;
    activeTagFilter = null;
    showAttentionOnly = false;
    showFlowOnly = false;
    searchQuery = '';
  }

  function logKey(entry: TransparencyLogEntry, i: number): string {
    return `${entry.timestamp}:${entry.source}:${entry.message}:${i}`;
  }

  // Format relationship value with color hint
  function formatRelValue(value: number): string {
    const sign = value >= 0 ? '+' : '';
    return `${sign}${value}`;
  }

  // Relationship stats render signed with color; everything else plain
  const SIGNED_STATS = new Set(['standing', 'willing']);
  const CORE_STAT_ORDER = ['standing', 'willing', 'familiar'];

  interface StatRow {
    name: string;
    value: number;
    reads: number;
    writes: number;
    readOnly: boolean; // read at least once but never written (not in slot.stats)
  }

  // Merge the slot's real stats with the read/write activity map so read-only
  // stats (read but never written) also appear. Core stats first in fixed
  // order, then custom stats alphabetically.
  function statRows(
    stats: Record<string, number> | undefined,
    activity: Record<string, StatActivity> | undefined
  ): StatRow[] {
    const names = new Set<string>();
    if (stats) for (const k of Object.keys(stats)) names.add(k);
    if (activity) for (const k of Object.keys(activity)) names.add(k);
    const core = CORE_STAT_ORDER.filter((k) => names.has(k));
    const custom = [...names]
      .filter((k) => !CORE_STAT_ORDER.includes(k))
      .sort((a, b) => a.localeCompare(b));
    return [...core, ...custom].map((name) => {
      const a = activity?.[name];
      return {
        name,
        value: stats?.[name] ?? 0,
        reads: a?.reads ?? 0,
        writes: a?.writes ?? 0,
        readOnly: !(stats && name in stats),
      };
    });
  }

  function activityTitle(row: StatRow): string {
    const r = `${row.reads} read${row.reads === 1 ? '' : 's'}`;
    const w = `${row.writes} write${row.writes === 1 ? '' : 's'}`;
    return `${r}, ${w} this session${row.readOnly ? ' — read-only, never written' : ''}`;
  }

  function formatStatLabel(name: string): string {
    const spaced = name.replace(/_/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Traffic light indicators (always visible in corner when not open —
     including hide-UI mode: the transparency surface never hides) -->
{#if !$transparencyPaneVisible}
  <button
    class="traffic-lights-corner"
    onclick={() => toggleTransparencyPane()}
    title="Open the Transparency Pane (Ctrl+D)"
  >
    {#if $analysisProgress.running}
      <div class="corner-progress-bar">
        <div
          class="corner-progress-fill"
          style="width: {$analysisProgress.total > 0 ? ($analysisProgress.current / $analysisProgress.total * 100) : 0}%"
        ></div>
      </div>
    {/if}
    {#each privacyLightOrder as light}
      <span
        class="light-dot {severityClass($trafficLights[light])}"
        title={trafficLightTooltip(light, $trafficLights[light])}
      ></span>
    {/each}
  </button>
{/if}

<!-- Main pane (split view - rendered by layout, this provides the content) -->
{#if $transparencyPaneVisible}
  <!-- data-pad-skip: a host side pane for keyboard/mouse (Ctrl+D), not a
       popup — exempt from the controller contract (a pad toggles it from the
       ≡ menu). -->
  <aside class="transparency-pane" data-pad-skip>
    <!-- Progress bars (thin strips at the very top): CLIP indexing, then VLM describing -->
    {#if $clipIndexProgress.running}
      <div
        class="analysis-progress-bar"
        title="Indexing images: {$clipIndexProgress.current}/{$clipIndexProgress.total} — {$clipIndexProgress.currentFile}"
      >
        <div
          class="analysis-progress-fill"
          style="width: {$clipIndexProgress.total > 0 ? ($clipIndexProgress.current / $clipIndexProgress.total * 100) : 0}%"
        ></div>
      </div>
    {/if}
    {#if $analysisProgress.running}
      <div
        class="analysis-progress-bar"
        title="Describing images: {$analysisProgress.current}/{$analysisProgress.total} — {$analysisProgress.currentFile}"
      >
        <div
          class="analysis-progress-fill"
          style="width: {$analysisProgress.total > 0 ? ($analysisProgress.current / $analysisProgress.total * 100) : 0}%"
        ></div>
      </div>
    {/if}
    <!-- Header -->
    <header class="pane-header">
      <h3>Transparency</h3>
      <div class="header-actions">
        <button
          class="icon-btn"
          onclick={() => { clearLogs(); resetTrafficLights(); }}
          title="Clear logs"
        >
          Clear
        </button>
        <button class="icon-btn close-btn" onclick={() => toggleTransparencyPane()} title="Close (Ctrl+D)">
          &times;
        </button>
      </div>
    </header>

    <!-- Traffic lights bar -->
    <div class="traffic-lights-bar" aria-label="Privacy lights">
      {#each privacyLightOrder as light}
        <button
          type="button"
          class="light-indicator {severityClass($trafficLights[light])}"
          class:active={activeLightFilter === light}
          title={trafficLightTooltip(light, $trafficLights[light])}
          onclick={() => toggleLightFilter(light)}
        >
          <span class="light-dot {severityClass($trafficLights[light])}"></span>
          <span class="light-label">{lightLabel(light)}</span>
        </button>
      {/each}
    </div>

    <!-- Tabs -->
    <div class="tabs">
      <button
        class="tab"
        class:active={activeTab === 'logs'}
        onclick={() => (activeTab = 'logs')}
      >
        Logs ({$transparencyLogs.length})
      </button>
      <button
        class="tab"
        class:active={activeTab === 'state'}
        onclick={() => (activeTab = 'state')}
      >
        State
      </button>
    </div>

    <!-- Tab content -->
    <div class="tab-content">
      {#if activeTab === 'logs'}
        <div class="log-filters">
          <div class="filter-chip-row">
            {#if activeLightFilter}
              <button type="button" class="filter-chip active" onclick={() => (activeLightFilter = null)}>
                Light: {lightLabel(activeLightFilter)}
              </button>
            {/if}
            {#if activeTagFilter}
              <button type="button" class="filter-chip active" onclick={() => (activeTagFilter = null)}>
                Tag: {categoryLabel(activeTagFilter)}
              </button>
            {/if}
            <button
              type="button"
              class="filter-chip"
              class:active={showAttentionOnly}
              onclick={() => (showAttentionOnly = !showAttentionOnly)}
            >
              Yellow + Red
            </button>
            <button
              type="button"
              class="filter-chip"
              class:active={showFlowOnly}
              title="Story movement only: knot changes, choices, routing, HUD actions"
              onclick={() => (showFlowOnly = !showFlowOnly)}
            >
              Flow
            </button>
            {#if activeLightFilter || activeTagFilter || showAttentionOnly || showFlowOnly || searchQuery.trim()}
              <button type="button" class="filter-chip clear-filter" onclick={clearFilters}>Clear</button>
            {/if}
          </div>
          <input
            type="search"
            class="log-search"
            placeholder="Search messages, sources, categories…"
            bind:value={searchQuery}
          />
        </div>

        <!-- Log entries (newest first) -->
        <div class="log-list">
          {#if $transparencyLogs.length === 0}
            <div class="empty-state">No log entries yet</div>
          {:else if filteredLogs.length === 0}
            <div class="empty-state">No entries match the current filters</div>
          {:else}
            {#each filteredLogs as entry, i (logKey(entry, i))}
              <details class="log-entry {severityClass(entryDisplaySeverity(entry))}">
                <summary>
                  <span class="log-time">{formatTime(entry.timestamp)}</span>
                  <button
                    type="button"
                    class="log-cat"
                    class:active={activeTagFilter === entry.category}
                    title="Filter by {categoryLabel(entry.category)}"
                    onclick={(e) => { e.preventDefault(); toggleTagFilter(entry.category); }}
                  >[{categoryLabel(entry.category)}]</button>
                  <span class="log-msg">{entry.message}</span>
                  <span class="row-caret">▸</span>
                </summary>
                <div class="log-details">
                  <div class="detail-row">
                    <span class="detail-label">Source:</span>
                    <span class="detail-value">{entry.source}</span>
                  </div>
                  <div class="detail-row">
                    <span class="detail-label">Diagnostic:</span>
                    <span class="detail-value">{entry.severity}</span>
                  </div>
                  {#if entry.details?.url}
                    {@const page = modelPageUrl(String(entry.details.url))}
                    <div class="detail-row detail-download-row">
                      <span class="detail-label">Download:</span>
                      <div class="detail-links">
                        {#if page !== entry.details.url}
                          <button class="url-link" onclick={() => openUrl(page)}>View model page ↗</button>
                          <button class="url-link url-link-raw" onclick={() => openUrl(String(entry.details?.url))}>Direct file URL ↗</button>
                        {:else}
                          <button class="url-link" onclick={() => openUrl(String(entry.details?.url))}>Open URL ↗</button>
                        {/if}
                      </div>
                    </div>
                  {/if}
                  {#if entryFilePath(entry.details)}
                    {@const filePath = entryFilePath(entry.details)!}
                    <div class="detail-row">
                      <span class="detail-label">File:</span>
                      <div class="detail-links detail-file">
                        <span class="detail-value detail-path">{filePath}</span>
                        <button class="url-link" onclick={() => showFile(filePath)}>{showFileLabel}</button>
                        {#if showFileError?.path === filePath}
                          <span class="detail-value">{showFileError.text}</span>
                        {/if}
                      </div>
                    </div>
                  {/if}
                  {#if entry.details && Object.keys(entry.details).length > 0}
                    <pre class="detail-json">{JSON.stringify(entry.details, null, 2)}</pre>
                  {/if}
                </div>
              </details>
            {/each}
          {/if}
        </div>
      {:else if activeTab === 'state'}
        <!-- Live state display -->
        <div class="state-panel">
          {#if !$isStoryActive}
            <div class="empty-state">No story active</div>
          {:else}
            <!-- Character State (from slots) -->
            <div class="state-section">
              <h4>Character State</h4>
              {#if $characterSlotsSummary && $characterSlotsSummary.length > 0}
                {#each $characterSlotsSummary as slot}
                  <div class="slot-section">
                    <div class="slot-header">{slot.slot} ({slot.character || 'unassigned'})</div>
                    <div class="state-grid">
                      {#each statRows(slot.stats, $statActivity[slot.slot]) as row (row.name)}
                        <div class="state-item" title={activityTitle(row)}>
                          <span class="state-label" class:read-only={row.readOnly}>
                            {formatStatLabel(row.name)}
                          </span>
                          <span class="state-cell">
                            {#if row.reads || row.writes}
                              <span class="activity-badge">R{row.reads} W{row.writes}</span>
                            {/if}
                            {#if row.readOnly}
                              <span class="state-value read-only-value">{row.value}</span>
                            {:else if SIGNED_STATS.has(row.name)}
                              <span class="state-value {row.value >= 0 ? 'positive' : 'negative'}">
                                {formatRelValue(row.value)}
                              </span>
                            {:else}
                              <span class="state-value">{row.value}</span>
                            {/if}
                          </span>
                        </div>
                      {/each}
                    </div>
                  </div>
                {/each}
              {:else if $relationshipSummary}
                <!-- Fallback to legacy character state if no slots -->
                <div class="state-grid">
                  <div class="state-item">
                    <span class="state-label">Standing</span>
                    <span class="state-value {$relationshipSummary.standing >= 0 ? 'positive' : 'negative'}">
                      {formatRelValue($relationshipSummary.standing)}
                    </span>
                  </div>
                  <div class="state-item">
                    <span class="state-label">Willing</span>
                    <span class="state-value {$relationshipSummary.willing >= 0 ? 'positive' : 'negative'}">
                      {formatRelValue($relationshipSummary.willing)}
                    </span>
                  </div>
                  <div class="state-item full-width">
                    <span class="state-label">Interactions</span>
                    <span class="state-value">{$relationshipSummary.interactionCount}</span>
                  </div>
                </div>
              {:else}
                <div class="empty-state">No character state</div>
              {/if}
            </div>

            <!-- Ink Variables -->
            <div class="state-section">
              <h4>Ink Variables</h4>
              {#if Object.keys($currentInkVariables).length > 0}
                <div class="ink-vars">
                  {#each Object.entries($currentInkVariables) as [name, value]}
                    <div class="ink-var">
                      <span class="var-name">{name}</span>
                      <span class="var-value">{JSON.stringify(value)}</span>
                    </div>
                  {/each}
                </div>
              {:else}
                <div class="empty-state">No Ink variables set</div>
              {/if}
            </div>

            <!-- Raw Character State (collapsible) -->
            {#if $currentCharacterState}
              <details class="state-section raw-state">
                <summary><h4>Raw State</h4></summary>
                <pre class="state-json">{JSON.stringify($currentCharacterState, null, 2)}</pre>
              </details>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  </aside>
{/if}

<style>
  /* Analysis progress bar (thin bar at top of pane) */
  .analysis-progress-bar {
    height: 3px;
    background: #3b4252;
    flex-shrink: 0;
    cursor: default;
  }

  .analysis-progress-fill {
    height: 100%;
    background: #ebcb8b;
    transition: width 0.3s ease;
    border-radius: 0 1px 1px 0;
  }

  /* Corner progress bar (above traffic lights when pane is closed) */
  .corner-progress-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    background: rgba(76, 86, 106, 0.5);
    border-radius: 20px 20px 0 0;
    overflow: hidden;
  }

  .corner-progress-fill {
    height: 100%;
    background: #ebcb8b;
    transition: width 0.3s ease;
  }

  /* Traffic lights corner button (visible when pane is closed).
     `display` is driven by --overlay-traffic-display so the overlay system can
     hide the indicator on portrait / cramped screens (phones
     excluded, transparency reached via the menu there instead). */
  .traffic-lights-corner {
    position: fixed;
    bottom: var(--overlay-inset-bottom);
    right: var(--overlay-inset-right);
    z-index: var(--z-traffic-lights);
    display: var(--overlay-traffic-display);
    gap: 4px;
    padding: 8px 12px;
    background: rgba(0, 0, 0, 0.7);
    border: 1px solid #4c566a;
    border-radius: 20px;
    cursor: pointer;
    transition: all 0.2s;
    overflow: hidden;
  }

  .traffic-lights-corner:hover {
    background: rgba(0, 0, 0, 0.85);
    border-color: #5e81ac;
  }

  .light-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #4c566a;
  }

  .light-indicator.severity-safe .light-dot,
  .light-dot.severity-safe {
    background: #a3be8c;
  }

  .light-indicator.severity-info .light-dot,
  .light-dot.severity-info {
    background: #ebcb8b;
  }

  .light-indicator.severity-warning .light-dot,
  .light-dot.severity-warning {
    background: #bf616a;
  }

  /* Main pane - fixed position overlay, always above everything */
  .transparency-pane {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: var(--z-pane);
    width: var(--transparency-pane-width, 520px);
    display: flex;
    flex-direction: column;
    background: rgba(46, 52, 64, 0.98);
    border-left: 1px solid #4c566a;
    font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace;
    font-size: 12px;
    color: #d8dee9;
    box-shadow: -4px 0 20px rgba(0, 0, 0, 0.3);
  }

  /* Header */
  .pane-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 16px;
    background: #3b4252;
    border-bottom: 1px solid #4c566a;
  }

  .pane-header h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: #88c0d0;
  }

  .header-actions {
    display: flex;
    gap: 8px;
  }

  .icon-btn {
    background: transparent;
    border: 1px solid #4c566a;
    color: #d8dee9;
    padding: 4px 10px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 11px;
    transition: all 0.15s;
  }

  .icon-btn:hover {
    background: #434c5e;
    border-color: #5e81ac;
  }

  .close-btn {
    font-size: 18px;
    padding: 2px 8px;
    line-height: 1;
  }

  /* Traffic lights bar */
  .traffic-lights-bar {
    display: flex;
    gap: 8px;
    padding: 10px 16px;
    background: #3b4252;
    border-bottom: 1px solid #4c566a;
  }

  .light-indicator {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 6px 8px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 4px;
    color: inherit;
    cursor: pointer;
    font: inherit;
    transition: background 0.15s, border-color 0.15s;
  }

  .light-indicator:hover,
  .light-indicator.active {
    background: #434c5e;
    border-color: #5e81ac;
  }

  .light-indicator .light-dot {
    width: 8px;
    height: 8px;
  }

  .light-label {
    font-size: 10px;
    color: #8a919e;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    white-space: nowrap;
  }

  /* Tabs */
  .tabs {
    display: flex;
    border-bottom: 1px solid #4c566a;
  }

  .tab {
    flex: 1;
    padding: 10px 16px;
    background: transparent;
    border: none;
    color: #8a919e;
    cursor: pointer;
    font-size: 12px;
    transition: all 0.15s;
  }

  .tab:hover {
    background: #3b4252;
    color: #d8dee9;
  }

  .tab.active {
    background: #434c5e;
    color: #88c0d0;
    border-bottom: 2px solid #88c0d0;
  }

  /* Tab content */
  .tab-content {
    flex: 1;
    overflow-y: auto;
  }

  .log-filters {
    padding: 8px 8px 0;
  }

  .filter-chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .filter-chip {
    border: 1px solid #4c566a;
    border-radius: 4px;
    background: #2e3440;
    color: #8a919e;
    cursor: pointer;
    font: inherit;
    font-size: 10px;
    padding: 4px 8px;
    transition: background 0.15s, border-color 0.15s, color 0.15s;
  }

  .filter-chip:hover,
  .filter-chip.active {
    background: #434c5e;
    border-color: #5e81ac;
    color: #d8dee9;
  }

  .clear-filter {
    color: #d8dee9;
  }

  .log-search {
    display: block;
    width: 100%;
    margin-top: 6px;
    padding: 4px 8px;
    border: 1px solid #4c566a;
    border-radius: 4px;
    background: #2e3440;
    color: #d8dee9;
    font: inherit;
    font-size: 11px;
  }

  .log-search::placeholder {
    color: #6a727d;
  }

  .log-search:focus {
    outline: none;
    border-color: #5e81ac;
  }

  /* Log list */
  .log-list {
    padding: 8px;
  }

  .empty-state {
    padding: 24px;
    text-align: center;
    color: #6a727d;
    font-style: italic;
  }

  .log-entry {
    margin-bottom: 4px;
    background: #3b4252;
    border-radius: 4px;
    overflow: hidden;
  }

  .log-entry summary {
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: nowrap;
    list-style: none;
    user-select: text;
    -webkit-user-select: text;
  }

  .log-entry summary::-webkit-details-marker {
    display: none;
  }

  .log-entry.severity-warning summary {
    border-left: 3px solid #bf616a;
  }

  .log-entry.severity-info summary {
    border-left: 3px solid #ebcb8b;
  }

  .log-entry.severity-safe summary {
    border-left: 3px solid #a3be8c;
  }

  .log-time {
    color: #6a727d;
    font-size: 10px;
    flex-shrink: 0;
  }

  .log-cat {
    padding: 0;
    background: transparent;
    border: 0;
    color: #5e81ac;
    cursor: pointer;
    font: inherit;
    font-size: 10px;
    flex-shrink: 0;
  }

  .log-cat:hover,
  .log-cat.active {
    color: #88c0d0;
    text-decoration: underline;
  }

  .log-msg {
    min-width: 0;
    flex: 1;
    color: #d8dee9;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    word-break: break-word;
    user-select: text;
    -webkit-user-select: text;
  }

  .log-entry[open] .log-msg {
    white-space: pre-wrap;
  }

  .row-caret {
    color: #6a727d;
    flex-shrink: 0;
    font-size: 10px;
    transition: transform 0.15s;
  }

  .log-entry[open] .row-caret {
    transform: rotate(90deg);
  }

  .log-details {
    padding: 10px;
    background: #2e3440;
    border-top: 1px solid #434c5e;
  }

  .detail-row {
    display: flex;
    gap: 8px;
    margin-bottom: 6px;
  }

  .detail-label {
    color: #8a919e;
    flex-shrink: 0;
  }

  .detail-value {
    color: #d8dee9;
  }

  .detail-json {
    margin: 8px 0 0;
    padding: 8px;
    background: #3b4252;
    border-radius: 4px;
    font-size: 11px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .detail-file { align-items: center; }
  .detail-path { overflow-wrap: anywhere; user-select: text; }
  .detail-download-row { align-items: center; }
  .detail-links { display: flex; gap: 8px; flex-wrap: wrap; }
  .url-link {
    background: none; border: 1px solid #5e81ac; color: #88c0d0;
    padding: 2px 8px; border-radius: 4px; cursor: pointer; font-size: 11px;
    text-decoration: none;
  }
  .url-link:hover { background: rgba(94, 129, 172, 0.2); color: #eceff4; }
  .url-link-raw { border-color: #4c566a; color: #8a919e; font-size: 10px; }
  .url-link-raw:hover { background: rgba(76, 86, 106, 0.3); color: #d8dee9; }

  /* State panel */
  .state-panel {
    padding: 12px;
  }

  .state-section {
    margin-bottom: 16px;
  }

  .state-section h4 {
    margin: 0 0 10px;
    font-size: 12px;
    font-weight: 600;
    color: #88c0d0;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .state-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
  }

  .state-item {
    display: flex;
    justify-content: space-between;
    padding: 8px 10px;
    background: #3b4252;
    border-radius: 4px;
  }

  .state-item.full-width {
    grid-column: 1 / -1;
  }

  .slot-section {
    margin-bottom: 12px;
    padding-bottom: 12px;
    border-bottom: 1px solid #434c5e;
  }

  .slot-section:last-child {
    margin-bottom: 0;
    padding-bottom: 0;
    border-bottom: none;
  }

  .slot-header {
    font-size: 11px;
    font-weight: 600;
    color: #b48ead;
    margin-bottom: 8px;
    text-transform: capitalize;
  }

  .state-label {
    color: #8a919e;
  }

  .state-label.read-only {
    font-style: italic;
    opacity: 0.7;
  }

  .state-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  /* Cumulative read/write touch count for the session (hover for detail) */
  .activity-badge {
    font-size: 9px;
    font-weight: 600;
    color: #7a8494;
    background: #2e3440;
    border-radius: 3px;
    padding: 1px 4px;
    letter-spacing: 0.3px;
    white-space: nowrap;
  }

  .state-value {
    font-weight: 600;
    color: #d8dee9;
  }

  .state-value.read-only-value {
    color: #6c7486;
  }

  .state-value.positive {
    color: #a3be8c;
  }

  .state-value.negative {
    color: #bf616a;
  }

  /* Ink variables */
  .ink-vars {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .ink-var {
    display: flex;
    justify-content: space-between;
    padding: 6px 10px;
    background: #3b4252;
    border-radius: 4px;
  }

  .var-name {
    color: #b48ead;
    font-weight: 500;
  }

  .var-value {
    color: #d8dee9;
  }

  /* Raw state */
  .raw-state summary {
    cursor: pointer;
  }

  .raw-state summary h4 {
    display: inline;
  }

  .state-json {
    margin: 8px 0 0;
    padding: 10px;
    background: #3b4252;
    border-radius: 4px;
    font-size: 10px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 300px;
    overflow-y: auto;
  }

  /* Scrollbar styling */
  .tab-content::-webkit-scrollbar,
  .log-list::-webkit-scrollbar,
  .state-json::-webkit-scrollbar {
    width: 8px;
  }

  .tab-content::-webkit-scrollbar-track,
  .log-list::-webkit-scrollbar-track,
  .state-json::-webkit-scrollbar-track {
    background: #2e3440;
  }

  .tab-content::-webkit-scrollbar-thumb,
  .log-list::-webkit-scrollbar-thumb,
  .state-json::-webkit-scrollbar-thumb {
    background: #4c566a;
    border-radius: 4px;
  }

  .tab-content::-webkit-scrollbar-thumb:hover,
  .log-list::-webkit-scrollbar-thumb:hover,
  .state-json::-webkit-scrollbar-thumb:hover {
    background: #5e81ac;
  }
</style>
