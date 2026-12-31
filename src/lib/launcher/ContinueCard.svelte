<script lang="ts">
  // "Continue last game" hero card (character library phase 4). Pure
  // props/callbacks — the page resolves titles, cast names, and times.
  let {
    title,
    castLabel,
    timeLabel,
    checkpointLabel = null,
    onContinue,
  }: {
    title: string;
    castLabel: string;
    timeLabel: string;
    checkpointLabel?: string | null;
    onContinue: () => void;
  } = $props();
</script>

<button class="continue-card" onclick={onContinue} data-testid="continue-card">
  <div class="continue-glyph" aria-hidden="true">▶</div>
  <div class="continue-body">
    <span class="continue-kicker">Continue</span>
    <span class="continue-title">{title}</span>
    <span class="continue-meta">
      {#if castLabel}{castLabel} · {/if}{#if checkpointLabel}📍 {checkpointLabel} · {/if}{timeLabel}
    </span>
  </div>
</button>

<style>
  .continue-card {
    align-items: center;
    background: linear-gradient(135deg, #434c5e, #3b4252);
    border: 1px solid #4c566a;
    border-radius: 12px;
    color: inherit;
    cursor: pointer;
    display: flex;
    gap: 1rem;
    margin-bottom: 1.5rem;
    padding: 1.1rem 1.4rem;
    text-align: left;
    transition: border-color 0.15s ease, transform 0.1s ease;
    width: 100%;
  }

  .continue-card:hover {
    border-color: #88c0d0;
    transform: translateY(-1px);
  }

  .continue-glyph {
    align-items: center;
    background: #88c0d0;
    border-radius: 50%;
    color: #2e3440;
    display: flex;
    flex-shrink: 0;
    font-size: 1.1rem;
    height: 2.6rem;
    justify-content: center;
    padding-left: 0.2rem;
    width: 2.6rem;
  }

  .continue-body {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }

  .continue-kicker {
    color: #88c0d0;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .continue-title {
    font-size: 1.15rem;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .continue-meta {
    color: #d8dee9;
    font-size: 0.85rem;
    opacity: 0.8;
  }
</style>
