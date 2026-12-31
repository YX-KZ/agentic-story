<script lang="ts">
  // Story-load error screen (SPLIT-P9b) — carved out of StoryPlayer.
  // Markup + styles byte-identical.

  interface Props {
    error: string;
    onExit?: () => void;
  }

  let { error, onExit }: Props = $props();
</script>

<!-- A dialog: the controller navigator traps to it and lands on Back. -->
<div class="error-screen" role="dialog" aria-modal="true" aria-label="Error">
  <h2>Error</h2>
  <div class="error-scroll">
    <p>{error}</p>
  </div>
  <button class="btn btn-secondary" data-pad-default data-pad-back onclick={onExit}>Back</button>
</div>

<style>
  /* Error state */
  .error-screen {
    display: flex;
    flex-direction: column;
    align-items: center;
    height: 100%;
    color: #fff;
    text-align: center;
    padding: 2rem;
    overflow: hidden;
  }

  .error-screen h2 {
    color: #ff6b6b;
    margin-bottom: 1rem;
    flex-shrink: 0;
  }

  .error-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    width: 100%;
    max-width: 600px;
    margin-bottom: 1rem;
    padding: 0.5rem;
  }

  .error-screen p {
    max-width: 100%;
    word-break: break-word;
  }
</style>
