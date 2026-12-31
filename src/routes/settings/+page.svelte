<script lang="ts">
  /**
   * Settings route — redirects to the overlay panel.
   * Direct URL access (e.g., bookmark) opens the overlay on top of the hub.
   */
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { openOverlay } from '$lib/stores/overlayStore';

  onMount(() => {
    goto('/');
    setTimeout(() => openOverlay('settings'), 50);
  });
</script>

<p style="color: #d8dee9; text-align: center; padding: 2rem;">Loading Settings...</p>
