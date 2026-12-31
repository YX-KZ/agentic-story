// Incremental dialogue-JSON stream parser for StoryPlayer.
// Extracted from StoryPlayer.svelte (SPLIT-P1); pure, zero dependencies.

export type ParserState = 'BUFFERING' | 'IN_DIALOGUE' | 'IN_ARRAY' | 'DIALOGUE_DONE';

/**
 * Incremental JSON parser that extracts the "dialogue" value from a streaming
 * JSON response. Since "dialogue" is the first key, we can display tokens as
 * they arrive without waiting for the full response.
 *
 * States:
 *   BUFFERING     → accumulating tokens, looking for "dialogue": " (or [)
 *   IN_DIALOGUE   → inside the dialogue string value, returning displayable text
 *   IN_ARRAY      → dialogue came as an ARRAY of strings; each element streams
 *                   as text, elements joined by "\n" (so a numbered list parses
 *                   the same as the string form). Models under a repeat penalty
 *                   drift into this shape; with the JSON grammar on it cannot
 *                   happen, so this is the flag-off / other-server fallback.
 *   DIALOGUE_DONE → closing " (or ]) found, metadata generating in background
 */
export function createDialogueStreamParser() {
  let state: ParserState = 'BUFFERING';
  let buffer = '';
  let accumulated = '';
  let escaped = false; // tracking escape state for \" inside dialogue
  // IN_ARRAY only: inside a string element / at least one element emitted.
  let inElement = false;
  let emittedElement = false;

  // The pattern we're looking for to enter IN_DIALOGUE / IN_ARRAY state.
  // Matches: "dialogue": " or "dialogue":" (with optional whitespace), or the
  // same with [ opening an array of strings.
  const DIALOGUE_START = /"dialogue"\s*:\s*(["[])/;

  /**
   * Consume one chunk of a JSON string body (no opening quote), honouring
   * escapes. Returns the displayable text and whether the closing quote was
   * reached — and, if so, the index just past it.
   */
  function scanString(token: string, from: number): { text: string; closedAt: number } {
    let text = '';
    for (let i = from; i < token.length; i++) {
      const ch = token[i];

      if (escaped) {
        // Previous char was backslash — handle escape sequences
        escaped = false;
        switch (ch) {
          case '"': text += '"'; break;
          case 'n': text += '\n'; break;
          case 't': text += '\t'; break;
          case '\\': text += '\\'; break;
          case '/': text += '/'; break;
          // Unicode escapes (\uXXXX) — simplified: pass through as-is for now
          default: text += '\\' + ch; break;
        }
        continue;
      }

      if (ch === '\\') {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        // Unescaped quote = end of the string
        return { text, closedAt: i + 1 };
      }

      text += ch;
    }
    return { text, closedAt: -1 };
  }

  return {
    /**
     * Feed a token into the parser. Returns displayable text (if any).
     */
    feed(token: string): string {
      if (state === 'DIALOGUE_DONE') {
        return '';
      }

      if (state === 'BUFFERING') {
        buffer += token;

        // Check if we've found the dialogue value start
        const match = DIALOGUE_START.exec(buffer);
        if (match) {
          // Everything after the match is the start of the dialogue content
          const afterMatch = buffer.slice(match.index + match[0].length);
          buffer = '';
          state = match[1] === '[' ? 'IN_ARRAY' : 'IN_DIALOGUE';

          // Process what's left as dialogue content
          if (afterMatch.length > 0) {
            return this.feed(afterMatch);
          }
        }
        return '';
      }

      let displayable = '';

      if (state === 'IN_DIALOGUE') {
        const { text, closedAt } = scanString(token, 0);
        displayable = text;
        if (closedAt !== -1) state = 'DIALOGUE_DONE';
        accumulated += displayable;
        return displayable;
      }

      // state === 'IN_ARRAY'
      let i = 0;
      while (i < token.length) {
        if (inElement) {
          const { text, closedAt } = scanString(token, i);
          displayable += text;
          if (closedAt === -1) break;
          inElement = false;
          i = closedAt;
          continue;
        }
        const ch = token[i];
        if (ch === '"') {
          // Next element: separate it from the previous one like the string
          // form's "\n" between numbered lines.
          if (emittedElement) displayable += '\n';
          emittedElement = true;
          inElement = true;
        } else if (ch === ']') {
          state = 'DIALOGUE_DONE';
          break;
        }
        // Commas, whitespace and non-string elements are skipped.
        i++;
      }

      accumulated += displayable;
      return displayable;
    },

    /** Get all dialogue text accumulated so far */
    getAccumulatedDialogue(): string {
      return accumulated;
    },

    /** Current parser state */
    getState(): ParserState {
      return state;
    },
  };
}
