<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import {
    pendingInput,
    submitDialogueInput,
    cancelDialogueInput,
    type DialogueInputRequest,
  } from "$lib/stores/dialogueStore";
  import DictationButton from "./DictationButton.svelte";
  import { dictationState, pushDictationSink } from "$lib/dictation";

  /** A push-to-talk hold is live: the transcript is streaming into the box. */
  const dictating = $derived($dictationState === "listening" || $dictationState === "finalizing");

  // Local state
  let inputValue = $state("");
  let inputElement = $state<HTMLInputElement | null>(null);
  let request = $state<DialogueInputRequest | null>(null);

  // Subscribe to pendingInput store
  const unsubscribe = pendingInput.subscribe((value) => {
    request = value;
    if (value) {
      inputValue = "";
      // Focus input when request arrives
      setTimeout(() => inputElement?.focus(), 50);
    }
  });

  onDestroy(() => {
    unsubscribe();
  });

  /**
   * Submit the current input value
   */
  function handleSubmit() {
    const trimmed = inputValue.trim();
    // Allow empty if user really wants to (some prompts may allow it)
    // But most cases want non-empty
    submitDialogueInput(trimmed);
    inputValue = "";
  }

  /**
   * Handle keyboard events
   */
  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (inputValue.trim()) {
        handleSubmit();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelDialogueInput();
    }
  }

  // Derived: should show this component?
  let isVisible = $derived(request !== null);

  // While this prompt is up it owns dictation — it's the input the player can
  // actually see. The sink stack hands control back to the conversation input
  // when the prompt closes.
  $effect(() => {
    if (!isVisible) return;
    return pushDictationSink({
      getText: () => inputValue,
      setText: (text) => {
        inputValue = text;
      },
      canSubmit: () => true,
      submit: (text) => {
        submitDialogueInput(text);
        inputValue = "";
      },
    });
  });
</script>

{#if isVisible && request}
  <div class="dialogue-text-input" data-glass role="dialog" aria-label="Text input">
    {#if request.prompt}
      <div class="prompt">{request.prompt}</div>
    {/if}
    <div class="input-row">
      <input
        type="text"
        data-pad-skip
        bind:value={inputValue}
        bind:this={inputElement}
        onkeydown={handleKeydown}
        readonly={dictating}
        placeholder={dictating ? "Listening…" : "Type your response..."}
        class="text-field"
        class:dictating
        aria-label={request.prompt || "Enter your response"}
      />
      <DictationButton />
      <button
        class="submit-button"
        onclick={handleSubmit}
        disabled={!inputValue.trim()}
      >
        Submit
      </button>
    </div>
    <div class="hint">Press Enter to submit, Escape to cancel</div>
  </div>
{/if}

<style>
  .dialogue-text-input {
    background: rgba(0, 0, 0, 0.9);
    border: 1px solid #4c566a;
    border-radius: 8px;
    padding: 1rem;
    max-width: 600px;
    margin: 0 auto;
    width: 100%;
    backdrop-filter: blur(10px);
  }

  .prompt {
    color: #88c0d0;
    font-size: 1rem;
    margin-bottom: 0.75rem;
    font-weight: 500;
  }

  .input-row {
    display: flex;
    gap: 0.5rem;
  }

  .text-field {
    flex: 1;
    background: rgba(46, 52, 64, 0.8);
    border: 1px solid #4c566a;
    color: #eceff4;
    padding: 0.875rem 1rem;
    border-radius: 6px;
    font-size: 1rem;
    font-family: inherit;
  }

  .text-field::placeholder {
    color: #4c566a;
  }

  .text-field:focus {
    outline: none;
    border-color: #88c0d0;
    box-shadow: 0 0 0 2px rgba(136, 192, 208, 0.2);
  }

  /* Live dictation streaming into the field — provisional until it lands. */
  .text-field.dictating {
    color: #88c0d0;
    font-style: italic;
    border-color: #88c0d0;
  }

  .submit-button {
    background: #5e81ac;
    border: none;
    color: #eceff4;
    padding: 0.875rem 1.5rem;
    border-radius: 6px;
    font-size: 1rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.2s;
  }

  .submit-button:hover:not(:disabled) {
    background: #81a1c1;
  }

  .submit-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .submit-button:focus {
    outline: 2px solid #88c0d0;
    outline-offset: 2px;
  }

  .hint {
    color: #4c566a;
    font-size: 0.75rem;
    margin-top: 0.5rem;
    text-align: right;
  }
</style>
