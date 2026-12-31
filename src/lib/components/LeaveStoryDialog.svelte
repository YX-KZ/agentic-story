<script lang="ts">
  /** "Leave Story?": asked before anything that ends the running session. */
  interface Props {
    message: string;
    onStay: () => void;
    onLeave: () => void;
  }
  let { message, onStay, onLeave }: Props = $props();
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="confirm-overlay" role="presentation" onclick={onStay}>
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="leave-story-title" tabindex="-1" onclick={(e) => e.stopPropagation()}>
    <h2 id="leave-story-title" class="dialog-title">Leave Story?</h2>
    <p>{message}</p>
    <div class="confirm-actions">
      <button class="btn btn-primary" data-pad-back onclick={onStay}>Stay in Story</button>
      <button class="btn btn-danger" onclick={onLeave}>Leave Story</button>
    </div>
  </div>
</div>
