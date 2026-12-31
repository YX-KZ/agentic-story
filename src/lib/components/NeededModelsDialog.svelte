<script lang="ts">
  /**
   * Asked at Play when image search or memory search is not installed: what
   * is missing, how big it is, and three ways on. Nothing is downloaded until
   * Download is pressed. "Play anyway" always works: the story runs without
   * the missing part.
   */
  import { formatModelSize, formatTotal, type NeededRole } from '$lib/setup/firstRun';

  interface Props {
    needed: NeededRole[];
    onDownload: () => void;
    onPlayAnyway: () => void;
    onCancel: () => void;
  }
  let { needed, onDownload, onPlayAnyway, onCancel }: Props = $props();

  const total = $derived(formatTotal(needed.map((role) => role.bytes)));
  const withoutIt: Record<string, string> = {
    text_embedding: 'Without it, characters only see the most recent lines.',
    clip: 'Without it, stories can\'t pick pictures by description.',
  };
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={onCancel}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="confirm-dialog dialog-wide"
    role="dialog"
    aria-modal="true"
    aria-labelledby="needed-models-title"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
  >
    <h2 id="needed-models-title" class="dialog-title">
      {needed.length === 1 ? `${needed[0].title} is off` : 'Two features are off'}
    </h2>
    <p>
      {needed.length === 1 ? 'Its model is' : 'Their models are'} not downloaded. You can play
      without {needed.length === 1 ? 'it' : 'them'}, or download now from huggingface.co.
    </p>
    <ul class="model-cards">
      {#each needed as role (role.role)}
        <li>
          <div class="model-line">
            <span class="model-line-name">{role.title}</span>
            <span class="model-line-size">{formatModelSize(role.bytes)}</span>
          </div>
          <span class="model-line-note">{role.note} {withoutIt[role.role]}</span>
        </li>
      {/each}
    </ul>
    <div class="confirm-actions">
      <button class="btn btn-go" onclick={onDownload}>Download ({total})</button>
      <button class="btn btn-stop" onclick={onPlayAnyway}>Play anyway</button>
      <button class="btn btn-secondary" data-pad-back onclick={onCancel}>Cancel</button>
    </div>
  </div>
</div>
