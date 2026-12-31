<script lang="ts">
  /**
   * Renders dialogue/prose with declared text styles (see textMarkup.ts).
   * Tokenizes `text` against the resolved `styles` map and emits one inline
   * <span> per run with inline color/size/font + emphasis. NO {@html} — every
   * value is constructed, never injected, so there is no XSS surface (color is
   * pre-validated to hex by resolveStyleMap; size/font come from fixed maps).
   *
   * A `float` span (e.g. the whisper voice) is split into per-letter spans, each
   * bobbing on its OWN randomized sine — independent amplitude, period and phase
   * — so the letters drift organically instead of marching in lock-step. The
   * randomness is seeded by letter position, so it's stable while text streams.
   *
   * Used at both StoryPlayer render points (live stream + transcript). The
   * tokenizer renders incomplete markup literally, so mid-stream partials are
   * safe.
   */
  import {
    tokenize,
    foldStyles,
    resolvedRawLength,
    SIZE_EM,
    FONT_STACKS,
    type StyleMap,
    type TextStyle,
  } from "$lib/textMarkup";

  interface Props {
    text: string;
    styles: StyleMap;
    /** True while `text` is still streaming in. Holds back a trailing,
     *  not-yet-closed span so its raw delimiters never flash before it resolves
     *  (read-ahead). Once streaming ends, the full text renders. */
    streaming?: boolean;
  }
  let { text, styles, streaming = false }: Props = $props();

  // While streaming, render only the resolved prefix (a half-formed `[[Sunb`
  // is held until `]]` arrives, then the word appears already styled). Final/
  // transcript renders render everything. Re-tokenizes on every change; cheap
  // for short dialogue lines.
  const safeText = $derived(
    streaming ? (text ?? "").slice(0, resolvedRawLength(text ?? "", styles ?? {})) : (text ?? "")
  );
  const spans = $derived(tokenize(safeText, styles ?? {}));

  function cssFor(e: TextStyle): string {
    const parts: string[] = [];
    if (e.color) parts.push(`color:#${e.color}`);
    if (e.size) parts.push(`font-size:${SIZE_EM[e.size]}em`);
    if (e.font) parts.push(`font-family:${FONT_STACKS[e.font]}`);
    if (e.bold) parts.push("font-weight:700");
    if (e.italic) parts.push("font-style:italic");
    if (e.strikethrough) parts.push("text-decoration:line-through");
    return parts.join(";");
  }

  // Deterministic pseudo-random in [0,1) (hash of the seed). Stable per letter
  // index so re-renders during streaming never make letters jump.
  function rnd(seed: number): number {
    const x = Math.sin(seed) * 43758.5453;
    return x - Math.floor(x);
  }

  type FloatPart = { space: string } | { chars: { ch: string; style: string }[] };

  // Split into words (kept whole so they never break mid-word) and whitespace
  // (left plain, so lines still wrap at spaces). Each letter gets a randomized
  // sine bob: its own amplitude, period, and starting phase.
  function buildFloat(s: string): FloatPart[] {
    const parts = s.split(/(\s+)/);
    let i = 0;
    return parts.map((part) => {
      if (part === "" || /^\s+$/.test(part)) return { space: part };
      const chars = [...part].map((ch) => {
        const amp = (0.03 + rnd(i * 12.9898 + 1.3) * 0.02).toFixed(3); // 0.03–0.05em
        const dur = (5 + rnd(i * 78.233 + 2.1) * 3.0).toFixed(2); // 5–8s
        const delay = (-rnd(i * 39.425 + 3.7) * parseFloat(dur)).toFixed(2); // random phase
        i++;
        return {
          ch,
          style: `--amp:${amp}em;animation-duration:${dur}s;animation-delay:${delay}s`,
        };
      });
      return { chars };
    });
  }
</script>

{#each spans as span, i (i)}{@const e = foldStyles(span.styles)}{#if e.float}<span class="md-span" style={cssFor(e)}>{#each buildFloat(span.text) as part}{#if "space" in part}{part.space}{:else}<span class="float-word">{#each part.chars as c}<span class="float-char" style={c.style}>{c.ch}</span>{/each}</span>{/if}{/each}</span>{:else}<span class="md-span" style={cssFor(e)}>{span.text}</span>{/if}{/each}

<style>
  /* Inline-level so it composes inside the .dialogue text flow and inherits
     white-space: pre-wrap. */
  .md-span {
    white-space: inherit;
  }

  /* A floating word never breaks mid-word; lines still wrap at the plain
     spaces rendered between words. */
  .float-word {
    white-space: nowrap;
  }

  /* Each letter bobs on its own randomized sine (amplitude --amp, period and
     phase set inline per letter). Vertical only — transforms don't affect
     layout, so this can never shift columns or break a line. */
  .float-char {
    display: inline-block;
    animation-name: text-float;
    animation-timing-function: ease-in-out;
    animation-iteration-count: infinite;
    will-change: transform;
  }

  @keyframes text-float {
    0% {
      transform: translateY(var(--amp, 0.18em));
    }
    50% {
      transform: translateY(calc(var(--amp, 0.18em) * -1));
    }
    100% {
      transform: translateY(var(--amp, 0.18em));
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .float-char {
      animation: none;
    }
  }

  /* Settings > Reduce Motion mirrors the OS-level preference */
  :global(html[data-reduce-motion]) .float-char {
    animation: none;
  }
</style>
