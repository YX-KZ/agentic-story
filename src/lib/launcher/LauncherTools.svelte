<script lang="ts">
  // The tools below the launcher's story list: Model Manager for everyone,
  // Authoring Tools for people making stories and characters (they ship), and
  // System Info for development builds only. Pure props/callbacks.
  let {
    isDev,
    storyCount,
    characterCount,
    modelCount,
    onModelManager,
    onMediaTester,
    onVlmCompare,
    onAuthoringGuide,
    guideError = null,
  }: {
    isDev: boolean;
    storyCount: number;
    characterCount: number;
    modelCount: number;
    onModelManager: () => void;
    onMediaTester: () => void;
    onVlmCompare: () => void;
    onAuthoringGuide: () => void;
    guideError?: string | null;
  } = $props();
</script>

<section class="tools-section">
  <button class="btn btn-secondary" onclick={onModelManager}>Model Manager</button>
</section>

<details class="tools-card" data-testid="authoring-tools">
  <summary>Authoring Tools</summary>
  <p class="tools-hint">
    For story and character authors. Authoring Guide opens in your browser and shows how to
    make your first character and story. Media Search Tester shows which image the app would
    pick for a description. VLM Comparison shows how different image analysis models describe
    the same pictures.
  </p>
  <div class="tools-section">
    <button class="btn btn-secondary" onclick={onAuthoringGuide}>Authoring Guide ↗</button>
    <button class="btn btn-secondary" onclick={onMediaTester}>Media Search Tester</button>
    <button class="btn btn-secondary" onclick={onVlmCompare}>VLM Comparison</button>
  </div>
  {#if guideError}
    <p class="tools-hint" role="alert">{guideError}</p>
  {/if}
</details>

{#if isDev}
  <details class="tools-card" data-testid="system-info">
    <summary>System Info (development build)</summary>
    <div class="info-grid">
      <div class="info-item">
        <span class="label">Stories:</span>
        <span class="value">{storyCount}</span>
      </div>
      <div class="info-item">
        <span class="label">Characters:</span>
        <span class="value">{characterCount}</span>
      </div>
      <div class="info-item">
        <span class="label">Models:</span>
        <span class="value">{modelCount}</span>
      </div>
    </div>
  </details>
{/if}

<style>
  .tools-section {
    text-align: center;
    padding: 0.5rem 0 1rem;
  }

  .tools-card {
    background: #3b4252;
    border-radius: 12px;
    padding: 1.5rem;
    margin-bottom: 1.5rem;
  }

  .tools-card .tools-section {
    padding-bottom: 0;
  }

  .tools-card summary {
    cursor: pointer;
    color: #d8dee9;
    font-size: 0.9rem;
  }

  .tools-hint {
    color: #d8dee9;
    opacity: 0.7;
    font-size: 0.9rem;
    margin: 0.75rem 0 0.5rem;
  }

  .info-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 1rem;
    margin-top: 1rem;
  }

  .info-item {
    display: flex;
    flex-direction: column;
  }

  .info-item .label {
    font-size: 0.8rem;
    color: #d8dee9;
    opacity: 0.7;
  }

  .info-item .value {
    font-size: 1.1rem;
    font-weight: 500;
  }
</style>
