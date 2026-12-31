<script lang="ts">
  import { onDestroy } from 'svelte';
  import ModelManagerPanel from './ModelManagerPanel.svelte';
  import { downloadQueue } from '$lib/stores/downloadStore';

  let { visible, onClose }: { visible: boolean; onClose: () => void } = $props();
  let opened = $state(false);

  $effect(() => {
    if (visible) opened = true;
  });

  // The panel runs the download queue. Work queued from elsewhere (the
  // first-launch setup, the "needed models" question) must start without
  // the player opening this screen, so waiting work mounts the panel too.
  const unsubQueue = downloadQueue.subscribe((entries) => {
    if (entries.some((entry) => entry.state === 'pending')) opened = true;
  });
  onDestroy(unsubQueue);
</script>

<!-- Mount on first open or first queued download; hiding must not stop
     progress listeners or the queue. -->
{#if visible || opened}
  <!-- A dialog while shown: the controller navigator traps to it (B presses
       Close via data-pad-back). Hidden, it is not a modal. -->
  <div
    class="overlay-panel"
    hidden={!visible}
    role="dialog"
    aria-modal="true"
    aria-label="Model Manager"
  >
    <ModelManagerPanel {onClose} {visible} />
  </div>
{/if}
