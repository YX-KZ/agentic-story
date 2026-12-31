import { describe, it, expect } from "vitest";
import { createDialogueStreamParser } from "./dialogueStreamParser";

describe("createDialogueStreamParser", () => {
  it("buffers until the dialogue key appears, then streams the value", () => {
    const p = createDialogueStreamParser();
    expect(p.getState()).toBe("BUFFERING");
    expect(p.feed('{"dialogue"')).toBe("");
    expect(p.feed(': "Hello')).toBe("Hello");
    expect(p.getState()).toBe("IN_DIALOGUE");
    expect(p.feed(" world")).toBe(" world");
    expect(p.getAccumulatedDialogue()).toBe("Hello world");
  });

  it("finds the key even when split across arbitrary chunk boundaries", () => {
    const p = createDialogueStreamParser();
    const chunks = ['{"dia', 'log', 'ue"', '  :', '  "Hi"'];
    let out = "";
    for (const c of chunks) out += p.feed(c);
    expect(out).toBe("Hi");
    expect(p.getState()).toBe("DIALOGUE_DONE");
  });

  it("unescapes JSON escapes inside the dialogue value", () => {
    const p = createDialogueStreamParser();
    p.feed('{"dialogue": "');
    expect(p.feed('line\\none')).toBe("line\none");
    expect(p.feed('quote \\" tab \\t slash \\/ back \\\\')).toBe('quote " tab \t slash / back \\');
  });

  it("handles an escape split across two tokens", () => {
    const p = createDialogueStreamParser();
    p.feed('{"dialogue": "');
    expect(p.feed("a\\")).toBe("a");
    expect(p.feed('"b')).toBe('"b');
    expect(p.getAccumulatedDialogue()).toBe('a"b');
  });

  it("passes unknown escapes (e.g. unicode) through literally", () => {
    const p = createDialogueStreamParser();
    p.feed('{"dialogue": "');
    expect(p.feed("x\\u0041y")).toBe("x\\u0041y");
  });

  it("ends the dialogue at the first unescaped quote and ignores the rest", () => {
    const p = createDialogueStreamParser();
    p.feed('{"dialogue": "');
    expect(p.feed('done", "internal": "secret"}')).toBe("done");
    expect(p.getState()).toBe("DIALOGUE_DONE");
    expect(p.feed("more tokens")).toBe("");
    expect(p.getAccumulatedDialogue()).toBe("done");
  });

  it("returns nothing when the response has no dialogue key", () => {
    const p = createDialogueStreamParser();
    expect(p.feed('{"error": "nope"}')).toBe("");
    expect(p.getState()).toBe("BUFFERING");
    expect(p.getAccumulatedDialogue()).toBe("");
  });

  // Array-shaped dialogue (the 2026-11-03 monologue failure): each string
  // element streams as text, elements joined by "\n", so the numbered-list
  // parser downstream sees the same bytes as the string form.
  describe("array-shaped dialogue", () => {
    it("streams the elements as lines and finishes on the closing bracket", () => {
      const p = createDialogueStreamParser();
      expect(p.feed('{\n  "dialogue": [\n    "1. Every')).toBe("1. Every");
      expect(p.getState()).toBe("IN_ARRAY");
      expect(p.feed(' clue matters.",\n    "2. Patience')).toBe(" clue matters.\n2. Patience");
      expect(p.feed(' pays off.",\n    "3. \\"The truth')).toBe(' pays off.\n3. "The truth');
      expect(p.feed(' always surfaces.\\""\n  ],\n  "internal": "x"}')).toBe(' always surfaces."');
      expect(p.getState()).toBe("DIALOGUE_DONE");
      expect(p.getAccumulatedDialogue()).toBe(
        '1. Every clue matters.\n2. Patience pays off.\n3. "The truth always surfaces."'
      );
      expect(p.feed("ignored")).toBe("");
    });

    it("handles brackets, quotes and escapes split across tokens and skips non-string items", () => {
      const p = createDialogueStreamParser();
      const chunks = ['{"dialogue"', ' : ', '[', '"a', '\\', 'nb"', ' ,', ' 7, ', '"c"', ' ]', '}'];
      let out = "";
      for (const c of chunks) out += p.feed(c);
      expect(out).toBe("a\nb\nc");
      expect(p.getState()).toBe("DIALOGUE_DONE");
    });

    it("stays IN_ARRAY when the stream is cut mid-list (so the caller sees truncation)", () => {
      const p = createDialogueStreamParser();
      expect(p.feed('{"dialogue": ["one", "tw')).toBe("one\ntw");
      expect(p.getState()).toBe("IN_ARRAY");
    });
  });
});
